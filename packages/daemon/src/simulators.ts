import { execFile } from 'node:child_process';
import { closeSync, openSync, unlinkSync } from 'node:fs';
import { cpus, homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  SIMULATOR_BUTTONS,
  SIMULATOR_ERROR,
  SIMULATOR_ORIENTATIONS,
  type DaemonMethods,
  type SimulatorDevice,
  type SimulatorDeviceState,
  type SimulatorDriver,
  type SimulatorInput,
  type SimulatorOrientation,
  type SimulatorsState,
  type SimulatorsUpdatedEvent,
  type SimulatorStream,
  type SimulatorStreamState,
  type SimulatorViewOnly,
} from './protocol.ts';
import type { BoardConnection } from './orchestrator-types.ts';
import { finiteNumberParam, invalidParams, oneOf, paramsObject, stringParam } from './params.ts';
import { RpcMethodError, type RpcHandlers } from './rpc.ts';
import { createSimulatorFallback } from './simulator-fallback.ts';
import { createSimulatorHost } from './simulator-host.ts';

/**
 * Xcode's simulators: listed, booted and shut down with `simctl`, their screens streamed by the stream host
 * (simulator-host.ts) and their input sent to it over its WebSocket.
 *
 * The host runs while anyone wants a screen: wants are held by device, connection and holder (a tile), and let go of
 * with `simulators.release`, a shutdown, or the connection closing. The first want starts the host, and letting go of
 * the last stops it. A device's boots and shutdowns run one at a time.
 *
 * A wanted device whose live screen doesn't work is view only (simulator-fallback.ts): screenshots, and no input.
 */
export interface Simulators {
  readonly handlers: RpcHandlers<SimulatorMethods, BoardConnection>;
  /** Notes that `driver` drove device `udid` last, until it is seen shut down. */
  drove(udid: string, driver: SimulatorDriver): void;
  /** The devices there are now, on or not, asking nothing of any of them; undefined with no Xcode. Rejects when they can't be listed. */
  udids(): Promise<Set<string> | undefined>;
  /** Stops the host, if it runs, and the screenshots, and closes every input channel. */
  stop(): Promise<void>;
}

/** The two that move a device between a huddle and the board are simulator-tabs.ts's. */
type SimulatorMethods = Pick<DaemonMethods, Exclude<Extract<keyof DaemonMethods, `simulators.${string}`>, 'simulators.putOnBoard' | 'simulators.bringBack'>>;

export interface SimulatorsOptions {
  broadcast: (event: SimulatorsUpdatedEvent) => void;
  /** The `xcrun` and `xcode-select` to run: fakes in tests. */
  xcrun?: string;
  xcodeSelect?: string;
  platform?: NodeJS.Platform;
  /** serve-sim's middleware module, or a fake one, and what the stream host's child adds to its environment. */
  middlewareUrl?: string;
  hostEnv?: Record<string, string>;
  /** How long input waits for the simulator's screen to have a size. */
  inputReadyMs?: number;
  /** How long `xcode-select` has to answer. */
  xcodeSelectMs?: number;
  /** Where screenshots go: by default where the Simulator app saves its own, else the Desktop. */
  screenshotFolder?: string;
  /** Where the screenshots of view-only devices go, for the app to show. */
  stillsFolder: string;
  /** Whether this Mac is Intel. Tests say. */
  intel?: boolean;
  /** The fallback's times. Tests shorten them. */
  fallbackMs?: { noFrame?: number; firstFrame?: number; probeEvery?: number; stillEvery?: number };
  log?: (line: string) => void;
}

const XCRUN = '/usr/bin/xcrun';
const XCODE_SELECT = '/usr/bin/xcode-select';
/** What `xcrun` answers with no simctl: only the Command Line Tools, or no developer tools at all. */
const NO_SIMCTL = /unable to find utility|xcode-select: error|CommandLineTools/;
/** What `xcode-select -p` answers with no developer folder. */
const NO_DEVELOPER_FOLDER = /unable to get active developer directory/i;
const XCODE_SELECT_MS = 5_000;
const INPUT_READY_MS = 10_000;
const CONFIG_POLL_MS = 100;
const DEVICE_HUB_FLAG = 'com.apple.coredevice.dtuhidd.active';
const DEFAULTS = '/usr/bin/defaults';
const SCREENSHOT_MS = 15_000;

