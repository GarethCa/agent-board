import { appendFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { waitsForYou, type Agent, type AgentUpdatedEvent } from '../src/protocol.ts';
import { claudeTaskEnds } from '../src/transcript-adapters.ts';
import { createWorkflows, type Workflows } from '../src/workflows.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const notice = (taskId: string, status: string | null = 'completed') =>
  `<task-notification>\n<task-id>${taskId}</task-id>\n${status === null ? '' : `<status>${status}</status>\n`}<summary>Dynamic workflow "x" ended</summary>\n</task-notification>`;
const enqueued = (text: string) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: text });

describe('the background tasks a transcript line says ended', () => {
  it.each([
    ['queued as it ends', enqueued(notice('w1')), ['w1']],
    ['starting a turn', JSON.stringify({ type: 'user', message: { role: 'user', content: notice('w1', 'odd') } }), ['w1']],
    ['taken in a turn', JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: notice('w1') } }), ['w1']],
    ['taken in a turn, as a list of blocks', JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: [{ type: 'text', text: notice('w1') }] } }), ['w1']],
    ['without a status', enqueued(notice('w1', null)), []],
    ['taken off the queue', JSON.stringify({ type: 'queue-operation', operation: 'remove', content: notice('w1') }), []],
    ["in a subagent's part", JSON.stringify({ type: 'user', isSidechain: true, message: { content: notice('w1') } }), []],
    ['quoted in a message', enqueued(`Look: ${notice('w1')}`), []],
    ['in what the model says', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: notice('w1') }] } }), []],
    ['half written', enqueued(notice('w1')).slice(0, -5), []],
  ])('%s', (_, line, ended) => expect(claudeTaskEnds(line).map(({ taskId }) => taskId)).toEqual(ended));
});

