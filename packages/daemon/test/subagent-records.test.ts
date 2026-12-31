import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import type { Subagent } from '../src/protocol.ts';
import { createSubagentRecords, type SubagentRecords } from '../src/subagent-records.ts';
import { createSubagentStore, subagentsAfterExit, subagentsAfterHook } from '../src/subagents.ts';
import { claudeTaskEnds } from '../src/transcript-adapters.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

/** A notice of a background subagent's end, as Claude queues it. */
const notice = (id: string, status: string, summary = 'Agent "Map it" finished', at = new Date().toISOString()) =>
  `${JSON.stringify({
    type: 'queue-operation',
    operation: 'enqueue',
    timestamp: at,
    content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`,
  })}\n`;

describe("what Claude's records say of an agent's subagents", () => {
  let path: string;
  let folder: string;
  let store: ReturnType<typeof createSubagentStore>;
  let records: SubagentRecords;
  const changed = vi.fn();
  const transcriptOf = vi.fn(() => path);
  const settled = () => new Promise((resolve) => setTimeout(resolve, 80));

  beforeEach(() => {
    const dir = tempDataDir();
    path = join(dir, 'one.jsonl');
    folder = join(dir, 'one', 'subagents');
    mkdirSync(folder, { recursive: true });
    writeFileSync(path, '');
    store = createSubagentStore();
    changed.mockClear();
    records = createSubagentRecords({
      transcriptOf,
      of: store.of,
      inWorkflow: () => false,
      changed(id, next) {
        store.set(id, next);
        changed();
      },
      pollMs: 10,
      lookAfterMs: [0, 20, 40],
      log: () => {},
    });
  });
  afterEach(() => records.close());

  const hook = (event: string, fields: Record<string, unknown> = {}) => {
    const payload = { hook_event_name: event, ...fields };
    store.set('s1', subagentsAfterHook(store.of('s1'), payload, new Date()));
    records.onHook('s1', payload);
  };
  const start = (id = 'a1') => hook('SubagentStart', { agent_id: id, agent_type: 'Explore' });
  const call = (event: string, toolUseId: string, fields: Record<string, unknown> = {}) =>
    hook(event, { tool_name: 'Agent', tool_use_id: toolUseId, tool_input: { description: 'Map it', prompt: 'x' }, ...fields });
  const launched = (id = 'a1', toolUseId = 't1', fields: Record<string, unknown> = {}) =>
    call('PostToolUse', toolUseId, { tool_response: { isAsync: true, status: 'async_launched', agentId: id, description: 'Map it' }, ...fields });
  const meta = (id: string, content: unknown) =>
    writeFileSync(join(folder, `agent-${id}.meta.json`), typeof content === 'string' ? content : JSON.stringify(content));
  const one = (id = 'a1'): Subagent => store.of('s1').find((subagent) => subagent.id === id)!;

  describe('its task and its call', () => {
    it('come from the file beside its transcript, once that is written', async () => {
      call('PreToolUse', 't1');
      start();
      await new Promise((resolve) => setTimeout(resolve, 5));
      meta('a1', { agentType: 'Explore', description: 'Map\n the code', toolUseId: 't1', spawnDepth: 1 });
      await vi.waitFor(() => expect(one()).toMatchObject({ type: 'Explore', description: 'Map the code', toolUseId: 't1' }));
      expect(one()).not.toHaveProperty('parentId');
      expect(one()).not.toHaveProperty('background');
    });

    it.each([
      ['no JSON', '{"description":'],
      ['no object', []],
      ['fields of other types', { description: 7, toolUseId: { a: 1 } }],
      ['empty and unsafe text', { description: ' \n', toolUseId: '../../x' }],
      ['a file far too big', { description: 'x', pad: 'x'.repeat(70_000) }],
    ])('are left out for %s, and the subagent stays listed', async (_, content) => {
      meta('a1', content);
      start();
      await settled();
      expect(one()).toEqual({ id: 'a1', type: 'Explore', state: 'running', startedAt: expect.any(String), endedAt: null, result: null });
      expect(changed).not.toHaveBeenCalled();
    });

    it('are not read through a link', async () => {
      meta('other', { description: 'Elsewhere' });
      symlinkSync(join(folder, 'agent-other.meta.json'), join(folder, 'agent-a1.meta.json'));
      start();
      await settled();
      expect(one()).not.toHaveProperty('description');
    });

    it('come from the call that started it too, whichever hook is first', () => {
      launched('a1');
      start('a1');
      start('a2');
      launched('a2', 't2');
      expect(store.of('s1')).toMatchObject([
        { id: 'a1', description: 'Map it', toolUseId: 't1', background: true },
        { id: 'a2', description: 'Map it', toolUseId: 't2', background: true },
      ]);
    });
  });

  it('say which subagent started it, from the hooks of the call', async () => {
    start('a1');
    call('PreToolUse', 't2', { agent_id: 'a1' });
    meta('a2', { description: 'Inner', toolUseId: 't2', spawnDepth: 2 });
    start('a2');
    await vi.waitFor(() => expect(one('a2')).toMatchObject({ toolUseId: 't2', parentId: 'a1' }));
    start('a3');
    launched('a3', 't3', { agent_id: 'a1' });
    expect(one('a3').parentId).toBe('a1');
  });

  it('say whether it runs in the background by what its call returned, not by what it asked for', () => {
    start('a1');
    start('a2');
    launched('a1');
    call('PostToolUse', 't2', { tool_input: { run_in_background: true }, tool_response: { status: 'completed', agentId: 'a2' } });
    expect([one('a1').background, one('a2').background]).toEqual([true, false]);
  });

  describe('how it ended', () => {
    it("is told by the notice of a background one's end, with the main turn over", async () => {
      for (const id of ['a1', 'a2', 'a3', 'a4']) {
        start(id);
        launched(id, `t-${id}`);
      }
      hook('Stop');
      expect(store.of('s1').map(({ state }) => state)).toEqual(['running', 'running', 'running', 'running']);
      appendFileSync(path, notice('a1', 'completed') + notice('a2', 'failed') + notice('a3', 'killed'));
      await vi.waitFor(() => expect(one('a3').endedAt).not.toBeNull());
      expect(store.of('s1').map(({ state, stopped }) => [state, stopped])).toEqual([
        ['done', undefined],
        ['failed', undefined],
        ['done', true],
        ['running', undefined],
      ]);
    });

    it('is put right when its SubagentStop came first', async () => {
      start();
      launched();
      hook('SubagentStop', { agent_id: 'a1', last_assistant_message: 'Half of it' });
      appendFileSync(path, notice('a1', 'failed'));
      await vi.waitFor(() => expect(one()).toMatchObject({ state: 'failed', result: 'Half of it' }));
    });

    it('is not looked for once it is known to have failed, though it stays listed', async () => {
      start();
      launched();
      appendFileSync(path, notice('a1', 'failed'));
      await vi.waitFor(() => expect(one()).toMatchObject({ state: 'failed' }));
      await settled();
      transcriptOf.mockClear();
      await settled();
      expect(transcriptOf).not.toHaveBeenCalled();
      expect(one()).toBeDefined();
    });

    it('is not told yet by a notice that it waits on work of its own', async () => {
      start();
      launched();
      appendFileSync(path, notice('a1', 'completed', 'Agent "Map it" is waiting on its own background work'));
      await settled();
      expect(one()).toMatchObject({ state: 'running', endedAt: null });
      const quoted = 'Agent "Say it is waiting on its own background work" finished';
      expect(claudeTaskEnds(notice('a1', 'completed', quoted, 'then'))).toEqual([{ taskId: 'a1', outcome: 'finished', waitsOnOwnWork: false, queued: true, at: 'then' }]);
    });

    it('is stopped by a call that stops it, and failed by its own call failing', async () => {
      for (const id of ['a1', 'a2', 'a3']) meta(id, { toolUseId: `t-${id}` });
      for (const id of ['a1', 'a2', 'a3']) start(id);
      await vi.waitFor(() => expect(one('a3').toolUseId).toBe('t-a3'));
      hook('PostToolUse', { tool_name: 'TaskStop', tool_input: { task_id: 'a1' } });
      call('PostToolUseFailure', 't-a2', { error: 'x' });
      call('PostToolUseFailure', 't-a3', { error: 'x', is_interrupt: true });
      expect(store.of('s1').map(({ state, stopped }) => [state, stopped])).toEqual([
        ['done', true],
        ['failed', undefined],
        ['done', true],
      ]);
    });
  });

  describe("how its call's end ends it", () => {
    it('is finished once its call returned with it completed, with no SubagentStop', () => {
      start();
      call('PostToolUse', 't1', { tool_response: { status: 'completed', agentId: 'a1' } });
      expect(one()).toMatchObject({ state: 'done', background: false, endedAt: expect.any(String) });
      hook('SubagentStop', { agent_id: 'a1', last_assistant_message: 'Found it.' });
      expect(one().result).toBe('Found it.');
    });

    it('is failed or stopped by a call that failed before its file was read, and started by the right one', async () => {
      start('a0');
      for (const id of ['a1', 'a2']) call('PreToolUse', `t-${id}`, { agent_id: 'a0' });
      for (const id of ['a1', 'a2']) start(id);
      call('PostToolUseFailure', 't-a1', { agent_id: 'a0', error: 'x' });
      call('PostToolUseFailure', 't-a2', { agent_id: 'a0', error: 'x', is_interrupt: true });
      expect(one('a1').endedAt).toBeNull();
      for (const id of ['a1', 'a2']) meta(id, { toolUseId: `t-${id}` });
      await vi.waitFor(() => expect(one('a2').endedAt).not.toBeNull());
      expect(one('a1')).toMatchObject({ state: 'failed', parentId: 'a0' });
      expect(one('a2')).toMatchObject({ state: 'done', stopped: true, parentId: 'a0' });
    });

    it.each(['Stop', 'UserPromptSubmit'])("is stopped when the agent's turn is over (%s) and its call never returned", async (over) => {
      for (const id of ['a1', 'a2']) call('PreToolUse', `t-${id}`);
      start('a1');
      meta('a1', { toolUseId: 't-a1' });
      await vi.waitFor(() => expect(one('a1').toolUseId).toBe('t-a1'));
      start('a2');
      start('a3');
      launched('a3', 't-a3');
      hook(over);
      expect(one('a1')).toMatchObject({ state: 'done', stopped: true });
      meta('a2', { toolUseId: 't-a2' });
      await vi.waitFor(() => expect(one('a2')).toMatchObject({ state: 'done', stopped: true }));
      expect(one('a3')).toMatchObject({ state: 'running', endedAt: null });
    });
  });

  describe('one started again by a message', () => {
    const past = () => new Date(Date.now() - 60_000).toISOString();

    it("is not ended by its earlier end's notice, read again for another's launch, but is by its next", async () => {
      start();
      launched();
      appendFileSync(path, notice('a1', 'completed', undefined, past()));
      hook('SubagentStop', { agent_id: 'a1' });
      start();
      start('a2');
      launched('a2', 't2');
      // The model is given the earlier one only now.
      const given = JSON.parse(notice('a1', 'completed', undefined, new Date(Date.now() + 1_000).toISOString())) as { content: string; timestamp: string };
      appendFileSync(path, `${JSON.stringify({ type: 'user', timestamp: given.timestamp, message: { role: 'user', content: given.content } })}\n`);
      await settled();
      expect(one()).toMatchObject({ state: 'running', endedAt: null, background: true });
      appendFileSync(path, notice('a1', 'failed'));
      await vi.waitFor(() => expect(one()).toMatchObject({ state: 'failed' }));
    });

    it('runs in the background, though its call had waited for it', async () => {
      call('PreToolUse', 't1');
      start();
      call('PostToolUse', 't1', { tool_response: { status: 'completed', agentId: 'a1' } });
      start();
      expect(one()).toMatchObject({ state: 'running', background: true });
      appendFileSync(path, notice('a1', 'completed'));
      await vi.waitFor(() => expect(one().state).toBe('done'));
    });

    it('is known to run in the background by its file too, once it was forgotten', async () => {
      meta('a1', { description: 'Map it', toolUseId: 't1' });
      start();
      await vi.waitFor(() => expect(one()).toMatchObject({ toolUseId: 't1', background: true }));
    });
  });

  it("leave one live whose background launch hasn't returned as the subagent that made it ends, and stop one it waited on", async () => {
    start('a0');
    call('PreToolUse', 't1', { agent_id: 'a0', tool_input: { run_in_background: true } });
    call('PreToolUse', 't2', { agent_id: 'a0' });
    for (const [id, toolUseId] of [['a1', 't1'], ['a2', 't2']] as const) {
      meta(id, { description: 'Inner', toolUseId });
      start(id);
    }
    await vi.waitFor(() => expect([one('a1').parentId, one('a2').parentId]).toEqual(['a0', 'a0']));
    hook('SubagentStop', { agent_id: 'a0' });
    expect(one('a1').endedAt).toBeNull();
    expect(one('a2')).toMatchObject({ state: 'done', stopped: true });
    launched('a1', 't1', { agent_id: 'a0' });
    expect(one('a1')).toMatchObject({ background: true, endedAt: null });
  });

  it('say one runs on that an interrupt took for one its turn waited on, as its launch is told of', () => {
    start();
    store.set('s1', subagentsAfterExit(store.of('s1'), 'idle', new Date(), { stopped: true, goesOn: records.outliveTurn('s1') }));
    launched();
    expect(one()).toMatchObject({ state: 'running', endedAt: null, background: true });
    expect(one()).not.toHaveProperty('stopped');
  });

  it('are of its new start when its call was over and it had left the list', async () => {
    call('PreToolUse', 't1');
    meta('a1', { description: 'Map it', toolUseId: 't1' });
    start();
    await vi.waitFor(() => expect(one().toolUseId).toBe('t1'));
    store.set('s1', subagentsAfterExit(store.of('s1'), 'idle', new Date(), { stopped: true }));
    store.set('s1', []); // Its 10 s are up.
    hook('UserPromptSubmit', { prompt: 'more' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    start();
    await vi.waitFor(() => expect(one()).toMatchObject({ toolUseId: 't1', background: true }));
    expect(one()).toMatchObject({ state: 'running', endedAt: null });
    hook('Stop');
    expect(one().state).toBe('running');
  });

  it('are looked for no more once the agent has gone', async () => {
    start();
    records.forget('s1');
    meta('a1', { description: 'Late' });
    await settled();
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("a subagent's records, through the daemon", () => {
  /** The subagents of every update of an agent that runs one. */
  const listed = async (harness: 'claude' | 'codex') => {
    const daemon = await startTestDaemon({
      dataDir: tempDataDir(),
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'subagent', home: tempDataDir(), idleNotifyMs: 60_000 }),
    });
    const client = await connectTestClient(daemon);
    const { events } = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    await client.call('agent.spawn', { zoneId: zone.id, harness, prompt: 'Map the code', cols: 100, rows: 30 });
    return () => events.flatMap((event) => (event.type === 'agent.updated' ? event.agent.subagents : []));
  };

  it("reach the client with a Claude agent's", async () => {
    const seen = await listed('claude');
    await vi.waitFor(() => expect(seen()).toContainEqual(expect.objectContaining({ description: 'Find where sessions are created', toolUseId: expect.any(String) })), 20_000);
  }, 30_000);

  it("are none of a Codex agent's", async () => {
    const seen = await listed('codex');
    await vi.waitFor(() => expect(seen().some((subagent) => subagent.endedAt !== null)).toBe(true), 20_000);
    for (const subagent of seen()) expect(Object.keys(subagent).sort()).toEqual(['endedAt', 'id', 'result', 'startedAt', 'state', 'type']);
  }, 30_000);
});
