import type { ReactNode } from 'react';
import { Check, Eye, LoaderCircle, Maximize2, Power, RefreshCw, Smartphone } from 'lucide-react';
import { Button, Select } from '../../ui';
import { notBootedNote, notBootedTitle, simulatorFace, type SimulatorTileState } from './simulator-tile';

/** What a simulator tile's controls do. */
export interface SimulatorCardActions {
  /** Shows device `udid` on the tile in place of the one it has. */
  pick(udid: string): void;
  /** Boots device `udid`, the one the picker is on. */
  boot(udid: string): void;
  /** Asks for the screen again, after it couldn't be shown. */
  retry(): void;
}

/** The phone's screen, scaled to fit the well with its shape kept. */
function Screen({ url, name }: { url: string; name: string }) {
  return <img className="simulator-screen" src={url} alt={`${name}'s screen`} draggable={false} />;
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
function SimulatorBody({ state, actions, screen }: { state: SimulatorTileState; actions: SimulatorCardActions; screen: boolean }) {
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
      return screen ? <Screen url={state.url} name={state.device.name} /> : <Smartphone aria-hidden className="simulator-empty-icon" />;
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

/** The tile's well alone, as its full screen shows it under its own head. */
export function SimulatorWell({ state, actions, screen }: { state: SimulatorTileState; actions: SimulatorCardActions; screen: boolean }) {
  return (
    <div className="simulator-well" data-state={state.kind}>
      <SimulatorBody state={state} actions={actions} screen={screen} />
    </div>
  );
}

/**
 * A simulator tile as drawn: its head (the phone, its name, Live or Off), its well (the live screen, the steps while it
 * starts, or what to do), and its foot (the iOS version, or how many devices there are). `corner` is its hover corner;
 * `screen` draws the live screen (see `SimulatorBody`).
 */
export function SimulatorCardView({
  state,
  deviceName,
  actions,
  corner,
  screen,
}: {
  state: SimulatorTileState;
  deviceName: string;
  actions: SimulatorCardActions;
  corner?: ReactNode;
  screen: boolean;
}) {
  const face = simulatorFace(state, deviceName);
  return (
    <div className="simulator-card" data-testid="simulator-card" data-state={state.kind}>
      <div className="simulator-head">
        <Smartphone aria-hidden className="simulator-head-icon" />
        <b className="simulator-name">{face.name}</b>
        {face.status !== undefined && (
          <span className="simulator-status" data-tone={face.status.tone}>
            {face.status.tone === 'live' && <i aria-hidden />}
            {face.status.label}
          </span>
        )}
        {corner}
      </div>
      <div className="simulator-well">
        <SimulatorBody state={state} actions={actions} screen={screen} />
      </div>
      {face.foot !== '' && <div className="simulator-foot">{face.foot}</div>}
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
