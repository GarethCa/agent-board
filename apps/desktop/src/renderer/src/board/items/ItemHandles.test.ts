import type { ReactFlowState } from '@xyflow/react';
import { describe, expect, it } from 'vitest';
import { handlesBox } from './ItemHandles';

const lookup = (node: object) => ({ nodeLookup: new Map([['item:a', node]]) }) as unknown as Pick<ReactFlowState, 'nodeLookup'>;

describe("the box a picked thing's handles are drawn round", () => {
  it('is where the thing is drawn on the board, not in its zone, at the size it is drawn', () => {
    const state = lookup({ type: 'item:shape', position: { x: 10, y: 20 }, width: 90, height: 60, measured: { width: 120, height: 80 }, internals: { positionAbsolute: { x: 310, y: 220 } } });
    expect(handlesBox(state, 'item:a')).toEqual({ x: 310, y: 220, width: 120, height: 80, kind: 'item:shape' });
  });

  it('is not there for a thing not measured yet, or gone', () => {
    const state = lookup({ type: 'item:text', measured: {}, internals: { positionAbsolute: { x: 0, y: 0 } } });
    expect(handlesBox(state, 'item:a')).toBeUndefined();
    expect(handlesBox(state, 'item:gone')).toBeUndefined();
  });
});