type Change = 'boot' | 'shutdown';

/**
 * Each change: what the device shows while it runs, the state that makes it no-op, and simctl's refusals: of a device
 * already in that state, and of one someone else has on its way there.
 */
const CHANGES = {
  boot: { to: 'booting', settled: 'booted', already: 'current state: Booted', underWay: 'current state: Booting', timeoutMs: 120_000 },
  shutdown: { to: 'shutting-down', settled: 'shutdown', already: 'current state: Shutdown', underWay: 'current state: Shutting Down', timeoutMs: 60_000 },
} as const satisfies Record<Change, { to: SimulatorDeviceState; settled: SimulatorDeviceState; already: string; underWay: string; timeoutMs: number }>;

/** serve-sim's input frames: a tag byte, then JSON. */
const INPUT_TAG = { touch: 0x03, button: 0x04, key: 0x06, rotate: 0x07, scroll: 0x0b } as const;

interface SimctlDevice {
  udid: string;
  name: string;
  runtime: string;
  state: SimulatorDeviceState;
  deviceHub: boolean | null;
}

interface InputChannel {
  /** The device's `deviceBase` on the host it opened on. */
  readonly base: string;
  send(frame: Uint8Array<ArrayBuffer>): Promise<void>;
  /** The orientation a quarter turn clockwise from the one last sent, or, before any, from the one the host's `config` reports. */
  turnedRight(): Promise<SimulatorOrientation>;
  /** Notes that the phone was turned to `orientation`. */
  rotated(orientation: SimulatorOrientation): void;
  close(): void;
}

