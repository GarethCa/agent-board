import { describe, expect, it } from 'vitest';
import { NOTIFICATION_DEFAULTS, type Agent, type AgentFlag, type Board, type AgentState, type NotificationSettings } from '@agent-board/daemon/protocol';
import { agentFixture } from '../../../../packages/daemon/test/agent-fixture';
import { createAgentAlerts, type AgentAlerts, type AgentNotification } from './alerts';
import type { AppNotification } from './notifications-types';
import type { AppStatus } from './app-state';

const agent = (sessionId: string, state: AgentState, fields: Partial<Agent> = {}) => agentFixture({ sessionId, name: `Agent ${sessionId}`, state, ...fields });

/** As before explicit requests: Needs you lists every finished turn too. */
const TURNS: NotificationSettings = { ...NOTIFICATION_DEFAULTS, needsYouShows: 'turns' };

/** Alerts under `settings` (Needs you listing every finished turn, by default), recording what they notify and every app state they show. */
function recorded(settings: NotificationSettings = TURNS, inFront = false) {
  const notifications: AppNotification[] = [];
  const states: AppStatus[] = [];
  const created = createAgentAlerts({ notify: (n) => notifications.push(n), showState: (s) => states.push(s), inFront: () => inFront });
  // A listing comes with the settings, as `followAgents` reads them.
  const alerts: AgentAlerts = { ...created, reset: (agents, given = settings, ...rest) => created.reset(agents, given, ...rest) };
  return { alerts, notifications, states };
}

let flagIds = 0;
const flag = (at: string, via: string | null = null, id = ++flagIds): AgentFlag => ({ id, reason: 'PR #241 is ready for review.', at, to: 'user', via });

describe('agent notifications for explicit requests only, the default', () => {
  it("raises a banner for an ended agent's flag, as for any flag, once, and counts it in the badge", () => {
    const states: AppStatus[] = [];
    const notifications: AppNotification[] = [];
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

describe('agent notifications across boards', () => {
  const board = (id: string, fields: Partial<Board> = {}): Board =>
    ({ id, name: id === 'site' ? 'Website' : id, position: 0, pausedAt: null, lastOpenedAt: null, muted: false, ...fields }) as Board;
  const boards = [board('shown'), board('site', { position: 1 }), board('recipes', { position: 2, muted: true }), board('triage', { position: 3, pausedAt: '2026-12-03T09:00:00.000Z' })];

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
});

describe('with a daemon that decides', () => {
  const raised: AgentNotification = { sessionId: 'a', kind: 'flagged', name: 'Agent a', title: 'Agent a needs you', body: 'PR #241 is ready for review.' };

  it('raises what the daemon sends and nothing by itself, and still counts the badge', () => {
    const { alerts, notifications, states } = recorded(NOTIFICATION_DEFAULTS);
    alerts.reset([agent('a', 'running')], undefined, [], undefined, true);

    alerts.updated(agent('a', 'idle', { flag: flag('2026-10-10T10:01:00.000Z') }));
    expect(notifications).toEqual([]);
    alerts.show(raised);

    expect(notifications).toEqual([raised]);
    expect(states.at(-1)).toEqual({ state: 'needs', waiting: 1 });
  });

  it('raises none while the app is in front unless asked', () => {
    for (const [notifyInFront, expected] of [
      [false, 0],
      [true, 2],
    ] as const) {
      const { alerts, notifications } = recorded({ ...NOTIFICATION_DEFAULTS, notifyInFront }, true);
      alerts.reset([], undefined, [], undefined, true);
      alerts.show(raised);
      alerts.show({ flowId: 'flow', boardId: 'b1', title: 'Bugs is stuck', body: 'One of its steps can’t send its items on.' });
      expect(notifications).toHaveLength(expected);
    }
  });

  it('raises news of a notification channel even while the app is in front', () => {
    const { alerts, notifications } = recorded(NOTIFICATION_DEFAULTS, true);
    alerts.reset([], undefined, [], undefined, true);
    const news = { title: 'ntfy is not sending', body: 'It refused the access token.' };
    alerts.show(news);
    expect(notifications).toEqual([news]);
  });

  it('decides again when an older daemon takes over, telling of nothing twice', () => {
    const { alerts, notifications } = recorded(NOTIFICATION_DEFAULTS);
    const flagged = agent('a', 'idle', { flag: flag('2026-10-10T10:01:00.000Z') });
    alerts.reset([agent('a', 'running'), agent('b', 'running')], undefined, [], undefined, true);
    alerts.updated(flagged);

    alerts.reset([flagged, agent('b', 'running')], undefined, [], undefined, false);
    expect(notifications).toEqual([]);
    alerts.updated(agent('b', 'idle', { flag: flag('2026-10-10T10:02:00.000Z') }));

    expect(notifications.map((n) => n.sessionId)).toEqual(['b']);
  });
});
