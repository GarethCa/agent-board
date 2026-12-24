// Xcode's simulators through the daemon: listed, booted and shut down with (a fake) simctl, their screens streamed by
// the stream host while a connection wants one, and input held until the screen has a size.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir } from './helpers.ts';
import {
  createFakeServeSim,
  createFakeSimctl,
  fakeSimctlState,
  IPAD,
  IPHONE,
  tempDir,
  type FakeServeSim,
  type FakeSimctl,
  type FakeSimctlState,
} from './simulator-fakes.ts';
import { SIMULATOR_ERROR, SIMULATOR_STILLS_FOLDER, simulatorStillFile, type DaemonEvent, type SimulatorDevice, type SimulatorsState, type SimulatorsUpdatedEvent } from '../src/protocol.ts';
import { encodeInput, parseSimctlList, screenshotsIn } from '../src/simulators.ts';
import type { DaemonClient } from '../src/client.ts';

async function startSimulators(
  options: { simctl?: FakeSimctl; inputReadyMs?: number; xcodeSelectMs?: number; platform?: NodeJS.Platform; screenshotFolder?: string; intel?: boolean; noFrameMs?: number; firstFrameMs?: number } = {},
) {
  const simctl = options.simctl ?? createFakeSimctl();
  const serveSim = createFakeServeSim();
  const dataDir = tempDataDir();
  const daemon = await startTestDaemon({
    dataDir,
    simulators: {
      xcrun: simctl.xcrun,
      xcodeSelect: simctl.xcodeSelect,
      platform: options.platform ?? 'darwin',
      middlewareUrl: serveSim.middlewareUrl,
      hostEnv: serveSim.env,
      inputReadyMs: options.inputReadyMs,
      xcodeSelectMs: options.xcodeSelectMs,
      screenshotFolder: options.screenshotFolder,
      intel: options.intel ?? false,
      fallbackMs: { noFrame: options.noFrameMs, firstFrame: options.firstFrameMs, probeEvery: 50, stillEvery: 50 },
    },
  });
  const client = await connectTestClient(daemon);
  return { daemon, client, simctl, serveSim, dataDir, events: recordEvents(client) };
}

/** The stream host's PIDs, oldest first, as the fake middleware logged them. */
const hostPids = (serveSim: FakeServeSim) =>
  serveSim.requests().flatMap((entry) => (typeof entry.pid === 'number' ? [entry.pid] : []));

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 150 && isRunning(pid); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  return !isRunning(pid);
}

const isSimulators = (event: DaemonEvent): event is SimulatorsUpdatedEvent => event.type === 'simulators.updated';

function streamOf(event: SimulatorsUpdatedEvent, udid: string) {
  return event.simulators.devices.find((device) => device.udid === udid)?.stream;
}

