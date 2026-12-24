import { describe, expect, it } from 'vitest';
import type { HarnessUsage, UsageReading } from '@agent-board/daemon/protocol';
import { usageIslandText, usageMeters, usagePillLabel } from './usage-view';

const NOW = Date.parse('2026-10-28T10:00:00Z');
const when = (iso: string) => iso.slice(11, 16);

const FIVE = { minutes: 300, usedPercent: 72.4, remainingPercent: 27.6, resetsAt: '2026-10-28T14:00:00.000Z' };
const WEEK = { minutes: 10080, usedPercent: 41, remainingPercent: 59, resetsAt: null };
const claude = (fresh: Partial<HarnessUsage> = {}): HarnessUsage => ({ harness: 'claude', windows: [FIVE, WEEK], readAt: '2026-10-28T09:59:00.000Z', stale: false, ...fresh });
const codex = (fresh: Partial<HarnessUsage> = {}): HarnessUsage => ({
  harness: 'codex',
  windows: [{ minutes: 43200, usedPercent: 1, remainingPercent: 99, resetsAt: '2026-10-28T16:00:00.000Z' }],
  readAt: '2026-10-28T09:56:00.000Z',
  stale: false,
  ...fresh,
});
const meters = (...harnesses: HarnessUsage[]) => usageMeters({ harnesses, latest: harnesses, fiveHour: null, sevenDay: null, readAt: null, stale: true } satisfies UsageReading, NOW, when);
const meter = (fresh: Partial<HarnessUsage> = {}) => meters(claude(fresh))[0]!;

describe('the usage pill', () => {
  it('shows nothing before any reading', () => {
    expect(meters()).toEqual([]);
    expect(meters(claude({ windows: [] }))).toEqual([]);
  });

  it('shows each window the reading has, what is left and when it resets, and how old it is', () => {
    expect(meter()).toEqual({
      harness: 'claude',
      windows: [
        { short: '5h', label: '5-hour window', name: '5-hour', figure: '5h', used: 72, left: 28, resets: 'resets 14:00', refills: 'refills 14:00', fullUntil: '', hot: false, full: false, lesser: false, hottest: false },
        { short: '7d', label: '7-day window', name: 'Weekly', figure: 'wk', used: 41, left: 59, resets: '', refills: '', fullUntil: '', hot: false, full: false, lesser: true, hottest: false },
      ],
      stale: false,
      hot: false,
      full: false,
      fresh: 'Read 1 min ago',
    });
  });

  it('draws attention at 80% of either window, unless the reading is stale', () => {
    expect(meter({ windows: [FIVE, { ...WEEK, usedPercent: 80 }] }).hot).toBe(true);
    expect(meter({ windows: [FIVE, { ...WEEK, usedPercent: 80 }], stale: true }).hot).toBe(false);
  });

  it('marks the window that is nearly full, not the others', () => {
    expect(meter({ windows: [FIVE, { ...WEEK, usedPercent: 79.6 }] }).windows).toMatchObject([{ hot: false, lesser: true }, { hot: true, full: false, lesser: false }]);
  });

  it('says a full window is full and when it resets, in place of its percentage', () => {
    const full = { windows: [{ ...FIVE, usedPercent: 100, remainingPercent: 0 }, WEEK] };
    expect(meter(full)).toMatchObject({ full: true, windows: [{ full: true, fullUntil: '14:00' }, { full: false, fullUntil: '' }] });
    expect(usageIslandText(meter(full))).toBe('5h full, resets 14:00 · wk 41%');
    expect(usagePillLabel([meter(full)])).toBe('Plan usage: 5-hour window full, resets 14:00, 7-day window 41%');
    expect(usageIslandText(meter({ windows: [{ ...WEEK, usedPercent: 100 }] }))).toBe('wk full');
  });

  it('stays full until it resets however old the reading, as agents at their limit send no newer one', () => {
    const full = meter({ windows: [{ ...FIVE, usedPercent: 100 }, WEEK], readAt: '2026-10-28T09:40:00.000Z', stale: true });
    expect(full).toMatchObject({ stale: true, hot: true, full: true, windows: [{ full: true, hot: true, hottest: true }, { full: false, hot: false }] });
    expect(usageIslandText(full)).toBe('5h full, resets 14:00 · wk 41%');
  });

  it('is not full by a stale reading once its reset has passed, or with none given, or just short of it', () => {
    expect(usageIslandText(meter({ windows: [{ ...FIVE, usedPercent: 100, resetsAt: '2026-10-28T10:00:00.000Z' }], stale: true }))).toBe('5h 100%');
    expect(usageIslandText(meter({ windows: [{ ...WEEK, usedPercent: 100 }], stale: true }))).toBe('wk 100%');
    expect(usageIslandText(meter({ windows: [{ ...FIVE, usedPercent: 99.2 }] }))).toBe('5h 99%');
  });

  it('gives the later reset of two full windows, as both have to', () => {
    const week = { ...WEEK, usedPercent: 100, resetsAt: '2026-10-30T09:00:00.000Z' };
    expect(usageIslandText(meter({ windows: [{ ...FIVE, usedPercent: 100 }, week] }))).toBe('5h full · wk full, resets 09:00');
  });

  it('goes stale by the clock too, before the daemon says so', () => {
    expect(meter({ readAt: '2026-10-28T09:40:00.000Z' })).toMatchObject({ stale: true, hot: false, fresh: 'Stale: last read 20 min ago. Updates when an agent runs.' });
  });

  it('says how old a window is that the newest reading left out', () => {
    const windows = [FIVE, { ...WEEK, readAt: '2026-10-28T07:55:00.000Z' }];
    expect(meter({ windows }).fresh).toBe('Read 1 min ago, Weekly 2 h 5 min ago');
    expect(meter({ windows, stale: true }).fresh).toBe('Stale: last read 1 min ago, Weekly 2 h 5 min ago. Updates when an agent runs.');
  });

  it('says a stale reading is stale, and how old', () => {
    expect(meter({ readAt: '2026-10-28T09:08:00.000Z', stale: true })).toMatchObject({
      stale: true,
      fresh: 'Stale: last read 52 min ago. Updates when an agent runs.',
    });
    expect(meter({ readAt: '2026-10-28T07:55:00.000Z', stale: true }).fresh).toMatch(/last read 2 h 5 min ago/);
  });
});

