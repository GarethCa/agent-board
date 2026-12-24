import { describe, expect, it } from 'vitest';
import { NOTIFICATION_DEFAULTS, type Agent, type AgentFlag, type Board, type AgentState, type NotificationSettings, type PermissionPrompt } from '@agent-board/daemon/protocol';
import { createAgentAlerts, type AgentAlerts, type AgentNotification } from './alerts';
import type { AppStatus } from './app-state';

const agent = (sessionId: string, state: AgentState, fields: Partial<Agent> = {}): Agent => ({
  sessionId,
  boardId: 'brd_test',
  zoneId: 'z1',
  repoRoot: '/code/app',
  position: null,
  harness: 'claude',
  model: null,
  effort: null,
  effortPending: null,
  launchSettings: null,
  account: 'claude',
  role: null,
  roleName: null,
  reviews: null,
  name: `Agent ${sessionId}`,
  description: '',
  branch: sessionId,
  ownedBranch: sessionId,
  detached: false,
  worktree: `/tmp/${sessionId}`,
  cwd: `/tmp/${sessionId}`,
  state,
  createdAt: '2026-10-10T10:00:00.000Z',
  endedAt: null,
  exitCode: null,
  shellSessionId: null,
  shellHarness: null,
  clickableLinks: null,
  issue: null,
  notice: null,
  earlierConversations: [],
  hibernated: null,
  muted: false,
  pinnedExpanded: false,
  seen: false,
  subagents: [],
  commands: [],
  shells: [],
  pullRequests: [],
  pushedPullRequests: [],
  records: [],
  recordedPullRequests: [],
  guessedDoc: null,
  page: null,
  lastMessage: null,
  compactingSince: null,
  stateSince: '2026-10-10T10:00:00.000Z',
  finishedAt: null,
  permissions: [],
  ask: null,
  stepsWait: null,
  removeAsk: null,
  plan: null,
  docs: [],
  schedule: null,
  reviewOf: null,
  reviewCap: 3,
  ownsWorktree: true,
  master: false,
  plainFolder: false,
  spawnedBy: null,
  orphanedFrom: null,
  huddle: null,
  huddleChat: false,
  ledBy: null,
  startup: null,
  hooksSilent: false,
  unsent: null,
  untypedPrompt: null,
  trustFolder: null,
  trustedByZone: false,
  queuedUntilUp: 0,
  messagesWaiting: 0,
  undelivered: [],
  status: null,
  character: null,
  workCategory: null,
  purpose: null,
  renamed: null,
  described: null,
  workFinishedAt: null,
  flag: null,
  ...fields,
});

const prompt: PermissionPrompt = {
  id: 'p1',
  toolName: 'Bash',
  toolInput: { command: 'rm -rf dist' },
  subagent: null,
  requestedAt: '2026-10-10T10:00:00.000Z',
  heldUntil: '2026-10-10T10:00:20.000Z',
  asksInTerminal: false,
  sessionGrant: null, dialog: null, plan: null, questions: null,
};

/** As before explicit requests: Needs you lists every finished turn too. */
const TURNS: NotificationSettings = { ...NOTIFICATION_DEFAULTS, needsYouShows: 'turns' };

/** Alerts under `settings` (Needs you listing every finished turn, by default), recording what they notify and every app state they show. */
function recorded(settings: NotificationSettings = TURNS, inFront = false, simplified = false) {
  const notifications: AgentNotification[] = [];
  const states: AppStatus[] = [];
  const created = createAgentAlerts({ notify: (n) => notifications.push(n), showState: (s) => states.push(s), inFront: () => inFront, simplified: () => simplified });
  // A listing comes with the settings, as `followAgents` reads them.
  const alerts: AgentAlerts = { ...created, reset: (agents, given = settings, boards, boardShown) => created.reset(agents, given, boards, boardShown) };
  return { alerts, notifications, states };
}

