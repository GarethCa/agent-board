import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Agent, AgentAsk, AgentFlag, AgentState, PermissionPrompt, PlanSummary } from '@agent-board/daemon/protocol';
import { agentFixture } from '../../../../packages/daemon/test/agent-fixture';
import { dismissal, heldPrompts, isProblem, needsYouEffort, type NeedsYouRowKind, rowTicks, stepsLeftWords, stepsWaitKey, stepsWaitLine, needsYou, needsYouEntries, needsYouEffortSections, problemKey, readyToAccept, stillReadyToAccept, secondsLeft, sinceText, sinceTextChangesIn, startSinceClock, toolSummary, unseenCount, waitLeft } from './needs-you';

const agent = (sessionId: string, state: AgentState, fields: Partial<Agent> = {}) =>
  agentFixture({ sessionId, state, createdAt: '2026-10-09T10:00:00.000Z', stateSince: '2026-10-09T10:00:00.000Z', ...fields });

const prompt: PermissionPrompt = {
  id: 'p1',
  toolName: 'Bash',
  toolInput: { command: 'rm -rf dist' },
  subagent: null,
  requestedAt: '2026-10-09T10:00:00.000Z',
  heldUntil: '2026-10-09T10:00:20.000Z',
  asksInTerminal: false,
  sessionGrant: null, dialog: null, plan: null, questions: null,
};
const lapsed: PermissionPrompt = { ...prompt, id: 'p2', heldUntil: null };

const ask: AgentAsk = {
  id: 'q1',
  question: 'Postgres or SQLite?',
  options: ['Postgres', 'SQLite'],
  freeText: false,
  askedAt: '2026-10-09T10:03:00.000Z',
  expiresAt: '2026-10-09T10:33:00.000Z',
  onBoard: false,
  questions: [{ question: 'Postgres or SQLite?', options: ['Postgres', 'SQLite'], freeText: false }],
  answers: [null],
  card: null,
};
const flag = (to: AgentFlag['to'], at = '2026-10-09T10:02:00.000Z'): AgentFlag => ({ id: 1, reason: 'PR #241 is ready for review.', at, to, via: null });

describe('the unseen count', () => {
  it('leaves out an ask whose session was opened, but keeps it in the inbox', () => {
    const agents = [agent('a', 'waiting'), agent('b', 'waiting', { seen: true }), agent('c', 'needs-permission', { permissions: [prompt], seen: true })];
    expect(unseenCount(agents, 'turns')).toBe(1);
    expect(needsYou(agents, 'turns')).toHaveLength(3);
  });

  it('counts a flag to the user until it is cleared, as opening the session clears it', () => {
    expect(unseenCount([agent('a', 'idle', { flag: flag('user'), seen: true })], 'explicit')).toBe(1);
  });

  it('counts a flag raised behind a question the user has seen', () => {
    expect(unseenCount([agent('a', 'waiting', { ask, flag: flag('user'), seen: true })], 'explicit')).toBe(1);
    expect(unseenCount([agent('a', 'waiting', { ask, seen: true })], 'explicit')).toBe(0);
  });
});