export function createSimulators(options: SimulatorsOptions): Simulators {
  const xcrun = options.xcrun ?? XCRUN;
  const xcodeSelect = options.xcodeSelect ?? XCODE_SELECT;
  const platform = options.platform ?? process.platform;
  const log = options.log ?? (() => {});
  const inputReadyMs = options.inputReadyMs ?? INPUT_READY_MS;
  const xcodeSelectMs = options.xcodeSelectMs ?? XCODE_SELECT_MS;
  const host = createSimulatorHost({ middlewareUrl: options.middlewareUrl ?? serveSimUrl(), env: options.hostEnv, log });

  let xcode: SimulatorsState['xcode'] = 'installed';
  let devices: SimctlDevice[] = [];
  /** The newest `refresh` started, and the newest whose list was kept: an older one finishing later is dropped. */
  let refreshesStarted = 0;
  let refreshKept = 0;
  /** Device Hub's flag for each booted device, read once a boot and again by `simulators.list`. */
  const deviceHubs = new Map<string, boolean | null>();
  /** Devices this daemon booted, until they are seen shut down. */
  const bootedHere = new Set<string>();
  /** Who drove each device last, until it is seen shut down. */
  const drivers = new Map<string, SimulatorDriver>();
  /** The boot or shutdown this daemon has under way per device, shown until `simctl list` catches up. */
  const changing = new Map<string, { to: 'booting' | 'shutting-down' }>();
  /** Each device's latest boot or shutdown, queued behind the one before. */
  const changes = new Map<string, { change: Change; done: Promise<SimulatorsState> }>();
  /** Who wants each device's screen: its connections, and the holders on each. */
  const holds = new Map<string, Map<BoardConnection, Set<string>>>();
  const watched = new WeakSet<BoardConnection>();
  const channels = new Map<string, InputChannel>();
  let lastSent = '';
  const fallback = createSimulatorFallback({
    folder: options.stillsFolder,
    intel: options.intel ?? isIntelMac(),
    startHost: () => {
      if (holds.size > 0) void host.start();
    },
    hostBroken: () => host.state === 'broken',
    streamUrl: (udid) => hostUrl(udid),
    isBooted: async (udid) => {
      const state = await refresh().catch(() => null);
      return state?.devices.find((each) => each.udid === udid)?.state === 'booted';
    },
    takeStill: async (udid, path) => (await simctl(['io', udid, 'screenshot', '--type=jpeg', path], SCREENSHOT_MS)).ok,
    changed: () => publish(),
    log,
    noFrameMs: options.fallbackMs?.noFrame,
    firstFrameMs: options.fallbackMs?.firstFrame,
    probeEveryMs: options.fallbackMs?.probeEvery,
    stillEveryMs: options.fallbackMs?.stillEvery,
  });

  /** Where the stream host serves a device's screen, or null while it isn't up. */
  const hostUrl = (udid: string) => {
    const base = host.deviceBase(udid);
    return base === null ? null : `http://${base}/stream.mjpeg`;
  };

  const streamOf = (udid: string, viewOnly: SimulatorViewOnly | null): SimulatorStreamState => {
    if (!holds.has(udid)) return 'off';
    return viewOnly !== null || host.state === 'broken' ? 'view-only' : host.state;
  };

  /** Keeps `next` as the devices there are. */
  const setDevices = (next: SimctlDevice[]) => {
    devices = next;
    fallback.listed(new Set(next.filter((device) => device.state === 'booted').map((device) => device.udid)));
  };

  const snapshot = (): SimulatorsState => ({
    xcode,
    devices: devices.map((device): SimulatorDevice => {
      const viewOnly = fallback.viewOnly(device.udid);
      const driver = drivers.get(device.udid);
      const stream = streamOf(device.udid, viewOnly);
      const to = changing.get(device.udid)?.to;
      const state = device.state === 'shutdown' && to === 'booting'
        ? 'booting'
        : device.state === 'booted' && to === 'shutting-down'
          ? 'shutting-down'
          : device.state;
      return {
        ...device,
        state,
        stream,
        streamUrl: stream === 'live' ? hostUrl(device.udid) : null,
        viewOnly,
        bootedHere: bootedHere.has(device.udid),
        ...(driver === undefined ? {} : { lastDriver: driver }),
      };
    }),
  });

  const streamNow = (udid: string): SimulatorStream => {
    const device = snapshot().devices.find((each) => each.udid === udid);
    return { stream: device?.stream ?? 'off', url: device?.streamUrl ?? null };
  };

  /** Sends `simulators.updated` when anything a client sees has changed; returns the state either way. */
  const publish = (): SimulatorsState => {
    const state = snapshot();
    const text = JSON.stringify(state);
    if (text !== lastSent) {
      lastSent = text;
      options.broadcast({ type: 'simulators.updated', simulators: state });
    }
    return state;
  };

  host.onChange(() => {
    fallback.hostChanged();
    // A channel is bound to the host it opened on: one that started again has another port and token.
    for (const [udid, channel] of channels) {
      if (channel.base !== host.deviceBase(udid)) {
        channel.close();
        channels.delete(udid);
      }
    }
    publish();
  });

  const simctl = (args: string[], timeoutMs: number) => run(xcrun, ['simctl', ...args], timeoutMs);

  /**
   * Whether Xcode, with its simctl, is installed: never by running `xcrun` where that would offer to install tools. Only
   * a clear answer is a no (no developer folder, or the Command Line Tools'); no answer, or any other failure, throws.
   */
  const hasXcode = async (): Promise<boolean> => {
    if (platform !== 'darwin') return false;
    const selected = await run(xcodeSelect, ['-p'], xcodeSelectMs);
    if (selected.ok) return !selected.stdout.includes('/CommandLineTools');
    if (NO_DEVELOPER_FOLDER.test(selected.stderr)) return false;
    throw new RpcMethodError(SIMULATOR_ERROR.failed, `xcode-select failed: ${lastLine(selected.stderr)}`);
  };

  /** What `simctl list` says now; undefined with no Xcode. */
  const listNow = async (): Promise<SimctlDevice[] | undefined> => {
    if (!(await hasXcode())) return undefined;
    const listed = await simctl(['list', '-j'], 15_000);
    if (listed.ok) return parseSimctlList(listed.stdout);
    if (NO_SIMCTL.test(listed.stderr)) return undefined;
    throw new RpcMethodError(SIMULATOR_ERROR.failed, `simctl list failed: ${lastLine(listed.stderr)}`);
  };

  /**
   * Lists the devices again and publishes them. Device Hub's flag is read for a booted device not read since it booted,
   * and for `readHub` (one device, or `all`). A refresh that finishes after a newer one has kept its list keeps nothing.
   */
  const refresh = async (readHub?: string): Promise<SimulatorsState> => {
    const mine = ++refreshesStarted;
    const keep = (next: SimctlDevice[], xcodeNow: SimulatorsState['xcode'], hubs: Map<string, boolean | null>) => {
      if (mine < refreshKept) return publish();
      refreshKept = mine;
      xcode = xcodeNow;
      setDevices(next);
      const booted = new Set(next.filter((device) => device.state === 'booted' || device.state === 'booting').map((device) => device.udid));
      for (const udid of [...deviceHubs.keys()]) if (!booted.has(udid)) deviceHubs.delete(udid);
      for (const udid of [...bootedHere]) if (!booted.has(udid)) bootedHere.delete(udid);
      for (const udid of [...drivers.keys()]) if (!booted.has(udid)) drivers.delete(udid);
      for (const [udid, hub] of hubs) deviceHubs.set(udid, hub);
      for (const device of next) device.deviceHub = device.state === 'booted' ? (deviceHubs.get(device.udid) ?? null) : null;
      return publish();
    };
    const found = await listNow();
    if (found === undefined) return keep([], 'missing', new Map());
    const hubs = new Map<string, boolean | null>();
    await Promise.all(
      found
        .filter((device) => device.state === 'booted' && (readHub === 'all' || readHub === device.udid || !deviceHubs.has(device.udid)))
        .map(async (device) => hubs.set(device.udid, await readDeviceHub(device.udid))),
    );
    return keep(found, 'installed', hubs);
  };

  /** Device Hub's flag: read, never repaired (serve-sim's repair restarts SpringBoard, closing the user's app). */
  const readDeviceHub = async (udid: string): Promise<boolean | null> => {
    const read = await simctl(['spawn', udid, 'notifyutil', '-g', DEVICE_HUB_FLAG], 5_000);
    const value = read.ok ? read.stdout.trim().split(/\s+/).at(-1) : undefined;
    return value === '1' ? true : value === '0' ? false : null;
  };

  const deviceOf = (udid: string, state: SimulatorsState): SimulatorDevice => {
    if (state.xcode === 'missing') throw new RpcMethodError(SIMULATOR_ERROR.noXcode, "Xcode isn't installed");
    const device = state.devices.find((each) => each.udid === udid);
    if (device === undefined) throw new RpcMethodError(SIMULATOR_ERROR.unknownDevice, `No simulator ${udid}`);
    return device;
  };

  /** Lets go of a device's wants: every one, a connection's, or one holder's on a connection. */
  const letGo = async (udid: string, connection?: BoardConnection, holder?: string) => {
    const held = holds.get(udid);
    if (held === undefined) return;
    if (connection === undefined) held.clear();
    else if (holder === undefined) held.delete(connection);
    else {
      const holders = held.get(connection);
      holders?.delete(holder);
      if (holders?.size === 0) held.delete(connection);
    }
    if (held.size > 0) return;
    holds.delete(udid);
    fallback.unfollow(udid);
    channels.get(udid)?.close();
    channels.delete(udid);
    if (holds.size === 0) await host.stop();
    publish();
  };

  const hold = (udid: string, connection: BoardConnection, holder: string) => {
    const held = holds.get(udid) ?? new Map<BoardConnection, Set<string>>();
    holds.set(udid, held);
    const holders = held.get(connection) ?? new Set<string>();
    held.set(connection, holders);
    holders.add(holder);
    fallback.follow(udid);
    if (!watched.has(connection)) {
      watched.add(connection);
      connection.closed?.addEventListener('abort', () => {
        for (const each of [...holds.keys()]) void letGo(each, connection);
      });
    }
  };

  /** Where the Simulator app saves its screenshots (its "Save to" setting), else the Desktop. */
  const screenshotFolder = async (): Promise<string> => {
    if (options.screenshotFolder !== undefined) return options.screenshotFolder;
    const read = await run(DEFAULTS, ['read', 'com.apple.iphonesimulator', 'ScreenShotSaveLocation'], 5_000);
    return screenshotsIn(read.ok ? read.stdout.trim() : '', homedir());
  };

  const isHeld = (udid: string, connection: BoardConnection, holder: string) => holds.get(udid)?.get(connection)?.has(holder) === true;

  /**
   * Boots or shuts down a device, after any boot or shutdown of it already asked for. The same change asked for again
   * while one is queued or under way joins it.
   */
  const queueChange = (udid: string, change: Change): Promise<SimulatorsState> => {
    const last = changes.get(udid);
    if (last?.change === change) return last.done;
    const done = (last?.done ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => applyChange(udid, change));
    const entry = { change, done };
    changes.set(udid, entry);
    done
      .catch(() => undefined)
      .finally(() => {
        if (changes.get(udid) === entry) changes.delete(udid);
      });
    return done;
  };

  /**
   * Keeps the state simctl just left a device in, until the next list says more. It counts as a list of its own, so one
   * that began before the change finished is dropped.
   */
  const settle = (udid: string, state: SimulatorDeviceState) => {
    refreshKept = ++refreshesStarted;
    deviceHubs.delete(udid);
    setDevices(devices.map((device) => (device.udid === udid ? { ...device, state, deviceHub: null } : device)));
  };

  const applyChange = async (udid: string, change: Change): Promise<SimulatorsState> => {
    const { to, settled, already, underWay, timeoutMs } = CHANGES[change];
    const device = deviceOf(udid, await refresh(udid));
    let reached = device.state === settled;
    if (!reached) {
      const mark = { to };
      changing.set(udid, mark);
      publish();
      const done = await simctl([change, udid], timeoutMs).finally(() => {
        if (changing.get(udid) === mark) changing.delete(udid);
      });
      reached = done.ok || done.stderr.includes(already);
      if (!reached && !done.stderr.includes(underWay)) {
        // Clients last heard that it was under way. One that ran out of time may be yet, so the devices are listed again.
        await refresh(udid).catch(publish);
        throw new RpcMethodError(SIMULATOR_ERROR.failed, `simctl ${change} failed: ${lastLine(done.stderr)}`);
      }
      if (change === 'boot' && done.ok) bootedHere.add(udid);
      if (reached) settle(udid, settled);
    }
    if (change === 'shutdown') {
      bootedHere.delete(udid);
      await letGo(udid);
    }
    try {
      return await refresh(udid);
    } catch (error) {
      const state = publish();
      // Someone else's change, not known to have finished: failing tells the user, who can ask again.
      if (!reached) throw error;
      // The device got there, whether or not the devices can be listed after it.
      log(`simulators: no list after ${change} ${udid}: ${(error as Error).message}`);
      return state;
    }
  };

  const handlers: RpcHandlers<SimulatorMethods, BoardConnection> = {
    'simulators.list': () => refresh('all'),
    'simulators.boot': (params) => queueChange(udidParam(params), 'boot'),
    'simulators.shutdown': (params) => queueChange(udidParam(params), 'shutdown'),
    'simulators.stream': async (params, connection): Promise<SimulatorStream> => {
      const udid = udidParam(params);
      const holder = holderParam(params);
      const device = deviceOf(udid, await refresh(udid));
      if (device.state !== 'booted') throw new RpcMethodError(SIMULATOR_ERROR.notBooted, `${device.name} isn't booted`);
      hold(udid, connection, holder);
      publish();
      if (fallback.viewOnly(udid) === null) await host.start();
      // Let go of while it started (a release, a shutdown, the connection gone): no screen for it.
      if (!isHeld(udid, connection, holder)) return { stream: 'off', url: null };
      return streamNow(udid);
    },
    'simulators.tryLive': async (params) => {
      const udid = udidParam(params);
      if (fallback.viewOnly(udid) !== null) {
        await fallback.tryLive(async () => {
          await host.stop();
          // Every screen may have been let go of while it stopped.
          if (holds.size > 0) await host.start();
        });
      }
      return streamNow(udid);
    },
    'simulators.release': async (params, connection) => {
      await letGo(udidParam(params), connection, holderParam(params));
      return null;
    },
    'simulators.screenshot': async (params) => {
      const udid = udidParam(params);
      const device = deviceOf(udid, await refresh(udid));
      if (device.state !== 'booted') throw new RpcMethodError(SIMULATOR_ERROR.notBooted, `${device.name} isn't booted`);
      const path = claimFile(await screenshotFolder(), `Simulator Screenshot - ${safeName(device.name)} - ${stamp(new Date())}`);
      const taken = await simctl(['io', udid, 'screenshot', path], SCREENSHOT_MS);
      if (!taken.ok) {
        unlinkQuietly(path);
        throw new RpcMethodError(SIMULATOR_ERROR.failed, `simctl screenshot failed: ${lastLine(taken.stderr)}`);
      }
      return { path };
    },
    'simulators.input': async (params) => {
      const p = paramsObject(params);
      const udid = stringParam(p, 'udid');
      const input = inputParam(p.input);
      const device = deviceOf(udid, snapshot());
      if (device.state !== 'booted') throw new RpcMethodError(SIMULATOR_ERROR.notBooted, `${device.name} isn't booted`);
      const base = host.deviceBase(udid);
      if (device.stream !== 'live' || base === null) {
        throw new RpcMethodError(SIMULATOR_ERROR.notStreaming, `${device.name}'s screen isn't streaming`);
      }
      let channel = channels.get(udid);
      if (channel === undefined) {
        const opened = openInputChannel(base, inputReadyMs, () => {
          if (channels.get(udid) === opened) channels.delete(udid);
        });
        channel = opened;
        channels.set(udid, opened);
      }
      if (input.kind === 'turn') {
        const orientation = await channel.turnedRight();
        await channel.send(encodeInput({ kind: 'rotate', orientation }));
        return null;
      }
      if (input.kind === 'rotate') channel.rotated(input.orientation);
      await channel.send(encodeInput(input));
      return null;
    },
  };

  return {
    handlers,
    drove(udid, driver) {
      drivers.set(udid, driver);
      publish();
    },
    udids: async () => {
      const found = await listNow();
      return found && new Set(found.map((device) => device.udid));
    },
    async stop() {
      holds.clear();
      fallback.stop();
      for (const channel of channels.values()) channel.close();
      channels.clear();
      await host.stop();
    },
  };
}

