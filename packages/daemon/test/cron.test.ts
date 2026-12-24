import { describe, expect, it } from 'vitest';
import { clockFlagStep, CronError, cronWords, heldFlagReason, lastRunWords, looksStuck, nextRun, parseCron, skipsWords, stuckFlagReason } from '../src/cron.ts';
import type { ScheduleRun } from '../src/protocol.ts';
import { pinTimeZone } from './pin-time-zone.ts';

// Local time, in a zone with daylight saving, so the DST cases mean something.
pinTimeZone('Europe/London');

/** Local time: `at(2026, 10, 10, 7, 30)` is 10 Oct 2026 07:30 (months from 1, as people write them). */
const at = (year: number, month: number, day: number, hour = 0, minute = 0, second = 0) =>
  new Date(year, month - 1, day, hour, minute, second);

/** The next `count` fire times after `from`. */
function runs(expression: string, from: Date, count = 3): Date[] {
  const cron = parseCron(expression);
  const times: Date[] = [];
  let after = from;
  for (let i = 0; i < count; i++) times.push((after = nextRun(cron, after)));
  return times;
}

describe('parseCron', () => {
  it('keeps the expression as written, trimmed', () => {
    expect(parseCron('  */5 * * * *  ').expression).toBe('*/5 * * * *');
  });

  it.each([
    ['', 'five fields'],
    ['* * * *', 'five fields'],
    ['* * * * * *', 'five fields'],
    ['60 * * * *', 'minute'],
    ['* 24 * * *', 'hour'],
    ['* * 0 * *', 'day of month'],
    ['* * 32 * *', 'day of month'],
    ['* * * 13 * ', 'month'],
    ['* * * * 8', 'day of week'],
    ['5-1 * * * *', 'minute'],
    ['*/0 * * * *', 'minute'],
    ['a * * * *', 'minute'],
    ['1,,2 * * * *', 'minute'],
    ['* * L * *', 'day of month'],
    ['* * * * 1#2', 'day of week'],
    ['* * ? * *', 'day of month'],
    ['@reboot', '@reboot'],
    ['0 0 30 2 *', 'never'],
    ['0 0 31 4,6,9,11 *', 'never'],
  ])('rejects %j, naming the problem (%s)', (expression, problem) => {
    expect(() => parseCron(expression)).toThrow(CronError);
    expect(() => parseCron(expression)).toThrow(problem);
  });

  it('accepts what standard cron accepts', () => {
    for (const expression of [
      '* * * * *',
      '0 9 * * 1-5',
      '*/15 8-18 * * mon-fri',
      '0 0 1 jan,JUL *',
      '30 2 29 2 *',
      '0 12 * * 7',
      '5,10-20/5,59 * * * *',
      '0 3/6 * * *',
      '@hourly',
      '@daily',
      '@midnight',
      '@weekly',
      '@monthly',
      '@yearly',
      '@annually',
    ]) {
      expect(() => parseCron(expression), expression).not.toThrow();
    }
  });
});

