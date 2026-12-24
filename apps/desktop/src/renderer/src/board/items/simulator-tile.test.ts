import { describe, expect, it } from 'vitest';
import type { SimulatorDevice, SimulatorsState } from '@agent-board/daemon/protocol';
import { afterAsk, bootedFirst, defaultSimulator, fromFace, notBootedNote, notBootedTitle, simulatorData, footText, simulatorFace, simulatorItemData, simulatorOnBoard, simulatorTile, simulatorsElsewhere, stillAge, wantsScreen } from './simulator-tile';

const device = (overrides: Partial<SimulatorDevice> = {}): SimulatorDevice => ({
  udid: 'ios-pro',
  name: 'iPhone 17 Pro',
  runtime: 'iOS 26.1',
  state: 'shutdown',
  stream: 'off',
  streamUrl: null,
  viewOnly: null,
  deviceHub: null,
  bootedHere: false,
  ...overrides,
});
const installed = (...devices: SimulatorDevice[]): SimulatorsState => ({ xcode: 'installed', devices });
const tile = (simulators: SimulatorsState | null, udid = 'ios-pro', taken: string[] = []) => simulatorTile({ simulators, udid, taken });

describe("a simulator tile's state", () => {
  it('waits for the first list before it says anything', () => {
    expect(tile(null)).toEqual({ kind: 'loading' });
  });

  it('says Xcode is missing on a Mac without it', () => {
    expect(tile({ xcode: 'missing', devices: [] })).toEqual({ kind: 'no-xcode' });
  });

  it('offers its own device to boot while it is shut down, the others in the picker', () => {
    const other = device({ udid: 'ipad', name: 'iPad Air' });
    expect(tile(installed(other, device()))).toEqual({ kind: 'not-booted', devices: [other, device()], pick: device(), mine: true, anyBooted: false, taken: [] });
  });

  it('lists the booted devices first in its picker, then the booting, and picks the first of them for a tile with none', () => {
    const off = device({ udid: 'off' });
    const booting = device({ udid: 'booting', state: 'booting' });
    const on = device({ udid: 'on', state: 'booted' });
    expect(tile(installed(off, booting, on), '')).toMatchObject({ kind: 'not-booted', devices: [on, booting, off], pick: on, mine: false });
  });

  it("knows when another device is booted though its own isn't", () => {
    const other = device({ udid: 'ipad', name: 'iPad Air', state: 'booted' });
    expect(tile(installed(other, device()))).toMatchObject({ kind: 'not-booted', pick: device(), anyBooted: true });
  });

  it('picks the first device for a tile whose device is gone or never was', () => {
    const first = device({ udid: 'ipad', name: 'iPad Air' });
    expect(tile(installed(first, device()), 'gone')).toMatchObject({ kind: 'not-booted', pick: first });
    expect(tile(installed(first), '')).toMatchObject({ kind: 'not-booted', pick: first });
    expect(tile(installed(), '')).toMatchObject({ kind: 'not-booted', pick: undefined });
  });

  it('is not booted while its device shuts down, its own device still picked', () => {
    expect(tile(installed(device({ state: 'shutting-down' })))).toMatchObject({ kind: 'not-booted', pick: { state: 'shutting-down' }, mine: true });
  });

  it('passes over the devices other tiles show when it picks one for a tile with none, and says which they are', () => {
    const on = device({ udid: 'on', state: 'booted' });
    const off = device({ udid: 'off' });
    expect(tile(installed(on, off), '', ['on'])).toMatchObject({ kind: 'not-booted', pick: off, taken: ['on'] });
    expect(tile(installed(on), '', ['on'])).toMatchObject({ kind: 'not-booted', pick: undefined });
  });

  it('shows its steps while it boots: found, then booting', () => {
    expect(tile(installed(device({ state: 'booting' })))).toEqual({
      kind: 'starting',
      device: device({ state: 'booting' }),
      steps: [
        { label: 'Found it · iOS 26.1', done: true },
        { label: 'Booting…', done: false },
      ],
    });
  });

  it('shows its steps once booted, while its screen connects', () => {
    for (const stream of ['off', 'starting'] as const) {
      expect(tile(installed(device({ state: 'booted', stream })))).toMatchObject({
        kind: 'starting',
        steps: [
          { label: 'Found it · iOS 26.1', done: true },
          { label: 'Booted', done: true },
          { label: 'Connecting to its screen…', done: false },
        ],
      });
    }
  });

  it('is live with its stream once the screen is up', () => {
    const live = device({ state: 'booted', stream: 'live', streamUrl: 'http://127.0.0.1:4411/stream.mjpeg' });
    expect(tile(installed(live))).toEqual({ kind: 'live', device: live, url: 'http://127.0.0.1:4411/stream.mjpeg' });
  });

  it('is still connecting while live has no url yet', () => {
    expect(tile(installed(device({ state: 'booted', stream: 'live', streamUrl: null })))).toMatchObject({ kind: 'starting' });
  });

  it('is view only, with its newest screenshot, once its live screen has stopped', () => {
    const stopped = device({ udid: 'ABC-1', state: 'booted', stream: 'view-only', viewOnly: { why: 'stopped', stillAt: 1_700 } });
    expect(tile(installed(stopped), 'ABC-1')).toEqual({ kind: 'view-only', device: stopped, why: 'stopped', still: { url: 'agent-board-image://simulator-abc-1.jpg/?at=1700', at: 1_700 } });
  });

  it('is view only with no screenshot yet, before the first is taken', () => {
    const intel = device({ state: 'booted', stream: 'view-only', viewOnly: { why: 'intel', stillAt: null } });
    expect(tile(installed(intel))).toEqual({ kind: 'view-only', device: intel, why: 'intel', still: null });
  });

  it('draws a device from an older daemon, which knows no view only: connecting, live, or with no screen', () => {
    const older = (more: object) => {
      const old: Partial<SimulatorDevice> = device({ state: 'booted' });
      delete old.viewOnly;
      return { ...old, ...more } as SimulatorDevice;
    };
    expect(tile(installed(older({}))).kind).toBe('starting');
    expect(tile(installed(older({ stream: 'live', streamUrl: 'http://127.0.0.1:1/s' }))).kind).toBe('live');
    expect(tile(installed(older({ stream: 'broken' }))).kind).toBe('broken');
  });

  it("says so when its ask for the screen failed, until a screen comes or there is nothing to ask for", () => {
    const connecting = tile(installed(device({ state: 'booted' })));
    expect(afterAsk(connecting, true)).toEqual({ kind: 'broken', device: device({ state: 'booted' }) });
    expect(afterAsk(connecting, false)).toBe(connecting);

    const live = tile(installed(device({ state: 'booted', stream: 'live', streamUrl: 'http://127.0.0.1:1/s' })));
    const booting = tile(installed(device({ state: 'booting' })));
    const off = tile(installed(device()));
    for (const state of [live, booting, off]) expect(afterAsk(state, true)).toBe(state);
  });
});

