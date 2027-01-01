import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { fakeHarnessEnv, McpClient } from '@agent-board/fake-harness';
import { createFakeGitHub, FAKE_GITHUB_STATE } from '@agent-board/tracker/testing';
import { agentNoteSize } from '../src/agent-notes.ts';
import { BOARD_ARRANGE_GAP } from '../src/arrange-board.ts';
import { CLUSTER_LABEL_SIZE } from '../src/board-arrange.ts';
import { AGENT_TILE_SIZE, besideSpot, clearOf, freeTileSlot, zoneGrid, overlaps as rectsOverlap, CREW_GAP, GRID_COLUMN as COLUMN, freeZoneSpot, GRID_ORIGIN as FIRST, gridPoint, isClosed, isFolded, TILE_SIZES_VIEW_KEY, CHIP_SIZE, OVERLAPS_VIEW_KEY, PERCH_ROOM, PUT_DOWN_VIEW_KEY, RAIL_GAP, ROW_STEP, sizedFootprint, SPACING_GAPS, TILE_GAP, tileSizeKey, tileSlot, ZONE_PADDING, type Rect, type Size } from '../src/board-layout.ts';
import type { DaemonClient } from '../src/client.ts';
import { readLayoutBoard, spotBesideAgent, spotFor } from '../src/orchestrator-layout.ts';
import type { DaemonCall } from '../src/protocol.ts';
import { SPINE_GAPS } from '../src/spine-layout.ts';
import { daemonPaths } from '../src/paths.ts';
import { RULE_SETTLE_MS } from '../src/zone-rules.ts';
import { lintLine, spareSlots } from '../src/zone-map.ts';
import { tilesTop, TOP_ROW_MOST_WIDTH, topRow, topRowGap } from '../src/zone-top-row.ts';
import { AGENT_NOTE_SIZE, BOARD_ERROR, CREW_CARD_SIZE, FOLDED_ZONE_SIZE, measuredText, RPC_ERROR, STICKY_SIZE, type Agent, type AgentUpdatedEvent, type ArrangeLayout, type BoardItem, type DaemonEvent, type DaemonMethod, type ExpandedBox, type MeasuredBox, type OverlapsFreedEvent, type RemoveAsk, type Zone } from '../src/protocol.ts';
import { agentFixture } from './agent-fixture.ts';
import { connectTestClient, git, recordEvents, startTestDaemon, TEST_CLI_LAUNCHER, tempDataDir, tempRepo } from './helpers.ts';

/** The gap between a Normal zone's top-row items. */
const TOP_ROW_GAP = topRowGap('normal');

// Orchestrators laying out their zone: move, arrange, groups and notes, each checked against the orchestrator's scope,
// placed clear of what is there by the board's rules, and logged.

const SIZE = { cols: 120, rows: 40 };

/** A daemon with two zones of different repos, which let no agent orchestrate unless a test does. */
async function layoutDaemon({ gh }: { gh?: string } = {}) {
  const dataDir = tempDataDir();
  const daemon = await startTestDaemon({
    dataDir,
    worktreesDir: tempDataDir(),
    agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200 }),
    ...(gh === undefined ? {} : { gh, pullRequestPollMs: 100 }),
  });
  const client = await connectTestClient(daemon);
  const recorder = recordEvents(client);
  const repo = tempRepo();
  // On GitHub, where a fake gh finds its agents' pull requests.
  if (gh !== undefined) git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
  // At normal spacing, the gaps these tests are written in; a test of another spacing sets its zone's.
  await client.call('settings.set', { arrangeSpacing: 'normal' });
  const zone = await client.call('zone.add', { path: repo, x: 0, y: 0, width: 1200, height: 600, name: 'web' });
  const other = await client.call('zone.add', { path: tempRepo('other'), x: 3000, y: 0, name: 'other' });
  return { daemon, client, recorder, zone, other, repo, dataDir };
}

/** The remove ask the agent `sessionId` puts up next. */
const seenAsks = new Set<string>();
async function removeAskOf(setup: Setup, sessionId: string): Promise<RemoveAsk> {
  const event = await setup.recorder.waitFor(
    (e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === sessionId && e.agent.removeAsk != null && !seenAsks.has(e.agent.removeAsk.id),
  );
  const ask = event.agent.removeAsk!;
  seenAsks.add(ask.id);
  return ask;
}

/** Marks item `id` as made by the agent `sessionId`, as the daemon marks what an orchestrator makes. */
function markMadeBy(setup: Setup, id: string, sessionId: string) {
  const db = new DatabaseSync(daemonPaths(setup.dataDir).database);
  db.prepare('UPDATE board_items SET made_by = ? WHERE id = ?').run(sessionId, id);
  db.close();
}

type Setup = Awaited<ReturnType<typeof layoutDaemon>>;

/** An agent the user started in `zoneId`, connected as itself: its board token presented. */
async function lead(setup: Setup, zoneId: string, name = 'lead', role?: Agent['role']) {
  const { daemon, client, recorder } = setup;
  const agent = await client.call('agent.spawn', { zoneId, name, prompt: 'Print your board identity', ...(role == null ? {} : { role, noTemplate: true }), ...SIZE });
  await client.call('session.attach', { sessionId: agent.sessionId });
  await recorder.waitForText(agent.sessionId, ':end\r\n');
  const token = /identity:(.*):end\r\n/.exec(recorder.screenText(agent.sessionId))![1]!;
  const connection = await connectTestClient(daemon);
  await connection.call('board.identify', { token });
  return { agent, token, connection };
}

const userAgent = (client: DaemonClient, zoneId: string, name: string) => client.call('agent.spawn', { zoneId, name, ...SIZE });

/** Ends `agent`, and the shell it drops into, so that the board folds it to its chip. */
async function foldToChip({ client, recorder }: Setup, { sessionId }: Agent) {
  await client.call('agent.stop', { sessionId });
  const { shellSessionId } = await recorder.waitForAgent(sessionId, (each) => each.shellSessionId !== null);
  await client.call('session.kill', { sessionId: shellSessionId! });
  expect(isFolded(await recorder.waitForAgent(sessionId, isClosed), new Set())).toBe(true);
}

/** Every tile and item in `zoneId` as the daemon has them now, by name (a note by its text). */
async function rectsIn(client: DaemonClient, zoneId: string): Promise<Map<string, Rect>> {
  const [agents, items] = await Promise.all([client.call('agent.list'), client.call('item.list')]);
  const rects = new Map<string, Rect>();
  for (const agent of agents) if (agent.zoneId === zoneId && agent.position !== null) rects.set(agent.name, { x: agent.position.x, y: agent.position.y, ...AGENT_TILE_SIZE });
  for (const item of items) {
    if (item.zoneId === zoneId) rects.set(`item:${String(item.data.text ?? item.data.url)}`, { x: item.x, y: item.y, width: item.width, height: item.height });
  }
  return rects;
}

/** Waits until every agent is between turns. */
const untilSettled = (client: DaemonClient) =>
  vi.waitFor(async () => expect((await client.call('agent.list')).map((agent) => agent.state).filter((state) => state !== 'idle' && state !== 'waiting')).toEqual([]), { timeout: 15_000, interval: 20 });

/** Asserts no two of `rects` (tiles with the room above them for their characters, and items) come within a gap of each other. */
function expectNoOverlap(rects: Map<string, Rect>) {
  const all = [...rects].map(([name, rect]) => [name, name.startsWith('item:') ? rect : sizedFootprint(rect, rect)] as const);
  const touching = all.flatMap(([name, rect], index) => all.slice(index + 1).filter(([, other]) => !clearOf(rect, [other])).map(([other]) => `${name} / ${other}`));
  expect(touching).toEqual([]);
}

async function lastLine(client: DaemonClient) {
  const [line] = await client.call('orchestrator.activity', { limit: 1 });
  return line!;
}

/** The board's MCP server as the agent holding `token` runs it, ready for tool calls. */
async function mcpFor(setup: Setup, token: string) {
  const env = { ...process.env, AGENT_BOARD_SOCKET: setup.daemon.socketPath, AGENT_BOARD_IDENTITY: token };
  const mcp = new McpClient({ command: TEST_CLI_LAUNCHER.command, args: [...TEST_CLI_LAUNCHER.args, 'mcp'], env }, tempDataDir());
  await mcp.initialize();
  return mcp;
}

/** Saves the tiles of `agents` as the app does once the user dropped each, by hand, onto an expanded tile and beside it. */
async function dropByHand({ client }: Setup, agents: readonly Agent[]) {
  await client.call('view.set', { key: OVERLAPS_VIEW_KEY, value: agents.map(({ sessionId }) => [`agent:${sessionId}`, 'agent:open']) });
  await client.call('view.set', { key: PUT_DOWN_VIEW_KEY, value: agents.map(({ sessionId }) => [`agent:${sessionId}`, ['agent:open']]) });
}

/** The tiles still saved as let overlap an expanded tile, and those still saved as put down beside one. */
async function stillDropped({ client }: Setup) {
  const tiles = async (key: string) => ((await client.call('view.get', { key })) as [string, unknown][]).map(([tile]) => tile);
  return { overlaps: await tiles(OVERLAPS_VIEW_KEY), putDown: await tiles(PUT_DOWN_VIEW_KEY) };
}

/** The daemon's methods, as the layout code calls them. */
const daemonCall = (client: DaemonClient) => ((method: DaemonMethod, params: unknown) => client.call(method, params as never)) as DaemonCall;

describe('orchestrator.move', () => {
  it('puts a closed agent folded to its chip, given no place, where its whole tile is clear', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const closed = await userAgent(setup.client, setup.zone.id, 'closed');
    // The first slot has room above it for the chip, and not for its tile.
    const mine = { x: FIRST.x, y: FIRST.y + 60 };
    await setup.client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: setup.zone.id, ...mine });
    await setup.client.call('agent.move', { sessionId: closed.sessionId, zoneId: setup.zone.id, x: FIRST.x, y: 1400 });
    await foldToChip(setup, closed);
    const moved = await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: closed.sessionId }, zoneId: setup.zone.id });
    expect(rectsOverlap({ x: moved.x, y: moved.y, ...AGENT_TILE_SIZE }, { ...mine, ...AGENT_TILE_SIZE })).toBe(false);
    expect(moved).toMatchObject(freeTileSlot(setup.zone.width, [{ ...mine, ...AGENT_TILE_SIZE }], AGENT_TILE_SIZE, zoneGrid('normal')));
  });

  it('never moves a tile pinned expanded, by name, by arranging its zone or the board; the rest go round it', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.other.id);
    const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'helper' });
    // Where arranging would never leave it.
    await setup.client.call('agent.move', { sessionId: worker.sessionId, zoneId: setup.other.id, x: 620, y: 340 });

    expect(await me.connection.call('orchestrator.pinExpanded', { token: me.token, sessionId: worker.sessionId, pinned: true })).toMatchObject({ pinnedExpanded: true });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'pin-expanded', targetName: 'worker', outcome: 'done' });
    const before = (await rectsIn(setup.client, setup.other.id)).get('worker');

    await expect(
      me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: worker.sessionId }, near: { kind: 'agent', id: me.agent.sessionId }, side: 'below' }),
    ).rejects.toMatchObject({ message: expect.stringContaining('unpin it to move it') });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    // The user's side, which arranges what an agent leaves where it is, leaves it too.
    await setup.client.call('orchestrator.arrange', { zoneId: setup.other.id });
    const arranged = await rectsIn(setup.client, setup.other.id);
    expect(arranged.get('worker')).toEqual(before);
    expectNoOverlap(arranged);
    // Its zone stays where it is, so the tile does: unpinned, it would close up beside web.
    const result = await me.connection.call('orchestrator.arrangeBoard', { token: me.token });
    expect(result.zones).toEqual([]);
    expect((await setup.client.call('zone.list')).find((zone) => zone.id === setup.other.id)).toMatchObject({ x: 3000, y: 0 });

    expect(await me.connection.call('orchestrator.pinExpanded', { token: me.token, sessionId: worker.sessionId, pinned: false })).toMatchObject({ pinnedExpanded: false });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'unpin-expanded', targetName: 'worker', outcome: 'done' });
    await me.connection.call('orchestrator.arrangeBoard', { token: me.token });
    expect((await setup.client.call('zone.list')).find((zone) => zone.id === setup.other.id)!.x).toBeLessThan(3000);
  });

  it('puts a worker beside it, clear of what is there, and logs it', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    await setup.client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: setup.zone.id, ...tileSlot(0, 1200) });
    const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    const blocker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'blocker' });
    const below = { x: tileSlot(0, 1200).x, y: tileSlot(0, 1200).y + AGENT_TILE_SIZE.height + TILE_GAP + 24 };
    await setup.client.call('agent.move', { sessionId: blocker.sessionId, zoneId: setup.zone.id, ...below });

    const moved = await me.connection.call('orchestrator.move', {
      token: me.token,
      target: { kind: 'agent', id: worker.sessionId },
      near: { kind: 'agent', id: me.agent.sessionId },
      side: 'below',
    });
    expect(moved.zoneId).toBe(setup.zone.id);
    const rects = await rectsIn(setup.client, setup.zone.id);
    expect(rects.get('worker')).toMatchObject({ x: moved.x, y: moved.y });
    expectNoOverlap(rects);
    expect(await lastLine(setup.client)).toMatchObject({ orchestratorId: me.agent.sessionId, action: 'move', targetName: 'worker', outcome: 'done' });
  });

  it("works out where the board slots tiles it never saved, as a crew member's spot beside its lead", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    // Neither has a place of its own: the board draws the lead in the first slot, its worker beside it.
    const shell = await setup.client.call('shell.create', { zoneId: setup.zone.id, position: { x: 900, y: 400 } });
    const moved = await me.connection.call('orchestrator.move', {
      token: me.token,
      target: { kind: 'shell', id: shell.id },
      near: { kind: 'agent', id: worker.sessionId },
      side: 'right',
    });
    const slot = tileSlot(0, 1200);
    expect(moved).toMatchObject({ x: slot.x + 2 * AGENT_TILE_SIZE.width + CREW_GAP + TILE_GAP, y: slot.y });
  });

  it('slots the crew of an expanded lead beside it, right of its expanded edge, then down that side, never under it', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    await setup.client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: setup.zone.id, x: 40, y: 80 });
    const open = { width: 960, height: 600 };
    await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: `agent:${me.agent.sessionId}`, ...open }] });
    const crew = [];
    for (const name of ['one', 'two', 'three', 'four']) crew.push(await me.connection.call('orchestrator.spawn', { token: me.token, name }));
    const { things } = await me.connection.call('orchestrator.map', { token: me.token });
    const at = (agent: Agent) => things.find((thing) => thing.key === `agent:${agent.sessionId}`)!;
    const right = 40 + open.width + CREW_GAP;
    // Three to a row, as beside a compact lead.
    expect(crew.map((agent) => [at(agent).x, at(agent).y])).toEqual([
      [right, 80],
      [right + COLUMN, 80],
      [right + 2 * COLUMN, 80],
      [right, 80 + ROW_STEP],
    ]);
  });

  it('moves a note, and grows the zone to hold what it moves there', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const note = await setup.client.call('item.create', { kind: 'sticky', zoneId: setup.zone.id, x: 40, y: 40, ...STICKY_SIZE, data: { text: 'mine', color: '#fff3a3' } });
    const moved = await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'item', id: note.id }, at: { x: 1300, y: 700 } });
    // On the grid cell nearest the wish.
    expect(moved).toMatchObject(gridPoint(5, 4));
    const zone = (await setup.client.call('zone.list')).find((each) => each.id === setup.zone.id)!;
    expect(zone.width).toBeGreaterThanOrEqual(moved.x + STICKY_SIZE.width);
    expect(zone.height).toBeGreaterThanOrEqual(moved.y + STICKY_SIZE.height);
  });

  it('never grows a zone in clusters or on shelves round where it moves a tile, which its layout draws elsewhere; a note still grows it', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    const sizeOf = async () => {
      const zone = (await setup.client.call('zone.list')).find((each) => each.id === setup.zone.id)!;
      return { width: zone.width, height: zone.height };
    };
    for (const layoutMode of ['clusters', 'shelves'] as const) {
      await setup.client.call('zone.configure', { id: setup.zone.id, layoutMode });
      await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: worker.sessionId }, at: { x: 3000, y: 1400 } });
      expect(await sizeOf()).toEqual({ width: 1200, height: 600 });
    }
    // A note is drawn where it is put, on shelves as anywhere.
    const note = await setup.client.call('item.create', { kind: 'sticky', zoneId: setup.zone.id, x: 40, y: 40, ...STICKY_SIZE, data: { text: 'mine', color: '#fff3a3' } });
    const moved = await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'item', id: note.id }, at: { x: 1300, y: 700 } });
    expect((await sizeOf()).width).toBeGreaterThanOrEqual(moved.x + STICKY_SIZE.width);
    // A tile in the free area beside a lanes area of the zone's own is drawn where it is, so it grows the zone too.
    await setup.client.call('zone.update', { id: setup.zone.id, x: setup.zone.x, y: setup.zone.y, ...(await sizeOf()), lanes: { x: 0, y: 0, width: 600, height: 600 } });
    await setup.client.call('agent.move', { sessionId: worker.sessionId, zoneId: setup.zone.id, x: 800, y: 40, free: true });
    const before = await sizeOf();
    const free = await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: worker.sessionId }, at: { x: before.width + 300, y: before.height + 300 } });
    const after = await sizeOf();
    expect(after.width).toBeGreaterThanOrEqual(free.x + AGENT_TILE_SIZE.width);
    expect(after.height).toBeGreaterThanOrEqual(free.y + AGENT_TILE_SIZE.height);
  });

  it('lands exactly on the grid cell nearest the wish, moving what is there aside, never itself', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const spawn = (name: string) => me.connection.call('orchestrator.spawn', { token: me.token, name });
    const [a, b, c] = [await spawn('a'), await spawn('b'), await spawn('c')];
    const place = (agent: Agent, column: number, row: number) => setup.client.call('agent.move', { sessionId: agent.sessionId, zoneId: setup.zone.id, ...gridPoint(column, row) });
    await place(me.agent, 0, 0);
    await place(a, 1, 1);
    await place(b, 2, 1);
    await place(c, 0, 2);
    const moved = await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: c.sessionId }, at: { x: gridPoint(1, 1).x + 30, y: gridPoint(1, 1).y - 20 } });
    expect(moved).toMatchObject(gridPoint(1, 1));
    const rects = await rectsIn(setup.client, setup.zone.id);
    expect(rects.get('c')).toMatchObject(gridPoint(1, 1));
    expect(rects.get('a')).toMatchObject(gridPoint(2, 1));
    expect(rects.get('b')).toMatchObject(gridPoint(3, 1));
    expect(rects.get('lead')).toMatchObject(gridPoint(0, 0));
    expectNoOverlap(rects);
  });

  it('ends the overlaps and put-down marks of the tile it moves and of those it moves aside, and keeps the rest', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const [a, b] = [await me.connection.call('orchestrator.spawn', { token: me.token, name: 'a' }), await me.connection.call('orchestrator.spawn', { token: me.token, name: 'b' })];
    const place = (agent: Agent, column: number, row: number) => setup.client.call('agent.move', { sessionId: agent.sessionId, zoneId: setup.zone.id, ...gridPoint(column, row) });
    await place(me.agent, 0, 0);
    await place(a, 1, 1);
    await place(b, 0, 2);
    await dropByHand(setup, [me.agent, a, b]);
    const moveB = () => me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: b.sessionId }, at: gridPoint(1, 1) });
    const before = setup.recorder.events.length;

    await moveB();

    expect((await rectsIn(setup.client, setup.zone.id)).get('a')).not.toMatchObject(gridPoint(1, 1));
    const kept = `agent:${me.agent.sessionId}`;
    expect(await stillDropped(setup)).toEqual({ overlaps: [kept], putDown: [kept] });
    // An open board hears of each, so it never saves them back.
    const told = () => setup.recorder.events.slice(before).flatMap((event) => (event.type === 'overlaps.freed' ? event.ids : []));
    await vi.waitFor(() => expect(told().toSorted()).toEqual([`agent:${a.sessionId}`, `agent:${b.sessionId}`].toSorted()));

    // Moved to where it is already, it is still where the user put it.
    await dropByHand(setup, [b]);
    await moveB();
    expect(await stillDropped(setup)).toEqual({ overlaps: [`agent:${b.sessionId}`], putDown: [`agent:${b.sessionId}`] });
  });

  it('lands in the row of a lane laid out in px off the grid rows, when that is nearer the wish than a grid row', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const spawn = (name: string) => me.connection.call('orchestrator.spawn', { token: me.token, name });
    const [a, b] = [await spawn('a'), await spawn('b')];
    await setup.client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: setup.zone.id, ...gridPoint(0, 0) });
    // A lane below a 140 px note: 400 px down, where no grid row is.
    await setup.client.call('agent.move', { sessionId: a.sessionId, zoneId: setup.zone.id, x: gridPoint(1, 0).x, y: 400 });
    const moved = await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: b.sessionId }, at: { x: gridPoint(2, 0).x + 10, y: 405 } });
    expect(moved).toMatchObject({ x: gridPoint(2, 0).x, y: 400 });
    // Nearer a grid row than any tile's, it takes the grid row.
    const away = await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: b.sessionId }, at: { x: gridPoint(2, 0).x, y: gridPoint(0, 4).y + 10 } });
    expect(away).toMatchObject(gridPoint(2, 4));
  });

  it("never moves the user's notes aside: a spot one fills is refused", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    const users = await setup.client.call('item.create', { kind: 'sticky', zoneId: setup.zone.id, ...gridPoint(2, 1), ...STICKY_SIZE, data: { text: 'mine', color: '#fff3a3' } });
    await expect(me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: worker.sessionId }, at: gridPoint(2, 1) })).rejects.toMatchObject({
      code: BOARD_ERROR.outOfScope,
      message: expect.stringMatching(/isn't your crew's/),
    });
    expect((await setup.client.call('item.list')).find((item) => item.id === users.id)).toMatchObject(gridPoint(2, 1));
  });

  it('moves an agent another agent started into any zone, or loose on the board, and one the user started by hand', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const elsewhere = await userAgent(setup.client, setup.other.id, 'elsewhere');
    const mine = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    expect(await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: mine.sessionId }, zoneId: setup.other.id })).toMatchObject({ zoneId: setup.other.id });
    expect(await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: mine.sessionId }, zoneId: null, at: { x: 0, y: 2000 } })).toMatchObject({
      zoneId: null,
    });
    expect(await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: elsewhere.sessionId }, zoneId: setup.zone.id })).toMatchObject({
      zoneId: setup.zone.id,
    });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'move', outcome: 'done', targetName: 'elsewhere' });
  });

  it("sets its zone's layout, or another zone's, moving no tile, logging each", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const before = (await setup.client.call('agent.list')).map((agent) => agent.position);

    const shelved = await me.connection.call('orchestrator.zoneLayout', { token: me.token, mode: 'shelves' });
    expect(shelved).toMatchObject({ id: setup.zone.id, layoutMode: 'shelves' });
    expect((await setup.client.call('agent.list')).map((agent) => agent.position)).toEqual(before);
    expect(await lastLine(setup.client)).toMatchObject({ action: 'zone-layout', outcome: 'done', targetName: setup.zone.name, detail: 'shelves' });

    await expect(me.connection.call('orchestrator.zoneLayout', { token: me.token, mode: 'grid' as never })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    expect(await me.connection.call('orchestrator.zoneLayout', { token: me.token, zoneId: setup.other.id, mode: 'shelves' })).toMatchObject({ id: setup.other.id, layoutMode: 'shelves' });
    await me.connection.call('orchestrator.zoneLayout', { token: me.token, zoneId: setup.other.id, mode: 'free' });

    // On shelves there is nothing to arrange: it says so, and moves nothing.
    await expect(me.connection.call('orchestrator.arrange', { token: me.token })).rejects.toThrow(/is laid out on status shelves/);
    await me.connection.call('orchestrator.zoneLayout', { token: me.token, mode: 'clusters' });
    await expect(me.connection.call('orchestrator.arrange', { token: me.token })).rejects.toThrow(/is laid out in clusters/);
    expect((await setup.client.call('agent.list')).map((agent) => agent.position)).toEqual(before);
  });

  it('turns a rule on in any zone, one holding a tile the user started by hand too', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    // Its own zone holds itself and its crew: lanes may move them.
    expect(await me.connection.call('orchestrator.zoneLayout', { token: me.token, mode: 'lanes' })).toMatchObject({ id: setup.zone.id, layoutRule: 'lanes' });

    await userAgent(setup.client, setup.other.id, 'mine');
    expect(await me.connection.call('orchestrator.zoneLayout', { token: me.token, zoneId: setup.other.id, mode: 'lanes' })).toMatchObject({ id: setup.other.id, layoutRule: 'lanes' });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'zone-layout', outcome: 'done' });
    expect(await me.connection.call('orchestrator.zoneLayout', { token: me.token, zoneId: setup.other.id, mode: 'shelves' })).toMatchObject({ layoutMode: 'shelves' });
  });

  it('moves itself within its zone, or out of it into another', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const self = { kind: 'agent' as const, id: me.agent.sessionId };
    await me.connection.call('orchestrator.move', { token: me.token, target: self, at: { x: 600, y: 300 } });
    // Still in its zone: it arranges it.
    expect(await me.connection.call('orchestrator.arrange', { token: me.token })).toMatchObject({ zoneId: setup.zone.id });
    const group = await setup.client.call('zone.addUnbound', { name: 'review', x: 0, y: 2000 });
    expect(await me.connection.call('orchestrator.move', { token: me.token, target: self, zoneId: group.id })).toMatchObject({ zoneId: group.id });
  });

  it("puts a far-off wish at its zone's reach, and never grows the zone over another", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const note = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'far', at: { x: 40, y: 40 } });
    const far = await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'item', id: note.id }, at: { x: 40, y: 1e9 } });
    expect(far.y).toBeLessThanOrEqual(600 + 1000);
    // `other` sits 1800 px right of web's edge: a wish that far right would grow web over it.
    await setup.client.call('zone.update', { id: setup.other.id, x: 1300, y: 0, width: 720, height: 480 });
    await expect(me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'item', id: note.id }, at: { x: 1500, y: 100 } })).rejects.toMatchObject({
      message: expect.stringMatching(/over other: zones never overlap/),
    });
    await expect(me.connection.call('orchestrator.addNote', { token: me.token, text: 'there', at: { x: 1500, y: 100 } })).rejects.toMatchObject({
      message: expect.stringMatching(/over other/),
    });
    const web = (await setup.client.call('zone.list')).find((zone) => zone.id === setup.zone.id)!;
    expect(web.x + web.width).toBeLessThanOrEqual(1300);
  });
});