describe('nextRun', () => {
  const from = at(2026, 10, 10, 7, 30, 15); // a Saturday

  it('is the next whole minute that matches, strictly after the time given', () => {
    expect(runs('* * * * *', from)).toEqual([at(2026, 10, 10, 7, 31), at(2026, 10, 10, 7, 32), at(2026, 10, 10, 7, 33)]);
    expect(nextRun(parseCron('31 7 * * *'), at(2026, 10, 10, 7, 31))).toEqual(at(2026, 10, 11, 7, 31));
  });

  it('steps, ranges and lists', () => {
    expect(runs('*/20 * * * *', from)).toEqual([at(2026, 10, 10, 7, 40), at(2026, 10, 10, 8, 0), at(2026, 10, 10, 8, 20)]);
    expect(runs('5,10-20/5,59 * * * *', from, 5)).toEqual([
      at(2026, 10, 10, 7, 59),
      at(2026, 10, 10, 8, 5),
      at(2026, 10, 10, 8, 10),
      at(2026, 10, 10, 8, 15),
      at(2026, 10, 10, 8, 20),
    ]);
    expect(runs('0 3/6 * * *', from)).toEqual([at(2026, 10, 10, 9, 0), at(2026, 10, 10, 15, 0), at(2026, 10, 10, 21, 0)]);
  });

  it('weekdays, by number or name, with 0 and 7 both Sunday', () => {
    expect(runs('0 9 * * 1-5', from)).toEqual([at(2026, 10, 12, 9), at(2026, 10, 13, 9), at(2026, 10, 14, 9)]);
    expect(runs('0 9 * * MON-fri', from)).toEqual(runs('0 9 * * 1-5', from));
    expect(runs('0 12 * * 7', from, 2)).toEqual([at(2026, 10, 11, 12), at(2026, 10, 18, 12)]);
    expect(runs('0 12 * * 0', from, 2)).toEqual(runs('0 12 * * 7', from, 2));
    expect(runs('0 12 * * 5-7', from, 3)).toEqual([at(2026, 10, 10, 12), at(2026, 10, 11, 12), at(2026, 10, 16, 12)]);
  });

  it('months by number or name, crossing into the next year', () => {
    expect(runs('0 0 1 jan,jul *', from)).toEqual([at(2027, 1, 1), at(2027, 7, 1), at(2028, 1, 1)]);
  });

  it('skips months too short for the day, and finds 29 February in the next leap year', () => {
    expect(runs('0 6 31 * *', from)).toEqual([at(2026, 10, 31, 6), at(2026, 12, 31, 6), at(2027, 1, 31, 6)]);
    expect(runs('30 2 29 2 *', from, 2)).toEqual([at(2028, 2, 29, 2, 30), at(2032, 2, 29, 2, 30)]);
  });

  it('fires on either the day of month or the day of week when both are restricted, as cron does', () => {
    // The 13th, or any Friday.
    expect(runs('0 0 13 * 5', from)).toEqual([at(2026, 10, 13), at(2026, 10, 16), at(2026, 10, 23)]);
    // A starred day of month leaves only the weekday.
    expect(runs('0 0 */1 * 5', from, 2)).toEqual([at(2026, 10, 16), at(2026, 10, 23)]);
  });

  it('macros', () => {
    expect(nextRun(parseCron('@hourly'), from)).toEqual(at(2026, 10, 10, 8));
    expect(nextRun(parseCron('@daily'), from)).toEqual(at(2026, 10, 11));
    expect(nextRun(parseCron('@weekly'), from)).toEqual(at(2026, 10, 11));
    expect(nextRun(parseCron('@monthly'), from)).toEqual(at(2026, 11, 1));
    expect(nextRun(parseCron('@yearly'), from)).toEqual(at(2027, 1, 1));
  });

  it('fires once at the next time that exists when the clocks go forward over it', () => {
    // 29 March 2026: 01:00 GMT jumps to 02:00 BST, so 01:30 never happens that day.
    expect(runs('30 1 * * *', at(2026, 3, 28, 12), 3)).toEqual([at(2026, 3, 29, 2), at(2026, 3, 30, 1, 30), at(2026, 3, 31, 1, 30)]);
    expect(runs('0 9 * * *', at(2026, 3, 28, 12), 2)).toEqual([at(2026, 3, 29, 9), at(2026, 3, 30, 9)]);
  });

  it('fires once when the clocks go back over it', () => {
    // 25 October 2026: 02:00 BST falls back to 01:00 GMT, so 01:30 happens twice.
    const [first, second] = runs('30 1 * * *', at(2026, 10, 25, 0), 2);
    expect(first!.getTime()).toBe(Date.UTC(2026, 9, 25, 0, 30));
    expect(second).toEqual(at(2026, 10, 26, 1, 30));
    // A schedule with no fixed hour fires through both passes of the hour, as cron does.
    const minutes = runs('* * * * *', at(2026, 10, 25, 0, 58), 125);
    expect(minutes.at(-1)!.getTime() - minutes[0]!.getTime()).toBe(124 * 60_000);
    expect(runs('30 * * * *', at(2026, 10, 25, 0, 45), 3).map((date) => date.getTime())).toEqual([
      Date.UTC(2026, 9, 25, 0, 30),
      Date.UTC(2026, 9, 25, 1, 30),
      Date.UTC(2026, 9, 25, 2, 30),
    ]);
  });
});

