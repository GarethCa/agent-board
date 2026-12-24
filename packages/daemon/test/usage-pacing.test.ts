import { describe, expect, it, vi } from 'vitest';
import type { Harness, HarnessUsage, IntakeNode, UsagePacingSettings, UsageReading } from '../src/protocol.ts';
import { countedWeek, createUsagePacing, flowHarnesses, usagePause } from '../src/usage-pacing.ts';
import { createFakeClock } from './fake-clock.ts';

const START = new Date('2026-12-01T15:00:00Z');
const NOW = START.getTime();
const RESET = '2026-12-01T17:40:00.000Z';
const WEEK_RESET = '2026-12-04T09:00:00.000Z';

const usage = (used: { fiveHour?: number; week?: number }, fields: Partial<HarnessUsage> & { resets?: boolean } = {}): HarnessUsage => {
  const { resets = true, ...rest } = fields;
  const window = (minutes: number, percent: number | undefined, resetsAt: string) =>
    percent === undefined ? [] : [{ minutes, usedPercent: percent, remainingPercent: 100 - percent, resetsAt: resets ? resetsAt : null }];
  return { harness: 'claude', windows: [...window(300, used.fiveHour, RESET), ...window(10_080, used.week, WEEK_RESET)], readAt: START.toISOString(), stale: false, ...rest };
};
const reading = (...latest: HarnessUsage[]): UsageReading => ({ harnesses: [], latest, fiveHour: null, sevenDay: null, readAt: null, stale: true });
const levels = (fields: Partial<UsagePacingSettings> = {}): UsagePacingSettings => ({ fiveHour: 90, week: null, boards: {}, ...fields });

describe('whether new work is held for usage', () => {
  const pause = (pacing: UsagePacingSettings, read: UsageReading, { board = 'brd_a', harnesses = ['claude'] as Harness[], now = NOW } = {}) => usagePause(pacing, board, harnesses, read, now);

  it('holds from the level on, until the window resets', () => {
    expect(pause(levels(), reading(usage({ fiveHour: 89.9 })))).toBeNull();
    expect(pause(levels(), reading(usage({ fiveHour: 90 })))).toEqual({ resumesAt: RESET });
    expect(pause(levels(), reading(usage({ fiveHour: 100 })), { now: Date.parse(RESET) })).toBeNull();
  });

  it('holds nothing with no level, no reading, or no such window in it', () => {
    expect(pause(levels({ fiveHour: null }), reading(usage({ fiveHour: 100, week: 100 })))).toBeNull();
    expect(pause(levels(), reading())).toBeNull();
    expect(pause(levels(), reading(usage({ week: 100 })))).toBeNull();
  });

  const OLD = new Date(NOW - 16 * 60_000).toISOString();

  it('holds on an old reading until its reset, but not on a stale one that never said when', () => {
    expect(pause(levels(), reading(usage({ fiveHour: 95 }, { stale: true })))).toEqual({ resumesAt: RESET });
    expect(pause(levels(), reading(usage({ fiveHour: 95 }, { resets: false })))).toEqual({ resumesAt: null });
    expect(pause(levels(), reading(usage({ fiveHour: 95 }, { resets: false, readAt: OLD })))).toBeNull();
  });

  it('holds on a stale week over its level until a newer reading is under it, or the week resets', () => {
    const week = levels({ fiveHour: null, week: 80 });
    const days = (count: number) => START.getTime() + count * 24 * 60 * 60_000;
    const over = reading(usage({ week: 85 }, { stale: true }));
    expect(pause(week, over, { now: days(2) })).toEqual({ resumesAt: WEEK_RESET });
    expect(pause(week, reading(usage({ week: 79 })), { now: days(2) })).toBeNull();
    expect(pause(week, over, { now: Date.parse(WEEK_RESET) - 1 })).toEqual({ resumesAt: WEEK_RESET });
    expect(pause(week, over, { now: Date.parse(WEEK_RESET) })).toBeNull();
  });

  it('holds by a window Codex gives a minute short', () => {
    const codex = usage({ fiveHour: 95 }, { harness: 'codex' });
    const short = reading({ ...codex, windows: codex.windows.map((window) => ({ ...window, minutes: 299 })) });
    expect(pause(levels(), short, { harnesses: ['codex'] })).toEqual({ resumesAt: RESET });
  });

  it('resumes at the later reset when both windows are at their levels', () => {
    expect(pause(levels({ week: 80 }), reading(usage({ fiveHour: 95, week: 85 })))).toEqual({ resumesAt: WEEK_RESET });
    expect(pause(levels({ week: 80 }), reading(usage({ fiveHour: 95, week: 70 })))).toEqual({ resumesAt: RESET });
  });

  it('goes by a board’s own levels in place of everyone’s, off too', () => {
    const pacing = levels({ boards: { brd_b: { fiveHour: null, week: null }, brd_c: { fiveHour: 50, week: null } } });
    const read = reading(usage({ fiveHour: 92 }));
    expect(pause(pacing, read)).not.toBeNull();
    expect(pause(pacing, read, { board: 'brd_b' })).toBeNull();
    expect(pause(pacing, reading(usage({ fiveHour: 60 })), { board: 'brd_c' })).toEqual({ resumesAt: RESET });
  });

  it('goes by the usage of the harness the work runs on', () => {
    const read = reading(usage({ fiveHour: 95 }), usage({ fiveHour: 10 }, { harness: 'codex' }));
    expect(pause(levels(), read, { harnesses: ['codex'] })).toBeNull();
    expect(pause(levels(), read)).not.toBeNull();
  });

  it('holds work on several harnesses while any one is past its level, to the last reset, and work on none never', () => {
    const codex = usage({ week: 95 }, { harness: 'codex' });
    const both: Harness[] = ['claude', 'codex'];
    expect(pause(levels({ week: 90 }), reading(usage({ fiveHour: 95 }), codex), { harnesses: both })).toEqual({ resumesAt: WEEK_RESET });
    expect(pause(levels(), reading(usage({ fiveHour: 95 }), codex), { harnesses: both })).toEqual({ resumesAt: RESET });
    expect(pause(levels(), reading(usage({ fiveHour: 95 })), { harnesses: [] })).toBeNull();
  });
});