describe('when a window resets', () => {
  const now = new Date(2026, 9, 28, 10, 0);
  const resets = (at: Date, minutes: number) =>
    usageMeters(
      { harnesses: [codex({ windows: [{ minutes, usedPercent: 1, remainingPercent: 99, resetsAt: at.toISOString() }] })], latest: [], fiveHour: null, sevenDay: null, readAt: null, stale: true },
      now.getTime(),
    )[0]!.windows[0]!;

  it('is a date when it is over a week off, as a weekday alone would read as this week', () => {
    const { resets: pill, refills } = resets(new Date(2026, 10, 19, 14, 0), 43_200);
    expect(pill).toMatch(/^resets 19 Nov /);
    expect(refills).toMatch(/^refills 19 Nov /);
  });

  it('is a weekday within the week', () => {
    expect(resets(new Date(2026, 9, 31, 14, 0), 10_080).resets).toMatch(/^resets Sat /);
  });
});

describe('the usage of Claude and Codex together', () => {
  it('is a meter each, by name, with its own windows and age', () => {
    expect(meters(claude(), codex())).toMatchObject([
      { name: 'Claude', windows: [{ short: '5h' }, { short: '7d' }], fresh: 'Read 1 min ago' },
      { name: 'Codex', windows: [{ short: '30d', label: '30-day window', name: '30-day', figure: '30d', used: 1, left: 99, refills: 'refills 16:00' }], fresh: 'Read 4 min ago' },
    ]);
    expect(meters(claude(), codex()).map(usageIslandText)).toEqual(['Claude 5h 72% · wk 41%', 'Codex 30d 1%']);
  });

  it('has one go stale without the other, and says whose agent updates it', () => {
    const both = meters(claude(), codex({ stale: true, readAt: '2026-10-28T09:40:00.000Z' }));
    expect(both).toMatchObject([{ stale: false }, { stale: true, fresh: 'Stale: last read 20 min ago. Updates when a Codex agent runs.' }]);
    expect(usagePillLabel(both)).toBe('Plan usage: Claude 5-hour window 72%, 7-day window 41%; Codex 30-day window 1%, stale');
  });

  it('picks the fullest of every nearly full window, the one a narrow board still shows', () => {
    const month = { minutes: 43200, usedPercent: 100, remainingPercent: 0, resetsAt: null };
    const hottest = (...harnesses: HarnessUsage[]) => meters(...harnesses).map(({ windows }) => windows.map((window) => window.hottest));
    const at = (usedPercent: number) => claude({ windows: [{ ...FIVE, usedPercent }, WEEK] });
    expect(hottest(at(85), codex({ windows: [month] }))).toEqual([[false, false], [true]]);
    expect(hottest(at(99.6), codex({ windows: [month] }))).toEqual([[false, false], [true]]);
    expect(hottest(at(85), codex({ windows: [month], stale: true }))).toEqual([[true, false], [false]]);
    expect(hottest(at(79), codex({ windows: [{ ...month, usedPercent: 23 }] }))).toEqual([[false, false], [false]]);
  });

  it('names neither when only one has a reading', () => {
    expect(meters(codex())[0]).not.toHaveProperty('name');
    expect(usageIslandText(meters(codex())[0]!)).toBe('30d 1%');
    expect(usagePillLabel(meters(claude()))).toBe('Plan usage: 5-hour window 72%, 7-day window 41%');
  });
});

describe('the usage island', () => {
  it('reads as figures: each window by its short name and use, joined by a dot', () => {
    expect(usageIslandText(meter())).toBe('5h 72% · wk 41%');
    expect(usageIslandText(meter({ windows: [WEEK] }))).toBe('wk 41%');
    expect(usageIslandText(meter({ windows: [{ ...FIVE, usedPercent: 86.4 }] }))).toBe('5h 86%');
  });

  it('words a refill time for the popover, and says nothing when the reading has none', () => {
    const [five, seven] = meter().windows;
    expect(five!.refills).toBe('refills 14:00');
    expect(seven!.refills).toBe('');
  });
});