describe('nextRun in a named time zone', () => {
  const iso = (expression: string, zone: string, from: string, count = 2) => {
    const cron = parseCron(expression);
    const times: string[] = [];
    let after = new Date(from);
    for (let i = 0; i < count; i++) times.push((after = nextRun(cron, after, zone)).toISOString().slice(0, 16));
    return times;
  };

  it("reads the expression by that zone's clocks, not the machine's", () => {
    // Friday evening in London: Monday 09:00 in New York is 14:00 there.
    expect(iso('0 9 * * 1-5', 'America/New_York', '2026-12-04T18:00:00Z')).toEqual(['2026-12-07T14:00', '2026-12-08T14:00']);
    // Already Tuesday in Tokyo.
    expect(iso('0 0 * * 2', 'Asia/Tokyo', '2026-12-07T14:59:00Z', 1)).toEqual(['2026-12-07T15:00']);
    expect(iso('30 9 1 1 *', 'Asia/Kolkata', '2026-12-07T00:00:00Z', 1)).toEqual(['2027-01-01T04:00']);
  });

  it.each([
    '30 1 * * *',
    '0 9 * * 1-5',
    '*/20 * * * *',
    '15 1,2 * * *',
    '0 0 1 * *',
    '0 12 29 2 *',
  ])('fires %j as local time does in the same zone, over both changes of the clocks', (expression) => {
    const cron = parseCron(expression);
    for (const start of [Date.UTC(2026, 2, 28, 22), Date.UTC(2026, 9, 24, 22)]) {
      let after = new Date(start);
      for (let i = 0; i < 100; i++) {
        const next = nextRun(cron, after, 'Europe/London');
        expect(next).toEqual(nextRun(cron, after));
        after = next;
      }
    }
  });

  it('fires at the first minute of a day whose midnight the clocks skip', () => {
    // Santiago, 6 September 2026: 00:00 jumps to 01:00, which is 04:00 UTC.
    expect(iso('0 0 * * *', 'America/Santiago', '2026-09-05T12:00:00Z')).toEqual(['2026-09-06T04:00', '2026-09-07T03:00']);
    expect(iso('0 9 * * 0', 'America/Santiago', '2026-09-05T12:00:00Z', 1)).toEqual(['2026-09-06T12:00']);
  });

  it('refuses a zone that does not exist', () => {
    expect(() => nextRun(parseCron('@daily'), new Date(), 'Europe/Londres')).toThrow(CronError);
    expect(() => nextRun(parseCron('@daily'), new Date(), 'Europe/Londres')).toThrow('"Europe/Londres" is not a time zone');
  });
});

describe('cronWords', () => {
  it.each([
    ['0 9 * * 1-5', 'Weekdays 09:00'],
    ['0 9 * * mon-fri', 'Weekdays 09:00'],
    ['0 2 * * 0', 'Sundays 02:00'],
    ['0 2 * * 7', 'Sundays 02:00'],
    ['30 18 * * 1,3', 'Mon, Wed 18:30'],
    ['0 10 * * 6,0', 'Weekends 10:00'],
    ['0 9 * * *', 'Daily 09:00'],
    ['@daily', 'Daily 00:00'],
    ['@weekly', 'Sundays 00:00'],
    ['0 * * * *', 'Every hour'],
    ['@hourly', 'Every hour'],
    ['15 * * * *', 'Hourly at :15'],
    ['*/15 * * * *', 'Every 15 min'],
    ['* * * * *', 'Every minute'],
    ['0 9 1 * *', 'Monthly on the 1st, 09:00'],
    ['0 9 22 * *', 'Monthly on the 22nd, 09:00'],
  ])('says %s as "%s"', (expression, words) => {
    expect(cronWords(expression)).toBe(words);
  });

  it('says what it has no words for, or cannot read, as the expression itself', () => {
    expect(cronWords('0 9,17 * * *')).toBe('0 9,17 * * *');
    expect(cronWords('0 9 * 1 *')).toBe('0 9 * 1 *');
    expect(cronWords('@yearly')).toBe('@yearly');
    expect(cronWords(' 61 * * * * ')).toBe('61 * * * *');
  });
});