describe('orchestrator.arrange', () => {
  /** A lead and its crew scattered about its zone: an implementer and its reviewer joined by an edge, and a third. */
  /** Writes on each lane note among `parts`, as the user would in the app; returns their ids, sorted. */
  async function editLaneNotes(client: DaemonClient, parts: readonly BoardItem[]): Promise<string[]> {
    const notes = parts.filter((item) => String(item.data.arrange).endsWith('#note'));
    for (const note of notes) await client.call('item.update', { id: note.id, data: { text: `mine: ${note.id}` } });
    return notes.map((item) => item.id).sort();
  }

  async function messyCrew(setup: Setup) {
    const me = await lead(setup, setup.zone.id);
    const spawn = (name: string) => me.connection.call('orchestrator.spawn', { token: me.token, name });
    const [impl, review, third] = [await spawn('impl'), await spawn('review'), await spawn('third')];
    await me.connection.call('orchestrator.addEdge', { token: me.token, from: impl.sessionId, to: review.sessionId });
    const scatter: [Agent, number, number][] = [
      [me.agent, 700, 300],
      [impl, 40, 400],
      [review, 900, 60],
      [third, 400, 220],
    ];
    for (const [agent, x, y] of scatter) await setup.client.call('agent.move', { sessionId: agent.sessionId, zoneId: setup.zone.id, x, y });
    const note = await setup.client.call('item.create', { kind: 'sticky', zoneId: setup.zone.id, x: 300, y: 250, ...STICKY_SIZE, data: { text: 'user note', color: '#fff3a3' } });
    return { me, impl, review, third, note };
  }

  it('ends the overlaps and put-down marks of the tiles it moves', async () => {
    const setup = await layoutDaemon();
    const { me, impl, review, third } = await messyCrew(setup);
    await dropByHand(setup, [impl, review, third]);
    const { moved } = await me.connection.call('orchestrator.arrange', { token: me.token });
    expect(moved.map(({ target }) => target.id)).toEqual(expect.arrayContaining([impl.sessionId, review.sessionId, third.sessionId]));
    expect(await stillDropped(setup)).toEqual({ overlaps: [], putDown: [] });
  });

  it('lays its crew out a row each, the reviewer a rail apart from its implementer, clear of the notes, and logs it', async () => {
    const setup = await layoutDaemon();
    const { me, note } = await messyCrew(setup);
    const result = await me.connection.call('orchestrator.arrange', { token: me.token });
    expect(result.zoneId).toBe(setup.zone.id);
    const rects = await rectsIn(setup.client, setup.zone.id);
    expectNoOverlap(rects);
    const [leadAt, impl, review, third] = ['lead', 'impl', 'review', 'third'].map((name) => rects.get(name)!) as [Rect, Rect, Rect, Rect];
    expect(review.y).toBe(impl.y);
    // The edge joining them is drawn as a rail: its token and label fit between them, exactly a rail's room apart.
    expect(review.x - (impl.x + AGENT_TILE_SIZE.width)).toBe(RAIL_GAP);
    expect(leadAt.y).toBeLessThan(impl.y);
    expect(third.y).toBeGreaterThan(impl.y);
    // The user's note stays where it was.
    expect(rects.get('item:user note')).toMatchObject({ x: note.x, y: note.y });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'arrange', targetName: 'web', outcome: 'done', detail: '4 tiles by issue, in rows' });
  });

  it("never lays a tile over the user's text or shapes, a rotated one by the room it takes turned", async () => {
    const setup = await layoutDaemon();
    const { me } = await messyCrew(setup);
    const style = { size: 'body', fontSize: 14, minHeight: 0, bold: false, italic: false, align: 'left', color: '#2b2a27', wrap: false };
    const shape = { shape: 'rectangle', fill: '#d3f9d8', stroke: '#2f9e44', strokeWidth: 2, dashed: false, textSize: 'body', fontSize: 14, bold: false, align: 'left', mono: false, attributes: '', methods: '', textColor: '#2b2a27' };
    const zoneId = setup.zone.id;
    await setup.client.call('item.create', { kind: 'text', zoneId, x: 320, y: 50, width: 200, height: 40, data: { ...style, text: 'Sprint goals' } });
    await setup.client.call('item.create', { kind: 'shape', zoneId, x: 40, y: 420, width: 240, height: 140, data: { ...shape, text: 'box' } });
    // A bar 600 by 40 turned upright: it takes 40 by 600 about its centre, not the box it was drawn in.
    const bar = await setup.client.call('item.create', { kind: 'shape', zoneId, x: 240, y: 600, width: 600, height: 40, data: { ...shape, text: 'bar' } });
    await setup.client.call('item.update', { id: bar.id, rotation: 90 });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const rects = await rectsIn(setup.client, zoneId);
    expect(rects.get('item:Sprint goals')).toMatchObject({ x: 320, y: 50 });
    expect(rects.get('item:box')).toMatchObject({ x: 40, y: 420 });
    rects.set('item:bar', { x: 520, y: 320, width: 40, height: 600 });
    expectNoOverlap(rects);
    expect((await me.connection.call('orchestrator.map', { token: me.token })).overlaps).toEqual([]);
  });

  it('lays out a tile expanded in place at its expanded size, so nothing is under it', async () => {
    const setup = await layoutDaemon();
    const { me, impl } = await messyCrew(setup);
    const open = { width: 960, height: 600 };
    await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: `agent:${impl.sessionId}`, ...open }] });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const rects = await rectsIn(setup.client, setup.zone.id);
    rects.set('impl', { ...rects.get('impl')!, ...open });
    expectNoOverlap(rects);
    // Its lane is as tall as it, and its column as wide: its reviewer past it on its row, the next lane below it.
    const [at, review, third] = ['impl', 'review', 'third'].map((name) => rects.get(name)!) as [Rect, Rect, Rect];
    expect(review.y).toBe(at.y);
    expect(review.x).toBeGreaterThan(at.x + open.width);
    expect(third.y).toBeGreaterThan(at.y + open.height);
    expect(third.x).toBe(at.x);
  });

  it('places a new crew member and moves a tile clear of a tile expanded in place, at its expanded size', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    await setup.client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: setup.zone.id, x: 40, y: 80 });
    const open = { width: 960, height: 600 };
    await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: `agent:${me.agent.sessionId}`, ...open }] });
    const crew = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'crew' });
    await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: crew.sessionId }, at: { x: 100, y: 200 } });
    const rects = await rectsIn(setup.client, setup.zone.id);
    rects.set('lead', { ...rects.get('lead')!, ...open });
    expectNoOverlap(rects);
  });

  it('fits the zone to what it holds: a huge zone shrinks, yet keeps what it may not move', async () => {
    const setup = await layoutDaemon();
    const { me, note } = await messyCrew(setup);
    await setup.client.call('zone.update', { id: setup.zone.id, x: 0, y: 0, width: 2800, height: 2400 });
    const result = await me.connection.call('orchestrator.arrange', { token: me.token });
    const rects = [...(await rectsIn(setup.client, setup.zone.id)).values()];
    const right = Math.max(...rects.map((rect) => rect.x + rect.width));
    const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
    expect(result.width).toBe(right + ZONE_PADDING);
    expect(result.height).toBeLessThanOrEqual(bottom + TILE_GAP + ZONE_PADDING);
    expect(result.height).toBeGreaterThanOrEqual(bottom + ZONE_PADDING);
    expect(result.width).toBeLessThan(2800);
    const zone = (await setup.client.call('zone.list')).find((each) => each.id === setup.zone.id)!;
    expect([zone.width, zone.height]).toEqual([result.width, result.height]);
    // The user's note, which it may not move, is still inside.
    expect(note.x + note.width).toBeLessThanOrEqual(zone.width);
    expect(note.y + note.height).toBeLessThanOrEqual(zone.height);
  });

  it('starts each unit of work with a label and an agent note, edited in place on the next arrange, never stacked', async () => {
    const setup = await layoutDaemon();
    const { me } = await messyCrew(setup);
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const notes = async () => (await setup.client.call('item.list')).filter((item) => typeof item.data.arrange === 'string');
    const first = await notes();
    // impl and review are one unit (joined by an edge), third another: a label and a sticky each.
    expect(first.map((item) => [item.kind, item.data.arrange]).sort()).toEqual([
      ['agent-note', expect.stringMatching(/#note$/)],
      ['agent-note', expect.stringMatching(/#note$/)],
      ['text', expect.stringMatching(/#label$/)],
      ['text', expect.stringMatching(/#label$/)],
    ]);
    // An agent note by the lead, saying where each agent stands.
    const sticky = first.find((item) => item.kind === 'agent-note' && String(item.data.text).includes('**impl**'))!;
    expect(sticky.data).toMatchObject({ text: expect.stringMatching(/^- \*\*impl\*\*: .+\n- \*\*review\*\*: .+$/), agent: { name: 'lead' }, editedByUser: false });
    // In its lane's note column: on its row, right of its tiles.
    const placed = await rectsIn(setup.client, setup.zone.id);
    expect(sticky.y).toBe(placed.get('impl')!.y);
    expect(sticky.x).toBeGreaterThan(placed.get('review')!.x + placed.get('review')!.width);
    expectNoOverlap(await rectsIn(setup.client, setup.zone.id));

    await me.connection.call('orchestrator.arrange', { token: me.token });
    expect((await notes()).map((item) => item.id).sort()).toEqual(first.map((item) => item.id).sort());
  });

  it("keeps a sticky's text once it is edited, on every arrange after", async () => {
    const setup = await layoutDaemon();
    const { me } = await messyCrew(setup);
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const stickyOf = async () => (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note' && String(item.data.text).includes('**impl**'))!;
    const sticky = await stickyOf();
    await me.connection.call('orchestrator.editNote', { token: me.token, id: sticky.id, text: '**impl**: fixing the 🤖 menu\nreview: waiting' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    expect((await stickyOf()).data.text).toBe('**impl**: fixing the 🤖 menu\nreview: waiting');
    // The user's edit too.
    await setup.client.call('item.update', { id: sticky.id, data: { text: 'mine now' } });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    expect((await setup.client.call('item.list')).find((item) => item.id === sticky.id)!.data.text).toBe('mine now');
  });

  it("puts every tile on the grid across, or packed past another, and every note on its implementer's row, past its lane's tiles", async () => {
    const setup = await layoutDaemon();
    const { me } = await messyCrew(setup);
    for (const by of ['issue', 'role', 'state'] as const) {
      for (const layout of ['rows', 'grid'] as const) {
        await me.connection.call('orchestrator.arrange', { token: me.token, by, layout });
        const agents = (await setup.client.call('agent.list')).filter((agent) => agent.zoneId === setup.zone.id);
        const placed = [...(await rectsIn(setup.client, setup.zone.id)).values()];
        const packed = (x: number) => placed.some((rect) => [TILE_GAP, RAIL_GAP].includes(x - (rect.x + rect.width)));
        const off = agents.filter(({ position }) => !Number.isInteger((position!.x - FIRST.x) / COLUMN) && !packed(position!.x));
        expect(off.map((agent) => [by, layout, agent.name, agent.position])).toEqual([]);
        expectNoOverlap(await rectsIn(setup.client, setup.zone.id));
      }
    }
    // Asked for again: a bare arrange arranges as the last one was asked to.
    await me.connection.call('orchestrator.arrange', { token: me.token, by: 'issue', layout: 'rows' });
    const rects = await rectsIn(setup.client, setup.zone.id);
    const sticky = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note' && String(item.data.text).includes('**impl**'))!;
    expect(sticky.y).toBe(rects.get('impl')!.y);
    expect(sticky.x).toBe(rects.get('review')!.x + COLUMN);
  });

  for (const by of ['role', 'state'] as const) {
    it(`arranged by ${by} after by issue, leaves no lane label or unedited lane note behind, fits the zone to what is left, and makes them again by issue`, async () => {
      const setup = await layoutDaemon();
      const { me } = await messyCrew(setup);
      await me.connection.call('orchestrator.arrange', { token: me.token, by: 'issue', layout: 'rows' });
      const parts = async () => (await setup.client.call('item.list')).filter((item) => typeof item.data.arrange === 'string');
      expect((await parts()).filter((item) => String(item.data.arrange).endsWith('#label'))).toHaveLength(2);
      await me.connection.call('orchestrator.arrange', { token: me.token, by, layout: 'masonry' });
      expect(await parts()).toEqual([]);
      const map = await me.connection.call('orchestrator.map', { token: me.token });
      expect(map.stranded).toEqual([]);
      expect(spareSlots(map)).toEqual({ columns: 0, rows: 0 });
      // By issue again: each lane's label and note again.
      await me.connection.call('orchestrator.arrange', { token: me.token, by: 'issue', layout: 'rows' });
      expect((await parts()).map((item) => String(item.data.arrange).replace(/^.*#/, '')).sort()).toEqual(['label', 'label', 'note', 'note']);
    });
  }

  it('keeps a lane note someone edited when arranging another way, lined up beside the crew, and gives it back to its lane by issue; the orchestrator may remove only its own link cards', async () => {
    const setup = await layoutDaemon();
    const { me, impl } = await messyCrew(setup);
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const parts = async () => (await setup.client.call('item.list')).filter((item) => typeof item.data.arrange === 'string');
    const note = (await parts()).find((item) => item.data.arrange === `agent:${impl.sessionId}#note`)!;
    await setup.client.call('item.update', { id: note.id, data: { text: 'waiting on the design call' } });
    await me.connection.call('orchestrator.arrange', { token: me.token, by: 'role' });
    expect((await parts()).map((item) => item.id)).toEqual([note.id]);
    expectNoOverlap(await rectsIn(setup.client, setup.zone.id));
    expect((await me.connection.call('orchestrator.map', { token: me.token })).stranded).toEqual([]);
    // Back by issue, in its lane's slot again with its text, and the labels made again.
    await me.connection.call('orchestrator.arrange', { token: me.token, by: 'issue' });
    const again = await parts();
    expect(again).toHaveLength(4);
    expect(again.find((item) => item.id === note.id)?.data.text).toBe('waiting on the design call');
    const card = await setup.client.call('item.create', { kind: 'link', zoneId: setup.zone.id, x: 900, y: 500, width: 240, height: 96, data: { url: 'https://github.com/o/r/pull/9' } });
    // The user's link card goes too: any agent removes any note or card.
    await me.connection.call('orchestrator.removeNote', { token: me.token, id: card.id });
    expect((await setup.client.call('item.list')).some((item) => item.id === card.id)).toBe(false);
  });

  it('arranges a zone once at a time, so two at once make one label and sticky a unit; and clears stacked ones', async () => {
    const setup = await layoutDaemon();
    const { me } = await messyCrew(setup);
    await Promise.all([me.connection.call('orchestrator.arrange', { token: me.token }), me.connection.call('orchestrator.arrange', { token: me.token })]);
    const parts = async () => (await setup.client.call('item.list')).filter((item) => typeof item.data.arrange === 'string');
    expect(await parts()).toHaveLength(4);
    // Stacked parts (from a daemon before arranges were one at a time) go at the next arrange.
    const [sticky] = (await parts()).filter((item) => item.kind === 'agent-note');
    await setup.client.call('item.create', { kind: 'agent-note', zoneId: setup.zone.id, x: sticky!.x, y: sticky!.y, width: 180, height: 136, data: { ...sticky!.data } });
    expect(await parts()).toHaveLength(5);
    // The user's side arranges as the maker of every part, so it clears them all.
    await setup.client.call('orchestrator.arrange', { zoneId: setup.zone.id });
    const keys = (await parts()).map((item) => item.data.arrange);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("makes an agent note per cluster that says where its agents stand, never the prompt they were given; keeps a hand-placed one; is a no-op the second time", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const prompt = 'Print your board identity';
    const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker', prompt });
    await setup.client.call('session.attach', { sessionId: worker.sessionId });
    await setup.recorder.waitForText(worker.sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(setup.recorder.screenText(worker.sessionId))![1]!;
    const own = await connectTestClient(setup.daemon);
    await own.call('board.identify', { token });
    await own.call('board.setStatus', { token, summary: 'Reading the menu code', progress: 40 });
    const idle = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'idler' });
    // A note the lead put by idler's tile by hand, before any arrange.
    const hand = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Waiting on design', near: { kind: 'agent', id: idle.sessionId } });
    expect(hand.kind).toBe('agent-note');

    await me.connection.call('orchestrator.arrange', { token: me.token });
    const items = await setup.client.call('item.list');
    const notes = items.filter((item) => typeof item.data.arrange === 'string' && item.kind !== 'text');
    expect(notes.every((item) => item.kind === 'agent-note' && (item.data as { agent: { name: string } }).agent.name === 'lead')).toBe(true);
    const text = notes.map((item) => String(item.data.text)).join('\n');
    expect(text).toContain('- **worker**: Reading the menu code')
    expect(text).not.toContain('40%');
    expect(text).not.toContain(prompt);
    // The hand-placed note is idler's cluster's note: kept as written, not duplicated.
    const handNow = items.find((item) => item.id === hand.id)!;
    expect(handNow.data).toMatchObject({ text: 'Waiting on design', members: [idle.sessionId], arrange: expect.stringMatching(/#note$/) });
    expect(notes.filter((item) => (item.data.members as string[]).includes(idle.sessionId))).toHaveLength(1);

    // About the crew member each is for (its cluster's implementer, or the tile it was put beside), never the lead: the
    // board tethers a note to that agent, so none joins a note to the orchestrator.
    expect(notes.map((item) => [item.data.members, (item.data as { about?: string }).about])).toEqual(
      expect.arrayContaining([
        [[worker.sessionId], worker.sessionId],
        [[idle.sessionId], idle.sessionId],
      ]),
    );
    expect(notes.every((item) => (item.data as { about?: string }).about !== me.agent.sessionId)).toBe(true);
    expect(hand.data).toMatchObject({ about: idle.sessionId });
    const edges = await setup.client.call('flowEdge.list');
    expect(edges.filter((edge) => [edge.from, edge.to].some((end) => notes.some((item) => item.id === end)))).toEqual([]);

    const before = await setup.client.call('item.list');
    const again = await me.connection.call('orchestrator.arrange', { token: me.token });
    expect(again.moved).toEqual([]);
    expect(await setup.client.call('item.list')).toEqual(before);
  });

  it('adopts only a note about the cluster, left in its slot, and keeps every other note clear of the arranged tiles, tethered to no one', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl' });
    const review = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'review' });
    const third = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'third' });
    await me.connection.call('orchestrator.addEdge', { token: me.token, from: impl.sessionId, to: review.sessionId });
    const near = (agent: Agent, extra: object = {}) => me.connection.call('orchestrator.addNote', { token: me.token, text: `about ${agent.name}`, near: { kind: 'agent', id: agent.sessionId }, ...extra });
    // In the slot before impl; a second one in the same cluster, before review; by the lead's own tile; beside third, below it; and free.
    const slot = await near(impl);
    const second = await near(review);
    const mine = await near(me.agent);
    const below = await near(third, { side: 'below' });
    const free = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'free' });

    await me.connection.call('orchestrator.arrange', { token: me.token });
    const items = await setup.client.call('item.list');
    const now = (id: string) => items.find((item) => item.id === id)!;
    // Only the first note in the cluster's slot is its note; the rest keep their places and stay unkeyed.
    expect(now(slot.id).data).toMatchObject({ arrange: expect.stringMatching(/#note$/), members: [impl.sessionId, review.sessionId], about: impl.sessionId });
    for (const each of [second, mine, below, free]) expect(now(each.id).data.arrange).toBeUndefined();
    expect(now(mine.id).data.about).toBe(me.agent.sessionId);
    // Nothing is laid on top of anything.
    expectNoOverlap(await rectsIn(setup.client, setup.zone.id));
    // A free note is about no agent, so nothing tethers it to the lead.
    expect(now(free.id).data.about).toBeUndefined();
    await me.connection.call('orchestrator.arrange', { token: me.token });
    expectNoOverlap(await rectsIn(setup.client, setup.zone.id));
  });

  it("says its latest STATUS line when an agent has set no status and its turn has ended", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker', prompt: 'Write the handover' });
    await setup.recorder.waitFor((event: DaemonEvent): event is AgentUpdatedEvent => event.type === 'agent.updated' && event.agent.sessionId === worker.sessionId && /STATUS: /.test(event.agent.lastMessage ?? ''));
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const note = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    expect(note.data.text).toMatch(/^- \*\*worker\*\*: done$/);
  });

  it('arranges the same way again, moving nothing the second time', async () => {
    const setup = await layoutDaemon();
    const { me } = await messyCrew(setup);
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const first = await rectsIn(setup.client, setup.zone.id);
    const parts = await setup.client.call('item.list');
    const again = await me.connection.call('orchestrator.arrange', { token: me.token });
    expect(again.moved).toEqual([]);
    expect(await rectsIn(setup.client, setup.zone.id)).toEqual(first);
    // Nor are its labels and stickies written again, nor re-signed.
    expect(await setup.client.call('item.list')).toEqual(parts);
  });

  it("puts a reviewer started on an arranged implementer's branch straight into its cluster, after it, and on its sticky", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl', role: 'custom' });
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    // Its note made as short as a note may be: the reviewer's line makes it grow.
    const lane = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note' && Array.isArray(item.data.members) && item.data.members.includes(impl.sessionId))!;
    await setup.client.call('item.update', { id: lane.id, height: 96 });
    const before = await rectsIn(setup.client, setup.zone.id);
    const review = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'review', role: 'reviewer', baseBranch: impl.branch, edges: 'manual' });
    const rects = await rectsIn(setup.client, setup.zone.id);
    expect(rects.get('review')).toMatchObject({ x: before.get('impl')!.x + COLUMN, y: before.get('impl')!.y });
    expect(review.position).toMatchObject({ x: before.get('impl')!.x + COLUMN, y: before.get('impl')!.y });
    expect(rects.get('other')).toMatchObject({ x: before.get('other')!.x, y: before.get('other')!.y });
    expectNoOverlap(rects);
    const sticky = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note' && Array.isArray(item.data.members) && item.data.members.includes(impl.sessionId))!;
    expect(sticky.data.members).toEqual([impl.sessionId, review.sessionId]);
    expect(sticky.data.text).toMatch(/^- \*\*impl\*\*: .+\n- \*\*review\*\*: .+$/);
    expect(sticky.data.text).not.toContain('Reviews');
    expect(sticky.height).toBe(agentNoteSize(String(sticky.data.text), sticky.width, 0).height);
    // Asked for edges to its implementer as it starts, so the next arrange leaves a rail's room between them
    // (the first column past it), and from then on it stays put.
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const arranged = await rectsIn(setup.client, setup.zone.id);
    expect(arranged.get('review')!.y).toBe(rects.get('review')!.y);
    expect(arranged.get('review')!.x).toBeGreaterThan(rects.get('review')!.x);
    expectNoOverlap(arranged);
    const again = await me.connection.call('orchestrator.arrange', { token: me.token });
    expect(again.moved).toEqual([]);
  });

  it('keeps a reviewer started with no edges in its implementer\'s cluster, after it, on arrange', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl', role: 'custom' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const review = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'review', role: 'reviewer', baseBranch: impl.branch });
    expect(await setup.client.call('flowEdge.list')).toEqual([]);
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const rects = await rectsIn(setup.client, setup.zone.id);
    expect(rects.get('review')).toMatchObject({ y: rects.get('impl')!.y });
    expect(rects.get('review')!.x).toBeGreaterThan(rects.get('impl')!.x);
    const sticky = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note' && Array.isArray(item.data.members) && item.data.members.includes(impl.sessionId))!;
    expect(sticky.data.members).toEqual([impl.sessionId, review.sessionId]);
    expectNoOverlap(rects);
  });

  it("re-anchors an edited sticky when its cluster's key changes, never deleting it", async () => {
    const setup = await layoutDaemon();
    const { me, impl, review } = await messyCrew(setup);
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const stickyOf = async () => (await setup.client.call('item.list')).filter((item) => item.kind === 'agent-note' && Array.isArray(item.data.members) && item.data.members.includes(impl.sessionId));
    const [sticky] = await stickyOf();
    await setup.client.call('item.update', { id: sticky!.id, data: { text: 'blocked on design review' } });
    // An edge into the implementer: the new agent now starts the unit, so its cluster is keyed by it.
    const first = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'first' });
    await me.connection.call('orchestrator.addEdge', { token: me.token, from: first.sessionId, to: impl.sessionId });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const after = await stickyOf();
    expect(after.map((item) => [item.id, item.data.text])).toEqual([[sticky!.id, 'blocked on design review']]);
    expect(after[0]!.data.members).toEqual([first.sessionId, impl.sessionId, review.sessionId]);
    expect(after[0]!.data.arrange).toBe(`agent:${first.sessionId}#note`);
    expectNoOverlap(await rectsIn(setup.client, setup.zone.id));
  });

  it("puts each of two reviewers started at once in its implementer's cluster, one after the other", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl', role: 'implementer' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const implAt = (await rectsIn(setup.client, setup.zone.id)).get('impl')!;
    const reviewer = (name: string) => me.connection.call('orchestrator.spawn', { token: me.token, name, role: 'reviewer', baseBranch: impl.branch });
    const started = await Promise.all([reviewer('one'), reviewer('two')]);
    const rects = await rectsIn(setup.client, setup.zone.id);
    expect([rects.get('one')!.x, rects.get('two')!.x].sort((a, b) => a - b)).toEqual([implAt.x + COLUMN, implAt.x + 2 * COLUMN]);
    expect([rects.get('one')!.y, rects.get('two')!.y]).toEqual([implAt.y, implAt.y]);
    expectNoOverlap(rects);
    const sticky = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    expect([...(sticky.data.members as string[])].sort()).toEqual([impl.sessionId, ...started.map((agent) => agent.sessionId)].sort());
  });

  it("starts a reviewer all the same when the user's note fills its cluster slot, leaving it where the board slots it", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl', role: 'implementer' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const implAt = (await rectsIn(setup.client, setup.zone.id)).get('impl')!;
    await setup.client.call('item.create', { kind: 'sticky', zoneId: setup.zone.id, x: implAt.x + COLUMN, y: implAt.y, ...STICKY_SIZE, data: { text: 'mine', color: '#fff3a3' } });
    const review = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'review', role: 'reviewer', baseBranch: impl.branch });
    expect(review.position).toBeNull();
    const sticky = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note' && item.data.arrange !== undefined)!;
    expect(sticky.data.members).toEqual([impl.sessionId]);
  });

  it('parks the parts of an arrange by issue below the crew when beside it would grow the zone over another', async () => {
    const setup = await layoutDaemon();
    const { me } = await messyCrew(setup);
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const parts = async () => (await setup.client.call('item.list')).filter((item) => typeof item.data.arrange === 'string');
    // Notes someone wrote on: kept, and parked, as an arrange by role draws no lanes.
    const before = await editLaneNotes(setup.client, await parts());
    const web = (await setup.client.call('zone.list')).find((zone) => zone.id === setup.zone.id)!;
    // Web just wide enough for the crew by role (three columns and the rail's between impl and review), and another zone
    // just right of it: nothing fits beside.
    await setup.client.call('zone.update', { id: web.id, x: web.x, y: web.y, width: 1120, height: web.height });
    await setup.client.call('zone.update', { id: setup.other.id, x: web.x + 1130, y: 0, width: 720, height: 480 });
    await me.connection.call('orchestrator.arrange', { token: me.token, by: 'role' });
    expect((await parts()).map((item) => item.id).sort()).toEqual(before);
    const rects = await rectsIn(setup.client, setup.zone.id);
    expectNoOverlap(rects);
    const lowest = Math.max(...['lead', 'impl', 'review', 'third'].map((name) => rects.get(name)!.y));
    for (const item of await parts()) expect(item.y).toBeGreaterThan(lowest);
  });

  it('keeps a note added to a sticky while a reviewer joins its cluster at the same time', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl', role: 'implementer' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    await Promise.all([
      me.connection.call('orchestrator.spawn', { token: me.token, name: 'review', role: 'reviewer', baseBranch: impl.branch }),
      me.connection.call('orchestrator.addNote', { token: me.token, text: 'blocked on X', near: { kind: 'agent', id: impl.sessionId } }),
    ]);
    const sticky = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    expect(sticky.data.text).toMatch(/blocked on X/);
    expect(sticky.data.members).toHaveLength(2);
  });

  it('leaves a reviewer its huddle holds out of the chat’s cluster: it is on the huddle’s own board', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const chat = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'chat', role: 'implementer', huddleChat: true });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const sticky = async () => (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    const before = await sticky();
    const review = await me.connection.call('orchestrator.spawn', {
      token: me.token, name: 'review', role: 'reviewer', baseBranch: chat.branch, baseAgent: chat.sessionId,
    });
    expect(review).toMatchObject({ huddle: chat.sessionId, zoneId: chat.zoneId });
    expect((await sticky()).data.members).toEqual(before.data.members);
    expect((await sticky()).data.members).not.toContain(review.sessionId);
  });

  it('puts what goes beside a huddle right of its tile, over the place a helper on its own board keeps here', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const chat = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'chat', role: 'implementer', huddleChat: true });
    const review = await me.connection.call('orchestrator.spawn', {
      token: me.token, name: 'review', role: 'reviewer', baseBranch: chat.branch, baseAgent: chat.sessionId,
    });
    const at = gridPoint(0, 1);
    await setup.client.call('agent.move', { sessionId: chat.sessionId, zoneId: setup.zone.id, ...at });
    const right = { x: at.x + AGENT_TILE_SIZE.width + TILE_GAP, y: at.y };
    // The helper keeps a place on this board too, though it is drawn on the huddle's own.
    const db = new DatabaseSync(daemonPaths(setup.dataDir).database);
    db.prepare('UPDATE agents SET x = ?, y = ? WHERE session_id = ?').run(right.x, right.y, review.sessionId);
    db.close();
    const helper = (await setup.client.call('agent.list')).find((agent) => agent.sessionId === review.sessionId)!;
    expect(helper).toMatchObject({ huddle: chat.sessionId, position: right });
    const call = daemonCall(setup.client);
    expect(await spotBesideAgent(call, chat.sessionId, CREW_CARD_SIZE)).toMatchObject({ zoneId: setup.zone.id, ...right });
  });

  it('starts a reviewer all the same when writing its cluster’s sticky fails after it has moved', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl', role: 'implementer' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const sticky = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    // Its data just under the limit: adding the reviewer to it goes over, so the join's last write is refused.
    const room = 64 * 1024 - Buffer.byteLength(JSON.stringify(sticky.data)) - 40;
    await setup.client.call('item.update', { id: sticky.id, data: { pad: 'x'.repeat(room) } });
    const review = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'review', role: 'reviewer', baseBranch: impl.branch });
    expect(review.name).toBe('review');
    expect((await setup.client.call('agent.list')).some((agent) => agent.sessionId === review.sessionId)).toBe(true);
  });

  it('lays the crew out round the parts it can park nowhere, never on top of them', async () => {
    const setup = await layoutDaemon();
    const { me } = await messyCrew(setup);
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const parts = async () => (await setup.client.call('item.list')).filter((item) => typeof item.data.arrange === 'string');
    const before = await editLaneNotes(setup.client, await parts());
    // Room in web to lay the crew out round what stays, as an arrange leaves it only as big as its crew needs.
    const arranged = (await setup.client.call('zone.list')).find((zone) => zone.id === setup.zone.id)!;
    await setup.client.call('zone.update', { id: arranged.id, x: arranged.x, y: arranged.y, width: arranged.width, height: arranged.height + 600 });
    const web = { ...arranged, height: arranged.height + 600 };
    // Zones hard against web to its right and below it: it can grow neither way.
    await setup.client.call('zone.update', { id: setup.other.id, x: web.x + web.width + 10, y: 0, width: 720, height: 480 });
    await setup.client.call('zone.addUnbound', { name: 'below', x: 0, y: web.y + web.height + 10, width: web.width, height: 400 });
    await me.connection.call('orchestrator.arrange', { token: me.token, by: 'role' });
    expect((await parts()).map((item) => item.id).sort()).toEqual(before);
    expectNoOverlap(await rectsIn(setup.client, setup.zone.id));
  });

  it("replaces a sticky an earlier arrange wrote and no one edited with an agent note, or clears it, but keeps one someone edited", async () => {
    const setup = await layoutDaemon();
    const { impl, me } = await messyCrew(setup);
    const old = async (text: string, key: string) => {
      const item = await setup.client.call('item.create', { kind: 'sticky', zoneId: setup.zone.id, x: 900, y: 400, width: 180, height: 136, data: { text, color: '#fff3a3', arrange: key } });
      markMadeBy(setup, item.id, me.agent.sessionId);
      return item;
    };
    // As arranges before this one wrote them: no members, no record of what they wrote.
    const adopted = await old('impl: idle\nreview: thinking\n\n🤖 lead · 23:15', `agent:${impl.sessionId}#note`);
    const generated = await old('third: idle\n\n🤖 lead · 23:15', 'agent:gone#note');
    const written = await old('impl: waiting on design\n\n🤖 lead · 23:20', 'agent:gone-too#note');
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const items = await setup.client.call('item.list');
    // Still its cluster's, but now an agent note saying where its agents stand.
    expect(items.some((item) => item.id === adopted.id)).toBe(false);
    expect(items.find((item) => item.data.arrange === `agent:${impl.sessionId}#note`)).toMatchObject({
      kind: 'agent-note',
      data: { text: expect.stringMatching(/^- \*\*impl\*\*: /), members: expect.any(Array) },
    });
    // Its cluster gone: it goes, as no one wrote on it.
    expect(items.some((item) => item.id === generated.id)).toBe(false);
    expect(items.find((item) => item.id === written.id)?.data.text).toBe('impl: waiting on design\n\n🤖 lead · 23:20');
    expectNoOverlap(await rectsIn(setup.client, setup.zone.id));
  });

  it.each(['rows', 'grid', 'columns', 'cards', 'wrap', 'masonry', 'treemap'] as const)(
    "lays the lead's own notes in rows right of the crew, from the zone's top edge, in %s, leaving no empty band and moving nothing the second time",
    async (layout) => {
      const setup = await layoutDaemon();
      // Room to grow wider: the notes' block is right of the crew.
      await setup.client.call('zone.update', { id: setup.other.id, x: 12_000, y: 0, width: 720, height: 480 });
      const me = await lead(setup, setup.zone.id);
      const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl' });
      await me.connection.call('orchestrator.spawn', { token: me.token, name: 'review', role: 'reviewer', baseBranch: impl.branch, edges: 'manual' });
      // The lead's notes, long and stacked in a column down the zone's left edge, as they were after earlier arranges.
      const notes: BoardItem[] = [];
      for (let index = 0; index < 10; index++) {
        const text = `lead note ${index}\n${'a long line of status. '.repeat(20)}`;
        const note = await me.connection.call('orchestrator.addNote', { token: me.token, text, near: { kind: 'agent', id: me.agent.sessionId } });
        expect(note.kind).toBe('agent-note');
        const y = ZONE_PADDING + index * (note.height + TILE_GAP);
        await setup.client.call('item.update', { id: note.id, zoneId: setup.zone.id, x: ZONE_PADDING, y });
        notes.push({ ...note, x: ZONE_PADDING, y });
      }
      await setup.client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: setup.zone.id, ...tileSlot(0, 1200) });
      const arrangeAgain = () => me.connection.call('orchestrator.arrange', { token: me.token, layout });
      // The crew's note says each agent's state, so one still in its turn could change it between the two arranges.
      await untilSettled(setup.client);
      const result = await arrangeAgain();
      const rects = await rectsIn(setup.client, setup.zone.id);
      const top = rects.get('lead')!;
      const placed = notes.map((note) => rects.get(`item:${note.data.text}`)!);
      const tiles = ['lead', 'impl', 'review'].map((name) => rects.get(name)!);
      expect(Math.min(...tiles.map((tile) => tile.y)), layout).toBe(FIRST.y);
      expect(Math.min(...placed.map((box) => box.y)), layout).toBe(Math.min(...tiles.map((tile) => tile.y)));
      for (const box of placed) expect(box.x, layout).toBeGreaterThanOrEqual(top.x + top.width + TILE_GAP);
      expectNoOverlap(rects);
      expect(result.height, layout).toBeGreaterThanOrEqual(Math.max(...placed.map((box) => box.y + box.height)));
      // The lint finds nothing wrong with the zone as it is fitted.
      const map = await me.connection.call('orchestrator.map', { token: me.token });
      const lint = lintLine(map, (key) => key);
      expect(lint, layout).not.toContain('mostly empty');
      expect(lint, layout).not.toContain('bigger than its contents');
      // Arranging again moves nothing, the zone included.
      const again = await arrangeAgain();
      expect(await rectsIn(setup.client, setup.zone.id), layout).toEqual(rects);
      expect([again.width, again.height], layout).toEqual([result.width, result.height]);
    },
  );

  it("removes an earlier arrange's PR card when it arranges another way, too", async () => {
    const setup = await layoutDaemon();
    const { me } = await messyCrew(setup);
    const old = await setup.client.call('item.create', {
      kind: 'link',
      zoneId: setup.zone.id,
      x: 900,
      y: 400,
      width: 240,
      height: 96,
      data: { url: 'https://github.com/acme/app/pull/9', arrange: 'agent:gone#pr' },
    });
    markMadeBy(setup, old.id, me.agent.sessionId);
    await me.connection.call('orchestrator.arrange', { token: me.token, by: 'state' });
    expect((await setup.client.call('item.list')).some((item) => item.id === old.id)).toBe(false);
  });
  it("lays out the same whichever way its clocks start: its crew's clocks in the top row, the lanes below", async () => {
    /** Where everything in the zone is after an arrange from clocks put at `starts`, the lead expanded. */
    async function arrangedFrom(starts: readonly { x: number; y: number }[], layouts: readonly ArrangeLayout[] = ['rows']) {
      const setup = await layoutDaemon();
      const me = await lead(setup, setup.zone.id);
      const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl' });
      await me.connection.call('orchestrator.spawn', { token: me.token, name: 'review', role: 'reviewer', baseBranch: impl.branch, edges: 'manual' });
      await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: `agent:${me.agent.sessionId}`, width: 960, height: 600 }] });
      // Lanes go by state, so wait until every agent has settled between turns: the lead's Stop comes a while after its identity is
      // printed, and left to chance, a loaded run arranges one daemon's crew still starting or its lead still mid-turn.
      await untilSettled(setup.client);
      for (const [index, at] of starts.entries()) {
        const clock = await me.connection.call('orchestrator.addClock', { token: me.token, data: { cron: '@daily', does: 'fresh', prompt: `sweep ${index}` } });
        await setup.client.call('item.update', { id: clock.id, ...at });
      }
      for (const layout of layouts) await me.connection.call('orchestrator.arrange', { token: me.token, layout });
      const zone = (await setup.client.call('zone.list')).find((each) => each.id === setup.zone.id)!;
      const rects = await rectsIn(setup.client, setup.zone.id);
      const labels = (await setup.client.call('item.list')).filter((item) => item.kind === 'text').map((item) => ({ text: item.data.text, x: item.x, y: item.y }));
      const clocks = (await setup.client.call('item.list')).filter((item) => item.kind === 'clock').map((item) => ({ x: item.x, y: item.y }));
      return { size: { width: zone.width, height: zone.height }, rects: Object.fromEntries([...rects].filter(([name]) => !name.startsWith('item:'))), clocks, labels, map: await me.connection.call('orchestrator.map', { token: me.token }) };
    }
    // Stair-stepped, as clocks added beside a tile that moved between them are; and in a row.
    // Arranged as cards first, then rows, from the stairs; and only as rows from the row.
    const stairs = await arrangedFrom([{ x: 24, y: 24 }, { x: 300, y: 140 }], ['cards', 'rows']);
    const row = await arrangedFrom([{ x: 24, y: 24 }, { x: 296, y: 24 }]);
    expect(stairs.rects).toEqual(row.rects);
    expect(stairs.clocks).toEqual(row.clocks);
    expect(stairs.labels).toEqual(row.labels);
    expect(stairs.size).toEqual(row.size);
    // Level with each other, and nothing amiss.
    expect(new Set(row.clocks.map((clock) => clock.y)).size).toBe(1);
    expect({ overlaps: row.map.overlaps, offGrid: row.map.offGrid }).toEqual({ overlaps: [], offGrid: [] });
  });

  it("maps its crew's clocks stair-stepped as off where they go, and a zone mostly empty as such", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl' });
    await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: `agent:${me.agent.sessionId}`, width: 960, height: 600 }] });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    // Each new one lays the zone's top row out again, so they are moved once both are made.
    const made = [];
    for (const index of [0, 1]) made.push(await me.connection.call('orchestrator.addClock', { token: me.token, data: { cron: '@daily', does: 'fresh', prompt: `sweep ${index}` } }));
    const clocks = [];
    for (const [index, at] of [{ x: 24, y: 24 }, { x: 300, y: 140 }].entries()) clocks.push(await setup.client.call('item.update', { id: made[index]!.id, ...at }));
    expect((await me.connection.call('orchestrator.map', { token: me.token })).offGrid).toEqual(expect.arrayContaining(clocks.map((clock) => `item:${clock.id}`)));
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const tidy = await me.connection.call('orchestrator.map', { token: me.token });
    expect({ offGrid: tidy.offGrid, emptyBands: tidy.emptyBands }).toEqual({ offGrid: [], emptyBands: { columns: 0, rows: 0 } });

    // Its tile moved to the far right of a zone grown wide: a band of empty columns across it.
    await setup.client.call('zone.update', { id: setup.other.id, x: 9000, y: 0, width: 600, height: 400 });
    await setup.client.call('zone.update', { id: setup.zone.id, x: 0, y: 0, width: 3923, height: 1810 });
    await setup.client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: setup.zone.id, x: 3923 - 960 - 20, y: 44 });
    const empty = await me.connection.call('orchestrator.map', { token: me.token });
    expect(empty.emptyBands.columns).toBeGreaterThan(2);
  });

  it("puts its crew's clocks and the user's own in the zone's top row, whoever arranges, its tiles under it, but never one the user dragged unless told to tidy everything", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl' });
    const theirs = await setup.client.call('clock.add', { place: { zoneId: setup.zone.id, x: 700, y: 400 }, data: { prompt: 'Mine' } });
    const mine = await me.connection.call('orchestrator.addClock', { token: me.token, data: { cron: '@daily', does: 'fresh', prompt: 'sweep' } });
    await setup.client.call('item.update', { id: mine.id, x: 300, y: 300 });
    await setup.client.call('item.update', { id: theirs.id, x: 700, y: 400 });
    const at = async (id: string) => {
      const item = (await setup.client.call('item.list')).find((each) => each.id === id)!;
      return { x: item.x, y: item.y };
    };
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const { padding } = SPACING_GAPS.normal;
    // In the order they were made, along the zone's top edge; every agent under them.
    expect(await at(theirs.id)).toEqual({ x: padding, y: padding });
    expect(await at(mine.id)).toEqual({ x: padding + theirs.width + TOP_ROW_GAP, y: padding });
    const under = tilesTop({ bottom: padding + Math.max(theirs.height, mine.height) }, 'normal');
    const agents = (await setup.client.call('agent.list')).filter((agent) => agent.zoneId === setup.zone.id);
    expect(Math.min(...agents.map((agent) => agent.position!.y))).toBe(under);
    // Dragged by the user, it stays where they put it, on the user's side too.
    await setup.client.call('item.update', { id: theirs.id, x: 700, y: 800, data: { placedByHand: true } });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    await setup.client.call('orchestrator.arrange', { zoneId: setup.zone.id });
    expect(await at(theirs.id)).toEqual({ x: 700, y: 800 });
    // Told to tidy everything, it goes back on its row, and is no longer marked dragged.
    await setup.client.call('orchestrator.arrange', { zoneId: setup.zone.id, all: true });
    expect(await at(theirs.id)).toEqual({ x: padding, y: padding });
    expect((await setup.client.call('item.list')).find((each) => each.id === theirs.id)!.data.placedByHand).not.toBe(true);
  });

  it("steps its top row past a sticky the user left along the zone's top edge, never on it", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const { padding } = SPACING_GAPS.normal;
    const first = await setup.client.call('clock.add', { place: { zoneId: setup.zone.id, x: 600, y: 600 }, data: { prompt: 'First' } });
    const second = await setup.client.call('clock.add', { place: { zoneId: setup.zone.id, x: 600, y: 800 }, data: { prompt: 'Second' } });
    // Where the second clock would go with nothing in the way.
    const sticky = await setup.client.call('item.create', { kind: 'sticky', zoneId: setup.zone.id, x: padding + first.width + 40, y: padding, ...STICKY_SIZE, data: { text: 'mine', color: '#fff3a3' } });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const items = await setup.client.call('item.list');
    const rectOf = (id: string) => {
      const item = items.find((each) => each.id === id)!;
      return { x: item.x, y: item.y, width: item.width, height: item.height };
    };
    expect(rectOf(sticky.id)).toEqual({ x: padding + first.width + 40, y: padding, ...STICKY_SIZE });
    expect(rectOf(first.id)).toMatchObject({ x: padding, y: padding });
    expect(rectOf(second.id)).toMatchObject({ x: padding + first.width + 40 + STICKY_SIZE.width + TOP_ROW_GAP, y: padding });
    for (const id of [first.id, second.id]) expect(rectsOverlap(rectOf(id), rectOf(sticky.id)), id).toBe(false);
    // Arranged again, nothing moves.
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const again = await setup.client.call('item.list');
    for (const id of [first.id, second.id, sticky.id]) expect(again.find((each) => each.id === id)).toMatchObject(rectOf(id));
  });

  it("lays its top row where the lead's own note was, the note dragged there by hand laid out with the crew: the same again", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const { padding } = SPACING_GAPS.normal;
    const first = await setup.client.call('clock.add', { place: { zoneId: setup.zone.id, x: 600, y: 600 }, data: { prompt: 'First' } });
    const second = await setup.client.call('clock.add', { place: { zoneId: setup.zone.id, x: 600, y: 800 }, data: { prompt: 'Second' } });
    const note = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'mine', near: { kind: 'agent', id: me.agent.sessionId } });
    await setup.client.call('item.update', { id: note.id, zoneId: setup.zone.id, x: padding, y: padding, data: { placedByHand: true } });
    const clocks = async () => {
      const items = await setup.client.call('item.list');
      return [first.id, second.id].map((id) => {
        const item = items.find((each) => each.id === id)!;
        return { x: item.x, y: item.y };
      });
    };
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const once = await clocks();
    expect(once).toEqual([
      { x: padding, y: padding },
      { x: padding + first.width + TOP_ROW_GAP, y: padding },
    ]);
    await me.connection.call('orchestrator.arrange', { token: me.token });
    expect(await clocks()).toEqual(once);
  });

  it("lays a narrow zone's top row out on one line, the zone grown to hold it, or wrapped where it would grow over another zone", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const zoneId = setup.zone.id;
    await setup.client.call('zone.update', { id: zoneId, x: 0, y: 0, width: 500, height: 600 });
    const lists: BoardItem[] = [];
    for (const x of [40, 400, 800]) lists.push(await setup.client.call('item.create', { kind: 'todo', zoneId, x, y: 300, width: 300, height: 196, data: { owner: { kind: 'user' }, lines: [] } } as never));
    const { padding } = SPACING_GAPS.normal;
    const state = async () => {
      const items = await setup.client.call('item.list');
      return {
        width: (await setup.client.call('zone.list')).find((zone) => zone.id === zoneId)!.width,
        at: lists.map((list) => items.find((each) => each.id === list.id)!).map((item) => ({ x: item.x, y: item.y })),
      };
    };
    await setup.client.call('orchestrator.arrange', { zoneId });
    const oneLine = await state();
    expect(oneLine.at).toEqual(lists.map((_, index) => ({ x: padding + index * (300 + TOP_ROW_GAP), y: padding })));
    expect(oneLine.width).toBe(2 * padding + 3 * 300 + 2 * TOP_ROW_GAP);
    // Arranged again, it stays as it is.
    await setup.client.call('orchestrator.arrange', { zoneId });
    expect(await state()).toEqual(oneLine);
    // With another zone just to its right, it wraps at the width it has, and keeps that width.
    await setup.client.call('zone.update', { id: zoneId, x: 0, y: 0, width: 900, height: 600 });
    await setup.client.call('zone.update', { id: setup.other.id, x: 910, y: 0, width: 720, height: 480 });
    await setup.client.call('orchestrator.arrange', { zoneId });
    const wrapped = await state();
    expect(wrapped.width).toBe(900);
    expect(wrapped.at.slice(0, 2)).toEqual([{ x: padding, y: padding }, { x: padding + 300 + TOP_ROW_GAP, y: padding }]);
    expect(wrapped.at[2]).toEqual({ x: padding, y: padding + 196 + TOP_ROW_GAP });
    // Short, with another zone below and to its right that only the zone fitted taller under a one-line row would
    // cover: arranged with its row wrapped at the width it has, not refused.
    await setup.client.call('zone.update', { id: zoneId, x: 0, y: 0, width: 500, height: 200 });
    await setup.client.call('zone.update', { id: setup.other.id, x: 880, y: 320, width: 720, height: 480 });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const under = await state();
    expect(under.width).toBeGreaterThanOrEqual(500);
    expect(under.width).toBeLessThan(880);
    // Wrapped at the width the zone ends at, as the board lays it out at it.
    const laid = topRow(lists.map((list) => ({ id: list.id, width: list.width, height: list.height })), under.width, 'normal');
    expect(under.at).toEqual(lists.map((list) => laid.positions.get(list.id)));
    expect(new Set(under.at.map((spot) => spot.y)).size).toBeGreaterThan(1);
    // The map, as an arrange lays it out, wraps it too: nothing is off where it would go.
    expect((await me.connection.call('orchestrator.map', { token: me.token })).offGrid).toEqual([]);
  });

  it('grows a zone no wider than the most for its top row, and wraps a longer row there: ten queues, then twelve clocks', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const zoneId = setup.zone.id;
    const user = { kind: 'user' };
    await setup.client.call('zone.update', { id: zoneId, x: 0, y: 0, width: 500, height: 600 });
    await setup.client.call('zone.update', { id: setup.other.id, x: 0, y: 4000, width: 720, height: 480 });
    const ids: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      const queue = await setup.client.call('item.create', { kind: 'queue', zoneId, x: 40, y: 300 + index * 10, width: 330, height: 240, data: { title: `Queue ${index}`, madeBy: user, audience: 'user', noAgents: false, count: 0 } } as never);
      ids.push(queue.id);
    }
    const check = async (expectedIds: readonly string[]) => {
      await me.connection.call('orchestrator.arrange', { token: me.token });
      const zone = (await setup.client.call('zone.list')).find((each) => each.id === zoneId)!;
      const items = (await setup.client.call('item.list')).filter((item) => expectedIds.includes(item.id));
      expect(zone.width).toBe(TOP_ROW_MOST_WIDTH);
      // Wrapped onto more lines, each inside the zone's padding.
      expect(new Set(items.map((item) => item.y)).size).toBeGreaterThan(1);
      for (const item of items) expect(item.x + item.width).toBeLessThanOrEqual(TOP_ROW_MOST_WIDTH - SPACING_GAPS.normal.padding);
      expect((await me.connection.call('orchestrator.map', { token: me.token })).offGrid).toEqual([]);
    };
    await check(ids);
    for (const id of ids) await setup.client.call('item.delete', { id });
    await setup.client.call('zone.update', { id: zoneId, x: 0, y: 0, width: 500, height: 600 });
    const clocks: string[] = [];
    for (let index = 0; index < 12; index += 1) clocks.push((await setup.client.call('clock.add', { place: { zoneId, x: 40, y: 300 + index * 10 }, data: { prompt: `Clock ${index}` } })).id);
    await check(clocks);
  });

  describe("a zone's items", () => {
    /**
     * A lead and its implementer, with a scatter of items about the zone: a note and a link card the implementer made,
     * the user's clock, to-do list and queue, and the user's sticky.
     */
    async function messyItems() {
      const setup = await layoutDaemon();
      const me = await lead(setup, setup.zone.id);
      const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl' });
      const zoneId = setup.zone.id;
      const make = (kind: BoardItem['kind'], x: number, y: number, width: number, height: number, data: Record<string, unknown>) =>
        setup.client.call('item.create', { kind, zoneId, x, y, width, height, data } as never) as Promise<BoardItem>;
      const user = { kind: 'user' };
      const note = await make('agent-note', 1000, 520, 180, 136, {
        text: 'impl found a thing',
        agent: { sessionId: impl.sessionId, name: 'impl', harness: 'claude', role: null },
        writtenAt: new Date().toISOString(),
        editedByUser: false,
      });
      const link = await make('link', 60, 900, 240, 96, { url: 'https://github.com/o/r/pull/9' });
      markMadeBy(setup, link.id, impl.sessionId);
      const clock = await setup.client.call('clock.add', { place: { zoneId, x: 820, y: 40 }, data: { prompt: 'Mine' } });
      const todo = await make('todo', 500, 700, 300, 196, { owner: user, lines: [] });
      const queue = await make('queue', 40, 400, 340, 244, { title: 'Backlog', madeBy: user, audience: 'user', noAgents: false, count: 0 });
      const sticky = await make('sticky', 1100, 60, STICKY_SIZE.width, STICKY_SIZE.height, { text: 'user note', color: '#fff3a3' });
      const ids = { note: note.id, link: link.id, clock: clock.id, todo: todo.id, queue: queue.id, sticky: sticky.id };
      /** Every tile and item in the zone, by name (an item by the name `ids` gives it). */
      const rects = async (): Promise<Record<string, Rect>> => {
        const [agents, items] = await Promise.all([setup.client.call('agent.list'), setup.client.call('item.list')]);
        const named = new Map(Object.entries(ids).map(([name, id]) => [id, name]));
        return Object.fromEntries([
          ...agents.filter((agent) => agent.zoneId === zoneId).map((agent) => [agent.name, { ...agent.position!, ...AGENT_TILE_SIZE }] as const),
          ...items.filter((item) => item.zoneId === zoneId).map((item) => [named.get(item.id) ?? `${item.kind}:${item.id}`, { x: item.x, y: item.y, width: item.width, height: item.height }] as const),
        ]);
      };
      return { setup, me, impl, ids, rects };
    }

    it('places every item in one arrange: the implementer’s in its lane, the rest on a row under the top row, the sticky left be; the same again', async () => {
      const { me, rects } = await messyItems();
      await me.connection.call('orchestrator.arrange', { token: me.token });
      const once = await rects();
      expect(once.sticky).toMatchObject({ x: 1100, y: 60 });
      // In the zone's top row, side by side, in the order they were made.
      const top = ['clock', 'todo', 'queue'].map((name) => once[name]!);
      expect(top.map((rect) => rect.y)).toEqual(top.map(() => SPACING_GAPS.normal.padding));
      expect(top.map((rect) => rect.x)).toEqual(top.map((rect) => rect.x).toSorted((a, b) => a - b));
      // The lead under the row, its characters clear of it.
      expect(once.lead!.y).toBe(tilesTop({ bottom: Math.max(...top.map((rect) => rect.y + rect.height)) }, 'normal'));
      // In the implementer's lane, past its tile, below the row.
      expect(once.impl!.y).toBeGreaterThan(once.lead!.y);
      for (const name of ['note', 'link']) {
        expect(once[name]!.y, name).toBe(once.impl!.y);
        expect(once[name]!.x, name).toBeGreaterThan(once.impl!.x);
      }
      expectNoOverlap(new Map(Object.entries(once).map(([name, rect]) => [['lead', 'impl'].includes(name) ? name : `item:${name}`, rect])));
      const map = await me.connection.call('orchestrator.map', { token: me.token });
      expect(map.overlaps).toEqual([]);
      expect(map.placed).toEqual(
        expect.arrayContaining([
          { kind: 'notes', placement: 'cluster', count: 1 },
          { kind: 'files', placement: 'cluster', count: 1 },
          { kind: 'clocks', placement: 'top', count: 1 },
          { kind: 'todos', placement: 'top', count: 1 },
          { kind: 'stickies', placement: 'stay', count: 1 },
        ]),
      );
      await me.connection.call('orchestrator.arrange', { token: me.token });
      expect(await rects()).toEqual(once);
    });

    it('clusters an item by the agent its own data names: a document card it showed, its plan, a queue it made, its to-do list', async () => {
      const { setup, me, impl, rects } = await messyItems();
      const zoneId = setup.zone.id;
      const author = { sessionId: impl.sessionId, name: 'impl', harness: 'claude', role: null };
      const doc = await setup.client.call('item.create', {
        kind: 'document', zoneId, x: 40, y: 1200, width: 160, height: 120,
        data: { documentId: 'doc-1', agent: author, title: 'Plan', format: 'markdown', collapsed: false },
      } as never);
      const queue = await setup.client.call('item.create', {
        kind: 'queue', zoneId, x: 400, y: 1200, width: 160, height: 120,
        data: { title: 'Its jobs', madeBy: { kind: 'agent', sessionId: impl.sessionId, name: 'impl' }, audience: 'agents', noAgents: false, count: 0 },
      } as never);
      const plan = await setup.client.call('item.create', { kind: 'plan', zoneId, x: 800, y: 1200, width: 160, height: 120, data: { agent: author, title: 'The plan' } } as never);
      const todo = await setup.client.call('item.create', {
        kind: 'todo', zoneId, x: 1200, y: 1200, width: 160, height: 120,
        data: { owner: { kind: 'agent', sessionId: impl.sessionId, name: 'impl' }, lines: [] },
      } as never);
      await me.connection.call('orchestrator.arrange', { token: me.token, placements: { queues: 'cluster', todos: 'cluster' }, once: true });
      const placed = await rects();
      for (const id of [doc.id, plan.id, queue.id, todo.id]) {
        const rect = Object.entries(placed).find(([name]) => name.endsWith(id))![1];
        expect(rect.y, id).toBe(placed.impl!.y);
        expect(rect.x, id).toBeGreaterThan(placed.impl!.x);
      }
    });

    it('says in the map where an arrange would place each kind, the items of an agent the user placed by hand down the side', async () => {
      const { setup, me, impl } = await messyItems();
      // A zone that keeps the Lanes rule remembers the tiles the user placed by hand.
      await me.connection.call('orchestrator.zoneLayout', { token: me.token, mode: 'lanes' });
      await new Promise((resolve) => setTimeout(resolve, RULE_SETTLE_MS * 2));
      await setup.client.call('agent.move', { sessionId: impl.sessionId, zoneId: setup.zone.id, x: 1400, y: 900, byHand: true });
      const map = await me.connection.call('orchestrator.map', { token: me.token });
      expect(map.placed).toEqual(expect.arrayContaining([{ kind: 'notes', placement: 'sidebar', count: 1 }, { kind: 'files', placement: 'sidebar', count: 1 }]));
      expect((await me.connection.call('orchestrator.arrange', { token: me.token })).placed).toEqual(map.placed);
    });

    it('places a kind where it is told: for one arrange, or kept as the zone’s', async () => {
      const { setup, me, ids, rects } = await messyItems();
      await me.connection.call('orchestrator.arrange', { token: me.token });
      const tidy = await rects();
      // Down a sidebar right of everything, for this arrange only.
      await expect(me.connection.call('orchestrator.arrange', { token: me.token, once: true })).rejects.toThrow(/once is for placements/);
      await me.connection.call('orchestrator.arrange', { token: me.token, placements: { todos: 'sidebar', notes: 'top' }, once: true });
      const sided = await rects();
      const right = Math.max(...Object.entries(sided).filter(([name]) => name !== 'todo' && name !== 'sticky').map(([, rect]) => rect.x + rect.width));
      expect(sided.todo!.x).toBeGreaterThan(right);
      // An agent note on top goes in the row under the lead, above the lanes: only clocks, queues and to-do lists go in the
      // zone's top row.
      expect(sided.note!.y).toBeGreaterThan(sided.lead!.y);
      expect(sided.note!.y).toBeLessThan(sided.impl!.y);
      expect((await setup.client.call('zone.list')).find((zone) => zone.id === setup.zone.id)!.placements).toEqual({});
      await me.connection.call('orchestrator.arrange', { token: me.token });
      expect(await rects()).toEqual(tidy);
      // Kept, the next arrange places it so too.
      await me.connection.call('orchestrator.arrange', { token: me.token, placements: { todos: 'stay' } });
      expect((await setup.client.call('zone.list')).find((zone) => zone.id === setup.zone.id)!.placements).toEqual({ todos: 'stay' });
      await setup.client.call('item.update', { id: ids.todo, x: 1300, y: 900 });
      await me.connection.call('orchestrator.arrange', { token: me.token });
      expect((await rects()).todo).toMatchObject({ x: 1300, y: 900 });
      await expect(me.connection.call('orchestrator.arrange', { token: me.token, placements: { todos: 'away' } as never })).rejects.toThrow(/placements: todos must be one of/);
    });

    it.each(['rows', 'columns', 'cards', 'grid', 'wrap', 'masonry', 'treemap'] satisfies ArrangeLayout[])('places every item clear of the rest in %s, the same again', async (layout) => {
      const { me, rects } = await messyItems();
      await me.connection.call('orchestrator.arrange', { token: me.token, layout });
      const once = await rects();
      expect(once.sticky).toMatchObject({ x: 1100, y: 60 });
      expectNoOverlap(new Map(Object.entries(once).map(([name, rect]) => [['lead', 'impl'].includes(name) ? name : `item:${name}`, rect])));
      expect((await me.connection.call('orchestrator.map', { token: me.token })).overlaps).toEqual([]);
      await me.connection.call('orchestrator.arrange', { token: me.token });
      expect(await rects()).toEqual(once);
    });

    it('places every item under the lanes rule too, the same again', async () => {
      const { setup, rects } = await messyItems();
      await setup.client.call('zone.configure', { id: setup.zone.id, layoutRule: 'lanes' });
      await setup.client.call('orchestrator.arrange', { zoneId: setup.zone.id });
      const once = await rects();
      const top = ['clock', 'todo', 'queue'].map((name) => once[name]!);
      expect(new Set(top.map((rect) => rect.y)).size).toBe(1);
      expect(once.note!.y).toBe(once.impl!.y);
      expectNoOverlap(new Map(Object.entries(once).map(([name, rect]) => [['lead', 'impl'].includes(name) ? name : `item:${name}`, rect])));
      await setup.client.call('orchestrator.arrange', { zoneId: setup.zone.id });
      expect(await rects()).toEqual(once);
    });

    it("puts an item whose agent has gone, or was never in the zone, down the sidebar", async () => {
      const { me, impl, rects } = await messyItems();
      await me.connection.call('orchestrator.close', { token: me.token, sessionId: impl.sessionId, remove: true });
      await me.connection.call('orchestrator.arrange', { token: me.token });
      const after = await rects();
      // Right of everything under the zone's top row.
      const right = Math.max(...Object.entries(after).filter(([name]) => !['note', 'link', 'sticky', 'clock', 'todo', 'queue'].includes(name)).map(([, rect]) => rect.x + rect.width));
      expect(after.note!.x).toBeGreaterThan(right);
      expect(after.link!.x).toBe(after.note!.x);
      expect(after.link!.y).toBeGreaterThan(after.note!.y);
    });
  });

  it('arranges another zone as its own, but never a zone that does not exist', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    expect(await me.connection.call('orchestrator.arrange', { token: me.token, zoneId: setup.other.id })).toMatchObject({ zoneId: setup.other.id });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'arrange', outcome: 'done' });
    // What a refused arrange asked for is not kept.
    await expect(me.connection.call('orchestrator.arrange', { token: me.token, zoneId: 'nowhere', auto: true })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
    });
    expect((await me.connection.call('orchestrator.map', { token: me.token })).arrange.auto).toBe(false);
  });
});

