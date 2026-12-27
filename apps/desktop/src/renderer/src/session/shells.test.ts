import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { AgentShell, AgentWorkflow, ChatEntry, ShellEnd, WorkflowEnd } from '@agent-board/daemon/protocol';
import { cardShells, chatShells, followShells, seeShells, SHELL_HOLD_MS, shellBar, shellWords, type CommandShell, type SeenShell, type Shell } from './shells';

const at = (time: string) => `2026-10-10T${time}.000Z`;

/** A command the agent left running in the background: its call, and the result that says so. */
const started = (id: string, command: string, time: string): ChatEntry[] => [
  { kind: 'tool-call', id, name: 'Bash', input: { command, run_in_background: true }, at: at(time) },
  { kind: 'tool-result', id, output: 'Command running in background', isError: false, background: { taskId: `task-${id}` }, at: at(time) },
];
const ended = (toolUseId: string, outcome: ShellEnd['outcome'], time: string, exitCode?: number): ChatEntry => ({
  kind: 'notified',
  shell: { toolUseId, outcome, ...(exitCode === undefined ? {} : { exitCode }) },
  at: at(time),
});
const said = (text = 'And now?'): ChatEntry => ({ kind: 'user', text });
const running = (toolUseId: string | null, command: string, time: string): SeenShell => ({ toolUseId, command, startedAt: at(time), running: true });

const known = (entries: ChatEntry[], seen: SeenShell[] = []) => chatShells(entries, seen).list;
const bar = (entries: ChatEntry[], seen: SeenShell[] = []) => shellBar(known(entries, seen));

describe("a shell's state", () => {
  test('its end says how it went, and how long it took from when it was left running', () => {
    expect(known([...started('a', 'pnpm seed', '10:00:00'), ended('a', 'finished', '10:01:52', 0)])).toMatchObject([
      { id: 'a', command: 'pnpm seed', state: 'finished', ms: 112_000 },
    ]);
    expect(known([...started('a', 'pnpm dev', '10:00:00'), ended('a', 'failed', '10:00:03', 1)])).toMatchObject([{ state: 'failed', exitCode: 1 }]);
    expect(known([...started('a', 'pnpm dev', '10:00:00'), ended('a', 'stopped', '10:00:03')])).toMatchObject([{ state: 'stopped' }]);
  });

  test('it runs while the board says it does, which its end overrules', () => {
    const entries = started('a', 'pnpm dev', '10:00:00');
    const seen = [running('a', 'pnpm dev', '10:00:00')];
    expect(known(entries, seen)).toMatchObject([{ id: 'a', state: 'running', since: at('10:00:00'), inChat: true }]);
    expect(known([...entries, ended('a', 'finished', '10:00:09', 0)], seen)).toMatchObject([{ state: 'finished' }]);
  });

  test('one left running whose end is unknown has no state: the transcript alone never says it runs', () => {
    expect(known(started('a', 'pnpm dev', '10:00:00'))).toEqual([]);
  });

  test('a command that ran in the foreground is no shell', () => {
    expect(
      known([
        { kind: 'tool-call', id: 'a', name: 'Bash', input: { command: 'ls' }, at: at('10:00:00') },
        { kind: 'tool-result', id: 'a', output: '', isError: false, at: at('10:00:01') },
      ]),
    ).toEqual([]);
  });

  test('one running with no call named is the newest call of the same command that has not ended', () => {
    const entries = [
      ...started('first', 'pnpm dev', '10:00:00'),
      ...started('second', 'pnpm dev', '10:05:00'),
      ...started('third', 'pnpm dev', '10:06:00'),
      ended('third', 'failed', '10:06:02', 1),
      ...started('other', 'pnpm test --watch', '10:07:00'),
    ];
    const states = known(entries, [running(null, 'pnpm dev', '10:05:00')]).map(({ id, state }) => [id, state]);
    expect(states).toEqual([
      ['second', 'running'],
      ['third', 'failed'],
    ]);
  });

  test("two running with no call named are two calls, and neither takes one another shell names", () => {
    const entries = [...started('a', 'pnpm dev', '10:00:00'), ...started('b', 'pnpm dev', '10:01:00'), ...started('c', 'pnpm dev', '10:02:00')];
    const seen = [running(null, 'pnpm dev', '10:00:00'), running(null, 'pnpm dev', '10:01:00'), running('c', 'pnpm dev', '10:02:00')];
    expect(known(entries, seen).map(({ id, state }) => [id, state])).toEqual([
      ['a', 'running'],
      ['b', 'running'],
      ['c', 'running'],
    ]);
  });

  test("one the chat has no call of still counts, a subagent's or one too old, and says it is not in the chat", () => {
    const seen = [running('sub', 'pnpm test --watch', '09:00:00'), running(null, 'pnpm dev', '09:30:00')];
    expect(known(started('a', 'pnpm mail', '10:00:00'), [...seen, running('a', 'pnpm mail', '10:00:00')])).toMatchObject([
      { id: 'sub', command: 'pnpm test --watch', state: 'running', inChat: false },
      { command: 'pnpm dev', toolUseId: null, state: 'running', inChat: false },
      { id: 'a', inChat: true },
    ]);
  });

  test('how one the chat has no call of ended is still told, once it was seen running', () => {
    const [shell] = known([ended('old', 'failed', '10:02:00', 1)], [{ ...running('old', 'pnpm dev', '10:00:00'), running: false }]);
    expect(shell).toMatchObject({ id: 'old', command: 'pnpm dev', state: 'failed', exitCode: 1, ms: 120_000, inChat: false });
    expect(known([ended('unheard', 'failed', '10:02:00', 1)])).toEqual([]);
  });
});