describe('when a simulator tile asks for its screen', () => {
  const seen = { onScreen: true, folded: false, full: false };

  it('asks only once its device has booted, not while it boots, so the ask is made again as it finishes', () => {
    expect(wantsScreen(tile(installed(device({ state: 'booting' }))), seen)).toBe(false);
    expect(wantsScreen(tile(installed(device({ state: 'booted' }))), seen)).toBe(true);
    expect(wantsScreen(tile(installed(device({ state: 'booted', stream: 'live', streamUrl: 'http://127.0.0.1:1/s' }))), seen)).toBe(true);
    expect(wantsScreen(tile(installed(device({ state: 'booted', stream: 'view-only', viewOnly: { why: 'stopped', stillAt: null } }))), seen)).toBe(true);
  });

  it('never asks with no device booted, or before the first list', () => {
    expect(wantsScreen(tile(installed(device())), seen)).toBe(false);
    expect(wantsScreen(tile(null), seen)).toBe(false);
  });

  it('asks while on the screen and open, or full screen, and not off the screen or folded', () => {
    const live = tile(installed(device({ state: 'booted' })));
    expect(wantsScreen(live, { ...seen, onScreen: false })).toBe(false);
    expect(wantsScreen(live, { ...seen, folded: true })).toBe(false);
    expect(wantsScreen(live, { onScreen: false, folded: true, full: true })).toBe(true);
  });
});