let flagIds = 0;
const flag = (at: string, via: string | null = null, id = ++flagIds): AgentFlag => ({ id, reason: 'PR #241 is ready for review.', at, to: 'user', via });

describe("Claude's question tool", () => {
  const questions: PermissionPrompt = {
    ...prompt,
    id: 'q1',
    toolName: 'AskUserQuestion',
    heldUntil: null,
    asksInTerminal: true,
    questions: [{ question: 'Which cache?', header: 'Cache', options: [{ label: 'Redis', description: '' }, { label: 'In memory', description: '' }], multiSelect: false }],
  };

  it('notifies once, as a question with its questions as the body and no answers to pick, never as a permission', () => {
    const { alerts, notifications } = recorded(NOTIFICATION_DEFAULTS);
    alerts.reset([agent('a', 'running')]);

    alerts.updated(agent('a', 'waiting', { permissions: [questions] }));
    alerts.updated(agent('a', 'waiting', { permissions: [questions] }));

    expect(notifications).toEqual([{ sessionId: 'a', kind: 'asks', name: 'Agent a', title: 'Agent a asks you', body: 'Which cache? (Redis · In memory)' }]);
  });

  it('lets a permission asked beside it notify as a permission, of that tool', () => {
    const { alerts, notifications } = recorded(NOTIFICATION_DEFAULTS);
    alerts.reset([agent('a', 'running')]);

    alerts.updated(agent('a', 'needs-permission', { permissions: [questions, prompt] }));

    expect(notifications.map(({ kind, body }) => [kind, body])).toContainEqual(['permission', 'Bash: rm -rf dist']);
  });
});

describe('agent notifications for a steps card an agent waits on', () => {
  const wait = (kind: 'steps' | 'todo', fields: Partial<NonNullable<Agent['stepsWait']>> = {}): Agent['stepsWait'] => ({
    kind,
    itemId: 'card-1',
    title: 'Release 1.4',
    stepId: 's1',
    text: kind === 'steps' ? 'Which database?' : 'Rotate the key',
    open: kind === 'steps' ? 2 : 0,
    since: '2026-10-10T10:00:00.000Z',
    ...fields,
  });

  it('notifies once for a set to answer, not again as its answers come in, and once for each to-do waited on', () => {
    const { alerts, notifications } = recorded(NOTIFICATION_DEFAULTS);
    alerts.reset([agent('a', 'running'), agent('b', 'running')]);

    alerts.updated(agent('a', 'idle', { stepsWait: wait('steps') }));
    alerts.updated(agent('a', 'idle', { stepsWait: wait('steps', { stepId: 's2', open: 1 }) }));
    alerts.updated(agent('b', 'idle', { stepsWait: wait('todo') }));
    alerts.updated(agent('b', 'idle', { stepsWait: wait('todo', { stepId: 's3', text: 'Tag it' }) }));

    expect(notifications.map(({ sessionId, kind, title, body }) => [sessionId, kind, title, body])).toEqual([
      ['a', 'steps', 'Agent a asks you', 'Release 1.4: 2 questions for you'],
      ['b', 'todo', 'Agent b waits on your to-do', 'Rotate the key (Release 1.4)'],
      ['b', 'todo', 'Agent b waits on your to-do', 'Tag it (Release 1.4)'],
    ]);
  });
});