describe('the zone map and arranging by itself', () => {
  async function crewWithLanes(setup: Setup) {
    const me = await lead(setup, setup.zone.id);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl' });
    const review = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'review', role: 'reviewer', baseBranch: impl.branch, edges: 'manual' });
    return { me, impl, review };
  }
  const key = (agent: Agent) => `agent:${agent.sessionId}`;

  it('maps a zone as its lanes after an arrange, with nothing amiss, and a tile dragged out of its row as off the grid', async () => {
    const setup = await layoutDaemon();
    const { me, impl, review } = await crewWithLanes(setup);
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const map = await me.connection.call('orchestrator.map', { token: me.token });
    expect(map).toMatchObject({ zoneId: setup.zone.id, name: 'web', arrange: { by: 'issue', layout: 'rows', auto: false }, overlaps: [], offGrid: [] });
    expect(map.top).toEqual([key(me.agent)]);
    expect(map.lanes).toHaveLength(1);
    expect(map.lanes[0]!.slots).toEqual({ implementer: [key(impl)], reviewer: [key(review)], 'follow-up': [] });
    expect(map.lanes[0]!.note).toMatch(/^item:/);
    expect(map.lanes[0]!.labelItem).toMatch(/^item:/);

    const at = (await setup.client.call('agent.list')).find((agent) => agent.sessionId === review.sessionId)!.position!;
    await setup.client.call('agent.move', { sessionId: review.sessionId, zoneId: setup.zone.id, x: at.x, y: at.y + 300 });
    expect((await me.connection.call('orchestrator.map', { token: me.token })).offGrid).toEqual([key(review)]);
    // Read only: nothing is logged.
    expect(await lastLine(setup.client)).toMatchObject({ action: 'arrange' });
  });

  it("lays its crew out at its zone's spacing, and maps it at that spacing with nothing amiss", async () => {
    const setup = await layoutDaemon();
    await setup.client.call('zone.configure', { id: setup.zone.id, spacing: 'roomy' });
    const { me, impl, review } = await crewWithLanes(setup);
    const result = await me.connection.call('orchestrator.arrange', { token: me.token });
    const roomy = SPACING_GAPS.roomy;
    const at = new Map((await setup.client.call('agent.list')).map((agent) => [agent.sessionId, agent.position!]));
    const [lead, implAt, reviewAt] = [me.agent, impl, review].map((agent) => at.get(agent.sessionId)!);
    expect(lead).toMatchObject({ x: roomy.padding, y: roomy.padding + PERCH_ROOM });
    expect(implAt!.y - (lead!.y + AGENT_TILE_SIZE.height)).toBe(roomy.lane);
    expect(reviewAt!.x - (implAt!.x + AGENT_TILE_SIZE.width)).toBe(roomy.rail);
    const rects = [...(await rectsIn(setup.client, setup.zone.id)).values()];
    expect(result.width).toBe(Math.max(...rects.map((rect) => rect.x + rect.width)) + roomy.padding);

    const map = await me.connection.call('orchestrator.map', { token: me.token });
    expect(map).toMatchObject({ spacing: 'roomy', overlaps: [], offGrid: [], laneGap: 0, labelGap: 0 });
    // The same tiles read at normal spacing are where no normal arrange puts them.
    await setup.client.call('zone.configure', { id: setup.zone.id, spacing: 'normal' });
    expect((await me.connection.call('orchestrator.map', { token: me.token })).offGrid.length).toBeGreaterThan(0);
  });

  it("slots a tile no arrange placed on its zone's grid, so the map finds nothing off it", async () => {
    const setup = await layoutDaemon();
    await setup.client.call('zone.configure', { id: setup.zone.id, spacing: 'roomy' });
    const me = await lead(setup, setup.zone.id);
    await userAgent(setup.client, setup.zone.id, 'mine');
    await setup.client.call('shell.create', { zoneId: setup.zone.id });
    const map = await me.connection.call('orchestrator.map', { token: me.token });
    expect(map.things.filter((thing) => thing.itemKind === null)).toHaveLength(3);
    expect(map).toMatchObject({ spacing: 'roomy', overlaps: [], offGrid: [] });
    // The first slot is the zone's, its padding and perch in from its corner.
    expect(Math.min(...map.things.map((thing) => thing.x))).toBe(SPACING_GAPS.roomy.padding);
  });

  it('slots a tile with no place clear of the room of a tile its session window has, as the board slots it', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const held = await userAgent(setup.client, setup.zone.id, 'held');
    const pad = SPACING_GAPS.normal.padding;
    await setup.client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: setup.zone.id, x: pad, y: 1400 });
    await setup.client.call('agent.move', { sessionId: held.sessionId, zoneId: setup.zone.id, x: pad, y: pad + PERCH_ROOM });
    const room = { width: 1000, height: 640 };
    await setup.client.call('view.set', { key: 'expandedTiles.hidden', value: [{ id: tileSizeKey('agent', held.sessionId), ...room }] });
    const fresh = await userAgent(setup.client, setup.zone.id, 'fresh');
    const zone = (await setup.client.call('zone.list')).find((each) => each.id === setup.zone.id)!;
    const map = await me.connection.call('orchestrator.map', { token: me.token });
    const slotted = map.things.find((thing) => thing.key === tileSizeKey('agent', fresh.sessionId))!;
    // The board slots it with the same call, round the same rooms (tiles.test.ts).
    const taken = [
      { x: pad, y: 1400, ...AGENT_TILE_SIZE },
      { x: pad, y: pad + PERCH_ROOM, ...room },
    ];
    expect({ x: slotted.x, y: slotted.y }).toEqual(freeTileSlot(zone.width, taken, AGENT_TILE_SIZE, zoneGrid(zone.spacing ?? 'normal')));
    expect(clearOf({ x: slotted.x, y: slotted.y, ...AGENT_TILE_SIZE }, [taken[1]!], 0)).toBe(true);
  });

  it('reports a tile inside the room of one its session window has as an overlap, as nothing pushes it aside', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const held = await userAgent(setup.client, setup.zone.id, 'held');
    const near = await userAgent(setup.client, setup.zone.id, 'near');
    const pad = SPACING_GAPS.normal.padding;
    await setup.client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: setup.zone.id, x: pad, y: 1400 });
    await setup.client.call('agent.move', { sessionId: held.sessionId, zoneId: setup.zone.id, x: pad, y: pad + PERCH_ROOM });
    await setup.client.call('agent.move', { sessionId: near.sessionId, zoneId: setup.zone.id, x: pad + 500, y: pad + PERCH_ROOM });
    const pair = [tileSizeKey('agent', held.sessionId), tileSizeKey('agent', near.sessionId)].sort();
    const overlapping = async () => (await me.connection.call('orchestrator.map', { token: me.token })).overlaps.map((each) => [...each].sort());
    expect(await overlapping()).not.toContainEqual(pair);
    await setup.client.call('view.set', { key: 'expandedTiles.hidden', value: [{ id: pair.find((key) => key.endsWith(held.sessionId))!, width: 1000, height: 640 }] });
    expect(await overlapping()).toContainEqual(pair);
  });

  it('keeps what an arrange was asked for as the orchestrator’s settings, for a bare arrange after', async () => {
    const setup = await layoutDaemon();
    const { me } = await crewWithLanes(setup);
    await me.connection.call('orchestrator.arrange', { token: me.token, by: 'role' });
    expect((await me.connection.call('orchestrator.map', { token: me.token })).arrange).toEqual({ by: 'role', layout: 'rows', auto: false });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    expect((await lastLine(setup.client)).detail).toMatch(/by role, in rows$/);
  });

  it('with auto on, arranges by itself as it starts an agent, adds a note and closes one, and logs it', async () => {
    const setup = await layoutDaemon();
    const { me, impl } = await crewWithLanes(setup);
    await me.connection.call('orchestrator.arrange', { token: me.token, auto: true });
    // Left too big, the zone shrinks again with the arrange the next agent brings.
    await setup.client.call('zone.update', { id: setup.zone.id, x: 0, y: 0, width: 2800, height: 2400 });
    // Started where the board slots it, then put in its lane at once: a lane of its own, below impl's.
    const other = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other' });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'arrange', detail: expect.stringMatching(/, by itself$/) });
    const fitted = (await setup.client.call('zone.list')).find((zone) => zone.id === setup.zone.id)!;
    expect(fitted.width).toBeLessThan(2800);
    expect(fitted.height).toBeLessThan(2400);
    let map = await me.connection.call('orchestrator.map', { token: me.token });
    expect(map.lanes.map((lane) => lane.slots.implementer)).toEqual([[key(impl)], [key(other)]]);
    expect([map.overlaps, map.offGrid]).toEqual([[], []]);
    expect(other.position).toEqual((await setup.client.call('agent.list')).find((agent) => agent.sessionId === other.sessionId)!.position);

    // A note beside an agent of a lane becomes that lane's note, in its slot.
    const note = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Waiting on design', near: { kind: 'agent', id: other.sessionId } });
    map = await me.connection.call('orchestrator.map', { token: me.token });
    expect(map.lanes[1]!.note).toBe(`item:${note.id}`);
    expect([map.overlaps, map.offGrid]).toEqual([[], []]);

    // Closed, its tile leaves the board and its zone is arranged again, closing up the room it took.
    await me.connection.call('orchestrator.close', { token: me.token, sessionId: other.sessionId });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'arrange', detail: expect.stringMatching(/, by itself$/) });
    map = await me.connection.call('orchestrator.map', { token: me.token });
    expect([map.overlaps, map.offGrid]).toEqual([[], []]);
  });

  it('with its own tile expanded and auto on, starts each agent below or right of it, the map clean', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const open = { width: 960, height: 600 };
    await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: key(me.agent), ...open }] });
    await me.connection.call('orchestrator.arrange', { token: me.token, auto: true });
    const crew: Agent[] = [];
    for (const name of ['one', 'two', 'three']) crew.push(await me.connection.call('orchestrator.spawn', { token: me.token, name }));
    const rects = await rectsIn(setup.client, setup.zone.id);
    const at = { ...rects.get('lead')!, ...open };
    rects.set('lead', at);
    expectNoOverlap(rects);
    for (const agent of crew) {
      const tile = rects.get(agent.name)!;
      expect(tile.y >= at.y + at.height || tile.x >= at.x + at.width).toBe(true);
    }
    const map = await me.connection.call('orchestrator.map', { token: me.token });
    expect(map.lanes.map((lane) => lane.slots.implementer)).toEqual(crew.map((agent) => [key(agent)]));
    // Each lane's tiles beside its label, not out past the expanded tile's width.
    expect({ overlaps: map.overlaps, offGrid: map.offGrid, widestGap: map.widestGap }).toEqual({ overlaps: [], offGrid: [], widestGap: 0 });
  });

  it("in rows, keeps each lane's tiles and note side by side when another lane's tile is expanded", async () => {
    const setup = await layoutDaemon();
    const { me, impl } = await crewWithLanes(setup);
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other' });
    await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: key(impl), width: 1340, height: 600 }] });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const map = await me.connection.call('orchestrator.map', { token: me.token });
    expect(map.lanes).toHaveLength(2);
    // The one slot is the rail's room between the implementer and its reviewer, kept in every lane: not the expanded width.
    expect({ overlaps: map.overlaps, offGrid: map.offGrid, widestGap: map.widestGap }).toEqual({ overlaps: [], offGrid: [], widestGap: 1 });
  });

  it('with auto off, maps a tile expanded after the arrange as the board draws it: what it grew over pushed aside, no overlap', async () => {
    const setup = await layoutDaemon();
    const { me, impl } = await crewWithLanes(setup);
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: key(impl), width: 960, height: 600 }] });
    const map = await me.connection.call('orchestrator.map', { token: me.token });
    expect(map.arrange.auto).toBe(false);
    // Laid out at its expanded size, it is.
    expect(map.things.find((thing) => thing.key === key(impl))).toMatchObject({ width: 960, height: 600 });
    expect(map.overlaps).toEqual([]);
  });

  it('lays lanes out as columns or cards, its note under its label as tall as its text needs, and back as rows', async () => {
    const setup = await layoutDaemon();
    const { me, impl, review } = await crewWithLanes(setup);
    const noteOf = async () => (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    for (const layout of ['columns', 'cards'] as const) {
      await me.connection.call('orchestrator.arrange', { token: me.token, layout });
      const map = await me.connection.call('orchestrator.map', { token: me.token });
      expect([map.overlaps, map.offGrid], layout).toEqual([[], []]);
      const label = map.things.find((thing) => thing.key === map.lanes[0]!.labelItem)!;
      const note = await noteOf();
      expect(note.x).toBe(label.x);
      expect(note.y).toBe(label.y + CLUSTER_LABEL_SIZE.height + TILE_GAP);
      expect(note.height).toBe(Math.max(AGENT_TILE_SIZE.height - CLUSTER_LABEL_SIZE.height - TILE_GAP, agentNoteSize(String(note.data.text), note.width, 0).height));
    }
    const agents = await setup.client.call('agent.list');
    const [implAt, reviewAt] = [impl, review].map((agent) => agents.find((each) => each.sessionId === agent.sessionId)!.position!);
    expect(reviewAt!.y).toBe(implAt!.y);
    await me.connection.call('orchestrator.arrange', { token: me.token, layout: 'rows' });
    const note = await noteOf();
    expect(note).toMatchObject({ width: AGENT_TILE_SIZE.width, height: Math.max(AGENT_TILE_SIZE.height, agentNoteSize(String(note.data.text), note.width, 0).height) });
    const map = await me.connection.call('orchestrator.map', { token: me.token });
    expect([map.overlaps, map.offGrid]).toEqual([[], []]);
  });

  it('keeps a lane’s note at a height it was grown or resized to while its text stays, and makes room for it', async () => {
    const setup = await layoutDaemon();
    const { me, impl, review } = await crewWithLanes(setup);
    const other = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other' });
    const otherReview = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other review', role: 'reviewer', baseBranch: other.branch });
    // Each with a line of its own, so a lane's note says the same while its agents start and end their turns.
    for (const { sessionId } of [impl, review, other, otherReview]) await me.connection.call('orchestrator.setStatus', { token: me.token, sessionId, summary: 'Working' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const first = (await me.connection.call('orchestrator.map', { token: me.token })).lanes[0]!.note!;
    const noteOf = async () => (await setup.client.call('item.list')).find((item) => `item:${item.id}` === first)!;
    const arranged = await noteOf();
    // As the board grows it to fit its text, or the user drags it taller.
    await setup.client.call('item.update', { id: arranged.id, height: 400 });
    for (const layout of ['rows', 'columns', 'rows'] as const) {
      await me.connection.call('orchestrator.arrange', { token: me.token, layout });
      expect((await noteOf()).height, layout).toBe(400);
      const map = await me.connection.call('orchestrator.map', { token: me.token });
      expect([map.overlaps, map.offGrid], layout).toEqual([[], []]);
    }
    // Written anew by an arrange, once its implementer stands elsewhere, it is sized for its new text.
    await me.connection.call('orchestrator.setStatus', { token: me.token, sessionId: impl.sessionId, summary: 'Fixing' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const rewritten = await noteOf();
    expect(rewritten.data.text).not.toBe(arranged.data.text);
    expect(rewritten.height).toBe(arranged.height);
  });

  it('keeps the width and height a user gave a lane’s note, even as its text changes, and lays the lanes out round it', async () => {
    const setup = await layoutDaemon();
    const { me, impl } = await crewWithLanes(setup);
    const other = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other' });
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other review', role: 'reviewer', baseBranch: other.branch });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const first = (await me.connection.call('orchestrator.map', { token: me.token })).lanes[0]!.note!;
    const noteOf = async () => (await setup.client.call('item.list')).find((item) => `item:${item.id}` === first)!;
    // Dragged wider, and shorter than its slot, as the board saves it.
    await setup.client.call('item.update', { id: (await noteOf()).id, width: 420, height: 100, data: { userSized: true } });
    for (const layout of ['rows', 'columns', 'cards', 'rows'] as const) {
      await me.connection.call('orchestrator.arrange', { token: me.token, layout });
      expect(await noteOf(), layout).toMatchObject({ width: 420, height: 100 });
      const map = await me.connection.call('orchestrator.map', { token: me.token });
      expect([map.overlaps, map.offGrid], layout).toEqual([[], []]);
    }
    // Written anew by an arrange, or by its agent, it keeps the size.
    await me.connection.call('orchestrator.setStatus', { token: me.token, sessionId: impl.sessionId, summary: 'Fixing' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const long = Array.from({ length: 14 }, (_, index) => `- step ${index + 1} of the review is done`).join('\n');
    expect(await noteOf()).toMatchObject({ width: 420, height: 100 });
    await me.connection.call('orchestrator.editNote', { token: me.token, id: (await noteOf()).id, text: long });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    expect(await noteOf()).toMatchObject({ width: 420, height: 100, data: { text: long } });
  });

  it('arranges a zone that arranges itself again when a note is given a bigger size, so nothing overlaps', async () => {
    const setup = await layoutDaemon();
    const { me } = await crewWithLanes(setup);
    const other = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other' });
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other review', role: 'reviewer', baseBranch: other.branch });
    await me.connection.call('orchestrator.arrange', { token: me.token, auto: true });
    const first = (await me.connection.call('orchestrator.map', { token: me.token })).lanes[0]!.note!;
    const note = (await setup.client.call('item.list')).find((item) => `item:${item.id}` === first)!;
    await me.connection.call('orchestrator.editNote', { token: me.token, id: note.id, width: 900, height: 700 });
    const map = await me.connection.call('orchestrator.map', { token: me.token });
    expect([map.overlaps, map.offGrid]).toEqual([[], []]);
    expect((await setup.client.call('item.list')).find((item) => item.id === note.id)).toMatchObject({ width: 900, height: 700 });
  });

  it('refuses a size above the most a note can be, which would leave its zone unarrangeable', async () => {
    const setup = await layoutDaemon();
    const { me } = await crewWithLanes(setup);
    const added = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Digest' });
    await expect(me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, width: 1e9, height: 1e9 })).rejects.toThrow(/at most 1200x1440/);
    await expect(me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, width: 1200, height: 1441 })).rejects.toThrow(/at most 1200x1440/);
    expect(await me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, width: 1200, height: 1440 })).toMatchObject({ width: 1200, height: 1440 });
  });

  it('sizes an agent note it made when asked, and refuses a size below the least', async () => {
    const setup = await layoutDaemon();
    const { me } = await crewWithLanes(setup);
    const added = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Digest' });
    const edited = await me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, width: 380, height: 260 });
    expect(edited).toMatchObject({ width: 380, height: 260, data: { text: 'Digest', userSized: true } });
    await expect(me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, width: 380 })).rejects.toThrow(/width and the height together/);
    await expect(me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, width: 100, height: 50 })).rejects.toThrow(/at least 238x96/);
    // Its text rewritten, the size stays: it does not grow to its text.
    const long = Array.from({ length: 30 }, (_, index) => `- line ${index + 1}`).join('\n');
    expect(await me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, text: long })).toMatchObject({ width: 380, height: 260 });
  });

  it('gives an agent note a line budget when asked: it starts as tall as its lines, keeps it through a rewrite, and loses it to a size', async () => {
    const setup = await layoutDaemon();
    const { me } = await crewWithLanes(setup);
    const long = Array.from({ length: 20 }, (_, index) => `- line ${index + 1}`).join('\n');
    const whole = await me.connection.call('orchestrator.addNote', { token: me.token, text: long });
    const added = await me.connection.call('orchestrator.addNote', { token: me.token, text: long, lines: 3 });
    expect(added.data).toMatchObject({ lines: 3 });
    expect(added.height).toBeLessThan(whole.height);
    // Rewritten, it keeps its budget and its height.
    const rewritten = await me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, text: `${long}\n- one more` });
    expect(rewritten).toMatchObject({ height: added.height, data: { lines: 3 } });
    // A bigger budget makes it taller, and none (0) shows all its text.
    const six = await me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, lines: 6 });
    expect(six.height).toBeGreaterThan(added.height);
    const all = await me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, lines: 0 });
    expect(all.data.lines).toBeNull();
    expect(all.height).toBeGreaterThanOrEqual(whole.height);
    // A size is the user's kind of resize: it wins over a budget, which it clears.
    await me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, lines: 2 });
    const sized = await me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, width: 380, height: 260 });
    expect(sized).toMatchObject({ width: 380, height: 260, data: { userSized: true, lines: null } });
    // Sized by the user, a budget asked for later would never show, so it isn't kept.
    expect(await me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, lines: 4 })).toMatchObject({ width: 380, height: 260, data: { userSized: true, lines: null } });
  });

  it('refuses a line budget out of range, on anything but an agent note, or with a size', async () => {
    const setup = await layoutDaemon();
    const { me } = await crewWithLanes(setup);
    await expect(me.connection.call('orchestrator.addNote', { token: me.token, text: 'Digest', lines: 0 })).rejects.toThrow(/lines is a whole number from 1 to 40$/);
    await expect(me.connection.call('orchestrator.addNote', { token: me.token, text: 'Digest', lines: 41 })).rejects.toThrow(/from 1 to 40/);
    await expect(me.connection.call('orchestrator.addNote', { token: me.token, text: 'Digest', lines: 2.5 })).rejects.toThrow(/from 1 to 40/);
    await expect(me.connection.call('orchestrator.addNote', { token: me.token, text: 'Digest', kind: 'sticky', lines: 3 })).rejects.toThrow(/only for an agent note/);
    const added = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Digest' });
    await expect(me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, lines: -1 })).rejects.toThrow(/or 0 for none/);
    await expect(me.connection.call('orchestrator.editNote', { token: me.token, id: added.id, lines: 3, width: 380, height: 260 })).rejects.toThrow(/the size or the lines, not both/);
    const sticky = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Digest', kind: 'sticky' });
    await expect(me.connection.call('orchestrator.editNote', { token: me.token, id: sticky.id, lines: 3 })).rejects.toThrow(/only an agent note can be given lines/);
  });

  it('shrinks a lane’s note it kept taller once its text is written shorter, by its agent or by the user', async () => {
    const setup = await layoutDaemon();
    const { me } = await crewWithLanes(setup);
    const other = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other' });
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other review', role: 'reviewer', baseBranch: other.branch });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const first = (await me.connection.call('orchestrator.map', { token: me.token })).lanes[0]!.note!;
    const noteOf = async () => (await setup.client.call('item.list')).find((item) => `item:${item.id}` === first)!;
    const slot = (await noteOf()).height;
    const long = Array.from({ length: 14 }, (_, index) => `- step ${index + 1} of the review is done`).join('\n');
    const settled = async () => {
      await me.connection.call('orchestrator.arrange', { token: me.token });
      const map = await me.connection.call('orchestrator.map', { token: me.token });
      expect([map.overlaps, map.offGrid]).toEqual([[], []]);
      return (await noteOf()).height;
    };

    // Its agent writes it long, then short.
    await me.connection.call('orchestrator.editNote', { token: me.token, id: (await noteOf()).id, text: long });
    expect(await settled()).toBeGreaterThan(slot);
    await me.connection.call('orchestrator.editNote', { token: me.token, id: (await noteOf()).id, text: 'Done' });
    expect(await settled()).toBe(slot);

    // The user writes it long and the board grows it past what an arrange gives it, which the next arrange keeps; then
    // they write it short.
    await setup.client.call('item.update', { id: (await noteOf()).id, data: { text: long, editedByUser: true } });
    const arranged = await settled();
    await setup.client.call('item.update', { id: (await noteOf()).id, height: arranged + 40 });
    expect(await settled()).toBe(arranged + 40);
    await setup.client.call('item.update', { id: (await noteOf()).id, data: { text: 'Done', editedByUser: true } });
    expect(await settled()).toBe(slot);
  });

  it('arranging by itself, makes room for a lane’s note written longer, so nothing overlaps it', async () => {
    const setup = await layoutDaemon();
    const { me } = await crewWithLanes(setup);
    // A second lane like the first, so its note is under the first one's.
    const other = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other' });
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other review', role: 'reviewer', baseBranch: other.branch });
    await me.connection.call('orchestrator.arrange', { token: me.token, auto: true });
    const first = (await me.connection.call('orchestrator.map', { token: me.token })).lanes[0]!.note!;
    const note = (await setup.client.call('item.list')).find((item) => `item:${item.id}` === first)!;
    const longer = Array.from({ length: 10 }, (_, index) => `- step ${index + 1} of the review is done`).join('\n');
    const edited = await me.connection.call('orchestrator.editNote', { token: me.token, id: note.id, text: longer });
    expect(edited.height).toBe(agentNoteSize(longer, note.width, 0).height);
    expect(edited.height).toBeGreaterThan(AGENT_TILE_SIZE.height);
    const map = await me.connection.call('orchestrator.map', { token: me.token });
    expect([map.overlaps, map.offGrid]).toEqual([[], []]);
  });

  it('with auto off, arranges nothing by itself: not for a new agent, a note or a close', async () => {
    const setup = await layoutDaemon();
    const { me } = await crewWithLanes(setup);
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const other = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other' });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'spawn' });
    await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Waiting on design', near: { kind: 'agent', id: other.sessionId } });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'add-note' });
    await me.connection.call('orchestrator.close', { token: me.token, sessionId: other.sessionId });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'close' });
  });

  it('keeps nothing an arrange asked for when it is refused for growing its zone over another', async () => {
    const setup = await layoutDaemon();
    const { me } = await crewWithLanes(setup);
    await setup.client.call('zone.update', { id: setup.zone.id, x: 0, y: 0, width: 600, height: 600 });
    await setup.client.call('zone.update', { id: setup.other.id, x: 610, y: 0, width: 720, height: 480 });
    await expect(me.connection.call('orchestrator.arrange', { token: me.token, layout: 'cards', auto: true })).rejects.toThrow(/over other/);
    expect(await lastLine(setup.client)).toMatchObject({ action: 'arrange', outcome: 'refused' });
    expect((await me.connection.call('orchestrator.map', { token: me.token })).arrange).toEqual({ by: 'issue', layout: 'rows', auto: false });
  });
});

