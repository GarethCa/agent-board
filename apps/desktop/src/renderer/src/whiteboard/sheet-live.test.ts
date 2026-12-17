import { describe, expect, it } from 'vitest';
import type { WhiteboardItem } from '@agent-board/daemon/protocol';
import { editingIds, liveNodes, movesOf, NOTHING_LIVE, onlySelected, selectedIds, stillThere, withChanges, withoutBoxes } from './sheet-live';
import { sheetNodes } from './sheet-nodes';

const item = (id: string, fields: Partial<WhiteboardItem> = {}) =>
  ({ id, kind: 'sticky', x: 0, y: 0, width: 200, height: 200, z: 1, rotation: 0, parent: null, data: { text: '', color: '#fff' }, mark: null, ...fields }) as WhiteboardItem;
const a = item('a');
const b = item('b', { x: 500 });

describe('the sheet under way', () => {
  it('draws a drag as it goes, then saves only what moved', () => {
    const live = withChanges(onlySelected(['a']), [{ type: 'position', id: 'item:a', position: { x: 40.4, y: 10 }, dragging: true }], [a, b]);
    const nodes = sheetNodes([a, b]);
    const drawn = liveNodes(nodes, live);
    expect(drawn[0]).toMatchObject({ selected: true, position: { x: 40.4, y: 10 }, width: 200 });
    expect(drawn[1]).toBe(nodes[1]);
    expect(liveNodes(nodes, live)[0]).toBe(drawn[0]);
    expect(movesOf(live, [a, b], [a, b])).toEqual([{ op: 'edit', id: 'a', x: 40, y: 10 }]);
    expect(selectedIds(withoutBoxes(live))).toEqual(['a']);
    expect(movesOf(withoutBoxes(live), [a, b], [a, b])).toEqual([]);
  });

  it('moves a turned shape, drawn taller for its text, by as much as it was dragged', () => {
    const turned = item('t', { kind: 'shape', x: 100, y: 100, height: 40, rotation: 90 });
    let saved = turned;
    for (let nudges = 0; nudges < 5; nudges++) {
      const fitted = { ...saved, x: saved.x - 50, y: saved.y - 50, height: 140 };
      const live = withChanges(NOTHING_LIVE, [{ type: 'position', id: 'item:t', position: { x: fitted.x + 1, y: fitted.y }, dragging: true }], [fitted]);
      const [op] = movesOf(live, [fitted], [saved]);
      saved = { ...saved, ...(op as { x: number; y: number }) };
    }
    expect(saved).toMatchObject({ x: 105, y: 100, height: 40 });
  });

  it('takes what is in a section along with it, and not the section next to it', () => {
    const section = item('s', { kind: 'section', width: 300, height: 300 });
    const inner = item('n', { kind: 'section', x: 50, y: 50, width: 100, height: 100 });
    const items = [section, inner, a, b];
    const live = withChanges(NOTHING_LIVE, [{ type: 'position', id: 'item:s', position: { x: 10, y: 20 }, dragging: true }], items);
    expect(movesOf(live, items, items)).toEqual([{ op: 'edit', id: 's', x: 10, y: 20 }, { op: 'edit', id: 'a', x: 10, y: 20 }]);
  });

  it('takes a size from a resize, until it is let go, and never from what is measured', () => {
    const measured = withChanges(NOTHING_LIVE, [{ type: 'dimensions', id: 'item:a', dimensions: { width: 9, height: 9 } }], [a]);
    expect(measured).toBe(NOTHING_LIVE);
    const resizing = withChanges(NOTHING_LIVE, [{ type: 'position', id: 'item:a', position: { x: -50, y: 0 } }, { type: 'dimensions', id: 'item:a', resizing: true, dimensions: { width: 250, height: 200 } }], [a]);
    expect(liveNodes(sheetNodes([a]), resizing)[0]).toMatchObject({ position: { x: -50, y: 0 }, width: 250 });
    expect(withChanges(resizing, [{ type: 'dimensions', id: 'item:a', resizing: false, dimensions: { width: 250, height: 200 } }], [a]).size).toBe(0);
  });

  it('follows a node as it starts and ends being typed in', () => {
    const node = sheetNodes([a])[0]!;
    const typing = withChanges(NOTHING_LIVE, [{ type: 'replace', id: 'item:a', item: { ...node, width: 240, data: { ...node.data, editing: true } } as typeof node }], [a]);
    expect(editingIds(typing)).toEqual(['a']);
    expect(liveNodes([node], typing)[0]).toMatchObject({ width: 240, data: { editing: true } });
    expect(withChanges(typing, [{ type: 'replace', id: 'item:a', item: node }], [a]).size).toBe(0);
  });

  it('lets go of what has been deleted', () => {
    const live = onlySelected(['a', 'b']);
    expect(selectedIds(stillThere(live, [b]))).toEqual(['b']);
    expect(stillThere(live, [a, b])).toBe(live);
  });
});
