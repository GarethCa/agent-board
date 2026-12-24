// Cron expressions for schedules: the standard five fields, in the daemon's local time or a named time zone. Pure and free of Node imports,
// so the app's schedule editor can check an expression and show its next run as it is typed.

import { STILL_WORKING, STUCK_CLOCK_SKIPS, WAITING_FOR_YOU, type ClockSkips, type ClockStatus, type ScheduleRun } from './protocol.ts';

/** A cron expression that can't be used, with a message that says why. */
export class CronError extends Error {
  override name = 'CronError';
}

/** A parsed cron expression. */
export interface Cron {
  /** As written, trimmed. */
  readonly expression: string;
  readonly minutes: ReadonlySet<number>;
  readonly hours: ReadonlySet<number>;
  readonly daysOfMonth: ReadonlySet<number>;
  /** 1–12. */
  readonly months: ReadonlySet<number>;
  /** 0–6, Sunday first. */
  readonly daysOfWeek: ReadonlySet<number>;
  /**
   * Whether the day-of-month and day-of-week fields were restricted (not starting with `*`). When both are, a day
   * matching either one fires, as in standard cron.
   */
  readonly daysOfMonthRestricted: boolean;
  readonly daysOfWeekRestricted: boolean;
  /** Whether the hour field was restricted. Only then does a wall-clock time that repeats when the clocks go back fire once. */
  readonly hoursRestricted: boolean;
}

const MACROS: Record<string, string> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};

interface Field {
  name: string;
  min: number;
  max: number;
  /** Names accepted for values, lower case, the first standing for `min`. */
  names?: readonly string[];
}

const FIELDS: readonly Field[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] },
  // 7 is Sunday too.
  { name: 'day of week', min: 0, max: 7, names: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] },
];

/** The most days each month can have, February in a leap year. */
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** How many years ahead `nextRun` looks: past the next 29 February, whatever the year. */
const MAX_YEARS_AHEAD = 9;

const MINUTE_MS = 60_000;

/**
 * Parses a five-field cron expression (minute, hour, day of month, month, day of week) or one of the `@yearly`,
 * `@monthly`, `@weekly`, `@daily`, `@hourly` macros. Fields take `*`, numbers, `a-b` ranges, `/n` steps and
 * comma-separated lists; months and weekdays also take three-letter English names. Throws `CronError` for anything
 * else, or for an expression that can never fire (`0 0 30 2 *`).
 */
export function parseCron(expression: string): Cron {
  const trimmed = expression.trim();
  let source = trimmed;
  if (source.startsWith('@')) {
    const macro = MACROS[source.toLowerCase()];
    if (macro === undefined) throw new CronError(`${source} is not supported; use five fields or one of ${Object.keys(MACROS).join(', ')}`);
    source = macro;
  }
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length !== 5) throw new CronError('a cron expression has five fields: minute, hour, day of month, month and day of week');
  const [minutes, hours, daysOfMonth, months, rawDaysOfWeek] = parts.map((part, i) => parseField(part, FIELDS[i]!));
  const daysOfWeek = new Set([...rawDaysOfWeek!].map((day) => day % 7));
  const cron: Cron = {
    expression: trimmed,
    minutes: minutes!,
    hours: hours!,
    daysOfMonth: daysOfMonth!,
    months: months!,
    daysOfWeek,
    hoursRestricted: !parts[1]!.startsWith('*'),
    daysOfMonthRestricted: !parts[2]!.startsWith('*'),
    daysOfWeekRestricted: !parts[4]!.startsWith('*'),
  };
  // Only a day of month that alone picks the day can rule out every date.
  if (cron.daysOfMonthRestricted && !cron.daysOfWeekRestricted) {
    const possible = [...cron.months].some((month) => [...cron.daysOfMonth].some((day) => day <= MONTH_DAYS[month - 1]!));
    if (!possible) throw new CronError(`${trimmed} would never run: no month it names has that day`);
  }
  return cron;
}

function parseField(text: string, field: Field): Set<number> {
  const values = new Set<number>();
  const fail = (why: string): never => {
    throw new CronError(`bad ${field.name} field "${text}": ${why}`);
  };
  for (const item of text.split(',')) {
    if (item === '') fail('empty list item');
    const [range, stepText, ...extra] = item.split('/');
    if (extra.length > 0) fail('more than one step');
    const step = stepText === undefined ? 1 : number(stepText, fail);
    if (step < 1) fail('a step must be at least 1');
    let start: number;
    let end: number;
    if (range === '*') {
      start = field.min;
      // `*` covers each weekday once.
      end = field.name === 'day of week' ? 6 : field.max;
    } else {
      const [from, to, ...more] = range!.split('-');
      if (more.length > 0) fail('a range has one start and one end');
      start = value(from!, field, fail);
      // `a/n` runs from a to the end of the field.
      end = to !== undefined ? value(to, field, fail) : stepText !== undefined ? field.max : start;
      if (start > end) fail(`the range runs backwards`);
    }
    for (let v = start; v <= end; v += step) values.add(v);
  }
  return values;
}