describe('the needs-you inbox', () => {
  it('lists only explicit requests by default: permission prompts, questions, plans and flags to the user', () => {
    const agents = [
      agent('running', 'running'),
      agent('turn-ended', 'waiting'),
      agent('idle', 'idle'),
      agent('permission', 'needs-permission'),
      agent('asks', 'waiting', { ask }),
      agent('flagged', 'idle', { flag: flag('user') }),
      agent('done', 'done'),
    ];
    expect(needsYouEntries(agents, 'explicit').map(({ agent: { sessionId }, kind }) => [sessionId, kind])).toEqual([
      ['permission', 'permission'],
      ['flagged', 'flagged'],
      ['asks', 'asks'],
    ]);
  });

  it('lists every agent waiting at its prompt too, as before, with turns', () => {
    const agents = [agent('a', 'running'), agent('b', 'waiting'), agent('c', 'idle'), agent('d', 'needs-permission'), agent('e', 'done')];
    expect(needsYou(agents, 'turns').map((a) => a.sessionId)).toEqual(['b', 'd']);
    expect(needsYouEntries(agents, 'turns').map((entry) => entry.kind)).toEqual(['turn', 'permission']);
  });

  it("leaves a crew member's flag to its orchestrator out, but always lists its permission prompts and questions", () => {
    const agents = [
      agent('lead', 'running'),
      agent('crew-flag', 'idle', { spawnedBy: 'lead', flag: flag('orchestrator') }),
      agent('crew-permission', 'needs-permission', { spawnedBy: 'lead', permissions: [prompt] }),
      agent('crew-asks', 'waiting', { spawnedBy: 'lead', ask }),
    ];
    expect(needsYou(agents, 'explicit').map((a) => a.sessionId)).toEqual(['crew-permission', 'crew-asks']);
  });

  it("leaves a crew member's finished turn out while its orchestrator is live, and lists it again once it has ended", () => {
    const agents = [
      agent('crew-turn', 'waiting', { spawnedBy: 'lead', ledBy: 'lead' }),
      agent('orphan-turn', 'waiting', { spawnedBy: 'lead', ledBy: null }),
      agent('loose-turn', 'waiting'),
      agent('crew-permission', 'needs-permission', { spawnedBy: 'lead', ledBy: 'lead', permissions: [prompt] }),
    ];
    expect(needsYou(agents, 'turns').map((a) => a.sessionId)).toEqual(['orphan-turn', 'loose-turn', 'crew-permission']);
    expect(unseenCount(agents, 'turns')).toBe(3);
  });

  it('puts the oldest request first', () => {
    const agents = [agent('later', 'idle', { flag: flag('user', '2026-10-09T10:05:00.000Z') }), agent('sooner', 'waiting', { ask })];
    expect(needsYou(agents, 'explicit').map((a) => a.sessionId)).toEqual(['sooner', 'later']);
  });

  it('lists an agent with any prompt pending, held or asking in its terminal, whatever its state says', () => {
    expect(needsYou([agent('a', 'running', { permissions: [prompt] })], 'explicit')).toHaveLength(1);
    expect(needsYou([agent('a', 'running', { permissions: [lapsed] })], 'explicit')).toHaveLength(1);
  });

  it('lists a scheduled run that needs you, but not a scheduled agent waiting for its next run', () => {
    const schedule = { clockId: 'clock-1', cron: '@daily', prompt: 'Sweep', enabled: true, nextRunAt: '2026-10-10T00:00:00.000Z', lastRun: null, hibernates: false, startsFresh: false };
    const agents = [
      agent('between-runs', 'scheduled', { schedule }),
      agent('asking', 'needs-permission', { schedule, permissions: [prompt] }),
      agent('waiting', 'waiting', { schedule }),
    ];
    expect(needsYou(agents, 'turns').map((a) => a.sessionId)).toEqual(['asking', 'waiting']);
  });

  it("leaves out a clock's quiet runs, its agent hibernated or idle between them, and lists one its run flagged you from", () => {
    const schedule = { clockId: 'clock-1', cron: '@hourly', prompt: 'Check Slack', enabled: true, nextRunAt: '2026-10-10T00:00:00.000Z', lastRun: null, hibernates: true, startsFresh: false };
    const agents = [
      agent('quiet', 'hibernated', { schedule, endedAt: '2026-10-09T10:01:00.000Z' }),
      agent('idle', 'scheduled', { schedule: { ...schedule, hibernates: false } }),
      agent('flagged', 'scheduled', { schedule, flag: flag('user') }),
    ];
    for (const shows of ['explicit', 'turns'] as const) expect(needsYou(agents, shows).map((a) => a.sessionId)).toEqual(['flagged']);
  });

  it('never lists or counts an agent on a command it left running', () => {
    const running = agent('gate', 'on-command', { commands: [{ command: 'pnpm check:pr', startedAt: '2026-10-09T10:00:00.000Z' }] });
    for (const shows of ['explicit', 'turns'] as const) {
      expect(needsYou([running], shows)).toEqual([]);
      expect(unseenCount([running], shows)).toBe(0);
    }
  });

  it('lists an ended agent only for a flag to the user, which the daemon keeps on one only for what was never delivered', () => {
    const ended = { endedAt: '2026-10-09T10:01:00.000Z' };
    expect(needsYou([agent('a', 'waiting', ended)], 'turns')).toEqual([]);
    expect(needsYou([agent('a', 'needs-permission', ended)], 'turns')).toEqual([]);
    const lost = agent('a', 'done', { ...ended, flag: flag('user') });
    expect(needsYou([lost], 'explicit')).toEqual([lost]);
  });

  it("picks the prompts still held for the inbox, and counts down each one's hold", () => {
    expect(heldPrompts(agent('a', 'needs-permission', { permissions: [lapsed, prompt] }))).toEqual([prompt]);
    expect(secondsLeft(prompt, Date.parse('2026-10-09T10:00:05.400Z'))).toBe(15);
    expect(secondsLeft(prompt, Date.parse('2026-10-09T10:00:30.000Z'))).toBe(0);
  });

  it("keeps a remove ask's wait ticking, a left one too, which the agent isn't waiting for", () => {
    const removeAsk = { id: 'r', askedAt: '2026-10-09T10:00:00.000Z', expiresAt: '2026-10-09T10:30:00.000Z', tiles: [{ sessionId: 'old', name: 'old-a', held: null }] };
    expect(rowTicks(agent('a', 'idle', { removeAsk: { ...removeAsk, left: true } }))).toBe(true);
    expect(rowTicks(agent('a', 'waiting', { removeAsk: { ...removeAsk, left: false } }))).toBe(true);
    expect(rowTicks(agent('a', 'idle'))).toBe(false);
  });
});