describe('putting a simulator on the board', () => {
  it('takes the first booted device, or else the first there is', () => {
    const booted = device({ udid: 'b', state: 'booted' });
    expect(defaultSimulator(installed(device(), booted))).toBe(booted);
    expect(defaultSimulator(installed(device()))).toEqual(device());
    expect(defaultSimulator(installed())).toBeUndefined();
    expect(defaultSimulator({ xcode: 'missing', devices: [] })).toBeUndefined();
    expect(defaultSimulator(null)).toBeUndefined();
  });

  it("keeps the device's udid and name, or none", () => {
    expect(simulatorData(device())).toEqual({ udid: 'ios-pro', deviceName: 'iPhone 17 Pro' });
    expect(simulatorData(undefined)).toEqual({ udid: '', deviceName: '' });
  });

  it("lists the devices the board's other simulator tiles show", () => {
    const items = [
      { id: 'a', kind: 'simulator', data: { udid: 'ios-pro' } },
      { id: 'b', kind: 'simulator', data: { udid: '' } },
      { id: 'c', kind: 'sticky', data: { udid: 'ipad' } },
      { id: 'd', kind: 'simulator', data: { udid: 'ipad' } },
    ] as const;
    expect(simulatorsElsewhere(items, 'a')).toEqual(['ipad']);
    expect(simulatorsElsewhere(items, 'd')).toEqual(['ios-pro']);
  });

  it('finds the tile already showing a device, to fly to it and not add a second', () => {
    const items = [
      { id: 'n', kind: 'sticky' as const, data: { udid: 'ios-pro' } },
      { id: 's', kind: 'simulator' as const, data: { udid: 'ios-pro', deviceName: 'iPhone 17 Pro' } },
    ];
    expect(simulatorOnBoard(items, 'ios-pro')).toBe('s');
    expect(simulatorOnBoard(items, 'ipad')).toBeUndefined();
    expect(simulatorOnBoard(items, '')).toBeUndefined();
  });
});

