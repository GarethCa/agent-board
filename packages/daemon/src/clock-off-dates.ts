// Clocks turned off until a day. On that day the user gets one to-do, on the list of the agent that turned the clock
// off (else the agent it messages), to turn it on again or move the day. The clock never turns itself on: only the user
// does, and that clears its day.
import type { Clock } from './clock.ts';
import type { ClockData } from './protocol.ts';
import { clockName } from './sender-marker.ts';

/** The longest a wait for a day is set at once: a timer further off overflows, and the daemon's day may move. */
const LONGEST_WAIT_MS = 6 * 60 * 60_000;

/** How long after a reminder that could not go out it is tried again. */
export const OFF_DATE_RETRY_MS = 60 * 60_000;

/** The day of `ms` as `YYYY-MM-DD`, in the daemon's own time zone. */
export function dayOf(ms: number): string {
  const date = new Date(ms);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** When `day` (`YYYY-MM-DD`) starts, in the daemon's own time zone. */
function startOf(day: string): number {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return new Date(year, month - 1, date).getTime();
}

export interface OffDatesOptions {
  clock: Clock;
  /** Every clock on the board now. */
  clocks(): { id: string; data: ClockData }[];
  /** Whether the agent is on the board, to keep a to-do list. */
  hasAgent(sessionId: string): boolean;
  /** Puts `text` on the agent's to-do list for the user. */
  remind(sessionId: string, text: string): Promise<void>;
  /** Keeps on the clock that its reminder went out at `at`, so it goes once. */
  reminded(clockId: string, at: string): Promise<void>;
  log(message: string): void;
}

export interface OffDates {
  /** Looks again: a clock changed, or the daemon started. */
  check(): void;
  close(): void;
}

/** The clocks still off whose day has a reminder to come. */
const waiting = (data: ClockData) => data.enabled === false && data.offUntil != null && data.offUntil.remindedAt === null;

/** The reminder a clock's day puts on the list. */
function offDateTodo(data: ClockData, date: string): string {
  return `Clock "${clockName(data.prompt)}" was turned off until ${date}: turn it on again, or move its day`;
}

export function watchOffDates(options: OffDatesOptions): OffDates {
  let cancel: (() => void) | undefined;
  /** Clocks whose reminder is on its way, so a check meanwhile doesn't send a second. */
  const sending = new Set<string>();
  /** Per clock whose reminder went out, though the clock may not say so, the day it was for. */
  const sent = new Map<string, string>();
  /** Per clock whose reminder could not go out, when it is tried again. */
  const retryAt = new Map<string, number>();
  let closed = false;

  const send = async (id: string, data: ClockData) => {
    const date = data.offUntil!.date;
    const who = [data.stoppedBy?.sessionId, data.does === 'message' ? data.agent : null].find((each): each is string => each != null && options.hasAgent(each));
    sending.add(id);
    try {
      if (who === undefined) options.log(`clock ${id}: its day ${date} came, with no agent on the board to keep the user's to-do`);
      else await options.remind(who, offDateTodo(data, date));
    } catch (error) {
      options.log(`clock ${id}: could not remind the user of its day ${date}, trying again in an hour: ${(error as Error).message}`);
      retryAt.set(id, options.clock.now() + OFF_DATE_RETRY_MS);
      sending.delete(id);
      check();
      return;
    }
    retryAt.delete(id);
    // The to-do went out: it never goes again, even if the clock can't keep that it did (until the daemon restarts).
    sent.set(id, date);
    try {
      await options.reminded(id, new Date(options.clock.now()).toISOString());
    } catch (error) {
      options.log(`clock ${id}: reminded the user of its day ${date}, but could not keep that it did: ${(error as Error).message}`);
    } finally {
      sending.delete(id);
    }
    // A sent one may have been the next due.
    check();
  };

  const check = () => {
    if (closed) return;
    cancel?.();
    cancel = undefined;
    const now = options.clock.now();
    let next: number | undefined;
    const stillWaiting = new Set<string>();
    for (const { id, data } of options.clocks()) {
      if (!waiting(data)) continue;
      stillWaiting.add(id);
      if (sending.has(id) || sent.get(id) === data.offUntil!.date) continue;
      const due = Math.max(startOf(data.offUntil!.date), retryAt.get(id) ?? 0);
      if (due <= now) void send(id, data);
      else next = Math.min(next ?? due, due);
    }
    // A clock turned on, reminded or gone has no retry left, and a later day of its is a new reminder.
    for (const id of retryAt.keys()) if (!stillWaiting.has(id)) retryAt.delete(id);
    for (const id of sent.keys()) if (!stillWaiting.has(id)) sent.delete(id);
    if (next !== undefined) cancel = options.clock.setTimer(check, Math.min(next - now, LONGEST_WAIT_MS));
  };

  return {
    check,
    close() {
      closed = true;
      cancel?.();
    },
  };
}