/** A time that many minutes into the day these lists are read. */
const at = (minute: number) => `2026-10-09T10:${String(minute).padStart(2, '0')}:00.000Z`;
const pr = { number: 35, title: 'Tidy the docs', url: 'https://github.com/acme/app/pull/35', state: 'open', checks: 'passing' } as const;

describe('changes to accept and problems in the needs-you list', () => {
  const changes = (sessionId: string, minute: number, fields: Partial<Agent> = {}) =>
    agent(sessionId, 'idle', { pullRequests: [{ ...pr }], finishedAt: at(minute), workFinishedAt: at(minute), ...fields });
  const ids = (agents: Agent[], dismissed?: ReadonlySet<string>) =>
    needsYouEffortSections(agents, 'explicit', dismissed).map((section) => [section.id, section.rows.map((row) => `${row.agent.sessionId}:${row.kind}`)]);

  it('counts as a problem an agent that failed, one a restart stopped and one at its usage limit, and nothing else', () => {
    expect(isProblem(agent('a', 'failed', { endedAt: at(1) }))).toBe(true);
    expect(isProblem(agent('a', 'stopped-by-restart', { endedAt: at(1) }))).toBe(true);
    expect(isProblem(agent('a', 'rate-limited'))).toBe(true);
    for (const state of ['running', 'idle', 'done', 'hibernated', 'scheduled'] as const) expect(isProblem(agent('a', state))).toBe(false);
  });

  it("leaves out a failure the user dismissed, but lists the same agent's next one, and never a stopped or stuck one's", () => {
    const failed = agent('a', 'failed', { endedAt: at(1) });
    const dismissed = new Set([problemKey(failed)!]);
    expect(ids([failed])).toEqual([['one', ['a:problem']]]);
    expect(ids([failed], dismissed)).toEqual([]);
    expect(ids([{ ...failed, endedAt: at(9) }], dismissed)).toEqual([['one', ['a:problem']]]);
    expect(problemKey(agent('b', 'stopped-by-restart', { endedAt: at(1) }))).toBeUndefined();
    expect(problemKey(agent('c', 'rate-limited'))).toBeUndefined();
  });

  it('is ready to accept with an open pull request of its own branch, at its prompt or ended, asking nothing', () => {
    expect(readyToAccept(changes('a', 1), 'explicit')).toBe(true);
    expect(readyToAccept(changes('a', 1, { state: 'done', endedAt: at(2) }), 'explicit')).toBe(true);
    expect(readyToAccept(changes('a', 1, { pullRequests: [{ ...pr, state: 'draft' }] }), 'explicit')).toBe(true);
    // Still at work, asking for something, led by an orchestrator that takes its changes, or with nothing open.
    expect(readyToAccept(changes('a', 1, { state: 'running' }), 'explicit')).toBe(false);
    expect(readyToAccept(changes('a', 1, { ask: { ...ask, askedAt: at(1) } }), 'explicit')).toBe(false);
    expect(readyToAccept(changes('a', 1, { ledBy: 'lead' }), 'explicit')).toBe(false);
    expect(readyToAccept(changes('a', 1, { pullRequests: [{ ...pr, state: 'merged' }] }), 'explicit')).toBe(false);
    // Not a branch of its own to merge: a folder of the user's, or one outside git.
    expect(readyToAccept(changes('a', 1, { ownsWorktree: false }), 'explicit')).toBe(false);
    expect(readyToAccept(changes('a', 1, { plainFolder: true }), 'explicit')).toBe(false);
  });

  it('still accepts when the moment is up only if nothing changed: still ready, no new turn since the click', () => {
    const clicked = changes('a', 1);
    expect(stillReadyToAccept(clicked, changes('a', 1), 'explicit')).toBe(true);
    // The user sent it more work: it is at it, or it has already finished that turn, or it ended, or it went.
    expect(stillReadyToAccept(clicked, changes('a', 1, { state: 'running' }), 'explicit')).toBe(false);
    expect(stillReadyToAccept(clicked, changes('a', 1, { finishedAt: at(3) }), 'explicit')).toBe(false);
    expect(stillReadyToAccept(clicked, changes('a', 1, { ask: { ...ask, askedAt: at(2) } }), 'explicit')).toBe(false);
    expect(stillReadyToAccept(clicked, undefined, 'explicit')).toBe(false);
  });

  it('lists changes to accept and a stopped agent to wake, which count toward no badge', () => {
    const listed = [changes('docs', 2), agent('stopped', 'stopped-by-restart', { endedAt: at(4) }), changes('asks', 3, { lastMessage: 'Merge it?' })];
    expect(ids(listed)).toEqual([
      ['one', ['stopped:problem']],
      ['read', ['docs:accept', 'asks:accept']],
    ]);
    expect(unseenCount(listed, 'explicit')).toBe(0);
    expect(needsYou(listed, 'explicit')).toEqual([]);
  });

  it('lists an agent once, under what it asks for before its changes or its problem', () => {
    expect(ids([changes('a', 1, { ask: { ...ask, askedAt: at(3) } })])).toEqual([['one', ['a:asks']]]);
    expect(ids([agent('b', 'rate-limited', { pullRequests: [{ ...pr }] })])).toEqual([['one', ['b:problem']]]);
  });
});

