import type { Clock } from '../clock.ts';
import type { NoticeReason, NoticeRoute, QuietHours } from '../protocol.ts';
import type { ChannelKinds, NoticeSubject, SendResult } from './channels.ts';
import { quietUntil } from './routes.ts';
import type { ChannelRow, NoticeStore, WaitingRow } from './store.ts';

const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 5 * 60_000;
/** The longest wait a server can ask for. */
const LONGEST_ASKED_MS = 60 * 60_000;
const SEND_TIMEOUT_MS = 30_000;
/** The longest one timer runs: a machine that slept, or whose time zone changed, is noticed within it. */
const LONGEST_TIMER_MS = 60_000;

interface NoticeSenderOptions {
  store: NoticeStore;
  kinds: ChannelKinds;
  /** What the channel sends with that is secret; rejects while the keychain doesn't say. */
  secretOf(channel: ChannelRow): Promise<string | undefined>;
  quietHours(): QuietHours;
  inQuietHours(event: NoticeSubject): NoticeRoute['inQuietHours'];
  /**
   * The row as it is to be sent now, its words brought up to date; undefined once it isn't to be: answered, muted, or
   * no longer routed to its channel.
   */
  current(row: WaitingRow, channelId: string): WaitingRow | undefined;
  /** Called as a channel is refused, and stops. */
  stopped(channelId: string): void;
  clock: Clock;
  /** Called after a channel's state or what waits for it changed. */
  changed(): void;
  log(line: string): void;
}

/** How long after its `tries`th failure a notification is tried again. */
const retryAfter = (tries: number, askedMs = 0): number =>
  Math.max(Math.min(FIRST_RETRY_MS * 2 ** (tries - 1), LONGEST_RETRY_MS), Math.min(askedMs, LONGEST_ASKED_MS));

/**
 * Sends what waits in the outbox: a queue for each channel, oldest first, one send at a time, so a slow or failing
 * channel holds up only itself. A failed send is tried again for ever, waiting longer each time; a refused one stops
 * its channel until the user acts. A row leaves the outbox only once it is sent, so a daemon that stops in between
 * sends it again: at least once.
 */
