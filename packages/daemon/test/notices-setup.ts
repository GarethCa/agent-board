// A daemon's notices with everything around them faked: agents, apps, time, the keychain and the network.
import { DatabaseSync } from 'node:sqlite';
import type { CredentialStore, PullRequest, PullRequestRef } from '@agent-board/tracker';
import { createMemoryCredentialStore } from '@agent-board/tracker/testing';
import { migrate } from '../src/migrate.ts';
import { createNotices } from '../src/notices/notices.ts';
import type { SendResult } from '../src/notices/channels.ts';
import type { HeldPullRequests } from '../src/notices/merges.ts';
import type { Destination } from '../src/notices/post.ts';
import { createChannelSecrets } from '../src/notices/secrets.ts';
import type { AgentStall } from '../src/notices/stuck.ts';
import { NOTIFICATION_DEFAULTS, type Agent, type Board, type DaemonEvent, type IntakeFlow, type DaemonSettings, type NoticesView } from '../src/protocol.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';

export const agent = (sessionId: string, fields: Partial<Agent> = {}): Agent =>
  ({ sessionId, boardId: 'b1', name: 'Ada', state: 'idle', endedAt: null, muted: false, permissions: [], ask: null, removeAsk: null, plan: null, stepsWait: null, flag: null, lastMessage: null, ...fields }) as unknown as Agent;

export const flagged = (id: number, reason = 'Look at this.', at = '2026-12-23T12:00:00.000Z') => ({ flag: { id, reason, at, to: 'user', via: null } as Agent['flag'] });
export const done = (id: number, line: string, at = '2026-12-23T12:00:00.000Z') => ({ alert: { id, line, link: null, at, banner: true, folded: 0 } as unknown as Agent['alert'] });

/** The agent flagged by the stuck watch: `to` its orchestrator, else the user. */
export const stalled = (id: number, to: 'user' | 'orchestrator' = 'user') => ({ flag: { id, reason: 'Secret reason.', at: '2026-12-23T12:00:00.000Z', to, via: null } as unknown as Agent['flag'] });
export const pullRequest = (state: PullRequest['state'], number = 12, repo = 'Acme/web'): PullRequest => ({ number, title: 'Fix the login', url: `https://github.com/${repo}/pull/${number}`, state }) as PullRequest;
export const flowOf = (id: string, steps: Record<string, string> = { huddle: 'Start a huddle' }): IntakeFlow =>
  ({ id, boardId: 'f1', name: 'Bugs', graph: { sources: [], nodes: Object.entries(steps).map(([node, name]) => ({ id: node, name })) } }) as unknown as IntakeFlow;

