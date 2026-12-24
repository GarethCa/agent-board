import { Expand } from 'lucide-react';
import { SIMULATOR_PILL_SIZE, SIMULATOR_TILE_SIZE, type SimulatorDevice, type SimulatorsState } from '@agent-board/daemon/protocol';
import { TileButton, TileMenu } from '../tile-parts';
import { SimulatorCardView, SimulatorPillView } from './SimulatorCard';
import type { SimulatorCardActions, SimulatorScreenView } from './SimulatorScreen';
import { FixedNow } from '../../inbox/use-now';
import { afterAsk, simulatorTile, type SimulatorTileState } from './simulator-tile';
import type { PhoneView } from './use-phone';
import still from './simulator-still.svg?no-inline';

const device = (udid: string, name: string, more: Partial<SimulatorDevice> = {}): SimulatorDevice => ({
  udid,
  name,
  runtime: 'iOS 26.1',
  state: 'shutdown',
  stream: 'off',
  streamUrl: null,
  viewOnly: null,
  deviceHub: null,
  bootedHere: false,
  ...more,
});

const PRO = device('pro', 'iPhone 17 Pro');
const SHELF = [PRO, device('air', 'iPad Air'), device('plain', 'iPhone 17'), device('se', 'iPhone SE')];
const installed = (devices: SimulatorDevice[]): SimulatorsState => ({ xcode: 'installed', devices });
const withPro = (more: Partial<SimulatorDevice>) => installed([{ ...PRO, ...more }, ...SHELF.slice(1)]);

const ACTIONS: SimulatorCardActions = { pick: () => {}, boot: () => {}, retry: () => {}, tryLive: async () => {} };

/** The time every card is drawn at, so a screenshot's age stays put. */
export const NOW = Date.UTC(2026, 0, 5, 9);

/** A phone as the tile has it once its screen is clicked, its controls inert. */
const phone = (more: Partial<PhoneView> = {}): PhoneView => ({
  focused: true,
  keyboard: true,
  deviceHub: false,
  actions: { home: () => {}, rotate: () => {}, screenshot: () => {}, keyboard: () => {} },
  ...more,
});

/** A live phone as a huddle's tab shows it, with the keyboard or without. */
export const livePhone = (focused: boolean): SimulatorScreenView => ({
  state: simulatorTile({ simulators: withPro({ state: 'booted', stream: 'live', streamUrl: still }), udid: PRO.udid }),
  actions: ACTIONS,
  screen: true,
  phone: phone({ focused }),
});

/** A phone whose live screen stopped working, as a huddle's tab shows it: its newest screenshot. */
export const viewOnlyPhone = (): SimulatorScreenView => {
  const state = simulatorTile({ simulators: withPro({ state: 'booted', stream: 'view-only', viewOnly: { why: 'stopped', stillAt: NOW - 2_000 } }), udid: PRO.udid });
  return { state: state.kind === 'view-only' ? { ...state, still: { url: still, at: NOW - 2_000 } } : state, actions: ACTIONS, screen: true, phone: phone({ focused: false }) };
};

/** Each state of a simulator tile, by the name its screenshot gives it, from the simulators as the daemon would list them. */
const CARDS: { name: string; simulators: SimulatorsState | null; udid: string; corner?: boolean; phone?: PhoneView; then?: (state: SimulatorTileState) => SimulatorTileState }[] = [
  { name: 'Booting', simulators: withPro({ state: 'booting' }), udid: 'pro' },
  { name: 'Connecting to its screen', simulators: withPro({ state: 'booted', stream: 'starting' }), udid: 'pro' },
  { name: 'Live', simulators: withPro({ state: 'booted', stream: 'live', streamUrl: still }), udid: 'pro' },
  { name: 'Live, its corner shown', simulators: withPro({ state: 'booted', stream: 'live', streamUrl: still }), udid: 'pro', corner: true },
  { name: 'Focused, taking taps', simulators: withPro({ state: 'booted', stream: 'live', streamUrl: still }), udid: 'pro', phone: phone() },
  { name: 'Focused, typing off', simulators: withPro({ state: 'booted', stream: 'live', streamUrl: still }), udid: 'pro', phone: phone({ keyboard: false }) },
  { name: 'Device Hub has its input', simulators: withPro({ state: 'booted', stream: 'live', streamUrl: still, deviceHub: true }), udid: 'pro', phone: phone({ focused: false, deviceHub: true }) },
  {
    name: 'View only',
    simulators: withPro({ state: 'booted', stream: 'view-only', viewOnly: { why: 'stopped', stillAt: NOW - 2_000 } }),
    udid: 'pro',
    then: (state) => (state.kind === 'view-only' ? { ...state, still: { url: still, at: NOW - 2_000 } } : state),
  },
  { name: 'Its screen did not start', simulators: withPro({ state: 'booted' }), udid: 'pro', then: (state) => afterAsk(state, true) },
  { name: 'No simulator booted', simulators: installed(SHELF), udid: '' },
  { name: 'Its device shut down, another booted', simulators: installed([PRO, { ...SHELF[1]!, state: 'booted' }]), udid: 'pro' },
  { name: 'Xcode has no devices', simulators: installed([]), udid: '' },
  { name: 'Xcode not installed', simulators: { xcode: 'missing', devices: [] }, udid: '' },
];

const PILLS: { name: string; simulators: SimulatorsState; udid: string }[] = [
  { name: 'Folded', simulators: withPro({ state: 'booted', stream: 'live', streamUrl: still }), udid: 'pro' },
  { name: 'Folded, nothing booted', simulators: installed(SHELF), udid: '' },
];

const corner = (
  <span className="simulator-corner nodrag" data-shown>
    <TileButton className="simulator-expand" icon={<Expand />} aria-label="Expand" title="Open it full screen" onClick={() => {}} />
    <TileMenu entries={[{ label: 'Remove', onSelect: () => {} }]} />
  </span>
);

/** Every state of a simulator tile, from a fake list of devices and a still of a screen: for the visual shots. */
export function SimulatorGallery() {
  return (
    <FixedNow.Provider value={NOW}>
      <section className="gallery-simulator" data-testid="simulator-gallery">
        {CARDS.map(({ name, simulators, udid, corner: shown = false, phone: taking, then = (state) => state }) => {
          const state = then(simulatorTile({ simulators, udid }));
          const deviceName = udid === '' ? '' : PRO.name;
          return (
            <figure key={name} className="gallery-simulator-cell">
              <div style={{ width: SIMULATOR_TILE_SIZE.width, height: SIMULATOR_TILE_SIZE.height }}>
                <SimulatorCardView state={state} deviceName={deviceName} actions={ACTIONS} corner={shown ? corner : undefined} screen phone={taking} />
              </div>
              <figcaption>{name}</figcaption>
            </figure>
          );
        })}
        {PILLS.map(({ name, simulators, udid }) => (
          <figure key={name} className="gallery-simulator-cell">
            <div style={{ width: SIMULATOR_PILL_SIZE.width, height: SIMULATOR_PILL_SIZE.height }}>
              <SimulatorPillView state={simulatorTile({ simulators, udid })} deviceName={udid === '' ? '' : PRO.name} onFull={() => {}} onUnfold={() => {}} />
            </div>
            <figcaption>{name}</figcaption>
          </figure>
        ))}
      </section>
    </FixedNow.Provider>
  );
}