/** By its processor too: on Apple silicon, a Node run under Rosetta says `x64`, but its processor is "VirtualApple". */
const isIntelMac = () => process.arch === 'x64' && !(cpus()[0]?.model ?? '').includes('Apple');

/** The devices in `simctl list -j`'s output, booted first, then by name; unavailable ones left out. */
export function parseSimctlList(json: string): SimctlDevice[] {
  const list = JSON.parse(json) as {
    runtimes?: Array<{ identifier?: unknown; name?: unknown }>;
    devices?: Record<string, Array<{ udid?: unknown; name?: unknown; state?: unknown; isAvailable?: unknown }>>;
  };
  const runtimeNames = new Map<string, string>();
  for (const runtime of list.runtimes ?? []) {
    if (typeof runtime.identifier === 'string' && typeof runtime.name === 'string') runtimeNames.set(runtime.identifier, runtime.name);
  }
  const devices: SimctlDevice[] = [];
  for (const [runtime, listed] of Object.entries(list.devices ?? {})) {
    for (const device of listed) {
      if (device.isAvailable === false || typeof device.udid !== 'string' || typeof device.name !== 'string') continue;
      devices.push({
        udid: device.udid,
        name: device.name,
        runtime: runtimeNames.get(runtime) ?? runtimeName(runtime),
        state: deviceState(device.state),
        deviceHub: null,
      });
    }
  }
  const rank = (state: SimulatorDeviceState) => (state === 'booted' ? 0 : 1);
  return devices.sort((a, b) => rank(a.state) - rank(b.state) || a.name.localeCompare(b.name) || a.udid.localeCompare(b.udid));
}