describe('agent notifications for explicit requests only, the default', () => {
  it('stays quiet as a turn ends, and notifies once per flag, with its reason', () => {
    const { alerts, notifications } = recorded(NOTIFICATION_DEFAULTS);
    alerts.reset([agent('a', 'running'), agent('b', 'running')]);

    alerts.updated(agent('a', 'waiting', { lastMessage: 'Done.' }));
    const first = flag('2026-10-10T10:01:00.000Z');
    alerts.updated(agent('b', 'running', { flag: first }));
    alerts.updated(agent('b', 'idle', { flag: first }));
    alerts.updated(agent('b', 'idle', { flag: flag('2026-10-10T10:02:00.000Z', 'Fix checkout flake') }));

    expect(notifications).toEqual([
      { sessionId: 'b', kind: 'flagged', name: 'Agent b', title: 'Agent b needs you', body: 'PR #241 is ready for review.' },
      { sessionId: 'b', kind: 'flagged', name: 'Agent b', title: 'Agent b needs you', body: 'PR #241 is ready for review. (via Fix checkout flake)' },
    ]);
  });

  it('notifies of a standing flag once, however many prompts and questions come and go while it stands', () => {
    const { alerts, notifications } = recorded(NOTIFICATION_DEFAULTS);
    alerts.reset([agent('a', 'running')]);
    const standing = flag('2026-10-10T10:01:00.000Z');
    const ask = { id: 'q1', question: 'Redis?', options: [], freeText: true, askedAt: '', expiresAt: '', onBoard: false, questions: [{ question: 'Redis?', options: [], freeText: true }], answers: [null], card: null };

    alerts.updated(agent('a', 'running', { flag: standing }));
    alerts.updated(agent('a', 'needs-permission', { flag: standing, permissions: [prompt] }));
    alerts.updated(agent('a', 'running', { flag: standing }));
    alerts.updated(agent('a', 'waiting', { flag: standing, ask }));
    alerts.updated(agent('a', 'idle', { flag: standing }));

    expect(notifications.map((n) => n.title)).toEqual(['Agent a needs you', 'Agent a needs your permission', 'Agent a asks you']);
  });

  it('notifies of a flag raised while a question waits, and of the same reason raised again', () => {
    const { alerts, notifications } = recorded(NOTIFICATION_DEFAULTS);
    const ask = { id: 'q1', question: 'Redis?', options: [], freeText: true, askedAt: '', expiresAt: '', onBoard: false, questions: [{ question: 'Redis?', options: [], freeText: true }], answers: [null], card: null };
    alerts.reset([agent('a', 'waiting', { ask })]);
    alerts.updated(agent('a', 'waiting', { ask, flag: flag('2026-10-10T10:01:00.000Z', null, 7) }));
    alerts.updated(agent('a', 'waiting', { ask }));
    alerts.updated(agent('a', 'waiting', { ask, flag: flag('2026-10-10T10:01:00.000Z', null, 8) }));
    expect(notifications.map((n) => n.title)).toEqual(['Agent a needs you', 'Agent a needs you']);
  });

  it("never notifies of a crew member's flag to its orchestrator, a failure or an end", () => {
    const { alerts, notifications } = recorded(NOTIFICATION_DEFAULTS);
    alerts.reset([agent('a', 'running', { spawnedBy: 'lead' }), agent('b', 'running'), agent('c', 'running')]);

    alerts.updated(agent('a', 'idle', { spawnedBy: 'lead', flag: { ...flag('2026-10-10T10:01:00.000Z'), to: 'orchestrator' } }));
    alerts.updated(agent('b', 'failed'));
    alerts.updated(agent('c', 'done', { endedAt: '2026-10-10T10:05:00.000Z' }));

    expect(notifications).toEqual([]);
  });

  it("raises a banner for an ended agent's flag, as for any flag, once, and counts it in the badge", () => {
    const states: AppStatus[] = [];
    const notifications: AgentNotification[] = [];
    const alerts = createAgentAlerts({ notify: (n) => notifications.push(n), showState: (s) => states.push(s) });
    alerts.reset([agent('a', 'running'), agent('b', 'running')]);
    const ended = { endedAt: '2026-10-10T10:05:00.000Z' };
    alerts.updated(agent('a', 'done', { ...ended, flag: flag('2026-10-10T10:04:00.000Z') }));
    alerts.updated(agent('a', 'done', { ...ended, flag: flag('2026-10-10T10:04:00.000Z', null, flagIds) }));
    expect(notifications).toEqual([{ sessionId: 'a', kind: 'flagged', name: 'Agent a', title: 'Agent a needs you', body: 'PR #241 is ready for review.' }]);
    expect(states.at(-1)?.waiting).toBe(1);
    // One raised while it ran, then ended: told of already.
    const standing = flag('2026-10-10T10:06:00.000Z');
    alerts.updated(agent('b', 'idle', { flag: standing }));
    alerts.updated(agent('b', 'done', { ...ended, flag: standing }));
    expect(notifications).toHaveLength(2);
  });

  it('notifies of a permission prompt or a question, whoever started the agent', () => {
    const { alerts, notifications } = recorded(NOTIFICATION_DEFAULTS);
    alerts.reset([agent('a', 'running', { spawnedBy: 'lead' })]);
    alerts.updated(agent('a', 'needs-permission', { spawnedBy: 'lead', permissions: [prompt] }));
    expect(notifications.map((n) => n.title)).toEqual(['Agent a needs your permission']);
  });

  it('raises none with notifications off, and none while the app is in front unless asked', () => {
    for (const [settings, inFront, expected] of [
      [{ ...NOTIFICATION_DEFAULTS, notifications: false }, false, 0],
      [NOTIFICATION_DEFAULTS, true, 0],
      [{ ...NOTIFICATION_DEFAULTS, notifyInFront: true }, true, 1],
    ] as const) {
      const { alerts, notifications, states } = recorded(settings, inFront);
      alerts.reset([agent('a', 'running')]);
      alerts.updated(agent('a', 'idle', { flag: flag('2026-10-10T10:01:00.000Z') }));
      expect(notifications).toHaveLength(expected);
      // The badge counts it all the same.
      expect(states.at(-1)).toEqual({ state: 'needs', waiting: 1 });
    }
  });

  it('under the Simplified design, which has no switch for it, ignores a notifications switch left off in Classic', () => {
    const { alerts, notifications } = recorded({ ...NOTIFICATION_DEFAULTS, notifications: false }, false, true);
    alerts.reset([agent('a', 'running')]);

    alerts.updated(agent('a', 'idle', { flag: flag('2026-10-10T10:01:00.000Z') }));

    expect(notifications).toHaveLength(1);
  });

  it('recounts the badge when the setting changes what Needs you lists', () => {
    const { alerts, states } = recorded(NOTIFICATION_DEFAULTS);
    alerts.reset([agent('a', 'waiting')]);
    alerts.settingsChanged(TURNS);
    expect(states).toEqual([
      { state: 'quiet', waiting: 0 },
      { state: 'needs', waiting: 1 },
    ]);
  });
});

