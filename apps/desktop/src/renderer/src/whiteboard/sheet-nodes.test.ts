import { describe, expect, it } from 'vitest';
import { WHITEBOARD_ITEM_KINDS, type WhiteboardItem, type WhiteboardItemKind } from '@agent-board/daemon/protocol';
import { fittedItems, hasDrawing, isDrawnOf, penPath, ringed, sheetEdges, sheetNodes, withFit } from './sheet-nodes';

const AT = '2026-01-01T00:00:00.000Z';
const item = (id: string, kind: WhiteboardItemKind, data: Record<string, unknown> = {}): WhiteboardItem => ({
  id, kind, x: 10, y: 20, width: 100, height: 50, z: 1, rotation: 0, parent: null, data, madeBy: { kind: 'user' }, madeAt: AT, changedBy: { kind: 'user' }, changedAt: AT, changed: 1, mark: null,
});
const line = (id: string, from: string, to: string) =>
  item(id, 'connector', { from: { id: from, side: 'right' }, to: { id: to, side: 'left' }, style: 'curved', startEnd: 'none', endEnd: 'arrow', dashed: false, color: null, label: 'then', startLabel: '', endLabel: '' });

describe('a whiteboard drawn as a sheet', () => {
  it('draws every kind there is, a connector as a line between two of them', () => {
    const items = WHITEBOARD_ITEM_KINDS.filter((kind) => kind !== 'connector').map((kind) => item(kind, kind));
    const nodes = sheetNodes([...items, line('l', 'shape', 'pen')]);
    expect(nodes.map((node) => node.type)).toEqual(['item:shape', 'item:sticky', 'item:text', 'item:image', 'pen', 'section', 'agent', 'block', 'block', 'block']);
    expect(nodes[0]).toMatchObject({ id: 'item:shape', position: { x: 10, y: 20 }, width: 100, height: 50 });
    expect(sheetEdges([...items, line('l', 'shape', 'pen')])).toMatchObject([{ source: 'item:shape', sourceHandle: 'right', target: 'item:pen', targetHandle: 'left', data: { connector: { label: 'then' } } }]);
  });

  it('knows which node or line is which thing', () => {
    const items = [item('a', 'shape'), item('b', 'sticky'), line('l', 'a', 'b')];
    const drawn = [...sheetNodes(items), ...sheetEdges(items)].map(({ id }) => id);
    expect(drawn.map((id) => isDrawnOf(id, ['b', 'l']))).toEqual([false, true, true]);
    expect(drawn.map((id) => isDrawnOf(id, []))).toEqual([false, false, false]);
  });

  it('rings only the lines asked for, each in its ink, and leaves the others the same', () => {
    const edges = sheetEdges([item('a', 'shape'), item('b', 'shape'), line('l', 'a', 'b'), line('m', 'b', 'a')]);
    const [ring, plain] = ringed(edges, new Map([['l', 'red'], ['a', 'blue']]));
    expect(ring!.data).toEqual({ ...edges[0]!.data, ring: 'red' });
    expect(plain).toBe(edges[1]);
  });

  it('keeps a section under what is in it, and leaves out a line whose end has gone', () => {
    const [section, note] = sheetNodes([item('s', 'section'), item('n', 'sticky')]);
    expect(section!.zIndex).toBeLessThan(note!.zIndex!);
    expect(sheetEdges([item('n', 'sticky'), line('l', 'n', 'gone')])).toEqual([]);
  });

  it('gives an item that has not changed the same node and line again, so it is not drawn again', () => {
    const [a, b, l] = [item('a', 'sticky'), item('b', 'pen'), line('l', 'a', 'b')];
    const [before, after] = [sheetNodes([a, b, l]), sheetNodes([a, { ...b, x: 50 }, l])];
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(sheetEdges([a, b, l])[0]).toBe(sheetEdges([a, b, l])[0]);
  });

  it('draws a shape as tall as its text needs until it is changed, leaving the rest the same', () => {
    const [shape, note] = [item('a', 'shape'), item('n', 'sticky')];
    const fitted = withFit(new Map(), [shape, note], 'a', { x: 10, y: 20, height: 90 });
    const [tall, same] = fittedItems([shape, note], fitted);
    expect(tall).toEqual({ ...shape, height: 90 });
    expect(same).toBe(note);
    expect(fittedItems([shape], fitted)[0]).toBe(tall);
    const edited = { ...shape, height: 200 };
    expect(fittedItems([edited], fitted)[0]).toBe(edited);
    expect(withFit(fitted, [note], 'a', { x: 10, y: 20, height: 99 })).toBe(fitted);
  });

  it('has nothing drawn on it while all it holds is sections', () => {
    expect(hasDrawing([])).toBe(false);
    expect(hasDrawing([item('s', 'section')])).toBe(false);
    expect(hasDrawing([item('s', 'section'), item('n', 'sticky')])).toBe(true);
  });

  it('draws a stroke through its points, and a dot for one', () => {
    expect(penPath([[0, 0], [10, 5], [20, 0]])).toBe('M0 0L10 5L20 0');
    expect(penPath([[3, 4]])).toBe('M3 4L3 4');
    expect(penPath([])).toBe('');
  });
});
