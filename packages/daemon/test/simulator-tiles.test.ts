// The tile an agent's simulator gets by itself: its harness's hooks say a command ran, simctl (a fake) that the device
// is booted, and the tile says who drove the phone last.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { systemClock } from '../src/clock.ts';
import { daemonPaths } from '../src/paths.ts';
import type { BoardItem } from '../src/protocol.ts';
import { hashToken } from '../src/tokens.ts';
import { surfaceKey, windowPanes, type Surface, type WindowLayout } from '../src/window-layout.ts';
import { connectTestClient, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';
import { createFakeServeSim, createFakeSimctl, fakeSimctlState, IPAD, IPHONE } from './simulator-fakes.ts';

const SIZE = { cols: 120, rows: 40 };

/** What a hook says of the call besides its command: `subagent` ran it, or it runs in the background. */
interface Call {
  callId?: string;
  background?: boolean;
  subagent?: string;
}

async function setUp({ booted = [IPHONE] }: { booted?: string[] } = {}) {
  const state = fakeSimctlState();
  for (const device of state.devices) device.state = booted.includes(device.udid) ? 'Booted' : 'Shutdown';
  const simctl = createFakeSimctl(state);
  const serveSim = createFakeServeSim();
  const dataDir = tempDataDir();
  let ahead = 0;
  const daemon = await startTestDaemon({
    clock: { ...systemClock, now: () => systemClock.now() + ahead },
    dataDir,
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({ scenario: 'output', home: tempDataDir(), idleNotifyMs: 200 }),
    simulators: { xcrun: simctl.xcrun, xcodeSelect: simctl.xcodeSelect, platform: 'darwin', middlewareUrl: serveSim.middlewareUrl, hostEnv: serveSim.env, intel: false },
  });
  const client = await connectTestClient(daemon);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, name: 'app' });
  const spawn = (name: string, more: { huddleChat?: boolean; huddle?: string; harness?: 'codex' } = {}) => client.call('agent.spawn', { zoneId: zone.id, name, ...more, ...SIZE });
  /** Posts to the hook ingress that the agent's harness ran `command`, under a token put in place of its own for the post. */
  const ran = async (sessionId: string, command: string, event = 'PostToolUse', more: Call = {}) => {
    const token = `token-${sessionId}`;
    const db = new DatabaseSync(daemonPaths(dataDir).database);
    const setToken = db.prepare('UPDATE sessions SET hook_token_sha256 = ? WHERE id = ?');
    const { hook_token_sha256: own } = db.prepare('SELECT hook_token_sha256 FROM sessions WHERE id = ?').get(sessionId) as { hook_token_sha256: string | null };
    try {
      setToken.run(hashToken(token), sessionId);
      const response = await fetch(`http://127.0.0.1:${daemon.hookPort}/hooks`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ session_id: sessionId, hook_event_name: event, agent_id: more.subagent, tool_name: 'Bash', tool_use_id: more.callId, tool_input: { command, ...(more.background === true ? { run_in_background: true } : {}) }, tool_response: {} }),
      });
      expect(response.status).toBe(200);
    } finally {
      setToken.run(own, sessionId);
      db.close();
    }
  };
  /** The simulator tiles on the main board, or on `huddle`'s own. */
  const tiles = async (huddle?: string): Promise<BoardItem[]> => (await client.call('item.list', huddle === undefined ? undefined : { huddle })).filter((item) => item.kind === 'simulator');
  /** The simulators that are tabs in the window of `sessionId`. */
  const tabs = async (sessionId: string): Promise<string[]> => {
    const layout = await client.call('shell.windowLayout', { owner: { kind: 'agent', id: sessionId } });
    return layout === null ? [] : windowPanes(layout).flatMap((pane) => pane.tabs.map(surfaceKey).filter((key) => key.startsWith('simulator:')));
  };
  /** Who the daemon says drove device `udid` last. */
  const driver = async (udid: string) => (await client.call('simulators.list')).devices.find((device) => device.udid === udid)?.lastDriver?.name;
  /** Waits until the simulator tiles' devices and last drivers read as `expected`, in the order they were made. */
  const shows = (expected: [device: string, driver: string | undefined][]) =>
    expect.poll(async () => (await tiles()).map(({ data }) => [data.deviceName, (data.lastDriver as { name: string } | null | undefined)?.name]), { timeout: 10_000 }).toEqual(expected);
  const lists = () => simctl.calls().filter((call) => call.includes('list')).length;
  const starting = (sessionId: string, command: string, more: Call = {}) => ran(sessionId, command, 'PreToolUse', more);
  /** Puts a new device in Xcode's list, as `simctl create` does, then boots it unless `on` is false. */
  const make = (udid: string, name: string, on = true) => {
    state.devices.push({ udid, name, runtime: state.runtimes[0]!.identifier, state: on ? 'Booted' : 'Shutdown' });
    simctl.setState(state);
  };
  const hoursPass = (hours: number) => (ahead += hours * 60 * 60_000);
  return { client, simctl, state, zone, spawn, ran, starting, make, tiles, tabs, driver, shows, lists, hoursPass };
}

