// What each kind of channel implements to be sent to by `sender.ts`, and the banners' own: the app draws those.
import type { AnyNotification, ChannelNews, NoticeChannel, NoticeEvent, NoticeReason, NoticeShowEvent } from '../protocol.ts';

/** What a notification can be of: an agent's or a flow's event, or news of the channels themselves. */
export type NoticeSubject = NoticeEvent | ChannelNews;

/** One notification as a channel is given it. Its `id` never changes, so one sent twice can be told from two. */
export interface Notice {
  id: string;
  event: NoticeSubject;
  notification: AnyNotification;
  /** When what it tells of happened. */
  at: string;
  /** When it became news, in ms: later than `at` for a flag passed on to the user long after it was raised. */
  writtenAt: number;
}

/**
 * How a send went. `retry`: it may go through later, no sooner than `afterMs` if the server gave a wait. `refused`: it
 * never will as the channel is, so the channel stops until the user acts. `gone`: nobody is there to see it, now or later.
 */
export type SendResult = { outcome: 'sent' } | { outcome: 'retry'; reason: NoticeReason; afterMs?: number } | { outcome: 'refused'; reason: NoticeReason } | { outcome: 'gone' };

export interface ChannelKind {
  /** Sends one notification. `signal` aborts as the send takes too long, or the daemon stops. */
  send(notice: Notice, config: unknown, secret: string | undefined, signal: AbortSignal): Promise<SendResult>;
}

export type ChannelKinds = Record<NoticeChannel['kind'], ChannelKind>;

/** Sent longer than this after it became news, a notification leads with the time it happened. */
const LATE_MS = 60_000;

/** The notification's line, led by the time it happened if it had to wait. */
export function bodyAt(notice: Notice, now: number): string {
  if (now - notice.writtenAt < LATE_MS) return notice.notification.body;
  return `${new Date(notice.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} · ${notice.notification.body}`;
}

/** How long after the daemon starts, or the last app's connection closes, a banner waits for an app to connect. */
export const APP_BACK_MS = 30_000;

export interface Banners extends ChannelKind {
  /** Shows the banners on a connection until `closed`; called again for it, nothing changes. */
  watch(show: (event: NoticeShowEvent) => void, closed?: AbortSignal): void;
  /** Whether a banner of the event's may be seen: by an app that is connected or, with none, by one that may only be away a moment. */
  mayShow(event: NoticeSubject): boolean;
}

/**
 * The banners, drawn by each app that asked for them, if `goTo` says the event's go to banners. With none connected a
 * banner is dropped, as opening the app shows what waits; but just after the daemon starts or the last app goes, it is
 * kept a moment for one to come back.
 */
export function createBanners(now: () => number, goTo: (event: NoticeSubject) => boolean): Banners {
  let aloneSince = now();
  const apps = new Set<(event: NoticeShowEvent) => void>();
  const mayComeBack = () => apps.size === 0 && now() - aloneSince < APP_BACK_MS;
  return {
    watch(show, closed) {
      if (closed?.aborted === true || apps.has(show)) return;
      apps.add(show);
      closed?.addEventListener(
        'abort',
        () => {
          apps.delete(show);
          if (apps.size === 0) aloneSince = now();
        },
        { once: true },
      );
    },
    mayShow: (event) => (apps.size > 0 || mayComeBack()) && goTo(event),
    async send(notice) {
      if (mayComeBack()) return { outcome: 'retry', reason: 'no-connection' };
      if (apps.size === 0 || !goTo(notice.event)) return { outcome: 'gone' };
      for (const show of apps) show({ type: 'notice.show', id: notice.id, notification: { ...notice.notification, body: bodyAt(notice, now()) } });
      return { outcome: 'sent' };
    },
  };
}
