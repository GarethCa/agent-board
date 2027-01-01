// A drawn whiteboard made a file. What the window hands over is taken for untrusted: these are the ways it could reach
// a file, the network or a script, and what a good one comes out as.
import { apart, fileName } from '@agent-board/daemon/whiteboard-scope';
import { describe, expect, it, vi } from 'vitest';
import { drawnSheetOf, MAX_PNG_SIDE, pdfSize, pngScale, sheetFile, TOO_BIG } from './export-files';

const page = (inside: string) => ({ svg: `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80" viewBox="0 0 100 80">${inside}</svg>`, width: 100, height: 80 });
const STORED = `agent-board-image://${'a1'.repeat(32)}.png`;
const MERMAID = `agent-board-image://mermaid-${'b2'.repeat(32)}.svg`;
const DIAGRAM = `data:image/svg+xml;base64,${Buffer.from('<svg id="drawing"><style>text{display:none}</style></svg>').toString('base64')}`;
const image = (url: string): Promise<string | undefined> => Promise.resolve(url === STORED ? 'data:image/png;base64,AAAA' : url === MERMAID ? DIAGRAM : undefined);
const font = () => Promise.resolve(Buffer.from('wOF2'));
const made = (inside: string, fonts: Parameters<typeof sheetFile>[1] = []) => sheetFile(page(inside), fonts, { font, image }, () => {});

describe('a drawn page made a file', () => {
  it('has its stored images in it', async () => {
    expect(await made(`<image x="1" y="2" width="3" height="4" href="${STORED}"/>`)).toBe(page('<image x="1" y="2" width="3" height="4" href="data:image/png;base64,AAAA"/>').svg);
  });

  it('has each Mermaid picture in it as an image of its own, so its styles and ids stay in it', async () => {
    const at = (href: string) => `<image x="0" y="0" width="80" height="40" preserveAspectRatio="none" href="${href}"/>`;
    expect(await made(at(MERMAID) + at(MERMAID))).toBe(page(at(DIAGRAM) + at(DIAGRAM)).svg);
  });

  it('has the fonts its text uses in it', async () => {
    const use = { family: 'Manrope Variable', weight: '200 800', style: 'normal', range: 'U+0-FF, U+131', url: 'file:///app/assets/manrope-latin.woff2' };
    expect(await made('<text>a</text>', [use])).toBe(
      page('<style>@font-face{font-family:"Manrope Variable";font-weight:200 800;font-style:normal;unicode-range:U+0-FF, U+131;src:url(data:font/woff2;base64,d09GMg==) format("woff2")}</style><text>a</text>').svg,
    );
  });

  it.each([
    ['a script', '<script>alert(1)</script>'],
    ['a handler', '<rect onload="alert(1)"/>'],
    ['HTML', '<foreignObject><b xmlns="http://www.w3.org/1999/xhtml">B</b></foreignObject>'],
    ['a link', '<a href="https://a.example"><text>B</text></a>'],
    ['a remote image', '<image href="https://a.example/a.png"/>'],
    ['a file as an image', '<image href="file:///etc/passwd"/>'],
    ['an image with its data in it', '<image href="data:image/svg+xml,x"/>'],
    ['a remote image by XLink', '<image xmlns:x="http://www.w3.org/1999/xlink" x:href="https://a.example/a.png"/>'],
    ['a remote address in a look', '<rect fill="url(https://a.example/a.svg#b)"/>'],
    ['a sheet that loads', '<style>@import "https://a.example/a.css";</style>'],
  ])('is refused with %s, and no file is read for it', async (_what, inside) => {
    const read = vi.fn(image);
    await expect(sheetFile(page(inside), [], { font, image: read }, () => {})).rejects.toThrow('It could not be drawn.');
    if (!inside.includes('<image')) expect(read).not.toHaveBeenCalled();
  });

  it('says so when a picture of the app’s own has gone', async () => {
    const gone = sheetFile(page(`<image href="${MERMAID}"/>`), [], { font, image: () => Promise.resolve(undefined) }, () => {});
    await expect(gone).rejects.toThrow('A picture or diagram on it could not be read.');
  });

  it('has all of two big photos in it', async () => {
    const photo = `data:image/png;base64,${'A'.repeat(25_000_000)}`;
    const made = await sheetFile(page(`<image href="${STORED}"/>`.repeat(2)), [], { font, image: () => Promise.resolve(photo) }, () => {});
    expect(made.length).toBeGreaterThan(50_000_000);
  });

  it('is refused, in words that say what to do, once it is too big', async () => {
    const huge = { font, image: () => Promise.resolve(`data:image/png;base64,${'A'.repeat(25_000_000)}`) };
    const thrice = `<image href="${STORED}"/>`.repeat(3);
    await expect(sheetFile(page(thrice), [], huge, () => {})).rejects.toThrow(TOO_BIG);
    await expect(sheetFile(page(' '.repeat(20_000_001)), [], huge, () => {})).rejects.toThrow(TOO_BIG);
  });
});