describe('the week the weekly hold goes by', () => {
  const FIVE_HOUR_RESET = Date.parse(RESET);

  it('counts however old its reading, and past the 5-hour reset, until the week resets', () => {
    const old = reading(usage({ fiveHour: 20, week: 92 }, { stale: true }));
    expect(countedWeek(old, NOW)).toBe(92);
    expect(countedWeek(old, FIVE_HOUR_RESET + 1)).toBe(92);
    expect(countedWeek(old, Date.parse(WEEK_RESET) - 1)).toBe(92);
    expect(countedWeek(old, Date.parse(WEEK_RESET))).toBeNull();
  });

  it('is Claude’s alone, and none with no reading, or a stale one that never said when it resets', () => {
    expect(countedWeek(reading(), NOW)).toBeNull();
    expect(countedWeek(reading(usage({ week: 92 }, { harness: 'codex' })), NOW)).toBeNull();
    expect(countedWeek(reading(usage({ week: 92 }, { resets: false })), NOW)).toBe(92);
    // By its own age: not the reading's, nor whether the 5-hour window has reset.
    expect(countedWeek(reading(usage({ week: 92 }, { resets: false, stale: true })), NOW)).toBe(92);
    expect(countedWeek(reading(usage({ week: 92 }, { resets: false })), NOW + 16 * 60_000)).toBeNull();
    const [week] = usage({ week: 92 }, { resets: false }).windows;
    expect(countedWeek(reading(usage({}, { windows: [{ ...week!, readAt: new Date(NOW - 16 * 60_000).toISOString() }] })), NOW)).toBeNull();
  });
});

describe('the harnesses a flow uses', () => {
  const huddle = (prefab?: string): IntakeNode => ({ id: 'huddle', kind: 'outcome', name: 'Huddle', outcome: 'huddle', config: prefab === undefined ? {} : { prefab } });
  const queue: IntakeNode = { id: 'queue', kind: 'outcome', name: 'Queue', outcome: 'queue', config: {} };
  const quickAgent: IntakeNode = { id: 'ask', kind: 'quickAgent', name: 'Bug?', config: {}, next: { yes: 'queue', no: 'queue', unsure: 'queue' } };
  const prefab = (name: string, ...harnesses: Harness[]) => ({ name, members: harnesses.map((harness) => ({ harness })) });
  const prefabs = [prefab('Huddle', 'claude'), prefab('Codex pair', 'codex', 'codex')];

  it('is Claude for a quick agent, and each member’s for a huddle’s prefab, the built-in huddle with none named', () => {
    expect(flowHarnesses({ nodes: [quickAgent, queue] }, prefabs)).toEqual(['claude']);
    expect(flowHarnesses({ nodes: [huddle()] }, prefabs)).toEqual(['claude']);
    expect(flowHarnesses({ nodes: [huddle(' codex PAIR ')] }, prefabs)).toEqual(['codex']);
    expect(flowHarnesses({ nodes: [quickAgent, huddle('Codex pair')] }, prefabs)).toEqual(['claude', 'codex']);
  });

  it('is none for a flow that only fills queues, or whose prefab is gone', () => {
    expect(flowHarnesses({ nodes: [queue] }, prefabs)).toEqual([]);
    expect(flowHarnesses({ nodes: [huddle('Gone')] }, prefabs)).toEqual([]);
  });
});

describe('what the daemon holds', () => {
  function setup(read: UsageReading) {
    const clock = createFakeClock(START);
    const state = { read, levels: levels() };
    const pacing = createUsagePacing({ levels: () => state.levels, reading: () => state.read, clock });
    const started = vi.fn();
    const start = () => {
      if (!pacing.holds({ boardId: 'brd_a', harnesses: ['claude'], key: 'queue', again: start })) started(clock.now());
    };
    return { clock, state, pacing, started, start };
  }

  it('starts it once, as its window resets', () => {
    const { clock, started, start } = setup(reading(usage({ fiveHour: 95 })));
    start();
    start();
    clock.advanceTo(new Date(Date.parse(RESET) - 1));
    expect(started).not.toHaveBeenCalled();
    clock.advanceTo(new Date(RESET));
    expect(started.mock.calls).toEqual([[Date.parse(RESET)]]);
    expect(clock.pending()).toBe(0);
  });

  it('starts it as the usage or the levels let it', () => {
    const lower = setup(reading(usage({ fiveHour: 95 })));
    lower.start();
    lower.state.read = reading(usage({ fiveHour: 3 }));
    lower.pacing.changed();
    expect(lower.started).toHaveBeenCalledOnce();

    const off = setup(reading(usage({ fiveHour: 95 })));
    off.start();
    off.pacing.changed();
    expect(off.started).not.toHaveBeenCalled();
    off.state.levels = levels({ fiveHour: null });
    off.pacing.changed();
    expect(off.started).toHaveBeenCalledOnce();
  });

  it('sets no timer for work it lets start, and none is left once stopped', () => {
    const { clock, started, start } = setup(reading());
    start();
    expect(started).toHaveBeenCalledOnce();
    expect(clock.pending()).toBe(0);
    const held = setup(reading(usage({ fiveHour: 95 })));
    held.start();
    held.pacing.stop();
    expect(held.clock.pending()).toBe(0);
  });
});