describe('the workflows an agent runs', () => {
  let path: string;
  let workflows: Workflows;
  const changed = vi.fn<(sessionId: string) => void>();
  const make = (readBytes?: number) => createWorkflows({ transcriptOf: () => path, changed, pollMs: 10, readBytes, log: () => {} });
  beforeEach(() => {
    path = join(tempDataDir(), 'one.jsonl');
    writeFileSync(path, '');
    changed.mockClear();
    workflows = make();
  });
  afterEach(() => workflows.close());

  const launch = (taskId: string, over: object = {}, response: object = {}) =>
    workflows.onHook('s1', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Workflow',
      tool_use_id: `t-${taskId}`,
      tool_response: { status: 'async_launched', taskType: 'local_workflow', taskId, runId: 'wf_1a2b-c', workflowName: `name-${taskId}`, ...response },
      ...over,
    });
  const names = () => workflows.of('s1').map(({ name }) => name);
  const settled = () => new Promise((resolve) => setTimeout(resolve, 80));

  it('are those its calls launched, until its transcript says each ended', async () => {
    launch('w1');
    launch('w2');
    expect(workflows.of('s1')).toEqual([
      { toolUseId: 't-w1', name: 'name-w1', startedAt: expect.any(String) },
      { toolUseId: 't-w2', name: 'name-w2', startedAt: expect.any(String) },
    ]);
    appendFileSync(path, `${enqueued(notice('other'))}\n${enqueued(notice('w1'))}\n`);
    await vi.waitFor(() => expect(names()).toEqual(['name-w2']));
    expect(changed).toHaveBeenCalledTimes(1);
    appendFileSync(path, `${enqueued(notice('w2', 'failed'))}\n`);
    await vi.waitFor(() => expect(names()).toEqual([]));
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("are none a call didn't launch, a subagent launched, or already listed", () => {
    launch('w1', {}, { status: 'error' });
    launch('w1', { agent_id: 'a1' });
    launch('w1', { tool_name: 'Bash' });
    launch('w1', { hook_event_name: 'PreToolUse' });
    expect(names()).toEqual([]);
    launch('w1');
    launch('w1');
    expect(names()).toEqual(['name-w1']);
  });

  it.each([['TaskStop', 'task_id'], ['KillShell', 'shell_id'], ['KillBash', 'bash_id']])('end when the agent stops one with %s', (tool_name, field) => {
    launch('w1');
    workflows.onHook('s1', { hook_event_name: 'PostToolUse', tool_name, tool_input: { [field]: 'w1' } });
    expect(names()).toEqual([]);
  });

  it('end when the agent stops one, and all go with its process', async () => {
    launch('w1');
    launch('w2');
    workflows.onHook('s1', { hook_event_name: 'PostToolUse', tool_name: 'TaskStop', tool_input: { task_id: 'w1' } });
    expect(names()).toEqual(['name-w2']);
    await settled();
    expect(changed).toHaveBeenCalledTimes(1);
    workflows.forget('s1');
    expect(names()).toEqual([]);
  });

  it('end by a notice written just before the launch was heard of', async () => {
    writeFileSync(path, `${enqueued(notice('w1'))}\n`);
    launch('w1');
    await vi.waitFor(() => expect(names()).toEqual([]));
  });

  it("end by a notice read before the launch was heard of, with another's launch before both", async () => {
    launch('w1');
    appendFileSync(path, `${enqueued(notice('w2'))}\n`);
    await settled();
    launch('w2');
    await vi.waitFor(() => expect(names()).toEqual(['name-w1']));
  });

  it('end by a notice at the end of the transcript the conversation then left', async () => {
    workflows.close();
    workflows = make(1_000);
    launch('w1');
    launch('w2');
    // More than one read of it, none taken before the move.
    appendFileSync(path, `${'{}\n'.repeat(900)}${enqueued(notice('w1'))}\n`);
    path = join(tempDataDir(), 'two.jsonl');
    writeFileSync(path, `${enqueued(notice('w2'))}\n`);
    await vi.waitFor(() => expect(names()).toEqual([]));
  });

  it('end in the transcript the conversation moved to when the one it left is gone', async () => {
    launch('w1');
    rmSync(path);
    path = join(tempDataDir(), 'two.jsonl');
    writeFileSync(path, `${enqueued(notice('w1'))}\n`);
    await vi.waitFor(() => expect(names()).toEqual([]));
  });

  it('end by a notice written in two parts, once it is whole', async () => {
    launch('w1');
    const line = `${enqueued(notice('w1'))}\n`;
    appendFileSync(path, line.slice(0, 60));
    await settled();
    expect(names()).toEqual(['name-w1']);
    appendFileSync(path, line.slice(60));
    await vi.waitFor(() => expect(names()).toEqual([]));
  });

  it('end by a notice after more than one read holds, a line longer than that among it', async () => {
    workflows.close();
    workflows = make(1_000);
    launch('w1');
    appendFileSync(path, `${'x'.repeat(5_500)}\n${'{}\n'.repeat(900)}${enqueued(notice('w1'))}\n`);
    await vi.waitFor(() => expect(names()).toEqual([]));
  });

  it('end by a notice in the transcript the conversation moved to', async () => {
    writeFileSync(path, 'x'.repeat(500));
    launch('w1');
    path = join(tempDataDir(), 'two.jsonl');
    await settled();
    expect(names()).toEqual(['name-w1']);
    writeFileSync(path, `${enqueued(notice('w1'))}\n`);
    await vi.waitFor(() => expect(names()).toEqual([]));
  });
});

describe('an agent with a workflow running', () => {
  async function onWorkflow() {
    const daemon = await startTestDaemon({
      dataDir: tempDataDir(),
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'workflow', home: tempDataDir(), idleNotifyMs: 300 }),
      workflowPollMs: 50,
    });
    const client = await connectTestClient(daemon);
    const recorder = recordEvents(client);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const { sessionId } = await client.call('agent.spawn', { zoneId: zone.id, harness: 'claude', prompt: 'go', cols: 100, rows: 30 });
    const until = async (match: (agent: Agent) => boolean) =>
      (await recorder.waitFor((e): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === sessionId && match(e.agent))).agent;
    const agent = await until((a) => a.state === 'on-command');
    return { client, agent, until, sessionId };
  }

  it('is at work, not waiting for you, says what the workflow is at, and is held awake until it ends', async () => {
    const { client, agent, until, sessionId } = await onWorkflow();
    expect(agent).toMatchObject({ commands: [], workflows: [{ toolUseId: expect.stringMatching(/^toolu_/), name: 'review-cart' }] });
    expect(waitsForYou(agent, 'turns')).toBe(false);

    const { toolUseId } = agent.workflows[0]!;
    expect(await client.call('agent.workflow', { sessionId, toolUseId: toolUseId! })).toMatchObject({
      status: 'ok',
      phases: [{ title: 'Read', running: 0, done: 1 }, { title: 'Check', running: 1, done: 0 }],
      agents: [{ label: 'read:cart', done: true }, { label: 'check:cart', done: false, startedAt: expect.any(String), call: { name: 'Read' } }],
    });
    expect(await client.call('agent.workflow', { sessionId, toolUseId: 'toolu_other' })).toEqual({ status: 'unreadable' });

    await expect(client.call('agent.pause', { sessionId })).rejects.toMatchObject({
      message: expect.stringContaining('a workflow it launched still runs'),
    });

    writeFileSync(join(agent.worktree, 'done'), '');
    // Its transcript says so two seconds before the turn that takes it up.
    expect(await until((a) => a.workflows.length === 0 && a.state === 'idle')).toMatchObject({ lastMessage: 'The workflow is running in the background.' });
    expect(await until((a) => a.lastMessage === 'The workflow finished.')).toMatchObject({ workflows: [] });
  });

  it('runs none once its process is gone', async () => {
    const { client, agent, sessionId, until } = await onWorkflow();
    const read = () => client.call('agent.workflow', { sessionId, toolUseId: agent.workflows[0]!.toolUseId! });
    expect(await read()).toMatchObject({ phases: [{ title: 'Read' }, { title: 'Check', running: 1, unfinished: 0 }] });
    await client.call('session.kill', { sessionId });
    expect(await until((a) => a.endedAt !== null)).toMatchObject({ workflows: [] });
    // Nothing in its folder says it ended.
    expect(await read()).toMatchObject({ phases: [{ title: 'Read' }, { title: 'Check', running: 0, unfinished: 1 }] });
  });
});
