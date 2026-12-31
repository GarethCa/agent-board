import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHookStates, type HookStateRow } from '../src/hook-states.ts';
import { createPermissionHolds } from '../src/permissions.ts';
import { createSubagentRecords } from '../src/subagent-records.ts';
import { createSubagentStore, isWorkflows, SUBAGENT_LATE_HOOK_MS, subagentsAfterEnd, subagentsAfterExit } from '../src/subagents.ts';
import { createWorkflows } from '../src/workflows.ts';
import { createFakeClock } from './fake-clock.ts';
import { tempDataDir } from './helpers.ts';

// The table under "Subagents" in docs/reference/agent-state.md, a test for each cell. Every hook goes the way an agent's
// does, through its workflows, its states (which drop those of an interrupted turn) and its subagents' records.

const KINDS = ['foreground', 'background', 'workflow', 'resumed'] as const;
type Kind = (typeof KINDS)[number];

/** A Claude agent in a turn, with its hooks and records wired as `agents.ts` wires them. */
function claudeAgent() {
  const path = join(tempDataDir(), 'one.jsonl');
  const folder = join(path.slice(0, -'.jsonl'.length), 'subagents');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path, '');
  let row: HookStateRow = { session_id: 's1', harness: 'claude', state: 'idle', description: 'a task', ended_at: null };
  const store = createSubagentStore();
  const permissions = createPermissionHolds({ holdMs: 60_000, askingHoldMs: 600_000, onChange: () => {} });
  const states = createHookStates<HookStateRow>({
    permissions,
    subagents: store,
    firstPromptDue: () => false,
    onCommand: () => false,
    save(saving, state, next) {
      store.set('s1', next);
      row = { ...saving, state };
    },
    unsee: () => {},
    clock: createFakeClock(new Date()),
    startingEnded: () => {},
    recordFinal: () => {},
    finished: () => {},
    log: () => {},
    userQueueLapsed: () => {},
  });
  const workflows = createWorkflows({
    transcriptOf: () => path,
    changed() {
      if (!workflows.runs('s1')) store.set('s1', subagentsAfterEnd(store.of('s1'), (each) => isWorkflows(each) && each.endedAt === null, 'stopped', new Date()));
    },
    pollMs: 10,
    log: () => {},
  });
  const records = createSubagentRecords({
    transcriptOf: () => path,
    of: store.of,
    inWorkflow: workflows.runs,
    changed: (_, next) => store.set('s1', next),
    pollMs: 10,
    lookAfterMs: [0, 20, 40],
    log: () => {},
  });
  const hook = (event: string, fields: Record<string, unknown> = {}) => {
    const payload = { hook_event_name: event, ...fields };
    workflows.onHook('s1', payload);
    void states.onHook(row, payload, new AbortController().signal);
    records.onHook('s1', payload);
  };
  const cut = (stopped: boolean) => store.set('s1', subagentsAfterExit(store.of('s1'), 'idle', new Date(), { stopped, goesOn: records.outliveTurn('s1') }));
  return {
    hook,
    state: () => row.state,
    /** What `a1` shows: its state, whether it was stopped, and the tool it is on. */
    shows() {
      const one = store.of('s1').find(({ id }) => id === 'a1');
      if (one === undefined) return 'gone';
      return [one.state, one.stopped && 'stopped', one.doing?.tool, one.result].filter(Boolean).join(' ');
    },
    one: (which = 'a1') => store.of('s1').find(({ id }) => id === which),
    meta: (toolUseId: string, id = 'a1') => writeFileSync(join(folder, `agent-${id}.meta.json`), JSON.stringify({ description: 'Map it', toolUseId })),
    notice: (id: string, status = 'completed', at = new Date()) =>
      appendFileSync(path, `${JSON.stringify({
        type: 'queue-operation',
        operation: 'enqueue',
        timestamp: at.toISOString(),
        content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>It ended</summary>\n</task-notification>`,
      })}\n`),
    esc() {
      states.interrupted('s1');
      cut(true);
      row = { ...row, state: 'idle' };
    },
    quiet: () => cut(false),
    exit: () => store.set('s1', subagentsAfterExit(store.of('s1'), 'done', new Date(), { stopped: true })),
    close() {
      workflows.close();
      records.close();
      permissions.close();
    },
  };
}
type ClaudeAgent = ReturnType<typeof claudeAgent>;

const later = (ms: number) => void vi.setSystemTime(Date.now() + ms);
const settled = () => new Promise((resolve) => setTimeout(resolve, 80));
const subagentStart = { agent_id: 'a1', agent_type: 'Explore' };
const call = (id = 't1', input: object = {}) => ({ tool_name: 'Agent', tool_use_id: id, tool_input: { description: 'Map it', ...input } });
const launched = (id: string, toolUseId: string) => ({ ...call(toolUseId), tool_response: { status: 'async_launched', agentId: id } });
const bash = { agent_id: 'a1', tool_name: 'Bash', tool_use_id: 'b1', tool_input: { command: 'ls' } };
const over = { agent_id: 'a1', last_assistant_message: 'Found.' };
const workflowLaunched = { tool_name: 'Workflow', tool_use_id: 'w', tool_response: { status: 'async_launched', taskType: 'local_workflow', taskId: 'w1', runId: 'wf_1a2b-c', workflowName: 'Sweep' } };

/** Has `a1` running, as a subagent of the kind. */
async function begin(agent: ClaudeAgent, kind: Kind) {
  agent.hook('UserPromptSubmit', { prompt: 'go' });
  if (kind === 'workflow') {
    agent.hook('PreToolUse', { tool_name: 'Workflow', tool_use_id: 'w' });
    agent.hook('PostToolUse', workflowLaunched);
    return agent.hook('SubagentStart', { agent_id: 'a1', agent_type: 'workflow-subagent' });
  }
  agent.hook('PreToolUse', call());
  agent.meta('t1');
  agent.hook('SubagentStart', subagentStart);
  await vi.waitFor(() => expect(agent.one()?.toolUseId).toBe('t1'));
  if (kind === 'foreground') return;
  if (kind === 'background') return agent.hook('PostToolUse', launched('a1', 't1'));
  agent.hook('PostToolUse', { ...call(), tool_response: { status: 'completed', agentId: 'a1' } });
  agent.hook('SubagentStop', { agent_id: 'a1' });
  agent.notice('a1');
  later(1_000);
  agent.hook('SubagentStart', subagentStart);
}

const agents: ClaudeAgent[] = [];
beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => {
  for (const agent of agents.splice(0)) agent.close();
  vi.useRealTimers();
});
const begun = async (kind: Kind) => {
  const agent = claudeAgent();
  agents.push(agent);
  await begin(agent, kind);
  expect(agent.shows()).toBe('running');
  return agent;
};

/** What happened, and what each kind then shows; null where it can't happen to one. */
type Row = [what: string, act: (agent: ClaudeAgent) => void, foreground: string | null, background: string | null, workflow: string | null, resumed: string | null];

const ROWS: Row[] = [
  ['it makes a call', (a) => a.hook('PreToolUse', bash), 'running Bash', 'running Bash', 'running Bash', 'running Bash'],
  ['its SubagentStop', (a) => a.hook('SubagentStop', over), 'done Found.', 'done Found.', 'done Found.', 'done Found.'],
  ['its own StopFailure', (a) => a.hook('StopFailure', { agent_id: 'a1', error: 'server_error' }), 'failed', 'failed', 'failed', 'failed'],
  [
    'its own StopFailure, then its SubagentStop',
    (a) => { a.hook('StopFailure', { agent_id: 'a1', error: 'server_error' }); a.hook('SubagentStop', over); },
    'failed Found.', 'failed Found.', 'failed Found.', 'failed Found.',
  ],
  [
    "it failed, then the user's message",
    (a) => { a.hook('StopFailure', { agent_id: 'a1', error: 'server_error' }); a.hook('UserPromptSubmit', { prompt: 'again' }); },
    'gone', 'gone', 'gone', 'gone',
  ],
  ['its own rate limit', (a) => a.hook('StopFailure', { agent_id: 'a1', error: 'rate_limit' }), 'rate-limited', 'rate-limited', 'rate-limited', 'rate-limited'],
  ['its call returns completed', (a) => a.hook('PostToolUse', { ...call(), tool_response: { status: 'completed', agentId: 'a1' } }), 'done', null, null, null],
  ['its call fails', (a) => a.hook('PostToolUseFailure', { ...call(), error: 'x' }), 'failed', null, null, null],
  ['its call is interrupted', (a) => a.hook('PostToolUseFailure', { ...call(), error: 'x', is_interrupt: true }), 'done stopped', null, null, null],
  ["the agent's Stop", (a) => a.hook('Stop'), 'done stopped', 'running', 'running', 'running'],
  ["the user's next message", (a) => a.hook('UserPromptSubmit', { prompt: 'more' }), 'done stopped', 'running', 'running', 'running'],
  ['Esc', (a) => a.esc(), 'done stopped', 'running', 'running', 'running'],
  ['a turn that ends with no word', (a) => a.quiet(), 'done', 'running', 'running', 'running'],
  ['Esc, then a call it makes at once', (a) => { a.esc(); a.hook('PreToolUse', bash); }, 'done stopped', 'running Bash', 'running Bash', 'running Bash'],
  ['Esc, then its SubagentStop', (a) => { a.esc(); a.hook('SubagentStop', over); }, 'done stopped Found.', 'done Found.', 'done Found.', 'done Found.'],
  ['a TaskStop of it', (a) => a.hook('PostToolUse', { tool_name: 'TaskStop', tool_input: { task_id: 'a1' } }), null, 'done stopped', null, 'done stopped'],
  ['its notice, finished', (a) => a.notice('a1'), null, 'done', null, 'done'],
  ['its notice, failed', (a) => a.notice('a1', 'failed'), null, 'failed', null, 'failed'],
  [
    "a notice older than its start, read for another's launch",
    (a) => { a.notice('a1', 'failed', new Date(Date.now() - 500)); a.hook('PostToolUse', launched('a2', 't2')); },
    null, 'running', null, 'running',
  ],
  ["the agent's last workflow ends", (a) => a.notice('w1'), null, null, 'done stopped', null],
  ["the agent's process exits", (a) => a.exit(), 'done stopped', 'done stopped', 'done stopped', 'done stopped'],
  ['it ended, then its SubagentStart', (a) => { a.hook('SubagentStop', over); a.hook('SubagentStart', subagentStart); }, 'running', 'running', 'running', 'running'],
  ['it ended, then a late hook of a call', (a) => { a.hook('SubagentStop', over); later(SUBAGENT_LATE_HOOK_MS); a.hook('PreToolUse', bash); }, 'done Found.', 'done Found.', 'done Found.', 'done Found.'],
  [
    'it ended, then a call clearly later',
    (a) => { a.hook('SubagentStop', over); later(SUBAGENT_LATE_HOOK_MS + 1); a.hook('PreToolUse', bash); },
    'running Bash', 'running Bash', 'running Bash', 'running Bash',
  ],
];

describe('the table of what moves a subagent', () => {
  const cells = ROWS.flatMap(([what, act, ...shown]) => KINDS.map((kind, i) => ({ kind, what, act, shows: shown[i]! })).filter(({ shows }) => shows !== null));
  it.each(cells)('$kind: $what → $shows', async ({ kind, act, shows }) => {
    const agent = await begun(kind);
    act(agent);
    await settled();
    expect(agent.shows()).toBe(shows);
  });
});

describe('a subagent that goes on', () => {
  it.each(['background', 'workflow', 'resumed'] as const)('moves only itself by its hooks after Esc, not its agent (%s)', async (kind) => {
    const agent = await begun(kind);
    agent.esc();
    for (const [event, fields] of [['PreToolUse', bash], ['PostToolUse', bash], ['SubagentStop', over]] as const) agent.hook(event, fields);
    expect(agent.shows()).toBe('done Found.');
    expect(agent.state()).toBe('idle');
  });

  it('runs in the background from then on once resumed, with its task and call kept and its next end read', async () => {
    const agent = await begun('foreground');
    const { startedAt } = agent.one()!;
    agent.hook('PostToolUse', { ...call(), tool_response: { status: 'completed', agentId: 'a1' } });
    later(SUBAGENT_LATE_HOOK_MS + 1);
    agent.hook('PreToolUse', bash);
    expect(agent.one()).toMatchObject({ state: 'running', endedAt: null, result: null, description: 'Map it', toolUseId: 't1', background: true });
    expect(agent.one()!.startedAt > startedAt).toBe(true);
    agent.hook('Stop');
    expect(agent.shows()).toBe('running Bash');
    agent.notice('a1', 'failed');
    await vi.waitFor(() => expect(agent.shows()).toBe('failed'));
  });
});

describe('a subagent that another started', () => {
  const nested = async (input: object = {}, kind: Kind = 'background') => {
    const agent = await begun(kind);
    agent.hook('PreToolUse', { ...call('t2', input), agent_id: 'a1' });
    agent.meta('t2', 'a2');
    agent.hook('SubagentStart', { ...subagentStart, agent_id: 'a2' });
    await vi.waitFor(() => expect(agent.one('a2')).toMatchObject({ toolUseId: 't2', parentId: 'a1' }));
    return agent;
  };
  const ENDS: [string, (agent: ClaudeAgent) => void][] = [
    ['a TaskStop', (a) => a.hook('PostToolUse', { tool_name: 'TaskStop', tool_input: { task_id: 'a1' } })],
    ['its SubagentStop', (a) => a.hook('SubagentStop', over)],
    ['its own StopFailure', (a) => a.hook('StopFailure', { agent_id: 'a1', error: 'server_error' })],
    ['its notice', (a) => a.notice('a1', 'failed')],
  ];

  it.each(ENDS)('and waits for is stopped as that one ends, by %s, not before', async (_, end) => {
    const agent = await nested();
    agent.hook('Stop');
    agent.hook('StopFailure', { agent_id: 'a1', error: 'rate_limit' });
    expect(agent.one('a2')!.state).toBe('running');
    end(agent);
    await vi.waitFor(() => expect(agent.one('a2')).toMatchObject({ state: 'done', stopped: true }));
  });

  it.each([
    ['Esc', (a: ClaudeAgent) => a.esc()],
    ['a turn that ends with no word', (a: ClaudeAgent) => a.quiet()],
  ])('and waits for goes on past %s only if that one does', async (_, cut) => {
    for (const kind of KINDS) {
      const agent = await nested({}, kind);
      cut(agent);
      const state = kind === 'foreground' ? 'done' : 'running';
      expect([agent.one('a1')!.state, agent.one('a2')!.state]).toEqual([state, state]);
    }
  });

  it.each(ENDS)('in the background goes on past its end, by %s', async (_, end) => {
    const agent = await nested({ run_in_background: true });
    agent.hook('PostToolUse', { ...launched('a2', 't2'), agent_id: 'a1' });
    end(agent);
    await settled();
    expect(agent.one('a1')!.state).not.toBe('running');
    agent.hook('Stop');
    expect(agent.one('a2')).toMatchObject({ state: 'running', background: true });
  });
});

describe('a launch whose result has not landed at Esc', () => {
  const pending = async (known: boolean) => {
    const agent = claudeAgent();
    agents.push(agent);
    agent.hook('UserPromptSubmit', { prompt: 'go' });
    agent.hook('PreToolUse', call('t1', { run_in_background: true }));
    if (known) agent.meta('t1');
    agent.hook('SubagentStart', subagentStart);
    if (known) await vi.waitFor(() => expect(agent.one()?.toolUseId).toBe('t1'));
    agent.esc();
    expect(agent.shows()).toBe('running');
    return agent;
  };

  it.each([true, false])('is waited for (its call known: %s), and goes on once it lands', async (known) => {
    const agent = await pending(known);
    agent.hook('PostToolUse', launched('a1', 't1'));
    agent.hook('UserPromptSubmit', { prompt: 'more' });
    expect(agent.shows()).toBe('running');
    expect(agent.one()).toMatchObject({ background: true });
  });

  it('was cut off if its call failed, or never returned by the next message', async () => {
    const failed = await pending(true);
    failed.hook('PostToolUseFailure', { ...call(), error: 'x', is_interrupt: true });
    expect(failed.shows()).toBe('done stopped');
    const lost = await pending(true);
    lost.hook('UserPromptSubmit', { prompt: 'more' });
    expect(lost.shows()).toBe('done stopped');
  });

  it('was cut off with the subagent that made it', async () => {
    const agent = await begun('foreground');
    agent.hook('PreToolUse', { ...call('t2', { run_in_background: true }), agent_id: 'a1' });
    agent.meta('t2', 'a2');
    agent.hook('SubagentStart', { ...subagentStart, agent_id: 'a2' });
    await vi.waitFor(() => expect(agent.one('a2')).toMatchObject({ toolUseId: 't2', parentId: 'a1' }));
    agent.esc();
    expect(agent.one('a2')!.state).toBe('running');
    agent.hook('UserPromptSubmit', { prompt: 'more' });
    expect(agent.one('a2')).toMatchObject({ state: 'done', stopped: true });
  });

  it("is waited for when it is a workflow's too", async () => {
    for (const lands of [true, false]) {
      const agent = claudeAgent();
      agents.push(agent);
      agent.hook('UserPromptSubmit', { prompt: 'go' });
      agent.hook('PreToolUse', { tool_name: 'Workflow', tool_use_id: 'w' });
      agent.hook('SubagentStart', { agent_id: 'a1', agent_type: 'workflow-subagent' });
      agent.esc();
      expect(agent.shows()).toBe('running');
      if (lands) agent.hook('PostToolUse', workflowLaunched);
      agent.hook('UserPromptSubmit', { prompt: 'more' });
      await settled();
      expect(agent.shows()).toBe(lands ? 'running' : 'done stopped');
    }
  });

});