describe('a shell seen running', () => {
  const dev: AgentShell = { toolUseId: 'a', command: 'pnpm dev', startedAt: at('10:00:00') };
  const time = Date.parse(at('10:10:00'));

  test('runs for up to ten seconds more once the board no longer lists it, while its end is on its way', () => {
    const seen = seeShells(seeShells([], [dev], time), [], time + 1_000);
    expect(seen).toMatchObject([{ toolUseId: 'a', running: true }]);
    // The ten seconds written out, so a change to SHELL_HOLD_MS shows here.
    expect(seeShells(seen, [], time + 1_000 + 10_000 - 1)).toMatchObject([{ running: true }]);
    expect(seeShells(seen, [], time + 1_000 + 10_000)).toMatchObject([{ running: false }]);
  });

  test('runs again when the board lists it again, and one no call names is forgotten once it is past', () => {
    const gone = seeShells(seeShells([], [dev], time), [], time);
    expect(seeShells(gone, [dev], time + 5_000)).toEqual([{ ...dev, running: true }]);
    const nameless = seeShells([], [{ ...dev, toolUseId: null }], time);
    const held = seeShells(nameless, [], time);
    expect(held).toHaveLength(1);
    expect(seeShells(held, [], time + SHELL_HOLD_MS)).toEqual([]);
  });

  test('is the same list while nothing about it changed', () => {
    const seen = seeShells([], [dev], time);
    expect(seeShells(seen, [{ ...dev }], time + 60_000)).toBe(seen);
  });
});

