// What a simulator tile shows, from Xcode's simulators as the daemon lists them: pure, so each state is tested.
import type { BoardItem, SimulatorDevice, SimulatorDriver, SimulatorHuddle, SimulatorItemData, SimulatorsState, SimulatorViewOnly } from '@agent-board/daemon/protocol';
import { stillUrl } from '../../../../shared/image-url';

/** One line of a starting tile: what has happened, ticked, or what is under way. */
export interface StartStep {
  label: string;
  done: boolean;
}

/** What a simulator tile draws. */
export type SimulatorTileState =
  /** Before the first list comes. */
  | { kind: 'loading' }
  /** A Mac without Xcode, or not a Mac. */
  | { kind: 'no-xcode' }
  /**
   * Its device isn't booted (or it has none): a picker of `devices`, booted first, on `pick` (its own, else the first no
   * other tile shows), and a Boot button. `mine` says the pick is its own device; `anyBooted` whether some device is;
   * `taken` the devices other tiles on the board show, which it can't take.
   */
  | { kind: 'not-booted'; devices: SimulatorDevice[]; pick: SimulatorDevice | undefined; mine: boolean; anyBooted: boolean; taken: readonly string[] }
  /** Booting, or booted with its screen on the way. */
  | { kind: 'starting'; device: SimulatorDevice; steps: StartStep[] }
  /** Its screen, live at `url`. */
  | { kind: 'live'; device: SimulatorDevice; url: string }
  /** Its live screen doesn't work, for `why`: its newest screenshot, or none before the first. */
  | { kind: 'view-only'; device: SimulatorDevice; why: SimulatorViewOnly['why']; still: { url: string; at: number } | null }
  /** Booted, but the ask for its screen failed (see `afterAsk`), or an older daemon's stream host gave up. */
  | { kind: 'broken'; device: SimulatorDevice };

/**
 * The tile showing device `udid` (`''` for none yet), given the simulators as last heard (null before the first) and the
 * devices other tiles on the board show (`taken`).
 */
export function simulatorTile({ simulators, udid, taken = [] }: { simulators: SimulatorsState | null; udid: string; taken?: readonly string[] }): SimulatorTileState {
  if (simulators === null) return { kind: 'loading' };
  if (simulators.xcode === 'missing') return { kind: 'no-xcode' };
  const devices = bootedFirst(simulators.devices);
  const own = udid === '' ? undefined : devices.find((each) => each.udid === udid);
  if (own === undefined || own.state === 'shutdown' || own.state === 'shutting-down') {
    const pick = own ?? devices.find((each) => !taken.includes(each.udid));
    return { kind: 'not-booted', devices, pick, mine: own !== undefined, anyBooted: devices.some((each) => each.state === 'booted'), taken };
  }
  const found: StartStep = { label: `Found it · ${own.runtime}`, done: true };
  if (own.state === 'booting') return { kind: 'starting', device: own, steps: [found, { label: 'Booting…', done: false }] };
  // `?? null`: a device from an older daemon has no `viewOnly`; its `broken` is the one that says no screen is coming.
  const viewOnly = own.viewOnly ?? null;
  if (viewOnly !== null) {
    const { why, stillAt } = viewOnly;
    return { kind: 'view-only', device: own, why, still: stillAt === null ? null : { url: stillUrl(own.udid, stillAt), at: stillAt } };
  }
  if ((own.stream as string) === 'broken') return { kind: 'broken', device: own };
  if (own.stream === 'live' && own.streamUrl !== null) return { kind: 'live', device: own, url: own.streamUrl };
  return { kind: 'starting', device: own, steps: [found, { label: 'Booted', done: true }, { label: 'Connecting to its screen…', done: false }] };
}

/**
 * `state`, given whether the tile's ask for its screen failed: then no screen is on its way, and the tile says so in place
 * of connecting to it. A screen that is live anyway (another window holds it) still shows.
 */
export function afterAsk(state: SimulatorTileState, failed: boolean): SimulatorTileState {
  return failed && state.kind === 'starting' && state.device.state === 'booted' ? { kind: 'broken', device: state.device } : state;
}

/** A tile whose device has booted or is booting: there is a device to shut down, and a screen to want once it is up. */
export function hasDeviceOn(state: SimulatorTileState): state is Extract<SimulatorTileState, { kind: 'starting' | 'live' | 'view-only' | 'broken' }> {
  return state.kind === 'starting' || state.kind === 'live' || state.kind === 'view-only' || state.kind === 'broken';
}

/** Where a simulator tile is: on the screen (in view, its window shown), folded, and open full screen. */
export interface SimulatorSeen {
  onScreen: boolean;
  folded: boolean;
  full: boolean;
}

/**
 * Whether a tile in `state`, seen as `seen`, holds its device's screen: only once the device has booted (a screen asked for
 * while it boots is refused, and the ask is made as it finishes), and only while the screen can be seen.
 */
export function wantsScreen(state: SimulatorTileState, { onScreen, folded, full }: SimulatorSeen): boolean {
  if (!hasDeviceOn(state)) return false;
  return state.device.state === 'booted' && ((onScreen && !folded) || full);
}

const ORDER: Record<SimulatorDevice['state'], number> = { booted: 0, booting: 1, 'shutting-down': 2, shutdown: 2 };

/** `devices` with the booted ones first, then the booting, then the rest, each group in its order. */
export function bootedFirst<Device extends Pick<SimulatorDevice, 'state'>>(devices: readonly Device[]): Device[] {
  return devices.toSorted((one, other) => ORDER[one.state] - ORDER[other.state]);
}