describe('groups an orchestrator makes', () => {
  it('makes one beside its zone, never on another, marked as its own, and changes the user’s and a repo’s zone as its own', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const group = await me.connection.call('orchestrator.addZone', { token: me.token, name: 'review', x: 100, y: 100 });
    expect(group).toMatchObject({ kind: 'unbound', name: 'review' });
    const zones = await setup.client.call('zone.list');
    for (const zone of zones.filter((each) => each.id !== group.id)) expect(overlapping(zone, group)).toBe(false);
    expect(await lastLine(setup.client)).toMatchObject({ action: 'add-zone', targetName: 'review', outcome: 'done' });

    const renamed = await me.connection.call('orchestrator.changeZone', { token: me.token, id: group.id, name: 'reviews', width: 800, height: 400 });
    expect(renamed).toMatchObject({ name: 'reviews', width: 800, height: 400 });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'change-zone', outcome: 'done' });

    // The user's group, and a zone bound to a repo, change as its own do.
    const users = await setup.client.call('zone.addUnbound', { name: 'the user’s', x: 0, y: 3000 });
    expect(await me.connection.call('orchestrator.changeZone', { token: me.token, id: users.id, name: 'mine now' })).toMatchObject({ name: 'mine now' });
    await me.connection.call('orchestrator.removeZone', { token: me.token, id: users.id });
    expect((await setup.client.call('zone.list')).some((zone) => zone.id === users.id)).toBe(false);
    const bound = setup.zone;
    expect(bound.kind).not.toBe('unbound');
    const resized = await me.connection.call('orchestrator.changeZone', { token: me.token, id: bound.id, name: 'repo', width: bound.width + 40, height: bound.height + 40 });
    expect(resized).toMatchObject({ id: bound.id, name: 'repo', width: bound.width + 40, height: bound.height + 40, kind: bound.kind, repoRoot: bound.repoRoot });

    await me.connection.call('orchestrator.removeZone', { token: me.token, id: group.id });
    expect((await setup.client.call('zone.list')).some((zone) => zone.id === group.id)).toBe(false);
    expect(await lastLine(setup.client)).toMatchObject({ action: 'remove-zone', targetName: 'reviews', outcome: 'done' });
  });

  it('removes a zone bound to a repo only as the user allows, its gate kept till then, its agents, worktrees, branches and folder left', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.other.id);
    const theirs = await userAgent(setup.client, setup.zone.id, 'theirs');
    await setup.client.call('zone.configure', { id: setup.zone.id, gateCommand: 'pnpm check:local' });
    const gated = { command: 'pnpm check:local' };
    expect(await setup.client.call('gate.status', { sessionId: theirs.sessionId })).toMatchObject(gated);

    const refused = me.connection.call('orchestrator.removeZone', { token: me.token, id: setup.zone.id });
    await expect(refused).rejects.toMatchObject({ code: BOARD_ERROR.outOfScope });
    await expect(refused).rejects.toThrow(/zone “web” holds its repo, the merge gate its pull requests wait on, which go with it for good: add --ask/);
    expect(await lastLine(setup.client)).toMatchObject({ action: 'remove-zone', outcome: 'refused' });

    const denied = me.connection.call('orchestrator.removeZone', { token: me.token, id: setup.zone.id, ask: true });
    const first = await removeAskOf(setup, me.agent.sessionId);
    expect(first).toMatchObject({ items: true, tiles: [{ sessionId: setup.zone.id, name: 'zone “web”, with its repo, the merge gate its pull requests wait on', held: null }] });
    await setup.client.call('removeAsk.decide', { sessionId: me.agent.sessionId, askId: first.id, allow: false });
    expect(await denied).toEqual({ outcome: 'denied', id: setup.zone.id, name: 'zone “web”', why: 'the user said no' });
    expect((await setup.client.call('zone.list')).some((zone) => zone.id === setup.zone.id)).toBe(true);
    expect(await setup.client.call('gate.status', { sessionId: theirs.sessionId })).toMatchObject(gated);

    const allowed = me.connection.call('orchestrator.removeZone', { token: me.token, id: setup.zone.id, ask: true });
    const second = await removeAskOf(setup, me.agent.sessionId);
    await setup.client.call('removeAsk.decide', { sessionId: me.agent.sessionId, askId: second.id, allow: true, include: [] });
    expect(await allowed).toEqual({ outcome: 'deleted', id: setup.zone.id, name: 'zone “web”', why: null });
    expect((await setup.client.call('zone.list')).some((zone) => zone.id === setup.zone.id)).toBe(false);
    expect(await lastLine(setup.client)).toMatchObject({ action: 'remove-zone', targetName: 'web', outcome: 'done' });
    const after = (await setup.client.call('agent.list')).find((agent) => agent.sessionId === theirs.sessionId);
    expect(after).toMatchObject({ zoneId: null, worktree: theirs.worktree, branch: theirs.branch });
    expect(existsSync(theirs.worktree)).toBe(true);
    expect(existsSync(setup.repo)).toBe(true);
    expect(git(setup.repo, 'branch', '--list', theirs.branch)).not.toBe('');
  });

  it('removes a group holding no setting of the user’s at once, and asks for one with a merge gate or its board tools off', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    for (const setting of [{ gateCommand: 'pnpm test' }, { boardMcp: false }]) {
      const group = await setup.client.call('zone.addUnbound', { name: 'set up', x: 0, y: 3000 });
      await setup.client.call('zone.configure', { id: group.id, ...setting });
      await expect(me.connection.call('orchestrator.removeZone', { token: me.token, id: group.id })).rejects.toThrow(/add --ask/);
      await setup.client.call('zone.dissolve', { id: group.id });
    }
    const plain = await setup.client.call('zone.addUnbound', { name: 'plain', x: 0, y: 3000 });
    expect(await me.connection.call('orchestrator.removeZone', { token: me.token, id: plain.id })).toMatchObject({ outcome: 'deleted' });
  });

  it('keeps a zone the user allowed removing when it took on a setting while the ask waited', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const group = await setup.client.call('zone.addUnbound', { name: 'set up', x: 0, y: 3000 });
    await setup.client.call('zone.configure', { id: group.id, boardMcp: false });
    const asked = me.connection.call('orchestrator.removeZone', { token: me.token, id: group.id, ask: true });
    const ask = await removeAskOf(setup, me.agent.sessionId);
    await setup.client.call('zone.configure', { id: group.id, gateCommand: 'pnpm test' });
    await setup.client.call('removeAsk.decide', { sessionId: me.agent.sessionId, askId: ask.id, allow: true, include: [] });
    expect(await asked).toMatchObject({ outcome: 'kept', why: "it holds the merge gate its pull requests wait on now, which the user wasn't asked about" });
    expect((await setup.client.call('zone.list')).some((zone) => zone.id === group.id)).toBe(true);
  });

  it('makes one where it is asked beside a folded zone, clear of its chip though inside the room it opens to', async () => {
    const setup = await layoutDaemon();
    // In the zone that stays unfolded: a fold would pause it.
    const me = await lead(setup, setup.other.id);
    await setup.client.call('zone.fold', { id: setup.zone.id });
    const wanted = { x: 0, y: FOLDED_ZONE_SIZE.height + 40 };
    const group = await me.connection.call('orchestrator.addZone', { token: me.token, name: 'review', ...wanted, width: 400, height: 300 });
    expect({ x: group.x, y: group.y }).toEqual(wanted);
    // Zones never overlap by the room each takes, the chip's, so the group stays one it can change and fill.
    expect(await me.connection.call('orchestrator.changeZone', { token: me.token, id: group.id, name: 'reviews' })).toMatchObject({ name: 'reviews' });
    const shape = await me.connection.call('orchestrator.addShape', { token: me.token, shape: 'rectangle', text: 'A', zoneId: group.id, at: { x: 40, y: 40 } });
    expect(shape.zoneId).toBe(group.id);
    // A folded group is measured by its chip too: it moves to just right of the other chip.
    await me.connection.call('orchestrator.changeZone', { token: me.token, id: group.id, x: 2000, y: 2000 });
    await setup.client.call('zone.fold', { id: group.id });
    const beside = { x: FOLDED_ZONE_SIZE.width + 40, y: 0 };
    expect(await me.connection.call('orchestrator.changeZone', { token: me.token, id: group.id, ...beside })).toMatchObject(beside);
  });

  it('puts a loose tile where it is asked beside a folded zone, and what an agent makes beside it, clear of the chip only', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.other.id);
    await setup.client.call('zone.fold', { id: setup.zone.id });
    const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    const at = { x: 0, y: FOLDED_ZONE_SIZE.height + 40 };
    await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: worker.sessionId }, zoneId: null, at });
    const moved = (await setup.client.call('agent.list')).find((agent) => agent.sessionId === worker.sessionId)!;
    expect({ zoneId: moved.zoneId, x: moved.position!.x, y: moved.position!.y }).toEqual({ zoneId: null, ...at });
    // A note it makes goes right beside its tile, inside the room the folded zone opens to.
    const call = daemonCall(setup.client);
    const spot = (await spotBesideAgent(call, worker.sessionId, AGENT_NOTE_SIZE))!;
    expect(spot.zoneId).toBeNull();
    expect(spot.y).toBe(at.y);
    expect(spot.x).toBeLessThan(setup.zone.width);
    // With no place asked, a loose shape takes the first free spot, closed up to the chip rather than past the zone's full width.
    const shape = await setup.client.call('orchestrator.addShape', { shape: 'rectangle', text: 'B', zoneId: null });
    expect(shape.x).toBeLessThan(setup.zone.width);
  });

  it('shrinks a group past its tiles only as the board does, moving the cut ones, and never onto another zone', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const group = await me.connection.call('orchestrator.addZone', { token: me.token, name: 'review', x: 0, y: 1000, width: 1000, height: 400 });
    const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    await me.connection.call('orchestrator.move', { token: me.token, target: { kind: 'agent', id: worker.sessionId }, zoneId: group.id, at: { x: 700, y: 44 } });
    await me.connection.call('orchestrator.changeZone', { token: me.token, id: group.id, width: 600 });
    const moved = (await setup.client.call('agent.list')).find((agent) => agent.sessionId === worker.sessionId)!;
    expect(moved.position!.x + AGENT_TILE_SIZE.width).toBeLessThanOrEqual(600);
    await expect(me.connection.call('orchestrator.changeZone', { token: me.token, id: group.id, width: 260, height: 160 })).rejects.toMatchObject({
      message: expect.stringMatching(/nowhere to go/),
    });
    await expect(me.connection.call('orchestrator.changeZone', { token: me.token, id: group.id, y: 0 })).rejects.toMatchObject({
      message: expect.stringMatching(/would cover web/),
    });
  });

  it("caps a group's name and size, and refuses control characters in it", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    for (const [fields, message] of [
      [{ name: 'x'.repeat(81) }, /at most 80 characters/],
      [{ name: 'evil\u001b[2J' }, /control character/],
      [{ name: 'nul\u0000' }, /control character/],
      [{ name: 'huge', width: 1e9 }, /at most 8000 px/],
    ] as const) {
      await expect(me.connection.call('orchestrator.addZone', { token: me.token, ...fields })).rejects.toMatchObject({ message: expect.stringMatching(message) });
    }
    const group = await me.connection.call('orchestrator.addZone', { token: me.token, name: 'ok', x: 1e12, y: -1e12 });
    expect(Math.abs(group.x)).toBeLessThanOrEqual(100_000 + 2000);
    await expect(me.connection.call('orchestrator.changeZone', { token: me.token, id: group.id, name: 'bell\u0007' })).rejects.toMatchObject({
      message: expect.stringMatching(/control character/),
    });
  });

  it("lets the user's side make and change any group, logged as you", async () => {
    const setup = await layoutDaemon();
    const users = await setup.client.call('orchestrator.addZone', { name: 'the user’s' });
    expect(await setup.client.call('orchestrator.changeZone', { id: users.id, name: 'still the user’s' })).toMatchObject({ name: 'still the user’s' });
    expect(await lastLine(setup.client)).toMatchObject({ orchestratorName: 'you', action: 'change-zone' });
  });
});