describe('agent notifications for every finished turn too', () => {
  it('notifies once when an agent starts waiting, however often it is updated while it waits', () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'running')]);

    alerts.updated(agent('a', 'waiting', { lastMessage: 'Postgres or SQLite?' }));
    alerts.updated(agent('a', 'waiting', { lastMessage: 'Postgres or SQLite?', pullRequests: [] }));

    expect(notifications).toEqual([{ sessionId: 'a', kind: 'turn', name: 'Agent a', title: 'Agent a is waiting for you', body: 'Postgres or SQLite?' }]);
  });

  it('notifies again each time it comes back to a state after leaving it', () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'running')]);

    alerts.updated(agent('a', 'waiting'));
    alerts.updated(agent('a', 'thinking'));
    alerts.updated(agent('a', 'waiting'));

    expect(notifications.map((n) => n.title)).toEqual(['Agent a is waiting for you', 'Agent a is waiting for you']);
  });

  it('notifies when it needs permission, with what it wants', () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'running')]);

    alerts.updated(agent('a', 'needs-permission', { permissions: [prompt] }));

    expect(notifications).toEqual([{ sessionId: 'a', kind: 'permission', name: 'Agent a', title: 'Agent a needs your permission', body: 'Bash: rm -rf dist' }]);
  });

  it('says something when the agent left no message', () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'running')]);

    alerts.updated(agent('a', 'waiting'));

    expect(notifications.map((n) => n.body)).toEqual(['It is waiting for your answer.']);
  });

  it("counts a pending permission prompt as needing permission whatever the agent's state says", () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'running')]);

    alerts.updated(agent('a', 'running', { permissions: [{ ...prompt, subagent: { id: 's1', type: 'Explore' } }] }));
    alerts.updated(agent('a', 'needs-permission', { permissions: [prompt] }));

    expect(notifications).toEqual([
      { sessionId: 'a', kind: 'permission', name: 'Agent a', title: 'Agent a needs your permission', body: 'Its Explore subagent: Bash: rm -rf dist' },
    ]);
  });

  it('says so when the permission is asked in its terminal, with no prompt the inbox knows', () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'running')]);

    alerts.updated(agent('a', 'needs-permission'));

    expect(notifications).toEqual([{ sessionId: 'a', kind: 'permission', name: 'Agent a', title: 'Agent a needs your permission', body: 'It is asking in its terminal.' }]);
  });

  it('notifies as an agent asks you something or has a plan to review, each a new ask', () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'waiting', { lastMessage: 'Postgres or SQLite?' })]);
    const ask = { id: 'q1', question: 'Which cache should the product pages use?', options: ['Redis', 'CDN only'], freeText: false, askedAt: '', expiresAt: '', onBoard: false, questions: [{ question: 'Which cache should the product pages use?', options: ['Redis', 'CDN only'], freeText: false }], answers: [null], card: null };
    const plan = { id: 'p1', version: 2, title: 'Cache product pages in Redis', format: 'markdown' as const, presentedAt: '', expiresAt: '2026-10-23T19:00:00.000Z', decision: null, left: false, author: 'agent' as const, path: null };

    alerts.updated(agent('a', 'waiting', { ask }));
    alerts.updated(agent('a', 'waiting', { plan }));
    // The user's own edit of it is the same request.
    alerts.updated(agent('a', 'waiting', { plan: { ...plan, id: 'p2', version: 3, author: 'user' } }));
    alerts.updated(agent('a', 'running', { plan: { ...plan, decision: { outcome: 'approved', comments: '', decidedAt: '' } } }));
    // A plan left has no expiry: the user's edits of it, one after another, are still the same request.
    const left = { ...plan, id: 'p4', version: 4, expiresAt: null, left: true };
    alerts.updated(agent('a', 'idle', { plan: left }));
    alerts.updated(agent('a', 'idle', { plan: { ...left, id: 'p5', version: 5, author: 'user' } }));
    alerts.updated(agent('a', 'idle', { plan: { ...left, id: 'p6', version: 6, author: 'user' } }));
    // The agent's own next version is news.
    alerts.updated(agent('a', 'idle', { plan: { ...left, id: 'p7', version: 7 } }));

    expect(notifications).toEqual([
      { sessionId: 'a', kind: 'asks', name: 'Agent a', title: 'Agent a asks you', ask: { askId: 'q1', question: 'Which cache should the product pages use?', options: ['Redis', 'CDN only'] }, body: 'Which cache should the product pages use? (Redis · CDN only)' },
      { sessionId: 'a', kind: 'plan', name: 'Agent a', title: 'Agent a has a plan to review', body: 'Cache product pages in Redis · v2' },
      { sessionId: 'a', kind: 'plan', name: 'Agent a', title: 'Agent a has a plan to review', body: 'Cache product pages in Redis · v4' },
      { sessionId: 'a', kind: 'plan', name: 'Agent a', title: 'Agent a has a plan to review', body: 'Cache product pages in Redis · v7' },
    ]);
  });

  it("notifies once of an orchestrator's ask to remove tiles, naming the first few, with nothing to allow from the banner", () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('m', 'running')]);
    const tiles = ['docs', 'api', 'web', 'cli', 'ops'].map((name) => ({ sessionId: name, name, held: name === 'ops' ? 'still running' : null }));
    const removeAsk = { id: 'r1', askedAt: '', expiresAt: '', tiles, left: false };

    alerts.updated(agent('m', 'waiting', { removeAsk }));
    alerts.updated(agent('m', 'waiting', { removeAsk }));
    alerts.updated(agent('m', 'running'));
    alerts.updated(agent('m', 'waiting', { removeAsk: { ...removeAsk, id: 'r2', tiles: tiles.slice(0, 1) } }));

    expect(notifications).toEqual([
      { sessionId: 'm', kind: 'asks', name: 'Agent m', title: 'Agent m asks to remove 5 tiles', body: 'docs, api, web and 2 more. Open it to allow or deny.' },
      { sessionId: 'm', kind: 'asks', name: 'Agent m', title: 'Agent m asks to remove 1 tile', body: 'docs. Open it to allow or deny.' },
    ]);
  });

  it("names a board item in an agent's ask to delete one it didn't make", () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('m', 'running')]);
    const removeAsk = { id: 'r1', askedAt: '', expiresAt: '', left: false, items: true as const, tiles: [{ sessionId: 'q', name: 'queue “Stray”', held: null }] };
    alerts.updated(agent('m', 'waiting', { removeAsk }));
    expect(notifications).toEqual([
      { sessionId: 'm', kind: 'asks', name: 'Agent m', title: 'Agent m asks to delete 1 board item', body: 'queue “Stray”. Open it to allow or deny.' },
    ]);
  });

  it('stays quiet while it works, idles or is rate-limited', () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'idle')]);

    for (const state of ['running', 'thinking', 'idle', 'rate-limited'] as const) {
      alerts.updated(agent('a', state));
    }

    expect(notifications).toEqual([]);
  });

  it('stays quiet about the state an agent is in when first heard of, and notifies on changes from there', () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'waiting'), agent('b', 'done', { endedAt: '2026-10-10T10:05:00.000Z' })]);
    alerts.updated(agent('c', 'needs-permission'));
    expect(notifications).toEqual([]);

    alerts.updated(agent('c', 'running'));
    alerts.updated(agent('c', 'waiting'));
    expect(notifications.map((n) => n.sessionId)).toEqual(['c']);
  });

  it('notifies for a change a new listing shows, but not again for one it already notified', () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'running'), agent('b', 'running')]);
    alerts.updated(agent('b', 'waiting'));

    alerts.reset([agent('a', 'waiting'), agent('b', 'waiting')]);

    expect(notifications.map((n) => n.sessionId)).toEqual(['b', 'a']);
  });

  it('never notifies for a muted agent, and picks up again once it is unmuted', () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'running', { muted: true })]);

    alerts.updated(agent('a', 'waiting', { muted: true }));
    alerts.updated(agent('a', 'done', { muted: true, endedAt: '2026-10-10T10:05:00.000Z' }));
    alerts.reset([agent('b', 'running', { muted: true })]);
    alerts.updated(agent('b', 'running'));
    alerts.updated(agent('b', 'waiting'));

    expect(notifications.map((n) => n.sessionId)).toEqual(['b']);
  });
});

