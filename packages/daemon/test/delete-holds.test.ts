// A deleted session held behind an Undo, through a real daemon: the tile leaves the board at once, and nothing of it is
// removed until the time is up.
import { constants, copyFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { daemonPaths } from '../src/paths.ts';
import { AGENT_TILE_SIZE } from '../src/board-layout.ts';
import { createDeleteHolds } from '../src/delete-holds.ts';
import { paneIds } from '../src/pane-layout.ts';
import { foregroundOf, isRunningSomething } from '../src/foreground.ts';
import { AGENT_ERROR, RPC_ERROR, TILE_DELETE_UNDO_MS, type AgentUpdatedEvent, type HookEvent, type ShellUpdatedEvent } from '../src/protocol.ts';
import { at, listsNaming, setup, SIZE } from './delete-holds-setup.ts';
import { createFakeClock } from './fake-clock.ts';
import { connectTestClient, recordEvents, tempDataDir, tempRepo } from './helpers.ts';

describe('an ended shell deleted with an Undo', () => {
  it('leaves the board at once, and comes back as it was', async () => {
    const { client, recorder, endedShell } = await setup();
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const shell = await endedShell(zone.id);

    const held = await client.call('shell.delete', { shellId: shell.id, undoable: true });

    expect(await client.call('shell.list')).toEqual([]);
    await recorder.waitFor((event): event is typeof event => event.type === 'shell.removed' && event.shellId === shell.id);

    await client.call('tile.undoDelete', { undo: held!.undo });

    expect(await client.call('shell.list')).toEqual([shell]);
    // Its last tile event: its process's own exit can still land after it.
    expect(recorder.events.filter((event) => event.type.startsWith('shell.')).at(-1)).toEqual({ type: 'shell.updated', shell });
  });

  it('is removed for good once its time is up, told once, and can no longer be put back', async () => {
    const { client, clock, endedShell, rowsOf, removedCount } = await setup();
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const shell = await endedShell(zone.id);
    const held = await client.call('shell.delete', { shellId: shell.id, undoable: true });

    clock.advance(TILE_DELETE_UNDO_MS - 1);
    expect(rowsOf('shells', shell.id)).toBe(1);
    clock.advance(1);

    await vi.waitFor(() => expect(rowsOf('shells', shell.id)).toBe(0));
    await expect(client.call('tile.undoDelete', { undo: held!.undo })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams, message: expect.stringContaining('its ten seconds are up') });
    expect(await client.call('shell.list')).toEqual([]);
    expect(removedCount(shell.id)).toBe(1);
  });

  it('is removed before the daemon stops, and is not back at the next start', async () => {
    const { client, daemon, dataDir, endedShell, rowsOf } = await setup();
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const shell = await endedShell(zone.id);
    await client.call('shell.delete', { shellId: shell.id, undoable: true });

    await daemon.stop();

    expect(rowsOf('shells', shell.id)).toBe(0);
    const next = await setup(dataDir);
    expect(await next.client.call('shell.list')).toEqual([]);
  });

  it('is removed with another held at the same time before the daemon stops', async () => {
    const { client, daemon, dataDir, endedShell, endedAgent, rowsOf } = await setup();
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const [shell, agent] = [await endedShell(zone.id), await endedAgent(group.id)];
    await client.call('shell.delete', { shellId: shell.id, undoable: true });
    await client.call('agent.delete', { sessionId: agent.sessionId, undoable: true });
    expect([rowsOf('shells', shell.id), rowsOf('agents', agent.sessionId)]).toEqual([1, 1]);

    await daemon.stop();

    expect([rowsOf('shells', shell.id), rowsOf('agents', agent.sessionId)]).toEqual([0, 0]);
    const next = await setup(dataDir);
    expect([await next.client.call('shell.list'), await next.client.call('agent.list')]).toEqual([[], []]);
  });

  it('is held apart from another deleted at once: undoing one leaves the other to go', async () => {
    const { client, clock, endedShell, rowsOf } = await setup();
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const [one, two] = [await endedShell(zone.id), await endedShell(zone.id)];

    const [first, second] = await Promise.all([one, two].map((shell) => client.call('shell.delete', { shellId: shell.id, undoable: true })));
    expect(first!.undo).not.toBe(second!.undo);
    await client.call('tile.undoDelete', { undo: first!.undo });
    clock.advance(TILE_DELETE_UNDO_MS);

    await vi.waitFor(() => expect(rowsOf('shells', two.id)).toBe(0));
    expect(await client.call('shell.list')).toEqual([one]);
  });

  it('is one delete when asked twice, with one Undo', async () => {
    const { client, endedShell } = await setup();
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const shell = await endedShell(zone.id);

    const [first, second] = await Promise.all([1, 2].map(() => client.call('shell.delete', { shellId: shell.id, undoable: true })));

    expect(second).toEqual(first);
    await client.call('tile.undoDelete', { undo: first!.undo });
    expect(await client.call('shell.list')).toEqual([shell]);
  });

  it('does not keep its board from being deleted', async () => {
    const { client, endedShell, rowsOf } = await setup();
    const board = await client.call('boards.create', { name: 'Side' });
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, boardId: board.id });
    const shell = await endedShell(zone.id);
    expect(shell.boardId).toBe(board.id);
    await client.call('shell.delete', { shellId: shell.id, undoable: true });

    await client.call('boards.delete', { id: board.id });

    expect(rowsOf('shells', shell.id)).toBe(0);
    expect((await client.call('boards.list')).map(({ id }) => id)).not.toContain(board.id);
  });

  it('can still be put back after a delete of its board that was refused, or was undone', async () => {
    const { client, endedShell, rowsOf } = await setup();
    const board = await client.call('boards.create', { name: 'Side' });
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, boardId: board.id });
    const shell = await endedShell(zone.id);
    const { undo } = (await client.call('shell.delete', { shellId: shell.id, undoable: true }))!;

    const running = await client.call('shell.create', { zoneId: zone.id });
    await expect(client.call('boards.delete', { id: board.id })).rejects.toThrow('Side still has 1 shell:');
    expect(rowsOf('shells', shell.id)).toBe(1);
    await client.call('shell.delete', { shellId: running.id });
    const deleted = await client.call('boards.delete', { id: board.id, undoable: true });
    expect(rowsOf('shells', shell.id)).toBe(1);
    await client.call('boards.undoDelete', { undo: deleted.undo! });

    await client.call('tile.undoDelete', { undo });
    expect(await client.call('shell.list')).toEqual([shell]);
  });

  it('is whole and back on the board after a crash of the daemon', async () => {
    const { client, dataDir, endedShell, endedAgent } = await setup();
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const [shell, agent] = [await endedShell(zone.id), await endedAgent(group.id)];
    await client.call('shell.delete', { shellId: shell.id, undoable: true });
    await client.call('agent.delete', { sessionId: agent.sessionId, undoable: true });

    // What a daemon that never got to stop leaves on disk, read as the next one would find it.
    const crashed = tempDataDir();
    const db = new DatabaseSync(daemonPaths(dataDir).database, { readOnly: true });
    db.prepare('VACUUM INTO ?').run(daemonPaths(crashed).database);
    db.close();
    const next = await setup(crashed);

    expect((await next.client.call('shell.list')).map(({ id, zoneId, position }) => ({ id, zoneId, position }))).toEqual([{ id: shell.id, zoneId: zone.id, position: shell.position }]);
    expect((await next.client.call('agent.list')).map(({ sessionId, zoneId, position }) => ({ sessionId, zoneId, position }))).toEqual([
      { sessionId: agent.sessionId, zoneId: group.id, position: agent.position },
    ]);
  });
});