describe('simulators.list', () => {
  it('lists Xcode’s simulators, booted first, with their runtime and Device Hub flag', async () => {
    const simctl = createFakeSimctl({
      ...fakeSimctlState(),
      devices: [
        ...fakeSimctlState().devices,
        { udid: 'GONE-0001', name: 'iPhone 8', runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-16-4', state: 'Shutdown', isAvailable: false },
        { udid: 'OLD-0001', name: 'Apple Watch', runtime: 'com.apple.CoreSimulator.SimRuntime.watchOS-11-0', state: 'Shutdown' },
      ],
    });
    const { client } = await startSimulators({ simctl });
    expect(await client.call('simulators.list')).toEqual({
      xcode: 'installed',
      devices: [
        { udid: IPHONE, name: 'iPhone 17 Pro', runtime: 'iOS 27.2', state: 'booted', stream: 'off', streamUrl: null, viewOnly: null, deviceHub: false, bootedHere: false },
        { udid: 'OLD-0001', name: 'Apple Watch', runtime: 'watchOS 11.0', state: 'shutdown', stream: 'off', streamUrl: null, viewOnly: null, deviceHub: null, bootedHere: false },
        { udid: IPAD, name: 'iPad Air', runtime: 'iOS 27.2', state: 'shutdown', stream: 'off', streamUrl: null, viewOnly: null, deviceHub: null, bootedHere: false },
      ],
    });
    // The flag is read for booted devices only, and never written.
    expect(simctl.calls().filter((call) => call.includes('spawn'))).toEqual([
      ['xcrun', 'simctl', 'spawn', IPHONE, 'notifyutil', '-g', 'com.apple.coredevice.dtuhidd.active'],
    ]);
  });

  it('reports Device Hub owning a simulator’s input, and unknown where the runtime doesn’t say', async () => {
    const state = fakeSimctlState();
    state.devices = state.devices.map((device) => ({ ...device, state: 'Booted' as const, deviceHub: device.udid === IPHONE ? true : null }));
    const { client } = await startSimulators({ simctl: createFakeSimctl(state) });
    const { devices } = await client.call('simulators.list');
    expect(devices.map((device) => [device.udid, device.deviceHub])).toEqual([
      [IPAD, null],
      [IPHONE, true],
    ]);
  });

  it('says Xcode isn’t installed, without running xcrun, on a Mac without it or with only its command line tools', async () => {
    const without: Array<Partial<FakeSimctlState>> = [
      { xcode: 'missing' },
      { xcode: 'command-line-tools' },
      // The same answer as 'missing', in the tool's other wording.
      { xcodeSelectFails: 'xcode-select: error: unable to get active developer directory, use `sudo xcode-select --switch path/to/Xcode.app` to set one' },
    ];
    for (const state of without) {
      const simctl = createFakeSimctl({ ...fakeSimctlState(), ...state });
      const { client } = await startSimulators({ simctl });
      expect(await client.call('simulators.list')).toEqual({ xcode: 'missing', devices: [] });
      await expect(client.call('simulators.boot', { udid: IPAD })).rejects.toMatchObject({
        code: SIMULATOR_ERROR.noXcode,
        message: "Xcode isn't installed",
      });
      expect(simctl.calls().every(([tool]) => tool === 'xcode-select')).toBe(true);
    }
  });

  it('says Xcode isn’t installed anywhere but a Mac, running nothing', async () => {
    const simctl = createFakeSimctl();
    const { client } = await startSimulators({ simctl, platform: 'linux' });
    expect(await client.call('simulators.list')).toEqual({ xcode: 'missing', devices: [] });
    expect(simctl.calls()).toEqual([]);
  });

  it('fails plainly when simctl does', async () => {
    const simctl = createFakeSimctl({ ...fakeSimctlState(), simctlFails: 'CoreSimulatorService connection became invalid.' });
    const { client } = await startSimulators({ simctl });
    await expect(client.call('simulators.list')).rejects.toMatchObject({
      code: SIMULATOR_ERROR.failed,
      message: 'simctl list failed: CoreSimulatorService connection became invalid.',
    });
  });

  it('fails, keeping the last list, when xcode-select is too slow to answer or fails without saying there is no Xcode', async () => {
    const simctl = createFakeSimctl();
    const { client, events } = await startSimulators({ simctl, xcodeSelectMs: 2000 });
    const before = await client.call('simulators.list');
    expect(before.xcode).toBe('installed');

    simctl.setState({ ...fakeSimctlState(), delayMs: { 'xcode-select': 60_000 } });
    await expect(client.call('simulators.list')).rejects.toMatchObject({
      code: SIMULATOR_ERROR.failed,
      message: 'xcode-select failed: no answer in 2 seconds',
    });

    simctl.setState({ ...fakeSimctlState(), xcodeSelectFails: 'xcode-select: error: something else' });
    await expect(client.call('simulators.boot', { udid: IPAD })).rejects.toMatchObject({
      code: SIMULATOR_ERROR.failed,
      message: 'xcode-select failed: xcode-select: error: something else',
    });

    // No client was told anything new: the last list and state stand.
    expect(events.events.filter(isSimulators).map((event) => event.simulators)).toEqual([before]);
  });
});

/** Every list failing from the next boot or shutdown on. */
const LISTS_FAIL: Partial<FakeSimctlState> = { xcodeSelectFails: 'xcode-select: error: something else' };

const ipadOf = (state: SimulatorsState) => state.devices.find((device) => device.udid === IPAD);

/** The iPad in each `simulators.updated` so far. */
const ipadHeard = (events: readonly DaemonEvent[]) => events.filter(isSimulators).map((event) => ipadOf(event.simulators));

describe('simulators.boot and simulators.shutdown', () => {
  it('boots and shuts down with simctl, telling every client as the device changes', async () => {
    const { client, simctl, events } = await startSimulators();
    const booted = await client.call('simulators.boot', { udid: IPAD });
    expect(booted.devices.find((device) => device.udid === IPAD)?.state).toBe('booted');
    expect(simctl.calls()).toContainEqual(['xcrun', 'simctl', 'boot', IPAD]);
    const states = events.events.filter(isSimulators).map((event) => event.simulators.devices.find((device) => device.udid === IPAD)?.state);
    expect(states).toEqual(['shutdown', 'booting', 'booted']);

    const shut = await client.call('simulators.shutdown', { udid: IPAD });
    expect(shut.devices.find((device) => device.udid === IPAD)?.state).toBe('shutdown');
    expect(simctl.calls()).toContainEqual(['xcrun', 'simctl', 'shutdown', IPAD]);
  });

  it('takes one already booted, or already shut down, as done', async () => {
    const { client, simctl } = await startSimulators();
    await client.call('simulators.boot', { udid: IPHONE });
    await client.call('simulators.shutdown', { udid: IPAD });
    expect(simctl.calls().filter((call) => call[2] === 'boot' || call[2] === 'shutdown')).toEqual([]);
  });

  it('refuses a device simctl doesn’t list, and a UDID that isn’t one', async () => {
    const { client } = await startSimulators();
    await expect(client.call('simulators.boot', { udid: 'NOPE-0001' })).rejects.toMatchObject({ code: SIMULATOR_ERROR.unknownDevice });
    await expect(client.call('simulators.boot', { udid: '../etc' })).rejects.toMatchObject({ message: 'udid must be a simulator UDID' });
  });

  it('says which devices it booted itself, until they are shut down', async () => {
    const { client } = await startSimulators();
    const booted = await client.call('simulators.boot', { udid: IPAD });
    expect(booted.devices.map((device) => [device.udid, device.bootedHere])).toEqual([
      [IPAD, true],
      [IPHONE, false],
    ]);
    const shut = await client.call('simulators.shutdown', { udid: IPAD });
    expect(shut.devices.find((device) => device.udid === IPAD)?.bootedHere).toBe(false);
  });

  it('joins a boot already under way, rather than booting twice', async () => {
    const simctl = createFakeSimctl({ ...fakeSimctlState(), delayMs: { boot: 600 } });
    const { client } = await startSimulators({ simctl });
    const [first, second] = await Promise.all([client.call('simulators.boot', { udid: IPAD }), client.call('simulators.boot', { udid: IPAD })]);
    expect(first.devices.find((device) => device.udid === IPAD)?.state).toBe('booted');
    expect(second).toEqual(first);
    expect(simctl.calls().filter((call) => call[2] === 'boot')).toEqual([['xcrun', 'simctl', 'boot', IPAD]]);
  });

  it('runs a shutdown asked for during a boot once the boot is done, and ends shut down', async () => {
    const simctl = createFakeSimctl({ ...fakeSimctlState(), delayMs: { boot: 800 } });
    const { client, events } = await startSimulators({ simctl });
    const booting = client.call('simulators.boot', { udid: IPAD });
    await events.waitFor((event): event is SimulatorsUpdatedEvent => isSimulators(event) && event.simulators.devices.some((device) => device.udid === IPAD && device.state === 'booting'));
    const shutting = client.call('simulators.shutdown', { udid: IPAD });
    expect((await client.call('simulators.list')).devices.find((device) => device.udid === IPAD)?.state).toBe('booting');

    expect((await booting).devices.find((device) => device.udid === IPAD)?.state).toBe('booted');
    expect((await shutting).devices.find((device) => device.udid === IPAD)?.state).toBe('shutdown');
    expect(simctl.calls().filter((call) => call[2] === 'boot' || call[2] === 'shutdown')).toEqual([
      ['xcrun', 'simctl', 'boot', IPAD],
      ['xcrun', 'simctl', 'shutdown', IPAD],
    ]);
    expect((await client.call('simulators.list')).devices.find((device) => device.udid === IPAD)?.state).toBe('shutdown');
  });

  it('takes a device another app is booting as booting, not as a failure', async () => {
    const state = fakeSimctlState();
    state.devices = state.devices.map((device) => (device.udid === IPAD ? { ...device, state: 'Booting' as const } : device));
    const { client } = await startSimulators({ simctl: createFakeSimctl(state) });
    const booted = await client.call('simulators.boot', { udid: IPAD });
    expect(booted.devices.find((device) => device.udid === IPAD)).toMatchObject({ state: 'booting', bootedHere: false });
  });

  it('takes a boot and a shutdown as done when the list after them fails, and tells every client', async () => {
    const simctl = createFakeSimctl({ ...fakeSimctlState(), onChange: LISTS_FAIL });
    const { client, events } = await startSimulators({ simctl });
    const booted = await client.call('simulators.boot', { udid: IPAD });
    expect(ipadOf(booted)).toMatchObject({ state: 'booted', bootedHere: true });
    expect(ipadHeard(events.events).at(-1)).toMatchObject({ state: 'booted', bootedHere: true });

    simctl.setState({ ...simctl.state(), xcodeSelectFails: undefined, onChange: LISTS_FAIL });
    const shut = await client.call('simulators.shutdown', { udid: IPAD });
    expect(ipadOf(shut)).toMatchObject({ state: 'shutdown', bootedHere: false });
    expect(ipadHeard(events.events).at(-1)).toMatchObject({ state: 'shutdown', bootedHere: false });
  });

  it('fails a boot another app has under way when the list after it fails, and leaves no client on booting', async () => {
    const simctl = createFakeSimctl({ ...fakeSimctlState(), bootFails: 'Unable to boot device in current state: Booting', onChange: LISTS_FAIL });
    const { client, events } = await startSimulators({ simctl });
    await expect(client.call('simulators.boot', { udid: IPAD })).rejects.toMatchObject({
      code: SIMULATOR_ERROR.failed,
      message: 'xcode-select failed: xcode-select: error: something else',
    });
    expect(ipadHeard(events.events).map((device) => device?.state)).toEqual(['shutdown', 'booting', 'shutdown']);
  });

  it('tells every client a boot that failed is over, though the devices cannot be listed', async () => {
    const simctl = createFakeSimctl({ ...fakeSimctlState(), bootFails: 'Unable to boot the device.', onChange: LISTS_FAIL });
    const { client, events } = await startSimulators({ simctl });
    await expect(client.call('simulators.boot', { udid: IPAD })).rejects.toMatchObject({
      code: SIMULATOR_ERROR.failed,
      message: 'simctl boot failed: Unable to boot the device.',
    });
    expect(ipadHeard(events.events).map((device) => device?.state)).toEqual(['shutdown', 'booting', 'shutdown']);
  });

  it('lists the devices again after a boot that failed, as one that ran out of time may have gone on', async () => {
    const devices = fakeSimctlState().devices.map((device) => (device.udid === IPAD ? { ...device, state: 'Booted' as const } : device));
    const simctl = createFakeSimctl({ ...fakeSimctlState(), bootFails: 'no answer in 120 seconds', onChange: { devices } });
    const { client, events } = await startSimulators({ simctl });
    await expect(client.call('simulators.boot', { udid: IPAD })).rejects.toMatchObject({ message: 'simctl boot failed: no answer in 120 seconds' });
    expect(ipadHeard(events.events).map((device) => device?.state)).toEqual(['shutdown', 'booting', 'booted']);
  });

  it('drops a list begun during a boot that finishes after it, though the list after the boot failed', async () => {
    const simctl = createFakeSimctl({ ...fakeSimctlState(), waitsFor: { boot: 'boot' } });
    const { client, events } = await startSimulators({ simctl });
    const boot = client.call('simulators.boot', { udid: IPAD });
    await expect.poll(() => simctl.state().devices.find((device) => device.udid === IPAD)?.state).toBe('Booting');
    const lists = () => simctl.calls().filter((call) => call[2] === 'list').length;
    const before = lists();
    simctl.setState({ ...simctl.state(), waitsFor: { list: 'slow list' } });
    const slowList = client.call('simulators.list');
    await expect.poll(lists).toBe(before + 1);
    simctl.setState({ ...simctl.state(), ...LISTS_FAIL });

    simctl.release('boot');
    expect(ipadOf(await boot)?.state).toBe('booted');
    simctl.release('slow list');
    expect(ipadOf(await slowList)?.state).toBe('booted');
    expect(ipadHeard(events.events).at(-1)?.state).toBe('booted');
  });

  it('keeps the newer list when an older one finishes after it', async () => {
    const simctl = createFakeSimctl({ ...fakeSimctlState(), waitsFor: { list: 'slow list' } });
    const { client, events } = await startSimulators({ simctl });
    const slowList = client.call('simulators.list');
    await expect.poll(() => simctl.calls().some((call) => call[2] === 'list')).toBe(true);
    simctl.setState({ ...simctl.state(), waitsFor: undefined });
    await client.call('simulators.boot', { udid: IPAD });
    simctl.release('slow list');

    // The slow list began with the iPad shut down; what it says is dropped, and no client hears it.
    expect((await slowList).devices.find((device) => device.udid === IPAD)?.state).toBe('booted');
    const last = events.events.filter(isSimulators).at(-1);
    expect(last?.simulators.devices.find((device) => device.udid === IPAD)?.state).toBe('booted');
  });
});

describe('simulators.stream', () => {
  it('refuses a shut-down device, and starts nothing for it', async () => {
    const { client, serveSim } = await startSimulators();
    await expect(client.call('simulators.stream', { udid: IPAD, holder: 'tile-1' })).rejects.toMatchObject({
      code: SIMULATOR_ERROR.notBooted,
      message: "iPad Air isn't booted",
    });
    expect(hostPids(serveSim)).toEqual([]);
  });

  it('starts the host with the first want and stops it, by its PID, when the last is let go', async () => {
    const { daemon, client, serveSim, events } = await startSimulators();
    const other = await connectTestClient(daemon);

    const stream = await client.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' });
    expect(stream).toEqual({ stream: 'live', url: expect.stringMatching(new RegExp(`^http://127\\.0\\.0\\.1:\\d+/helper/[\\w-]{32}/${IPHONE}/stream\\.mjpeg$`)) });
    expect(await other.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' })).toEqual(stream);
    // Asking again is no second want.
    expect(await client.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' })).toEqual(stream);
    expect(hostPids(serveSim)).toHaveLength(1);
    const [pid = 0] = hostPids(serveSim);
    expect(events.events.filter(isSimulators).map((event) => streamOf(event, IPHONE))).toEqual(['off', 'starting', 'live']);

    const listed = await client.call('simulators.list');
    expect(listed.devices.find((device) => device.udid === IPHONE)).toMatchObject({ stream: 'live', streamUrl: stream.url });

    await client.call('simulators.release', { udid: IPHONE, holder: 'tile-1' });
    await client.call('simulators.release', { udid: IPHONE, holder: 'tile-1' });
    expect(isRunning(pid)).toBe(true);
    await other.call('simulators.release', { udid: IPHONE, holder: 'tile-1' });
    expect(await gone(pid)).toBe(true);
    expect((await client.call('simulators.list')).devices.find((device) => device.udid === IPHONE)).toMatchObject({ stream: 'off', streamUrl: null });
  });

  it('holds each holder’s want on one connection apart: one tile letting go leaves the other’s screen', async () => {
    const { client, serveSim } = await startSimulators();
    const stream = await client.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' });
    expect(await client.call('simulators.stream', { udid: IPHONE, holder: 'tile-2' })).toEqual(stream);
    const [pid = 0] = hostPids(serveSim);

    await client.call('simulators.release', { udid: IPHONE, holder: 'tile-1' });
    expect(isRunning(pid)).toBe(true);
    expect((await client.call('simulators.list')).devices.find((device) => device.udid === IPHONE)).toMatchObject({ stream: 'live', streamUrl: stream.url });
    expect(hostPids(serveSim)).toEqual([pid]);

    await client.call('simulators.release', { udid: IPHONE, holder: 'tile-2' });
    expect(await gone(pid)).toBe(true);
  });

  it('keeps every screen when a shutdown fails', async () => {
    const simctl = createFakeSimctl();
    const { client, serveSim } = await startSimulators({ simctl });
    await client.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' });
    const [pid = 0] = hostPids(serveSim);
    simctl.setState({ ...simctl.state(), simctlFails: 'CoreSimulatorService connection became invalid.' });
    await expect(client.call('simulators.shutdown', { udid: IPHONE })).rejects.toMatchObject({ code: SIMULATOR_ERROR.failed });
    await expect(client.call('simulators.shutdown', { udid: 'NOPE-0001' })).rejects.toMatchObject({ code: SIMULATOR_ERROR.failed });
    expect(isRunning(pid)).toBe(true);
  });

  it('reads Device Hub’s flag for the device it streams, not every booted one', async () => {
    const state = fakeSimctlState();
    state.devices = state.devices.map((device) => ({ ...device, state: 'Booted' as const, deviceHub: false }));
    const simctl = createFakeSimctl(state);
    const { client } = await startSimulators({ simctl });
    await client.call('simulators.list');
    const before = simctl.calls().length;
    await client.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' });
    expect(simctl.calls().slice(before).filter((call) => call.includes('spawn')).map((call) => call[3])).toEqual([IPHONE]);
  });

  it('refuses a want with no holder', async () => {
    const { client } = await startSimulators();
    await expect(client.call('simulators.stream', { udid: IPHONE } as never)).rejects.toMatchObject({ code: -32602 });
  });

  it('lets go of a connection’s wants as it closes', async () => {
    const { daemon, client, serveSim } = await startSimulators();
    const leaving: DaemonClient = await connectTestClient(daemon);
    await leaving.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' });
    const [pid = 0] = hostPids(serveSim);
    leaving.close();
    expect(await gone(pid)).toBe(true);
    expect((await client.call('simulators.list')).devices.find((device) => device.udid === IPHONE)?.stream).toBe('off');
  });

  it('lets go of a device’s screen as it is shut down', async () => {
    const { client, serveSim } = await startSimulators();
    await client.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' });
    const [pid = 0] = hostPids(serveSim);
    await client.call('simulators.shutdown', { udid: IPHONE });
    expect(await gone(pid)).toBe(true);
  });

  it('starts the host again after a crash, then gives up on it after a second', async () => {
    const { client, serveSim, events } = await startSimulators();
    await client.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' });
    const since = events.events.length;

    process.kill(hostPids(serveSim)[0] ?? 0, 'SIGKILL');
    const relive = await events.waitFor((event): event is SimulatorsUpdatedEvent => isSimulators(event) && streamOf(event, IPHONE) === 'live', since);
    const url = relive.simulators.devices.find((device) => device.udid === IPHONE)?.streamUrl;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
    expect(hostPids(serveSim)).toHaveLength(2);
    expect(events.events.slice(since).filter(isSimulators).map((event) => streamOf(event, IPHONE))).toEqual(['starting', 'live']);

    process.kill(hostPids(serveSim)[1] ?? 0, 'SIGKILL');
    await events.waitFor((event): event is SimulatorsUpdatedEvent => isSimulators(event) && streamOf(event, IPHONE) === 'view-only', since);
    expect(hostPids(serveSim)).toHaveLength(2);
    expect(await client.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' })).toEqual({ stream: 'view-only', url: null });

    // Letting go doesn't bring it back; trying its live screen starts the host afresh.
    await client.call('simulators.release', { udid: IPHONE, holder: 'tile-1' });
    expect((await client.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' })).stream).toBe('view-only');
    serveSim.setScreen(IPHONE, 1206, 2622);
    expect((await client.call('simulators.tryLive', { udid: IPHONE })).stream).toBe('live');
  });
});

describe('view only', () => {
  const phoneIn = (event: SimulatorsUpdatedEvent) => event.simulators.devices.find((device) => device.udid === IPHONE);
  const stillCalls = (simctl: FakeSimctl) => simctl.calls().filter((call) => call.includes('--type=jpeg'));
  const start = async (options: Parameters<typeof startSimulators>[0] = {}) => {
    const started = await startSimulators({ noFrameMs: 400, ...options });
    const { events } = started;
    /** The phone, in the first event from `since` on in which it passes `test`. */
    const phone = async (test: (device: SimulatorDevice) => boolean, since = 0) => {
      const matches = (event: DaemonEvent): event is SimulatorsUpdatedEvent => {
        const device = isSimulators(event) ? phoneIn(event) : undefined;
        return device !== undefined && test(device);
      };
      return phoneIn(await events.waitFor(matches, since))!;
    };
    return { ...started, phone };
  };
  const want = { udid: IPHONE, holder: 'tile-1' };
  const hasStill = (device: SimulatorDevice) => typeof device.viewOnly?.stillAt === 'number';

  it('shows screenshots, taken again and again, once the stream host has crashed twice', async () => {
    const { client, simctl, serveSim, dataDir, events, phone } = await start();
    serveSim.setScreen(IPHONE, 1206, 2622);
    await client.call('simulators.stream', want);
    process.kill(hostPids(serveSim)[0] ?? 0, 'SIGKILL');
    await expect.poll(() => hostPids(serveSim).length).toBe(2);
    await phone((device) => device.stream === 'live', events.events.length - 1);
    process.kill(hostPids(serveSim)[1] ?? 0, 'SIGKILL');

    const first = await phone(hasStill);
    expect(first).toMatchObject({ stream: 'view-only', streamUrl: null, viewOnly: { why: 'stopped' } });
    const later = await phone((device) => hasStill(device) && device.viewOnly!.stillAt! > first.viewOnly!.stillAt!);
    expect(later.stream).toBe('view-only');
    expect([...readFileSync(join(dataDir, SIMULATOR_STILLS_FOLDER, simulatorStillFile(IPHONE))).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect(stillCalls(simctl)[0]?.slice(0, 6)).toEqual(['xcrun', 'simctl', 'io', IPHONE, 'screenshot', '--type=jpeg']);
  });

  it('stops the screenshots, and deletes the last, once no tile holds the screen', async () => {
    const { client, simctl, serveSim, dataDir, phone } = await start();
    serveSim.silence(IPHONE);
    await client.call('simulators.stream', want);
    await client.call('simulators.stream', { ...want, holder: 'tile-2' });
    await phone(hasStill);
    await client.call('simulators.release', want);
    const held = stillCalls(simctl).length;
    await expect.poll(() => stillCalls(simctl).length).toBeGreaterThan(held + 1);

    await client.call('simulators.release', { ...want, holder: 'tile-2' });
    await sleep(300); // One under way ends.
    const after = stillCalls(simctl).length;
    await sleep(400);
    expect(stillCalls(simctl)).toHaveLength(after);
    expect(readdirSync(join(dataDir, SIMULATOR_STILLS_FOLDER))).toEqual([]);
  });

  it('turns view only when the stream answers 503 while the device is booted', async () => {
    const { client, phone } = await start();
    expect(await client.call('simulators.stream', want)).toMatchObject({ stream: 'live' });
    expect((await phone((device) => device.stream === 'view-only')).viewOnly).toEqual({ why: 'stopped', stillAt: null });
  });

  it('turns view only when the stream is open but sends no frame', async () => {
    const { client, serveSim, events, phone } = await start({ noFrameMs: 1_000 });
    serveSim.setScreen(IPHONE, 1206, 2622);
    await client.call('simulators.stream', want);
    const opened = () => serveSim.requests().filter((entry) => JSON.stringify(entry).includes('stream.mjpeg')).length;
    await expect.poll(opened, { timeout: 10_000 }).toBeGreaterThan(5);
    expect(events.events.filter(isSimulators).map((event) => streamOf(event, IPHONE))).not.toContain('view-only');
    serveSim.silence(IPHONE);
    expect((await phone((device) => device.stream === 'view-only')).viewOnly).toEqual({ why: 'stopped', stillAt: null });
    await expect(client.call('simulators.input', { udid: IPHONE, input: { kind: 'button', button: 'home' } })).rejects.toMatchObject({ code: SIMULATOR_ERROR.notStreaming });
  });

  it('stays as it is while the device is shut down, or simctl gives no answer', async () => {
    const { client, simctl, events } = await start();
    const state = simctl.state();
    await client.call('simulators.stream', want);
    simctl.setState({ ...state, simctlFails: 'simctl: no answer' });
    await sleep(900);
    simctl.setState({ ...state, devices: state.devices?.map((device) => (device.udid === IPHONE ? { ...device, state: 'Shutdown' } : device)) });
    await sleep(900);
    expect(events.events.filter(isSimulators).map((event) => streamOf(event, IPHONE))).not.toContain('view-only');
  });

  it('is the way an Intel Mac shows a simulator, with no stream host, until its live screen is tried', async () => {
    const { client, serveSim, phone } = await start({ intel: true });
    serveSim.setScreen(IPHONE, 1206, 2622);
    expect(await client.call('simulators.stream', want)).toEqual({ stream: 'view-only', url: null });
    expect((await phone(hasStill)).viewOnly?.why).toBe('intel');
    expect(hostPids(serveSim)).toHaveLength(0);

    expect(await client.call('simulators.tryLive', { udid: IPHONE })).toMatchObject({ stream: 'live' });
    await client.call('simulators.release', want);
    expect(await client.call('simulators.stream', want)).toMatchObject({ stream: 'live' });
  });

  it('tries the live screen again on a fresh stream host, and goes back to it once a frame arrives', async () => {
    const { client, serveSim, dataDir, phone, events } = await start();
    serveSim.silence(IPHONE);
    await client.call('simulators.stream', want);
    await phone(hasStill);
    serveSim.setScreen(IPHONE, 1206, 2622);
    const since = events.events.length;
    const [tried, joined] = await Promise.all([client.call('simulators.tryLive', { udid: IPHONE }), client.call('simulators.tryLive', { udid: IPHONE })]);
    expect(tried).toEqual({ stream: 'live', url: expect.stringContaining(`/${IPHONE}/stream.mjpeg`) });
    expect(joined).toEqual(tried);
    expect(hostPids(serveSim)).toHaveLength(2);
    // Its screenshots stay up until then: it was never off, or starting.
    expect(new Set(events.events.slice(since).filter(isSimulators).map((event) => streamOf(event, IPHONE)))).toEqual(new Set(['view-only', 'live']));
    await expect.poll(() => readdirSync(join(dataDir, SIMULATOR_STILLS_FOLDER))).toEqual([]);
  });

  it('stays view only when no frame arrives on that try either, and its screenshots go on', async () => {
    const { client, simctl, serveSim, phone } = await start();
    serveSim.silence(IPHONE);
    await client.call('simulators.stream', want);
    await phone(hasStill);
    expect(await client.call('simulators.tryLive', { udid: IPHONE })).toEqual({ stream: 'view-only', url: null });
    expect(hostPids(serveSim)).toHaveLength(2);
    const before = stillCalls(simctl).length;
    await expect.poll(() => stillCalls(simctl).length).toBeGreaterThan(before);
  });

  it('is still view only, at once and with no stream host, when its tile comes back on screen', async () => {
    const { client, serveSim, phone } = await start();
    serveSim.silence(IPHONE);
    await client.call('simulators.stream', want);
    await phone(hasStill);
    await client.call('simulators.release', want);
    expect(phoneIn({ type: 'simulators.updated', simulators: await client.call('simulators.list') })).toMatchObject({ stream: 'off', viewOnly: { why: 'stopped', stillAt: null } });
    expect(await client.call('simulators.stream', want)).toEqual({ stream: 'view-only', url: null });
    expect(hostPids(serveSim)).toHaveLength(1);
  });

  it('is forgotten once the device shuts down, so its next boot is shown live', async () => {
    const { client, simctl, serveSim, phone } = await start();
    serveSim.silence(IPHONE);
    await client.call('simulators.stream', want);
    await phone(hasStill);
    await client.call('simulators.shutdown', { udid: IPHONE });
    await expect.poll(() => simctl.state().devices.find((device) => device.udid === IPHONE)?.state).toBe('Shutdown');
    serveSim.setScreen(IPHONE, 1206, 2622);
    await client.call('simulators.boot', { udid: IPHONE });
    expect(await client.call('simulators.stream', want)).toMatchObject({ stream: 'live' });
  });

  it('says so, and stops its screenshots, when the device is shut down outside the app', async () => {
    const { client, simctl, serveSim, events, phone } = await start({ noFrameMs: 1_000 });
    serveSim.silence(IPHONE);
    await client.call('simulators.stream', want);
    await phone(hasStill);
    const since = events.events.length;
    const state = simctl.state();
    simctl.setState({ ...state, devices: state.devices.map((device) => (device.udid === IPHONE ? { ...device, state: 'Shutdown' } : device)) });
    expect((await phone((device) => device.state === 'shutdown', since)).viewOnly).toBeNull();
    const after = stillCalls(simctl).length;
    await sleep(600);
    expect(stillCalls(simctl).length).toBeLessThanOrEqual(after + 1);
  });

  it('is over for a device booted again outside the app while a tile still holds it', async () => {
    const { client, simctl, serveSim, events, phone } = await start();
    const setPhone = (to: 'Booted' | 'Shutdown') => {
      const state = simctl.state();
      simctl.setState({ ...state, devices: state.devices.map((device) => (device.udid === IPHONE ? { ...device, state: to } : device)) });
    };
    serveSim.silence(IPHONE);
    await client.call('simulators.stream', want);
    await phone(hasStill);
    // Held afresh, so no stream host runs for it.
    await client.call('simulators.release', want);
    const since = events.events.length;
    expect(await client.call('simulators.stream', want)).toEqual({ stream: 'view-only', url: null });
    expect(hostPids(serveSim)).toHaveLength(1);
    setPhone('Shutdown');
    await phone((device) => device.state === 'shutdown', since);
    const down = events.events.length;
    serveSim.setScreen(IPHONE, 1206, 2622);
    setPhone('Booted');
    expect((await phone((device) => device.stream === 'live', down)).viewOnly).toBeNull();
    expect(hostPids(serveSim)).toHaveLength(2);
  });

  it('gives a device that has just booted longer to send its first frame', async () => {
    const { client, serveSim, events, phone } = await start({ noFrameMs: 300, firstFrameMs: 2_500 });
    await client.call('simulators.list');
    serveSim.silence(IPAD);
    await client.call('simulators.boot', { udid: IPAD });
    await client.call('simulators.stream', { udid: IPAD, holder: 'tile-1' });
    await sleep(1_200);
    expect(events.events.filter(isSimulators).map((event) => streamOf(event, IPAD))).not.toContain('view-only');
    // One already booted as the daemon first listed it has had its time.
    serveSim.silence(IPHONE);
    await client.call('simulators.stream', want);
    await phone((device) => device.stream === 'view-only');
    await expect.poll(() => events.events.filter(isSimulators).map((event) => streamOf(event, IPAD)), { timeout: 10_000 }).toContain('view-only');
  });

  it('says the live screen was tried, after a try that fails on an Intel Mac', async () => {
    const { client, serveSim, phone } = await start({ intel: true });
    serveSim.silence(IPHONE);
    await client.call('simulators.stream', want);
    await phone(hasStill);
    expect(await client.call('simulators.tryLive', { udid: IPHONE })).toEqual({ stream: 'view-only', url: null });
    await phone((device) => device.viewOnly?.why === 'intel-failed');
  });

  it('starts no stream host for a try whose tile let go meanwhile', async () => {
    const { client, serveSim, phone } = await start();
    serveSim.silence(IPHONE);
    await client.call('simulators.stream', want);
    await phone(hasStill);
    const [tried] = await Promise.all([client.call('simulators.tryLive', { udid: IPHONE }), client.call('simulators.release', want)]);
    expect(tried).toEqual({ stream: 'off', url: null });
    await expect.poll(() => hostPids(serveSim).filter(isRunning)).toEqual([]);
  });
});

describe('simulators.screenshot', () => {
  it('saves a PNG of a booted simulator’s screen with simctl, named for the device and the time, and says where', async () => {
    const folder = tempDir('ab-shots-');
    const { client, simctl } = await startSimulators({ screenshotFolder: folder });
    const { path } = await client.call('simulators.screenshot', { udid: IPHONE });
    expect(dirname(path)).toBe(folder);
    expect(path).toMatch(/\/Simulator Screenshot - iPhone 17 Pro - \d{4}-\d{2}-\d{2} at \d{2}\.\d{2}\.\d{2}\.png$/);
    expect(readFileSync(path).subarray(1, 4).toString()).toBe('PNG');
    expect(simctl.calls()).toContainEqual(['xcrun', 'simctl', 'io', IPHONE, 'screenshot', path]);
  });

  it('never writes over a screenshot taken the same second', async () => {
    const folder = tempDir('ab-shots-');
    const { client } = await startSimulators({ screenshotFolder: folder });
    const [one, two] = await Promise.all([client.call('simulators.screenshot', { udid: IPHONE }), client.call('simulators.screenshot', { udid: IPHONE })]);
    expect(one.path).not.toBe(two.path);
    expect([existsSync(one.path), existsSync(two.path)]).toEqual([true, true]);
  });

  it('refuses a device that isn’t booted', async () => {
    const { client } = await startSimulators({ screenshotFolder: tempDir('ab-shots-') });
    await expect(client.call('simulators.screenshot', { udid: IPAD })).rejects.toMatchObject({ code: SIMULATOR_ERROR.notBooted });
  });
});

describe('simulators.input', () => {
  it('holds input until the screen has a width, then sends it in order, from Node with no Origin', async () => {
    const { client, serveSim } = await startSimulators();
    await client.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' });

    const sent = [
      client.call('simulators.input', { udid: IPHONE, input: { kind: 'touch', phase: 'begin', x: 0.5, y: 0.25 } }),
      client.call('simulators.input', { udid: IPHONE, input: { kind: 'touch', phase: 'end', x: 0.5, y: 0.25 } }),
    ];
    let settled = false;
    void Promise.all(sent).then(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(settled).toBe(false);
    expect(serveSim.frames()).toEqual([]);

    serveSim.setScreen(IPHONE, 1206, 2622);
    await Promise.all(sent);
    await client.call('simulators.input', { udid: IPHONE, input: { kind: 'button', button: 'home' } });
    await client.call('simulators.input', { udid: IPHONE, input: { kind: 'key', phase: 'down', usage: 0x04 } });
    await client.call('simulators.input', { udid: IPHONE, input: { kind: 'scroll', dx: 0, dy: -40 } });
    await client.call('simulators.input', { udid: IPHONE, input: { kind: 'rotate', orientation: 'landscape_left' } });
    await expect.poll(() => serveSim.frames()).toHaveLength(6);
    expect(serveSim.frames()).toEqual([
      { udid: IPHONE, tag: 0x03, body: { type: 'begin', x: 0.5, y: 0.25 } },
      { udid: IPHONE, tag: 0x03, body: { type: 'end', x: 0.5, y: 0.25 } },
      { udid: IPHONE, tag: 0x04, body: { button: 'home' } },
      { udid: IPHONE, tag: 0x06, body: { type: 'down', usage: 0x04 } },
      { udid: IPHONE, tag: 0x0b, body: { dx: 0, dy: -40 } },
      { udid: IPHONE, tag: 0x07, body: { orientation: 'landscape_left' } },
    ]);
    // One socket for all of it, opened without an Origin: the only kind the host upgrades.
    expect(serveSim.requests().filter((entry) => 'upgrade' in entry)).toEqual([{ upgrade: `/helper/${IPHONE}/ws`, origin: null }]);
  });

  it('turns the phone a quarter clockwise from the orientation its stream host last gave it, each turn from the last', async () => {
    const { client, serveSim } = await startSimulators();
    serveSim.setScreen(IPHONE, 1206, 2622, 'landscape_right');
    await client.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' });
    await client.call('simulators.input', { udid: IPHONE, input: { kind: 'turn' } });
    await client.call('simulators.input', { udid: IPHONE, input: { kind: 'turn' } });
    await client.call('simulators.input', { udid: IPHONE, input: { kind: 'rotate', orientation: 'landscape_left' } });
    await client.call('simulators.input', { udid: IPHONE, input: { kind: 'turn' } });
    await expect.poll(() => serveSim.frames()).toHaveLength(4);
    expect(serveSim.frames().map((frame) => frame.body)).toEqual([
      { orientation: 'portrait_upside_down' },
      { orientation: 'landscape_left' },
      { orientation: 'landscape_left' },
      { orientation: 'portrait' },
    ]);
  });

  it('fails input whose screen never gets a size', async () => {
    const { client } = await startSimulators({ inputReadyMs: 300 });
    await client.call('simulators.stream', { udid: IPHONE, holder: 'tile-1' });
    await expect(client.call('simulators.input', { udid: IPHONE, input: { kind: 'button', button: 'lock' } })).rejects.toMatchObject({
      code: SIMULATOR_ERROR.failed,
      message: expect.stringMatching(/no size within 300 ms/),
    });
    await expect(client.call('simulators.input', { udid: IPHONE, input: { kind: 'turn' } })).rejects.toMatchObject({ code: SIMULATOR_ERROR.failed });
  });

  it('refuses input for a screen no one streams, and input that isn’t', async () => {
    const { client } = await startSimulators();
    await client.call('simulators.list');
    await expect(client.call('simulators.input', { udid: IPHONE, input: { kind: 'button', button: 'home' } })).rejects.toMatchObject({
      code: SIMULATOR_ERROR.notStreaming,
    });
    await expect(client.call('simulators.input', { udid: IPAD, input: { kind: 'button', button: 'home' } })).rejects.toMatchObject({
      code: SIMULATOR_ERROR.notBooted,
    });
    for (const input of [
      { kind: 'touch', phase: 'begin', x: 1.5, y: 0 },
      { kind: 'button', button: 'power' },
      { kind: 'key', phase: 'down', usage: -1 },
      { kind: 'rotate', orientation: 'sideways' },
      { kind: 'swipe' },
    ]) {
      await expect(client.call('simulators.input', { udid: IPHONE, input: input as never }), JSON.stringify(input)).rejects.toMatchObject({
        code: -32602,
      });
    }
  });
});

describe('the simctl list parser and the input frames', () => {
  it("finds the Simulator app's screenshot folder from its setting, and the Desktop for none or a relative one", () => {
    expect(screenshotsIn('/Volumes/Shots', '/Users/me')).toBe('/Volumes/Shots');
    expect(screenshotsIn('~/Pictures/Sims', '/Users/me')).toBe('/Users/me/Pictures/Sims');
    expect(screenshotsIn('~', '/Users/me')).toBe('/Users/me');
    expect(screenshotsIn('', '/Users/me')).toBe('/Users/me/Desktop');
    expect(screenshotsIn('Pictures', '/Users/me')).toBe('/Users/me/Desktop');
    expect(screenshotsIn('~other/Pictures', '/Users/me')).toBe('/Users/me/Desktop');
  });

  it('names a runtime simctl no longer lists from its identifier', () => {
    const json = JSON.stringify({
      runtimes: [],
      devices: { 'com.apple.CoreSimulator.SimRuntime.xrOS-3-0': [{ udid: 'A-1', name: 'Apple Vision Pro', state: 'Booting', isAvailable: true }] },
    });
    expect(parseSimctlList(json)).toEqual([{ udid: 'A-1', name: 'Apple Vision Pro', runtime: 'xrOS 3.0', state: 'booting', deviceHub: null }]);
  });

  it('frames input as a tag byte and JSON', () => {
    expect([...encodeInput({ kind: 'button', button: 'siri' })]).toEqual([0x04, ...Buffer.from('{"button":"siri"}')]);
  });
});
