import { describe, expect, it } from 'vitest';
import type { FontUse } from '../../../../shared/whiteboard-export';
import { checkedPicture } from '../../../../main/mermaid-picture';
import { facesFor, framed, hexOf, overlap, pageOf, reach, shadowsOf, sharing, tag, turnedBounds, type Side } from './svg-parts';

const INK = { color: 'rgb(1,2,3)', opacity: 1 };
const NONE = { color: 'rgb(0,0,0)', opacity: 0 };
const side = (width: number, style = 'solid'): Side => ({ width, style, paint: INK });
const RECT = { x: 10, y: 20, width: 100, height: 50 };

describe('an element', () => {
  it('has its words as words, whatever is in them', () => {
    expect(tag('text', { x: 1.004, 'font-family': '"A"', y: undefined }, tag('tspan', {}))).toBe('<text x="1" font-family="&quot;A&quot;"><tspan/></text>');
    expect(tag('g', { id: 'a"><script>\u0001' })).toBe('<g id="a&quot;&gt;&lt;script&gt;"/>');
  });
});

it('has a colour as six digits', () => expect(hexOf(1, 171, 255)).toBe('#01abff'));

describe('a box', () => {
  it('has one line round it when its edges are alike, inside its own size', () => {
    expect(framed({ rect: RECT, radius: 8, ground: INK, sides: [side(2), side(2), side(2), side(2)], shadows: [] })).toBe(
      '<rect x="10" y="20" width="100" height="50" rx="8" fill="rgb(1,2,3)"/><rect x="11" y="21" width="98" height="48" rx="7" fill="none" stroke="rgb(1,2,3)" stroke-width="2"/>',
    );
  });

  it('has only the edges it has', () => {
    const none = side(0, 'none');
    expect(framed({ rect: RECT, radius: 0, ground: NONE, sides: [none, none, side(1, 'dashed'), none], shadows: [] })).toBe('<line x1="10" y1="69.5" x2="110" y2="69.5" stroke="rgb(1,2,3)" stroke-width="1" stroke-dasharray="3 2"/>');
    expect(framed({ rect: RECT, radius: 0, ground: NONE, sides: [none, none, none, none], shadows: [] })).toBe('');
  });

  it('has one line between it and the next, as a table’s cell that shares its borders', () => {
    const sides = [side(1), side(1), side(1), side(1)] as const;
    const [cell, next] = [RECT, { ...RECT, x: RECT.x + RECT.width }].map((rect) => sharing(rect, sides));
    // The last px of one is the first of the other.
    expect(cell!.x + cell!.width - 1).toBe(next!.x);
    expect(next!.x + 0.5).toBe(RECT.x + RECT.width);
    expect(cell!.height).toBe(RECT.height + 1);
  });

  it('has its shadows under it, the furthest back first, and none drawn inside it', () => {
    expect(shadowsOf('rgba(40, 32, 16, 0.12) 0px 1px 0px 0px, rgb(1, 2, 3) 0px 3px 0px -1px, rgb(1, 2, 3) 0px 1px 0px 0px inset')).toEqual([
      { color: 'rgb(1, 2, 3)', x: 0, y: 3, blur: 0, spread: -1 },
      { color: 'rgba(40, 32, 16, 0.12)', x: 0, y: 1, blur: 0, spread: 0 },
    ]);
    expect(shadowsOf('none')).toEqual([]);
  });
});

describe('a page', () => {
  it('is what is drawn with a margin round it, on its paper, and passes main’s own check as it is', () => {
    const { svg, width, height } = pageOf(tag('rect', { ...RECT, fill: 'none' }), tag('clipPath', { id: 'c' }), RECT, INK, 32);
    expect([width, height]).toEqual([164, 114]);
    expect(svg).toContain('viewBox="-22 -12 164 114"');
    expect(checkedPicture(svg, () => {})).toBe(svg);
  });

  it('reaches as far as a turned thing does, and only to what is seen of one cut off', () => {
    const on = reach();
    expect(on.rect()).toBeUndefined();
    on.add(turnedBounds({ x: 0, y: 40, width: 100, height: 20 }, 90, { x: 50, y: 50 }));
    const { x, y, width, height } = on.rect()!;
    expect([x, y, width, height].map((value) => Math.round(value) || 0)).toEqual([40, 0, 20, 100]);
    expect(overlap(RECT, { x: 0, y: 0, width: 50, height: 30 })).toEqual({ x: 10, y: 20, width: 40, height: 10 });
    expect(overlap(RECT, { x: 500, y: 0, width: 50, height: 30 })).toBeUndefined();
  });
});

describe('the fonts of its text', () => {
  const face = (family: string, range: string, style = 'normal'): FontUse => ({ family, weight: '400', style, range, url: `file:///${family}.woff2` });
  const LATIN = face('Manrope Variable', 'U+0000-00FF, U+0131');
  const CYRILLIC = face('Manrope Variable', 'U+0301, U+04??');
  const MONO = face('Mono', '');
  const text = (family: string, words: string, italic = false) => new Map([['a', { family, italic, characters: new Set(Array.from(words, (character) => character.codePointAt(0)!)) }]]);

  it('are only the files with a character of it', () => {
    expect(facesFor(text('"Manrope Variable", sans-serif', 'Hi'), [LATIN, CYRILLIC, MONO])).toEqual([LATIN]);
    expect(facesFor(text('"Manrope Variable", sans-serif', 'Да'), [LATIN, CYRILLIC, MONO])).toEqual([CYRILLIC]);
    expect(facesFor(text('Mono', 'Да'), [LATIN, CYRILLIC, MONO])).toEqual([MONO]);
  });

  it('are the italic one for italic text, or the upright one for a family with none', () => {
    const italic = face('Mono', '', 'italic');
    expect(facesFor(text('Mono', 'a', true), [MONO, italic])).toEqual([italic]);
    expect(facesFor(text('Mono', 'a', true), [MONO])).toEqual([MONO]);
  });
});
