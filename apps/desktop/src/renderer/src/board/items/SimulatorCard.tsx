import { useState, type MouseEvent, type ReactNode } from 'react';
import { Camera, Check, Eye, House, Keyboard, LoaderCircle, Maximize2, Power, RefreshCw, RotateCw, Smartphone, TriangleAlert } from 'lucide-react';
import { Button, IconButton, Select } from '../../ui';
import { cx } from '../../ui/cx';
import { useNow } from '../../inbox/use-now';
import { notBootedNote, notBootedTitle, simulatorFace, stillAge, type SimulatorTileState } from './simulator-tile';
import type { PhoneView } from './use-phone';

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

/** Home, Rotate, Screenshot and Keyboard: under the screen while the tile has focus. */
function PhoneControls({ phone }: { phone: PhoneView }) {
  const { actions } = phone;
  return (
    <div className="simulator-controls" role="toolbar" aria-label="Phone">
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
const focusedFoot = (phone: PhoneView) => `${phone.keyboard ? 'Typing goes to the phone' : 'Taps go to the phone'} · Esc lets go`;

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
function PhoneArea({ phone, live, children }: { phone?: PhoneView; live: boolean; children: ReactNode }) {
  if (phone === undefined || !live) return <div className="simulator-well">{children}</div>;
  const { ref, ...area } = phone.area ?? {};
  return (
    <div ref={ref} className="simulator-phone nokey" data-keys-own {...area}>
      <div className="simulator-well">{children}</div>
      {phone.focused && <PhoneControls phone={phone} />}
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

/** The tile's well alone, as its full screen shows it under its own head, taking taps there too with `phone`. */
export function SimulatorWell({ state, actions, screen, phone }: { state: SimulatorTileState; actions: SimulatorCardActions; screen: boolean; phone?: PhoneView }) {
  return (
    <div className="simulator-full-body" data-state={state.kind} data-focused={phone?.focused || undefined}>
      <PhoneArea phone={phone} live={state.kind === 'live' && screen}>
        <SimulatorBody state={state} actions={actions} screen={screen} phone={phone} />
      </PhoneArea>
      <ViewOnlyNotice state={state} actions={actions} />
      {phone?.focused === true && state.kind === 'live' && <div className="simulator-foot">{focusedFoot(phone)}</div>}
    </div>
  );
}

/**
 * A simulator tile as drawn: its head (the phone, its name, Live or Off), its well (the live screen, the steps while it
 * starts, or what to do), and its foot (the iOS version, or how many devices there are). `corner` is its hover corner;
 * `screen` draws the live screen (see `SimulatorBody`). With `phone`, the live screen takes taps and typing: focused,
 * the tile has an accent ring, its controls under the screen and a foot that says Esc lets go.
 */
export function SimulatorCardView({
  state,
  deviceName,
  actions,
  corner,
  screen,
  phone,
}: {
  state: SimulatorTileState;
  deviceName: string;
  actions: SimulatorCardActions;
  corner?: ReactNode;
  screen: boolean;
  phone?: PhoneView;
}) {
  const face = simulatorFace(state, deviceName);
  const live = state.kind === 'live' && screen;
  const focused = live && phone?.focused === true;
  const foot = focused ? focusedFoot(phone) : face.foot;
  return (
    <div className="simulator-card" data-testid="simulator-card" data-state={state.kind} data-focused={focused || undefined}>
      <div className="simulator-head">
        <Smartphone aria-hidden className="simulator-head-icon" />
        <b className="simulator-name">{face.name}</b>
        {face.status !== undefined && (
          <span className="simulator-status" data-tone={face.status.tone}>
            {face.status.tone === 'live' && <i aria-hidden />}
            {state.kind === 'view-only' && <Eye aria-hidden />}
            {face.status.label}
          </span>
        )}
        {corner}
      </div>
      <PhoneArea phone={phone} live={live}>
        <SimulatorBody state={state} actions={actions} screen={screen} phone={phone} />
      </PhoneArea>
      <ViewOnlyNotice state={state} actions={actions} />
      {foot !== '' && <div className="simulator-foot">{foot}</div>}
    </div>
  );
}

/**
 * A simulator tile folded to its pill: the phone, its name, and Off while nothing is booted. Its face opens it full
 * screen; its ⤢ unfolds it.
 */
export function SimulatorPillView({ state, deviceName, onFull, onUnfold, children }: { state: SimulatorTileState; deviceName: string; onFull(): void; onUnfold(): void; children?: ReactNode }) {
  const face = simulatorFace(state, deviceName);
  return (
    <div className="simulator-pill" data-testid="simulator-pill" data-state={state.kind}>
      {children}
      <button type="button" className="simulator-pill-face" aria-label={`${face.name}: open it full screen`} onClick={onFull}>
        <Smartphone aria-hidden />
        <b>{face.name}</b>
        {/* Folded, its screen is let go, so the pill says only whether it is off. */}
        {face.status?.tone === 'off' && (
          <span className="simulator-status" data-tone="off">
            {face.status.label}
          </span>
        )}
      </button>
      <button type="button" className="simulator-pill-open nodrag" aria-label="Unfold the simulator" title="Unfold the simulator" onClick={onUnfold}>
        <Maximize2 aria-hidden />
      </button>
    </div>
  );
}