describe('tool summaries', () => {
  it("shows a shell call's command, a file tool's path, and anything else as JSON", () => {
    expect(toolSummary({ ...prompt, toolInput: { command: 'rm -rf dist', description: 'Remove build output' } })).toBe(
      'rm -rf dist',
    );
    expect(toolSummary({ ...prompt, toolName: 'Write', toolInput: { file_path: '/tmp/a.ts', content: 'x' } })).toBe('/tmp/a.ts');
    expect(toolSummary({ ...prompt, toolName: 'WebFetch', toolInput: { url: 'https://example.com' } })).toBe(
      '{"url":"https://example.com"}',
    );
    expect(toolSummary({ ...prompt, toolInput: null })).toBe('');
  });

  it('cuts a long summary short', () => {
    const summary = toolSummary({ ...prompt, toolInput: { command: 'x'.repeat(1_000) } });
    expect(summary.length).toBeLessThanOrEqual(300);
    expect(summary.endsWith('…')).toBe(true);
  });
});

describe("Claude's question tool in the inbox", () => {
  const questions: PermissionPrompt = {
    ...lapsed,
    id: 'p3',
    toolName: 'AskUserQuestion',
    asksInTerminal: true,
    questions: [{ question: 'Which cache?', header: 'Cache', options: [{ label: 'Redis', description: '' }, { label: 'In memory', description: '' }], multiSelect: false }],
  };

  it('sums its call up as its questions and their options, not its input', () => {
    expect(toolSummary(questions)).toBe('Which cache? (Redis · In memory)');
  });

  it('lists the agent as asking you, since its call came', () => {
    const asking = agent('questions', 'waiting', { permissions: [questions] });
    expect(needsYouEntries([asking], 'explicit').map(({ kind, since }) => [kind, since])).toEqual([['asks', questions.requestedAt]]);
  });
});