describe('agent notifications across boards', () => {
  const board = (id: string, fields: Partial<Board> = {}): Board =>
    ({ id, name: id === 'site' ? 'Website' : id, position: 0, pausedAt: null, lastOpenedAt: null, muted: false, ...fields }) as Board;
  const boards = [board('shown'), board('site', { position: 1 }), board('recipes', { position: 2, muted: true }), board('triage', { position: 3, pausedAt: '2026-12-03T09:00:00.000Z' })];

  it('raises none, and no Done banner, from a muted board, and picks up again once it is unmuted', () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'running', { boardId: 'recipes' })], undefined, boards);
    alerts.updated(agent('a', 'waiting', { boardId: 'recipes' }));
    alerts.updated(agent('a', 'waiting', { boardId: 'recipes', alert: { id: 1, line: 'Merged.', link: null, at: '2026-12-03T10:00:00.000Z', banner: true, folded: 0 } as unknown as Agent['alert'] }));
    alerts.updated(agent('a', 'running', { boardId: 'recipes' }));
    alerts.boardsChanged(boards.map((each) => ({ ...each, muted: false })));
    alerts.updated(agent('a', 'waiting', { boardId: 'recipes' }));

    expect(notifications.map((n) => n.sessionId)).toEqual(['a']);
  });

  it("leads with the board's name when it isn't the board shown, and names none on it", () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'running', { boardId: 'site', name: 'the reviewer' }), agent('b', 'running', { boardId: 'shown' })], undefined, boards, 'shown');
    alerts.updated(agent('a', 'waiting', { boardId: 'site', name: 'the reviewer' }));
    alerts.updated(agent('b', 'waiting', { boardId: 'shown' }));

    expect(notifications.map((n) => [n.board, n.title])).toEqual([
      ['Website', 'Website · the reviewer is waiting for you'],
      [undefined, 'Agent b is waiting for you'],
    ]);
  });

  it('follows the board shown as it changes, whichever board was opened last', () => {
    const { alerts, notifications } = recorded();
    // Website was opened last, but the app shows the first board, as after deleting the board it was on.
    const opened = boards.map((each) => (each.id === 'site' ? { ...each, lastOpenedAt: '2026-12-03T10:00:00.000Z' } : each));
    alerts.reset([agent('a', 'running', { boardId: 'site', name: 'the reviewer' }), agent('b', 'running', { boardId: 'shown' })], undefined, opened, 'site');
    alerts.boardShownChanged('shown');
    alerts.updated(agent('a', 'waiting', { boardId: 'site', name: 'the reviewer' }));
    alerts.updated(agent('b', 'waiting', { boardId: 'shown' }));

    expect(notifications.map((n) => n.title)).toEqual(['Website · the reviewer is waiting for you', 'Agent b is waiting for you']);
  });

  it('raises none, and no Done banner, from a paused board', () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'running', { boardId: 'triage' })], undefined, boards, 'shown');
    alerts.updated(agent('a', 'waiting', { boardId: 'triage' }));
    alerts.updated(agent('a', 'waiting', { boardId: 'triage', alert: { id: 1, line: 'Merged.', link: null, at: '2026-12-03T10:00:00.000Z', banner: true, folded: 0 } as unknown as Agent['alert'] }));

    expect(notifications).toEqual([]);
  });

  it('leaves the badge out of muted boards, and recounts it as a board is muted', () => {
    const { alerts, states } = recorded();
    alerts.reset([agent('a', 'waiting', { boardId: 'site' }), agent('b', 'waiting', { boardId: 'recipes' })], undefined, boards);
    alerts.boardsChanged(boards.map((each) => ({ ...each, muted: true })));

    expect(states).toEqual([
      { state: 'needs', waiting: 1 },
      { state: 'quiet', waiting: 0 },
    ]);
  });
});