describe('skipsWords', () => {
  const now = at(2026, 11, 1, 19, 37);

  it('says how many skips in a row, since when and why', () => {
    expect(skipsWords({ count: 8, since: at(2026, 11, 1, 16, 0).toISOString(), reasons: ['it was still working'] }, now)).toBe('skipped ×8 since 16:00 (still working)');
    expect(skipsWords({ count: 1, since: at(2026, 11, 1, 9, 5).toISOString(), reasons: ['its last run is still going'] }, now)).toBe('skipped ×1 since 09:05 (its last run is still going)');
  });

  it('gives the day too, for a run of skips that began before today', () => {
    expect(skipsWords({ count: 50, since: at(2026, 10, 31, 2, 36).toISOString(), reasons: ['it was waiting for you'] }, now)).toBe('skipped ×50 since 2026-10-31 02:36 (waiting for you)');
  });

  it('gives each reason once, the latest first', () => {
    const skips = { count: 8, since: at(2026, 11, 1, 16, 0).toISOString(), reasons: ['it was waiting for you', 'it was still working'] };
    expect(skipsWords(skips, now)).toBe('skipped ×8 since 16:00 (waiting for you, still working)');
  });
});

describe('looksStuck', () => {
  const since = at(2026, 11, 1, 16, 0).toISOString();

  it('takes three or more skips, one at least as it was still working and the rest as it was still working or waiting for you', () => {
    expect(looksStuck(null)).toBe(false);
    expect(looksStuck({ count: 2, since, reasons: ['it was still working'] })).toBe(false);
    expect(looksStuck({ count: 3, since, reasons: ['it was still working'] })).toBe(true);
    expect(looksStuck({ count: 8, since, reasons: ['it was waiting for you', 'it was still working'] })).toBe(true);
    expect(looksStuck({ count: 8, since, reasons: ['it was waiting for you'] })).toBe(false);
    expect(looksStuck({ count: 8, since, reasons: ['it was still working', 'it was rate-limited'] })).toBe(false);
    expect(looksStuck({ count: 8, since, reasons: ['you were typing in its terminal', 'it was still working'] })).toBe(false);
  });
});

describe('stuckFlagReason', () => {
  it('says how long the agent has been mid-turn, at least, and that its check-ins are skipped', () => {
    const skips = { count: 3, since: at(2026, 11, 1, 16, 0).toISOString(), reasons: ['it was still working'] };
    expect(stuckFlagReason('Planner', skips, at(2026, 11, 1, 17, 30))).toBe(
      'Planner has been working for at least 1h 30m without a turn ending; its check-ins are being skipped (×3 since 16:00)',
    );
    expect(stuckFlagReason('Planner', skips, at(2026, 11, 1, 16, 2))).toBe(
      'Planner has been working for at least 2m without a turn ending; its check-ins are being skipped (×3 since 16:00)',
    );
  });
});

