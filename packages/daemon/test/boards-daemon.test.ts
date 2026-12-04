// Boards through a real daemon: the boards.* methods over the socket, every zone, agent, shell and item landing on a
// board and saying which in its events, and a new agent starting in its board's default repo.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { createMemoryCredentialStore } from '@agent-board/tracker/testing';
import {
  RPC_ERROR,
  zoneSnapshot,
  type AgentRemovedEvent,
  type BoardsChangedEvent,
  type ItemRemovedEvent,
  type ShellRemovedEvent,
  type ZoneRemovedEvent,
} from '../src/protocol.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 100, rows: 30 };
const at = { x: 40, y: 80 };

async function boardDaemon() {
  const daemon = await startTestDaemon({
    worktreesDir: tempDataDir(),
    scratchDir: join(tempDataDir(), 'scratch'),
    agentEnv: fakeHarnessEnv({ scenario: 'output', home: tempDataDir(), idleNotifyMs: 200 }),
    credentials: createMemoryCredentialStore(),
  });
  const client = await connectTestClient(daemon);
  const other = await connectTestClient(daemon);
  const [myBoard] = await client.call('boards.list');
  return { client, other, recorder: recordEvents(other), myBoard: myBoard! };
}

describe('boards over the socket', () => {
  it('creates, renames, reorders and mutes boards, and tells every client', async () => {
    const { client, recorder, myBoard } = await boardDaemon();

    const work = await client.call('boards.create', { name: 'Work', color: '#12b886' });
    await recorder.waitFor((event): event is BoardsChangedEvent => event.type === 'boards.changed');
    const renamed = await client.call('boards.update', { id: work.id, name: 'Day job' });
    await client.call('boards.reorder', { ids: [work.id, myBoard.id] });
    const muted = await client.call('boards.setMuted', { id: myBoard.id, muted: true });

    expect(renamed).toMatchObject({ id: work.id, name: 'Day job', color: '#12b886' });
    expect(muted.muted).toBe(true);
    expect((await client.call('boards.list')).map((board) => [board.name, board.muted])).toEqual([
      ['Day job', false],
      ['My board', true],
    ]);
    expect(recorder.events.filter((event) => event.type === 'boards.changed').length).toBeGreaterThanOrEqual(4);
  });
});

describe('rows on a board', () => {
  it('puts a zone, a shell and an item on the board asked for, and says so as each goes', async () => {
    const { client, recorder } = await boardDaemon();
    const work = await client.call('boards.create', { name: 'Work' });

    const zone = await client.call('zone.addUnbound', { name: 'Ideas', x: 0, y: 0, boardId: work.id });
    const shell = await client.call('shell.create', { zoneId: null, position: at, boardId: work.id });
    const item = await client.call('item.create', { kind: 'sticky', zoneId: null, x: 0, y: 0, width: 200, height: 120, data: { text: 'Plan', color: '#ffd43b' }, boardId: work.id });
    const zoned = await client.call('shell.create', { zoneId: zone.id });

    expect([zone.boardId, shell.boardId, item.boardId, zoned.boardId]).toEqual([work.id, work.id, work.id, work.id]);
    await client.call('shell.delete', { shellId: shell.id });
    await client.call('item.delete', { id: item.id });
    await client.call('shell.delete', { shellId: zoned.id });
    await client.call('zone.remove', { id: zone.id });
    await recorder.waitFor((event): event is ZoneRemovedEvent => event.type === 'zone.removed');
    expect(recorder.events.find((event): event is ShellRemovedEvent => event.type === 'shell.removed' && event.shellId === shell.id)?.boardId).toBe(work.id);
    expect(recorder.events.find((event): event is ItemRemovedEvent => event.type === 'item.removed')?.boardId).toBe(work.id);
    expect(recorder.events.find((event): event is ZoneRemovedEvent => event.type === 'zone.removed')?.boardId).toBe(work.id);
  });

  it('puts a row given no board on the board last opened', async () => {
    const { client, myBoard } = await boardDaemon();
    const work = await client.call('boards.create', { name: 'Work' });

    const before = await client.call('shell.create', { zoneId: null, position: at });
    await client.call('boards.open', { id: work.id });
    const after = await client.call('shell.create', { zoneId: null, position: at });

    expect([before.boardId, after.boardId]).toEqual([myBoard.id, work.id]);
  });

  it("puts an agent's tab on the agent's board", async () => {
    const { client } = await boardDaemon();
    const work = await client.call('boards.create', { name: 'Work' });
    const tile = await client.call('shell.create', { zoneId: null, position: at, boardId: work.id });

    const tab = await client.call('shell.createTab', { owner: { kind: 'shell', id: tile.id } });

    expect(tab.boardId).toBe(work.id);
  });

  it("refuses a tile moved into a zone on another board, which boards.moveItems does instead", async () => {
    const { client } = await boardDaemon();
    const work = await client.call('boards.create', { name: 'Work' });
    const there = await client.call('zone.addUnbound', { name: 'There', x: 0, y: 0, boardId: work.id });
    const shell = await client.call('shell.create', { zoneId: null, position: at });

    await expect(client.call('shell.move', { shellId: shell.id, zoneId: there.id, x: 10, y: 10 })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: expect.stringMatching(/boards\.moveItems/),
    });
    await client.call('boards.moveItems', { to: work.id, shells: [shell.id] });
    const moved = await client.call('shell.move', { shellId: shell.id, zoneId: there.id, x: 10, y: 10 });

    expect(moved).toMatchObject({ zoneId: there.id, boardId: work.id });
  });

  it('brings a zone back on the board it was on, or on the board last opened once that board has gone', async () => {
    const { client, myBoard } = await boardDaemon();
    const work = await client.call('boards.create', { name: 'Work' });
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', x: 0, y: 0, boardId: work.id });
    await client.call('zone.remove', { id: zone.id });
    expect(await client.call('zone.restore', zoneSnapshot(zone))).toMatchObject({ boardId: work.id });

    await client.call('zone.remove', { id: zone.id });
    await client.call('boards.delete', { id: work.id });
    expect(await client.call('zone.restore', zoneSnapshot(zone))).toMatchObject({ boardId: myBoard.id });
  });

  it("takes an item onto a huddle's board on another board only when no line joins it", async () => {
    const { client, myBoard } = await boardDaemon();
    const work = await client.call('boards.create', { name: 'Work' });
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, boardId: work.id });
    const chat = await client.call('agent.spawn', { zoneId: zone.id, name: 'chat', huddleChat: true, ...SIZE });
    const sticky = { kind: 'sticky', zoneId: null, width: 200, height: 120, data: { text: 'Plan', color: '#ffd43b' } } as const;
    const joined = await client.call('item.create', { ...sticky, x: 0, y: 0 });
    const other = await client.call('item.create', { ...sticky, x: 400, y: 0 });
    await client.call('connector.create', { from: { type: 'item', id: joined.id, side: 'right' }, to: { type: 'item', id: other.id, side: 'left' } });

    await expect(client.call('item.update', { id: joined.id, huddle: chat.sessionId, zoneId: null, x: 0, y: 0 })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    const free = await client.call('item.create', { ...sticky, x: 800, y: 0 });
    const onHuddle = await client.call('item.update', { id: free.id, huddle: chat.sessionId, zoneId: null, x: 0, y: 0 });

    expect((await client.call('item.list')).find((item) => item.id === joined.id)?.boardId).toBe(myBoard.id);
    expect(onHuddle).toMatchObject({ huddle: chat.sessionId, boardId: work.id });
  });
});

