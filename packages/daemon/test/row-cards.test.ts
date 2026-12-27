import { describe, expect, it, vi } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { runBoardCommand } from '../src/board-cli.ts';
import { createRowCards } from '../src/row-cards.ts';
import { tilesTop, zoneTopRow } from '../src/zone-top-row.ts';
import {
  CLOCK_FOLDED_SIZE,
  CLOCK_SIZE,
  LIST_CARD_FOLDED_SIZE,
  QUEUE_CARD_SIZE,
  TODO_CARD_SIZE,
  TODO_PILL_SIZE,
  type BoardItem,
  type CreateItemParams,
} from '../src/protocol.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const OPEN_QUEUE = { width: 420, height: 500 };
const queueData = { title: 'Jobs', madeBy: { kind: 'user' }, noAgents: false, count: 0, audience: 'agents' };
const clockData = { cron: '0 9 * * 1-5', enabled: true, does: 'message', agent: null, hibernate: false, prompt: '', fresh: { harness: 'claude', model: null, role: null, closeWhenDone: true }, result: 'history', handoffTo: null, folded: false };

async function board() {
  const dataDir = tempDataDir();
  const daemon = await startTestDaemon({ dataDir, worktreesDir: tempDataDir(), agentEnv: fakeHarnessEnv({ scenario: 'ask-plan', home: tempDataDir() }) });
  const client = await connectTestClient(daemon);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, width: 1400, height: 1200, name: 'storefront' });
  const make = (fields: Partial<CreateItemParams> = {}) =>
    client.call('item.create', { kind: 'queue', zoneId: zone.id, x: 40, y: 60, ...OPEN_QUEUE, data: { ...queueData }, ...fields });
  const read = async (id: string) => (await client.call('item.list')).find((item) => item.id === id)!;
  const rowNow = async () => zoneTopRow((await client.call('zone.list')).find((each) => each.id === zone.id)!, await client.call('item.list'));
  /** Sets the setting. As it goes on, waits for a card made last in the row to fold: they fold in turn, after the setting is saved. */
  const fold = async (on: boolean) => {
    const last = on && !(await client.call('settings.get')).foldRowCards ? await make({ data: { ...queueData, title: 'Last' } }) : undefined;
    await client.call('settings.set', { foldRowCards: on });
    if (last === undefined) return;
    await vi.waitFor(async () => expect((await read(last.id)).data.folded).toBe(true));
    await client.call('item.delete', { id: last.id });
  };
  /** Starts an agent in the zone and gives the environment its shell has. */
  const start = async () => {
    const recorder = recordEvents(client);
    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'claude', prompt: 'Print your board identity', name: 'Impl', cols: 120, rows: 40 });
    await client.call('session.attach', { sessionId: agent.sessionId });
    await recorder.waitForText(agent.sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(agent.sessionId))![1]!;
    return { agent, env: { AGENT_BOARD_SOCKET: daemon.socketPath, AGENT_BOARD_IDENTITY: token } };
  };
  return { daemon, dataDir, client, zone, start, make, read, rowNow, fold };
}

const sizeOf = ({ width, height }: BoardItem) => ({ width, height });