describe("a huddle's helper deleted with an Undo, and then its chat", () => {
  async function huddle() {
    const all = await setup();
    const { client, clock, recorder } = all;
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const start = async (name: string, params: { huddleChat?: true; huddle?: string }) => {
      const { sessionId } = await client.call('agent.spawn', { zoneId: group.id, name, prompt: 'Plan it', ...params, ...SIZE });
      await recorder.waitFor((event): event is HookEvent => event.type === 'hook' && event.sessionId === sessionId && event.event === 'Stop');
      return sessionId;
    };
    const chat = await start('chat', { huddleChat: true });
    const helper = await start('helper', { huddle: chat });
    for (const sessionId of [helper, chat]) await client.call('agent.stop', { sessionId });
    const undoHelper = (await client.call('agent.delete', { sessionId: helper, undoable: true }))!.undo;
    clock.advance(TILE_DELETE_UNDO_MS / 2);
    const undoChat = (await client.call('agent.delete', { sessionId: chat, undoable: true }))!.undo;
    const shown = async () => (await client.call('agent.list')).map((agent) => agent.sessionId).sort();
    return { ...all, chat, helper, undoHelper, undoChat, shown };
  }

  it('puts back only the helper when that is put back, and it stays, in no huddle, once the chat is gone', async () => {
    const { client, clock, chat, helper, undoHelper, undoChat, shown, rowsOf } = await huddle();
    expect(await shown()).toEqual([]);

    await client.call('tile.undoDelete', { undo: undoHelper });
    expect(await shown()).toEqual([helper]);

    clock.advance(TILE_DELETE_UNDO_MS);
    await vi.waitFor(() => expect(rowsOf('agents', chat)).toBe(0));
    await expect(client.call('tile.undoDelete', { undo: undoChat })).rejects.toThrow('its ten seconds are up');
    expect(await client.call('agent.list')).toMatchObject([{ sessionId: helper, huddle: null }]);
  });

  it('puts back each by its own Undo, in either order', async () => {
    const { client, clock, chat, helper, undoHelper, undoChat, shown, rowsOf } = await huddle();

    await client.call('tile.undoDelete', { undo: undoChat });
    expect(await shown()).toEqual([chat]);
    await client.call('tile.undoDelete', { undo: undoHelper });

    clock.advance(TILE_DELETE_UNDO_MS);
    expect(await client.call('agent.list')).toEqual(expect.arrayContaining([expect.objectContaining({ sessionId: chat }), expect.objectContaining({ sessionId: helper, huddle: chat })]));
    expect([rowsOf('agents', chat), rowsOf('agents', helper)]).toEqual([1, 1]);
  });

  it('leaves the helper to go in its own time when the chat is put back, and never shows it meanwhile', async () => {
    const { client, clock, chat, helper, undoHelper, undoChat, shown, rowsOf } = await huddle();

    await client.call('tile.undoDelete', { undo: undoChat });
    expect(await shown()).toEqual([chat]);

    clock.advance(TILE_DELETE_UNDO_MS / 2);
    await vi.waitFor(() => expect(rowsOf('agents', helper)).toBe(0));
    await expect(client.call('tile.undoDelete', { undo: undoHelper })).rejects.toThrow('its ten seconds are up');
    expect(await shown()).toEqual([chat]);
  });

  it('removes each when its own time is up', async () => {
    const { clock, chat, helper, rowsOf } = await huddle();

    clock.advance(TILE_DELETE_UNDO_MS / 2);
    await vi.waitFor(() => expect(rowsOf('agents', helper)).toBe(0));
    expect(rowsOf('agents', chat)).toBe(1);

    clock.advance(TILE_DELETE_UNDO_MS / 2);
    await vi.waitFor(() => expect(rowsOf('agents', chat)).toBe(0));
  });

  it('leaves the helper held when its chat goes at once, its Undo still good', async () => {
    const { client, clock, chat, helper, undoHelper, undoChat, rowsOf } = await huddle();
    await client.call('tile.undoDelete', { undo: undoChat });

    await client.call('agent.delete', { sessionId: chat, force: true });
    expect([rowsOf('agents', chat), rowsOf('agents', helper)]).toEqual([0, 1]);

    await client.call('tile.undoDelete', { undo: undoHelper });
    clock.advance(TILE_DELETE_UNDO_MS);
    expect(await client.call('agent.list')).toMatchObject([{ sessionId: helper, huddle: null }]);
  });

  it('is the chat\'s delete when the chat went first: one Undo for both, and one end', async () => {
    const { client, clock, chat, helper, undoHelper, undoChat, shown, rowsOf } = await huddle();
    for (const undo of [undoHelper, undoChat]) await client.call('tile.undoDelete', { undo });
    const deleteHeld = async (sessionId: string) => (await client.call('agent.delete', { sessionId, undoable: true }))!.undo;

    const undo = await deleteHeld(chat);
    expect(await deleteHeld(helper)).toBe(undo);
    await client.call('tile.undoDelete', { undo });
    expect(await shown()).toEqual([chat, helper].sort());

    await deleteHeld(chat);
    clock.advance(TILE_DELETE_UNDO_MS);
    await vi.waitFor(() => expect([rowsOf('agents', chat), rowsOf('agents', helper)]).toEqual([0, 0]));
  });
});