describe('a simulator an agent drives', () => {
  it('gets a tile right of that agent, in its zone, naming the agent that drove it', async () => {
    const { client, zone, spawn, ran, tiles, shows } = await setUp();
    const builder = await spawn('Builder');
    await client.call('agent.move', { sessionId: builder.sessionId, zoneId: zone.id, x: 40, y: 80 });
    await ran(builder.sessionId, 'xcrun simctl boot "iPhone 17 Pro"');
    await shows([['iPhone 17 Pro', 'Builder']]);
    const [tile] = await tiles();
    // An agent's tile is 256 wide, and tiles stand 16 apart.
    expect(tile).toMatchObject({ zoneId: zone.id, x: 312, y: 80, width: 260, height: 540, data: { udid: IPHONE, lastDriver: { sessionId: builder.sessionId, name: 'Builder' } } });
  });

  it('keeps one tile when a second agent drives it, which then says that agent drove it last', async () => {
    const { spawn, ran, tiles, shows } = await setUp();
    const [builder, tester] = [await spawn('Builder'), await spawn('Tester')];
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([['iPhone 17 Pro', 'Builder']]);
    const [first] = await tiles();
    await ran(tester.sessionId, 'xcrun simctl launch booted com.acme.app');
    await shows([['iPhone 17 Pro', 'Tester']]);
    expect((await tiles())[0]).toMatchObject({ id: first!.id, x: first!.x, y: first!.y });
  });

  it('makes one tile of two agents driving it at once', async () => {
    const { spawn, ran, shows } = await setUp({ booted: [IPHONE, IPAD] });
    const [builder, tester] = [await spawn('Builder'), await spawn('Tester')];
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await ran(tester.sessionId, `xcrun simctl install ${IPHONE} App.app`);
    // The commands are taken in turn: with the iPad's tile there, both of the iPhone's are done.
    await ran(tester.sessionId, 'xcrun simctl boot "iPad Air"');
    await shows([
      ['iPhone 17 Pro', 'Tester'],
      ['iPad Air', 'Tester'],
    ]);
  });

  it("names the driver on a tile the user put on the board", async () => {
    const { client, spawn, ran, shows } = await setUp();
    await client.call('item.create', { kind: 'simulator', zoneId: null, x: 0, y: 900, width: 260, height: 540, data: { udid: IPHONE, deviceName: 'iPhone 17 Pro' } });
    const builder = await spawn('Builder');
    await ran(builder.sessionId, 'xcrun simctl launch booted com.acme.app');
    await shows([['iPhone 17 Pro', 'Builder']]);
  });

  it("is a tab of its huddle's chat, not a tile, when a huddle's agent drove it, and says who drove it last", async () => {
    const { spawn, ran, tiles, tabs, driver } = await setUp();
    const chat = await spawn('Chat', { huddleChat: true });
    const helper = await spawn('Helper', { huddle: chat.sessionId });
    await ran(helper.sessionId, 'xcrun simctl launch booted com.acme.app');
    await expect.poll(() => tabs(chat.sessionId), { timeout: 10_000 }).toEqual([`simulator:${IPHONE}`]);
    expect(await driver(IPHONE)).toBe('Helper');
    await ran(chat.sessionId, 'xcrun simctl install booted App.app');
    await expect.poll(() => driver(IPHONE), { timeout: 10_000 }).toBe('Chat');
    expect(await tabs(chat.sessionId)).toEqual([`simulator:${IPHONE}`]);
    expect(await tiles()).toEqual([]);
    expect(await tiles(chat.sessionId)).toEqual([]);
  });

  it("stays on its tile, with no tab, when a huddle's agent drives one that is on the board", async () => {
    const { client, spawn, ran, shows, tabs } = await setUp();
    await client.call('item.create', { kind: 'simulator', zoneId: null, x: 0, y: 900, width: 260, height: 540, data: { udid: IPHONE, deviceName: 'iPhone 17 Pro' } });
    const chat = await spawn('Chat', { huddleChat: true });
    await ran(chat.sessionId, 'xcrun simctl launch booted com.acme.app');
    await shows([['iPhone 17 Pro', 'Chat']]);
    expect(await tabs(chat.sessionId)).toEqual([]);
  });

  it('gives a huddle no second tab for one it closed while the simulator was on, until that has been off', async () => {
    const { client, simctl, state, spawn, ran, tabs, driver } = await setUp();
    const chat = await spawn('Chat', { huddleChat: true });
    const helper = await spawn('Helper', { huddle: chat.sessionId });
    const turn = (to: 'Booted' | 'Shutdown') => {
      for (const device of state.devices) device.state = device.udid === IPHONE ? to : 'Shutdown';
      simctl.setState(state);
    };
    await ran(chat.sessionId, 'xcrun simctl launch booted com.acme.app');
    await expect.poll(() => tabs(chat.sessionId), { timeout: 10_000 }).toEqual([`simulator:${IPHONE}`]);
    await client.call('shell.moveSurface', { surface: { kind: 'simulator', udid: IPHONE }, from: { kind: 'agent', id: chat.sessionId }, to: null });
    await ran(helper.sessionId, 'xcrun simctl launch booted com.acme.app');
    await expect.poll(() => driver(IPHONE), { timeout: 10_000 }).toBe('Helper');
    expect(await tabs(chat.sessionId)).toEqual([]);
    turn('Shutdown');
    expect(await driver(IPHONE)).toBeUndefined();
    turn('Booted');
    await ran(helper.sessionId, 'xcrun simctl launch booted com.acme.app');
    await expect.poll(() => tabs(chat.sessionId), { timeout: 10_000 }).toEqual([`simulator:${IPHONE}`]);
  });

  it('takes the tab out of a window that is closed once the simulator is off, so turning it on brings none back', async () => {
    const { simctl, state, spawn, ran, tabs, driver } = await setUp();
    const chat = await spawn('Chat', { huddleChat: true });
    const turn = (to: 'Booted' | 'Shutdown') => {
      for (const device of state.devices) device.state = device.udid === IPHONE ? to : 'Shutdown';
      simctl.setState(state);
    };
    await ran(chat.sessionId, 'xcrun simctl launch booted com.acme.app');
    await expect.poll(() => tabs(chat.sessionId), { timeout: 10_000 }).toEqual([`simulator:${IPHONE}`]);
    turn('Shutdown');
    await driver(IPHONE);
    await expect.poll(() => tabs(chat.sessionId)).toEqual([]);
    turn('Booted');
    await driver(IPHONE);
    expect(await tabs(chat.sessionId)).toEqual([]);
    await ran(chat.sessionId, 'xcrun simctl launch booted com.acme.app');
    await expect.poll(() => tabs(chat.sessionId), { timeout: 10_000 }).toEqual([`simulator:${IPHONE}`]);
  });

  it('gives a huddle no second tab for one added by hand and closed while the simulator was on', async () => {
    const { client, spawn, ran, tabs, driver } = await setUp();
    const chat = await spawn('Chat', { huddleChat: true });
    const owner = { kind: 'agent', id: chat.sessionId } as const;
    const pane = (...tabs: Surface[]): WindowLayout => ({ type: 'pane', id: 'main', tabs, active: 'own' });
    await driver(IPHONE);
    await client.call('shell.setWindowLayout', { owner, layout: pane({ kind: 'own' }, { kind: 'simulator', udid: IPHONE }) });
    expect(await tabs(chat.sessionId)).toEqual([`simulator:${IPHONE}`]);
    await client.call('shell.setWindowLayout', { owner, layout: pane({ kind: 'own' }) });
    await ran(chat.sessionId, 'xcrun simctl launch booted com.acme.app');
    await expect.poll(() => driver(IPHONE), { timeout: 10_000 }).toBe('Chat');
    expect(await tabs(chat.sessionId)).toEqual([]);
  });

  it("takes over the tile of the agent's last one once that has shut down, so tiles don't pile up", async () => {
    const { client, simctl, state, spawn, ran, tiles, shows } = await setUp();
    const builder = await spawn('Builder');
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([['iPhone 17 Pro', 'Builder']]);
    const [first] = await tiles();
    for (const device of state.devices) device.state = device.udid === IPAD ? 'Booted' : 'Shutdown';
    simctl.setState(state);
    await ran(builder.sessionId, `xcrun simctl boot ${IPAD}`);
    await shows([['iPad Air', 'Builder']]);
    expect((await tiles())[0]).toMatchObject({ id: first!.id, data: { udid: IPAD } });
    // One the user put there stays on its own device.
    await client.call('item.delete', { id: first!.id });
    await client.call('item.create', { kind: 'simulator', zoneId: null, x: 0, y: 900, width: 260, height: 540, data: { udid: IPAD, deviceName: 'iPad Air' } });
    await ran(builder.sessionId, `xcrun simctl launch ${IPAD} com.acme.app`);
    await shows([['iPad Air', 'Builder']]);
    for (const device of state.devices) device.state = device.udid === IPHONE ? 'Booted' : 'Shutdown';
    simctl.setState(state);
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([
      ['iPad Air', 'Builder'],
      ['iPhone 17 Pro', 'Builder'],
    ]);
  });

  it('gets no tile while it is not booted, whatever the command said', async () => {
    const { spawn, ran, shows } = await setUp({ booted: [IPAD] });
    const builder = await spawn('Builder');
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await ran(builder.sessionId, `xcrun simctl launch ${IPAD} com.acme.app`);
    await shows([['iPad Air', 'Builder']]);
  });

  it('gets no tile from `booted` with several booted, until the agent has driven one by name', async () => {
    const { spawn, ran, shows } = await setUp({ booted: [IPHONE, IPAD] });
    const [builder, tester] = [await spawn('Builder'), await spawn('Tester')];
    await ran(tester.sessionId, 'xcrun simctl launch booted com.acme.app');
    await ran(builder.sessionId, `xcrun simctl boot ${IPAD}`);
    await shows([['iPad Air', 'Builder']]);
    await ran(tester.sessionId, `xcrun simctl boot ${IPAD}`);
    await shows([['iPad Air', 'Tester']]);
    await ran(tester.sessionId, 'xcrun simctl launch booted com.acme.app');
    await ran(tester.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([
      ['iPad Air', 'Tester'],
      ['iPhone 17 Pro', 'Tester'],
    ]);
  });

  it("is the one `booted` means with several booted, for the huddle's agent that drove it in a tab, but not for another", async () => {
    const { client, zone, spawn, ran, tabs, shows } = await setUp({ booted: [IPHONE, IPAD] });
    const chat = await spawn('Chat', { huddleChat: true });
    const helper = await spawn('Helper', { huddle: chat.sessionId });
    await ran(chat.sessionId, `xcrun simctl launch ${IPHONE} com.acme.app`);
    await expect.poll(() => tabs(chat.sessionId), { timeout: 10_000 }).toEqual([`simulator:${IPHONE}`]);
    // Tiles the user adds name no driver until the next command is known to have driven theirs.
    for (const [udid, deviceName, x] of [[IPHONE, 'iPhone 17 Pro', 400], [IPAD, 'iPad', 800]] as const) {
      await client.call('item.create', { kind: 'simulator', zoneId: zone.id, x, y: 80, width: 260, height: 540, data: { udid, deviceName } });
    }
    await ran(helper.sessionId, 'xcrun simctl launch booted com.acme.app');
    await ran(chat.sessionId, 'xcrun simctl launch booted com.acme.app');
    await shows([['iPhone 17 Pro', 'Chat'], ['iPad', undefined]]);
  });

  it('gets no tile when only the shell knows which it is, unless the agent drove it before', async () => {
    const { client, spawn, ran, shows } = await setUp();
    const [builder, tester] = [await spawn('Builder'), await spawn('Tester')];
    await ran(tester.sessionId, 'xcrun simctl boot "$UDID"');
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    // The commands are taken in turn, so the tester's made none.
    await shows([['iPhone 17 Pro', 'Builder']]);
    await client.call('agent.setName', { sessionId: builder.sessionId, name: 'Maker' });
    await ran(builder.sessionId, 'xcrun simctl launch "$UDID" com.acme.app');
    await shows([['iPhone 17 Pro', 'Maker']]);
  });

  it('stays off the board once its tile is removed, until it has shut down', async () => {
    const { client, simctl, state, spawn, ran, tiles, shows } = await setUp({ booted: [IPHONE, IPAD] });
    const [builder, tester] = [await spawn('Builder'), await spawn('Tester')];
    const booted = (...udids: string[]) => {
      for (const device of state.devices) device.state = udids.includes(device.udid) ? 'Booted' : 'Shutdown';
      simctl.setState(state);
    };
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([['iPhone 17 Pro', 'Builder']]);
    await client.call('item.delete', { id: (await tiles())[0]!.id });
    await ran(builder.sessionId, `xcrun simctl launch ${IPHONE} com.acme.app`);
    await ran(builder.sessionId, `xcrun simctl boot ${IPAD}`);
    await shows([['iPad Air', 'Builder']]);
    booted(IPAD);
    await ran(tester.sessionId, `xcrun simctl launch ${IPAD} com.acme.app`);
    await shows([['iPad Air', 'Tester']]);
    booted(IPHONE, IPAD);
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([
      ['iPad Air', 'Tester'],
      ['iPhone 17 Pro', 'Builder'],
    ]);
  });

  it('gets a tile for the next agent after a huddle closed and took its tab with it', async () => {
    const { client, spawn, ran, tabs, shows } = await setUp();
    const chat = await spawn('Chat', { huddleChat: true });
    const helper = await spawn('Helper', { huddle: chat.sessionId });
    const tester = await spawn('Tester');
    await ran(helper.sessionId, `xcrun simctl launch ${IPHONE} com.acme.app`);
    await expect.poll(() => tabs(chat.sessionId), { timeout: 10_000 }).toEqual([`simulator:${IPHONE}`]);
    await client.call('agent.delete', { sessionId: helper.sessionId, force: true });
    await client.call('agent.delete', { sessionId: chat.sessionId, force: true });
    await ran(tester.sessionId, `xcrun simctl launch ${IPHONE} com.acme.app`);
    await shows([['iPhone 17 Pro', 'Tester']]);
  });

  it('stays off the board when its tile was removed with the command agents use', async () => {
    const { client, spawn, ran, tiles, shows } = await setUp({ booted: [IPHONE, IPAD] });
    const builder = await spawn('Builder');
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([['iPhone 17 Pro', 'Builder']]);
    // As `agent-board delete` does it: the daemon takes the item off for whoever asked.
    await client.call('orchestrator.deleteItem', { id: (await tiles())[0]!.id });
    await ran(builder.sessionId, `xcrun simctl launch ${IPHONE} com.acme.app`);
    await ran(builder.sessionId, `xcrun simctl boot ${IPAD}`);
    await shows([['iPad Air', 'Builder']]);
  });

  it('counts a command that failed after it: the simulator list says what is booted', async () => {
    const { spawn, ran, shows } = await setUp();
    const builder = await spawn('Builder');
    await ran(builder.sessionId, 'xcrun simctl launch booted com.acme.app && make test', 'PostToolUseFailure');
    await shows([['iPhone 17 Pro', 'Builder']]);
  });

  it('is asked of simctl only after a command that drives one', async () => {
    const { spawn, ran, shows, lists } = await setUp();
    const builder = await spawn('Builder');
    await ran(builder.sessionId, 'pnpm test');
    await ran(builder.sessionId, 'xcrun simctl list devices');
    expect(lists()).toBe(0);
    await ran(builder.sessionId, 'xcrun simctl boot "iPhone 17 Pro"');
    await shows([['iPhone 17 Pro', 'Builder']]);
    expect(lists()).toBe(1);
  });

  it('is not asked about when a tile is removed with the setting off', async () => {
    const { client, spawn, ran, tiles, shows, lists } = await setUp();
    const builder = await spawn('Builder');
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([['iPhone 17 Pro', 'Builder']]);
    await client.call('settings.set', { placeSimulatorTiles: false });
    await client.call('item.delete', { id: (await tiles())[0]!.id });
    await client.call('settings.set', { placeSimulatorTiles: true });
    await ran(builder.sessionId, `xcrun simctl launch ${IPHONE} com.acme.app`);
    await shows([['iPhone 17 Pro', 'Builder']]);
    // One for each command, none for the removal.
    expect(lists()).toBe(2);
  });

  it('is left alone with the setting off', async () => {
    const { client, spawn, ran, shows, lists } = await setUp();
    const builder = await spawn('Builder');
    await client.call('settings.set', { placeSimulatorTiles: false });
    await ran(builder.sessionId, 'xcrun simctl boot "iPhone 17 Pro"');
    expect(lists()).toBe(0);
    await client.call('settings.set', { placeSimulatorTiles: true });
    await ran(builder.sessionId, 'xcrun simctl boot "iPhone 17 Pro"');
    await shows([['iPhone 17 Pro', 'Builder']]);
    expect(lists()).toBe(1);
  });
});

describe("a simulator moved between its huddle's pop-up and the board", () => {
  /** A huddle in the zone, its chat's tile at (40, 80), with the iPhone its helper drove as a tab. */
  const withTab = async () => {
    const all = await setUp({ booted: [IPHONE, IPAD] });
    const chat = await all.spawn('ACME-726', { huddleChat: true });
    const helper = await all.spawn('Builder', { huddle: chat.sessionId });
    await all.client.call('agent.move', { sessionId: chat.sessionId, zoneId: all.zone.id, x: 40, y: 80 });
    await all.ran(helper.sessionId, `xcrun simctl launch ${IPHONE} com.acme.app`);
    await expect.poll(() => all.tabs(chat.sessionId), { timeout: 10_000 }).toEqual([`simulator:${IPHONE}`]);
    const move = { udid: IPHONE, sessionId: chat.sessionId };
    return { ...all, chat, helper, move, tab: [`simulator:${IPHONE}`] };
  };

  it('lands right of its huddle, in its zone, says which it came from and who drove it, and keeps its tab', async () => {
    const { client, zone, chat, helper, move, tiles, tabs, tab } = await withTab();
    const tile = await client.call('simulators.putOnBoard', move);
    const huddle = (await client.call('agent.list')).find((agent) => agent.sessionId === chat.sessionId)!;
    expect(tile).toMatchObject({
      kind: 'simulator',
      zoneId: zone.id,
      y: 80,
      width: 260,
      height: 540,
      data: { udid: IPHONE, deviceName: 'iPhone 17 Pro', huddle: { sessionId: chat.sessionId, name: huddle.name }, lastDriver: { sessionId: helper.sessionId, name: 'Builder' } },
    });
    expect(tile.x).toBeGreaterThanOrEqual(40 + 256);
    expect(await tiles()).toEqual([tile]);
    expect(await tabs(chat.sessionId)).toEqual(tab);
    expect(await client.call('flowEdge.list')).toEqual([]);
  });

  it('is one tile however often it is put there, a helper asking or two at once', async () => {
    const { client, helper, move, tiles } = await withTab();
    const [one, two] = await Promise.all([client.call('simulators.putOnBoard', move), client.call('simulators.putOnBoard', { ...move, sessionId: helper.sessionId })]);
    expect(two.id).toBe(one.id);
    expect(await tiles()).toHaveLength(1);
  });

  it('stays where it is when a tile on the board shows it already, which is from that huddle then', async () => {
    const { client, chat, move, tiles } = await withTab();
    const made = await client.call('item.create', { kind: 'simulator', zoneId: null, x: 0, y: 2000, width: 260, height: 540, data: { udid: IPHONE, deviceName: 'iPhone 17 Pro' } });
    expect(await client.call('simulators.putOnBoard', move)).toMatchObject({ id: made.id, zoneId: null, x: 0, y: 2000, data: { huddle: { sessionId: chat.sessionId } } });
    expect(await tiles()).toHaveLength(1);
  });

  it("comes to its huddle from a huddle's own board or from another board, where it can't be seen from here", async () => {
    const { client, zone, chat, move, tiles } = await withTab();
    const loose = { kind: 'simulator', zoneId: null, x: 0, y: 2000, width: 260, height: 540, data: { udid: IPHONE, deviceName: 'iPhone 17 Pro' } } as const;
    const beside = { zoneId: zone.id, y: 80, boardId: zone.boardId, data: { huddle: { sessionId: chat.sessionId } } };
    await client.call('item.create', { ...loose, huddle: chat.sessionId });
    const tile = await client.call('simulators.putOnBoard', move);
    expect(tile).toMatchObject(beside);
    expect(await tiles(chat.sessionId)).toEqual([]);
    expect(await tiles()).toEqual([tile]);

    await client.call('item.delete', { id: tile.id });
    const board = await client.call('boards.create', { name: 'Elsewhere' });
    await client.call('item.create', { ...loose, boardId: board.id });
    const moved = await client.call('simulators.putOnBoard', move);
    expect(moved).toMatchObject(beside);
    expect(await tiles()).toEqual([moved]);
  });

  it('is on the board from one huddle at a time, and comes back to whichever asks', async () => {
    const { client, zone, spawn, move, tiles, tabs, tab } = await withTab();
    const other = await spawn('ACME-727', { huddleChat: true });
    const there = { ...move, sessionId: other.sessionId };
    await client.call('shell.moveSurface', { surface: { kind: 'simulator', udid: IPHONE }, from: null, to: { owner: { kind: 'agent', id: other.sessionId } } });
    const first = await client.call('simulators.putOnBoard', move);
    const second = await client.call('simulators.putOnBoard', there);
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ zoneId: zone.id, data: { huddle: { sessionId: other.sessionId } } });
    expect(await tiles()).toEqual([second]);

    await client.call('simulators.bringBack', move);
    expect(await tiles()).toEqual([]);
    expect([await tabs(move.sessionId), await tabs(other.sessionId)]).toEqual([tab, tab]);

    // At once from both: one of them has it, and never both.
    await Promise.all([client.call('simulators.putOnBoard', move), client.call('simulators.putOnBoard', there), client.call('simulators.bringBack', move), client.call('simulators.putOnBoard', there)]);
    expect((await tiles()).map(({ data }) => (data.huddle as { sessionId: string }).sessionId)).toEqual([other.sessionId]);
  });

  it('is brought back after a put asked for just before, never leaving the tile', async () => {
    const { client, move, tiles, tabs, tab } = await withTab();
    await Promise.all([client.call('simulators.putOnBoard', move), client.call('simulators.bringBack', move)]);
    expect(await tiles()).toEqual([]);
    expect(await tabs(move.sessionId)).toEqual(tab);
  });

  it("keeps its tab in every huddle that has it while it is out from one, though its device is off", async () => {
    const { client, simctl, state, spawn, move, tabs, tab } = await withTab();
    const other = await spawn('ACME-727', { huddleChat: true });
    const ownTab = (udid: string, id: string) => client.call('shell.moveSurface', { surface: { kind: 'simulator', udid }, from: null, to: { owner: { kind: 'agent', id } } });
    // The iPad, out from none, says when the tabs of those off have gone.
    for (const udid of [IPAD, IPHONE]) await ownTab(udid, other.sessionId);
    await client.call('simulators.putOnBoard', move);
    for (const device of state.devices) device.state = 'Shutdown';
    simctl.setState(state);
    await client.call('simulators.list');
    await expect.poll(() => tabs(other.sessionId), { timeout: 10_000 }).not.toContain(`simulator:${IPAD}`);
    expect([await tabs(move.sessionId), await tabs(other.sessionId)]).toEqual([tab, tab]);
  });

  it("is the user's own once its huddle is gone, and stays away when they remove it", async () => {
    const { client, chat, helper, move, spawn, ran, tiles, shows } = await withTab();
    await client.call('simulators.putOnBoard', move);
    for (const { sessionId } of [helper, chat]) await client.call('agent.delete', { sessionId });
    await expect.poll(async () => (await tiles()).map(({ data }) => data.huddle), { timeout: 10_000 }).toEqual([null]);
    await client.call('item.delete', { id: (await tiles())[0]!.id });
    const tester = await spawn('Tester');
    await ran(tester.sessionId, `xcrun simctl launch ${IPHONE} com.acme.app`);
    // The commands are taken in turn, so the first made none.
    await ran(tester.sessionId, `xcrun simctl launch ${IPAD} com.acme.app`);
    await shows([['iPad Air', 'Tester']]);
  });

  it('is not brought back while it is off, and is once it is on', async () => {
    const { client, simctl, state, move, tiles, tabs, tab } = await withTab();
    const tile = await client.call('simulators.putOnBoard', move);
    const iphone = state.devices.find((device) => device.udid === IPHONE)!;
    iphone.state = 'Shutdown';
    simctl.setState(state);
    await expect(client.call('simulators.bringBack', move)).rejects.toMatchObject({ message: 'iPhone 17 Pro is off: boot it first, then bring it back' });
    expect(await tiles()).toEqual([tile]);
    iphone.state = 'Booted';
    simctl.setState(state);
    await client.call('simulators.bringBack', move);
    expect(await tiles()).toEqual([]);
    expect(await tabs(move.sessionId)).toEqual(tab);
  });

  it('goes back to its tab, and its tile goes', async () => {
    const { client, chat, move, tiles, tabs, tab } = await withTab();
    await client.call('simulators.putOnBoard', move);
    expect(await client.call('simulators.bringBack', move)).toBeNull();
    expect(await tiles()).toEqual([]);
    expect(await tabs(chat.sessionId)).toEqual(tab);
    // Again, with nothing on the board, is no error.
    expect(await client.call('simulators.bringBack', move)).toBeNull();
  });

  it('gets its tab back when that was closed while it was on the board', async () => {
    const { client, chat, move, tabs, tab } = await withTab();
    await client.call('simulators.putOnBoard', move);
    await client.call('shell.moveSurface', { surface: { kind: 'simulator', udid: IPHONE }, from: { kind: 'agent', id: chat.sessionId }, to: null });
    expect(await tabs(chat.sessionId)).toEqual([]);
    await client.call('simulators.bringBack', move);
    expect(await tabs(chat.sessionId)).toEqual(tab);
  });

  it('is still driven by the huddle on the board, and says so once its tile is removed', async () => {
    const { client, chat, move, ran, shows, tiles, driver } = await withTab();
    await client.call('simulators.putOnBoard', move);
    await ran(chat.sessionId, `xcrun simctl launch ${IPHONE} com.acme.app`);
    await shows([['iPhone 17 Pro', 'ACME-726']]);
    await client.call('item.delete', { id: (await tiles())[0]!.id });
    const [helper] = (await client.call('agent.list')).filter((agent) => agent.huddle === chat.sessionId);
    await ran(helper!.sessionId, `xcrun simctl launch ${IPHONE} com.acme.app`);
    await expect.poll(() => driver(IPHONE), { timeout: 10_000 }).toBe('Builder');
    expect(await tiles()).toEqual([]);
  });

  it('keeps its tab while it is on the board and off', async () => {
    const { client, simctl, state, chat, move, tabs, tab } = await withTab();
    await client.call('simulators.putOnBoard', move);
    for (const device of state.devices) device.state = device.udid === IPAD ? 'Booted' : 'Shutdown';
    simctl.setState(state);
    await client.call('simulators.list');
    await client.call('simulators.list');
    expect(await tabs(chat.sessionId)).toEqual(tab);
  });

  it('is refused for a phone that is no tab there, and for no agent', async () => {
    const { client, move } = await withTab();
    await expect(client.call('simulators.putOnBoard', { ...move, udid: IPAD })).rejects.toMatchObject({ message: expect.stringContaining('is no tab of') });
    await expect(client.call('simulators.putOnBoard', { ...move, sessionId: 'nobody' })).rejects.toMatchObject({ message: 'there is no agent nobody' });
  });
});