/** A daemon's notices over `db`, with an app that asked for its banners unless `app` is false. */
export function setup({
  db = new DatabaseSync(':memory:'),
  clock = createFakeClock(new Date('2026-12-23T12:00:00.000Z')),
  agents = [agent('a')],
  settings = {},
  app = true,
  credentials = createMemoryCredentialStore(),
  answer = () => ({ outcome: 'sent' }),
  boards = [],
  flows = [],
  stuckSteps = {},
  github = () => undefined,
}: { db?: DatabaseSync; clock?: FakeClock; agents?: Agent[]; settings?: Partial<DaemonSettings>; app?: boolean; credentials?: CredentialStore; answer?: (to: Destination, signal: AbortSignal) => SendResult | Promise<SendResult>; boards?: Board[]; flows?: IntakeFlow[]; stuckSteps?: Record<string, string[]>; github?: (ref: PullRequestRef) => PullRequest | undefined | Promise<PullRequest | undefined> } = {}) {
  migrate(db);
  const known = new Map(agents.map((each) => [each.sessionId, each]));
  const state = { settings: { ...NOTIFICATION_DEFAULTS, ...settings } as DaemonSettings };
  const stalls = new Map<string, AgentStall>();
  const held = new Map<string, HeldPullRequests>();
  const viewed: string[] = [];
  const flowsNow = new Map(flows.map((each) => [each.id, each]));
  const stuckAt = (nodeIds: string[], before: { nodeId: string; since: number }[] = []) =>
    nodeIds.map((nodeId) => before.find((step) => step.nodeId === nodeId) ?? { nodeId, since: (since += 1_000) });
  let since = Date.parse('2026-12-23T12:00:00.000Z');
  const stuckNow = new Map(Object.entries(stuckSteps).map(([id, steps]) => [id, stuckAt(steps)]));
  const updates: NoticesView[] = [];
  const listeners = new Set<(event: DaemonEvent) => void>();
  const posts: { url: string; token: string | undefined; topic: string; title: string; message: string }[] = [];
  const postBodies: { url: string; body: unknown }[] = [];
  const lines: string[] = [];
  const notices = createNotices({
    db,
    agents: () => [...known.values()],
    agent: (sessionId) => known.get(sessionId),
    boards: () => boards,
    boardShown: () => undefined,
    settings: () => state.settings,
    stall: (sessionId) => stalls.get(sessionId),
    flows: {
      list: () => [...flowsNow.values()],
      flow: (id) => flowsNow.get(id),
      stuckOutcomes: (id) => stuckNow.get(id) ?? [],
    },
    pullRequests: (sessionId) => held.get(sessionId) ?? { own: [], trusted: [] },
    viewPullRequest: async (ref) => {
      viewed.push(`${ref.repo}#${ref.number}`);
      return github(ref);
    },
    setSwitches: (switches) => set(switches),
    broadcast(event) {
      if (event.type === 'notices.updated') updates.push(event.notices);
      for (const listener of listeners) listener(event);
    },
    clock,
    log: (line) => void lines.push(line),
    secrets: createChannelSecrets({ credentials, log: (line) => void lines.push(line), timeoutMs: 20 }),
    post: async (to, { headers, body }, signal) => {
      postBodies.push({ url: to.url, body: JSON.parse(body) });
      const { topic, title, message } = JSON.parse(body) as { topic: string; title: string; message: string };
      posts.push({ url: to.url, token: headers.authorization, topic, title, message });
      return answer(to, signal);
    },
  });
  const set = (change: Partial<DaemonSettings>) => {
    const was = state.settings;
    state.settings = { ...was, ...change };
    notices.settingsChanged(state.settings, was);
  };
  const call = notices.handlers();
  /** An app's connection: what it is shown, and its closing. */
  const connect = () => {
    const shown: { id: string; title: string; body: string; channelId?: string }[] = [];
    const closing = new AbortController();
    const send = (event: DaemonEvent) => {
      if (event.type !== 'notice.show') return;
      const { id, notification } = event;
      shown.push({ id, title: notification.title, body: notification.body, ...('channelId' in notification && { channelId: notification.channelId }) });
    };
    const caller = { send, closed: closing.signal };
    void call['notices.get']({ banners: 'by-switch' }, caller);
    return { caller, shown, close: () => closing.abort(), bodies: () => shown.map((each) => each.body) };
  };
  const first = app ? connect() : undefined;
  const settle = async () => {
    for (let i = 0; i < 100; i++) await Promise.resolve();
  };
  return {
    db,
    clock,
    notices,
    call,
    connect,
    set,
    settle,
    /** Hears what the daemon sends every connection, until the function it returns is called. */
    onBroadcast: (listener: (event: DaemonEvent) => void) => (listeners.add(listener), () => void listeners.delete(listener)),
    updates,
    posts,
    /** Every post's body whole, as a webhook's is no ntfy message. */
    postBodies,
    lines,
    credentials,
    settings: () => state.settings,
    bodies: () => first?.bodies() ?? [],
    shown: first?.shown ?? [],
    close: () => first?.close(),
    caller: first?.caller ?? { send: () => {} },
    view: async () => (await call['notices.get'](undefined, { send: () => {} })) as NoticesView,
    async hear(next: Agent) {
      known.set(next.sessionId, next);
      notices.heard({ type: 'agent.updated', agent: next });
      await settle();
    },
    /** The stuck watch flags the agent, or it moves again when `stall` is undefined. */
    async stall(next: Agent, kind?: AgentStall['kind']) {
      if (kind === undefined) stalls.delete(next.sessionId);
      else stalls.set(next.sessionId, { id: next.flag!.id, kind, at: next.flag!.at });
      known.set(next.sessionId, next);
      notices.heard({ type: 'agent.updated', agent: next });
      await settle();
    },
    /** The agent's pull requests are read: `own` from its branch, `pushed` from one it pushed to. */
    async read(sessionId: string, own: PullRequest[], pushed: PullRequest[] = []) {
      const now = { own, trusted: [...own, ...pushed] };
      notices.pullRequestsRead(sessionId, now);
      held.set(sessionId, now);
      await settle();
    },
    /** Each pull request asked about by its number. */
    viewed,
    /** The agent is watched no more, as its worktree went. */
    unwatch: (sessionId: string) => void held.delete(sessionId),
    /** A round of reading every watched agent's pull requests is over. */
    async roundRead() {
      notices.pullRequestRoundRead();
      await settle();
    },
    /** The flow's steps with stuck items are now these; without them, the flow is removed. */
    async flowStuck(flowId: string, steps?: string[]) {
      if (steps === undefined) flowsNow.delete(flowId);
      stuckNow.set(flowId, stuckAt(steps ?? [], stuckNow.get(flowId)));
      if (steps === undefined) notices.heard({ type: 'intake.updated', flowId, flow: null });
      else notices.heard({ type: 'intake.item', item: { flowId } } as DaemonEvent);
      await settle();
    },
    async remove(sessionId: string) {
      known.delete(sessionId);
      notices.heard({ type: 'agent.removed', sessionId, boardId: 'b1' });
      await settle();
    },
  };
}

export const prompt = (id: string, command: string, requestedAt = '2026-12-23T12:00:00.000Z') => ({ id, toolName: 'Bash', toolInput: { command }, subagent: null, questions: null, plan: null, requestedAt, heldUntil: null }) as unknown as Agent['permissions'][number];

export const ALL_DAY = { on: true, from: '00:00', until: '23:59' };