describe('a delete that is not held', () => {
  it('goes at once for an ended agent with a tab still running', async () => {
    const { client, endedAgent, rowsOf } = await setup();
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const agent = await endedAgent(group.id);
    await client.call('shell.createTab', { owner: { kind: 'agent', id: agent.sessionId } });

    expect(await client.call('agent.delete', { sessionId: agent.sessionId, undoable: true })).toBeNull();

    expect(rowsOf('agents', agent.sessionId)).toBe(0);
  });

  it('goes at once for a shell with a pane running, and for a caller that asks for no Undo', async () => {
    const { client, endedShell, rowsOf } = await setup();
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const running = await client.call('shell.create', { zoneId: zone.id });
    const ended = await endedShell(zone.id);

    expect(await client.call('shell.delete', { shellId: running.id, undoable: true })).toBeNull();
    expect(await client.call('shell.delete', { shellId: ended.id })).toBeNull();

    expect([rowsOf('shells', running.id), rowsOf('shells', ended.id)]).toEqual([0, 0]);
  });

  it('goes at once for an agent that runs, or owns a worktree', async () => {
    const { client, rowsOf } = await setup();
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const bound = await client.call('zone.add', { path: tempRepo(), x: 900, y: 0 });
    const running = await client.call('agent.spawn', { zoneId: group.id, prompt: 'Plan it', ...SIZE });
    const own = await client.call('agent.spawn', { zoneId: bound.id, prompt: 'Build it', ...SIZE });
    await client.call('agent.stop', { sessionId: own.sessionId });

    expect(own.ownsWorktree).toBe(true);
    for (const { sessionId } of [running, own]) {
      expect(await client.call('agent.delete', { sessionId, force: true, undoable: true })).toBeNull();
      expect(rowsOf('agents', sessionId)).toBe(0);
    }
  });
});