function value(text: string, field: Field, fail: (why: string) => never): number {
  const named = field.names?.indexOf(text.toLowerCase()) ?? -1;
  const v = named >= 0 ? field.min + named : number(text, fail);
  if (v < field.min || v > field.max) fail(`${v} is outside ${field.min}–${field.max}`);
  return v;
}

function number(text: string, fail: (why: string) => never): number {
  if (!/^\d+$/.test(text)) fail(`"${text}" is not a number${/[LW#?]/i.test(text) ? ' (L, W, # and ? are not supported)' : ''}`);
  return Number(text);
}

/** How a time zone's clocks read: the wall-clock time at an instant, and the instant of a wall-clock time. */
interface WallClock {
  /** The wall-clock time at `t`, to the minute, as a number (its UTC fields are the wall clock's), so wall times can be compared and stepped through. */
  at(t: number): number;
  /** The instant the clocks show `wall`: the first time for one that repeats; for one that is skipped, as far past the jump as it is past the time jumped from. */
  instantOf(wall: number): number;
}

/** The process's own time zone, whatever it is now. */
const LOCAL: WallClock = {
  at(t) {
    const date = new Date(t);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes());
  },
  instantOf(wall) {
    const date = new Date(wall);
    return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes()).getTime();
  },
};

/** Each named zone's clock, kept as its formatter is slow to make. */
const zoneClocks = new Map<string, WallClock>();

/** The clock of a named time zone (`Europe/London`). Throws `CronError` for one that doesn't exist. */
function zoneClock(timeZone: string): WallClock {
  const known = zoneClocks.get(timeZone);
  if (known !== undefined) return known;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  } catch {
    throw new CronError(`${JSON.stringify(timeZone).slice(0, 60)} is not a time zone (one is named like Europe/London)`);
  }
  const at = (t: number) => {
    const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
    for (const { type, value } of format.formatToParts(t)) parts[type] = value;
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  };
  const instantOf = (wall: number) => {
    // By the offset of the day before, which a change of the clocks near `wall` hasn't reached; else by the one after it.
    const dayBefore = wall - 24 * 60 * MINUTE_MS;
    const before = wall - (at(dayBefore) - dayBefore);
    if (at(before) === wall) return before;
    const after = wall - (at(before) - before);
    return at(after) === wall ? after : before;
  };
  const clock = { at, instantOf };
  zoneClocks.set(timeZone, clock);
  return clock;
}

/**
 * The first whole minute strictly after `after` at which `cron` fires, by the clocks of `timeZone` (`Europe/London`),
 * else in local time. When the clocks go forward over a time it would fire, it fires at the first minute after the
 * jump instead. When they go back, a wall-clock time that repeats fires only the first time, unless the hour field is
 * `*` (then both passes are distinct runs). Throws `CronError` for a zone that doesn't exist.
 */