describe('following the shells the board lists', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const dev: AgentShell = { toolUseId: 'a', command: 'pnpm dev', startedAt: at('10:00:00') };
  /** Follows from a shell that ran until the board listed none, and gives whether it still counts as running. */
  const gone = () => {
    let seen = seeShells([], [dev], performance.now());
    const onSeen = vi.fn((next: SeenShell[]) => void (seen = next));
    const stop = followShells(seen, [], onSeen);
    return { onSeen, stop, runs: () => seen.some((shell) => shell.running) };
  };

  test('lets one go once it has been held, with nothing else happening', async () => {
    const { runs } = gone();
    await vi.advanceTimersByTimeAsync(SHELL_HOLD_MS - 1);
    expect(runs()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs()).toBe(false);
  });

  test('lets it go as soon when the clock is set back while it is held', async () => {
    const { runs } = gone();
    await vi.advanceTimersByTimeAsync(5_000);
    vi.setSystemTime(Date.now() - 3_600_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(runs()).toBe(false);
  });

  test('looks again when a look comes too early', async () => {
    const early = vi.spyOn(performance, 'now');
    const { runs } = gone();
    const real = performance.now();
    early.mockReturnValue(real + SHELL_HOLD_MS - 0.5);
    await vi.advanceTimersByTimeAsync(SHELL_HOLD_MS);
    expect(runs()).toBe(true);
    early.mockReturnValue(real + SHELL_HOLD_MS);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs()).toBe(false);
    early.mockRestore();
  });

  test('tells of nothing once stopped, nor when nothing changed', async () => {
    const { onSeen, stop } = gone();
    expect(onSeen).toHaveBeenCalledTimes(1);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onSeen).toHaveBeenCalledTimes(1);
    const seen = seeShells([], [dev], performance.now());
    followShells(seen, [{ ...dev }], onSeen);
    expect(onSeen).toHaveBeenCalledTimes(1);
  });
});

describe("the bar's words", () => {
  const dev = started('a', 'pnpm dev', '10:00:00');
  const watch = started('b', 'pnpm test --watch', '10:01:00');
  const mail = started('c', 'pnpm mail:preview', '10:02:00');
  const devRuns = running('a', 'pnpm dev', '10:00:00');
  const watchRuns = running('b', 'pnpm test --watch', '10:01:00');

  test('nothing runs: no bar', () => {
    expect(bar([])).toBeUndefined();
    expect(bar([...dev, ended('a', 'finished', '10:01:00', 0)])).toBeUndefined();
    expect(bar([...dev, ended('a', 'stopped', '10:01:00')])).toBeUndefined();
  });

  test('one running has its command and since when', () => {
    expect(bar(dev, [devRuns])).toEqual({ running: '1 shell running', commands: 'pnpm dev', since: at('10:00:00') });
  });

  test('several running have their commands and no time', () => {
    expect(bar([...dev, ...watch], [devRuns, watchRuns])).toEqual({ running: '2 shells running', commands: 'pnpm dev · pnpm test --watch' });
  });

  test('a failure beside running ones is counted apart from them, and its command comes first', () => {
    expect(bar([...dev, ...watch, ...mail, ended('c', 'failed', '10:03:00', 1)], [devRuns, watchRuns])).toEqual({
      running: '2 shells running',
      failed: '1 failed',
      commands: 'pnpm mail:preview · pnpm dev · pnpm test --watch',
    });
  });

  test('a failure alone says its exit code, when it is known, and several their count', () => {
    expect(bar([...dev, ended('a', 'failed', '10:03:00', 137)])).toEqual({ failed: 'Shell failed, exit 137', commands: 'pnpm dev' });
    expect(bar([...dev, ended('a', 'failed', '10:03:00')])).toMatchObject({ failed: 'Shell failed' });
    expect(bar([...dev, ...watch, ended('a', 'failed', '10:03:00', 1), ended('b', 'failed', '10:03:00', 2)])).toEqual({
      failed: '2 shells failed',
      commands: 'pnpm dev · pnpm test --watch',
    });
  });

  test("a failure keeps the bar until the next message, whoever it is from; a background task's report is none", () => {
    const failed = [...dev, ended('a', 'failed', '10:03:00', 1)];
    expect(bar([...failed, { kind: 'notified' }, { kind: 'assistant', text: 'It failed.' }])).toBeDefined();
    expect(bar([...failed, said()])).toBeUndefined();
    expect(bar([...failed, { kind: 'user', text: 'Carry on', from: { ref: 'agent:1', name: 'Lead' } as never }])).toBeUndefined();
  });

  test('a failure goes once the same command is started again, and stays gone after that one ends', () => {
    const again = [...dev, ended('a', 'failed', '10:03:00', 1), ...started('d', 'pnpm dev', '10:04:00')];
    expect(bar(again, [running('d', 'pnpm dev', '10:04:00')])).toEqual({ running: '1 shell running', commands: 'pnpm dev', since: at('10:04:00') });
    expect(bar([...again, ended('d', 'finished', '10:05:00', 0)])).toBeUndefined();
  });
});