describe('a held delete that is refused when its time is up', () => {
  const setupHolds = () => {
    const clock = createFakeClock(new Date());
    const told: string[] = [];
    const holds = createDeleteHolds({
      clock,
      tellClients: (event) => told.push(event.type === 'tile.deleteRefused' ? `${event.id}: ${event.name}, ${event.reason}` : event.type),
      announceAgent: (id) => told.push(`${id} is back`),
      announceShell: (id) => told.push(`${id} is back`),
      agentRuns: () => false,
      shellRuns: () => false,
      log: (line) => told.push(line),
    });
    return { clock, told, holds };
  };

  it('leaves the session, back on the board, and tells the clients why', async () => {
    const { clock, told, holds } = setupHolds();
    holds.hold({ id: 'a', name: 'planner' }, { agents: [{ sessionId: 'a', boardId: 'main' }], shells: [] }, () => Promise.reject(new Error('it has unsaved work')));
    expect(holds.holds('a')).toBe(true);

    clock.advance(TILE_DELETE_UNDO_MS);
    await holds.finish();

    expect(holds.holds('a')).toBe(false);
    expect(told).toEqual(['agent.removed', 'kept planner rather than delete it: it has unsaved work', 'a is back', 'a: planner, it has unsaved work']);
  });

  it("leaves a huddle's chat to go when its helper's delete is refused", async () => {
    const { told, holds } = setupHolds();
    const [helper, chat] = [{ sessionId: 'h', boardId: 'main' }, { sessionId: 'c', boardId: 'main' }];
    holds.hold({ id: 'h', name: 'helper' }, { agents: [helper], shells: [] }, () => Promise.reject(new Error('it has unsaved work')));
    holds.hold({ id: 'c', name: 'chat' }, { agents: [helper, chat], shells: [] }, async () => {});
    expect([holds.takes('c', 'c'), holds.takes('c', 'h'), holds.takes('h', 'h')]).toEqual([true, false, true]);
    told.length = 0;

    await holds.finish();

    expect([holds.holds('h'), holds.holds('c')]).toEqual([false, false]);
    expect(told.filter((line) => line.startsWith('h: ') || line.startsWith('c: '))).toEqual(['h: helper, it has unsaved work']);
  });
});

describe('an ended agent with no worktree, deleted with an Undo', () => {
  it('comes back where it was, with its tabs, its line and its transcript', async () => {
    const { client, recorder, endedAgent, rowsOf } = await setup();
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const agent = await endedAgent(group.id);
    const note = await client.call('item.create', { kind: 'sticky', zoneId: null, x: 900, y: 0, width: 160, height: 160, data: { text: 'why', color: '#fff3a3' } });
    const line = await client.call('connector.create', { from: { type: 'agent', id: agent.sessionId, side: 'right' }, to: { type: 'item', id: note.id, side: 'left' } });
    const tab = await client.call('shell.createTab', { owner: { kind: 'agent', id: agent.sessionId } });
    await client.call('session.write', { sessionId: paneIds(tab.layout)[0]!, data: 'exit\r' });
    const ended = await recorder.waitFor((event): event is ShellUpdatedEvent => event.type === 'shell.updated' && event.shell.id === tab.id && event.shell.endedPanes.length === 1);
    const transcript = await client.call('agent.transcript', { sessionId: agent.sessionId });
    expect(agent).toMatchObject({ ownsWorktree: false });
    expect(JSON.stringify(transcript)).toContain('Plan it');

    const held = await client.call('agent.delete', { sessionId: agent.sessionId, undoable: true });

    expect(await client.call('agent.list')).toEqual([]);
    expect(await client.call('shell.list')).toEqual([]);
    expect(rowsOf('agents', agent.sessionId)).toBe(1);
    // Nothing that hangs on the agent hears of it until it really goes.
    expect(await client.call('connector.list')).toEqual([line]);

    await client.call('tile.undoDelete', { undo: held!.undo });

    expect(await client.call('agent.list')).toEqual([agent]);
    expect(await client.call('shell.list')).toEqual([ended.shell]);
    expect(await client.call('connector.list')).toEqual([line]);
    expect(await client.call('agent.transcript', { sessionId: agent.sessionId })).toEqual(transcript);
    expect(recorder.events.filter((event) => event.type === 'connector.removed')).toEqual([]);
  });

  it('is removed with its line once its time is up', async () => {
    const { client, clock, endedAgent, rowsOf, removedCount } = await setup();
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const agent = await endedAgent(group.id);
    const note = await client.call('item.create', { kind: 'sticky', zoneId: null, x: 900, y: 0, width: 160, height: 160, data: { text: 'why', color: '#fff3a3' } });
    await client.call('connector.create', { from: { type: 'agent', id: agent.sessionId, side: 'right' }, to: { type: 'item', id: note.id, side: 'left' } });
    await client.call('agent.delete', { sessionId: agent.sessionId, undoable: true });

    clock.advance(TILE_DELETE_UNDO_MS);

    await vi.waitFor(() => expect(rowsOf('agents', agent.sessionId)).toBe(0));
    await vi.waitFor(async () => expect(await client.call('connector.list')).toEqual([]));
    expect(removedCount(agent.sessionId)).toBe(1);
  });

  it('is back on the board at once when it is started again', async () => {
    const { client, clock, endedAgent, rowsOf } = await setup();
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const agent = await endedAgent(group.id);
    const held = await client.call('agent.delete', { sessionId: agent.sessionId, undoable: true });

    await client.call('agent.resume', { sessionId: agent.sessionId });

    expect(await client.call('agent.list')).toMatchObject([{ sessionId: agent.sessionId, endedAt: null }]);
    // Its Undo message may still be up: there is nothing left to put back.
    await client.call('tile.undoDelete', { undo: held!.undo });
    clock.advance(TILE_DELETE_UNDO_MS);
    expect(rowsOf('agents', agent.sessionId)).toBe(1);
  });

  it('is not on the board to other agents, whose own deletes go at once', async () => {
    const { client, daemon, recorder, endedAgent } = await setup();
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const [held, closed] = [await endedAgent(group.id), await endedAgent(group.id)];
    const lead = await client.call('agent.spawn', { zoneId: group.id, role: 'orchestrator', noTemplate: true, prompt: 'Print your board identity', ...SIZE });
    await client.call('session.attach', { sessionId: lead.sessionId });
    await recorder.waitForText(lead.sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(lead.sessionId))![1]!;
    const { undo } = (await client.call('agent.delete', { sessionId: held.sessionId, undoable: true }))!;
    const connection = await connectTestClient(daemon);
    await connection.call('board.identify', { token });
    const seen = async () => (await connection.call('agent.list')).map((agent) => agent.sessionId);

    expect(await seen()).not.toContain(held.sessionId);
    expect(JSON.stringify(await connection.call('orchestrator.map', { token }))).not.toContain(held.sessionId);
    await expect(connection.call('orchestrator.move', { token, target: { kind: 'agent', id: held.sessionId }, near: { kind: 'agent', id: lead.sessionId } })).rejects.toThrow();
    await expect(connection.call('orchestrator.close', { token, sessionId: held.sessionId, remove: true })).rejects.toThrow();
    await connection.call('orchestrator.close', { token, sessionId: closed.sessionId, remove: true });
    expect((await client.call('agent.list')).map((agent) => agent.sessionId)).toEqual([lead.sessionId]);

    await client.call('tile.undoDelete', { undo });
    expect(await seen()).toContain(held.sessionId);
    expect(JSON.stringify(await connection.call('orchestrator.map', { token }))).toContain(held.sessionId);
  });
});