describe('the app state', () => {
  it('counts the agents in the needs-you inbox, muted ones too, and follows every change live', () => {
    const { alerts, states } = recorded();
    alerts.reset([agent('a', 'waiting'), agent('b', 'running', { muted: true }), agent('c', 'done')]);
    alerts.updated(agent('b', 'needs-permission', { muted: true }));
    alerts.updated(agent('a', 'waiting', { lastMessage: 'Still there?' }));
    alerts.updated(agent('a', 'running'));
    alerts.removed('b');

    // Shown when it changes only.
    expect(states).toEqual([
      { state: 'needs', waiting: 1 },
      { state: 'needs', waiting: 2 },
      { state: 'needs', waiting: 1 },
      { state: 'working', waiting: 0 },
    ]);
  });

  it('goes quiet once nothing runs', () => {
    const { alerts, states } = recorded();
    alerts.reset([agent('a', 'running')]);
    alerts.updated(agent('a', 'thinking'));
    alerts.updated(agent('a', 'idle'));

    expect(states).toEqual([
      { state: 'working', waiting: 0 },
      { state: 'quiet', waiting: 0 },
    ]);
  });

  it('leaves ended agents out, whatever state they ended in', () => {
    const { alerts, states } = recorded();
    alerts.reset([agent('a', 'waiting', { endedAt: '2026-10-10T10:05:00.000Z' })]);

    expect(states).toEqual([{ state: 'quiet', waiting: 0 }]);
  });

  it('forgets a removed agent, so it is new again if it comes back', () => {
    const { alerts, notifications } = recorded();
    alerts.reset([agent('a', 'running')]);
    alerts.removed('a');

    alerts.updated(agent('a', 'waiting'));

    expect(notifications).toEqual([]);
  });
});

