import { describe, expect, it } from 'vitest';
import { fitChips, type Cut, type Tight } from './chip-fit';

const NONE: Cut = { gives: false, other: false };

/** Fits a row whose chips are cut as given at each step, with the steps it was drawn at. */
function fitted(cuts: { full: Cut; words?: Cut }) {
  const drawn: (Tight | undefined)[] = [];
  const tight = fitChips((step) => {
    drawn.push(step);
    return step === undefined ? cuts.full : step === 'words' ? (cuts.words ?? NONE) : NONE;
  });
  return { tight, drawn };
}

describe('fitChips', () => {
  it('leaves a row whose chips all fit as it is', () => {
    expect(fitted({ full: NONE })).toEqual({ tight: undefined, drawn: [undefined] });
  });

  it('shortens the words around the names first', () => {
    expect(fitted({ full: { gives: true, other: false } })).toEqual({ tight: 'words', drawn: [undefined, 'words'] });
  });

  it('then gives the chips more lines, when one that gives way is still cut', () => {
    const cut = { gives: true, other: true };
    expect(fitted({ full: cut, words: cut })).toEqual({ tight: 'lines', drawn: [undefined, 'words', 'lines'] });
  });

  it('keeps to one line when all that is cut is a chip at its own widest', () => {
    const cut = { gives: false, other: true };
    expect(fitted({ full: cut, words: cut })).toEqual({ tight: 'words', drawn: [undefined, 'words'] });
  });
});
