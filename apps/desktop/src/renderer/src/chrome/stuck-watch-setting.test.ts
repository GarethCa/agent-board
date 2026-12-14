import { DEFAULT_STUCK_WATCH, STUCK_MINUTES_RANGE } from '@agent-board/daemon/protocol';
import { describe, expect, it } from 'vitest';
import { minutesFrom, STUCK_ROWS, withStuckKind } from './stuck-watch-setting';

describe('the stuck agents rows', () => {
  it('has one row for each kind of stall', () => {
    expect(STUCK_ROWS.map((row) => row.kind).sort()).toEqual(Object.keys(DEFAULT_STUCK_WATCH).sort());
  });

  it('says the ended-run row is for Claude Code only', () => {
    expect(STUCK_ROWS.find((row) => row.kind === 'runEnded')?.hint).toMatch(/^Claude Code only\./);
  });

  it('takes whole minutes in the range, and nothing else', () => {
    expect(minutesFrom(' 20 ')).toBe(20);
    expect(minutesFrom(String(STUCK_MINUTES_RANGE.min))).toBe(STUCK_MINUTES_RANGE.min);
    expect(minutesFrom(String(STUCK_MINUTES_RANGE.max))).toBe(STUCK_MINUTES_RANGE.max);
    for (const text of ['', '0', String(STUCK_MINUTES_RANGE.max + 1), '2.5', '-3', '20 min', 'twenty']) expect(minutesFrom(text), text).toBeUndefined();
  });

  it('changes one kind, keeping the rest as they were', () => {
    const off = withStuckKind(DEFAULT_STUCK_WATCH, 'notMoving', { on: false });
    expect(off).toEqual({ ...DEFAULT_STUCK_WATCH, notMoving: { on: false, minutes: DEFAULT_STUCK_WATCH.notMoving.minutes } });
    expect(withStuckKind(off, 'promptWaiting', { minutes: 45 })).toEqual({ ...off, promptWaiting: { on: true, minutes: 45 } });
  });
});