export function createNoticeSender({ store, kinds, secretOf, quietHours, inQuietHours, current, stopped, clock, changed, log }: NoticeSenderOptions) {
  const sending = new Map<string, AbortController>();
  const timers = new Map<string, () => void>();
  /** Until when a server asked its channel to wait, in ms, and why: for all it sends, not only the one it was asked for. */
  const askedToWait = new Map<string, { until: number; reason: NoticeReason }>();
  let closed = false;

  /** The channel's next to send now, or when to look again. What is no longer wanted goes. */
  const next = (channelId: string): { row?: WaitingRow; wakeAt?: number } => {
    const now = clock.now();
    const quietEnd = quietUntil(quietHours(), new Date(now))?.getTime();
    let head: WaitingRow | undefined;
    let heldUntil: number | undefined;
    let edited = false;
    for (const waiting of store.waiting(channelId)) {
      const row = current(waiting, channelId);
      if (row === undefined) {
        store.remove(waiting.id);
        edited = true;
        continue;
      }
      const held = inQuietHours(row.event) === 'wait' ? quietEnd : undefined;
      if (held !== row.heldUntil) {
        store.hold(row.id, held);
        edited = true;
      }
      if (held === undefined) head ??= row;
      else heldUntil = held;
    }
    if (edited) changed();
    const dueAt = head && Math.max(head.nextTryAt ?? 0, askedToWait.get(channelId)?.until ?? 0);
    if (dueAt !== undefined && dueAt <= now) return { row: head };
    const wakes = [dueAt, heldUntil].filter((at) => at !== undefined);
    return wakes.length === 0 ? {} : { wakeAt: Math.min(...wakes) };
  };

  /** One send, given up on after `SEND_TIMEOUT_MS` whether or not the channel listens to its signal. */
  const attempt = async (channel: ChannelRow, row: WaitingRow, abort: AbortController): Promise<SendResult> => {
    let cancelTimeout = () => {};
    const timedOut = new Promise<SendResult>((resolve) => {
      cancelTimeout = clock.setTimer(() => {
        abort.abort();
        resolve({ outcome: 'retry', reason: 'timed-out' });
      }, SEND_TIMEOUT_MS);
    });
    const send = async (): Promise<SendResult> => {
      let secret: string | undefined;
      try {
        secret = await secretOf(channel);
      } catch {
        return { outcome: 'retry', reason: 'no-secret' };
      }
      if (abort.signal.aborted) return { outcome: 'retry', reason: 'failed' };
      const notice = { id: row.key, event: row.event, notification: row.notification, at: row.at, writtenAt: row.writtenAt };
      return kinds[channel.kind].send(notice, channel.config, secret, abort.signal);
    };
    try {
      return await Promise.race([send(), timedOut]);
    } catch (error) {
      log(`notices: a send to ${channel.kind} failed: ${error instanceof Error ? error.name : 'unknown error'}`);
      return { outcome: 'retry', reason: 'failed' };
    } finally {
      cancelTimeout();
    }
  };

  const settle = (channelId: string, row: WaitingRow, result: SendResult) => {
    askedToWait.delete(channelId);
    if (result.outcome === 'sent') {
      store.sent(row.id);
      store.setSent(channelId);
      store.setState(channelId, 'ok');
    } else if (result.outcome === 'gone') {
      store.remove(row.id);
    } else if (result.outcome === 'refused') {
      store.setState(channelId, 'refused', result.reason);
    } else {
      const nextTryAt = clock.now() + retryAfter(row.tries + 1, result.afterMs);
      if (result.afterMs !== undefined) askedToWait.set(channelId, { until: nextTryAt, reason: result.reason });
      store.failed(row.id, nextTryAt);
      store.setState(channelId, 'trying', result.reason);
    }
  };

  /** Sends the channel's next if it is due, else sets a timer for it. */
  const pump = (channelId: string): void => {
    if (closed || sending.has(channelId)) return;
    timers.get(channelId)?.();
    timers.delete(channelId);
    const channel = store.channel(channelId);
    if (channel === undefined) return;
    // A refused channel's too: what was answered meanwhile goes, so its row in Settings counts only what still waits.
    const { row, wakeAt } = next(channelId);
    if (channel.state === 'refused') return;
    if (row === undefined) {
      if (wakeAt !== undefined) timers.set(channelId, clock.setTimer(() => pump(channelId), Math.min(wakeAt - clock.now(), LONGEST_TIMER_MS)));
      // What waits only for quiet hours isn't being tried; what came during a wait the server asked for is.
      const trying = store.waiting(channelId).some((each) => each.heldUntil === undefined);
      if (trying !== (channel.state === 'trying')) {
        store.setState(channelId, trying ? 'trying' : 'ok', trying ? askedToWait.get(channelId)?.reason : null);
        changed();
      }
      return;
    }
    const abort = new AbortController();
    sending.set(channelId, abort);
    void attempt(channel, row, abort).then((result) => {
      // Stopped meanwhile: the row stays as it is, for the next daemon to send. Or the channel was changed: it was sent
      // as it no longer is, so its answer says nothing.
      if (closed || sending.get(channelId) !== abort) return;
      sending.delete(channelId);
      settle(channelId, row, result);
      if (result.outcome === 'refused') stopped(channelId);
      changed();
      pump(channelId);
    });
  };

  /** Forgets the send under way, whatever comes of it, and any wait asked for. */
  const cancel = (channelId: string) => {
    askedToWait.delete(channelId);
    sending.get(channelId)?.abort();
    sending.delete(channelId);
  };

  return {
    pump,
    pumpAll: () => store.channels().forEach((channel) => pump(channel.id)),
    /** The user's "Try again now": the channel's next is sent at once, a refused channel's too. */
    retry(channelId: string): void {
      askedToWait.delete(channelId);
      store.setState(channelId, 'ok');
      store.sendNow(channelId);
      changed();
      pump(channelId);
    },
    /** Sends to a channel as it is now, after it was changed: the send under way counts for nothing. */
    restart(channelId: string): void {
      cancel(channelId);
      store.setState(channelId, 'ok');
      store.sendNow(channelId);
      pump(channelId);
    },
    /** Sends no more to a channel that is going. */
    forget(channelId: string): void {
      cancel(channelId);
      timers.get(channelId)?.();
      timers.delete(channelId);
    },
    /** Drops what waits for the channel, or the one with `id`. */
    drop(channelId: string, id?: string): void {
      for (const row of store.waiting(channelId)) if (id === undefined || String(row.id) === id) store.remove(row.id);
      changed();
      pump(channelId);
    },
    /** Until when the channel's server asked it to wait, in ms; undefined if it didn't. */
    waitsUntil: (channelId: string) => askedToWait.get(channelId)?.until,
    /** Whether something is still to be sent without the user acting, which keeps the daemon up. */
    busy: () => store.channels().some((channel) => channel.state !== 'refused' && store.waiting(channel.id).length > 0),
    close(): void {
      closed = true;
      for (const cancel of timers.values()) cancel();
      for (const abort of sending.values()) abort.abort();
    },
  };
}