/** "com.apple.CoreSimulator.SimRuntime.iOS-27-2" as "iOS 27.2", for a runtime `simctl` lists no longer. */
function runtimeName(identifier: string): string {
  const [platform = identifier, ...version] = identifier.replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, '').split('-');
  return version.length === 0 ? platform : `${platform} ${version.join('.')}`;
}

function deviceState(state: unknown): SimulatorDeviceState {
  if (state === 'Booted') return 'booted';
  if (state === 'Booting') return 'booting';
  if (state === 'Shutting Down') return 'shutting-down';
  return 'shutdown';
}

function udidParam(params: unknown): string {
  const udid = stringParam(paramsObject(params), 'udid');
  if (!/^[A-Za-z0-9-]{1,64}$/.test(udid)) throw invalidParams('udid must be a simulator UDID');
  return udid;
}

/** Who on a connection wants a screen: a tile's id, say. */
function holderParam(params: unknown): string {
  const holder = stringParam(paramsObject(params), 'holder');
  if (holder.length === 0 || holder.length > 200) throw invalidParams('holder must be 1 to 200 characters');
  return holder;
}

/** A point on the screen, 0 to 1 across it. */
function unitParam(fields: Record<string, unknown>, name: string): number {
  const value = finiteNumberParam(fields, name);
  if (value < 0 || value > 1) throw invalidParams(`input.${name} must be from 0 to 1`);
  return value;
}