describe('notes an orchestrator makes', () => {
  it('puts an agent note beside a tile, clear of the rest, edits and removes only its own, logging each', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const note = await me.connection.call('orchestrator.addNote', {
      token: me.token,
      text: 'Waiting on **review**',
      near: { kind: 'agent', id: me.agent.sessionId },
      side: 'right',
    });
    // An agent's note is an agent note: badged with who wrote it, so not signed.
    expect(note).toMatchObject({
      kind: 'agent-note',
      zoneId: setup.zone.id,
      width: AGENT_NOTE_SIZE.width,
      data: {
        text: 'Waiting on **review**',
        agent: { sessionId: me.agent.sessionId, name: 'lead', harness: me.agent.harness, role: 'orchestrator' },
        writtenAt: expect.any(String),
        editedByUser: false,
      },
    });
    expectNoOverlap(await rectsIn(setup.client, setup.zone.id));
    expect(await lastLine(setup.client)).toMatchObject({ action: 'add-note', targetName: 'note “Waiting on **review**”', outcome: 'done' });

    // The user's edit marks it; the agent writing it again clears the mark.
    await setup.client.call('item.update', { id: note.id, data: { text: 'Waiting on you', editedByUser: true } });
    const edited = await me.connection.call('orchestrator.editNote', { token: me.token, id: note.id, text: 'Reviewed' });
    expect(edited.data).toMatchObject({ text: 'Reviewed', editedByUser: false });
    // An agent note has no colour: one asked for is ignored, so a caller that gives one still works.
    expect((await me.connection.call('orchestrator.editNote', { token: me.token, id: note.id, color: 'blue' })).data).toEqual(edited.data);
    // Written longer, it grows to show all its text; written shorter again, it keeps its size.
    const longer = Array.from({ length: 8 }, (_, index) => `- step ${index + 1} of the review is done`).join('\n');
    const grown = await me.connection.call('orchestrator.editNote', { token: me.token, id: note.id, text: longer });
    expect(grown.height).toBe(agentNoteSize(longer, grown.width).height);
    expect(grown.height).toBeGreaterThan(note.height);
    expect((await me.connection.call('orchestrator.editNote', { token: me.token, id: note.id, text: 'Reviewed' })).height).toBe(grown.height);
    const users: BoardItem = await setup.client.call('item.create', { kind: 'sticky', zoneId: setup.zone.id, x: 600, y: 400, ...STICKY_SIZE, data: { text: 'mine', color: '#fff3a3' } });
    // The user's sticky changes and goes as its own notes do.
    expect((await me.connection.call('orchestrator.editNote', { token: me.token, id: users.id, text: 'theirs, edited' })).data).toMatchObject({ text: expect.stringMatching(/^theirs, edited/) });
    await me.connection.call('orchestrator.removeNote', { token: me.token, id: users.id });
    await me.connection.call('orchestrator.removeNote', { token: me.token, id: note.id });
    expect(await setup.client.call('item.list')).toEqual([]);
    expect(await lastLine(setup.client)).toMatchObject({ action: 'remove-note', outcome: 'done' });
  });

  it("adds a note near a tile of an arranged cluster to that cluster's sticky, never in place of what it says", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const stickies = async () => (await setup.client.call('item.list')).filter((item) => item.kind === 'agent-note');
    const [sticky] = await stickies();
    const near = { kind: 'agent' as const, id: impl.sessionId };
    const note = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Fixing the menu', near });
    expect(note).toMatchObject({ id: sticky!.id, x: sticky!.x, y: sticky!.y, data: { text: expect.stringMatching(/^- \*\*impl\*\*: .+\nFixing the menu$/) } });
    expect(await stickies()).toHaveLength(1);
    await me.connection.call('orchestrator.arrange', { token: me.token });
    expect((await stickies())[0]!.data.text).toMatch(/\nFixing the menu$/);
    // What the user wrote there stays, the note after it.
    await setup.client.call('item.update', { id: sticky!.id, data: { text: 'blocked on design review' } });
    await me.connection.call('orchestrator.addNote', { token: me.token, text: 'tests green', near });
    expect((await stickies())[0]!.data.text).toBe('blocked on design review\ntests green');
  });

  it("makes the user's text near an arranged agent its own item, never adding it to the cluster's note", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const clusterNote = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    const near = { kind: 'agent' as const, id: impl.sessionId };
    const text = await setup.client.call('orchestrator.addNote', { text: 'Mine', kind: 'text', near, zoneId: setup.zone.id });
    expect(text).toMatchObject({ kind: 'text' });
    expect(text.id).not.toBe(clusterNote.id);
    expect((await setup.client.call('item.list')).find((item) => item.id === clusterNote.id)!.data.text).toBe(clusterNote.data.text);
  });

  it("puts a note near a tile of no cluster in the slot before it, moving the tile and its row along", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const [a, b] = [await me.connection.call('orchestrator.spawn', { token: me.token, name: 'a' }), await me.connection.call('orchestrator.spawn', { token: me.token, name: 'b' })];
    const place = (agent: Agent, column: number, row: number) => setup.client.call('agent.move', { sessionId: agent.sessionId, zoneId: setup.zone.id, ...gridPoint(column, row) });
    await place(me.agent, 0, 0);
    await place(a, 0, 1);
    await place(b, 1, 1);
    const note = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Waiting on review', near: { kind: 'agent', id: a.sessionId } });
    expect(note).toMatchObject({ kind: 'agent-note', ...gridPoint(0, 1), width: AGENT_TILE_SIZE.width, height: AGENT_TILE_SIZE.height });
    const rects = await rectsIn(setup.client, setup.zone.id);
    expect(rects.get('a')).toMatchObject(gridPoint(1, 1));
    expect(rects.get('b')).toMatchObject(gridPoint(2, 1));
    expectNoOverlap(rects);
  });

  /** A tile expanded in place. */
  const OPEN = { width: 960, height: 600 };

  it('appends the text, with the note below everything, when beside the tile would grow the zone over another', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const web = (await setup.client.call('zone.list')).find((zone) => zone.id === setup.zone.id)!;
    await setup.client.call('zone.update', { id: setup.other.id, x: web.x + web.width + 20, y: web.y, width: 600, height: 400 });
    await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: `agent:${worker.sessionId}`, ...OPEN }] });
    const note = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Waiting on review', near: { kind: 'agent', id: worker.sessionId } });
    expect(note.data.text).toContain('Waiting on review');
    const tile = { ...(await rectsIn(setup.client, setup.zone.id)).get('worker')!, ...OPEN };
    expect(clearOf(sizedFootprint(tile, tile), [{ x: note.x, y: note.y, width: note.width, height: note.height }])).toBe(true);
  });

  describe.each([{ auto: false }, { auto: true }])('a note near an agent, auto-arrange $auto', ({ auto }) => {
    /** A crew of the lead with the first worker expanded in place (or not), then the zone's map: what a note near it leaves. */
    async function noteNear(expanded: boolean, near: 'worker' | 'me', extra: object = {}) {
      const setup = await layoutDaemon();
      const me = await lead(setup, setup.zone.id);
      const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
      await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other' });
      const target = near === 'worker' ? worker : me.agent;
      // Expanded before the zone is laid out, so everything starts clear of it; the note is the only thing that could land on it.
      if (expanded) await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: `agent:${target.sessionId}`, ...OPEN }] });
      await me.connection.call('orchestrator.arrange', { token: me.token, ...(auto ? { auto: true } : {}) });
      const note = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Waiting on review', near: { kind: 'agent', id: target.sessionId }, ...extra });
      const rects = await rectsIn(setup.client, setup.zone.id);
      if (expanded) rects.set(target.name, { ...rects.get(target.name)!, ...OPEN });
      return { setup, me, note, rects, map: await me.connection.call('orchestrator.map', { token: me.token }) };
    }

    it.each([
      ['a compact tile', false, 'worker'],
      ['an expanded tile', true, 'worker'],
      ['the orchestrator\'s own expanded tile', true, 'me'],
    ] as const)('leaves the map clean beside %s, expanded before the arrange (coverage; the regressions are below)', async (_name, expanded, near) => {
      const { rects, map } = await noteNear(expanded, near);
      expectNoOverlap(rects);
      expect(map.overlaps).toEqual([]);
    });

    it.each(['worker', 'user'] as const)("keeps it off %s's tile, expanded after the zone was arranged, whatever the note's slot held", async (who) => {
      const setup = await layoutDaemon();
      const me = await lead(setup, setup.zone.id);
      const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
      const user = await userAgent(setup.client, setup.zone.id, 'user');
      // Where the user put it: an arrange works around the user's own tiles, never moving them.
      await setup.client.call('agent.move', { sessionId: user.sessionId, zoneId: setup.zone.id, ...gridPoint(0, 3) });
      await me.connection.call('orchestrator.arrange', { token: me.token, ...(auto ? { auto: true } : {}) });
      const target = who === 'user' ? user : worker;
      await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: `agent:${target.sessionId}`, ...OPEN }] });
      const note = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Waiting on review', near: { kind: 'agent', id: target.sessionId } });
      const rects = await rectsIn(setup.client, setup.zone.id);
      rects.set(target.name, { ...rects.get(target.name)!, ...OPEN });
      const tile = rects.get(target.name)!;
      const placed = (await setup.client.call('item.list')).find((item) => item.id === note.id)!;
      // The expansion itself is drawn pushing its neighbours aside; what the note did is not to sit under it.
      expect(clearOf(sizedFootprint(tile, tile), [{ x: placed.x, y: placed.y, width: placed.width, height: placed.height }])).toBe(true);
      if (auto) expectNoOverlap(rects);
    });

    it("keeps an appended cluster note where it is when no tile is in its way, even as it grows", async () => {
      const setup = await layoutDaemon();
      const me = await lead(setup, setup.zone.id);
      const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
      await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other' });
      await me.connection.call('orchestrator.arrange', { token: me.token, ...(auto ? { auto: true } : {}) });
      const sticky = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note' && item.data.members !== undefined && String(item.data.text).includes('worker'))!;
      const near = { kind: 'agent' as const, id: worker.sessionId };
      for (let line = 0; line < 12; line++) await me.connection.call('orchestrator.addNote', { token: me.token, text: `line ${line} of what the worker is doing`, near });
      const now = (await setup.client.call('item.list')).find((item) => item.id === sticky.id)!;
      expect([now.x, now.y]).toEqual([sticky.x, sticky.y]);
    });

    it('puts it beside an expanded tile on the side asked, never on it', async () => {
      const { note, rects, map } = await noteNear(true, 'worker', { side: 'right' });
      const tile = rects.get('worker')!;
      expect(note.x).toBeGreaterThanOrEqual(tile.x + tile.width);
      expectNoOverlap(rects);
      expect(map.overlaps).toEqual([]);
    });
  });

  it('puts a note at the grid cell nearest --at, moving what is there aside', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    await setup.client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: setup.zone.id, ...gridPoint(1, 0) });
    const note = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'here', at: { x: gridPoint(1, 0).x - 50, y: gridPoint(1, 0).y + 30 } });
    expect(note).toMatchObject(gridPoint(1, 0));
    expect((await rectsIn(setup.client, setup.zone.id)).get('lead')!.x).toBeGreaterThan(note.x + note.width);
    expectNoOverlap(await rectsIn(setup.client, setup.zone.id));
  });

  it("makes an agent note when an agent gives no kind, a signed sticky when it asks for one, and a plain sticky on the user's side", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    expect(await me.connection.call('orchestrator.addNote', { token: me.token, text: 'mine' })).toMatchObject({ kind: 'agent-note' });
    expect(await me.connection.call('orchestrator.addNote', { token: me.token, text: 'mine', kind: 'sticky', color: 'green' })).toMatchObject({
      kind: 'sticky',
      data: { text: expect.stringMatching(/^mine\n\n🤖 lead · \d\d:\d\d$/), color: '#b2f2bb' },
    });
    const coloured = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'x', color: 'green' });
    expect(coloured.kind).toBe('agent-note');
    expect(coloured.data).not.toHaveProperty('color');
    const users = await setup.client.call('orchestrator.addNote', { text: 'Yours', color: 'green', zoneId: setup.zone.id });
    expect(users).toMatchObject({ kind: 'sticky', data: { text: 'Yours', color: '#b2f2bb' } });
  });

  it('refuses control characters in a note but tabs and line breaks, and text over the limit', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    expect(await me.connection.call('orchestrator.addNote', { token: me.token, text: 'a\tb\nc' })).toMatchObject({ kind: 'agent-note' });
    await expect(me.connection.call('orchestrator.addNote', { token: me.token, text: 'ring\u0007' })).rejects.toMatchObject({ message: expect.stringMatching(/no other control character/) });
    await expect(me.connection.call('orchestrator.addNote', { token: me.token, text: 'x'.repeat(20_001) })).rejects.toMatchObject({
      message: expect.stringMatching(/at most 20000 characters/),
    });
    // The log keeps a short quote of what was asked, not the whole text.
    expect((await lastLine(setup.client)).detail.length).toBeLessThan(60);
  });

  it('makes text too, in its zone by default, or in another zone it names', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const text = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Sprint 3', kind: 'text' });
    expect(text).toMatchObject({ kind: 'text', zoneId: setup.zone.id, data: { text: expect.stringMatching(/^Sprint 3\n\n🤖 lead/), wrap: true } });
    expect(await me.connection.call('orchestrator.addNote', { token: me.token, text: 'there', zoneId: setup.other.id })).toMatchObject({ zoneId: setup.other.id });
    await expect(me.connection.call('orchestrator.addNote', { token: me.token, text: 'x', kind: 'text', color: 'plaid' })).rejects.toMatchObject({
      message: expect.stringMatching(/#rrggbb or one of/),
    });
    // Any theme colour by name, stored as its light colour, which the board draws as the theme's.
    const teal = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Teal', kind: 'text', color: 'Teal' });
    expect(teal.data).toMatchObject({ color: '#087f5b', colorSlot: 'teal' });
    // A colour set writes over the slot the user picked: by name, the slot; as #rrggbb, fixed, though it is a slot's.
    await setup.client.call('item.update', { id: teal.id, data: { color: '#3b5bdb', colorSlot: 'blue' } });
    expect((await me.connection.call('orchestrator.editNote', { token: me.token, id: teal.id, color: 'red' })).data).toMatchObject({ color: '#c92a2a', colorSlot: 'red' });
    expect((await me.connection.call('orchestrator.editNote', { token: me.token, id: teal.id, color: '#3B5BDB' })).data).toMatchObject({ color: '#3b5bdb', colorSlot: null });
    expect((await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Ink', kind: 'text' })).data).toMatchObject({ colorSlot: 'ink' });
  });
});

describe('the layout tools and commands', () => {
  it('draws a class diagram with the shape and connector tools, and reads it back with board', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const mcp = await mcpFor(setup, me.token);

    const order = await mcp.callTool('add_shape', { shape: 'class', text: 'Order', attributes: ['+ id: UUID'], methods: ['+ total(): Money'] });
    expect(order).toMatchObject({ text: expect.stringMatching(/^Added item:\S+ {2}shape class {2}"Order" {2}\(1 attribute, 1 method\)/), isError: false });
    const orderRef = /item:\w+/.exec(order.text)![0];
    const line = await mcp.callTool('add_shape', { shape: 'class', text: 'LineItem', methods: '+ subtotal(): Money\n+ qty(): int', near: orderRef, side: 'right' });
    expect(line).toMatchObject({ text: expect.stringContaining('(0 attributes, 2 methods)'), isError: false });
    const lineRef = /item:\w+/.exec(line.text)![0];
    expect(await mcp.callTool('add_shape', { shape: 'class', text: 'X', methods: [1] })).toMatchObject({ text: expect.stringContaining('methods must be an array of strings'), isError: true });

    const joined = await mcp.callTool('connect', { from: orderRef, to: lineRef, relation: 'composition', to_label: '1..*' });
    expect(joined).toMatchObject({ text: expect.stringMatching(/^Connected connector:\w+ {2}item:\w+ "Order" → item:\w+ "LineItem" {2}composition {2}\(to "1\.\.\*"\)/), isError: false });
    const connectorRef = /connector:\w+/.exec(joined.text)![0];
    expect(await mcp.callTool('edit_connector', { connector: connectorRef, from_label: '1' })).toMatchObject({ text: expect.stringContaining('(from "1", to "1..*")'), isError: false });
    expect((await mcp.callTool('board', {})).text).toContain(`${connectorRef}  ${orderRef} "Order" → ${lineRef} "LineItem"  composition`);
    // Its hints name the tools, not the commands.
    const summary = (await mcp.callTool('map', {})).text;
    expect(summary).toMatch(/\ndiagram {2}\(2 shapes, 1 connector; members with sections: true\)/);
    expect(summary.slice(summary.indexOf('\ndiagram'))).not.toContain('agent-board');
    // MCP has no `show`: the map is the diagram's whole read, a class's members and all.
    expect((await mcp.callTool('map', { sections: true })).text).toMatch(/\ndiagram {2}\(2 shapes.*"LineItem".*\n {4}── methods\n {4}\+ subtotal\(\): Money\n {4}\+ qty\(\): int\n/s);
    expect(await mcp.callTool('edit_shape', { item: lineRef, text: 'Line' })).toMatchObject({ text: expect.stringContaining('"Line"'), isError: false });
    expect(await mcp.callTool('remove_connector', { connector: connectorRef })).toMatchObject({ isError: false });
  });

  it('moves, arranges and makes notes over the MCP tools, and groups over the CLI, as the orchestrator', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    const mcp = await mcpFor(setup, me.token);

    expect(await mcp.callTool('arrange', {})).toMatchObject({ isError: false, text: expect.stringMatching(/^Arranged zone:\S+ web/) });
    // auto as a model may send it: "true" turns it on, an unknown word is refused, never read as off.
    expect(await mcp.callTool('arrange', { auto: 'true' })).toMatchObject({ isError: false, text: expect.stringContaining('auto-arrange on') });
    expect(await mcp.callTool('arrange', { auto: 'maybe' })).toMatchObject({ isError: true, text: expect.stringContaining('auto must be true or false') });
    // So are once and all: a word or a number is refused, never read as no.
    expect(await mcp.callTool('arrange', { placements: { notes: 'top' }, once: 'yes' })).toMatchObject({ isError: true, text: expect.stringContaining('once must be true or false') });
    expect(await mcp.callTool('arrange', { all: 1 })).toMatchObject({ isError: true, text: expect.stringContaining('all must be true or false') });
    expect(await mcp.callTool('arrange', { once: true })).toMatchObject({ isError: true, text: expect.stringContaining('`once` is for `placements`') });
    expect(await mcp.callTool('map', {})).toMatchObject({ isError: false, text: expect.stringContaining('auto-arrange on') });
    expect(await mcp.callTool('arrange', { auto: false })).toMatchObject({ isError: false, text: expect.stringContaining('auto-arrange off') });
    expect(await mcp.callTool('move', { tile: 'worker', near: 'me', side: 'right' })).toMatchObject({
      isError: false,
      text: expect.stringMatching(/^Moved agent:\S+ worker \(in zone:\S+ web\) at \d+,\d+\.$/),
    });
    const added = await mcp.callTool('add_note', { text: 'Ship it', near: 'worker' });
    // The worker is in a cluster since the arrange: the note is added to its sticky.
    expect(added).toMatchObject({ isError: false, text: expect.stringMatching(/agent-note {2}".*Ship it"/) });
    const sticky = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    expect(await mcp.callTool('edit_note', { note: `item:${sticky.id}`, text: 'Shipping' })).toMatchObject({ isError: false });
    // Beside it, out of its cluster's slot, it is an agent note: a colour, which it hasn't, is ignored with a warning.
    const beside = await mcp.callTool('add_note', { text: 'Ship it', near: 'worker', side: 'below', color: 'green' });
    expect(beside).toMatchObject({ isError: false, text: expect.stringContaining('agent-note  "Ship it"  by ') });
    expect(beside.text).toContain('an agent note has no colour, so the colour was ignored');
    const note = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    expect(await mcp.callTool('edit_note', { note: `item:${note.id}`, text: 'Shipped' })).toMatchObject({ isError: false });
    expect(await mcp.callTool('edit_note', { note: `item:${note.id}`, color: 'blue' })).toMatchObject({
      isError: false,
      text: expect.stringContaining('an agent note has no colour, so the colour was ignored'),
    });
    // Sized as `note edit --size` does: kept by the daemon as the user's size; a malformed, too small or too big one is refused.
    expect(await mcp.callTool('edit_note', { note: `item:${note.id}`, size: '400x300' })).toMatchObject({ isError: false });
    expect((await setup.client.call('item.list')).find((item) => item.id === note.id)).toMatchObject({ width: 400, height: 300, data: { text: 'Shipped', userSized: true } });
    // Its size is the user's now: a line budget asked for after would never show, so it is ignored with a warning.
    expect(await mcp.callTool('edit_note', { note: `item:${note.id}`, lines: 3 })).toMatchObject({
      isError: false,
      text: expect.stringContaining('their size wins over a line budget, so the budget was ignored'),
    });
    expect((await setup.client.call('item.list')).find((item) => item.id === note.id)!.data.lines ?? null).toBeNull();
    expect(await mcp.callTool('edit_note', { note: `item:${note.id}`, size: 'big' })).toMatchObject({ isError: true, text: expect.stringContaining('`size` is <width>x<height>') });
    expect(await mcp.callTool('edit_note', { note: `item:${note.id}`, size: '100x50' })).toMatchObject({ isError: true, text: expect.stringContaining('at least 238x96') });
    expect(await mcp.callTool('edit_note', { note: `item:${note.id}`, size: '9000x9000' })).toMatchObject({ isError: true, text: expect.stringContaining('at most 1200x1440') });
    expect((await setup.client.call('item.list')).find((item) => item.id === note.id)).toMatchObject({ width: 400, height: 300 });
    // A line budget, as `note edit --lines` gives it: 0 takes it away, and the user-sized note keeps its size.
    expect(await mcp.callTool('edit_note', { note: `item:${note.id}`, lines: 0 })).toMatchObject({ isError: false });
    expect((await setup.client.call('item.list')).find((item) => item.id === note.id)).toMatchObject({ width: 400, height: 300 });
    expect((await setup.client.call('item.list')).find((item) => item.id === note.id)).toMatchObject({ data: { lines: null } });
    expect(await mcp.callTool('edit_note', { note: `item:${note.id}`, lines: 41 })).toMatchObject({ isError: true, text: expect.stringContaining('from 1 to 40') });
    expect(await mcp.callTool('edit_note', { note: `item:${note.id}`, lines: '3' })).toMatchObject({ isError: true, text: expect.stringContaining('lines must be a whole number') });
    expect(await mcp.callTool('edit_note', { note: `item:${note.id}`, lines: 2, size: '400x300' })).toMatchObject({ isError: true, text: expect.stringContaining('not both') });
    const budgeted = await mcp.callTool('add_note', { text: 'Budgeted', lines: 4 });
    expect(budgeted).toMatchObject({ isError: false });
    expect((await setup.client.call('item.list')).find((item) => item.kind === 'agent-note' && item.data.text === 'Budgeted')).toMatchObject({ data: { lines: 4 } });
    // Passed to the worker, which holds it from then on.
    const budgetedNote = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note' && item.data.text === 'Budgeted')!;
    expect(await mcp.callTool('pass_note', { note: `item:${budgetedNote.id}`, to: 'worker' })).toMatchObject({
      isError: false,
      text: expect.stringMatching(/^Passed item:\S+ to agent:\S+ worker: it goes off the board with worker now\.$/),
    });
    expect(await mcp.callTool('pass_note', { note: `item:${budgetedNote.id}`, to: 'worker' })).toMatchObject({ isError: true, text: expect.stringContaining('worker holds it already') });
    expect(await mcp.callTool('remove_note', { note: `item:${note.id}` })).toMatchObject({ isError: false, text: expect.stringMatching(/^Removed item:/) });
    expect(await mcp.callTool('move', { tile: 'worker', to: 'other' })).toMatchObject({ isError: false, text: expect.stringMatching(/^Moved agent:\w+ worker \(in zone:\w+ other\)/) });
  });
});

