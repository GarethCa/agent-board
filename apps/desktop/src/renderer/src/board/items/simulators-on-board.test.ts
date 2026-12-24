import { describe, expect, it } from 'vitest';
import type { BoardItem } from '@agent-board/daemon/protocol';
import { afterItemChange, awayFrom, simulatorsFrom } from './simulators-on-board';

const huddle = { sessionId: 'h1', name: 'ACME-726' };
const item = (id: string, data: Record<string, unknown>, kind = 'simulator') => ({ id, kind, data }) as unknown as BoardItem;
const phone = item('i1', { udid: 'PHONE-1', deviceName: 'iPhone 17 Pro', huddle });
const removed = (id: string) => ({ type: 'item.removed', id, huddle: null, boardId: 'b1' }) as const;
const onBoard = { itemId: 'i1', udid: 'PHONE-1', deviceName: 'iPhone 17 Pro', huddle: 'h1' };

describe("a huddle's simulators on the board", () => {
  it('are the simulator tiles that say which huddle they came from', () => {
    expect(simulatorsFrom([phone, item('i2', { udid: 'PHONE-2', deviceName: 'iPhone Air' }), item('i3', { huddle }), item('i4', { huddle, udid: 'x' }, 'sticky')])).toEqual([onBoard]);
  });

  it("are away from every huddle's window, another huddle's too, and from no other window", () => {
    expect(awayFrom('h1', [onBoard])).toEqual([onBoard]);
    expect(awayFrom('h2', [onBoard])).toEqual([onBoard]);
    expect(awayFrom(undefined, [onBoard])).toEqual([]);
  });

  it('come with a tile put there, and go with it: brought back, removed, or on another device', () => {
    const there = afterItemChange([], { type: 'item.updated', item: phone });
    expect(there).toEqual([onBoard]);
    expect(afterItemChange(there, removed('i1'))).toEqual([]);
    expect(afterItemChange(there, { type: 'item.updated', item: item('i1', { udid: 'PHONE-2', deviceName: 'iPhone Air', huddle: null }) })).toEqual([]);
  });

  it('stay the same list while a tile only moves, or another item changes', () => {
    const there = afterItemChange([], { type: 'item.updated', item: phone });
    expect(afterItemChange(there, { type: 'item.updated', item: { ...phone, x: 400 } })).toBe(there);
    expect(afterItemChange(there, { type: 'item.updated', item: item('i9', {}, 'sticky') })).toBe(there);
    expect(afterItemChange(there, removed('i9'))).toBe(there);
  });
});