describe('the record its starter keeps of a deleted agent', () => {
  it('stays while Undo can bring the agent back, and goes with the agent once it is removed for good', async () => {
    const { client, clock, daemon, dataDir, recorder, rowsOf } = await setup();
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const lead = await client.call('agent.spawn', { zoneId: group.id, role: 'orchestrator', noTemplate: true, prompt: 'Print your board identity', ...SIZE });
    await client.call('session.attach', { sessionId: lead.sessionId });
    await recorder.waitForText(lead.sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(lead.sessionId))![1]!;
    const connection = await connectTestClient(daemon);
    await connection.call('board.identify', { token });
    const crew: string[] = [];
    for (const name of ['stays', 'goes', 'goes at once']) {
      const { sessionId } = await connection.call('orchestrator.spawn', { token, name, prompt: 'Plan it' });
      await recorder.waitFor((event): event is HookEvent => event.type === 'hook' && event.sessionId === sessionId && event.event === 'Stop');
      await client.call('agent.stop', { sessionId });
      crew.push(sessionId);
    }
    const [stays, goes, atOnce] = crew as [string, string, string];
    const recorded = async () => (await client.call('agent.list')).find((agent) => agent.sessionId === lead.sessionId)!.records.map((record) => record.key).sort();
    const stored = () => {
      const db = new DatabaseSync(daemonPaths(dataDir).database, { readOnly: true });
      try {
        return (db.prepare("SELECT key FROM agent_records WHERE kind = 'crew'").all() as { key: string }[]).map((row) => row.key).sort();
      } finally {
        db.close();
      }
    };
    expect(await recorded()).toEqual([...crew].sort());

    const held = await client.call('agent.delete', { sessionId: goes, undoable: true });
    expect(stored()).toEqual([...crew].sort());
    await client.call('tile.undoDelete', { undo: held!.undo });
    expect(await recorded()).toEqual([...crew].sort());

    await client.call('agent.delete', { sessionId: atOnce, force: true });
    expect(stored()).toEqual([stays, goes].sort());

    await client.call('agent.delete', { sessionId: goes, undoable: true });
    clock.advance(TILE_DELETE_UNDO_MS - 1);
    expect(stored()).toEqual([stays, goes].sort());
    clock.advance(1);
    await vi.waitFor(() => expect(rowsOf('agents', goes)).toBe(0));
    expect(stored()).toEqual([stays]);
    expect(await recorded()).toEqual([stays]);
  });
});

