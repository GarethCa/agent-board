// A simulator's screen with everything it takes: holding the stream, taps and typing, its controls, and what stands in
// for it while there is none. The board's tile, its full screen and a huddle's simulator tab all draw this one.
import { useCallback, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { Camera, Check, Eye, FolderOpen, House, Keyboard, LoaderCircle, Power, RefreshCw, RotateCw, Smartphone, TriangleAlert } from 'lucide-react';
import type { SimulatorDevice } from '@agent-board/daemon/protocol';
import { Button, IconButton, Select, useToast } from '../../ui';
import { cx } from '../../ui/cx';
import { useNow } from '../../inbox/use-now';
import { errorMessage } from '../../../../shared/errors';
import { afterAsk, notBootedNote, notBootedTitle, simulatorTile, stillAge, wantsScreen, type SimulatorFace, type SimulatorSeen, type SimulatorTileState } from './simulator-tile';
import { usePhone, type PhoneView } from './use-phone';
import { createScreenAsks, useSimulators } from './use-simulators';

/** What a simulator tile's controls do. */
export interface SimulatorCardActions {
  /** Shows device `udid` on the tile in place of the one it has. */
  pick(udid: string): void;
  /** Boots device `udid`, the one the picker is on. */
  boot(udid: string): void;
  /** Asks for the screen again, after it couldn't be shown. */
  retry(): void;
  /** Tries a view-only device's live screen again; resolves once it is live, or still isn't. */
  tryLive(): Promise<void>;
}

/**
 * The phone's screen, scaled to fit the well with its shape kept. With `phone`, it takes taps: a click gives it focus,
 * and while it has focus the board neither drags the tile from it nor zooms over it.
 */
function Screen({ url, name, phone }: { url: string; name: string; phone?: PhoneView }) {
  return (
    <img
      className={cx('simulator-screen', phone?.focused === true && 'nodrag nowheel')}
      src={url}
      alt={`${name}'s screen`}
      title={phone === undefined || phone.focused ? undefined : 'Click to use the phone'}
      draggable={false}
      {...phone?.screen}
    />
  );
}

// Pressing a control keeps the focus on the screen, so typing still goes to the phone after it.
const keepFocus = (event: MouseEvent) => event.preventDefault();

/** Home, Rotate, Screenshot and Keyboard: in a row, or `upright` in a column. */
function PhoneControls({ phone, upright = false }: { phone: PhoneView; upright?: boolean }) {
  const { actions } = phone;
  return (
    <div className="simulator-controls" role="toolbar" aria-label="Phone" aria-orientation={upright ? 'vertical' : 'horizontal'}>
      <IconButton icon={<House />} aria-label="Home (⌘⇧H)" title="Home (⌘⇧H)" onMouseDown={keepFocus} onClick={actions.home} />
      <IconButton icon={<RotateCw />} aria-label="Rotate (⌘→)" title="Rotate (⌘→)" onMouseDown={keepFocus} onClick={actions.rotate} />
      <IconButton icon={<Camera />} aria-label="Screenshot (⌘S)" title="Screenshot (⌘S)" onMouseDown={keepFocus} onClick={actions.screenshot} />
      <IconButton
        className="simulator-keyboard"
        icon={<Keyboard />}
        aria-label="Keyboard"
        title={phone.keyboard ? 'Typing goes to the phone' : 'Typing stays here: taps only'}
        aria-pressed={phone.keyboard}
        onMouseDown={keepFocus}
        onClick={actions.keyboard}
      />
    </div>
  );
}

/** The tile's foot while it has focus: where typing goes, and how to give the keyboard back. */
export const focusedFoot = (phone: PhoneView) => `${phone.keyboard ? 'Typing goes to the phone' : 'Taps go to the phone'} · Esc lets go`;

/** What a simulator is doing, over its screen wherever that is drawn: Live with a dot, View only with an eye, and so on; nothing while it starts. */
export function SimulatorStatus({ kind, status }: { kind: SimulatorTileState['kind']; status: SimulatorFace['status'] }) {
  if (status === undefined) return null;
  return (
    <span className="simulator-status" data-tone={status.tone}>
      {status.tone === 'live' && <i aria-hidden />}
      {kind === 'view-only' && <Eye aria-hidden />}
      {status.label}
    </span>
  );
}

/** Under a live screen whose input Device Hub has taken: why typing may not reach it. The app repairs nothing itself. */
function DeviceHubNote() {
  return (
    <div className="simulator-hub" role="note">
      <TriangleAlert aria-hidden />
      <span>Typing may not reach this phone while it’s open in Device Hub or the Simulator app</span>
    </div>
  );
}

/**
 * The well and, while it has focus, the phone's controls under it: one area, so focus moving from the screen to a
 * control keeps the tile focused, and the board's keys leave it alone (`data-keys-own`, `nokey`).
 */
function PhoneArea({ phone, live, beside, children }: { phone?: PhoneView; live: boolean; beside: boolean; children: ReactNode }) {
  if (phone === undefined || !live) return <div className="simulator-well">{children}</div>;
  const { ref, ...area } = phone.area ?? {};
  return (
    <div ref={ref} className="simulator-phone nokey" data-beside={beside || undefined} data-keys-own {...area}>
      <div className="simulator-well">
        {children}
        {beside && <PhoneControls phone={phone} upright />}
      </div>
      {phone.focused && !beside && <PhoneControls phone={phone} />}
      {phone.deviceHub && <DeviceHubNote />}
    </div>
  );
}

/** A view-only device's newest screenshot, greyed, with its age. */
function Still({ still, name }: { still: { url: string; at: number }; name: string }) {
  const now = useNow(true);
  return (
    <div className="simulator-still">
      <img className="simulator-screen" src={still.url} alt={`${name}'s screen, a screenshot`} draggable={false} />
      <span className="simulator-still-age">screenshot · {stillAge(still.at, now)}</span>
    </div>
  );
}

const WHY_VIEW_ONLY: Record<Extract<SimulatorTileState, { kind: 'view-only' }>['why'], string> = {
  stopped: 'The live screen stopped working after an Xcode update, so taps are off.',
  intel: 'The live screen hasn’t been tried on Intel Macs, so taps are off.',
  'intel-failed': 'The live screen didn’t work on this Intel Mac, so taps are off.',
};

/** Why a tile is view only, and the way back, in place of its foot. */
function ViewOnlyNotice({ state, actions }: { state: SimulatorTileState; actions: SimulatorCardActions }) {
  const [trying, setTrying] = useState(false);
  if (state.kind !== 'view-only') return null;
  const tryLive = () => {
    setTrying(true);
    void actions.tryLive().finally(() => setTrying(false));
  };
  return (
    <div className="simulator-view-only" role="note">
      <span>
        <b>View only: screenshots.</b> {WHY_VIEW_ONLY[state.why]}
      </span>
      <Button className="nodrag" size="sm" icon={<RefreshCw />} disabled={trying} onClick={tryLive}>
        {trying ? 'Trying…' : state.why === 'intel' ? 'Try live' : 'Try live again'}
      </Button>
    </div>
  );
}

/** A starting tile's lines, under the phone: what has happened, ticked, and what is under way. */
function Steps({ state }: { state: Extract<SimulatorTileState, { kind: 'starting' }> }) {
  return (
    <div className="simulator-starting">
      <Smartphone aria-hidden className="simulator-empty-icon" />
      <ul className="simulator-steps" aria-label="Starting">
        {state.steps.map((step) => (
          <li key={step.label} data-done={step.done || undefined}>
            {step.done ? <Check aria-hidden /> : <LoaderCircle aria-hidden className="simulator-step-spin" />}
            {step.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** With no device booted: the picker, booted devices first and marked On, and Boot (or Show it, for one that is on). */
function NotBooted({ state, actions }: { state: Extract<SimulatorTileState, { kind: 'not-booted' }>; actions: SimulatorCardActions }) {
  const { pick, devices, taken } = state;
  const on = pick?.state === 'booted';
  // A device shutting down can't boot till it has; one another tile shows can't be shown here too.
  return (
    <div className="simulator-empty">
      <Smartphone aria-hidden className="simulator-empty-icon" />
      <b>{notBootedTitle(state)}</b>
      <span className="simulator-empty-note">{notBootedNote(state)}</span>
      {devices.length > 0 && (
        <>
          <Select className="nodrag" size="sm" aria-label="Device" value={pick?.udid} onChange={(event) => actions.pick(event.target.value)}>
            {devices.map((device) => (
              <option key={device.udid} value={device.udid} disabled={taken.includes(device.udid)}>
                {`${device.name} · ${device.runtime}${device.state === 'booted' ? ' · On' : ''}${taken.includes(device.udid) ? ' · On another tile' : ''}`}
              </option>
            ))}
          </Select>
          <Button
            className="nodrag simulator-boot"
            variant="primary"
            size="sm"
            icon={on ? <Eye /> : <Power />}
            disabled={pick === undefined || pick.state === 'shutting-down'}
            onClick={() => pick !== undefined && (on ? actions.pick(pick.udid) : actions.boot(pick.udid))}
          >
            {on ? 'Show it' : 'Boot'}
          </Button>
        </>
      )}
    </div>
  );
}

/**
 * What the tile's well holds in `state`. The live screen is drawn only with `screen`, while this tile wants it: a device's
 * stream stays live while any tile holds it, and an `<img>` on it would pull every frame though nobody sees it.
 */
function SimulatorBody({ state, actions, screen, phone }: { state: SimulatorTileState; actions: SimulatorCardActions; screen: boolean; phone?: PhoneView }) {
  switch (state.kind) {
    case 'loading':
      // Before the first list: the phone, faint, so a new tile doesn't look broken.
      return <Smartphone aria-hidden className="simulator-empty-icon" />;
    case 'no-xcode':
      return (
        <div className="simulator-empty">
          <Smartphone aria-hidden className="simulator-empty-icon" />
          <b>Xcode isn’t installed</b>
          <span className="simulator-empty-note">Simulators come with Xcode. Install it from the App Store, then open it once.</span>
        </div>
      );
    case 'not-booted':
      return <NotBooted state={state} actions={actions} />;
    case 'starting':
      return <Steps state={state} />;
    case 'live':
      return screen ? <Screen url={state.url} name={state.device.name} phone={phone} /> : <Smartphone aria-hidden className="simulator-empty-icon" />;
    case 'view-only':
      return screen && state.still !== null ? <Still still={state.still} name={state.device.name} /> : <Smartphone aria-hidden className="simulator-empty-icon" />;
    case 'broken':
      return (
        <div className="simulator-empty">
          <Smartphone aria-hidden className="simulator-empty-icon" />
          <b>Couldn’t show its screen</b>
          <span className="simulator-empty-note">{state.device.name} is booted, but its screen didn’t start.</span>
          <Button className="nodrag" size="sm" icon={<RefreshCw />} onClick={actions.retry}>
            Try again
          </Button>
        </div>
      );
  }
}

/** A simulator's screen as `useSimulatorScreen` keeps it. */
export interface SimulatorScreenView {
  state: SimulatorTileState;
  actions: SimulatorCardActions;
  /** Whether to draw the live screen: see `SimulatorBody`. */
  screen: boolean;
  phone?: PhoneView;
}

/**
 * The phone in its well with its controls, and, view only, why. Its controls show while it has focus, under the screen;
 * `beside`, they always show, at its right.
 */
export function SimulatorScreen({ state, actions, screen, phone, beside = false }: SimulatorScreenView & { beside?: boolean }) {
  return (
    <>
      <PhoneArea phone={phone} live={state.kind === 'live' && screen} beside={beside}>
        <SimulatorBody state={state} actions={actions} screen={screen} phone={phone} />
      </PhoneArea>
      <ViewOnlyNotice state={state} actions={actions} />
    </>
  );
}

/**
 * Holds the device's screen while `wanted` (see `wantsScreen`), letting it go otherwise: the daemon streams a screen only
 * while someone holds it. `tries` asks again, after a screen that couldn't be shown. Returns whether the latest ask
 * failed, until the next one or until the screen isn't wanted.
 */
function useScreenWant(udid: string, holder: string, wanted: boolean, tries: number): boolean {
  const [ask] = useState(createScreenAsks);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!wanted || udid === '') return;
    const letGo = ask(udid, holder, () => setFailed(true));
    return () => {
      letGo();
      setFailed(false);
    };
  }, [ask, udid, holder, wanted, tries]);
  return failed;
}

const NONE_TAKEN: readonly string[] = [];

/**
 * Device `udid`'s screen for one place that shows it, named `holder`: streamed while it can be seen there (`seen`), with
 * its taps, typing and controls, and toasts for what goes wrong. `show` changes the device the place shows, where it
 * can; `taken` are the ones it can't. `home` is what gets the keyboard back once the phone lets go of it.
 */
export function useSimulatorScreen({
  udid,
  holder,
  seen,
  rotation = 0,
  taken = NONE_TAKEN,
  show,
  home,
}: {
  udid: string;
  holder: string;
  seen: SimulatorSeen;
  rotation?: number;
  taken?: readonly string[];
  show?(device: SimulatorDevice): void;
  home(): HTMLElement | null;
}) {
  const toast = useToast();
  const simulators = useSimulators();
  const heard = simulatorTile({ simulators, udid, taken });
  const [tries, setTries] = useState(0);
  const wanted = wantsScreen(heard, seen);
  const state = afterAsk(heard, useScreenWant(udid, holder, wanted, tries));

  const failed = useCallback(
    (doing: string) => (error: unknown) => toast.show({ tone: 'error', id: `simulator-${holder}`, message: `Could not ${doing}: ${errorMessage(error)}` }),
    [holder, toast],
  );
  const actions = useMemo<SimulatorCardActions>(() => {
    const deviceOf = (picked: string) => simulators?.devices.find((each) => each.udid === picked);
    return {
      pick: (picked) => {
        const device = deviceOf(picked);
        if (device !== undefined) show?.(device);
      },
      boot: (picked) => {
        const device = deviceOf(picked);
        if (device === undefined || taken.includes(device.udid)) return;
        if (device.udid !== udid) show?.(device);
        window.agentBoard.simulators.boot(device.udid).catch(failed(`boot ${device.name}`));
      },
      retry: () => setTries((count) => count + 1),
      tryLive: async () => {
        await window.agentBoard.simulators.tryLive(udid).catch(failed('try its live screen'));
      },
    };
  }, [failed, show, simulators, taken, udid]);
  const saved = useCallback(
    (path: string) =>
      toast.show({
        tone: 'success',
        id: `simulator-shot-${holder}`,
        message: `Saved to ${path}`,
        action: { label: 'Show in Finder', icon: <FolderOpen />, onClick: () => void window.agentBoard.sessions.revealFile(path).catch(failed('show the screenshot')) },
      }),
    [failed, holder, toast],
  );
  const phone = usePhone({ udid, rotation, deviceHub: state.kind === 'live' && state.device.deviceHub === true, board: home, failed, saved });
  return { state, actions, screen: wanted, phone, failed };
}