describe('what the card lists', () => {
  const before = [...started('old', 'pnpm lint', '09:00:00'), ended('old', 'finished', '09:01:00', 0), said()];
  const now = [...before, ...started('a', 'pnpm seed', '10:00:00'), ...started('b', 'pnpm dev', '10:01:00'), ended('a', 'finished', '10:02:00', 0)];
  const listed = (...pressed: string[]) => cardShells(known(now, [running('b', 'pnpm dev', '10:01:00')]), pressed).map((shell) => shell.id);

  test('the running ones and those that ended since the last message, oldest first', () => {
    expect(listed()).toEqual(['a', 'b']);
  });

  test('and an older one whose badge was pressed', () => {
    expect(listed('old')).toEqual(['old', 'a', 'b']);
  });
});

describe("a badge's words", () => {
  const shell = (over: Partial<CommandShell>): Shell => ({ kind: 'shell', id: 'a', toolUseId: 'a', command: 'pnpm dev', state: 'running', inChat: true, recent: true, rerun: false, ...over });

  test('say how it stands, and never how long it has run', () => {
    expect(shellWords(shell({ since: at('10:00:00') }))).toBe('running');
    expect(shellWords(shell({ state: 'finished', ms: 112_000 }))).toBe('finished in 1m 52s');
    expect(shellWords(shell({ state: 'finished' }))).toBe('finished');
    expect(shellWords(shell({ state: 'failed', exitCode: 1 }))).toBe('failed, exit 1');
    expect(shellWords(shell({ state: 'failed' }))).toBe('failed');
    expect(shellWords(shell({ state: 'stopped', ms: 3_000 }))).toBe('stopped');
  });
});

describe('the last message', () => {
  test('is counted from the start of the conversation, not of what the chat has of it', () => {
    expect(chatShells([said(), { kind: 'assistant', text: 'Yes.' }], [], 120).lastMessage).toBe(120);
    expect(chatShells([], []).lastMessage).toBe(-1);
  });
});