describe("a held session's place", () => {
  type Tile = { x: number; y: number; width?: number; height?: number };
  /** Whether two tiles or items share any of the board: a tile that says no size is an agent's or a shell's. */
  const overlap = (one: Tile, other: Tile): boolean => {
    const { width, height } = AGENT_TILE_SIZE;
    return one.x < other.x + (other.width ?? width) && other.x < one.x + (one.width ?? width) && one.y < other.y + (other.height ?? height) && other.y < one.y + (one.height ?? height);
  };

  /** An orchestrator in the group, and the connection its commands come over. */
  async function lead({ client, daemon, recorder }: Awaited<ReturnType<typeof setup>>, zoneId: string) {
    const { sessionId } = await client.call('agent.spawn', { zoneId, role: 'orchestrator', noTemplate: true, prompt: 'Print your board identity', ...SIZE });
    await client.call('session.attach', { sessionId });
    await recorder.waitForText(sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(sessionId))![1]!;
    const connection = await connectTestClient(daemon);
    await connection.call('board.identify', { token });
    return { sessionId, token, connection };
  }

  it('stays empty in its zone while agents move, arrange and write there, and Undo puts it back in it', async () => {
    const all = await setup();
    const { client, endedAgent } = all;
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const agent = await endedAgent(group.id);
    const { x, y } = (await client.call('agent.move', { sessionId: agent.sessionId, zoneId: group.id, x: 32, y: 56 })).position!;
    const place = { x, y };
    const { sessionId, token, connection } = await lead(all, group.id);
    const { undo } = (await client.call('agent.delete', { sessionId: agent.sessionId, undoable: true }))!;
    const target = { kind: 'agent' as const, id: sessionId };

    const refused = await connection.call('orchestrator.move', { token, target, zoneId: group.id, at: place }).catch((error: unknown) => error as Error);
    expect((refused as Error).message).toMatch(/just deleted/);
    expect((refused as Error).message).not.toContain(agent.name);
    expect(overlap(place, await connection.call('orchestrator.move', { token, target, zoneId: group.id }))).toBe(false);
    expect(overlap(place, await connection.call('orchestrator.addNote', { token, text: 'why', zoneId: group.id }))).toBe(false);
    await connection.call('orchestrator.arrange', { token, zoneId: group.id });
    expect(overlap(place, (await client.call('agent.list'))[0]!.position!)).toBe(false);

    await client.call('tile.undoDelete', { undo });
    expect((await client.call('agent.list')).find((each) => each.sessionId === agent.sessionId)!.position).toMatchObject(place);
  });

  it('stays empty for one the board only slotted, with no place of its own saved', async () => {
    const all = await setup();
    const { client, endedAgent } = all;
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const agent = await endedAgent(group.id);
    expect(agent.position).toBeNull();
    const { sessionId, token, connection } = await lead(all, group.id);
    const mapped = (await connection.call('orchestrator.map', { token })).things.find((thing) => thing.key === `agent:${agent.sessionId}`)!;
    await client.call('agent.move', { sessionId, zoneId: group.id, x: 900, y: 600 });
    await client.call('agent.delete', { sessionId: agent.sessionId, undoable: true });

    expect(overlap(mapped, await connection.call('orchestrator.move', { token, target: { kind: 'agent', id: sessionId }, zoneId: group.id }))).toBe(false);
  });

  it('is free again once its time is up', async () => {
    const all = await setup();
    const { client, clock, endedAgent, rowsOf } = all;
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const agent = await endedAgent(group.id);
    const { x, y } = (await client.call('agent.move', { sessionId: agent.sessionId, zoneId: group.id, x: 32, y: 56 })).position!;
    const { sessionId, token, connection } = await lead(all, group.id);
    await client.call('agent.delete', { sessionId: agent.sessionId, undoable: true });
    clock.advance(TILE_DELETE_UNDO_MS);
    await vi.waitFor(() => expect(rowsOf('agents', agent.sessionId)).toBe(0));

    expect(await connection.call('orchestrator.move', { token, target: { kind: 'agent', id: sessionId }, zoneId: group.id, at: { x, y } })).toMatchObject({ x, y });
  });

  it('stays empty loose on the board, where a new zone goes clear of it and an arrange of the board leaves it', async () => {
    const all = await setup();
    const { client, endedShell } = all;
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const shell = await endedShell(group.id);
    const place = { x: 3000, y: 2000 };
    await client.call('shell.move', { shellId: shell.id, zoneId: null, ...place });
    const { token, connection } = await lead(all, group.id);
    const { undo } = (await client.call('shell.delete', { shellId: shell.id, undoable: true }))!;

    expect(overlap(place, await connection.call('orchestrator.addZone', { token, name: 'New', ...place }))).toBe(false);
    await connection.call('orchestrator.arrangeBoard', { token });
    expect((await client.call('zone.list')).filter((zone) => overlap(place, zone))).toEqual([]);

    await client.call('tile.undoDelete', { undo });
    expect(await client.call('shell.list')).toMatchObject([{ id: shell.id, zoneId: null, position: place }]);
  });

  it("stays empty on a huddle's own board, where the helpers below it keep their rows", async () => {
    const { client, recorder } = await setup();
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const start = async (name: string, params: { huddleChat?: true; huddle?: string }) => {
      const { sessionId } = await client.call('agent.spawn', { zoneId: group.id, name, prompt: 'Plan it', ...params, ...SIZE });
      await recorder.waitFor((event): event is HookEvent => event.type === 'hook' && event.sessionId === sessionId && event.event === 'Stop');
      return sessionId;
    };
    const huddle = await start('chat', { huddleChat: true });
    const [first, second] = [await start('first', { huddle }), await start('second', { huddle })];
    await client.call('orchestrator.arrangeHuddle', { huddle });
    const placeOf = async (sessionId: string) => (await client.call('agent.list')).find((agent) => agent.sessionId === sessionId)!.huddlePlace;
    const [firstPlace, secondPlace] = [await placeOf(first), await placeOf(second)];
    await client.call('agent.stop', { sessionId: first });
    const { undo } = (await client.call('agent.delete', { sessionId: first, undoable: true }))!;

    await client.call('orchestrator.arrangeHuddle', { huddle });
    expect(await placeOf(second)).toEqual(secondPlace);

    await client.call('tile.undoDelete', { undo });
    expect(await placeOf(first)).toEqual(firstPlace);
  });
});