describe('clockFlagStep', () => {
  /** A run, as a clock's history lists it, newest first: fired at `minute` past 16:00. */
  const run = (minute: number, outcome: ScheduleRun['outcome'], reason: string | null = null): ScheduleRun => {
    const firedAt = at(2026, 11, 1, 16, minute).toISOString();
    return { dueAt: firedAt, firedAt, outcome, reason };
  };
  const waiting = (minute: number) => run(minute, 'skipped', 'it was waiting for you');
  const working = (minute: number) => run(minute, 'skipped', 'it was still working');
  const since = (minute: number) => at(2026, 11, 1, 16, minute).toISOString();
  /** The skips in a row of `runs`, newest first, as the clock's status gives them. */
  const skipsOf = (runs: ScheduleRun[]) => {
    const count = runs.findIndex((one) => one.outcome !== 'skipped');
    const kept = count === -1 ? runs : runs.slice(0, count);
    return kept.length === 0 ? null : { count: kept.length, since: kept.at(-1)!.firedAt, reasons: [...new Set(kept.map((one) => one.reason!))] };
  };
  const step = (runs: ScheduleRun[], waits: { count: number; since: string } | null, kept?: string) => clockFlagStep(skipsOf(runs), runs, waits, kept);

  it('raises a flag for a wait on you once it has held three check-ins in a row, and once only for that wait', () => {
    expect(step([run(0, 'started')], null)).toBeNull();
    expect(step([waiting(2), waiting(1), run(0, 'started')], { count: 2, since: since(1) })).toBeNull();
    const held = step([waiting(3), waiting(2), waiting(1), run(0, 'started')], { count: 3, since: since(1) });
    expect(held).toEqual({ raise: 'held', key: `held:${since(1)}`, waiting: { count: 3, since: since(1) }, why: 'waiting for you, 3 times in a row' });
    expect(step([waiting(4), waiting(3), waiting(2), waiting(1)], { count: 4, since: since(1) }, `held:${since(1)}`)).toBeNull();
  });

  it('keeps to one flag past the runs a status lists, counting the wait from what it is given', () => {
    // A status lists 20 runs; a wait of 30 keeps the same start, so the same key, and raises nothing new.
    const listed = Array.from({ length: 20 }, (_, n) => waiting(30 - n));
    expect(step(listed, { count: 30, since: since(1) }, `held:${since(1)}`)).toBeNull();
  });

  it("gives a stuck turn's flag way to the wait on you after it, in the same run of skips", () => {
    const stuck = step([working(3), working(2), working(1)], null);
    expect(stuck).toMatchObject({ raise: 'stuck', key: 'stuck', why: '3 times in a row while it was mid-turn' });
    const runs = [waiting(6), waiting(5), waiting(4), working(3), working(2), working(1)];
    expect(step(runs, { count: 3, since: since(4) }, 'stuck')).toMatchObject({ raise: 'held', key: `held:${since(4)}` });
  });

  it('takes the flag down once the wait is over, and counts only the skips after it towards a stuck turn', () => {
    const answered = [working(4), waiting(3), waiting(2), waiting(1)];
    expect(step(answered, null, `held:${since(1)}`)).toEqual({ raise: null, key: 'wait over' });
    // Working on after your answer isn't stuck for the whole wait: two skips after it aren't enough.
    expect(step([working(5), ...answered], null, 'wait over')).toBeNull();
    const hung = step([working(6), working(5), ...answered], null, 'wait over');
    expect(hung).toMatchObject({ raise: 'stuck', skips: { count: 3, since: since(4), reasons: ['it was still working'] } });
    // A stuck flag raised once in the run is not raised again; a new wait raises its own.
    expect(step([working(7), working(6), working(5), ...answered], null, 'stuck')).toBeNull();
    const again = [waiting(9), waiting(8), waiting(7), working(6), working(5), ...answered];
    expect(step(again, { count: 3, since: since(7) }, 'stuck')).toMatchObject({ raise: 'held', key: `held:${since(7)}` });
  });

  it('takes a run that went on as it waited for a stuck one only with a turn still going in it, as before', () => {
    expect(step([waiting(3), waiting(2), working(1)], { count: 2, since: since(2) })).toMatchObject({ raise: 'stuck' });
    expect(step([waiting(3), run(2, 'skipped', 'you were typing in its terminal'), waiting(1)], { count: 1, since: since(3) })).toBeNull();
  });
});

describe('heldFlagReason', () => {
  it('says the agent waits for your answer, and that its check-ins are skipped until you give one', () => {
    const held = { count: 3, since: at(2026, 11, 1, 16, 0).toISOString() };
    expect(heldFlagReason('Planner', held, at(2026, 11, 1, 17, 30))).toBe(
      'Planner is waiting for your answer; its check-ins are being skipped until you give one (×3 since 16:00)',
    );
  });
});

describe('lastRunWords', () => {
  const now = at(2026, 11, 1, 19, 37);
  const run = (outcome: 'started' | 'skipped', reason: string | null = null) => ({ id: 1, dueAt: '', firedAt: '', outcome, reason, sessionId: null, agentName: null, finishedAt: null, result: null, awaitsTurn: false, flag: null });

  it("says how its last run went, and a run of skips as how many since when", () => {
    expect(lastRunWords({ id: 'c', nextRunAt: null, changes: [], runs: [], skips: null }, now)).toBeUndefined();
    expect(lastRunWords({ id: 'c', nextRunAt: null, changes: [], runs: [run('started')], skips: null }, now)).toBe('last started');
    const skips = { count: 8, since: at(2026, 11, 1, 16, 0).toISOString(), reasons: ['it was still working'] };
    expect(lastRunWords({ id: 'c', nextRunAt: null, changes: [], runs: [run('skipped', skips.reasons[0])], skips }, now)).toBe('skipped ×8 since 16:00 (still working)');
  });
});
