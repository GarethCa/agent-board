// The notifications of this daemon: what the decider, the stalls and the merges find new goes to each channel its event is routed to, through the
// outbox. Here are their settings, the `notices.*` methods, and what makes a waiting one no longer worth sending.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { PullRequest, PullRequestRef } from '@agent-board/tracker';
import type { Clock } from '../clock.ts';
import { transaction } from '../db-transaction.ts';
import { invalidParams, oneOf, optionalBooleanParam, optionalStringParam, paramsObject, stringParam } from '../params.ts';
import {
  BANNERS_CHANNEL,
  NOTICE_EVENTS,
  QUIET_DAYS,
  type Agent,
  type Board,
  type DaemonEvent,
  type DaemonMethods,
  type DaemonSettings,
  type NoticeEvent,
  type NoticeRoute,
  type NoticesView,
  type QuietHours,
} from '../protocol.ts';
import type { RpcHandlers } from '../rpc.ts';
import { createChannelChanges, type ChannelChangeMethods } from './channel-changes.ts';
import { createBanners, type NoticeSubject } from './channels.ts';
import { boardAlerts } from '../request-words.ts';
import { createDecider, onBoard } from './decide.ts';
import { createMerges, type HeldPullRequests } from './merges.ts';
import { stoppedNews } from './news.ts';
import { createNtfy } from './ntfy.ts';
import type { OutsideKinds } from './outside.ts';
import type { Post } from './post.ts';
import {
  DEFAULT_IN_QUIET_HOURS,
  DEFAULT_QUIET_HOURS,
  isNoticeEvent,
  isQuietDays,
  isTimeOfDay,
  routesNow,
  withChannel,
  withRoute,
  type BannerSwitches,
  type NoticeRoutes,
  type SavedRoutes,
} from './routes.ts';
import type { ChannelSecrets } from './secrets.ts';
import { createSeen } from './seen.ts';
import { createNoticeSender } from './sender.ts';
import { createNoticeStore, type ChannelRow, type ToldNotice, type WaitingRow } from './store.ts';
import { createStuck, type AgentStall, type StuckFlows } from './stuck.ts';
import { createWebhook } from './webhook.ts';

export type NoticesMethods = Pick<DaemonMethods, 'notices.get' | 'notices.setEvent' | 'notices.setQuietHours' | 'notices.retry' | 'notices.drop'> & ChannelChangeMethods;

/** What the methods need of the connection they are called on: where its banners go, and when it closes. */
export interface NoticesCaller {
  send(event: DaemonEvent): void;
  closed?: AbortSignal;
}

interface NoticesOptions {
  db: DatabaseSync;
  agents(): Agent[];
  agent(sessionId: string): Agent | undefined;
  boards(): Board[];
  /** The board the app shows. */
  boardShown(): string | undefined;
  settings(): DaemonSettings;
  /** The agent's stall now, if the stuck watch has it in one. */
  stall(sessionId: string): AgentStall | undefined;
  flows: StuckFlows;
  /** The agent's pull requests, as last read. */
  pullRequests(sessionId: string): HeldPullRequests;
  /** A pull request as GitHub has it now, asked for by its number; undefined if it has none such. */
  viewPullRequest(ref: PullRequestRef): Promise<PullRequest | undefined>;
  /** Changes the old switches, as `settings.set` does. */
  setSwitches(switches: BannerSwitches): void;
  broadcast(event: DaemonEvent): void;
  /** Where the channels' secrets are kept. */
  secrets: ChannelSecrets;
  /** Sends to a channel outside this Mac. */
  post: Post;
  /** Lets a channel be on this Mac. Only for a test's own server: a test-only override sets it, nothing else. */
  allowThisMac?: boolean;
  clock: Clock;
  log(line: string): void;
}

/** The one key of `settings` they are kept under. */
const SETTINGS_KEY = 'notices';

/** What is kept there; a part never set is worked out, or has its default. */
interface SavedNotices {
  routes?: SavedRoutes;
  inQuietHours?: Partial<Record<NoticeEvent, NoticeRoute['inQuietHours']>>;
  quietHours?: QuietHours;
  /** When each channel that was told of as stopped had last sent: it is told of again only after another send, or a change. */
  toldStopped?: Record<string, string | null>;
}

const IN_QUIET_HOURS = ['send', 'wait'] as const;
/** How an app may ask for its banners. Older ones may say `always`, which means the same. */
const BANNERS_ASKED = ['by-switch', 'always'] as const;