describe('an ended agent whose terminal dropped to a shell', () => {
  /** An ended agent, or an ended helper of an ended chat: `runs` types a command into its terminal's shell and waits for it. */
  const setupTerminal = async () => {
    const all = await setup();
    const { client, recorder } = all;
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const shellOf = async (sessionId: string) =>
      (await recorder.waitFor((event): event is AgentUpdatedEvent => event.type === 'agent.updated' && event.agent.sessionId === sessionId && event.agent.shellSessionId !== null)).agent.shellSessionId!;
    const runs = async (sessionId: string, command = 'sleep 60', file = 'sleep') => {
      const shell = await shellOf(sessionId);
      const { pid } = (await client.call('session.list')).find((session) => session.id === shell)!;
      await client.call('session.write', { sessionId: shell, data: `${command}\r` });
      // The program itself, not only a busy terminal: the shell's fork is in front for a moment before it becomes it.
      await vi.waitFor(async () => expect(basename((await foregroundOf(pid)).program?.exe ?? '')).toBe(file), { timeout: 10_000 });
      return shell;
    };
    return { ...all, group, shellOf, runs };
  };

  it('refuses an Undo while that shell runs a command, says what it is, and leaves everything as it was', async () => {
    const { client, recorder, group, endedAgent, runs, rowsOf, removedCount } = await setupTerminal();
    const agent = await endedAgent(group.id);
    const shell = await runs(agent.sessionId);
    const before = await client.call('agent.list');

    await expect(client.call('agent.delete', { sessionId: agent.sessionId, undoable: true })).rejects.toMatchObject({
      code: AGENT_ERROR.shellBusy,
      message: `${agent.name}'s terminal is running sleep`,
    });

    expect(await client.call('agent.list')).toEqual(before);
    expect((await client.call('session.list')).map((session) => session.id)).toContain(shell);
    expect(rowsOf('agents', agent.sessionId)).toBe(1);
    expect(removedCount(agent.sessionId)).toBe(0);

    // Asked about, and confirmed: it goes at once, and the command with it.
    expect(await client.call('agent.delete', { sessionId: agent.sessionId })).toBeNull();
    expect(rowsOf('agents', agent.sessionId)).toBe(0);
    expect((await client.call('session.list')).map((session) => session.id)).not.toContain(shell);
    await recorder.waitFor((event): event is typeof event => event.type === 'agent.removed' && event.sessionId === agent.sessionId);
  });

  it('calls a harness by its name, and never by the version its file is named after', async () => {
    const { client, group, endedAgent, runs } = await setupTerminal();
    const agent = await endedAgent(group.id);
    // A native install: a link to a file named by its version. A copy of node stands in (macOS kills one of `/bin/sleep`).
    const dir = tempDataDir();
    const versions = join(dir, 'versions');
    const claude = join(dir, 'claude');
    mkdirSync(versions);
    for (const version of ['2.1.358', '2.1.359']) copyFileSync(process.execPath, join(versions, version), constants.COPYFILE_FICLONE);
    symlinkSync(join(versions, '2.1.358'), claude);
    await client.call('settings.set', { claudePath: claude });
    await runs(agent.sessionId, `'${claude}' -e 'setTimeout(() => {}, 60_000)'`, '2.1.358');
    const refused = () => client.call('agent.delete', { sessionId: agent.sessionId, undoable: true });

    await expect(refused()).rejects.toMatchObject({ code: AGENT_ERROR.shellBusy, message: `${agent.name}'s terminal is running claude` });

    // Updated while it runs: the link is to another version now, so the one running is no known harness.
    rmSync(claude);
    symlinkSync(join(versions, '2.1.359'), claude);
    await expect(refused()).rejects.toMatchObject({ code: AGENT_ERROR.shellBusy, message: `${agent.name}'s terminal is running something` });
  });

  it('is held, with an Undo, while that shell sits at its prompt', async () => {
    const { client, group, endedAgent, shellOf } = await setupTerminal();
    const agent = await endedAgent(group.id);
    const shell = await shellOf(agent.sessionId);
    const { pid } = (await client.call('session.list')).find((session) => session.id === shell)!;
    await vi.waitFor(async () => expect(await isRunningSomething(pid)).toBe(false), { timeout: 10_000 });

    const held = await client.call('agent.delete', { sessionId: agent.sessionId, undoable: true });

    expect(held).toEqual({ undo: expect.any(String) });
    expect(await client.call('agent.list')).toEqual([]);
  });

  it("refuses an ended chat's while a helper's terminal runs a command, naming the helper", async () => {
    const { client, recorder, group, runs } = await setupTerminal();
    const ended = async (name: string, params: { huddleChat?: true; huddle?: string }) => {
      const { sessionId } = await client.call('agent.spawn', { zoneId: group.id, name, prompt: 'Plan it', ...params, ...SIZE });
      await recorder.waitFor((event): event is HookEvent => event.type === 'hook' && event.sessionId === sessionId && event.event === 'Stop');
      await client.call('agent.stop', { sessionId });
      return sessionId;
    };
    const chat = await ended('chat', { huddleChat: true });
    const helper = await ended('builder', { huddle: chat });
    await runs(helper);

    await expect(client.call('agent.delete', { sessionId: chat, undoable: true })).rejects.toMatchObject({ code: AGENT_ERROR.shellBusy, message: "builder's terminal is running sleep" });

    expect((await client.call('agent.list')).map((agent) => agent.sessionId).sort()).toEqual([chat, helper].sort());
  });
});