describe('a simulator an agent makes and boots through a variable', () => {
  const makes = (name: string) => `U=$(xcrun simctl create "${name}" "iPhone 17 Pro"); xcrun simctl boot "$U"`;
  const NEW = '5F0C3D4A-3333-4E2B-9C1D-000000000003';
  const OTHER = '5F0C3D4A-4444-4E2B-9C1D-000000000004';

  it('gets its tile from that one command', async () => {
    const { spawn, ran, starting, make, tiles, shows, lists } = await setUp();
    const builder = await spawn('Builder');
    await starting(builder.sessionId, makes('Test'), { callId: 'call-1' });
    // The command was held until the list was read.
    expect(lists()).toBe(1);
    make(NEW, 'Test');
    await ran(builder.sessionId, makes('Test'), 'PostToolUse', { callId: 'call-1' });
    await shows([['Test', 'Builder']]);
    expect((await tiles())[0]!.data.udid).toBe(NEW);
    expect(lists()).toBe(2);
  });

  it('is told from an older one of the same name', async () => {
    const { spawn, ran, starting, make, tiles, shows } = await setUp();
    const builder = await spawn('Builder');
    make(OTHER, 'Test');
    await starting(builder.sessionId, makes('Test'));
    make(NEW, 'Test');
    await ran(builder.sessionId, makes('Test'));
    await shows([['Test', 'Builder']]);
    expect((await tiles())[0]!.data.udid).toBe(NEW);
  });

  it("gets no tile when its boot fails, nor does the one another agent boots meanwhile, for that agent", async () => {
    const { spawn, ran, starting, make, shows } = await setUp();
    const [builder, tester] = [await spawn('Builder'), await spawn('Tester')];
    await starting(builder.sessionId, makes('Test'));
    await starting(tester.sessionId, makes('Tester phone'));
    make(NEW, 'Test', false);
    make(OTHER, 'Tester phone');
    await ran(builder.sessionId, makes('Test'), 'PostToolUseFailure');
    // The commands are taken in turn, so the builder's made none.
    await ran(tester.sessionId, makes('Tester phone'));
    await shows([['Tester phone', 'Tester']]);
  });

  it("gives nobody a tile when another agent's command made one of the same name at the same time", async () => {
    const { spawn, ran, starting, make, shows } = await setUp();
    const [builder, tester] = [await spawn('Builder'), await spawn('Tester')];
    await starting(builder.sessionId, makes('Test'));
    await starting(tester.sessionId, makes('Test'));
    // Only one of the two was made, and nothing says whose it is.
    make(NEW, 'Test');
    await ran(builder.sessionId, makes('Test'));
    await ran(tester.sessionId, makes('Test'));
    await ran(tester.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([['iPhone 17 Pro', 'Tester']]);
  });

  it("gives nobody a tile while another agent's command that may use the same name runs on in the background", async () => {
    const { spawn, ran, starting, make, shows } = await setUp();
    const [builder, tester] = [await spawn('Builder'), await spawn('Tester')];
    const unnamed = 'U=$(xcrun simctl create "$NAME" type); xcrun simctl boot "$U"';
    await starting(tester.sessionId, unnamed, { background: true });
    await ran(tester.sessionId, unnamed, 'PostToolUse', { background: true });
    await starting(builder.sessionId, makes('Test'));
    make(NEW, 'Test');
    await ran(builder.sessionId, makes('Test'));
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([['iPhone 17 Pro', 'Builder']]);
  });

  // Named by the shell alone, so it may be any name: it holds back every other agent's while it runs.
  const UNNAMED = 'U=$(xcrun simctl create "$NAME" type); xcrun simctl boot "$U"';

  it.each(['Stop', 'StopFailure', 'Interrupt', 'UserPromptSubmit'])("gets its tile after another agent's command never said it ended, once that agent's turn has (%s)", async (event) => {
    const { spawn, ran, starting, make, shows } = await setUp();
    const [builder, tester] = [await spawn('Builder'), await spawn('Tester')];
    await starting(tester.sessionId, UNNAMED);
    await ran(tester.sessionId, '', event);
    await starting(builder.sessionId, makes('Test'));
    make(NEW, 'Test');
    await ran(builder.sessionId, makes('Test'));
    await shows([['Test', 'Builder']]);
  });

  it('gets its tile once the other agent, or its subagent, that had a command running is gone', async () => {
    const { client, spawn, ran, starting, make, shows } = await setUp();
    const [builder, tester] = [await spawn('Builder'), await spawn('Tester')];
    await starting(tester.sessionId, UNNAMED, { subagent: 'sub-1' });
    await ran(tester.sessionId, '', 'SubagentStop', { subagent: 'sub-1' });
    await starting(builder.sessionId, makes('Test'));
    make(NEW, 'Test');
    await ran(builder.sessionId, makes('Test'));
    await shows([['Test', 'Builder']]);
    await starting(tester.sessionId, UNNAMED);
    await ran(tester.sessionId, UNNAMED, 'PostToolUse', { background: true });
    await client.call('agent.stop', { sessionId: tester.sessionId });
    await starting(builder.sessionId, makes('Second'));
    make(OTHER, 'Second');
    await ran(builder.sessionId, makes('Second'));
    await shows([['Test', 'Builder'], ['Second', 'Builder']]);
  });

  it("is still held back by a subagent's command, and one in the background, once their agent's own turn ends", async () => {
    const { spawn, ran, starting, make, shows } = await setUp();
    const [builder, tester, third] = [await spawn('Builder'), await spawn('Tester'), await spawn('Third')];
    await starting(tester.sessionId, makes('Test'), { subagent: 'sub-1' });
    await ran(tester.sessionId, '', 'Stop');
    await starting(third.sessionId, makes('Second'));
    await ran(third.sessionId, makes('Second'), 'PostToolUse', { background: true });
    await ran(third.sessionId, '', 'Stop');
    await starting(builder.sessionId, makes('Test'), { callId: 'call-1' });
    await starting(builder.sessionId, makes('Second'), { callId: 'call-2' });
    make(NEW, 'Test');
    make(OTHER, 'Second');
    await ran(builder.sessionId, makes('Test'), 'PostToolUse', { callId: 'call-1' });
    await ran(builder.sessionId, makes('Second'), 'PostToolUse', { callId: 'call-2' });
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([['iPhone 17 Pro', 'Builder']]);
  });

  it("is not credited to an agent whose command failed, while another's of the same name has waited hours for permission", async () => {
    const { spawn, ran, starting, make, shows, hoursPass } = await setUp();
    const [builder, tester] = [await spawn('Builder'), await spawn('Tester')];
    await starting(tester.sessionId, makes('Test'));
    hoursPass(5);
    await starting(builder.sessionId, makes('Test'));
    make(NEW, 'Test');
    await ran(builder.sessionId, makes('Test'));
    await ran(tester.sessionId, makes('Test'));
    await ran(tester.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([['iPhone 17 Pro', 'Tester']]);
  });

  it("is told from a Codex agent's of the same name, whose command may run on past its turn, and is that agent's once it ends", async () => {
    const { spawn, ran, starting, make, shows } = await setUp();
    const [builder, tester] = [await spawn('Builder'), await spawn('Tester', { harness: 'codex' })];
    await starting(tester.sessionId, makes('Test'), { callId: 'call-1' });
    await starting(tester.sessionId, makes('Second'), { callId: 'call-2' });
    await ran(tester.sessionId, '', 'UserPromptSubmit');
    await ran(tester.sessionId, '', 'Stop');
    await starting(builder.sessionId, makes('Test'));
    make(NEW, 'Test');
    make(OTHER, 'Second');
    await ran(builder.sessionId, makes('Test'));
    await ran(tester.sessionId, makes('Second'), 'PostToolUse', { callId: 'call-2' });
    await shows([['Second', 'Tester']]);
  });

  it('is not held back for good by a command left in the background', async () => {
    const { spawn, ran, starting, make, shows, hoursPass } = await setUp();
    const [builder, tester] = [await spawn('Builder'), await spawn('Tester')];
    await starting(tester.sessionId, UNNAMED);
    await ran(tester.sessionId, UNNAMED, 'PostToolUse', { background: true });
    hoursPass(1.1);
    await starting(builder.sessionId, makes('Test'));
    make(NEW, 'Test');
    await ran(builder.sessionId, makes('Test'));
    await shows([['Test', 'Builder']]);
  });

  it('holds the command 3 s at most for a list that hangs, and asks nothing of a booted device for it', async () => {
    const { simctl, state, spawn, starting } = await setUp({ booted: [IPHONE, IPAD] });
    const builder = await spawn('Builder');
    simctl.setState({ ...state, waitsFor: { list: 'list' } });
    const before = performance.now();
    await starting(builder.sessionId, makes('Test'));
    const held = performance.now() - before;
    expect(held).toBeGreaterThan(2_900);
    // What a Codex agent's hook has, the shortest there is.
    expect(held).toBeLessThan(4_500);
    simctl.release('list');
    expect(simctl.calls().filter((call) => call.includes('spawn'))).toEqual([]);
  });

  it('gets no tile when the list before it failed', async () => {
    const { simctl, state, spawn, ran, starting, make, shows } = await setUp();
    const builder = await spawn('Builder');
    simctl.setState({ ...state, simctlFails: 'CoreSimulatorService is gone' });
    await starting(builder.sessionId, makes('Test'));
    make(NEW, 'Test');
    await ran(builder.sessionId, makes('Test'));
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([['iPhone 17 Pro', 'Builder']]);
  });

  it('gets no tile from a command left in the background', async () => {
    const { spawn, ran, starting, make, shows } = await setUp();
    const builder = await spawn('Builder');
    await starting(builder.sessionId, makes('Test'), { background: true });
    make(NEW, 'Test');
    await ran(builder.sessionId, makes('Test'), 'PostToolUse', { background: true });
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([['iPhone 17 Pro', 'Builder']]);
  });

  it('gets no tile when the simulators before it could not be listed', async () => {
    const { simctl, state, spawn, ran, starting, make, shows } = await setUp({ booted: [IPHONE] });
    const builder = await spawn('Builder');
    state.xcode = 'missing';
    simctl.setState(state);
    await starting(builder.sessionId, makes('iPad Air'));
    state.xcode = 'installed';
    for (const device of state.devices) device.state = 'Booted';
    make(NEW, 'Test');
    // Its own was not made; the iPad was there before.
    await ran(builder.sessionId, makes('iPad Air'));
    await ran(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await shows([['iPhone 17 Pro', 'Builder']]);
  });

  it('is not listed with the setting off, nor before a command that makes none', async () => {
    const { client, spawn, starting, ran, lists } = await setUp();
    const builder = await spawn('Builder');
    await starting(builder.sessionId, 'pnpm test');
    await starting(builder.sessionId, `xcrun simctl boot ${IPHONE}`);
    await client.call('settings.set', { placeSimulatorTiles: false });
    await starting(builder.sessionId, makes('Test'));
    await ran(builder.sessionId, makes('Test'));
    expect(lists()).toBe(0);
  });
});