describe('folding the cards in the top row', () => {
  it('folds what is open in the row as it is switched on, so the tiles start close under it, and keeps the open size', async () => {
    const { zone, make, read, rowNow, fold } = await board();
    const queue = await make();
    const clock = await make({ kind: 'clock', ...CLOCK_SIZE, data: { ...clockData } });
    const list = await make({ kind: 'todo', ...TODO_CARD_SIZE, data: { owner: { kind: 'user' }, lines: [] } });
    const before = tilesTop(await rowNow(), zone.spacing);

    await fold(true);

    expect(await read(queue.id)).toMatchObject({ ...LIST_CARD_FOLDED_SIZE, data: { folded: true, openSize: OPEN_QUEUE } });
    expect(await read(clock.id)).toMatchObject({ ...CLOCK_FOLDED_SIZE, data: { folded: true } });
    expect(await read(list.id)).toMatchObject({ ...TODO_PILL_SIZE, data: { folded: true, openSize: TODO_CARD_SIZE } });
    expect(before - tilesTop(await rowNow(), zone.spacing)).toBe(OPEN_QUEUE.height - LIST_CARD_FOLDED_SIZE.height);
  });

  it('leaves the cards that are in no row: loose, dragged out of it, or of a kind the zone puts elsewhere', async () => {
    const { client, zone, make, read, fold } = await board();
    await client.call('zone.configure', { id: zone.id, placements: { todos: 'sidebar' } });
    const aside = await make({ kind: 'todo', ...TODO_CARD_SIZE, data: { owner: { kind: 'user' }, lines: [] } });
    const loose = await make({ zoneId: null, x: 3000 });
    const dragged = await make({ data: { ...queueData, placedByHand: true } });
    await fold(true);
    for (const { id } of [loose, dragged]) expect(await read(id)).toMatchObject(OPEN_QUEUE);
    expect(await read(aside.id)).toMatchObject(TODO_CARD_SIZE);
  });

  it('keeps a card opened by hand open, through another save of the setting and a tidy, and unfolds nothing as it goes off', async () => {
    const { client, zone, make, read, fold } = await board();
    const opened = await make();
    const left = await make();
    await fold(true);
    await client.call('item.update', { id: opened.id, ...OPEN_QUEUE, data: { folded: false } });

    await fold(true);
    await client.call('settings.set', { arrangeSpacing: 'compact' });
    await client.call('orchestrator.arrange', { zoneId: zone.id, all: true });
    expect(await read(opened.id)).toMatchObject({ ...OPEN_QUEUE, data: { folded: false } });

    await fold(false);
    expect((await read(left.id)).data.folded).toBe(true);
    expect(sizeOf(await read(opened.id))).toEqual(OPEN_QUEUE);
  });

  it('starts the cards an agent adds to the row folded while it is on, and open while it is off', async () => {
    const { client, zone, start, fold } = await board();
    const { agent, env } = await start();
    expect(await runBoardCommand('queue', ['new', 'Before'], { out: () => {}, err: () => {}, env })).toBe(0);
    await fold(true);
    expect(await runBoardCommand('queue', ['new', 'After'], { out: () => {}, err: () => {}, env })).toBe(0);
    expect(await runBoardCommand('remind', ['Send the PR'], { out: () => {}, err: () => {}, env })).toBe(0);
    await client.call('clock.add', { place: { beside: agent.sessionId }, data: { prompt: 'Check in' } });

    const items = (await client.call('item.list')).filter((item) => item.zoneId === zone.id);
    const named = (title: string) => items.find((item) => item.data.title === title)!;
    // Open while it was off, "Before" was folded as it went on.
    expect(named('Before')).toMatchObject({ ...LIST_CARD_FOLDED_SIZE, data: { openSize: QUEUE_CARD_SIZE } });
    expect(named('After')).toMatchObject({ ...LIST_CARD_FOLDED_SIZE, data: { folded: true } });
    expect(items.find((item) => item.kind === 'todo')).toMatchObject({ ...TODO_PILL_SIZE, data: { folded: true } });
    expect(items.find((item) => item.kind === 'clock')).toMatchObject({ ...CLOCK_FOLDED_SIZE, data: { folded: true, prompt: 'Check in' } });
  });

  it('leaves a card the user adds by hand open while it is on, as they made it to fill it in', async () => {
    const { make, read, fold } = await board();
    await fold(true);
    expect(await read((await make()).id)).toMatchObject(OPEN_QUEUE);
  });

  it('logs a read that fails as it is switched on, and throws nothing', async () => {
    const lines: string[] = [];
    const cards = createRowCards({ call: () => Promise.reject(new Error('the database is closed')), on: () => true, log: (line) => lines.push(line) });
    await cards.foldOpen();
    expect(lines).toEqual(['could not fold the cards in top rows: the database is closed']);
  });

  it('folds nothing again when the daemon restarts with it on', async () => {
    const { daemon, dataDir, make, fold } = await board();
    await fold(true);
    const opened = await make();
    await daemon.stop();
    const again = await connectTestClient(await startTestDaemon({ dataDir }));
    expect((await again.call('settings.get')).foldRowCards).toBe(true);
    expect((await again.call('item.list')).find((item) => item.id === opened.id)).toMatchObject(OPEN_QUEUE);
  });
});