describe("the window's answer", () => {
  const FONT = { family: 'Caveat', weight: '600', style: 'normal', range: '', url: 'file:///app/assets/caveat.woff2' };
  it('is taken when it is a sheet, and its own words shown when it says why it isn’t', () => {
    expect(drawnSheetOf({ pages: [page('')], fonts: [FONT] })).toEqual({ pages: [page('')], fonts: [FONT] });
    const half = { ...page(''), svg: ' '.repeat(61_000_000) };
    expect(() => drawnSheetOf({ pages: [half, half], fonts: [] })).toThrow(TOO_BIG);
    expect(() => drawnSheetOf({ error: 'There is nothing in it to export.' })).toThrow('There is nothing in it to export.');
  });

  it.each([
    ['nothing', undefined],
    ['no pages', { pages: [], fonts: [] }],
    ['a page with no size', { pages: [{ svg: '<svg/>', width: 0, height: 1 }], fonts: [] }],
    ['a page past any size', { pages: [{ svg: '<svg/>', width: Infinity, height: 1 }], fonts: [] }],
    ['a font family that ends its rule', { pages: [page('')], fonts: [{ ...FONT, family: 'a";}@import "x' }] }],
    ['a font range that ends its rule', { pages: [page('')], fonts: [{ ...FONT, range: 'U+0;}' }] }],
    ['a font that is another kind of file', { pages: [page('')], fonts: [{ ...FONT, url: 'file:///etc/passwd' }] }],
  ])('is refused as %s', (_what, answer) => expect(() => drawnSheetOf(answer)).toThrow('It could not be drawn.'));
});

describe('sizes', () => {
  it('draw a PNG at twice the sheet, and smaller for one that would be too big', () => {
    expect(pngScale({ width: 800, height: 600 })).toBe(2);
    expect(pngScale({ width: 20_000, height: 100 }) * 20_000).toBe(MAX_PNG_SIDE);
    const scale = pngScale({ width: 7_000, height: 7_000 });
    expect(scale * 7_000 * scale * 7_000).toBeCloseTo(32_000_000);
  });

  it('print a page at its own size, up to the most a PDF can have', () => {
    expect(pdfSize({ width: 800.2, height: 600 })).toEqual({ width: 801, height: 600 });
    expect(pdfSize({ width: 38_400, height: 19_200 })).toEqual({ width: 19_200, height: 9_600 });
  });
});

describe('names', () => {
  it('have nothing of a path in them', () => {
    expect(fileName('../../etc/passwd')).toBe('etc passwd');
    expect(fileName('Plan: A/B\n"now"')).toBe('Plan A B now');
    expect(fileName(' ./ ')).toBe('Whiteboard');
    expect(Array.from(fileName('😀'.repeat(200)))).toHaveLength(80);
  });

  it('of one folder are each different', () => expect(apart(['Plan', 'plan', 'Plan'])).toEqual(['Plan', 'plan 2', 'Plan 3']));
  it('are different too where only how an accent is written is', () => expect(apart(['Caf\u00e9', 'Cafe\u0301'])).toEqual(['Caf\u00e9', 'Cafe\u0301 2']));
});