describe("an agent's alert that something is done", () => {
  const alert = (id: number, fields: Partial<NonNullable<Agent['alert']>> = {}): NonNullable<Agent['alert']> => ({
    id,
    line: 'PR #12 is merged.',
    link: null,
    at: '2026-10-10T10:01:00.000Z',
    banner: true,
    folded: 0,
    ...fields,
  });

  it('raises a Done banner once per alert, and leaves the badge and app state alone', () => {
    const { alerts, notifications, states } = recorded(NOTIFICATION_DEFAULTS);
    alerts.reset([agent('a', 'running')]);

    alerts.updated(agent('a', 'running', { alert: alert(1) }));
    alerts.updated(agent('a', 'running', { alert: alert(1) }));
    alerts.updated(agent('a', 'running', { alert: alert(2, { line: 'Docs are written.' }) }));

    expect(notifications).toEqual([
      { sessionId: 'a', kind: 'done', name: 'Agent a', title: 'Agent a is done', body: 'PR #12 is merged.' },
      { sessionId: 'a', kind: 'done', name: 'Agent a', title: 'Agent a is done', body: 'Docs are written.' },
    ]);
    expect(states.every((state) => state.waiting === 0)).toBe(true);
  });

  it('raises none for an alert the daemon folded, nor one standing when first heard of', () => {
    const { alerts, notifications } = recorded(NOTIFICATION_DEFAULTS);
    alerts.reset([agent('a', 'running', { alert: alert(1) })]);
    alerts.updated(agent('a', 'running', { alert: alert(1) }));
    alerts.updated(agent('a', 'running', { alert: alert(2, { banner: false, folded: 1 }) }));
    expect(notifications).toEqual([]);
  });

  it('raises none with alert banners off, while muted, or with notifications off; and none in front unless asked', () => {
    for (const [settings, inFront, fields, expected] of [
      [{ ...NOTIFICATION_DEFAULTS, alertBanners: false }, false, {}, 0],
      [NOTIFICATION_DEFAULTS, false, { muted: true }, 0],
      [{ ...NOTIFICATION_DEFAULTS, notifications: false }, false, {}, 0],
      [NOTIFICATION_DEFAULTS, true, {}, 0],
      [{ ...NOTIFICATION_DEFAULTS, notifyInFront: true }, true, {}, 1],
    ] as const) {
      const { alerts, notifications } = recorded(settings, inFront);
      alerts.reset([agent('a', 'running', fields)]);
      alerts.updated(agent('a', 'running', { ...fields, alert: alert(1) }));
      expect(notifications).toHaveLength(expected);
    }
  });

  it('raises one beside a request it makes at the same time', () => {
    const { alerts, notifications } = recorded(NOTIFICATION_DEFAULTS);
    alerts.reset([agent('a', 'running')]);
    alerts.updated(agent('a', 'idle', { alert: alert(1), flag: flag('2026-10-10T10:01:00.000Z') }));
    expect(notifications.map((n) => n.kind)).toEqual(['flagged', 'done']);
  });
});
