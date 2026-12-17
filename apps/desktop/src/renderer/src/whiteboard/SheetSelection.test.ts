import type { ReactFlowState } from '@xyflow/react';
import { describe, expect, it } from 'vitest';
import { pickedBox } from './SheetSelection';

const node = (id: string, type: string, [x, y, width, height]: [number, number, number, number], selected = true) =>
  [`item:${id}`, { id: `item:${id}`, type, selected, data: { item: { rotation: 0 } }, measured: { width, height }, internals: { positionAbsolute: { x, y } } }] as const;
const state = (nodes: ReturnType<typeof node>[], lines = 0) =>
  ({ nodeLookup: new Map(nodes), edges: Array.from({ length: lines }, (_, n) => ({ id: `line-${n}`, source: 'a', target: 'b', selected: true })) }) as unknown as ReactFlowState;

describe('the box round what is picked on a sheet', () => {
  it('holds all of several, and names each kind', () => {
    const picked = pickedBox(state([node('a', 'item:sticky', [10, 20, 100, 80]), node('b', 'agent', [200, 10, 50, 30]), node('c', 'section', [0, 0, 900, 900], false)]));
    expect(picked).toEqual({ x: 10, y: 10, width: 240, height: 90, label: '2 selected · 1 note, 1 agent chip' });
  });

  it('counts a line picked with a shape', () => {
    expect(pickedBox(state([node('a', 'item:shape', [0, 0, 100, 80])], 1))?.label).toBe('2 selected · 1 shape, 1 line');
  });

  it('is not there for one thing, or for lines alone', () => {
    expect(pickedBox(state([node('a', 'pen', [0, 0, 100, 80])]))).toBeUndefined();
    expect(pickedBox(state([], 2))).toBeUndefined();
  });
});