export function nextRun(cron: Cron, after: Date, timeZone?: string): Date {
  const clock = timeZone === undefined ? LOCAL : zoneClock(timeZone);
  let t = Math.floor(after.getTime() / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  const lastYear = new Date(clock.at(after.getTime())).getUTCFullYear() + MAX_YEARS_AHEAD;
  for (;;) {
    // The wall clock's fields, read as UTC's.
    const wall = new Date(clock.at(t));
    const [year, month, day] = [wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate()];
    if (year > lastYear) throw new CronError(`${cron.expression} has no run in the next ${MAX_YEARS_AHEAD} years`);
    if (firesInSkippedTime(cron, t, clock)) return new Date(t);
    if (!cron.months.has(month + 1)) {
      t = clock.instantOf(Date.UTC(year, month + 1, 1));
    } else if (!dayMatches(cron, day, wall.getUTCDay())) {
      t = clock.instantOf(Date.UTC(year, month, day + 1));
    } else if (!cron.hours.has(wall.getUTCHours())) {
      t += (60 - wall.getUTCMinutes()) * MINUTE_MS;
    } else if (!cron.minutes.has(wall.getUTCMinutes()) || (cron.hoursRestricted && isRepeatedWallTime(t, clock))) {
      t += MINUTE_MS;
    } else {
      return new Date(t);
    }
  }
}

function dayMatches(cron: Cron, dayOfMonth: number, dayOfWeek: number): boolean {
  const byMonth = cron.daysOfMonth.has(dayOfMonth);
  const byWeek = cron.daysOfWeek.has(dayOfWeek);
  if (cron.daysOfMonthRestricted && cron.daysOfWeekRestricted) return byMonth || byWeek;
  return byMonth && byWeek;
}

/** Whether the clocks jumped forward just before `t`, over a wall-clock time at which `cron` fires. */
function firesInSkippedTime(cron: Cron, t: number, clock: WallClock): boolean {
  const now = clock.at(t);
  for (let wall = clock.at(t - MINUTE_MS) + MINUTE_MS; wall < now; wall += MINUTE_MS) {
    const skipped = new Date(wall);
    if (
      cron.months.has(skipped.getUTCMonth() + 1) &&
      dayMatches(cron, skipped.getUTCDate(), skipped.getUTCDay()) &&
      cron.hours.has(skipped.getUTCHours()) &&
      cron.minutes.has(skipped.getUTCMinutes())
    ) {
      return true;
    }
  }
  return false;
}

/** Whether the wall-clock time at `t` already happened earlier, before the clocks went back. */
function isRepeatedWallTime(t: number, clock: WallClock): boolean {
  const earlier = t - 3 * 60 * MINUTE_MS;
  const shift = clock.at(earlier) - earlier - (clock.at(t) - t);
  return shift > 0 && clock.at(t - shift) === clock.at(t);
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAYS_PLURAL = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

/** `n` as an English ordinal: 1st, 2nd, 3rd, 11th, 22nd. */
function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

const only = (set: ReadonlySet<number>): number | undefined => (set.size === 1 ? [...set][0] : undefined);
const sameSet = (set: ReadonlySet<number>, values: readonly number[]) => set.size === values.length && values.every((value) => set.has(value));

/**
 * A cron expression in words, as a clock shows it: `Weekdays 09:00`, `Sundays 02:00`, `Every hour`, `Every 15 min`.
 * One it has no words for, or can't read, is the expression itself.
 */
export function cronWords(expression: string): string {
  let cron: Cron;
  try {
    cron = parseCron(expression);
  } catch {
    return expression.trim();
  }
  const fallback = cron.expression;
  if (cron.months.size !== 12) return fallback;
  const everyDay = !cron.daysOfMonthRestricted && !cron.daysOfWeekRestricted;
  const minute = only(cron.minutes);
  // Within the hour.
  if (!cron.hoursRestricted && everyDay) {
    if (cron.minutes.size === 60) return 'Every minute';
    if (minute === 0) return 'Every hour';
    if (minute !== undefined) return `Hourly at :${String(minute).padStart(2, '0')}`;
    const step = [...cron.minutes][1];
    const evenly = step !== undefined && [...cron.minutes].every((value, i) => value === i * step) && 60 % step === 0;
    return evenly && cron.minutes.has(0) ? `Every ${step} min` : fallback;
  }
  const hour = only(cron.hours);
  if (minute === undefined || hour === undefined) return fallback;
  const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  if (everyDay) return `Daily ${time}`;
  if (cron.daysOfMonthRestricted && !cron.daysOfWeekRestricted) {
    const day = only(cron.daysOfMonth);
    return day === undefined ? fallback : `Monthly on the ${ordinal(day)}, ${time}`;
  }
  if (cron.daysOfMonthRestricted) return fallback;
  const days = cron.daysOfWeek;
  if (sameSet(days, [1, 2, 3, 4, 5])) return `Weekdays ${time}`;
  if (sameSet(days, [0, 6])) return `Weekends ${time}`;
  const day = only(days);
  if (day !== undefined) return `${DAYS_PLURAL[day]} ${time}`;
  // Monday first, as a week is read.
  const listed = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((each) => DAY_NAMES[each]);
  return `${listed.join(', ')} ${time}`;
}

const twoDigits = (value: number) => String(value).padStart(2, '0');

/** `at` in local time from `now`: `16:00` today, else `2026-10-31 02:36`. */
export function sinceWords(at: Date, now: Date): string {
  const time = `${twoDigits(at.getHours())}:${twoDigits(at.getMinutes())}`;
  if (at.toDateString() === now.toDateString()) return time;
  return `${at.getFullYear()}-${twoDigits(at.getMonth() + 1)}-${twoDigits(at.getDate())} ${time}`;
}

/** A clock's skips in a row, in words: `skipped ×8 since 16:00 (still working, waiting for you)`. */
export function skipsWords(skips: ClockSkips, now: Date): string {
  const why = skips.reasons.map((reason) => reason.replace(/^it was /, '')).join(', ');
  return `skipped ×${skips.count} since ${sinceWords(new Date(skips.since), now)}${why === '' ? '' : ` (${why})`}`;
}

/**
 * Whether a clock's skips in a row say its agent's turn looks stuck: `STUCK_CLOCK_SKIPS` or more, at least one as it
 * was still working, and the rest as it was still working or waiting for you (a hung turn flickers between the two).
 */
export function looksStuck(skips: ClockSkips | null): boolean {
  if (skips === null || skips.count < STUCK_CLOCK_SKIPS || !skips.reasons.includes(STILL_WORKING)) return false;
  return skips.reasons.every((reason) => reason === STILL_WORKING || reason === WAITING_FOR_YOU);
}

/**
 * What the flag on an agent whose turn looks stuck says: how long it has been mid-turn at least (since the first of the
 * skips), and that its check-ins can't reach it.
 */
export function stuckFlagReason(name: string, skips: ClockSkips, now: Date): string {
  const minutes = Math.max(1, Math.round((now.getTime() - new Date(skips.since).getTime()) / 60_000));
  const hours = Math.floor(minutes / 60);
  const lasted = hours === 0 ? `${minutes}m` : `${hours}h ${minutes % 60}m`;
  return `${name} has been working for at least ${lasted} without a turn ending; its check-ins are being skipped (×${skips.count} since ${sinceWords(new Date(skips.since), now)})`;
}

/** A clock's latest skips in a row as its agent waited for you: how many, and when the first fired. */
export interface WaitingSkips {
  count: number;
  since: string;
}

/** The key a clock keeps once the wait on you it flagged is over, within that run of skips (`clockFlagStep`). */
const WAIT_OVER = 'wait over';

/**
 * What a clock that messages its agent does about its flag on it after a fire (`clockFlagStep`). It takes down the flag
 * it raised in that run of skips, if any, keeps `key` for the run, and then raises a flag, for the reason `why`:
 *
 * - `held`, for the user, as the agent's wait on them holds its check-ins;
 * - `stuck`, as its turn looks stuck over `skips`;
 * - none (null), once the wait it flagged is over.
 */
export type ClockFlagStep =
  | { raise: 'held'; key: string; waiting: WaitingSkips; why: string }
  | { raise: 'stuck'; key: 'stuck'; skips: ClockSkips; why: string }
  | { raise: null; key: typeof WAIT_OVER };

/**
 * The step a clock that messages its agent takes after a fire (`ClockFlagStep`), or null for none: from its skips in a
 * row (`skips`), its latest runs (`runs`, newest first), the latest of its skips as the agent waited for you, however
 * many (`waiting`), and the key it keeps for that run of skips (`kept`).
 *
 * - `STUCK_CLOCK_SKIPS` or more waiting skips, the latest, raise a flag for that wait, once: no check-in reaches the
 *   agent until you answer its question, permission prompt or plan, which a typed check-in must never answer. A stuck
 *   turn's flag before it gives way to it.
 * - Once that wait is over (answered, it works on), its flag goes. Only the skips after it count towards a stuck turn:
 *   one that goes on after your answer has been stuck no longer than that. A new wait raises its own flag.
 * - Otherwise skips that look stuck (`looksStuck`) raise one flag for the run.
 */
export function clockFlagStep(skips: ClockSkips | null, runs: readonly ScheduleRun[], waiting: WaitingSkips | null, kept: string | undefined): ClockFlagStep | null {
  if (skips === null) return null;
  if (waiting !== null && waiting.count >= STUCK_CLOCK_SKIPS) {
    const key = `held:${waiting.since}`;
    return key === kept ? null : { raise: 'held', key, waiting, why: `waiting for you, ${waiting.count} times in a row` };
  }
  if (kept?.startsWith('held:') === true) return { raise: null, key: WAIT_OVER };
  if (kept !== undefined && kept !== WAIT_OVER) return null;
  const counted = kept === WAIT_OVER ? skipsAfterWait(runs) : skips;
  if (!looksStuck(counted)) return null;
  return { raise: 'stuck', key: 'stuck', skips: counted!, why: `${counted!.count} times in a row while it was mid-turn` };
}

/** A clock's latest skips in a row after the last it skipped as its agent waited for you, from its runs, newest first. */
function skipsAfterWait(runs: readonly ScheduleRun[]): ClockSkips | null {
  let count = 0;
  while (count < runs.length && runs[count]!.outcome === 'skipped' && runs[count]!.reason !== WAITING_FOR_YOU) count++;
  if (count === 0) return null;
  const reasons = [...new Set(runs.slice(0, count).map((run) => run.reason ?? ''))];
  return { count, since: runs[count - 1]!.firedAt, reasons };
}

/** What the flag on an agent whose check-ins wait on your answer says: how many were skipped, since when. */
export function heldFlagReason(name: string, waiting: WaitingSkips, now: Date): string {
  return `${name} is waiting for your answer; its check-ins are being skipped until you give one (×${waiting.count} since ${sinceWords(new Date(waiting.since), now)})`;
}

/** How a clock's last run went, for `schedule list`: `last started`, or its skips in a row; undefined before its first. */
export function lastRunWords(status: ClockStatus, now: Date): string | undefined {
  const last = status.runs[0];
  if (last === undefined) return undefined;
  return status.skips === null ? `last ${last.outcome}` : skipsWords(status.skips, now);
}