function inputParam(value: unknown): SimulatorInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalidParams('input must be an object');
  const fields = value as Record<string, unknown>;
  const kind = oneOf(fields, 'kind', ['touch', 'button', 'key', 'scroll', 'rotate', 'turn'] as const);
  switch (kind) {
    case 'touch':
      return { kind, phase: oneOf(fields, 'phase', ['begin', 'move', 'end'] as const), x: unitParam(fields, 'x'), y: unitParam(fields, 'y') };
    case 'button':
      return { kind, button: oneOf(fields, 'button', SIMULATOR_BUTTONS) };
    case 'key': {
      const usage = fields.usage;
      if (!Number.isInteger(usage) || (usage as number) < 0 || (usage as number) > 0xffff) throw invalidParams('input.usage must be a HID usage code');
      return { kind, phase: oneOf(fields, 'phase', ['down', 'up'] as const), usage: usage as number };
    }
    case 'scroll':
      return {
        kind,
        dx: finiteNumberParam(fields, 'dx'),
        dy: finiteNumberParam(fields, 'dy'),
        ...(fields.x === undefined ? {} : { x: unitParam(fields, 'x') }),
        ...(fields.y === undefined ? {} : { y: unitParam(fields, 'y') }),
      };
    case 'rotate':
      return { kind, orientation: oneOf(fields, 'orientation', SIMULATOR_ORIENTATIONS) };
    case 'turn':
      return { kind };
  }
}