describe('agents on a board', () => {
  it("start loose in the board's default repo, on that board, and say which board as they go", async () => {
    const { client, recorder } = await boardDaemon();
    const repo = tempRepo();
    const work = await client.call('boards.create', { name: 'Work', defaultRepo: repo, defaultFolder: 'apps/web' });

    const agent = await client.call('agent.spawn', { zoneId: null, boardId: work.id, prompt: 'Go', position: at, ...SIZE });

    expect(agent).toMatchObject({ boardId: work.id, repoRoot: repo, cwd: join(agent.worktree, 'apps', 'web') });
    await client.call('agent.delete', { sessionId: agent.sessionId, force: true });
    const removed = await recorder.waitFor((event): event is AgentRemovedEvent => event.type === 'agent.removed');
    expect(removed.boardId).toBe(work.id);
  });

  it("start as a huddle's chat on the board asked for, and keep it", async () => {
    const { client } = await boardDaemon();
    const repo = tempRepo();
    const work = await client.call('boards.create', { name: 'Work', defaultRepo: repo });

    const chat = await client.call('agent.spawn', { zoneId: null, boardId: work.id, huddleChat: true, prompt: 'Go', position: at, ...SIZE });

    expect(chat).toMatchObject({ boardId: work.id, huddleChat: true });
    expect((await client.call('agent.list')).find((agent) => agent.sessionId === chat.sessionId)).toMatchObject({ boardId: work.id, huddleChat: true });
  });

  it('close with their board when it is deleted closing them, keeping their worktrees, or move with it to another', async () => {
    const { client, myBoard } = await boardDaemon();
    const repo = tempRepo();
    const work = await client.call('boards.create', { name: 'Work', defaultRepo: repo });
    const moving = await client.call('boards.create', { name: 'Moving', defaultRepo: repo });
    const closing = await client.call('agent.spawn', { zoneId: null, boardId: work.id, prompt: 'Go', position: at, ...SIZE });
    const staying = await client.call('agent.spawn', { zoneId: null, boardId: moving.id, prompt: 'Go', position: at, ...SIZE });
    writeFileSync(join(closing.worktree, 'notes.md'), 'work in progress\n');

    await client.call('boards.delete', { id: work.id, close: true });
    await client.call('boards.delete', { id: moving.id, move: myBoard.id });

    expect((await client.call('agent.list')).map((agent) => [agent.sessionId, agent.boardId])).toEqual([[staying.sessionId, myBoard.id]]);
    expect(existsSync(join(closing.worktree, 'notes.md'))).toBe(true);
    expect((await client.call('boards.list')).map((board) => board.id)).toEqual([myBoard.id]);
  });

  it('still ask for a repo on a board with no default one', async () => {
    const { client } = await boardDaemon();

    await expect(client.call('agent.spawn', { zoneId: null, prompt: 'Go', position: at, ...SIZE })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: expect.stringMatching(/pick a repo/),
    });
  });

  it("go on their zone's board, and refuse a call naming another", async () => {
    const { client, myBoard } = await boardDaemon();
    const repo = tempRepo();
    const work = await client.call('boards.create', { name: 'Work' });
    const zone = await client.call('zone.add', { path: repo, x: 0, y: 0, boardId: work.id });

    const agent = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Go', ...SIZE });

    expect(agent.boardId).toBe(work.id);
    await expect(client.call('agent.spawn', { zoneId: zone.id, boardId: myBoard.id, prompt: 'Go', ...SIZE })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
    });
  });
});