describe('arranging a unit of work with a ticket and a pull request', () => {
  it('labels it by the ticket in its branch and makes no PR card, removing the one an earlier arrange made', async () => {
    const github = createFakeGitHub();
    onTestFinished(github.dispose);
    const setup = await layoutDaemon({ gh: github.gh });
    const me = await lead(setup, setup.zone.id);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'menu', role: 'custom', branch: 'acme-199-menu-scroll' });
    const review = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'review', role: 'reviewer', baseBranch: impl.branch, edges: 'manual' });
    // Asked for an edge each way, the pair has a rail between them; arrange pairs them by the branch either way.
    const url = 'https://github.com/acme/app/pull/41';
    github.setState({
      ...FAKE_GITHUB_STATE,
      pullRequests: [{ repo: 'acme/app', number: 41, title: 'Menu scroll', headRefName: impl.branch, state: 'OPEN', isDraft: false, statusCheckRollup: [] }],
    });
    await setup.recorder.waitFor(
      (event: DaemonEvent): event is AgentUpdatedEvent => event.type === 'agent.updated' && event.agent.sessionId === impl.sessionId && event.agent.pullRequests.length > 0,
    );
    // As an arrange before they stopped made it: the cluster's PR card, made by the lead.
    const old = await setup.client.call('item.create', { kind: 'link', zoneId: setup.zone.id, x: 900, y: 400, width: 240, height: 96, data: { url, arrange: 'issue:ACME-199#pr' } });
    markMadeBy(setup, old.id, me.agent.sessionId);
    // And one the user made, which is theirs to keep.
    const users = await setup.client.call('item.create', { kind: 'link', zoneId: setup.zone.id, x: 900, y: 40, width: 240, height: 96, data: { url } });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const parts = async () => (await setup.client.call('item.list')).filter((item) => typeof item.data.arrange === 'string');
    const made = await parts();
    expect(made.map((item) => [item.kind, item.data.arrange]).sort()).toEqual([
      ['agent-note', 'issue:ACME-199#note'],
      ['text', 'issue:ACME-199#label'],
    ]);
    expect(made.find((item) => item.data.arrange === 'issue:ACME-199#label')?.data.text).toBe('ACME-199');
    expect(made.find((item) => item.kind === 'agent-note')?.data.text).toContain('PR #41 Menu scroll');
    expect((await setup.client.call('item.list')).map((item) => item.id)).toContain(users.id);
    const rects = await rectsIn(setup.client, setup.zone.id);
    const [implAt, reviewAt] = [rects.get('menu')!, rects.get('review')!];
    // Linked both ways, a rail's room between them, its token and label clear of both.
    expect(reviewAt.y).toBe(implAt.y);
    expect(reviewAt.x - (implAt.x + AGENT_TILE_SIZE.width)).toBeGreaterThanOrEqual(RAIL_GAP);
    expectNoOverlap(rects);
    expect(review.reviews?.branch).toBe(impl.branch);

    // Arranged again, any way, it makes no PR card: by issue it leaves the label and note as they are, by role it
    // draws no lanes and so has neither, and back by issue it makes them again.
    const ids = made.map((item) => item.id).sort();
    await me.connection.call('orchestrator.arrange', { token: me.token, by: 'issue' });
    expect((await parts()).map((item) => item.id).sort()).toEqual(ids);
    await me.connection.call('orchestrator.arrange', { token: me.token, by: 'role' });
    expect(await parts()).toEqual([]);
    await me.connection.call('orchestrator.arrange', { token: me.token, by: 'issue' });
    expect((await parts()).map((item) => [item.kind, item.data.arrange]).sort()).toEqual([
      ['agent-note', 'issue:ACME-199#note'],
      ['text', 'issue:ACME-199#label'],
    ]);
    expect((await setup.client.call('item.list')).filter((item) => item.kind === 'link').map((item) => item.id)).toEqual([users.id]);
  });
});

describe('arranging the agents an agent started', () => {
  it("works around the user's own implementer, never moving it, and lanes the helper it started apart from the lead's own crew", async () => {
    const setup = await layoutDaemon();
    const fix = await lead(setup, setup.zone.id, 'fix', 'implementer');
    await setup.client.call('agent.move', { sessionId: fix.agent.sessionId, zoneId: setup.zone.id, ...gridPoint(0, 0) });
    await fix.connection.call('orchestrator.spawn', { token: fix.token, name: 'helper', role: 'implementer' });
    const me = await lead(setup, setup.zone.id, 'arranger');
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'menu', role: 'implementer', branch: 'acme-199-menu-scroll' });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const rects = await rectsIn(setup.client, setup.zone.id);
    const [fixAt, helperAt, menuAt] = [rects.get('fix')!, rects.get('helper')!, rects.get('menu')!];
    expect(fixAt).toMatchObject(gridPoint(0, 0));
    expect(helperAt.y).not.toBe(menuAt.y);
    expectNoOverlap(rects);
  });
});

function overlapping(a: Zone, b: Zone): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

describe('a clock and a tile never cover each other', () => {
  /** The tiles of `zoneId` (with the room above them for their characters) and its clocks, each named. */
  async function tilesAndClocks(client: DaemonClient, zoneId: string): Promise<Map<string, Rect>> {
    const [agents, items] = await Promise.all([client.call('agent.list'), client.call('item.list')]);
    const rects = new Map<string, Rect>();
    for (const agent of agents) if (agent.zoneId === zoneId && agent.position !== null) rects.set(agent.name, sizedFootprint(agent.position, AGENT_TILE_SIZE));
    for (const item of items) if (item.zoneId === zoneId && item.kind === 'clock') rects.set(`clock ${String(item.data.prompt)}`, { x: item.x, y: item.y, width: item.width, height: item.height });
    return rects;
  }
  /** A tile the user started in `zoneId`, saved at grid slot `column`. */
  const tileAt = (client: DaemonClient, zoneId: string, name: string, column: number) => client.call('agent.spawn', { zoneId, name, position: gridPoint(column, 0), ...SIZE });
  const expectNothingCovered = (rects: Map<string, Rect>) => {
    const all = [...rects];
    expect(all.flatMap(([name, rect], index) => all.slice(index + 1).filter(([, other]) => rectsOverlap(rect, other)).map(([other]) => `${name} / ${other}`))).toEqual([]);
  };

  it("puts a zone's clock clear of the tiles at the zone's top-left", async () => {
    const setup = await layoutDaemon();
    await tileAt(setup.client, setup.zone.id, 'first', 0);
    await tileAt(setup.client, setup.zone.id, 'second', 1);
    const me = await lead(setup, setup.other.id);
    await me.connection.call('orchestrator.addClock', { token: me.token, zoneId: setup.zone.id, data: { cron: '*/30 * * * *', does: 'fresh', prompt: 'Sweep' } });
    await me.connection.call('orchestrator.addClock', { token: me.token, zoneId: setup.zone.id, data: { cron: '0 18 * * 1-5', does: 'fresh', prompt: 'Report' } });
    expectNothingCovered(await tilesAndClocks(setup.client, setup.zone.id));
  });

  it("puts a clock beside its agent's tile clear of the tiles on its left and, with no room there, on its right", async () => {
    const setup = await layoutDaemon();
    const first = await tileAt(setup.client, setup.zone.id, 'first', 0);
    await tileAt(setup.client, setup.zone.id, 'second', 1);
    const third = await tileAt(setup.client, setup.zone.id, 'third', 2);
    await setup.client.call('clock.add', { place: { beside: third.sessionId }, data: { cron: '*/30 * * * *', prompt: 'Check in' } });
    await setup.client.call('clock.add', { place: { beside: first.sessionId }, data: { cron: '0 18 * * 1-5', prompt: 'Report' } });
    expectNothingCovered(await tilesAndClocks(setup.client, setup.zone.id));
  });

  it('puts clocks added at the same moment, and a tile started with them, each in a spot of its own', async () => {
    const setup = await layoutDaemon();
    const first = await tileAt(setup.client, setup.zone.id, 'first', 0);
    const me = await lead(setup, setup.other.id);
    const zoneClock = (prompt: string) => me.connection.call('orchestrator.addClock', { token: me.token, zoneId: setup.zone.id, data: { cron: '@hourly', does: 'fresh', prompt } });
    const besideClock = (prompt: string) => setup.client.call('clock.add', { place: { beside: first.sessionId }, data: { cron: '@hourly', prompt } });
    await Promise.all([zoneClock('A'), zoneClock('B'), zoneClock('C'), besideClock('D'), besideClock('E'), me.connection.call('orchestrator.spawn', { token: me.token, zoneId: setup.zone.id, name: 'started' })]);
    expectNothingCovered(await tilesAndClocks(setup.client, setup.zone.id));
  });

  it('puts a new tile clear of a clock on the free slot it would take', async () => {
    const setup = await layoutDaemon();
    await setup.client.call('clock.add', { place: { zoneId: setup.zone.id, ...gridPoint(0, 0) }, data: { cron: '*/30 * * * *', prompt: 'Check in' } });
    await userAgent(setup.client, setup.zone.id, 'first');
    await userAgent(setup.client, setup.zone.id, 'second');
    expectNothingCovered(await tilesAndClocks(setup.client, setup.zone.id));
  });
});

describe('orchestrator.addClock and removeClock', () => {
  it("puts a clock on the board, marked as its own: messaging a worker beside its tile, or starting fresh agents in any zone, or messaging one the user started; messaging one that is gone is refused, and logged", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    const elsewhere = await userAgent(setup.client, setup.other.id, 'elsewhere');

    const messaging = await me.connection.call('orchestrator.addClock', { token: me.token, data: { cron: '@hourly', agent: worker.sessionId, prompt: 'Report in' } });
    expect(messaging).toMatchObject({ kind: 'clock', zoneId: setup.zone.id, data: { does: 'message', agent: worker.sessionId } });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'add-clock', outcome: 'done', targetName: 'clock Every hour', detail: 'Every hour, messaging worker' });
    const fresh = await me.connection.call('orchestrator.addClock', { token: me.token, data: { cron: '@daily', does: 'fresh', prompt: 'Sweep' } });
    expect(fresh).toMatchObject({ zoneId: setup.zone.id, data: { does: 'fresh', agent: null } });

    const away = await me.connection.call('orchestrator.addClock', { token: me.token, zoneId: setup.other.id, data: { cron: '@daily', does: 'fresh', prompt: 'Go' } });
    expect(away).toMatchObject({ zoneId: setup.other.id, data: { does: 'fresh', agent: null } });

    const theirs = await me.connection.call('orchestrator.addClock', { token: me.token, data: { cron: '@daily', agent: elsewhere.sessionId, prompt: 'Go' } });
    expect(theirs).toMatchObject({ data: { does: 'message', agent: elsewhere.sessionId } });
    await setup.client.call('agent.delete', { sessionId: elsewhere.sessionId, force: true });
    await expect(me.connection.call('orchestrator.addClock', { token: me.token, data: { cron: '@daily', agent: elsewhere.sessionId, prompt: 'Go' } })).rejects.toThrow();
    expect(await lastLine(setup.client)).toMatchObject({ action: 'add-clock', outcome: 'refused' });

    // Its own goes; the user's stays.
    const users = await setup.client.call('clock.add', { place: { zoneId: setup.zone.id, x: 0, y: 900 }, data: { prompt: 'Mine' } });
    await expect(me.connection.call('orchestrator.removeClock', { token: me.token, id: users.id })).rejects.toMatchObject({ code: BOARD_ERROR.outOfScope });
    await me.connection.call('orchestrator.removeClock', { token: me.token, id: fresh.id });
    await me.connection.call('orchestrator.removeClock', { token: me.token, id: away.id });
    expect((await setup.client.call('item.list')).filter((item) => item.kind === 'clock').map((item) => item.id).sort()).toEqual([messaging.id, theirs.id, users.id].sort());
  });

  it("starts a clock from a template: one that starts its own agent goes in the caller's zone; one that messages an agent needs it named", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    await setup.client.call('clockTemplate.save', { name: 'Slack watch', data: { cron: '*/30 9-17 * * 1-5', prompt: 'Check Slack', hibernate: true, startsAgent: true } });
    await setup.client.call('clockTemplate.save', { name: 'Report', data: { cron: '@hourly', prompt: 'Report in' } });

    const watch = await me.connection.call('orchestrator.addClock', { token: me.token, data: {}, template: 'slack watch' });
    expect(watch).toMatchObject({ kind: 'clock', zoneId: setup.zone.id, data: { cron: '*/30 9-17 * * 1-5', prompt: 'Check Slack', does: 'message', hibernate: true, startsAgent: true, agent: null } });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'add-clock', outcome: 'done', detail: expect.stringContaining(`starting its agent in ${setup.zone.name}`) });

    await expect(me.connection.call('orchestrator.addClock', { token: me.token, data: {}, template: 'Report' })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: 'give the agent the clock messages',
    });
    const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    const report = await me.connection.call('orchestrator.addClock', { token: me.token, data: { agent: worker.sessionId }, template: 'Report' });
    expect(report.data).toMatchObject({ cron: '@hourly', prompt: 'Report in', does: 'message', agent: worker.sessionId });
  });
});

describe('orchestrators drawing a diagram', () => {
  it('draws a class sized for its sections, marked as its own, and changes any shape, whoever drew it', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const order = await me.connection.call('orchestrator.addShape', {
      token: me.token,
      shape: 'class',
      text: 'Order',
      attributes: '+ id: UUID\n+ placedAt: Date',
      methods: '+ total(): Money',
      fill: 'blue',
    });
    expect(order).toMatchObject({ kind: 'shape', zoneId: setup.zone.id, data: { shape: 'class', text: 'Order', methods: '+ total(): Money', fill: '#d0ebff', fillSlot: 'blue', mono: true } });
    expect(order.height).toBeGreaterThan(160);
    expect(await lastLine(setup.client)).toMatchObject({ orchestratorId: me.agent.sessionId, action: 'add-shape', targetName: 'shape “Order”', outcome: 'done' });
    expectNoOverlap(await rectsIn(setup.client, setup.zone.id));

    const edited = await me.connection.call('orchestrator.editShape', { token: me.token, id: order.id, methods: '+ total(): Money\n+ cancel(): void' });
    expect(edited.data).toMatchObject({ text: 'Order', methods: '+ total(): Money\n+ cancel(): void' });
    const users = await setup.client.call('orchestrator.addShape', { shape: 'rectangle', text: 'Theirs', zoneId: setup.zone.id });
    expect((await me.connection.call('orchestrator.editShape', { token: me.token, id: users.id, text: 'Mine' })).data).toMatchObject({ text: 'Mine' });
    await expect(me.connection.call('orchestrator.editShape', { token: me.token, id: order.id, shape: 'blob' as never })).rejects.toMatchObject({ message: expect.stringMatching(/shape must be one of/) });
    await expect(me.connection.call('orchestrator.addShape', { token: me.token, shape: 'rectangle', text: 'Cart', methods: 'x' })).rejects.toMatchObject({
      message: expect.stringMatching(/a rectangle has no methods/),
    });
    await expect(me.connection.call('orchestrator.addShape', { token: me.token, shape: 'class', text: 'X', fill: 'tartan' })).rejects.toMatchObject({ message: expect.stringMatching(/fill is none, #rrggbb/) });
    const far = await me.connection.call('orchestrator.addShape', { token: me.token, shape: 'class', text: 'Far', zoneId: setup.other.id });
    expect(far.zoneId).toBe(setup.other.id);
    await me.connection.call('orchestrator.removeShape', { token: me.token, id: far.id });
    // Made a class, a rectangle takes a class's mono.
    const plain = await me.connection.call('orchestrator.addShape', { token: me.token, shape: 'rectangle', text: 'Cart' });
    expect(plain.data).toMatchObject({ mono: false, fill: '#ffffff', fillSlot: 'tile', strokeSlot: 'accent' });
    expect((await me.connection.call('orchestrator.editShape', { token: me.token, id: plain.id, fill: '#d0ebff' })).data).toMatchObject({ fill: '#d0ebff', fillSlot: null });
    expect((await me.connection.call('orchestrator.editShape', { token: me.token, id: plain.id, fill: 'none' })).data).toMatchObject({ fill: null, fillSlot: null });
    expect((await me.connection.call('orchestrator.editShape', { token: me.token, id: plain.id, shape: 'class', attributes: 'items: Item[]' })).data).toMatchObject({ shape: 'class', mono: true });
    // Removed as shapes, the user's too, never by the note commands.
    await me.connection.call('orchestrator.removeShape', { token: me.token, id: users.id });
    await expect(me.connection.call('orchestrator.removeNote', { token: me.token, id: order.id })).rejects.toMatchObject({ message: expect.stringMatching(/the note commands change only notes/) });
    await me.connection.call('orchestrator.removeShape', { token: me.token, id: order.id });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'remove-shape', targetName: 'shape “Order”', outcome: 'done' });
  });

  it('draws a Mermaid diagram as one block of its own shapes and connectors, and exports it as Mermaid again', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const mcp = await mcpFor(setup, me.token);
    const mermaid = ['classDiagram', '  class Order {', '    +UUID id', '    +total() Money', '  }', '  Order "1" *-- "1..*" Line : holds', '  Base <|-- Order', '  note for Order "kept"'].join('\n');

    const drawn = await mcp.callTool('add_diagram', { mermaid });
    expect(drawn).toMatchObject({ isError: false, text: expect.stringMatching(/^Drew 3 shapes and 2 connectors \(in zone:\w+ web\):\n/) });
    expect(drawn.text).toMatch(/connector:\w+ {2}item:\w+ "Order" → item:\w+ "Line" {2}composition {2}\(label "holds", from "1", to "1\.\.\*"\)/);
    expect(drawn.text).toMatch(/item:\w+ "Order" → item:\w+ "Base" {2}inheritance/);
    expect(drawn.text).toMatch(/Passed over 1 line it does not draw:\n {2}note for Order "kept"$/);
    const items = (await setup.client.call('item.list')).filter((item) => item.kind === 'shape');
    expect(items.map((item) => [item.zoneId, item.data.text, item.data.attributes])).toEqual([
      [setup.zone.id, 'Order', '+UUID id'],
      [setup.zone.id, 'Line', ''],
      [setup.zone.id, 'Base', ''],
    ]);
    // Laid out as Mermaid draws it: the parent above, the parts below, none on another.
    const [order, line, base] = items;
    expect(base!.y + base!.height).toBeLessThan(order!.y);
    expect(order!.y + order!.height).toBeLessThan(line!.y);
    expect(await lastLine(setup.client)).toMatchObject({ action: 'add-diagram', targetName: 'a class diagram of 3 shapes', outcome: 'done' });
    // Its own, to change as any shape it drew.
    expect((await me.connection.call('orchestrator.editShape', { token: me.token, id: line!.id, text: 'LineItem' })).data.text).toBe('LineItem');

    const exported = await mcp.callTool('export_diagram', {});
    expect(exported).toMatchObject({ isError: false });
    expect(exported.text).toBe(
      ['classDiagram', '  class Order {', '    +UUID id', '    +total() Money', '  }', '  class LineItem', '  class Base', '  Order "1" *-- "1..*" LineItem : holds', '  Order --|> Base'].join('\n'),
    );
    expect(await mcp.callTool('add_diagram', { mermaid: 'sequenceDiagram\n  A->>B: hi' })).toMatchObject({ isError: true, text: expect.stringContaining('not a Mermaid flowchart or class diagram') });
    expect(await mcp.callTool('add_diagram', { mermaid: 'flowchart TD\n  style A fill:#fff', to: setup.other.id })).toMatchObject({ isError: true, text: expect.stringContaining('no shapes') });
    // No control character but a tab or a line break, raw or as an entity, as shape add refuses.
    expect(await mcp.callTool('add_diagram', { mermaid: 'flowchart TD\n  A["\u001b[2J"] --> B' })).toMatchObject({ isError: true, text: expect.stringContaining('no other control character') });
    const shapes = async () => (await setup.client.call('item.list')).filter((item) => item.kind === 'shape');
    expect(await shapes()).toHaveLength(3);
    expect(await mcp.callTool('add_diagram', { mermaid: 'flowchart TD\n  A["#27;[2Jx"] --> B' })).toMatchObject({ isError: false });
    expect((await shapes()).map((item) => item.data.text)).toContain('[2Jx');
    // A class longer than a shape holds is cut to fit, its name and sections together, not refused half drawn.
    const members = (prefix: string) => Array.from({ length: 1200 }, (_, n) => `    ${prefix}${String(n).padStart(6, '0')}`);
    expect(await mcp.callTool('add_diagram', { mermaid: ['classDiagram', '  class Big {', ...members('+a'), ...members('+m()'), '  }', '  Big --> Small'].join('\n') })).toMatchObject({
      isError: false,
      text: expect.stringContaining('Drew 2 shapes and 1 connector'),
    });
  });

  it("changes the shapes and connectors an agent of its crew made, and removing its shape takes the user's connectors on it too", async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const worker = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'worker' });
    const crews = await setup.client.call('orchestrator.addShape', { shape: 'class', text: 'Crew', zoneId: setup.zone.id, at: { x: 40, y: 400 } });
    const users = await setup.client.call('orchestrator.addShape', { shape: 'class', text: 'User', zoneId: setup.zone.id, at: { x: 600, y: 400 } });
    const line = await setup.client.call('orchestrator.connect', { from: crews.id, to: users.id });
    markMadeBy(setup, crews.id, worker.sessionId);
    const db = new DatabaseSync(daemonPaths(setup.dataDir).database);
    db.prepare('UPDATE connectors SET made_by = ? WHERE id = ?').run(worker.sessionId, line.id);
    db.close();

    expect((await me.connection.call('orchestrator.editShape', { token: me.token, id: crews.id, text: 'Crew2' })).data.text).toBe('Crew2');
    expect(await me.connection.call('orchestrator.editConnector', { token: me.token, id: line.id, label: 'uses' })).toMatchObject({ label: 'uses' });
    // A connector the user drew onto the crew's shape goes with the shape, as with a note.
    await setup.client.call('connector.create', { from: { type: 'item', id: users.id, side: 'top' }, to: { type: 'item', id: crews.id, side: 'top' } });
    await me.connection.call('orchestrator.removeShape', { token: me.token, id: crews.id });
    expect(await setup.client.call('connector.list')).toEqual([]);
  });

  it('connects loose items, as any agent may', async () => {
    const setup = await layoutDaemon();
    const a = await setup.client.call('orchestrator.addShape', { shape: 'rectangle', text: 'A', zoneId: null, at: { x: 0, y: 2000 } });
    const b = await setup.client.call('orchestrator.addShape', { shape: 'rectangle', text: 'B', zoneId: null, at: { x: 600, y: 2000 } });
    const zoned = await lead(setup, setup.zone.id);
    expect(await zoned.connection.call('orchestrator.connect', { token: zoned.token, from: a.id, to: b.id })).toMatchObject({ from: { side: 'right' }, to: { side: 'left' } });
  });

  it('connects two items anywhere as a relation reads, sides facing, and changes any connector, whoever made it', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const parent = await me.connection.call('orchestrator.addShape', { token: me.token, shape: 'class', text: 'Shape', at: { x: 400, y: 40 } });
    const users = await setup.client.call('orchestrator.addShape', { shape: 'class', text: 'Circle', zoneId: setup.zone.id, at: { x: 400, y: 400 } });
    const far = await setup.client.call('orchestrator.addShape', { shape: 'class', text: 'Far', zoneId: setup.other.id });

    // The child below its parent: joined top to bottom, a hollow triangle by the parent.
    const inherits = await me.connection.call('orchestrator.connect', { token: me.token, from: users.id, to: parent.id, relation: 'inheritance', startLabel: 'child' });
    expect(inherits).toMatchObject({ from: { type: 'item', id: users.id, side: 'top' }, to: { type: 'item', id: parent.id, side: 'bottom' }, endEnd: 'triangle', dashed: false, startLabel: 'child' });
    expect(await lastLine(setup.client)).toMatchObject({ orchestratorId: me.agent.sessionId, action: 'connect', targetName: 'shape “Circle” → shape “Shape”', outcome: 'done' });
    // Made with no relation, it is the board's own arrow.
    expect(await me.connection.call('orchestrator.connect', { token: me.token, from: parent.id, to: users.id })).toMatchObject({ startEnd: 'none', endEnd: 'arrow' });

    // An item in another zone, too.
    await me.connection.call('orchestrator.removeConnector', { token: me.token, id: (await me.connection.call('orchestrator.connect', { token: me.token, from: parent.id, to: far.id })).id });
    await expect(me.connection.call('orchestrator.connect', { token: me.token, from: parent.id, to: parent.id })).rejects.toMatchObject({ message: expect.stringMatching(/two different items/) });
    await expect(me.connection.call('orchestrator.connect', { token: me.token, from: parent.id, to: users.id, relation: 'friendship' as never })).rejects.toMatchObject({
      message: expect.stringMatching(/relation must be one of/),
    });
    await expect(me.connection.call('orchestrator.connect', { token: me.token, from: parent.id, to: users.id, label: 'ring\u0007' })).rejects.toMatchObject({
      message: expect.stringMatching(/no other control character/),
    });

    const edited = await me.connection.call('orchestrator.editConnector', { token: me.token, id: inherits.id, relation: 'realisation', label: 'implements' });
    expect(edited).toMatchObject({ endEnd: 'triangle', dashed: true, label: 'implements', startLabel: 'child' });
    await expect(me.connection.call('orchestrator.editConnector', { token: me.token, id: inherits.id })).rejects.toMatchObject({ message: expect.stringMatching(/give the relation/) });
    const theirs = await setup.client.call('connector.create', { from: { type: 'item', id: users.id, side: 'right' }, to: { type: 'item', id: parent.id, side: 'right' } });
    expect(await me.connection.call('orchestrator.editConnector', { token: me.token, id: theirs.id, label: 'x' })).toMatchObject({ label: 'x' });
    await me.connection.call('orchestrator.removeConnector', { token: me.token, id: theirs.id });
    await me.connection.call('orchestrator.removeConnector', { token: me.token, id: inherits.id });
    expect((await setup.client.call('connector.list')).map((each) => each.id)).not.toContain(inherits.id);
    expect(await lastLine(setup.client)).toMatchObject({ action: 'remove-connector', targetName: 'connector “implements”', outcome: 'done' });
  });
});