describe('workflows', () => {
  /** A workflow the agent launched: its call, whose script names it, and the result that says so. */
  const launched = (id: string, name: string, time: string): ChatEntry[] => [
    { kind: 'tool-call', id, name: 'Workflow', input: { script: 'export const meta = {}' }, at: at(time) },
    { kind: 'tool-result', id, output: 'Workflow launched', isError: false, workflow: { taskId: `task-${id}`, name }, at: at(time) },
  ];
  const over = (toolUseId: string, time: string, end: Omit<WorkflowEnd, 'toolUseId'>): ChatEntry => ({ kind: 'notified', workflow: { toolUseId, ...end }, at: at(time) });
  const runs = (toolUseId: string | null, name: string, time: string): SeenShell => ({ toolUseId, name, startedAt: at(time), running: true });
  const review = launched('w', 'review-checkout', '10:00:00');
  const dev = started('a', 'pnpm dev', '09:00:00');
  const devRuns = running('a', 'pnpm dev', '09:00:00');

  test('one runs while the board says so, by the name its script gives it', () => {
    expect(known(review, [runs('w', 'review-checkout', '10:00:00')])).toEqual([
      { kind: 'workflow', id: 'w', toolUseId: 'w', name: 'review-checkout', state: 'running', since: at('10:00:00'), inChat: true, recent: true, rerun: false },
    ]);
  });

  test('one the board has listed before its launch is told runs too, and one with no call named finds it', () => {
    expect(known(review.slice(0, 1), [runs('w', 'review-checkout', '10:00:00')])).toMatchObject([{ kind: 'workflow', name: 'review-checkout', inChat: true }]);
    expect(known(review, [runs(null, 'review-checkout', '10:00:01')])).toMatchObject([{ id: 'w', state: 'running' }]);
  });

  test('once the session has gone with no end told, nothing says it runs', () => {
    expect(known(review)).toEqual([]);
    expect(bar(review)).toBeUndefined();
  });

  test("its end says how it went, with the counts and the time Claude's notice gives", () => {
    const end = { outcome: 'failed', agents: 10, failed: 2, tokens: 910_000, ms: 372_000 } as const;
    expect(known([...review, over('w', '10:07:00', end)])).toMatchObject([{ state: 'failed', agents: 10, failed: 2, tokens: 910_000, ms: 372_000 }]);
    const [bare] = known([...review, over('w', '10:07:00', { outcome: 'ended' })]);
    expect(bare).toMatchObject({ state: 'ended', ms: 420_000 });
    expect(bare).not.toHaveProperty('agents');
  });

  test('come before the shells, whichever started first', () => {
    expect(known([...dev, ...review], [devRuns, runs('w', 'review-checkout', '10:00:00')]).map(({ id }) => id)).toEqual(['w', 'a']);
  });

  test('are never taken for a shell whose command is the same word', () => {
    expect(known([...started('a', 'lint', '10:00:00'), ...launched('w', 'lint', '10:00:00')], [runs(null, 'lint', '10:00:00')])).toMatchObject([{ id: 'w', kind: 'workflow' }]);
  });

  test("the bar counts them apart from shells, and names the only one running's call", () => {
    const one = runs('w', 'review-checkout', '10:00:00');
    expect(bar(review, [one])).toEqual({ running: '1 workflow running', commands: 'review-checkout', since: at('10:00:00'), workflow: 'w' });
    expect(bar([...review, ...launched('x', 'docs', '10:01:00')], [one, runs('x', 'docs', '10:01:00')])).toEqual({ running: '2 workflows running', commands: 'review-checkout · docs' });
    expect(bar([...dev, ...review], [devRuns, one])).toEqual({ running: '1 workflow, 1 shell running', commands: 'review-checkout · pnpm dev' });
  });

  test('a failed one keeps the bar until the next message; a finished, stopped or ended one has none', () => {
    const failed = [...review, over('w', '10:07:00', { outcome: 'failed' })];
    expect(bar(failed)).toEqual({ failed: 'Workflow failed', commands: 'review-checkout' });
    expect(bar([...failed, said()])).toBeUndefined();
    expect(bar([...failed, ...dev, ended('a', 'failed', '10:08:00', 1)])).toMatchObject({ failed: '1 workflow, 1 shell failed' });
    for (const outcome of ['finished', 'stopped', 'ended'] as const) expect(bar([...review, over('w', '10:07:00', { outcome })])).toBeUndefined();
  });

  test('a badge says how one stands', () => {
    const words = (end: Omit<WorkflowEnd, 'toolUseId'>) => known([...review, over('w', '10:09:40', end)]).map(shellWords);
    expect(words({ outcome: 'finished', ms: 580_000 })).toEqual(['finished in 9m 40s']);
    expect(words({ outcome: 'failed', failed: 2 })).toEqual(['failed']);
    expect(words({ outcome: 'stopped' })).toEqual(['stopped']);
    expect(words({ outcome: 'ended' })).toEqual(['ended']);
  });

  test('one the board stops listing is held as a shell is', () => {
    const listed: AgentWorkflow = { toolUseId: 'w', name: 'review-checkout', startedAt: at('10:00:00') };
    const held = seeShells(seeShells([], [listed], 0), [], 1_000);
    expect(held).toMatchObject([{ name: 'review-checkout', running: true }]);
    expect(seeShells(held, [], 1_000 + SHELL_HOLD_MS)).toMatchObject([{ running: false }]);
  });
});
