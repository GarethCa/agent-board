import { describe, expect, it } from 'vitest';
import { OFF_DATE_RETRY_MS, watchOffDates } from '../src/clock-off-dates.ts';
import type { ClockData } from '../src/protocol.ts';
import { createFakeClock } from './fake-clock.ts';

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A clock that messages `agent-1`, turned off until Monday 12 October 2026. */
function offClock(): { id: string; data: ClockData } {
  return {
    id: 'clock-1',
    data: { enabled: false, does: 'message', agent: 'agent-1', prompt: 'Sweep the queue', offUntil: { date: '2026-10-12', remindedAt: null } } as unknown as ClockData,
  };
}

describe('clocks off until a day', () => {
  it('try a reminder that could not go out again an hour later, then never again once it went', async () => {
    const clock = createFakeClock(new Date(2026, 9, 11, 23, 0));
    const clocks = [offClock()];
    const tries: string[] = [];
    let refuse = true;
    const dates = watchOffDates({
      clock,
      clocks: () => clocks,
      hasAgent: () => true,
      remind: (sessionId, text) => {
        tries.push(`${sessionId}: ${text}`);
        return refuse ? Promise.reject(new Error('its list is full')) : Promise.resolve();
      },
      reminded: (_id, at) => {
        clocks[0]!.data.offUntil = { date: '2026-10-12', remindedAt: at };
        return Promise.resolve();
      },
      log: () => {},
    });
    dates.check();

    clock.advanceTo(new Date(2026, 9, 12, 0, 0));
    await settle();
    expect(tries).toEqual(['agent-1: Clock "Sweep the queue" was turned off until 2026-10-12: turn it on again, or move its day']);

    refuse = false;
    clock.advance(OFF_DATE_RETRY_MS - 1);
    await settle();
    expect(tries).toHaveLength(1);
    clock.advance(1);
    await settle();
    expect(tries).toHaveLength(2);
    expect(clocks[0]!.data.offUntil?.remindedAt).not.toBeNull();

    clock.advance(10 * OFF_DATE_RETRY_MS);
    await settle();
    expect(tries).toHaveLength(2);
    dates.close();
    expect(clock.pending()).toBe(0);
  });

  it('not send a to-do again when only keeping that it went out failed, until the clock is given a new day', async () => {
    const clock = createFakeClock(new Date(2026, 9, 12, 9, 0));
    const clocks = [offClock()];
    const tries: string[] = [];
    const dates = watchOffDates({
      clock,
      clocks: () => clocks,
      hasAgent: () => true,
      remind: (sessionId) => {
        tries.push(sessionId);
        return Promise.resolve();
      },
      reminded: () => Promise.reject(new Error('the database is locked')),
      log: () => {},
    });
    dates.check();
    await settle();
    expect(tries).toHaveLength(1);
    for (let hour = 0; hour < 3; hour += 1) {
      clock.advance(OFF_DATE_RETRY_MS);
      dates.check();
      await settle();
    }
    expect(tries).toHaveLength(1);

    clocks[0]!.data.offUntil = { date: '2026-10-13', remindedAt: null };
    dates.check();
    clock.advanceTo(new Date(2026, 9, 13, 0, 0));
    await settle();
    expect(tries).toHaveLength(2);
    dates.close();
  });
});
