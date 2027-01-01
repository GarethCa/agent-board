import { describe, expect, it } from 'vitest';
import type { Node } from '@xyflow/react';
import type { BoardItem } from '@agent-board/daemon/protocol';
import type { ItemChange } from '../../../../preload/api';
import { changeBacklog } from '../change-backlog';
import { backInPlace, boundsOnBoard, itemNode, placeOnBoard, restoredData, restoredUpdate, UNKNOWN_ITEM_NODE_TYPE, withItem, withItemChange, withoutItem } from './items';

const zones = [
  { id: 'a', x: 0, y: 0, width: 500, height: 400 },
  { id: 'b', x: 300, y: 100, width: 500, height: 400 },
];
const size = { width: 100, height: 100 };

const item = (overrides: Partial<BoardItem> = {}): BoardItem => ({
  id: 'i1',
  boardId: 'brd_test',
  kind: 'sticky',
  zoneId: null,
  huddle: null,
  x: 10,
  y: 20,
  width: 100,
  height: 80,
  z: 1,
  rotation: 0,
  data: { text: '', color: '#fff3a3' },
  createdAt: '',
  updatedAt: '',
  ...overrides,
});

describe('itemNode', () => {
  it('draws shapes below tiles (1) and everything else above them', () => {
    expect(itemNode(item({ kind: 'shape' })).zIndex).toBeLessThan(1);
    expect(itemNode(item({ kind: 'sticky' })).zIndex).toBeGreaterThan(1);
    expect(itemNode(item({ kind: 'text' })).zIndex).toBeGreaterThan(1);
  });
});

describe('an item of a kind this app does not know', () => {
  // As a newer app may leave one on the board.
  const stranger = () => item({ kind: 'mod' as BoardItem['kind'], data: { owner: 'some.mod', payload: { a: [1, 2] } } });

  it('is drawn by the placeholder node, with its item untouched', () => {
    expect(itemNode(stranger())).toMatchObject({ id: 'item:i1', type: UNKNOWN_ITEM_NODE_TYPE, data: { item: stranger() } });
    expect(itemNode(stranger()).zIndex).toBeGreaterThan(1);
  });

  it('is put back by undo without its data, which this app may not change', () => {
    expect(restoredUpdate(stranger())).toEqual({ id: 'i1', zoneId: null, x: 10, y: 20, width: 100, height: 80, z: 1, rotation: 0 });
    expect(restoredUpdate(item())).toEqual({ id: 'i1', zoneId: null, x: 10, y: 20, width: 100, height: 80, z: 1, rotation: 0, data: restoredData(item()) });
  });
});

describe('placeOnBoard', () => {
  it('leaves an item on the board, in board coordinates, when its centre is in no zone', () => {
    expect(placeOnBoard({ x: 900, y: 900 }, size, zones)).toEqual({ zoneId: null, x: 900, y: 900 });
  });

  it('puts an item whose centre is in a zone in that zone, relative to it', () => {
    expect(placeOnBoard({ x: 50, y: 60 }, size, zones)).toEqual({ zoneId: 'a', x: 50, y: 60 });
  });

  it('picks the zone drawn on top (the later one) where zones overlap', () => {
    expect(placeOnBoard({ x: 350, y: 150 }, size, zones)).toEqual({ zoneId: 'b', x: 50, y: 50 });
  });

  it('goes by the centre, so an item hanging over a zone edge belongs where most of it is', () => {
    expect(placeOnBoard({ x: -60, y: 10 }, size, zones)).toEqual({ zoneId: null, x: -60, y: 10 });
    expect(placeOnBoard({ x: -40, y: 10 }, size, zones)).toEqual({ zoneId: 'a', x: -40, y: 10 });
  });
});

describe('itemNode', () => {
  it('makes a node of the kind, a child of its zone so it moves with it', () => {
    expect(itemNode(item({ zoneId: 'a' }))).toMatchObject({
      id: 'item:i1',
      type: 'item:sticky',
      parentId: 'a',
      position: { x: 10, y: 20 },
      width: 100,
      height: 80,
      data: { item: item({ zoneId: 'a' }) },
    });
    expect(itemNode(item()).parentId).toBeUndefined();
  });
});

