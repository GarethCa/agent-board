import { describe, expect, it } from 'vitest';
import { SimulatorHolds } from './simulator-holds';

describe("a window's wants of simulator screens", () => {
  it('gives each window its own holder, so two windows showing one tile are two wants', () => {
    const holds = new SimulatorHolds();
    const first = holds.hold(1, 'ios-a', 'item-1');
    const second = holds.hold(2, 'ios-a', 'item-1');
    expect(first).not.toBe(second);
    expect(holds.hold(1, 'ios-a', 'item-1')).toBe(first);
  });

  it('lets go of one want, answering the holder the daemon knows it by', () => {
    const holds = new SimulatorHolds();
    const held = holds.hold(1, 'ios-a', 'item-1');
    expect(holds.release(1, 'ios-a', 'item-1')).toBe(held);
    expect(holds.closed(1)).toEqual([]);
  });

  it("lets go of every want a closed window still held, and only that window's", () => {
    const holds = new SimulatorHolds();
    const a = holds.hold(1, 'ios-a', 'item-1');
    const b = holds.hold(1, 'ios-b', 'item-2');
    holds.hold(2, 'ios-a', 'item-1');
    expect(holds.closed(1)).toEqual([
      { udid: 'ios-a', holder: a },
      { udid: 'ios-b', holder: b },
    ]);
    expect(holds.closed(1)).toEqual([]);
    expect(holds.closed(2)).toHaveLength(1);
  });
});
