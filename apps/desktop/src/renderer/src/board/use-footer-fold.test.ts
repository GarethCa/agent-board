import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contentWidth, widthOf } from './use-footer-fold';

const css = readFileSync(join(import.meta.dirname, '..', 'app.css'), 'utf8');

describe('the room a footer folds into', () => {
  it("is its width inside its padding, so a Shelf band's padding never counts as room for a chip", () => {
    expect(contentWidth(255, { paddingLeft: '12px', paddingRight: '10px' })).toBe(233);
  });

  it("is its whole width with no padding, as Classic's footer and Porthole's foot have", () => {
    expect(contentWidth(240, { paddingLeft: '0px', paddingRight: '0px' })).toBe(240);
    expect(contentWidth(240, { paddingLeft: '', paddingRight: '' })).toBe(240);
  });
});

describe('a footer child’s width', () => {
  const computed = (width: string) => () => ({ width });

  it('is its offsetWidth when it has one, as an HTML element does', () => {
    expect(widthOf({ offsetWidth: 56 } as unknown as Element, computed('99px'))).toBe(56);
    expect(widthOf({ offsetWidth: 0 } as unknown as Element, computed('99px'))).toBe(0);
  });

  it('is its used width when it has none, as a bare <svg> (a Shelf band’s glyph) has none: never undefined, which reads as fitting', () => {
    expect(widthOf({} as Element, computed('14px'))).toBe(14);
    expect(widthOf({} as Element, computed('auto'))).toBe(0);
  });
});

describe('measuring a footer', () => {
  it('measures with nothing shrunk, its chips and tags too, so a footer that doesn’t wrap still folds what doesn’t fit', () => {
    // The footer lets a chip or tag give way with a two-class rule; the measuring rule must weigh as much and come after it.
    const giveWay = css.indexOf('.hybrid-tile-footer > :is(.ui-chip, .ui-tag) {');
    const measuring = css.indexOf('[data-fold-measuring] > :is(*, .ui-chip, .ui-tag) {');
    expect(giveWay).toBeGreaterThan(-1);
    expect(measuring).toBeGreaterThan(giveWay);
    expect(css.slice(measuring)).toMatch(/^[^{]*\{\s*flex-shrink: 0;/);
  });
});