it("draws a dragged item back at the place it has now, though that changed as it was dragged", () => {
  const zone = { id: 'z', position: { x: 0, y: 0 }, data: {} } as Node;
  const other = itemNode(item({ id: 'i2' })) as Node;
  const dragged = { ...itemNode(item()), position: { x: 700, y: 700 }, dragging: true } as Node;
  const moved = withItem([zone, dragged, other], item({ zoneId: 'z', x: 30, y: 40 }));
  expect(moved.find(({ id }) => id === dragged.id)?.position).toEqual({ x: 700, y: 700 });
  const back = backInPlace(moved, dragged.id);
  expect(back.find(({ id }) => id === dragged.id)).toMatchObject({ parentId: 'z', position: { x: 30, y: 40 } });
  expect(back.find(({ id }) => id === other.id)).toBe(other);
});

describe('withItem', () => {
  const zone = { id: 'a', type: 'zone', position: { x: 0, y: 0 }, data: {} };

  it('adds a new item at the end, on top', () => {
    const nodes = withItem([zone], item());
    expect(nodes.map((node) => node.id)).toEqual(['a', 'item:i1']);
  });

  it("replaces a known item's node in place, keeping what React Flow added, such as its selection", () => {
    const before = withItem([zone], item()).map((node) => ({ ...node, selected: true }));
    const after = withItem(before, item({ x: 99, data: { text: 'new', color: '#fff3a3' } }));

    expect(after[1]).toMatchObject({ selected: true, position: { x: 99, y: 20 } });
    expect(after[1]!.data).toEqual({ item: item({ x: 99, data: { text: 'new', color: '#fff3a3' } }) });
  });

  it('keeps the position of an item being dragged, so a change from elsewhere does not yank it', () => {
    const dragging = withItem([zone], item()).map((node) => ({ ...node, dragging: true }));
    expect(withItem(dragging, item({ x: 500 }))[1]!.position).toEqual({ x: 10, y: 20 });
  });

  it('keeps items in z order, so a change of z changes which draws on top', () => {
    const tile = { id: 'agent:t', type: 'tile', position: { x: 0, y: 0 }, data: {} };
    const three = [item({ id: 'i1', z: 1 }), item({ id: 'i2', z: 2 }), item({ id: 'i3', z: 3 })].reduce<Node[]>(
      withItem,
      [zone, tile],
    );
    expect(three.map((node) => node.id)).toEqual(['a', 'agent:t', 'item:i1', 'item:i2', 'item:i3']);

    const raised = withItem(three, item({ id: 'i1', z: 4 }));
    expect(raised.map((node) => node.id)).toEqual(['a', 'agent:t', 'item:i2', 'item:i3', 'item:i1']);
    const lowered = withItem(raised, item({ id: 'i4', z: 0 }));
    expect(lowered.map((node) => node.id)).toEqual(['a', 'agent:t', 'item:i4', 'item:i2', 'item:i3', 'item:i1']);
  });

  it('leaves out an item whose zone is not on the board', () => {
    expect(withItem([], item({ zoneId: 'gone' }))).toEqual([]);
  });

  it('removes an item', () => {
    expect(withoutItem(withItem([zone], item()), 'i1')).toEqual([zone]);
  });
});

describe('withItemChange', () => {
  it.each([
    ['was listed too', [item()]],
    ['is not in the list', []],
  ])('shows an item made while the board loads, replayed over the list, when it %s', (_, listed) => {
    const backlog = changeBacklog<ItemChange>();
    backlog.hold({ type: 'item.updated', item: item() });

    const nodes = backlog.replayOver(listed.reduce<Node[]>(withItem, []), withItemChange);

    expect(nodes.map((node) => node.id)).toEqual([itemNode(item()).id]);
  });

  const zone = { id: 'a', type: 'zone', position: { x: 0, y: 0 }, data: {} };

  it("never draws an item on a huddle's own board, and takes one moved there off this board", () => {
    expect(withItemChange([zone], { type: 'item.updated', item: item({ huddle: 'chat-1' }) })).toEqual([zone]);
    const shown = withItemChange([zone], { type: 'item.updated', item: item() });
    expect(shown.map((node) => node.id)).toEqual(['a', 'item:i1']);
    expect(withItemChange(shown, { type: 'item.updated', item: item({ huddle: 'chat-1', x: 0, y: 0 }) })).toEqual([zone]);
    expect(withItemChange(shown, { type: 'item.removed', id: 'i1', huddle: null, boardId: 'brd_test' })).toEqual([zone]);
  });

  it("on a huddle's own board, draws only that huddle's items, and takes one moved to another board off it", () => {
    const none: Node[] = [];
    expect(withItemChange(none, { type: 'item.updated', item: item() }, 'chat-1')).toEqual([]);
    expect(withItemChange(none, { type: 'item.updated', item: item({ huddle: 'chat-2' }) }, 'chat-1')).toEqual([]);
    const shown = withItemChange(none, { type: 'item.updated', item: item({ huddle: 'chat-1' }) }, 'chat-1');
    expect(shown.map((node) => node.id)).toEqual(['item:i1']);
    expect(withItemChange(shown, { type: 'item.updated', item: item() }, 'chat-1')).toEqual([]);
    expect(withItemChange(shown, { type: 'item.updated', item: item({ huddle: 'chat-2' }) }, 'chat-1')).toEqual([]);
    expect(withItemChange(shown, { type: 'item.removed', id: 'i1', huddle: 'chat-1', boardId: 'brd_test' }, 'chat-1')).toEqual([]);
  });
});

