import { describe, expect, it, vi } from 'vitest';
import type { BoardItem } from '@agent-board/daemon/protocol';
import { escStep } from '../keys/esc-ladder';
import { createFrameDrag } from './frame-drag';
import { itemNode } from './items/items';

const node = (id: string, kind: BoardItem['kind'] = 'whiteboard') => itemNode({ id, kind, boardId: 'b', zoneId: null, huddle: null, x: 0, y: 0, width: 640, height: 400, z: 1, rotation: 0, data: {}, createdAt: '', updatedAt: '' });
const frame = node('w');
const esc = { key: 'Escape', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, target: null };

describe("a whiteboard's frame being dragged", () => {
  it('is one dragged by itself, and no other object or several', () => {
    const drag = createFrameDrag();
    drag.start([frame]);
    expect(drag.isOn()).toBe(true);
    for (const dragged of [[node('s', 'sticky')], [frame, node('s', 'sticky')], []]) {
      drag.start(dragged);
      expect(drag.isOn()).toBe(false);
    }
  });

  it('called off, stays where it is however the pointer moves, and is put back as it is let go', () => {
    const drag = createFrameDrag();
    const moves = [
      { type: 'position' as const, id: frame.id, position: { x: 9, y: 9 }, dragging: true },
      { type: 'position' as const, id: 'other', position: { x: 5, y: 5 }, dragging: true },
    ];
    drag.start([frame]);
    expect(drag.kept(moves)).toBe(moves);
    expect(drag.callOff()).toBe(frame.id);
    expect(drag.isOff()).toBe(true);
    expect(drag.kept(moves)).toEqual([{ type: 'position', id: frame.id, dragging: true }, moves[1]]);
    expect(drag.end()).toBe(frame.id);
    expect(drag.isOn()).toBe(false);
    expect(drag.kept(moves)).toBe(moves);
  });

  it('let go without Escape, has nothing to put back', () => {
    const drag = createFrameDrag();
    drag.start([frame]);
    expect(drag.end()).toBeUndefined();
    expect(drag.isOn()).toBe(false);
  });

  it('taken off the board mid-drag, leaves Escape to the next step, called off or not', () => {
    const drag = createFrameDrag();
    const step = { rung: 'frameDrag' as const, takes: drag.isOn, run: vi.fn() };
    const connect = { rung: 'connect' as const, takes: () => true, run: vi.fn() };
    for (const calledOff of [false, true]) {
      drag.start([frame]);
      if (calledOff) drag.callOff();
      expect(drag.goneFrom([frame, node('s', 'sticky')])).toBe(false);
      expect(escStep([connect, step], esc, 'capture')).toBe(step);
      expect(drag.goneFrom([node('s', 'sticky')])).toBe(true);
      expect(escStep([connect, step], esc, 'capture')).toBe(connect);
      expect(drag.goneFrom([])).toBe(false);
    }
  });
});
