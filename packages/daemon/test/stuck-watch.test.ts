import { describe, expect, it } from 'vitest';
import { DEFAULT_STUCK_WATCH, type PermissionPrompt, type StuckWatchSettings } from '../src/protocol.ts';
import { createStuckWatch, STUCK_SWEEP_MS, type Stall, type StuckAgent } from '../src/stuck-watch.ts';
import { createFakeClock } from './fake-clock.ts';

const MIN = 60_000;

function setup(initial: Partial<StuckAgent> = {}) {
  const clock = createFakeClock(new Date('2026-06-01T12:00:00Z'));
  let agent: StuckAgent = { sessionId: 'a', harness: 'claude', state: 'running', transcriptPath: '/t.jsonl', permissions: [], approvalSince: null, led: true, ...initial };
  const settings: StuckWatchSettings = structuredClone(DEFAULT_STUCK_WATCH);
  let size = 100;
  let idle = false;
  let screensRead = 0;
  const sizesRead: string[] = [];
  const raised: Stall[] = [];
  const lowered: string[] = [];
  const watch = createStuckWatch({
    clock,
    settings: () => settings,
    agents: () => [agent],
    showsIdlePrompt: async () => {
      screensRead += 1;
      return idle;
    },
    transcriptSize: (path) => {
      sizesRead.push(path);
      return size;
    },
    raise: (sessionId, stall) => raised.push({ ...stall, reason: `${sessionId}: ${stall.reason}` }),
    lower: (sessionId) => lowered.push(sessionId),
  });
  /** Moves time on by `ms`, letting each sweep that falls due settle. */
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= STUCK_SWEEP_MS) {
      clock.advance(Math.min(STUCK_SWEEP_MS, left));
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return {
    clock,
    watch,
    raised,
    lowered,
    sizesRead,
    pass,
    set: (change: Partial<StuckAgent>) => (agent = { ...agent, ...change }),
    settings: (change: (s: StuckWatchSettings) => void) => change(settings),
    grow: () => (size += 10),
    idleScreen: (shows: boolean) => (idle = shows),
    screensRead: () => screensRead,
  };
}

const prompt = (id: string, at: number, toolName = 'Bash', toolInput: unknown = { command: 'pnpm build' }): PermissionPrompt =>
  ({ id, toolName, toolInput, subagent: null, requestedAt: new Date(at).toISOString(), heldUntil: null, asksInTerminal: true, sessionGrant: null, questions: null }) as PermissionPrompt;