describe('boundsOnBoard', () => {
  const rect = { x: 0, y: 0, width: 200, height: 100 };

  it("is a rotated item's upright box round it, and anything else's own rect", () => {
    const turned = boundsOnBoard(itemNode(item({ rotation: 90 })), rect);
    expect(turned.width).toBeCloseTo(100);
    expect(turned.height).toBeCloseTo(200);
    expect(boundsOnBoard(itemNode(item()), rect)).toEqual(rect);
    expect(boundsOnBoard({ id: 'a', position: { x: 0, y: 0 }, data: {} }, rect)).toEqual(rect);
  });
});

describe('restoredData', () => {
  it('puts back only a steps card’s fold: its answers, ticks and steps are the daemon’s, newer than any undo', () => {
    const steps = item({ kind: 'steps', data: { title: 'Release', steps: [{ id: 's1' }], sent: null, waits: [], collapsed: true } });
    expect(restoredData(steps)).toEqual({ collapsed: true });
    expect(restoredData(item({ kind: 'steps', data: { title: 'Release', steps: [] } }))).toEqual({ collapsed: false });
  });

  it('puts back only a to-do list’s fold: its lines and their ticks are the daemon’s, newer than any undo', () => {
    const list = item({ kind: 'todo', data: { owner: { kind: 'user' }, lines: [{ id: 't1', text: 'Restart the app' }], folded: true } });
    expect(restoredData(list)).toEqual({ folded: true });
    expect(restoredData(item({ kind: 'todo', data: { owner: { kind: 'user' }, lines: [] } }))).toEqual({ folded: false });
  });

  it('always says whether a queue is folded, as one never folded has nothing saved of it', () => {
    expect(restoredData(item({ kind: 'queue', data: { title: 'Jobs' } }))).toEqual({ title: 'Jobs', folded: false });
    expect(restoredData(item({ kind: 'queue', data: { title: 'Jobs', folded: true } }))).toEqual({ title: 'Jobs', folded: true });
  });

  it('opens a queue folded since the step it undoes, so its size and its fold agree', () => {
    const before = item({ kind: 'queue', width: 340, height: 244, data: { title: 'Jobs' } });
    const { data, ...place } = restoredUpdate(before);
    const since = { ...before, width: 128, height: 132, data: { title: 'API jobs', folded: true, openSize: { width: 340, height: 244 } } };
    // As the daemon applies an update: the data it names, over what is there.
    expect({ ...since, ...place, data: { ...since.data, ...data } }).toMatchObject({ width: 340, height: 244, data: { title: 'Jobs', folded: false } });
  });

  it('names a crew card’s crew and puts back its tiles alone: what it shows is the daemon’s, from the crew', () => {
    const card = item({ kind: 'crew', data: { crewId: 'c1', title: 'Add a footer', tiles: true, crew: { stopped: 'stopped' } } });
    expect(restoredData(card)).toEqual({ crewId: 'c1', tiles: true });
    expect(restoredData(item({ kind: 'crew', data: { crewId: 'c1' } }))).toEqual({ crewId: 'c1', tiles: false });
  });

  it('puts back any other item’s data whole, and an agent note with its size mark cleared unless it was set', () => {
    expect(restoredData(item())).toEqual({ text: '', color: '#fff3a3' });
    expect(restoredData(item({ kind: 'agent-note', data: { text: 'hi' } }))).toEqual({ userSized: false, text: 'hi' });
  });
});