/** The device a simulator put on the board shows: the first booted one, or else the first there is. */
export function defaultSimulator(simulators: SimulatorsState | null): SimulatorDevice | undefined {
  if (simulators === null) return undefined;
  return simulators.devices.find((each) => each.state === 'booted') ?? simulators.devices[0];
}

/** A simulator tile's data for `device`, or for none yet. */
export function simulatorData(device: Pick<SimulatorDevice, 'udid' | 'name'> | undefined): SimulatorItemData {
  return { udid: device?.udid ?? '', deviceName: device?.name ?? '' };
}

/** The tile showing device `udid` among `items`, if there is one: a device is shown once on a board. */
export function simulatorOnBoard(items: readonly Pick<BoardItem, 'id' | 'kind' | 'data'>[], udid: string): string | undefined {
  if (udid === '') return undefined;
  return items.find((item) => item.kind === 'simulator' && item.data.udid === udid)?.id;
}

/** The devices that simulator tiles other than `id` among `items` show. */
export function simulatorsElsewhere(items: readonly Pick<BoardItem, 'id' | 'kind' | 'data'>[], id: string): string[] {
  return items.flatMap((item) => (item.kind === 'simulator' && item.id !== id && typeof item.data.udid === 'string' && item.data.udid !== '' ? [item.data.udid] : []));
}

/** A simulator tile's data as stored, read safely. */
export function simulatorItemData(data: Record<string, unknown>): SimulatorItemData {
  const driver = data.lastDriver as Partial<SimulatorDriver> | null | undefined;
  const huddle = data.huddle as Partial<SimulatorHuddle> | null | undefined;
  return {
    udid: typeof data.udid === 'string' ? data.udid : '',
    deviceName: typeof data.deviceName === 'string' ? data.deviceName : '',
    ...(typeof driver?.sessionId === 'string' && typeof driver.name === 'string' && { lastDriver: { sessionId: driver.sessionId, name: driver.name } }),
    ...(typeof huddle?.sessionId === 'string' && typeof huddle.name === 'string' && { huddle: { sessionId: huddle.sessionId, name: huddle.name } }),
  };
}

/** A simulator tile's head and foot: the name it shows, the word after it, and its foot line. */
export interface SimulatorFace {
  name: string;
  /** After the name: Live, Off, a problem, or nothing while it starts. */
  status: { tone: 'live' | 'off' | 'problem'; label: string } | undefined;
  foot: string;
  /** The agent its foot says drove the device last, while the device is on. */
  driver?: string;
}

/** A face's foot as one line of text: "iOS 26.1 · Builder drove it last". */
export function footText({ foot, driver }: Pick<SimulatorFace, 'foot' | 'driver'>): string {
  return [foot, driver === undefined ? '' : `${driver} ${DROVE_LAST}`].filter((part) => part !== '').join(' · ');
}

/** A face's foot for a tile put on the board from the huddle named `huddle`: which one it came from, in its iOS version's place. */
export const fromFace = (face: SimulatorFace, huddle: string | undefined): SimulatorFace => (huddle === undefined ? face : { ...face, foot: `From ${huddle}` });

/** What a foot says after the name of the agent that drove its device last. */
export const DROVE_LAST = 'drove it last';

/**
 * The head and foot of the tile in `state`, which keeps `deviceName` as its device's name for when it isn't listed, and
 * `driver` as the name of the agent that drove it last.
 */
export function simulatorFace(state: SimulatorTileState, deviceName: string, driver?: string): SimulatorFace {
  switch (state.kind) {
    case 'loading':
      return { name: deviceName || 'Simulator', status: undefined, foot: '' };
    case 'no-xcode':
      return { name: 'Simulator', status: { tone: 'off', label: 'Off' }, foot: '' };
    case 'not-booted':
      return {
        name: state.mine && state.pick !== undefined ? state.pick.name : 'Simulator',
        status: { tone: 'off', label: 'Off' },
        foot: state.devices.length === 1 ? '1 device' : `${state.devices.length} devices`,
      };
    case 'starting':
      // Its first step names the runtime already.
      return { name: state.device.name, status: undefined, foot: '', driver };
    case 'live':
      return { name: state.device.name, status: { tone: 'live', label: 'Live' }, foot: state.device.runtime, driver };
    case 'view-only':
      // Its notice, in the foot's place, says why.
      return { name: state.device.name, status: { tone: 'problem', label: 'View only' }, foot: '' };
    case 'broken':
      return { name: state.device.name, status: { tone: 'problem', label: 'No screen' }, foot: state.device.runtime, driver };
  }
}

/** How long ago a screenshot taken `at` was, to the second: a new one comes about once a second. */
export function stillAge(at: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1_000));
  return seconds < 60 ? `${seconds} s ago` : `${Math.floor(seconds / 60)} min ago`;
}

/** What a tile with no device booted says: that Xcode has none, that its own device is shut down, or that none is booted. */
export function notBootedTitle(state: Extract<SimulatorTileState, { kind: 'not-booted' }>): string {
  if (state.devices.length === 0) return 'No devices in Xcode';
  if (state.mine && state.pick !== undefined) return `${state.pick.name} is shut down`;
  return 'No simulator booted';
}

/** The line under that title: what to do. */
export function notBootedNote(state: Extract<SimulatorTileState, { kind: 'not-booted' }>): string {
  if (state.devices.length === 0) return 'Add one in Xcode: Window ▸ Devices and Simulators.';
  if (state.mine) return state.anyBooted ? 'Boot it again, or pick one that’s on.' : 'Boot it again, or pick another device.';
  return 'Pick a device to boot. An agent that boots one shows up here too.';
}