describe('orchestrator.arrangeBoard', () => {
  it('moves whole zones, with what is in them, and the loose tiles, for any agent, never the user’s loose notes', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    // In `other`, the zone that moves: they go with it, at the same place in it.
    const inOther = await setup.client.call('shell.create', { zoneId: setup.other.id, position: { x: 40, y: 60 } });
    const noteInOther = await setup.client.call('item.create', { kind: 'sticky', zoneId: setup.other.id, x: 320, y: 50, ...STICKY_SIZE, data: { text: 'inside', color: '#fff3a3' } });
    const loose = await setup.client.call('shell.create', { zoneId: null, position: { x: 5000, y: 3000 } });
    const sticky = await setup.client.call('item.create', { kind: 'sticky', zoneId: null, x: 9000, y: 9000, ...STICKY_SIZE, data: { text: 'mine', color: '#fff3a3' } });

    const result = await me.connection.call('orchestrator.arrangeBoard', { token: me.token });
    const zones = await setup.client.call('zone.list');
    const web = zones.find((zone) => zone.id === setup.zone.id)!;
    const other = zones.find((zone) => zone.id === setup.other.id)!;
    // web stays at the top-left; other comes in beside it, a gap to its right.
    expect({ x: web.x, y: web.y }).toEqual({ x: 0, y: 0 });
    expect({ x: other.x, y: other.y }).toEqual({ x: web.width + BOARD_ARRANGE_GAP, y: 0 });
    expect(result.zones).toEqual([{ zoneId: other.id, x: other.x, y: other.y }]);
    const shells = await setup.client.call('shell.list');
    expect(shells.find((each) => each.id === inOther.id)).toMatchObject({ zoneId: other.id, position: { x: 40, y: 60 } });
    expect((await setup.client.call('item.list')).find((item) => item.id === noteInOther.id)).toMatchObject({ zoneId: other.id, x: 320, y: 50 });
    // The loose shell goes below the zones, the only tile moved; the sticky stays where it is.
    const moved = shells.find((each) => each.id === loose.id)!;
    expect(moved.position!.y - PERCH_ROOM).toBe(Math.max(web.height, other.height) + BOARD_ARRANGE_GAP);
    expect(result.moved).toEqual([{ target: { kind: 'shell', id: loose.id }, zoneId: null, huddle: null, x: moved.position!.x, y: moved.position!.y }]);
    expect((await setup.client.call('item.list')).find((item) => item.id === sticky.id)).toMatchObject({ x: 9000, y: 9000 });
    expect(await lastLine(setup.client)).toMatchObject({ action: 'arrange-board', outcome: 'done', detail: '1 zone and 1 loose tile' });
  });

  it('arranges round a folded zone as the chip it is, and the zone keeps its saved size', async () => {
    const setup = await layoutDaemon();
    // In the zone that stays unfolded: a fold would pause it.
    const me = await lead(setup, setup.other.id);
    await setup.client.call('zone.fold', { id: setup.zone.id });

    await me.connection.call('orchestrator.arrangeBoard', { token: me.token });

    const zones = await setup.client.call('zone.list');
    const web = zones.find((zone) => zone.id === setup.zone.id)!;
    const other = zones.find((zone) => zone.id === setup.other.id)!;
    expect(web).toMatchObject({ folded: true, x: 0, y: 0, width: setup.zone.width, height: setup.zone.height });
    // Closed up round the chip: the board moves it clear again when the zone is unfolded.
    expect({ x: other.x, y: other.y }).toEqual({ x: FOLDED_ZONE_SIZE.width + BOARD_ARRANGE_GAP, y: 0 });
  });

  it('keeps a zone a gap clear of a note loose on the board, which stays, and arranges over the MCP arrange tool', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    // Where `other` would go, right of web.
    const note = await setup.client.call('item.create', { kind: 'sticky', zoneId: null, x: 1300, y: 100, ...STICKY_SIZE, data: { text: 'mine', color: '#fff3a3' } });
    const mcp = await mcpFor(setup, me.token);

    expect(await mcp.callTool('arrange', { zone: 'board' })).toMatchObject({ isError: false, text: expect.stringMatching(/^Arranged the board:\n {2}zone:\S+ other at /) });
    const other = (await setup.client.call('zone.list')).find((zone) => zone.id === setup.other.id)!;
    const kept = (await setup.client.call('item.list')).find((item) => item.id === note.id)!;
    expect(kept).toMatchObject({ x: 1300, y: 100 });
    const space = Math.max(kept.x - (other.x + other.width), other.x - (kept.x + kept.width), kept.y - (other.y + other.height), other.y - (kept.y + kept.height));
    expect(space).toBeGreaterThanOrEqual(BOARD_ARRANGE_GAP);
    expect(await mcp.callTool('arrange', { zone: 'board' })).toMatchObject({ isError: false, text: 'The board was arranged already: nothing moved.' });
    expect(await mcp.callTool('arrange', { zone: 'board', by: 'role' })).toMatchObject({ isError: true, text: expect.stringContaining('arrange board takes no `by`') });
  });

  it('ends the saved overlaps and put-downs of the tiles it moves, as the app’s Arrange board does, and keeps the rest', async () => {
    const setup = await layoutDaemon();
    const me = await lead(setup, setup.zone.id);
    const loose = await setup.client.call('shell.create', { zoneId: null, position: { x: 5000, y: 3000 } });
    const tile = `shell:${loose.id}`;
    await setup.client.call('view.set', { key: OVERLAPS_VIEW_KEY, value: [[tile, 'agent:x'], ['agent:y', 'agent:z']] });
    await setup.client.call('view.set', { key: PUT_DOWN_VIEW_KEY, value: [[tile, ['agent:x']], ['agent:y', [tile]]] });

    await me.connection.call('orchestrator.arrangeBoard', { token: me.token });

    expect(await setup.client.call('view.get', { key: OVERLAPS_VIEW_KEY })).toEqual([['agent:y', 'agent:z']]);
    expect(await setup.client.call('view.get', { key: PUT_DOWN_VIEW_KEY })).toEqual([['agent:y', [tile]]]);
    // An open board hears which tiles it moved, so it drops them from its own copy and never saves them back.
    const told = await setup.recorder.waitFor((event: DaemonEvent): event is OverlapsFreedEvent => event.type === 'overlaps.freed');
    expect(told.ids).toContain(tile);
  });
});

describe('spotFor', () => {
  // The board picks the same spots (tiles.test.ts).
  describe('beside a closed agent folded to its chip', () => {
    const at = { x: 40, y: 40 };
    /** Loose on the board: `lead`, a chip, and `helper`, which it started and which has no place yet; `lead`'s tile resized to `size`. */
    const boardOf = (agents: Agent[], size?: Size) => {
      const lists: Partial<Record<DaemonMethod, unknown>> = { 'agent.list': agents, 'zone.list': [], 'shell.list': [], 'external.list': [], 'item.list': [] };
      const views: Record<string, unknown> = size === undefined ? {} : { [TILE_SIZES_VIEW_KEY]: { [tileSizeKey('agent', 'lead')]: size } };
      return readLayoutBoard(((method: DaemonMethod, params?: { key: string }) => Promise.resolve(method === 'view.get' ? (views[params!.key] ?? null) : lists[method])) as DaemonCall);
    };
    const closed = agentFixture({ sessionId: 'lead', zoneId: null, position: { ...at, z: null }, state: 'done', endedAt: '2026-10-10T11:00:00.000Z' });
    const helper = agentFixture({ sessionId: 'helper', zoneId: null, spawnedBy: 'lead' });
    const drawn = () => undefined;
    const larger = { width: 400, height: 300 };

    it.each([['its usual size', undefined], ['a larger one', larger]] as const)('puts a new agent loose on the board clear of its whole tile, of %s', async (_, size) => {
      const spot = spotFor(await boardOf([closed], size), undefined, AGENT_TILE_SIZE, {}, null, false, { drawn });
      expect(spot).toEqual(freeZoneSpot({ x: 0, y: 0 }, AGENT_TILE_SIZE, [{ ...at, ...(size ?? AGENT_TILE_SIZE) }]));
      expect(spot).not.toEqual(freeZoneSpot({ x: 0, y: 0 }, AGENT_TILE_SIZE, [{ ...at, ...CHIP_SIZE }]));
    });

    it.each([['its usual size', undefined], ['a larger one', larger]] as const)('slots its helper with no place level with its whole tile, right of it, of %s', async (_, size) => {
      const board = await boardOf([closed, helper], size);
      const slot = { x: at.x + (size ?? AGENT_TILE_SIZE).width + CREW_GAP, y: at.y };
      // What goes near the helper goes right of where it is slotted.
      const near = spotFor(board, undefined, AGENT_TILE_SIZE, { near: { kind: 'agent', id: 'helper' }, side: 'right' }, null, false, { drawn });
      expect(near).toEqual(besideSpot({ ...slot, ...AGENT_TILE_SIZE }, 'right', AGENT_TILE_SIZE));
    });
  });

  it('puts something loose on the board clear of the zones, as an agent’s new note or tile is', async () => {
    const setup = await layoutDaemon();
    const board = await readLayoutBoard(daemonCall(setup.client));
    const spot = spotFor(board, undefined, AGENT_TILE_SIZE, {}, null, false, { drawn: () => undefined });
    const box = { ...spot, ...AGENT_TILE_SIZE };
    expect(board.zones.length).toBeGreaterThan(0);
    for (const zone of board.zones) expect(rectsOverlap(box, zone)).toBe(false);
  });

  describe("a new tile in a zone keeps the grid's gap from notes, and no more than clear of tiles' rooms", () => {
    const grid = zoneGrid('normal');
    const { tile: gap } = SPACING_GAPS.normal;
    const first = gridPoint(0, 0, grid);
    const second = gridPoint(1, 0, grid);
    const note = (setup: Setup, at: { x: number; y: number }, rotation = 0) =>
      setup.client.call('item.create', { kind: 'sticky', zoneId: setup.zone.id, ...at, width: 100, height: 20, rotation, data: { text: 'mine', color: '#fff3a3' } });
    // Where the daemon starts a new agent (a clock's or a queue's), and where it slots one the user started with no place.
    const ways = {
      'started by the daemon': async (setup: Setup) => {
        const board = await readLayoutBoard(daemonCall(setup.client));
        return spotFor(board, board.zones.find((each) => each.id === setup.zone.id), AGENT_TILE_SIZE, {}, null, false, { drawn: () => undefined });
      },
      'slotted with no place': async (setup: Setup) => {
        // A map is of its reader's zone: its tile is moved well below the slots.
        const me = await lead(setup, setup.zone.id);
        await setup.client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: setup.zone.id, x: first.x, y: 1400 });
        const fresh = await userAgent(setup.client, setup.zone.id, 'fresh');
        const map = await me.connection.call('orchestrator.map', { token: me.token });
        const slotted = map.things.find((thing) => thing.key === tileSizeKey('agent', fresh.sessionId))!;
        return { x: slotted.x, y: slotted.y };
      },
    };

    it.each(Object.entries(ways))('%s: skips a slot with a note in its gap below', async (_way, spotIn) => {
      const setup = await layoutDaemon();
      await note(setup, { x: first.x, y: first.y + AGENT_TILE_SIZE.height + gap - 1 });
      expect(await spotIn(setup)).toEqual(second);
    });

    // The board does too, so both pick the same spot (tiles.test.ts).
    it.each(Object.entries(ways))('%s: keeps clear of the whole tile of a closed agent folded to its chip', async (_way, spotIn) => {
      const setup = await layoutDaemon();
      const closed = await userAgent(setup.client, setup.zone.id, 'closed');
      // Its chip ends before the second slot, and its tile reaches into it.
      const at = { x: first.x + 20, y: first.y };
      await setup.client.call('agent.move', { sessionId: closed.sessionId, zoneId: setup.zone.id, ...at });
      await foldToChip(setup, closed);
      const tile = { ...at, ...AGENT_TILE_SIZE };

      const spot = await spotIn(setup);
      expect(rectsOverlap({ ...spot, ...AGENT_TILE_SIZE }, tile)).toBe(false);
      expect(spot).toEqual(freeTileSlot(setup.zone.width, [tile], AGENT_TILE_SIZE, grid));
    });

    it.each(Object.entries(ways))('%s: skips a slot a turned note reaches into, by its upright bounds', async (_way, spotIn) => {
      const setup = await layoutDaemon();
      // Its own box is a gap below the slot; turned upright, it reaches up into the tile.
      await note(setup, { x: first.x, y: first.y + AGENT_TILE_SIZE.height + gap }, 90);
      expect(await spotIn(setup)).toEqual(second);
    });

    it.each(Object.entries(ways))("%s: takes the slot right beside a tile's room that ends in its gap", async (_way, spotIn) => {
      const setup = await layoutDaemon();
      const held = await userAgent(setup.client, setup.zone.id, 'held');
      await setup.client.call('agent.move', { sessionId: held.sessionId, zoneId: setup.zone.id, ...first });
      await setup.client.call('view.set', { key: 'expandedTiles.hidden', value: [{ id: tileSizeKey('agent', held.sessionId), width: grid.column - 1, height: AGENT_TILE_SIZE.height }] });
      expect(await spotIn(setup)).toEqual(second);
    });

    it.each(Object.entries(ways))("%s: in a roomy zone, takes the slot right under a tile with a card a tile gap beside it", async (_way, spotIn) => {
      const setup = await layoutDaemon();
      await setup.client.call('zone.configure', { id: setup.zone.id, spacing: 'roomy' });
      const roomy = zoneGrid('roomy');
      // Two columns wide, so the next free slot is in the second row.
      const zone = (await setup.client.call('zone.list')).find((each) => each.id === setup.zone.id)!;
      await setup.client.call('zone.update', { id: zone.id, x: zone.x, y: zone.y, width: gridPoint(2, 0, roomy).x, height: zone.height });
      const builder = await userAgent(setup.client, setup.zone.id, 'builder');
      await setup.client.call('agent.move', { sessionId: builder.sessionId, zoneId: setup.zone.id, ...gridPoint(0, 0, roomy) });
      // A card taller than a row, where the daemon puts a crew's beside its builder: it hangs into the next row.
      const call = daemonCall(setup.client);
      const spot = (await spotBesideAgent(call, builder.sessionId, CREW_CARD_SIZE))!;
      expect(spot.x).toBe(gridPoint(0, 0, roomy).x + AGENT_TILE_SIZE.width + TILE_GAP);
      expect(spot.y + CREW_CARD_SIZE.height).toBeGreaterThan(gridPoint(0, 1, roomy).y);
      await setup.client.call('item.create', { kind: 'sticky', zoneId: setup.zone.id, x: spot.x, y: spot.y, ...CREW_CARD_SIZE, data: { text: 'card', color: '#fff3a3' } });
      expect(await spotIn(setup)).toEqual(gridPoint(0, 1, roomy));
    });
  });
});

describe('sizes the app measured', () => {
  const key = (agent: Agent) => `agent:${agent.sessionId}`;

  async function measuredDaemon({ measureWaitMs }: { measureWaitMs?: number } = {}) {
    const dataDir = tempDataDir();
    const daemon = await startTestDaemon({
      dataDir,
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'orchestrate', home: tempDataDir(), idleNotifyMs: 200 }),
      ...(measureWaitMs === undefined ? {} : { measureWaitMs }),
    });
    const client = await connectTestClient(daemon);
    const recorder = recordEvents(client);
    await client.call('settings.set', { arrangeSpacing: 'normal' });
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, width: 1200, height: 600, name: 'web' });
    const other = await client.call('zone.add', { path: tempRepo('other'), x: 3000, y: 0, name: 'other' });
    return { daemon, client, recorder, zone, other, repo: '', dataDir };
  }

  /**
   * Connects as the app (the connection that serves captures) and its window: `report` says how it draws the board now,
   * round the tiles `expanded`, and, with `fits`, every agent note is measured again as it changes, at the height `fits`
   * gives its text, as the board measures a note it draws.
   */
  async function app(setup: Setup, fits?: (text: string) => number) {
    const client = await connectTestClient(setup.daemon);
    await client.call('capture.serve');
    let boxes: MeasuredBox[] = [];
    let expanded: ExpandedBox[] = [];
    let away = false;
    const notes = new Map<string, BoardItem>();
    const send = () => client.call('layout.measured', { boxes: [...boxes, ...[...notes.values()].map(noteBox)], expanded, away });
    const noteBox = (item: BoardItem): MeasuredBox => {
      const box = { x: item.x, y: item.y, width: item.width, height: item.height };
      return { key: `item:${item.id}`, saved: box, drawn: box, fits: { height: fits!(String(item.data.text)), text: measuredText(String(item.data.text)) } };
    };
    if (fits !== undefined) {
      for (const item of await client.call('item.list')) if (item.kind === 'agent-note') notes.set(item.id, item);
      client.onEvent((event: DaemonEvent) => {
        if (event.type === 'item.updated' && event.item.kind === 'agent-note') {
          notes.set(event.item.id, event.item);
          if (!away) void send();
        }
      });
    }
    await send();
    return {
      client,
      report: async (measured: MeasuredBox[], round: ExpandedBox[] = []) => {
        boxes = measured;
        expanded = round;
        await send();
      },
      /** Its window is no longer in front: it says so, and nothing more. */
      leave: async () => {
        away = true;
        await send();
      },
    };
  }

  /** A lead with an implementer and its reviewer, arranged. */
  async function arrangedCrew(setup: Setup) {
    const me = await lead(setup, setup.zone.id);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl' });
    const review = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'review', role: 'reviewer', baseBranch: impl.branch });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    return { me, impl, review };
  }

  it('packs masonry to the shape of the window the app says it has', async () => {
    const setup = await measuredDaemon();
    const me = await lead(setup, setup.zone.id);
    for (const name of ['one', 'two', 'three', 'four']) await me.connection.call('orchestrator.spawn', { token: me.token, name });
    const window = await app(setup);
    // How many columns of lanes an arrange packs them into, the app's window as `size`.
    const columns = async (size: { width: number; height: number }) => {
      await window.client.call('layout.measured', { boxes: [], expanded: [], window: size });
      await me.connection.call('orchestrator.arrange', { token: me.token, layout: 'masonry' });
      const map = await me.connection.call('orchestrator.map', { token: me.token });
      expect(map.lanes).toHaveLength(4);
      return new Set(map.lanes.map((lane) => map.things.find((thing) => thing.key === lane.labelItem)!.x)).size;
    };
    expect(await columns({ width: 2400, height: 600 })).toBe(3);
    expect(await columns({ width: 600, height: 2400 })).toBe(1);
  });

  it('arranges a treemap the same way again in the zone it fitted, with no window or one', async () => {
    const setup = await measuredDaemon();
    const me = await lead(setup, setup.zone.id);
    for (const name of ['one', 'two', 'three', 'four', 'five', 'six']) await me.connection.call('orchestrator.spawn', { token: me.token, name });
    /** The zone's size and where each thing in it is, after `times` arranges as a treemap. */
    const arranged = async (times: number) => {
      for (let round = 0; round < times; round++) await me.connection.call('orchestrator.arrange', { token: me.token, layout: 'treemap' });
      const map = await me.connection.call('orchestrator.map', { token: me.token });
      return { width: map.width, height: map.height, things: map.things.map(({ key, x, y }) => ({ key, x, y })) };
    };
    const once = await arranged(1);
    expect(await arranged(4)).toEqual(once);
    const window = await app(setup);
    await window.client.call('layout.measured', { boxes: [], expanded: [], window: { width: 900, height: 1400 } });
    const tall = await arranged(1);
    expect(tall.width / tall.height).toBeLessThan(once.width / once.height);
    expect(await arranged(4)).toEqual(tall);
  });

  it('maps a zone as unmeasured with no app window, and measured while one reports', async () => {
    const setup = await measuredDaemon();
    const { me } = await arrangedCrew(setup);
    expect((await me.connection.call('orchestrator.map', { token: me.token })).unmeasured).toBe(true);
    // An arrange goes ahead from estimates, and says so.
    expect((await me.connection.call('orchestrator.arrange', { token: me.token })).unmeasured).toBe(true);
    const window = await app(setup);
    expect((await me.connection.call('orchestrator.map', { token: me.token })).unmeasured).toBe(false);
    window.client.close();
    await expect.poll(async () => (await me.connection.call('orchestrator.map', { token: me.token })).unmeasured).toBe(true);
  });

  it('maps a tile where the app draws it pushed aside by an expanded one, holding the lint to where it is saved', async () => {
    const setup = await measuredDaemon();
    const { me, impl, review } = await arrangedCrew(setup);
    await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: key(impl), width: 960, height: 600 }] });
    const before = await me.connection.call('orchestrator.map', { token: me.token });
    const [implAt, reviewAt] = [impl, review].map((agent) => before.things.find((thing) => thing.key === key(agent))!);
    const saved = { x: reviewAt!.x, y: reviewAt!.y, width: reviewAt!.width, height: reviewAt!.height };
    const window = await app(setup);

    // Pushed clear below the expanded tile, as the board draws what it grew over.
    const expanded = { x: implAt!.x, y: implAt!.y, width: 960, height: 600 };
    const under = before.things.filter((thing) => thing.key !== key(impl) && rectsOverlap(thing, expanded));
    const pushedAside = (thing: Rect) => ({ ...thing, y: thing.y + 600 + TILE_GAP + PERCH_ROOM });
    const others = under.filter((thing) => thing.key !== key(review)).map((thing) => {
      const box = { x: thing.x, y: thing.y, width: thing.width, height: thing.height };
      return { key: thing.key, saved: box, drawn: pushedAside(box) };
    });
    const clear = pushedAside(saved);
    const round = [{ key: key(impl), ...expanded }];
    await window.report([{ key: key(review), saved, drawn: clear }, ...others], round);
    const pushed = await me.connection.call('orchestrator.map', { token: me.token });
    expect(pushed.things.find((thing) => thing.key === key(review))).toMatchObject({ x: clear.x, y: clear.y, saved: { x: saved.x, y: saved.y } });
    // Held to where it is saved, nothing is further off the grid than it was before it was drawn aside.
    expect({ overlaps: pushed.overlaps, offGrid: pushed.offGrid, unmeasured: pushed.unmeasured }).toEqual({ overlaps: [], offGrid: before.offGrid, unmeasured: false });

    // Left under it, where the board found no room to push it: the lint says so.
    await window.report([{ key: key(review), saved, drawn: { ...saved, x: implAt!.x + 100 } }, ...others], round);
    expect((await me.connection.call('orchestrator.map', { token: me.token })).overlaps).toEqual([[key(impl), key(review)]]);

    // Measured where it was saved before, it no longer holds: it is mapped where it is saved now.
    await window.report([{ key: key(review), saved: { ...saved, x: saved.x + 8 }, drawn: clear }, ...others], round);
    const mappedAt = async () => (await me.connection.call('orchestrator.map', { token: me.token })).things.find((thing) => thing.key === key(review));
    expect(await mappedAt()).toMatchObject({ x: saved.x, y: saved.y });

    // Drawn round an expanded tile that has since closed, with no word from the window since, it is where it is saved.
    await window.report([{ key: key(review), saved, drawn: clear }, ...others], round);
    expect(await mappedAt()).toMatchObject({ x: clear.x, y: clear.y });
    await setup.client.call('view.set', { key: 'expandedTiles', value: [] });
    const collapsed = await me.connection.call('orchestrator.map', { token: me.token });
    expect(collapsed.things.find((thing) => thing.key === key(review))).toMatchObject({ x: saved.x, y: saved.y });
    expect(collapsed.things.find((thing) => thing.key === key(review))!.saved).toBeUndefined();
    // So too once it is expanded to another size.
    await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: key(impl), width: 1000, height: 600 }] });
    expect(await mappedAt()).toMatchObject({ x: saved.x, y: saved.y });
  });

  it("maps a text item at the size the app draws it, and arranges round that", async () => {
    const setup = await measuredDaemon();
    const { me } = await arrangedCrew(setup);
    const text = await setup.client.call('item.create', { kind: 'text', zoneId: setup.zone.id, x: 900, y: 40, width: 120, height: 24, data: { text: 'a long heading', size: 'body', align: 'left', bold: false, italic: false, wrap: true, minHeight: 0, color: '#000000' } });
    const saved = { x: text.x, y: text.y, width: text.width, height: text.height };
    const window = await app(setup);
    await window.report([{ key: `item:${text.id}`, saved, drawn: { ...saved, width: 260, height: 300 } }]);
    const map = await me.connection.call('orchestrator.map', { token: me.token });
    expect(map.things.find((thing) => thing.key === `item:${text.id}`)).toMatchObject({ width: 260, height: 300 });
    await me.connection.call('orchestrator.arrange', { token: me.token });
    const rects = await rectsIn(setup.client, setup.zone.id);
    rects.set('item:a long heading', { ...saved, width: 260, height: 300 });
    expectNoOverlap(rects);
  });

  it("sizes a lane's note to the height the app measures its text at, below a high estimate, and says it measured", async () => {
    const setup = await measuredDaemon();
    const { me } = await arrangedCrew(setup);
    const long = Array.from({ length: 14 }, (_, index) => `- step ${index + 1} of the review is done`).join('\n');
    const written = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    await setup.client.call('item.update', { id: written.id, data: { text: long, editedByUser: true } });
    // The app draws this text shorter than the daemon's estimate.
    const measured = 200;
    await app(setup, (text) => (text.includes('step 14') ? measured : AGENT_TILE_SIZE.height - 40));
    const result = await me.connection.call('orchestrator.arrange', { token: me.token });
    expect(result.unmeasured).toBe(false);
    const note = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    expect(note.data.text).toBe(long);
    expect(agentNoteSize(String(note.data.text), note.width, 0).height).toBeGreaterThan(measured);
    expect(note.height).toBe(measured);
    const map = await me.connection.call('orchestrator.map', { token: me.token });
    expect({ overlaps: map.overlaps, offGrid: map.offGrid, unmeasured: map.unmeasured }).toEqual({ overlaps: [], offGrid: [], unmeasured: false });
  });

  it("sizes a lane's note with a line budget to its lines, shorter than a tile, in a lane that stays a tile tall", async () => {
    const setup = await measuredDaemon();
    const { me } = await arrangedCrew(setup);
    const long = Array.from({ length: 20 }, (_, index) => `- step ${index + 1} is done`).join('\n');
    const written = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    await setup.client.call('item.update', { id: written.id, data: { text: long, lines: 3, editedByUser: true } });
    // The app draws its three lines shorter than a tile.
    const measured = AGENT_TILE_SIZE.height - 15;
    await app(setup, (text) => (text.includes('step 20') ? measured : AGENT_TILE_SIZE.height - 40));
    expect((await me.connection.call('orchestrator.arrange', { token: me.token })).unmeasured).toBe(false);
    const note = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    expect(note).toMatchObject({ height: measured, data: { lines: 3, arrangeHeight: measured } });
    // Arranged again, it keeps that height, and nothing is laid on top of anything.
    await me.connection.call('orchestrator.arrange', { token: me.token });
    expect((await setup.client.call('item.list')).find((item) => item.id === note.id)!.height).toBe(measured);
    const map = await me.connection.call('orchestrator.map', { token: me.token });
    expect({ overlaps: map.overlaps, offGrid: map.offGrid, unmeasured: map.unmeasured }).toEqual({ overlaps: [], offGrid: [], unmeasured: false });
  });

  it("estimates a lane's note it couldn't have measured in time, and says so", async () => {
    const setup = await measuredDaemon({ measureWaitMs: 50 });
    const { me, impl } = await arrangedCrew(setup);
    await me.connection.call('orchestrator.setStatus', { token: me.token, sessionId: impl.sessionId, summary: 'Fixing the review' });
    // A window that reports, but never measures notes.
    await app(setup);
    const result = await me.connection.call('orchestrator.arrange', { token: me.token });
    expect(result.unmeasured).toBe(true);
    const note = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    expect(note.height).toBe(Math.max(AGENT_TILE_SIZE.height, agentNoteSize(String(note.data.text), note.width, 0).height));
  });

  it("writes a lane's new text into its note first, then sizes the lane to the height the app measures it at", async () => {
    for (const measured of [150, 420]) {
      const setup = await measuredDaemon();
      const { me, impl } = await arrangedCrew(setup);
      const said = 'step 9 of the review is under way';
      // Measured as the app draws it: whatever the estimate, this text takes `measured` once it is in the note.
      await app(setup, (text) => (text.includes(said) ? measured : AGENT_TILE_SIZE.height - 40));
      await me.connection.call('orchestrator.setStatus', { token: me.token, sessionId: impl.sessionId, summary: said });
      const result = await me.connection.call('orchestrator.arrange', { token: me.token });
      expect(result.unmeasured, String(measured)).toBe(false);
      const note = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
      expect(note.data.text).toContain(said);
      expect(note.height, String(measured)).toBe(Math.max(AGENT_TILE_SIZE.height, measured));
      expect(agentNoteSize(String(note.data.text), note.width, 0).height).not.toBe(note.height);
      const map = await me.connection.call('orchestrator.map', { token: me.token });
      expect({ overlaps: map.overlaps, offGrid: map.offGrid }).toEqual({ overlaps: [], offGrid: [] });
    }
  });

  it("keeps a lane's note saying where its agents stand, arrange after measured arrange", async () => {
    const setup = await measuredDaemon();
    const { me, impl } = await arrangedCrew(setup);
    await app(setup, (text) => (text.includes('status') ? 300 : AGENT_TILE_SIZE.height - 40));
    const noteOf = async () => (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    for (const [summary, height] of [
      ['first status ONE', 300],
      ['second status TWO', 300],
      ['all done', AGENT_TILE_SIZE.height],
    ] as const) {
      await me.connection.call('orchestrator.setStatus', { token: me.token, sessionId: impl.sessionId, summary });
      expect((await me.connection.call('orchestrator.arrange', { token: me.token })).unmeasured, summary).toBe(false);
      const note = await noteOf();
      expect(note.data.text, summary).toContain(summary);
      // Its own text, which the next arrange writes again: never taken for someone's edit.
      expect({ arrangeText: note.data.arrangeText, editedByUser: note.data.editedByUser }, summary).toEqual({ arrangeText: note.data.text, editedByUser: false });
      expect(note.height, summary).toBe(height);
    }
  });

  it('puts back the notes it wrote first when the arrange is refused, and writes no new lane before it goes ahead', async () => {
    const setup = await measuredDaemon();
    const { me, impl } = await arrangedCrew(setup);
    // Another zone right under this one: a lane grown taller would grow the zone over it.
    await setup.client.call('zone.update', { id: setup.other.id, x: 0, y: 610, width: 1200, height: 400 });
    await app(setup, (text) => (text.includes('long story') ? 480 : AGENT_TILE_SIZE.height - 40));
    await me.connection.call('orchestrator.setStatus', { token: me.token, sessionId: impl.sessionId, summary: 'a long story' });
    // A new lane, whose label and note an arrange that goes ahead would make.
    await me.connection.call('orchestrator.spawn', { token: me.token, name: 'other' });
    const items = async () => (await setup.client.call('item.list')).map(({ id, kind, x, y, width, height, data }) => ({ id, kind, x, y, width, height, text: data.text }));
    const before = await items();
    await expect(me.connection.call('orchestrator.arrange', { token: me.token })).rejects.toThrow(/over other/);
    expect(await items()).toEqual(before);
  });

  it('leaves a note the user edited while the arrange waited as they wrote it, when the arrange is refused', async () => {
    const setup = await measuredDaemon({ measureWaitMs: 300 });
    const { me, impl } = await arrangedCrew(setup);
    await setup.client.call('zone.update', { id: setup.other.id, x: 0, y: 610, width: 1200, height: 400 });
    // The app's window: once the arrange writes its new text into the note, the user edits it, long, and the window
    // measures what they wrote.
    const window = await connectTestClient(setup.daemon);
    await window.call('capture.serve');
    await window.call('layout.measured', { boxes: [], expanded: [] });
    const mine = 'mine now, and a long story of my own';
    let edited: Promise<unknown> | undefined;
    window.onEvent((event: DaemonEvent) => {
      if (edited !== undefined || event.type !== 'item.updated' || event.item.kind !== 'agent-note' || !String(event.item.data.text).includes('a long story')) return;
      edited = window.call('item.update', { id: event.item.id, data: { text: mine, editedByUser: true } }).then((item) => {
        const box = { x: item.x, y: item.y, width: item.width, height: item.height };
        return window.call('layout.measured', { boxes: [{ key: `item:${item.id}`, saved: box, drawn: box, fits: { height: 480, text: measuredText(mine) } }], expanded: [] });
      });
    });
    await me.connection.call('orchestrator.setStatus', { token: me.token, sessionId: impl.sessionId, summary: 'a long story' });
    await expect(me.connection.call('orchestrator.arrange', { token: me.token })).rejects.toThrow(/over other/);
    expect(edited).toBeDefined();
    const note = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    expect(note.data).toMatchObject({ text: mine, editedByUser: true });
  });

  /**
   * An arrange that writes 'a long story' into a lane's note first, then is refused for growing its zone over another.
   * Once the note says it, the app's window makes the `patchOf` change to it (at the width the arrange measures it at, so
   * the measure holds) and measures its text `fitHeight` tall. The note as it was, as the refusal left it, and the change.
   */
  async function refusedWhile(patchOf: (item: BoardItem) => { height?: number; data?: Record<string, unknown> }, fitHeight: number) {
    const setup = await measuredDaemon({ measureWaitMs: 300 });
    const { me, impl } = await arrangedCrew(setup);
    await setup.client.call('zone.update', { id: setup.other.id, x: 0, y: 610, width: 1200, height: 400 });
    const noteOf = async () => (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note')!;
    const before = await noteOf();
    const window = await connectTestClient(setup.daemon);
    await window.call('capture.serve');
    await window.call('layout.measured', { boxes: [], expanded: [] });
    let written: ReturnType<typeof patchOf> | undefined;
    window.onEvent((event: DaemonEvent) => {
      if (written !== undefined || event.type !== 'item.updated' || event.item.kind !== 'agent-note' || !String(event.item.data.text).includes('a long story')) return;
      const patch = patchOf(event.item);
      written = patch;
      const text = String(patch.data?.text ?? event.item.data.text);
      void window.call('item.update', { id: event.item.id, ...patch }).then((item) => {
        const box = { x: item.x, y: item.y, width: item.width, height: item.height };
        return window.call('layout.measured', { boxes: [{ key: `item:${item.id}`, saved: box, drawn: box, fits: { height: fitHeight, text: measuredText(text) } }], expanded: [] });
      });
    });
    await me.connection.call('orchestrator.setStatus', { token: me.token, sessionId: impl.sessionId, summary: 'a long story' });
    await expect(me.connection.call('orchestrator.arrange', { token: me.token })).rejects.toThrow(/over other/);
    expect(written).toBeDefined();
    return { before, after: await noteOf(), written: written! };
  }

  /** How tall the window measures the text the arrange wrote. */
  const FIT = 400;

  it('leaves a note the user edited while the arrange waited as they wrote it, when the arrange is refused', async () => {
    // The user's edit, long, which the window measures.
    const mine = 'mine now, and a long story of my own';
    const { after } = await refusedWhile(() => ({ data: { text: mine, editedByUser: true } }), 480);
    expect(after.data).toMatchObject({ text: mine, editedByUser: true });
  });

  it('puts back what a note said, but keeps a height the user gave it while the arrange waited, when the arrange is refused', async () => {
    // Taller than its new text needs: the user's doing.
    const { before, after, written } = await refusedWhile(() => ({ height: FIT + 120 }), FIT);
    expect({ text: after.data.text, width: after.width, height: after.height }).toEqual({ text: before.data.text, width: before.width, height: written.height });
  });

  it('keeps the size and the mark of a note the user dragged while the arrange waited, when the arrange is refused', async () => {
    // Dragged to just the height the window measures the text at, as the app saves it: it looks like the board's own growing.
    const { after } = await refusedWhile(() => ({ height: FIT, data: { userSized: true } }), FIT);
    expect(after).toMatchObject({ height: FIT, data: { userSized: true } });
  });

  it('puts back the size of a note the app grew to fit the text the arrange wrote, when the arrange is refused', async () => {
    // As the window in front grows a note to show its text whole: just as tall as it measures that text at.
    const { before, after } = await refusedWhile(() => ({ height: FIT }), FIT);
    expect({ text: after.data.text, width: after.width, height: after.height }).toEqual({ text: before.data.text, width: before.width, height: before.height });
  });

  it("doesn't wait for a window that says it is away, and says the arrange is unmeasured", async () => {
    const setup = await measuredDaemon({ measureWaitMs: 60_000 });
    const { me, impl } = await arrangedCrew(setup);
    const window = await app(setup, () => 200);
    await window.leave();
    await me.connection.call('orchestrator.setStatus', { token: me.token, sessionId: impl.sessionId, summary: 'Fixing the review' });
    const started = Date.now();
    const result = await me.connection.call('orchestrator.arrange', { token: me.token });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result.unmeasured).toBe(true);
  });

  it('puts what is placed near an expanded tile beside it where the app draws it, not where it is saved', async () => {
    const setup = await measuredDaemon();
    const me = await lead(setup, setup.zone.id);
    await setup.client.call('zone.update', { id: setup.other.id, x: 6000, y: 0, width: 600, height: 400 });
    await setup.client.call('zone.update', { id: setup.zone.id, x: 0, y: 0, width: 2800, height: 1000 });
    const saved = { x: 100, y: 100, ...AGENT_TILE_SIZE };
    await setup.client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: setup.zone.id, x: saved.x, y: saved.y });
    const open = { width: 960, height: 600 };
    await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: key(me.agent), ...open }] });
    // The board draws it at the zone's right, clear of something it may not cover: not where it is saved.
    const drawn = { x: 1600, y: 100, ...open };
    const window = await app(setup);
    await window.report([{ key: key(me.agent), saved: { ...saved, ...open }, drawn }], [{ key: key(me.agent), ...saved, ...open }]);

    const near = { kind: 'agent' as const, id: me.agent.sessionId };
    const diagram = await me.connection.call('orchestrator.addDiagram', { token: me.token, mermaid: 'flowchart LR\n  A --> B', near, side: 'right' });
    for (const shape of diagram.items) expect(shape.x).toBeGreaterThanOrEqual(drawn.x + drawn.width);
    const note = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'beside it', near, side: 'below' });
    expect(note).toMatchObject({ x: drawn.x });
    expect(note.y).toBeGreaterThanOrEqual(drawn.y + drawn.height);
  });

  it("moves its cluster's note off an expanded tile beside where the app draws the tile, when a note is added near it", async () => {
    const setup = await measuredDaemon();
    await setup.client.call('zone.update', { id: setup.other.id, x: 6000, y: 0, width: 600, height: 400 });
    await setup.client.call('zone.update', { id: setup.zone.id, x: 0, y: 0, width: 2800, height: 1000 });
    const { me, impl } = await arrangedCrew(setup);
    const open = { width: 960, height: 600 };
    await setup.client.call('view.set', { key: 'expandedTiles', value: [{ id: key(impl), ...open }] });
    const implAt = (await me.connection.call('orchestrator.map', { token: me.token })).things.find((thing) => thing.key === key(impl))!;
    const saved = { x: implAt.x, y: implAt.y, ...open };
    // Drawn at the zone's right, its cluster's note under it there, clear of where it is saved.
    const drawn = { x: 1600, y: 100, ...open };
    const sticky = (await setup.client.call('item.list')).find((item) => item.kind === 'agent-note' && item.data.members !== undefined)!;
    await setup.client.call('item.update', { id: sticky.id, x: 1700, y: 200 });
    const window = await app(setup);
    await window.report([{ key: key(impl), saved, drawn }], [{ key: key(impl), ...saved }]);

    const note = await me.connection.call('orchestrator.addNote', { token: me.token, text: 'Waiting on review', near: { kind: 'agent', id: impl.sessionId } });
    expect(note.id).toBe(sticky.id);
    expect(note.x).toBeGreaterThanOrEqual(drawn.x + drawn.width);
  });

  it('takes boxes from the app only, and refuses a malformed one', async () => {
    const setup = await measuredDaemon();
    const { me } = await arrangedCrew(setup);
    await expect(me.connection.call('layout.measured', { boxes: [], expanded: [] })).rejects.toThrow(/not open to a session's board token/);
    // Only the app's connection, the one that serves captures, may say how the board is drawn.
    await expect(setup.client.call('layout.measured', { boxes: [], expanded: [] })).rejects.toThrow(/only the app's window/);
    expect((await me.connection.call('orchestrator.map', { token: me.token })).unmeasured).toBe(true);
    const { client } = await app(setup);
    const box = { x: 0, y: 0, width: 10, height: 10 };
    for (const params of [
      { boxes: [{ key: 'agent:x', saved: box }], expanded: [] },
      { boxes: [{ key: 'agent:x', saved: box, drawn: { ...box, width: Number.NaN } }], expanded: [] },
      { boxes: [{ key: 7, saved: box, drawn: box }], expanded: [] },
      { boxes: 'all', expanded: [] },
      { boxes: [], expanded: [{ key: 'agent:x', x: 0 }] },
      { boxes: [], expanded: [], away: 'yes' },
      { boxes: [], expanded: [], window: { width: 0, height: 900 } },
      { boxes: [], expanded: [], window: 'wide' },
    ]) {
      await expect(client.call('layout.measured', params as never)).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    }
  });
});

