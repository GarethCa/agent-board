import { describe, expect, it } from 'vitest';
import { createFoldMemory, footerMeasureKey, FOLDS_REMEMBERED, type FooterFolds, type FooterMeasure } from './footer-folds';

const folds = (count: number): FooterFolds => ({ count, hover: false, detail: false, plus: false });

describe('what a footer’s fold is remembered under', () => {
  const measure: FooterMeasure = {
    key: 'Working',
    badges: 2,
    ranking: [1, 0],
    plusShown: false,
    plusFrom: 0,
    words: ['ui-pill Working', 'ui-chip #12'],
    huddle: false,
    width: 240,
    scale: 2,
  };

  it('is the same for the same words at the same size', () => {
    expect(footerMeasureKey({ ...measure, ranking: [1, 0], words: [...measure.words] })).toBe(footerMeasureKey(measure));
  });

  it('is another for anything that can change what fits', () => {
    const others: Partial<FooterMeasure>[] = [
      { key: 'Waiting' },
      { badges: 1 },
      { ranking: [0, 1] },
      { plusShown: true },
      { plusFrom: 3 },
      { words: ['ui-pill Working', 'ui-chip #123'] },
      { words: ['ui-pill Working ui-chip #12'] },
      { huddle: true },
      { width: 241 },
      { scale: 2.5 },
    ];
    // Each part of the measure is in here, so a new one can't be left out of the key.
    expect(new Set(others.flatMap((other) => Object.keys(other)))).toEqual(new Set(Object.keys(measure)));
    expect(new Set([measure, ...others].map((other) => footerMeasureKey({ ...measure, ...other }))).size).toBe(others.length + 1);
  });
});

describe('the folds a tile remembers', () => {
  it('are given back until they are cleared', () => {
    const memory = createFoldMemory();
    expect(memory.get('a')).toBeUndefined();
    memory.set('a', folds(1));
    memory.set('b', folds(0));
    expect([memory.get('a'), memory.get('b')]).toEqual([folds(1), folds(0)]);
    memory.clear();
    expect([memory.get('a'), memory.get('b')]).toEqual([undefined, undefined]);
  });

  it('are the latest measured under each key', () => {
    const memory = createFoldMemory();
    memory.set('a', folds(1));
    memory.set('a', folds(2));
    expect(memory.get('a')).toEqual(folds(2));
  });

  it('are bounded: the one used longest ago goes first', () => {
    const memory = createFoldMemory(2);
    memory.set('a', folds(1));
    memory.set('b', folds(2));
    memory.get('a');
    memory.set('c', folds(3));
    expect([memory.get('a'), memory.get('b'), memory.get('c')]).toEqual([folds(1), undefined, folds(3)]);
  });

  it('are few, however many widths the tile is dragged through', () => {
    const memory = createFoldMemory();
    for (let width = 0; width < 1000; width++) memory.set(String(width), folds(0));
    const kept = Array.from({ length: 1000 }, (_, width) => width).filter((width) => memory.get(String(width)) !== undefined);
    expect(kept).toHaveLength(FOLDS_REMEMBERED);
    expect(kept[0]).toBe(1000 - FOLDS_REMEMBERED);
  });
});