describe('a held session, to everyone else', () => {
  it('is in no list and no event of another window, until it is put back', async () => {
    const { client, daemon, endedAgent } = await setup();
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const agent = await endedAgent(group.id);
    const window = await connectTestClient(daemon);
    const { events } = recordEvents(window);
    const inWindow = () => listsNaming(agent.sessionId, (method) => window.call(method, undefined));
    expect(await inWindow()).toContain('agent.list');

    const { undo } = (await client.call('agent.delete', { sessionId: agent.sessionId, undoable: true }))!;

    expect(await inWindow()).toEqual([]);
    // A change to it is not told of either.
    const heard = events.length;
    await client.call('agent.setName', { sessionId: agent.sessionId, name: 'Renamed' });
    await window.call('agent.list');
    expect(events.slice(heard)).toEqual([]);

    await client.call('tile.undoDelete', { undo });

    expect(await inWindow()).toContain('agent.list');
  });

  it('is not found by a search of what was said', async () => {
    const { client, endedAgent } = await setup();
    await client.call('settings.set', { searchChats: true });
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const agent = await endedAgent(group.id, 'Plan the zeppelin');
    const found = async () => (await client.call('chats.search', { query: 'zeppelin' })).sessions.map((session) => session.sessionId);
    await vi.waitFor(async () => expect(await found()).toEqual([agent.sessionId]));

    const { undo } = (await client.call('agent.delete', { sessionId: agent.sessionId, undoable: true }))!;
    expect(await found()).toEqual([]);

    await client.call('tile.undoDelete', { undo });
    expect(await found()).toEqual([agent.sessionId]);
  });

  it.each([
    ['its schedule', false],
    ['a clock that starts it fresh', true],
  ])('is not started by %s, which goes on once it is put back', async (_, startsFresh) => {
    const { client, clock, recorder, endedAgent, rowsOf } = await setup();
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const agent = await endedAgent(group.id);
    const every = { cron: '*/1 * * * *', prompt: 'Check in' };
    if (startsFresh) await client.call('clock.add', { place: { beside: agent.sessionId }, data: { ...every, startsFresh } });
    else await client.call('agent.setSchedule', { sessionId: agent.sessionId, schedule: every });
    const [due] = await client.call('clock.list');
    // So the clock comes due while the agent is held.
    clock.advance(Date.parse(due!.nextRunAt!) - clock.now() - 1000);
    const { undo } = (await client.call('agent.delete', { sessionId: agent.sessionId, undoable: true }))!;

    clock.advance(1000);

    const lastRun = async () => (await client.call('clock.list'))[0]!.runs[0];
    await vi.waitFor(async () => expect(await lastRun()).toMatchObject({ outcome: 'skipped', reason: 'the agent has been deleted' }));
    expect(await client.call('agent.list')).toEqual([]);
    expect(rowsOf('agents', agent.sessionId)).toBe(1);

    await client.call('tile.undoDelete', { undo });
    expect(await client.call('agent.list')).toMatchObject([{ sessionId: agent.sessionId, endedAt: agent.endedAt }]);
    clock.advance(60_000);
    await recorder.waitFor((event): event is typeof event => event.type === 'agent.updated' && event.agent.sessionId === agent.sessionId && event.agent.endedAt === null);
  });

  it('takes no message and no hand-off, and is not woken by one', async () => {
    const { client, daemon, recorder, endedAgent } = await setup();
    const group = await client.call('zone.addUnbound', { name: 'Notes', ...at });
    const [held, from] = [await endedAgent(group.id), await endedAgent(group.id)];
    const lead = await client.call('agent.spawn', { zoneId: group.id, role: 'orchestrator', noTemplate: true, prompt: 'Print your board identity', ...SIZE });
    await client.call('session.attach', { sessionId: lead.sessionId });
    await recorder.waitForText(lead.sessionId, ':end\r\n');
    const token = /identity:(.*):end\r\n/.exec(recorder.screenText(lead.sessionId))![1]!;
    const edge = await client.call('flowEdge.create', { from: from.sessionId, to: held.sessionId, payload: 'final-message', trigger: 'manual' });
    const { undo } = (await client.call('agent.delete', { sessionId: held.sessionId, undoable: true }))!;

    // On a connection of its own, as its CLI has.
    const asLead = await connectTestClient(daemon);
    await expect(asLead.call('orchestrator.send', { token, sessionId: held.sessionId, text: 'Carry on' })).rejects.toThrow(`no agent ${held.sessionId}`);
    await expect(client.call('agent.answer', { sessionId: held.sessionId, text: 'Carry on' })).rejects.toThrow(/has ended/);
    const sent = await client.call('flowEdge.send', { id: edge.id });

    expect(JSON.stringify(sent)).toContain('the agent has been deleted');
    expect((await client.call('agent.list')).map((agent) => agent.sessionId)).not.toContain(held.sessionId);
    await client.call('tile.undoDelete', { undo });
    expect((await client.call('agent.list')).find((agent) => agent.sessionId === held.sessionId)).toMatchObject({ endedAt: held.endedAt, messagesWaiting: 0 });
  });
});