describe('a second orchestrator in a zone the first one arranged', () => {
  /** A lead that arranged its crew's lane in the zone, then ended; and the lead after it there. */
  async function takenOver() {
    const setup = await layoutDaemon();
    const first = await lead(setup, setup.zone.id, 'first');
    const impl = await first.connection.call('orchestrator.spawn', { token: first.token, name: 'menu', role: 'custom', branch: 'acme-199-menu-scroll' });
    await first.connection.call('orchestrator.arrange', { token: first.token });
    const parts = async () => (await setup.client.call('item.list')).filter((item) => typeof item.data.arrange === 'string');
    const before = await parts();
    expect(before.map((item) => item.data.arrange).sort()).toEqual(['issue:ACME-199#label', 'issue:ACME-199#note']);
    const second = await lead(setup, setup.zone.id, 'second');
    return { setup, first, second, impl, parts, before };
  }

  const idsOf = (items: readonly BoardItem[]) => items.map((item) => item.id).sort();
  /** The ticket's lane's parts are the ones the first arrange made, and no lane has two of a part. */
  const expectReused = (now: readonly BoardItem[], before: readonly BoardItem[]) => {
    expect(idsOf(now.filter((item) => String(item.data.arrange).startsWith('issue:ACME-199#')))).toEqual(idsOf(before));
    const keys = now.map((item) => item.data.arrange);
    expect(keys).toEqual([...new Set(keys)]);
  };

  it('reuses the lane label and note the first one made once it has ended, rather than making a second of each', async () => {
    const { setup, first, second, parts, before } = await takenOver();
    await setup.client.call('agent.stop', { sessionId: first.agent.sessionId });
    // A worker of its own, on the same ticket: the same lane as the first one's.
    await second.connection.call('orchestrator.spawn', { token: second.token, name: 'menu-fix', role: 'custom', branch: 'acme-199-menu-fix' });
    await second.connection.call('orchestrator.arrange', { token: second.token });
    expectReused(await parts(), before);
    // Its own now, with no handover.
    const note = before.find((item) => item.kind === 'agent-note')!;
    await second.connection.call('orchestrator.editNote', { token: second.token, id: note.id, text: 'Taken over' });
  });

  it('leaves a live orchestrator its lane label and note', async () => {
    const { setup, first, second, parts, before } = await takenOver();
    await second.connection.call('orchestrator.spawn', { token: second.token, name: 'menu-fix', role: 'custom', branch: 'acme-199-menu-fix' });
    await second.connection.call('orchestrator.arrange', { token: second.token });
    const now = await parts();
    const note = before.find((item) => item.kind === 'agent-note')!;
    // Its own, untouched: neither moved into the second's lane nor rewritten.
    expect(now.find((item) => item.id === note.id)?.data.text).toBe(note.data.text);
    await first.connection.call('orchestrator.editNote', { token: first.token, id: note.id, text: 'Still mine' });
    // The first one's next arrange still finds its own parts there.
    await first.connection.call('orchestrator.arrange', { token: first.token });
    expect(idsOf((await parts()).filter((item) => before.some((part) => part.id === item.id)))).toEqual(idsOf(before));
    expect((await setup.client.call('item.list')).find((item) => item.id === note.id)?.data.text).toBe('Still mine');
  });

  it("takes over the first one's crew and notes once it has ended, then arranges, edits and removes them", async () => {
    const { setup, first, second, impl, parts, before } = await takenOver();
    const note = before.find((item) => item.kind === 'agent-note')!;
    // Not while the first one runs: it hands its crew over itself, or the user does.
    await expect(second.connection.call('orchestrator.handover', { token: second.token, from: first.agent.sessionId, to: second.agent.sessionId })).rejects.toMatchObject({
      code: BOARD_ERROR.outOfScope,
      message: expect.stringContaining('still running'),
    });
    await setup.client.call('agent.stop', { sessionId: first.agent.sessionId });

    const handed = await second.connection.call('orchestrator.handover', { token: second.token, from: first.agent.sessionId, to: second.agent.sessionId });
    expect(handed.crew.map((agent) => [agent.name, agent.spawnedBy])).toEqual([['menu', second.agent.sessionId]]);
    expect(handed.made).toBe(2);
    expect(await lastLine(setup.client)).toMatchObject({ orchestratorId: second.agent.sessionId, action: 'handover', targetName: 'first', outcome: 'done' });

    await second.connection.call('orchestrator.arrange', { token: second.token });
    expectReused(await parts(), before);
    await second.connection.call('orchestrator.editNote', { token: second.token, id: note.id, text: 'Taken over' });
    await second.connection.call('orchestrator.removeNote', { token: second.token, id: note.id });
    expect((await second.connection.call('orchestrator.close', { token: second.token, sessionId: impl.sessionId, remove: true }))).toBeNull();
  });

  it('hands over only its own crew, to one the user started by hand too; the user hands over any', async () => {
    const { setup, first, second } = await takenOver();
    const third = await lead(setup, setup.zone.id, 'third');
    await expect(third.connection.call('orchestrator.handover', { token: third.token, from: first.agent.sessionId, to: second.agent.sessionId })).rejects.toMatchObject({
      code: BOARD_ERROR.outOfScope,
    });
    await expect(setup.client.call('orchestrator.handover', { from: first.agent.sessionId, to: first.agent.sessionId })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    // The first one gives its own to an agent the user started by hand.
    const handed = await first.connection.call('orchestrator.handover', { token: first.token, from: first.agent.sessionId, to: second.agent.sessionId });
    expect(handed.crew.map((agent) => agent.name)).toEqual(['menu']);
    // And the user hands it on again.
    const again = await setup.client.call('orchestrator.handover', { from: second.agent.sessionId, to: third.agent.sessionId });
    expect(again.crew.map((agent) => agent.name)).toEqual(['menu']);
    expect(again.made).toBe(2);
  });
});

describe('a zone on the Spine rule, with an orchestrator', () => {
  const PAD = SPACING_GAPS.normal.padding;
  const positionOf = async (client: DaemonClient, sessionId: string) => (await client.call('agent.list')).find((each) => each.sessionId === sessionId)!.position!;

  it("stands the orchestrator at the left as the lead, its crew in bands right of it, and sets aside the clocks with no room", async () => {
    const setup = await layoutDaemon();
    const { client, zone } = setup;
    const me = await lead(setup, zone.id, 'orch', 'orchestrator' as Agent['role']);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl', role: 'implementer' });
    const impl2 = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl2', role: 'implementer' });
    // The user started the orchestrator, so the rule never moves it: the column is laid where it stands (here clear of
    // the clocks' row along the top, as nothing is laid over it).
    const stands = { x: PAD, y: 300 };
    await client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: zone.id, ...stands });
    await client.call('orchestrator.zoneLayout', { zoneId: zone.id, mode: 'spine' });
    const firstLine = PAD + AGENT_TILE_SIZE.width + SPINE_GAPS.normal.across + SPINE_GAPS.normal.band;
    await vi.waitFor(async () => expect((await positionOf(client, impl.sessionId)).x).toBe(firstLine), { timeout: 5000 });
    // The lead alone in the head column; each of its crew a band of its own, in the first column right of it.
    expect(await positionOf(client, me.agent.sessionId)).toMatchObject(stands);
    expect(await positionOf(client, impl.sessionId)).toMatchObject({ x: firstLine, y: PAD + PERCH_ROOM });
    expect(await positionOf(client, impl2.sessionId)).toMatchObject({ x: firstLine });
    expect((await positionOf(client, impl2.sessionId)).y).toBeGreaterThan(PAD + PERCH_ROOM + AGENT_TILE_SIZE.height);

    // Three of the crew's clocks: one fits along the top with the chip, within the width the tiles take; two are set aside.
    for (const prompt of ['one', 'two', 'three']) {
      const clock = await client.call('clock.add', { place: { zoneId: zone.id, x: 900, y: 500 }, data: { prompt } });
      markMadeBy(setup, clock.id, me.agent.sessionId);
    }
    await client.call('zone.followRule', { id: zone.id, tiles: [] });
    const clocks = (await client.call('item.list')).filter((item) => item.kind === 'clock');
    expect(clocks.map((clock) => clock.data.tucked === true)).toEqual([false, true, true]);
    const width = firstLine + AGENT_TILE_SIZE.width + PAD;
    expect((await client.call('zone.list')).find((each) => each.id === zone.id)!.width).toBe(width);
    // Free again, none is set aside.
    await client.call('orchestrator.zoneLayout', { zoneId: zone.id, mode: 'free' });
    await vi.waitFor(async () => expect((await client.call('item.list')).filter((item) => item.data.tucked === true)).toEqual([]), { timeout: 5000 });
    expect(await client.call('view.get', { key: `spine:${zone.id}` })).toBeNull();
  });

  it("leaves the agents the user started where they are, whoever lays the zone out, until the user drags one onto it", async () => {
    const setup = await layoutDaemon();
    const { client, zone } = setup;
    const me = await lead(setup, zone.id, 'orch', 'orchestrator' as Agent['role']);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl', role: 'implementer' });
    const impl2 = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl2', role: 'implementer' });
    const mine = await userAgent(client, zone.id, 'mine');
    const head = { x: PAD + 300, y: PAD + PERCH_ROOM };
    const aside = { x: PAD, y: 400 };
    await client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: zone.id, ...head });
    await client.call('agent.move', { sessionId: mine.sessionId, zoneId: zone.id, ...aside });
    // Picking Spine lays out the orchestrator's crew, right of where the user's orchestrator stands; the user's own stay put.
    await client.call('orchestrator.zoneLayout', { zoneId: zone.id, mode: 'spine' });
    const firstLine = head.x + AGENT_TILE_SIZE.width + SPINE_GAPS.normal.across + SPINE_GAPS.normal.band;
    await vi.waitFor(async () => expect((await positionOf(client, impl.sessionId)).x).toBe(firstLine), { timeout: 5000 });
    const crew = await positionOf(client, impl.sessionId);
    const stayPut = async () => {
      expect(await positionOf(client, me.agent.sessionId)).toMatchObject(head);
      expect(await positionOf(client, mine.sessionId)).toMatchObject(aside);
    };
    await stayPut();
    // Nor does an agent's arrange, the user's, a Tidy, or a tile going.
    await me.connection.call('orchestrator.arrange', { token: me.token });
    await stayPut();
    await client.call('orchestrator.arrange', { zoneId: zone.id });
    await stayPut();
    await client.call('zone.followRule', { id: zone.id, tiles: [], reflow: true });
    await stayPut();
    await client.call('agent.delete', { sessionId: impl2.sessionId, force: true });
    await new Promise((resolve) => setTimeout(resolve, RULE_SETTLE_MS * 3));
    await stayPut();
    expect(await positionOf(client, impl.sessionId)).toMatchObject(crew);

    // Dragged elsewhere, it stays where it was dropped, still the user's.
    const elsewhere = { x: PAD, y: 480 };
    await client.call('agent.move', { sessionId: mine.sessionId, zoneId: zone.id, ...elsewhere, byHand: true });
    await new Promise((resolve) => setTimeout(resolve, RULE_SETTLE_MS * 3));
    expect(await positionOf(client, mine.sessionId)).toMatchObject(elsewhere);
    // Dropped on a band, it joins: laid out as a band of its own under it, no longer pinned, and kept through a Tidy.
    await client.call('agent.move', { sessionId: mine.sessionId, zoneId: zone.id, x: crew.x + 40, y: crew.y + 20, byHand: true });
    await vi.waitFor(async () => expect((await positionOf(client, mine.sessionId)).x).toBe(firstLine), { timeout: 5000 });
    expect((await positionOf(client, mine.sessionId)).y).toBeGreaterThan(crew.y + AGENT_TILE_SIZE.height);
    expect(await positionOf(client, impl.sessionId)).toMatchObject(crew);
    expect((await client.call('zone.list')).find((each) => each.id === zone.id)!.handPlaced).toEqual([]);
    const joined = await positionOf(client, mine.sessionId);
    await client.call('zone.followRule', { id: zone.id, tiles: [], reflow: true });
    expect(await positionOf(client, mine.sessionId)).toMatchObject({ x: joined.x, y: joined.y });
    expect(await positionOf(client, me.agent.sessionId)).toMatchObject(head);
  });

  it('lays out an agent the user started once it is put back under the rule, and again once one dragged off is dropped back on a band', async () => {
    const setup = await layoutDaemon();
    const { client, zone } = setup;
    const me = await lead(setup, zone.id, 'orch', 'orchestrator' as Agent['role']);
    const impl = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'impl', role: 'implementer' });
    const mine = await userAgent(client, zone.id, 'mine');
    const head = { x: PAD + 300, y: PAD + PERCH_ROOM };
    await client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: zone.id, ...head });
    await client.call('orchestrator.zoneLayout', { zoneId: zone.id, mode: 'spine' });
    const firstLine = head.x + AGENT_TILE_SIZE.width + SPINE_GAPS.normal.across + SPINE_GAPS.normal.band;
    await vi.waitFor(async () => expect((await positionOf(client, impl.sessionId)).x).toBe(firstLine), { timeout: 5000 });
    const crew = await positionOf(client, impl.sessionId);
    const handPlaced = async () => (await client.call('zone.list')).find((each) => each.id === zone.id)!.handPlaced;

    // Dragged off the layout, it stays; put back under the rule, it joins.
    const elsewhere = { x: PAD, y: 480 };
    await client.call('agent.move', { sessionId: mine.sessionId, zoneId: zone.id, ...elsewhere, byHand: true });
    await new Promise((resolve) => setTimeout(resolve, RULE_SETTLE_MS * 3));
    expect(await positionOf(client, mine.sessionId)).toMatchObject(elsewhere);
    await client.call('zone.followRule', { id: zone.id, tiles: [tileSizeKey('agent', mine.sessionId)] });
    expect((await positionOf(client, mine.sessionId)).x).toBe(firstLine);
    expect(await handPlaced()).toEqual([]);
    const joined = await positionOf(client, mine.sessionId);

    // Dragged off again, it stays where it was dropped.
    await client.call('agent.move', { sessionId: mine.sessionId, zoneId: zone.id, ...elsewhere, byHand: true });
    await new Promise((resolve) => setTimeout(resolve, RULE_SETTLE_MS * 3));
    expect(await positionOf(client, mine.sessionId)).toMatchObject(elsewhere);
    // Dropped on a band again, it joins again: back in its place, no longer pinned.
    await client.call('agent.move', { sessionId: mine.sessionId, zoneId: zone.id, x: crew.x + 40, y: crew.y + 20, byHand: true });
    await vi.waitFor(async () => expect(await positionOf(client, mine.sessionId)).toMatchObject({ x: joined.x, y: joined.y }), { timeout: 5000 });
    expect(await handPlaced()).toEqual([]);
    expect(await positionOf(client, impl.sessionId)).toMatchObject(crew);
    // Nudged within its own band, it is left where it was put, as any tile dragged by hand.
    const nudged = { x: joined.x + 30, y: joined.y + 10 };
    await client.call('agent.move', { sessionId: mine.sessionId, zoneId: zone.id, ...nudged, byHand: true });
    await new Promise((resolve) => setTimeout(resolve, RULE_SETTLE_MS * 3));
    expect(await positionOf(client, mine.sessionId)).toMatchObject(nudged);
  });
  it('lays its crew clear of every expanded tile at its expanded size: pinned but not open, and hidden while its session window is open', async () => {
    const key = (agent: Agent) => tileSizeKey('agent', agent.sessionId);
    const setup = await layoutDaemon();
    const { client, zone } = setup;
    const me = await lead(setup, zone.id, 'orch', 'orchestrator' as Agent['role']);
    const pinned = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'pinned', role: 'implementer' });
    const windowed = await me.connection.call('orchestrator.spawn', { token: me.token, name: 'windowed', role: 'implementer' });
    const crew: Agent[] = [];
    for (const name of ['one', 'two', 'three']) crew.push(await me.connection.call('orchestrator.spawn', { token: me.token, name, role: 'implementer' }));
    await client.call('agent.move', { sessionId: me.agent.sessionId, zoneId: zone.id, x: PAD, y: PAD + PERCH_ROOM });
    await client.call('orchestrator.zoneLayout', { zoneId: zone.id, mode: 'spine' });
    const firstLine = PAD + AGENT_TILE_SIZE.width + SPINE_GAPS.normal.across + SPINE_GAPS.normal.band;
    await vi.waitFor(async () => expect((await positionOf(client, crew[0]!.sessionId)).x).toBeGreaterThanOrEqual(firstLine), { timeout: 5000 });
    // Pinned where the first band stood, at the size it was last let go at, and not open just now (the app has yet to
    // open it again); the other expanded, then taken by its session window, so it opens again once that closes.
    const pinnedSize = { width: 1100, height: 660 };
    const windowedSize = { width: 1000, height: 640 };
    await client.call('agent.move', { sessionId: pinned.sessionId, zoneId: zone.id, x: firstLine, y: PAD + PERCH_ROOM });
    await client.call('orchestrator.pinExpanded', { sessionId: pinned.sessionId, pinned: true });
    await client.call('view.set', { key: 'expandedTiles.sizes', value: { [key(pinned)]: pinnedSize } });
    await client.call('view.set', { key: 'expandedTiles', value: [] });
    await client.call('view.set', { key: 'expandedTiles.hidden', value: [{ id: key(windowed), ...windowedSize }] });

    await client.call('orchestrator.arrange', { zoneId: zone.id });
    const rects = await rectsIn(client, zone.id);
    rects.set('pinned', { ...rects.get('pinned')!, ...pinnedSize });
    rects.set('windowed', { ...rects.get('windowed')!, ...windowedSize });
    expectNoOverlap(rects);
    // Nothing moves when it lays the zone out again.
    await client.call('orchestrator.arrange', { zoneId: zone.id });
    const again = await rectsIn(client, zone.id);
    for (const name of ['one', 'two', 'three', 'orch']) expect(again.get(name)).toEqual(rects.get(name));
    // Its session window closed, the tile opens again at the same size: the rule finds the room already kept, and moves nothing.
    await client.call('view.set', { key: 'expandedTiles.hidden', value: [] });
    await client.call('view.set', { key: 'expandedTiles', value: [{ id: key(windowed), ...windowedSize }] });
    await new Promise((resolve) => setTimeout(resolve, RULE_SETTLE_MS * 3));
    const reopened = await rectsIn(client, zone.id);
    const at = ({ x, y }: Rect) => ({ x, y });
    for (const name of ['one', 'two', 'three', 'orch', 'windowed', 'pinned']) expect(at(reopened.get(name)!)).toEqual(at(rects.get(name)!));
  });
});

describe('an agent on a board of its own', () => {
  it('puts the notes, shapes and zones it makes on its board, not on the board last opened', async () => {
    const setup = await layoutDaemon();
    const side = await setup.client.call('boards.create', { name: 'Side', defaultRepo: setup.repo });
    const agent = await setup.client.call('agent.spawn', { zoneId: null, position: { x: 4000, y: 0 }, boardId: side.id, name: 'loose', prompt: 'Print your board identity', ...SIZE });
    await setup.client.call('session.attach', { sessionId: agent.sessionId });
    await setup.recorder.waitForText(agent.sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(setup.recorder.screenText(agent.sessionId))![1]!;
    const connection = await connectTestClient(setup.daemon);
    await connection.call('board.identify', { token });
    expect(agent.boardId).toBe(side.id);

    const note = await connection.call('orchestrator.addNote', { token, text: 'loose note' });
    const shape = await connection.call('orchestrator.addShape', { token, shape: 'rectangle', text: 'A', zoneId: null });
    const group = await connection.call('orchestrator.addZone', { token, name: 'mine' });

    expect([note.zoneId, note.boardId]).toEqual([null, side.id]);
    expect([shape.zoneId, shape.boardId]).toEqual([null, side.id]);
    expect(group.boardId).toBe(side.id);
  });
});