describe('how long a question or plan still waits', () => {
  const at = Date.parse('2026-10-14T14:00:00.000Z');
  it('says it in minutes, then in seconds, then that it is over', () => {
    expect(waitLeft('2026-10-14T14:28:00.000Z', at)).toBe('28 more minutes');
    expect(waitLeft('2026-10-14T14:01:00.000Z', at)).toBe('1 more minute');
    expect(waitLeft('2026-10-14T14:00:59.000Z', at)).toBe('59 more seconds');
    expect(waitLeft('2026-10-14T14:00:01.000Z', at)).toBe('1 more second');
    expect(waitLeft('2026-10-14T13:59:00.000Z', at)).toBe('no longer');
  });
});

describe('how long ago, and when that next changes', () => {
  const at = '2026-11-03T10:00:00.000Z';
  const after = (ms: number) => Date.parse(at) + ms;

  it('changes at each whole minute since, and never between them', () => {
    expect(sinceTextChangesIn(at, after(0))).toBe(60_000);
    expect(sinceTextChangesIn(at, after(59_000))).toBe(1_000);
    expect(sinceTextChangesIn(at, after(60_000))).toBe(60_000);
    expect(sinceTextChangesIn(at, after(185_500))).toBe(54_500);
    for (const elapsed of [0, 30_000, 59_999, 60_000, 61_000, 3_599_000, 3_600_000, 90_061_000]) {
      const next = sinceTextChangesIn(at, after(elapsed));
      expect(sinceText(at, after(elapsed + next - 1))).toBe(sinceText(at, after(elapsed)));
    }
  });

  it('waits for the moment itself first when it is still to come, as a clock behind the daemon sees it', () => {
    expect(sinceTextChangesIn(at, after(-5_000))).toBe(65_000);
  });

  it('looks again in a minute when the moment does not parse, never at once', () => {
    expect(sinceTextChangesIn('not a time', after(0))).toBe(60_000);
  });
});

describe('the clock behind a "how long ago" line', () => {
  const at = '2026-11-03T10:00:00.000Z';

  afterEach(() => {
    vi.useRealTimers();
  });

  it('ticks at once, then at each whole minute since the moment, and not on the seconds between', () => {
    vi.useFakeTimers({ now: Date.parse(at) + 20_000 });
    const ticks: number[] = [];
    const stop = startSinceClock(at, (now) => ticks.push(now - Date.parse(at)));

    expect(ticks).toEqual([20_000]);
    vi.advanceTimersByTime(39_999);
    expect(ticks).toEqual([20_000]);
    vi.advanceTimersByTime(1);
    expect(ticks).toEqual([20_000, 60_000]);
    vi.advanceTimersByTime(120_000);
    expect(ticks).toEqual([20_000, 60_000, 120_000, 180_000]);

    stop();
    vi.advanceTimersByTime(600_000);
    expect(ticks).toHaveLength(4);
  });

  it('ticks once a minute for a moment that does not parse', () => {
    vi.useFakeTimers({ now: Date.parse(at) });
    let ticks = 0;
    const stop = startSinceClock('not a time', () => ticks++);
    vi.advanceTimersByTime(60_000 * 3);
    stop();
    expect(ticks).toBe(4);
  });
});