describe("a simulator tile's head and foot", () => {
  const live = device({ state: 'booted', stream: 'live', streamUrl: 'http://127.0.0.1:3100/stream.mjpeg' });

  it('names a live device, says Live and gives its iOS version underneath', () => {
    expect(simulatorFace(tile(installed(live)), 'iPhone 17 Pro')).toEqual({ name: 'iPhone 17 Pro', status: { tone: 'live', label: 'Live' }, foot: 'iOS 26.1' });
  });

  it("says Off with how many devices there are to pick from while none is booted, keeping its own device's name", () => {
    expect(simulatorFace(tile(installed(device(), device({ udid: 'ipad' }))), 'iPhone 17 Pro')).toEqual({ name: 'iPhone 17 Pro', status: { tone: 'off', label: 'Off' }, foot: '2 devices' });
    expect(simulatorFace(tile(installed(device()), ''), '')).toEqual({ name: 'Simulator', status: { tone: 'off', label: 'Off' }, foot: '1 device' });
  });

  it('says which agent drove a device last, after its iOS version, while the device is on', () => {
    expect(footText(simulatorFace(tile(installed(live)), '', 'Builder'))).toBe('iOS 26.1 · Builder drove it last');
    expect(footText(simulatorFace(tile(installed(device({ state: 'booting' }))), '', 'Builder'))).toBe('Builder drove it last');
    expect(footText(simulatorFace(tile(installed(device())), '', 'Builder'))).toBe('1 device');
    expect(footText(simulatorFace(tile(installed(live)), ''))).toBe('iOS 26.1');
  });

  it("reads the last driver from a tile's data, passing over one that is not an agent", () => {
    const saved = { udid: 'PHONE-1', deviceName: 'iPhone 17 Pro' };
    const lastDriver = { sessionId: 's1', name: 'Builder' };
    expect(simulatorItemData({ ...saved, lastDriver })).toEqual({ ...saved, lastDriver });
    expect(simulatorItemData({ ...saved, lastDriver: null })).toEqual(saved);
    expect(simulatorItemData({ ...saved, lastDriver: { name: 3 } })).toEqual(saved);
  });

  it('says which huddle it was put on the board from, in place of its iOS version', () => {
    const face = simulatorFace(tile(installed(live)), '', 'Builder');
    expect(footText(fromFace(face, 'ACME-726'))).toBe('From ACME-726 · Builder drove it last');
    expect(footText(fromFace(simulatorFace(tile(installed(device())), ''), 'ACME-726'))).toBe('From ACME-726');
    expect(fromFace(face, undefined)).toBe(face);
  });

  it("reads the huddle it came from out of a tile's data, passing over one that is not a huddle", () => {
    const saved = { udid: 'PHONE-1', deviceName: 'iPhone 17 Pro' };
    const huddle = { sessionId: 'h1', name: 'ACME-726' };
    expect(simulatorItemData({ ...saved, huddle })).toEqual({ ...saved, huddle });
    expect(simulatorItemData({ ...saved, huddle: null })).toEqual(saved);
    expect(simulatorItemData({ ...saved, huddle: { name: 'ACME-726' } })).toEqual(saved);
  });

  it('leaves the foot empty where its body says it already: while it starts, and without Xcode', () => {
    expect(simulatorFace(tile(installed(device({ state: 'booting' }))), '').foot).toBe('');
    expect(simulatorFace(tile({ xcode: 'missing', devices: [] }), '').foot).toBe('');
  });

  it('says nothing after the name while it starts, and keeps the saved name before the first list', () => {
    expect(simulatorFace(tile(installed(device({ state: 'booting' }))), '').status).toBeUndefined();
    expect(simulatorFace(tile(null), 'iPhone 17 Pro')).toEqual({ name: 'iPhone 17 Pro', status: undefined, foot: '' });
  });

  it('flags a screen that could not be shown', () => {
    expect(simulatorFace(afterAsk(tile(installed(device({ state: 'booted' }))), true), '').status).toEqual({ tone: 'problem', label: 'No screen' });
  });

  it('says View only, its foot left to the notice that says why', () => {
    const viewOnly = device({ state: 'booted', stream: 'view-only', viewOnly: { why: 'stopped', stillAt: null } });
    expect(simulatorFace(tile(installed(viewOnly)), '')).toEqual({ name: 'iPhone 17 Pro', status: { tone: 'problem', label: 'View only' }, foot: '' });
  });

  it("says how old a screenshot is, never from the future when the clock shown is a moment behind", () => {
    expect(stillAge(10_000, 12_400)).toBe('2 s ago');
    expect(stillAge(10_000, 9_500)).toBe('0 s ago');
    expect(stillAge(0, 125_000)).toBe('2 min ago');
  });

  it('says its own device is shut down, that none is booted, or that Xcode has none, and what to do', () => {
    const notBooted = (simulators: SimulatorsState, udid = 'ios-pro') => {
      const state = tile(simulators, udid);
      if (state.kind !== 'not-booted') throw new Error('expected not-booted');
      return [notBootedTitle(state), notBootedNote(state)];
    };
    expect(notBooted(installed(device()))).toEqual(['iPhone 17 Pro is shut down', 'Boot it again, or pick another device.']);
    expect(notBooted(installed(device({ udid: 'ipad', state: 'booted' }), device()))).toEqual(['iPhone 17 Pro is shut down', 'Boot it again, or pick one that’s on.']);
    expect(notBooted(installed(device()), '')).toEqual(['No simulator booted', 'Pick a device to boot. An agent that boots one shows up here too.']);
    expect(notBooted(installed(), '')).toEqual(['No devices in Xcode', 'Add one in Xcode: Window ▸ Devices and Simulators.']);
  });

  it('keeps each group of devices in its order when it puts the booted ones first', () => {
    const states = ['shutdown', 'booted', 'shutting-down', 'booting', 'booted'] as const;
    expect(bootedFirst(states.map((state, index) => ({ state, index }))).map(({ index }) => index)).toEqual([1, 4, 3, 0, 2]);
  });
});
