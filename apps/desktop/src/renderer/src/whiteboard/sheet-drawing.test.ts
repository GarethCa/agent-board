import { describe, expect, it } from 'vitest';
import { MAX_PEN_POINTS, type WhiteboardItem } from '@agent-board/daemon/protocol';
import { boxOp, lineEdit, lineOp, penOp, firstDrawingBox } from './sheet-drawing';

const item = (fields: Partial<WhiteboardItem>) => ({ id: 'a', kind: 'shape', x: 0, y: 0, width: 100, height: 100, data: {}, ...fields }) as WhiteboardItem;
const none = { shape: 'rectangle', items: [] } as const;

describe('a tool on the sheet', () => {
  it('centres a click at its own size, and draws a drag to size whichever way it went', () => {
    expect(boxOp('sticky', { x: 500, y: 300 }, undefined, none)).toMatchObject({ op: 'add', kind: 'sticky', x: 400, y: 200, width: 200, height: 200 });
    expect(boxOp('shape', { x: 300, y: 200 }, { x: 100, y: 50 }, { ...none, shape: 'diamond' })).toMatchObject({ kind: 'shape', x: 100, y: 50, width: 200, height: 150, data: { shape: 'diamond' } });
    expect(boxOp('section', { x: 0, y: 0 }, { x: 10, y: 9 }, none)).toMatchObject({ width: 40, height: 40 });
  });

  it('starts a card empty, at its own size or drawn to one', () => {
    expect(boxOp('markdown', { x: 500, y: 300 }, undefined, none)).toMatchObject({ kind: 'markdown', x: 260, y: 180, width: 480, height: 240, data: { source: '' } });
    expect(boxOp('mermaid', { x: 500, y: 300 }, undefined, none)).toMatchObject({ kind: 'mermaid', x: 180, y: 120, width: 640, height: 360, data: { source: '' } });
    expect(boxOp('code', { x: 0, y: 0 }, { x: 300, y: 100 }, none)).toMatchObject({ kind: 'code', x: 0, y: 0, width: 300, height: 100, data: { source: '' } });
  });

  it('numbers a new section with one no other has', () => {
    const items = [item({ kind: 'section', data: { title: 'Plan' } }), item({ kind: 'section', data: { title: 'Section 3' } })];
    expect(boxOp('section', { x: 0, y: 0 }, undefined, { ...none, items }).data).toEqual({ title: 'Section 4', color: null });
  });

  it('keeps a stroke in its own box, and within the points a stroke may have', () => {
    expect(penOp([{ x: 10, y: 40 }, { x: 30, y: 20 }])).toMatchObject({ x: 10, y: 20, width: 20, height: 20, data: { points: [[0, 20], [20, 0]], color: null } });
    expect(penOp([{ x: 5, y: 5 }])).toMatchObject({ width: 1, height: 1, data: { points: [[0, 0]] } });
    const long = penOp(Array.from({ length: 5001 }, (_each, x) => ({ x, y: 0 })));
    const points = long.data?.points as [number, number][];
    expect(points).toHaveLength(MAX_PEN_POINTS);
    expect(points.at(-1)).toEqual([5000, 0]);
  });
});

describe('a line', () => {
  it('joins the sides that face each other, unless one was picked', () => {
    const left = { id: 'a', x: 0, y: 0, width: 100, height: 100 };
    const right = { id: 'b', x: 400, y: 0, width: 100, height: 100 };
    expect(lineOp(left, right).data).toMatchObject({ from: { id: 'a', side: 'right' }, to: { id: 'b', side: 'left' }, endEnd: 'arrow' });
    expect(lineOp({ ...left, side: 'top' }, right).data).toMatchObject({ from: { side: 'top' } });
  });

  it('saves its look and its ends, never its bends', () => {
    const line = item({ id: 'l', kind: 'connector', data: { from: { id: 'a', side: 'right' }, to: { id: 'b', side: 'left' } } });
    expect(lineEdit(line, { id: 'l', points: [] })).toBeUndefined();
    expect(lineEdit(line, { id: 'l', points: [], fromSide: 'right', toSide: 'top' })).toEqual({ op: 'edit', id: 'l', data: { to: { id: 'b', side: 'top' } } });
    expect(lineEdit(line, { id: 'l', to: { type: 'item', id: 'c', side: 'left' } })).toEqual({ op: 'edit', id: 'l', data: { to: { id: 'c', side: 'left' } } });
    expect(lineEdit(line, { id: 'l', label: 'yes' })).toEqual({ op: 'edit', id: 'l', data: { label: 'yes' } });
  });
});

describe('a new Mermaid block, at its first drawing', () => {
  const block = { id: 'm', x: 180, y: 120, width: 640, height: 360 };
  const chrome = { width: 20, height: 60 };

  it('takes the size of the drawing and what is round it, about the same middle', () => {
    expect(firstDrawingBox(block, { width: 400, height: 500 }, chrome)).toEqual({ x: 290, y: 20, width: 420, height: 560 });
  });
  it('is never too small for its header and buttons', () => {
    expect(firstDrawingBox(block, { width: 40, height: 40 }, chrome)).toMatchObject({ width: 320, height: 200 });
  });
  it('keeps the shape of a drawing too big to take whole', () => {
    expect(firstDrawingBox(block, { width: 1880, height: 660 }, chrome)).toMatchObject({ width: 960, height: 390 });
  });
  it('is left as it is once someone has sized it', () => {
    expect(firstDrawingBox({ ...block, width: 700 }, { width: 400, height: 500 }, chrome)).toBeUndefined();
  });
});