describe('a steps wait in words', () => {
  const wait = (kind: 'steps' | 'todo', open: number, stepId = 's1') => ({ kind, itemId: 'card-1', title: 'Release 1.4', stepId, text: 'Rotate the key', open, since: '' });

  it('leads with how many questions are left, in the singular and plural, or the to-do waited on', () => {
    expect(stepsWaitLine(wait('steps', 2))).toBe('2 questions for you · “Release 1.4”');
    expect(stepsWaitLine(wait('steps', 1))).toBe('1 question for you · “Release 1.4”');
    expect(stepsWaitLine(wait('steps', 0))).toBe('Every answer in, ready to send · “Release 1.4”');
    expect(stepsWaitLine(wait('todo', 0))).toBe('Waits on your to-do: Rotate the key');
    expect(stepsLeftWords({ open: 3 })).toBe('3 questions for you');
  });

  it("names a set by its card, whatever question it is on, and a to-do by its step", () => {
    expect(stepsWaitKey(wait('steps', 2, 's1'))).toBe(stepsWaitKey(wait('steps', 1, 's2')));
    expect(stepsWaitKey(wait('todo', 0, 's1'))).not.toBe(stepsWaitKey(wait('todo', 0, 's2')));
    expect(stepsWaitKey(wait('steps', 2))).not.toBe(stepsWaitKey(wait('todo', 0)));
  });
});

describe('what a request takes', () => {
  const row = (kind: NeedsYouRowKind, fields: Partial<Agent> = {}) => ({ agent: agent('a', 'idle', fields), kind, since: '2026-10-09T10:00:00.000Z' });
  const withRun: AgentFlag = { ...flag('user'), reason: 'gh auth expired', run: 'gh auth login' };

  it.each<[NeedsYouRowKind, 'one' | 'read']>([
    ['permission', 'one'],
    ['asks', 'one'],
    ['flagged', 'one'],
    ['turn', 'one'],
    ['todo', 'one'],
    ['problem', 'one'],
    ['plan', 'read'],
    ['steps', 'read'],
    ['accept', 'read'],
  ])('takes a %s row as %s', (kind, effort) => {
    expect(needsYouEffort(row(kind))).toBe(effort);
  });

  it('takes a flag or a problem that carries a command as a step outside the app', () => {
    expect(needsYouEffort(row('flagged', { flag: withRun }))).toBe('out');
    expect(needsYouEffort(row('problem', { state: 'failed', endedAt: '2026-10-09T10:01:00.000Z', flag: withRun }))).toBe('out');
  });

  it('goes by its kind when its command is on a request of another kind', () => {
    expect(needsYouEffort(row('permission', { flag: withRun }))).toBe('one');
    expect(needsYouEffort(row('plan', { flag: withRun }))).toBe('read');
  });
});

