import type { ReactNode } from 'react';
import { Maximize2, Smartphone } from 'lucide-react';
import { focusedFoot, SimulatorScreen, SimulatorStatus, type SimulatorCardActions, type SimulatorScreenView } from './SimulatorScreen';
import { DROVE_LAST, footText, fromFace, simulatorFace, type SimulatorFace, type SimulatorTileState } from './simulator-tile';
import type { PhoneView } from './use-phone';

/** The tile's well alone, as its full screen shows it under its own head, taking taps there too with `phone`. */
export function SimulatorWell(view: SimulatorScreenView) {
  const { state, phone } = view;
  return (
    <div className="simulator-full-body" data-state={state.kind} data-focused={phone?.focused || undefined}>
      <SimulatorScreen {...view} />
      {phone?.focused === true && state.kind === 'live' && <div className="simulator-foot">{focusedFoot(phone)}</div>}
    </div>
  );
}

/** The foot's words (`footText`), the agent's name standing out. */
function Foot({ face: { foot, driver } }: { face: SimulatorFace }) {
  if (driver === undefined) return foot;
  return (
    <>
      {foot !== '' && `${foot} · `}
      <b>{driver}</b> {DROVE_LAST}
    </>
  );
}

/**
 * A simulator tile as drawn: its head (the phone, its name, Live or Off), its well (the live screen, the steps while it
 * starts, or what to do), and its foot (the iOS version and `driver`, the agent that drove it last, or how many devices
 * there are; `from`, the huddle it was put on the board from, in the version's place). `corner` is its hover corner;
 * `screen` draws the live screen (see `SimulatorBody`). With `phone`, the live screen takes taps and typing: focused,
 * the tile has an accent ring, its controls under the screen and a foot that says Esc lets go.
 */
export function SimulatorCardView({
  state,
  deviceName,
  driver,
  from,
  actions,
  corner,
  screen,
  phone,
}: {
  state: SimulatorTileState;
  deviceName: string;
  driver?: string;
  from?: string;
  actions: SimulatorCardActions;
  corner?: ReactNode;
  screen: boolean;
  phone?: PhoneView;
}) {
  const face = fromFace(simulatorFace(state, deviceName, driver), from);
  const live = state.kind === 'live' && screen;
  const focused = live && phone?.focused === true;
  const foot = focused ? focusedFoot(phone) : <Foot face={face} />;
  return (
    <div className="simulator-card" data-testid="simulator-card" data-state={state.kind} data-focused={focused || undefined}>
      <div className="simulator-head">
        <Smartphone aria-hidden className="simulator-head-icon" />
        <b className="simulator-name">{face.name}</b>
        <SimulatorStatus kind={state.kind} status={face.status} />
        {corner}
      </div>
      <SimulatorScreen state={state} actions={actions} screen={screen} phone={phone} />
      {(focused || footText(face) !== '') && <div className="simulator-foot">{foot}</div>}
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