const TURNED_RIGHT: Record<SimulatorOrientation, SimulatorOrientation> = {
  portrait: 'landscape_right',
  landscape_right: 'portrait_upside_down',
  portrait_upside_down: 'landscape_left',
  landscape_left: 'portrait',
};

/** `input` as serve-sim's WebSocket takes it: a tag byte, then JSON. A turn goes as the rotate it comes to. */
export function encodeInput(input: Exclude<SimulatorInput, { kind: 'turn' }>): Uint8Array<ArrayBuffer> {
  const [tag, body] = ((): [number, object] => {
    switch (input.kind) {
      case 'touch':
        return [INPUT_TAG.touch, { type: input.phase, x: input.x, y: input.y }];
      case 'button':
        return [INPUT_TAG.button, { button: input.button }];
      case 'key':
        return [INPUT_TAG.key, { type: input.phase, usage: input.usage }];
      case 'scroll':
        return [INPUT_TAG.scroll, { dx: input.dx, dy: input.dy, x: input.x, y: input.y }];
      case 'rotate':
        return [INPUT_TAG.rotate, { orientation: input.orientation }];
    }
  })();
  const json = new TextEncoder().encode(JSON.stringify(body));
  const frame = new Uint8Array(json.length + 1);
  frame[0] = tag;
  frame.set(json, 1);
  return frame;
}

/**
 * A device's input WebSocket, opened from the daemon at the device's `base` on the stream host: from Node, so with no
 * Origin header, the only kind the stream host lets upgrade. Frames wait, in order, until the socket is open and the
 * device's `config` reports a screen with a width: before then serve-sim drops them. If that takes longer than `readyMs`,
 * or the socket closes, what waits fails and the channel ends; the next input opens another.
 */