describe('the needs-you list by what each request takes', () => {
  const asking = (sessionId: string, minute: number) => agent(sessionId, 'waiting', { ask: { ...ask, id: sessionId, askedAt: at(minute) } });
  const plan: PlanSummary = { id: 'p', version: 1, title: 'Split the cart', format: 'markdown', presentedAt: at(0), expiresAt: null, left: true, decision: null, author: 'agent', path: null };
  const ids = (agents: Agent[], shows: 'explicit' | 'turns' = 'explicit', dismissed?: ReadonlySet<string>) =>
    needsYouEffortSections(agents, shows, dismissed).map((section) => [section.id, section.title, section.rows.map((row) => `${row.agent.sessionId}:${row.kind}`)]);

  it('puts one click first, then read then decide, then outside the app, each oldest first, with no empty section', () => {
    expect(
      ids([
        asking('db', 9),
        agent('docs', 'idle', { pullRequests: [{ ...pr }], finishedAt: at(2), workFinishedAt: at(2) }),
        agent('crashed', 'failed', { endedAt: at(4), exitCode: 1 }),
        agent('tests', 'needs-permission', { permissions: [{ ...prompt, requestedAt: at(7) }] }),
        agent('gh', 'running', { flag: { ...flag('user', at(6)), run: 'gh auth login' } }),
        agent('stuck', 'running', { flag: flag('user', at(3)) }),
        agent('planner', 'waiting', { plan: { ...plan, presentedAt: at(5) } }),
      ]),
    ).toEqual([
      ['one', 'One click', ['stuck:flagged', 'crashed:problem', 'tests:permission', 'db:asks']],
      ['read', 'Read, then decide', ['docs:accept', 'planner:plan']],
      ['out', 'Outside the app', ['gh:flagged']],
    ]);
    expect(ids([asking('db', 1)])).toEqual([['one', 'One click', ['db:asks']]]);
  });

  it('lists a steps card an agent waits on: its set to answer to read, a to-do of yours as one click', () => {
    const wait = (kind: 'steps' | 'todo', minute: number) => ({ kind, itemId: `card-${kind}`, title: 'Release 1.4', stepId: 's1', text: 'Which database?', open: kind === 'steps' ? 2 : 0, since: at(minute) });
    expect(
      ids([
        agent('setting', 'waiting', { stepsWait: wait('steps', 6) }),
        agent('keys', 'idle', { stepsWait: wait('todo', 1) }),
        asking('db', 9),
        // What it asks or plans comes before a card it waits on.
        agent('planner', 'waiting', { plan: { ...plan, presentedAt: at(2) }, stepsWait: wait('steps', 0) }),
      ]),
    ).toEqual([
      ['one', 'One click', ['keys:todo', 'db:asks']],
      ['read', 'Read, then decide', ['planner:plan', 'setting:steps']],
    ]);
  });

  it("leaves an agent's alert that something is done out of what it asks, counting toward no badge", () => {
    const alert = { id: 1, line: 'PR #12 is merged.', link: null, at: at(4), banner: true, folded: 0 };
    const listed = [agent('shipped', 'idle', { alert }), asking('db', 3), { ...asking('both', 2), alert }];
    expect(ids(listed)).toEqual([['one', 'One click', ['both:asks', 'db:asks']]]);
    expect(unseenCount(listed, 'explicit')).toBe(2);
    expect(needsYouEntries(listed, 'explicit').map((entry) => entry.agent.sessionId)).toEqual(['both', 'db']);
  });

  it('leaves out a dismissed failure and the done list, which is shown apart', () => {
    const failed = agent('a', 'failed', { endedAt: at(1) });
    expect(ids([failed], 'explicit', new Set([problemKey(failed)!]))).toEqual([]);
    expect(ids([agent('shipped', 'idle', { alert: { id: 1, line: 'Merged.', link: null, at: at(1), banner: true, folded: 0 } })])).toEqual([]);
  });

  it('lists a finished turn as one click only when the setting says so', () => {
    const turn = agent('t', 'waiting', { finishedAt: at(1) });
    expect(ids([turn], 'turns')).toEqual([['one', 'One click', ['t:turn']]]);
    expect(ids([turn])).toEqual([]);
  });
});

describe('what Dismiss clears', () => {
  const row = (kind: NeedsYouRowKind, fields: Partial<Agent> = {}, state: AgentState = 'running') => ({ agent: agent('a', state, fields), kind });

  it("clears a flag to the user, and a failed agent's problem", () => {
    expect(dismissal(row('flagged', { flag: flag('user') }))).toBe('flag');
    expect(dismissal(row('problem', { endedAt: '2026-10-09T10:01:00.000Z' }, 'failed'))).toBe('problem');
  });

  it('offers none for a flag that goes only once answered, a stopped or stuck problem, or any other row', () => {
    expect(dismissal(row('flagged', { flag: flag('user'), trustFolder: '/repo' }))).toBeUndefined();
    expect(dismissal(row('flagged', { flag: flag('user'), undelivered: [{ what: 'A message', text: 'hi', reason: 'its prompt was busy' }] }))).toBeUndefined();
    expect(dismissal(row('flagged', { flag: flag('orchestrator') }))).toBeUndefined();
    expect(dismissal(row('problem', { endedAt: '2026-10-09T10:01:00.000Z' }, 'stopped-by-restart'))).toBeUndefined();
    for (const kind of ['asks', 'permission', 'plan', 'accept', 'turn'] as const) expect(dismissal(row(kind, { flag: flag('user') }))).toBeUndefined();
  });
});