export function createNotices({ db, agents, agent, boards, boardShown, settings, stall, flows, pullRequests, viewPullRequest, setSwitches, broadcast, secrets, post, allowThisMac = false, clock, log }: NoticesOptions) {
  const select = db.prepare('SELECT value FROM settings WHERE key = ?');
  const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  const saved = (): SavedNotices => {
    const row = select.get(SETTINGS_KEY) as { value: string } | undefined;
    return row === undefined ? {} : (JSON.parse(row.value) as SavedNotices);
  };
  const save = (change: SavedNotices) => void upsert.run(SETTINGS_KEY, JSON.stringify({ ...saved(), ...change }));

  const store = createNoticeStore(db, clock.now);
  const decider = createDecider({ needsYouShows: () => settings().needsYouShows, boards, boardShown });

  /** Where each event goes, as the user set it. */
  const routes = (): NoticeRoutes => routesNow(saved().routes, settings());
  const bannersFor = (event: NoticeEvent) => routes()[event].includes(BANNERS_CHANNEL);
  const banners = createBanners(clock.now, (event) => (event === 'channel-stopped' ? NOTICE_EVENTS.some(bannersFor) : bannersFor(event)));
  const sending = { post, now: clock.now, allowThisMac };
  const outside: OutsideKinds = { ntfy: createNtfy(sending), webhook: createWebhook(sending) };
  /** Whether the event's notifications go to the channel as things are: its banners by the apps there are to draw them. */
  const goesTo = (event: NoticeEvent, channelId: string) => (channelId === BANNERS_CHANNEL ? banners.mayShow(event) : routes()[event].includes(channelId));
  /** Whether the channel is used at all, and so is told that another stopped. */
  const inUse = (channelId: string) => (channelId === BANNERS_CHANNEL ? banners.mayShow('channel-stopped') : NOTICE_EVENTS.some((event) => goesTo(event, channelId)));
  /** What news of a channel does in quiet hours isn't the user's to set: it waits. */
  const inQuietHours = (event: NoticeSubject): NoticeRoute['inQuietHours'] =>
    event === 'channel-stopped' ? 'wait' : (saved().inQuietHours?.[event] ?? DEFAULT_IN_QUIET_HOURS[event]);
  const quietHours = () => saved().quietHours ?? DEFAULT_QUIET_HOURS;

  const current = (row: WaitingRow, channelId: string): WaitingRow | undefined => {
    if (row.event === 'channel-stopped') return store.channel(row.about)?.state === 'refused' && inUse(channelId) ? row : undefined;
    if (!goesTo(row.event, channelId)) return undefined;
    if (row.event === 'stuck' && !stuck.stands(row)) return undefined;
    if ('flowId' in row.notification) return row;
    if (!('sessionId' in row.notification)) return undefined;
    const from = agent(row.notification.sessionId);
    if (from !== undefined && !decider.alerting(from)) return undefined;
    if (row.event === 'needs-you' && !decider.standing(row.notification.sessionId).has(row.about)) return undefined;
    const prompt = row.notification.kind === 'permission' && from !== undefined ? decider.permission(from) : undefined;
    return prompt === undefined ? row : { ...row, notification: prompt.notification, at: prompt.at ?? row.at };
  };

  /** Everything as it is. The topics only for the app's own window, which asked: what is broadcast has none. */
  const view = (withTopics = false): NoticesView => {
    const to = routes();
    return {
      events: NOTICE_EVENTS.map((event) => ({ event, channels: [...to[event]], inQuietHours: inQuietHours(event) })),
      channels: store.channels().map((channel) => {
        const { id, kind, name, state, reason, lastSentAt } = channel;
        const waiting = store.waiting(id);
        const next = state === 'trying' ? waiting.find((row) => row.heldUntil === undefined) : undefined;
        const nextTryAt = next && (sender.waitsUntil(id) ?? next.nextTryAt);
        return {
          id,
          kind,
          name,
          ...changes.settings(channel, withTopics),
          state,
          reason,
          lastSentAt,
          nextTryAt: nextTryAt === undefined ? null : new Date(nextTryAt).toISOString(),
          waiting: waiting.map((row) => ({
            id: String(row.id),
            event: row.event,
            title: row.notification.title,
            at: row.at,
            heldUntil: row.heldUntil === undefined ? null : new Date(row.heldUntil).toISOString(),
          })),
        };
      }),
      quietHours: quietHours(),
    };
  };
  const changed = () => broadcast({ type: 'notices.updated', notices: view() });

  /** Has the channel told of again when it next stops. */
  const forgetTold = (channelId: string) => {
    const { [channelId]: told, ...others } = saved().toldStopped ?? {};
    if (told !== undefined) save({ toldStopped: others });
  };
  const stopped = (channelId: string) => {
    const channel = store.channel(channelId);
    const told = saved().toldStopped;
    if (channel === undefined || told?.[channelId] === channel.lastSentAt) return;
    save({ toldStopped: { ...told, [channelId]: channel.lastSentAt } });
    const news = { ...stoppedNews(channel.name, channel.reason, changes.settings(channel, false)), channelId };
    for (const { id, state } of store.channels()) {
      if (id === channelId || state === 'refused' || !inUse(id)) continue;
      store.add(`${id}:channel-stopped:${channelId}:${randomUUID()}`, id, 'channel-stopped', { about: channelId, notification: news }, new Date(clock.now()).toISOString());
      sender.pump(id);
    }
  };

  const sender = createNoticeSender({
    store,
    kinds: { banners, ...outside },
    secretOf: (channel) => changes.secretOf(channel),
    quietHours,
    inQuietHours,
    current,
    stopped,
    clock,
    changed,
    log,
  });

  const isoNow = () => new Date(clock.now()).toISOString();
  /** Writes a notification down for each channel its event goes to but those `skip` leaves out, and sends it. One with the same `key` is told of once. */
  const tell = (key: string, { event, about, at, notification }: ToldNotice, skip: (channelId: string) => boolean = () => false) => {
    for (const { id } of store.channels()) {
      if (!goesTo(event, id) || skip(id) || !store.add(`${id}:${key}`, id, event, { about, notification }, at ?? isoNow())) continue;
      changed();
      sender.pump(id);
    }
  };

  const named = <T extends { title: string }>(notification: T, boardId: string | null) => onBoard(notification, boards(), boardShown(), boardId);
  const stuck = createStuck({
    seen: createSeen(db, 'flow-step', clock.now),
    stall,
    agents,
    alerting: (each) => decider.alerting(each),
    standing: (sessionId) => decider.standing(sessionId),
    flows,
    boardAlerting: (boardId) => boardAlerts(boards(), boardId),
    onBoard: named,
    hearsRequests: (channelId) => goesTo('needs-you', channelId),
    tell,
  });
  const merges = createMerges({
    seen: createSeen(db, 'pull-request', clock.now),
    agents,
    held: pullRequests,
    view: viewPullRequest,
    alerting: (each) => decider.alerting(each),
    boardAlerting: (boardId) => boardAlerts(boards(), boardId),
    onBoard: named,
    tell,
    now: clock.now,
    log,
  });

  const channelParam = (params: Record<string, unknown>): string => {
    const id = stringParam(params, 'channelId');
    if (store.channel(id) === undefined) throw invalidParams(`there is no channel ${id}`);
    return id;
  };

  const channelsParam = (value: unknown): string[] | undefined => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) throw invalidParams('channels must be a list of channel ids');
    for (const id of value) if (typeof id !== 'string' || store.channel(id) === undefined) throw invalidParams(`there is no channel ${String(id)}`);
    return [...new Set(value as string[])];
  };

  /** Everything after a change of settings: what waits is judged by them again. */
  const resettled = (): NoticesView => {
    sender.pumpAll();
    changed();
    return view();
  };

  const changes = createChannelChanges({
    store,
    secrets,
    kinds: outside,
    transaction: (run) => transaction(db, run),
    setEvents: (channelId, events) => save({ routes: withChannel(channelId, events, saved().routes, settings()) }),
    eventsOf: (channelId) => NOTICE_EVENTS.filter((event) => routesNow(saved().routes, settings())[event].includes(channelId)),
    restart(channelId) {
      forgetTold(channelId);
      sender.restart(channelId);
    },
    forget(channelId) {
      forgetTold(channelId);
      sender.forget(channelId);
    },
    resettled,
  });

  /** Has the app ask again once the keychain gave a channel's topic. */
  const readAhead = (channel: ChannelRow) => changes.readAhead(channel, () => !closed && changed());
  let closed = false;
  store.channels().forEach(readAhead);

  // What is asked as the daemon starts was there before it: told already, or on the board as the app opens.
  for (const each of agents()) decider.observe(each);
  sender.pumpAll();

  return {
    /** Hears every event the daemon sends. */
    heard(event: DaemonEvent): void {
      if (event.type === 'agent.updated') {
        const { sessionId } = event.agent;
        const stood = decider.standing(sessionId);
        const news = decider.observe(event.agent);
        const stands = decider.standing(sessionId);
        // Its key has when it became news, not when it happened: a flag that goes and comes back is news again.
        const now = isoNow();
        const stallOver = stuck.agentHeard(event.agent);
        // What was answered, or moved again, before it could be sent isn't sent.
        if (stallOver || [...stood].some((about) => !stands.has(about))) sender.pumpAll();
        for (const notice of news) tell(`${sessionId}:${notice.about}:${now}`, notice);
      } else if (event.type === 'agent.removed') {
        decider.forget(event.sessionId);
        stuck.agentGone(event.sessionId);
        sender.pumpAll();
      } else if (event.type === 'intake.item' || event.type === 'intake.updated') {
        if (stuck.flowHeard(event.type === 'intake.item' ? event.item.flowId : event.flowId)) sender.pumpAll();
      } else if (event.type === 'boards.changed') {
        sender.pumpAll();
      }
    },
    /** Hears an agent's pull requests as they were just read. */
    pullRequestsRead: (sessionId: string, read: HeldPullRequests) => merges.read(sessionId, read),
    /** Hears that every watched agent's pull requests were read: asks about those that were open and are no longer among them. */
    pullRequestRoundRead: () => merges.readUnheld(() => closed),
    settingsChanged(now: DaemonSettings, was: DaemonSettings): void {
      if (now.needsYouShows !== was.needsYouShows) decider.relist(agents());
      if (now.needsYouShows !== was.needsYouShows || now.notifications !== was.notifications || now.alertBanners !== was.alertBanners) resettled();
    },
    /** Whether one is still to be sent without the user acting, which keeps the daemon up. */
    busy: () => sender.busy(),
    close(): void {
      closed = true;
      changes.close();
      sender.close();
    },
    handlers: <Context extends NoticesCaller>(): RpcHandlers<NoticesMethods, Context> => ({
      'notices.get': (params, caller) => {
        const fields = params === undefined ? {} : paramsObject(params);
        store.channels().forEach(readAhead);
        if (fields.banners === undefined) return view(true);
        oneOf(fields, 'banners', BANNERS_ASKED);
        banners.watch(caller.send, caller.closed);
        // Those kept over a restart, or while its connection was down, waited for just this.
        store.sendNow(BANNERS_CHANNEL);
        sender.pump(BANNERS_CHANNEL);
        return view(true);
      },
      'notices.setEvent': (params) => {
        const fields = paramsObject(params);
        const event = fields.event;
        if (!isNoticeEvent(event)) throw invalidParams(`event must be one of ${NOTICE_EVENTS.join(', ')}`);
        const channels = channelsParam(fields.channels);
        const inQuiet = fields.inQuietHours === undefined ? undefined : oneOf(fields, 'inQuietHours', IN_QUIET_HOURS);
        if (inQuiet !== undefined) save({ inQuietHours: { ...saved().inQuietHours, [event]: inQuiet } });
        if (channels !== undefined) {
          const next = withRoute(event, channels, saved().routes, settings());
          // Saved first, so what hears the switches change reads the routes they were changed for.
          save({ routes: next });
          setSwitches(next.beside);
        }
        return resettled();
      },
      'notices.setQuietHours': (params) => {
        const fields = paramsObject(params);
        const now = quietHours();
        const time = (name: 'from' | 'until') => {
          const value = optionalStringParam(fields, name) ?? now[name];
          if (!isTimeOfDay(value)) throw invalidParams(`${name} must be a time of day, as 22:00`);
          return value;
        };
        const days = fields.days ?? now.days;
        if (!isQuietDays(days)) throw invalidParams(`days must be one of ${QUIET_DAYS.join(', ')}`);
        save({ quietHours: { on: optionalBooleanParam(fields, 'on') ?? now.on, from: time('from'), until: time('until'), days } });
        return resettled();
      },
      'notices.retry': (params) => {
        sender.retry(channelParam(paramsObject(params)));
        return view();
      },
      'notices.drop': (params) => {
        const fields = paramsObject(params);
        sender.drop(channelParam(fields), optionalStringParam(fields, 'id'));
        return view();
      },
      ...changes.handlers,
    }),
  };
}