function openInputChannel(base: string, readyMs: number, ended: () => void): InputChannel {
  const socket = new WebSocket(`ws://${base}/ws`);
  socket.binaryType = 'arraybuffer';
  let waiting: Array<{ frame: Uint8Array<ArrayBuffer>; resolve: () => void; reject: (error: Error) => void }> = [];
  let ready = false;
  let over = false;

  let fail: (error: Error) => void = () => {};
  const closed = new Promise<never>((_resolve, reject) => (fail = reject));
  closed.catch(() => {});
  const end = (why: string) => {
    if (over) return;
    over = true;
    fail(new RpcMethodError(SIMULATOR_ERROR.failed, why));
    clearTimeout(timer);
    const failed = waiting;
    waiting = [];
    for (const each of failed) each.reject(new RpcMethodError(SIMULATOR_ERROR.failed, why));
    if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN) socket.close();
    ended();
  };
  const flush = () => {
    if (!ready || over) return;
    const sending = waiting;
    waiting = [];
    for (const each of sending) {
      socket.send(each.frame);
      each.resolve();
    }
  };
  const timer = setTimeout(() => end(`The simulator's screen had no size within ${readyMs} ms: input was not sent`), readyMs);
  timer.unref();

  const opened = new Promise<void>((resolve) => socket.addEventListener('open', () => resolve()));
  socket.addEventListener('close', () => end("The simulator's input closed"));
  socket.addEventListener('error', () => end("The simulator's input couldn't connect"));

  let reported: SimulatorOrientation = 'portrait';
  const sized = (async () => {
    while (!over) {
      try {
        const config = (await (await fetch(`http://${base}/config`)).json()) as { width?: unknown; orientation?: unknown };
        if (SIMULATOR_ORIENTATIONS.includes(config.orientation as SimulatorOrientation)) reported = config.orientation as SimulatorOrientation;
        if (typeof config.width === 'number' && config.width > 0) return;
      } catch {
        // Not answering yet: ask again.
      }
      await new Promise((resolve) => setTimeout(resolve, CONFIG_POLL_MS));
    }
  })();

  const readied = Promise.all([opened, sized]).then(() => {
    if (over) return;
    clearTimeout(timer);
    ready = true;
    flush();
  });
  // Turns wait for the host's orientation, then each starts from the last: two quick presses turn twice.
  let orientation: Promise<SimulatorOrientation> = Promise.race([readied.then(() => reported), closed]);
  // A channel that ends before it is ready, with no turn waiting, rejects with no one to hear it.
  orientation.catch(() => {});

  return {
    base,
    send(frame) {
      if (over) return Promise.reject(new RpcMethodError(SIMULATOR_ERROR.failed, "The simulator's input closed"));
      return new Promise((resolve, reject) => {
        waiting.push({ frame, resolve, reject });
        flush();
      });
    },
    turnedRight() {
      orientation = orientation.then((from) => TURNED_RIGHT[from]);
      return orientation;
    },
    rotated(to) {
      orientation = Promise.resolve(to);
    },
    close: () => end("The simulator's input closed"),
  };
}

/** serve-sim's middleware module. Not found (a broken install), the host fails to start, twice, and is `broken`. */
function serveSimUrl(): string {
  try {
    return import.meta.resolve('serve-sim/middleware');
  } catch {
    return 'serve-sim:not-installed';
  }
}

/** Runs a tool to its end, or for `timeoutMs`. `stderr` says why it failed, even when the tool itself said nothing. */
function run(file: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      // `killed` is set only by the timeout: too much output also ends the tool, but as an error with a code.
      const reason = error?.killed === true ? `no answer in ${timeoutMs / 1000} seconds` : (error?.message ?? '');
      resolve({ ok: error === null, stdout, stderr: stderr || reason });
    });
  });
}

/**
 * The folder the Simulator app's "Save to" setting `saved` names, `~` as `home`; the Desktop when it names none, or
 * one that isn't a whole path.
 */
export function screenshotsIn(saved: string, home: string): string {
  const expanded = saved === '~' ? home : saved.startsWith('~/') ? join(home, saved.slice(2)) : saved;
  return isAbsolute(expanded) ? expanded : join(home, 'Desktop');
}

/** A time as the Simulator app names its screenshots: `2026-12-14 at 09.41.07`, local time. */
function stamp(at: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} at ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}`;
}

/** A device's name as part of a file name: no slashes or colons. */
function safeName(name: string): string {
  return name.replace(/[/:]/g, '-');
}

/**
 * A new PNG named `base` in `folder`, made empty so no other screenshot takes its name; ` 2`, ` 3`… after it when
 * taken.
 */
function claimFile(folder: string, base: string): string {
  for (let n = 1; ; n += 1) {
    const path = join(folder, `${base}${n === 1 ? '' : ` ${n}`}.png`);
    try {
      closeSync(openSync(path, 'wx'));
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || n >= 100) {
        throw new RpcMethodError(SIMULATOR_ERROR.failed, `Can't save a screenshot in ${folder}: ${(error as Error).message}`);
      }
    }
  }
}

function unlinkQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Gone already.
  }
}

function lastLine(text: string): string {
  return text.trim().split('\n').at(-1) ?? '';
}