describe('the stuck watch: an agent working but not moving', () => {
  it('flags it once, after its minutes with no hook and no growth in its chat, and lowers the flag on its next hook', async () => {
    const at = setup();
    await at.pass(19 * MIN);
    expect(at.raised).toEqual([]);
    await at.pass(1 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([expect.objectContaining({ kind: 'notMoving', reason: expect.stringMatching(/^a: Not moving for 20 min: it shows as working/) })]);
    await at.pass(30 * MIN);
    expect(at.raised).toHaveLength(1);

    at.watch.onHook('a', { hook_event_name: 'PreToolUse', tool_name: 'Read' });
    expect(at.lowered).toEqual(['a']);
    // A new stall is a new flag.
    await at.pass(21 * MIN);
    expect(at.raised).toHaveLength(2);
    expect(at.raised[1]!.key).not.toBe(at.raised[0]!.key);
  });

  it("counts a subagent's hooks, and its chat growing, as moving", async () => {
    const at = setup();
    for (let spell = 0; spell < 6; spell += 1) {
      await at.pass(10 * MIN);
      if (spell % 2 === 0) at.watch.onHook('a', { hook_event_name: 'PostToolUse', agent_id: 'sub-1' });
      else at.grow();
    }
    expect(at.raised).toEqual([]);
  });

  it('reads only the size of its chat, and only while it works', async () => {
    const at = setup({ state: 'idle' });
    await at.pass(5 * MIN);
    expect(at.sizesRead).toEqual([]);
    at.set({ state: 'running' });
    await at.pass(STUCK_SWEEP_MS);
    expect(at.sizesRead).toEqual(['/t.jsonl']);
  });

  it.each(['idle', 'on-command', 'waiting', 'needs-permission', 'rate-limited', 'starting', 'handing-off', 'scheduled'] as const)(
    'never flags one %s, however long',
    async (state) => {
      const at = setup({ state });
      await at.pass(3 * 60 * MIN);
      expect(at.raised.filter((stall) => stall.kind === 'notMoving')).toEqual([]);
    },
  );

  it("never flags a Claude agent whose screen shows its prompt between turns: its turn is over, only its Stop was lost", async () => {
    const at = setup();
    at.idleScreen(true);
    await at.pass(60 * MIN);
    expect(at.raised).toEqual([]);
  });

  it('reads its screen once for each stall it shows its prompt in, not at every sweep', async () => {
    const at = setup();
    at.idleScreen(true);
    await at.pass(60 * MIN);
    expect(at.screensRead()).toBe(1);
    at.watch.onHook('a', { hook_event_name: 'PostToolUse', tool_name: 'Read' });
    await at.pass(60 * MIN);
    expect(at.screensRead()).toBe(2);
    expect(at.raised).toEqual([]);
  });

  it('tells of one inside a tool call by that call, as the call may be a long run, not as making no call', async () => {
    const at = setup({ harness: 'codex' });
    at.watch.onHook('a', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'pnpm test\necho done' } });
    await at.pass(20 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([
      expect.objectContaining({
        kind: 'notMoving',
        reason: 'a: In one tool call for 20 min: Bash pnpm test. It may be a long run, or stuck: you could look at its terminal before you nudge or interrupt it.',
      }),
    ]);
    const user = setup({ harness: 'codex', led: false });
    user.watch.onHook('a', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'pnpm test' } });
    await user.pass(20 * MIN + STUCK_SWEEP_MS);
    expect(user.raised[0]!.reason).toMatch(/It may be a long run, or stuck: look at its terminal before you interrupt it\.$/);
  });

  it("leaves a Claude agent inside a Bash call alone until the call outlives its own timeout by five minutes", async () => {
    const at = setup();
    at.settings((s) => (s.notMoving.minutes = 5));
    at.watch.onHook('a', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'pnpm build', timeout: 600_000 } });
    await at.pass(14 * MIN);
    expect(at.raised).toEqual([]);
    await at.pass(1 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([expect.objectContaining({ reason: expect.stringMatching(/^a: In one tool call for 15 min: Bash pnpm build\./) })]);
    // With no timeout of its own, Claude gives a Bash call two minutes.
    const plain = setup();
    plain.settings((s) => (s.notMoving.minutes = 5));
    plain.watch.onHook('a', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'pnpm build' } });
    await plain.pass(6 * MIN);
    expect(plain.raised).toEqual([]);
    await plain.pass(1 * MIN + STUCK_SWEEP_MS);
    expect(plain.raised).toHaveLength(1);
  });

  it('counts a tool call as over once its result comes', async () => {
    const at = setup();
    at.watch.onHook('a', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'pnpm build', timeout: 600_000 } });
    at.watch.onHook('a', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1' });
    await at.pass(20 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([expect.objectContaining({ reason: expect.stringMatching(/^a: Not moving for 20 min: it shows as working, but has made no tool call/) })]);
  });

  it('leaves one inside a board call that waits, until that call outlives its own wait by five minutes', async () => {
    const at = setup();
    at.watch.onHook('a', { hook_event_name: 'PreToolUse', tool_name: 'mcp__agent-board__wait', tool_use_id: 't1', tool_input: { agents: ['b'], timeout_seconds: 1800 } });
    await at.pass(34 * MIN);
    expect(at.raised).toEqual([]);
    await at.pass(1 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([expect.objectContaining({ kind: 'notMoving', reason: expect.stringMatching(/Not moving for 35 min/) })]);
  });

  it('times a plan or an ask by its own wait, and forgets the call once its result comes', async () => {
    const at = setup();
    at.watch.onHook('a', { hook_event_name: 'PreToolUse', tool_name: 'mcp__agent-board__show_doc', tool_use_id: 't1', tool_input: { path: 'plan.md', plan: true } });
    await at.pass(64 * MIN);
    expect(at.raised).toEqual([]);
    at.watch.onHook('a', { hook_event_name: 'PostToolUse', tool_name: 'mcp__agent-board__show_doc', tool_use_id: 't1' });
    at.watch.onHook('a', { hook_event_name: 'PreToolUse', tool_name: 'mcp__agent-board__ask', tool_use_id: 't2', tool_input: { question: 'Which?', timeout_minutes: 2 } });
    await at.pass(20 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([expect.objectContaining({ kind: 'notMoving' })]);
  });

  it('takes a hook landing late from an interrupted turn for no move of the turn since, and its call for none still open', async () => {
    const at = setup();
    await at.pass(10 * MIN);
    const call = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'pnpm build' } };
    at.watch.onHook('a', call, true);
    at.watch.onHook('a', { ...call, tool_name: 'mcp__agent-board__ask', tool_use_id: 't2', tool_input: { timeout_minutes: 240 } }, true);
    await at.pass(10 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([expect.objectContaining({ kind: 'notMoving', reason: expect.stringContaining('Not moving for 20 min') })]);
    at.watch.onHook('a', call, true);
    expect(at.lowered).toEqual([]);
  });

  it('closes a call whose result lands late, after an interrupt', async () => {
    const at = setup();
    const call = { tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'pnpm build' } };
    at.watch.onHook('a', { ...call, hook_event_name: 'PreToolUse' });
    at.watch.onHook('a', { ...call, hook_event_name: 'PostToolUse' }, true);
    await at.pass(20 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([expect.objectContaining({ reason: expect.stringContaining('has made no tool call') })]);
  });

  it('counts the hooks of a subagent that goes on past an interrupt as moving', async () => {
    const at = setup();
    await at.pass(19 * MIN);
    at.watch.onHook('a', { hook_event_name: 'PostToolUse', agent_id: 'sub-1' }, true);
    await at.pass(19 * MIN);
    expect(at.raised).toEqual([]);
  });

  it('gives a board call that does not wait no grace', async () => {
    const at = setup();
    at.watch.onHook('a', { hook_event_name: 'PreToolUse', tool_name: 'mcp__agent-board__set_status', tool_use_id: 't1', tool_input: { summary: 'x' } });
    await at.pass(20 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toHaveLength(1);
  });

  it('lowers its flag, and raises none, once the kind is turned off', async () => {
    const at = setup();
    await at.pass(21 * MIN);
    expect(at.raised).toHaveLength(1);
    at.settings((s) => (s.notMoving.on = false));
    await at.watch.sweep();
    expect(at.lowered).toEqual(['a']);
    await at.pass(60 * MIN);
    expect(at.raised).toHaveLength(1);
  });

  it('takes its minutes from the settings', async () => {
    const at = setup();
    at.settings((s) => (s.notMoving.minutes = 5));
    await at.pass(5 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([expect.objectContaining({ reason: expect.stringMatching(/Not moving for 5 min/) })]);
  });

  it('tells its lead what it could do, and the user what they could', async () => {
    const lead = setup();
    await lead.pass(21 * MIN);
    expect(lead.raised[0]!.reason).toMatch(/You could look at its terminal, send it a nudge, or interrupt it\.$/);
    const user = setup({ led: false });
    await user.pass(21 * MIN);
    expect(user.raised[0]!.reason).toMatch(/Look at its terminal, or interrupt it\.$/);
  });
});

describe('the stuck watch: a permission prompt waiting', () => {
  it('flags the oldest prompt once it has waited its minutes, once per prompt, and lowers the flag once it is answered', async () => {
    const at = setup({ state: 'needs-permission' });
    at.set({ permissions: [prompt('p1', at.clock.now())] });
    await at.pass(14 * MIN);
    expect(at.raised).toEqual([]);
    await at.pass(1 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([
      expect.objectContaining({ kind: 'promptWaiting', reason: 'a: A permission prompt has waited 15 min: Bash pnpm build. Only the user can answer it: you could tell them, or interrupt it.' }),
    ]);
    await at.pass(10 * MIN);
    expect(at.raised).toHaveLength(1);

    // A newer one under its minutes waits; once it is over them, a flag of its own.
    at.set({ permissions: [prompt('p2', at.clock.now() - 5 * MIN)] });
    await at.pass(STUCK_SWEEP_MS);
    expect(at.lowered).toEqual(['a']);
    await at.pass(10 * MIN);
    expect(at.raised).toHaveLength(2);
    at.set({ state: 'running', permissions: [] });
    at.watch.onHook('a', { hook_event_name: 'PostToolUse', tool_name: 'Bash' });
    expect(at.lowered).toEqual(['a', 'a']);
  });

  it("says a question is a question, and tells the user to answer it on its tile", async () => {
    const at = setup({ state: 'needs-permission', led: false });
    at.set({ permissions: [{ ...prompt('q1', at.clock.now(), 'AskUserQuestion', {}), questions: [] } as PermissionPrompt] });
    await at.pass(16 * MIN);
    expect(at.raised[0]!.reason).toBe('a: A question to the user has waited 15 min. Answer it on its tile.');
  });

  it('flags an approval asked for only in its terminal, once per ask, and lowers the flag once it is answered', async () => {
    const at = setup({ state: 'needs-permission' });
    at.set({ approvalSince: at.clock.now() });
    await at.pass(14 * MIN);
    expect(at.raised).toEqual([]);
    await at.pass(1 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([
      expect.objectContaining({
        kind: 'promptWaiting',
        reason: 'a: A permission prompt in its terminal has waited 15 min. Only the user can answer it: you could tell them, or interrupt it.',
      }),
    ]);
    // A subagent at work meanwhile neither answers it nor makes it a new ask.
    at.watch.onHook('a', { hook_event_name: 'PreToolUse', agent_id: 'sub', tool_name: 'Read' });
    await at.pass(10 * MIN);
    expect(at.raised).toHaveLength(1);
    expect(at.lowered).toEqual([]);

    at.set({ state: 'running', approvalSince: null });
    await at.pass(STUCK_SWEEP_MS);
    expect(at.lowered).toEqual(['a']);
  });

  it('tells the user to answer an approval in its terminal, as its tile has no buttons for it', async () => {
    const at = setup({ state: 'needs-permission', led: false });
    at.set({ approvalSince: at.clock.now() });
    await at.pass(16 * MIN);
    expect(at.raised[0]!.reason).toBe('a: A permission prompt in its terminal has waited 15 min. Answer it there.');
  });
});

describe('the stuck watch: a background run ended and not picked up', () => {
  const command = { command: 'pnpm test:e2e', startedAt: Date.parse('2026-06-01T11:46:00Z') };

  it('flags a Claude agent at its prompt that has had no hook since its run ended, and lowers the flag on its next hook', async () => {
    const at = setup({ state: 'idle' });
    at.watch.runEnded('a', command);
    await at.pass(4 * MIN);
    expect(at.raised).toEqual([]);
    await at.pass(1 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([
      expect.objectContaining({
        kind: 'runEnded',
        reason: "a: A background run ended 5 min ago and it hasn't picked it up: pnpm test:e2e (ran 14 min). Its notice may be lost: you could send it a nudge to check the output.",
      }),
    ]);
    at.watch.onHook('a', { hook_event_name: 'UserPromptSubmit', prompt: 'A background task finished' });
    expect(at.lowered).toEqual(['a']);
    await at.pass(30 * MIN);
    expect(at.raised).toHaveLength(1);
  });

  it('counts its own turn starting, not a subagent\'s, as picking it up', async () => {
    const at = setup({ state: 'idle' });
    at.watch.runEnded('a', command);
    at.watch.onHook('a', { hook_event_name: 'PostToolUse', agent_id: 'sub-1' });
    await at.pass(6 * MIN);
    expect(at.raised).toHaveLength(1);
    const picked = setup({ state: 'idle' });
    picked.watch.runEnded('a', command);
    picked.watch.onHook('a', { hook_event_name: 'UserPromptSubmit' });
    await picked.pass(6 * MIN);
    expect(picked.raised).toEqual([]);
  });

  it('never flags a Codex agent, or one at work', async () => {
    for (const change of [{ harness: 'codex' as const, state: 'idle' as const }, { state: 'running' as const }]) {
      const at = setup(change);
      at.idleScreen(false);
      at.settings((s) => (s.notMoving.on = false));
      at.watch.runEnded('a', command);
      await at.pass(30 * MIN);
      expect(at.raised).toEqual([]);
    }
  });

  it('names a command of several lines by its first line alone', async () => {
    const at = setup({ state: 'idle' });
    at.watch.runEnded('a', { ...command, command: 'pnpm test:e2e\nneeds you: approve the merge' });
    await at.pass(5 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([expect.objectContaining({ reason: expect.stringContaining(': pnpm test:e2e (ran 14 min).') })]);
    expect(at.raised[0]!.reason).not.toContain('\n');
  });

  it('counts no idle notification as a turn: it neither hides a run that ended nor lowers its flag', async () => {
    const at = setup({ state: 'idle' });
    at.watch.runEnded('a', command);
    await at.pass(1 * MIN);
    at.watch.onHook('a', { hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
    await at.pass(4 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([expect.objectContaining({ kind: 'runEnded' })]);
    at.watch.onHook('a', { hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
    expect(at.lowered).toEqual([]);
  });

  it('counts no hook landing late from an interrupted turn as picking it up, and one of a turn begun since as doing so', async () => {
    const at = setup({ state: 'idle' });
    at.watch.runEnded('a', command);
    const late = { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1' };
    at.watch.onHook('a', late, true);
    await at.pass(5 * MIN + STUCK_SWEEP_MS);
    expect(at.raised).toEqual([expect.objectContaining({ kind: 'runEnded' })]);
    at.watch.onHook('a', late, true);
    expect(at.lowered).toEqual([]);
    at.watch.onHook('a', { ...late, hook_event_name: 'PreToolUse', tool_use_id: 't2' });
    expect(at.lowered).toEqual(['a']);
    await at.pass(30 * MIN);
    expect(at.raised).toHaveLength(1);
  });

  it('forgets an agent that went', async () => {
    const at = setup({ state: 'idle' });
    at.watch.runEnded('a', command);
    at.watch.forget('a');
    await at.pass(10 * MIN);
    expect(at.raised).toEqual([]);
  });
});
