import { describe, expect, it } from 'vitest';
import { biggerSide } from './bigger-side.ts';

const big = { key: 'agent:fern', pane: 'b', sides: ['a', 'b', 'c'] };

describe('a side made bigger', () => {
  it('stays so as another side closes', () => {
    expect(biggerSide(big, 'agent:fern', ['a', 'b', 'c'])).toBe('b');
    expect(biggerSide(big, 'agent:fern', ['a', 'b'])).toBe('b');
  });

  it('gives way to all sides once it closes, is alone, or a side comes', () => {
    expect(biggerSide(big, 'agent:fern', ['a', 'c'])).toBeUndefined();
    expect(biggerSide(big, 'agent:fern', ['b'])).toBeUndefined();
    expect(biggerSide(big, 'agent:fern', ['a', 'b', 'c', 'd'])).toBeUndefined();
  });

  it("is never another agent's", () => {
    expect(biggerSide(big, 'agent:moss', ['a', 'b', 'c'])).toBeUndefined();
    expect(biggerSide(undefined, 'agent:fern', ['a', 'b'])).toBeUndefined();
  });
});
