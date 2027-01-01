// A drawn sheet made a file that stands on its own. The window that drew it showed what any agent may have
// written, so its SVG is checked here as a Mermaid picture is (mermaid-picture.ts), and only main puts anything in it:
// the app's own fonts, images from the image store, and Mermaid pictures already checked. No Electron here.
import { checkedPicture } from './mermaid-picture';
import type { DrawnPage, DrawnSheet, FontUse } from '../shared/whiteboard-export';

/** The most of a page as drawn, and of a file with its fonts and images in it, in characters. */
const MAX_DRAWN = 20_000_000;
const MAX_SVG = 60_000_000;
/** The most of a PDF's pages together, each with its fonts and images in it. */
export const MAX_PAGES_SIZE = 120_000_000;
/** The most px a side of a page, and pages. A whiteboard's things are within 100,000 of 0, and as wide. */
const MAX_SIDE = 1_000_000;
const MAX_PAGES = 2_000;
const MAX_FONTS = 60;

export const TOO_BIG = 'It is too big to export in one file. Try one section, or a selection.';
export const NOT_DRAWN = 'It could not be drawn.';
const NOT_READ = 'A picture or diagram on it could not be read. Try again, or export one section.';

const isSide = (side: unknown): side is number => typeof side === 'number' && side > 0 && side <= MAX_SIDE;

const FONT_FILE = /\/([\w-]+(?:\.[\w-]+)*\.woff2)$/;
const isFont = ({ family, weight, style, range, url }: Record<keyof FontUse, unknown>): boolean =>
  typeof family === 'string' && /^[\w -]{1,60}$/.test(family) &&
  typeof weight === 'string' && /^\d{1,4}(?: \d{1,4})?$/.test(weight) &&
  (style === 'normal' || style === 'italic') &&
  typeof range === 'string' && /^[\dA-Fa-fU+?, -]{0,4000}$/.test(range) &&
  typeof url === 'string' && FONT_FILE.test(url);

/** What the window answered, if it is a sheet. Throws what to tell the user when it isn't. */
export function drawnSheetOf(answer: unknown): Exclude<DrawnSheet, { error: string }> {
  const { pages, fonts, error } = (typeof answer === 'object' && answer !== null ? answer : {}) as Record<string, unknown>;
  if (typeof error === 'string' && error !== '') throw new Error(error.slice(0, 300));
  if (!Array.isArray(pages) || pages.length === 0 || pages.length > MAX_PAGES || !Array.isArray(fonts) || fonts.length > MAX_FONTS) throw new Error(NOT_DRAWN);
  const isPage = (page: unknown): page is DrawnPage => {
    const { svg, width, height } = (page ?? {}) as Record<string, unknown>;
    return typeof svg === 'string' && isSide(width) && isSide(height);
  };
  if (!pages.every(isPage) || !fonts.every((font) => typeof font === 'object' && font !== null && isFont(font as Record<keyof FontUse, unknown>))) throw new Error(NOT_DRAWN);
  if (pages.reduce((sum, { svg }) => sum + svg.length, 0) > MAX_PAGES_SIZE) throw new Error(TOO_BIG);
  return { pages, fonts: fonts as FontUse[] };
}

export interface FileParts {
  /** The bytes of one of the app's font files, by where the window has it from; undefined for anything else. */
  font(url: string): Promise<Buffer | undefined>;
  /**
   * A stored image or a Mermaid picture as a `data:` address; undefined for any other address. A Mermaid picture stays an
   * image of its own, as the app draws it: its sheet, whatever is in it, then reaches nothing outside it.
   */
  image(url: string): Promise<string | undefined>;
}

/**
 * The rules that load `fonts`: Caveat, Inter, JetBrains Mono and Manrope, all under the SIL Open Font License 1.1, which
 * lets a font be embedded and leaves the document it is in alone (a font added to
 * renderer whiteboard/export/fonts.ts needs one that does). One that can't be read is left out: its text is then in the
 * reader's own font.
 */
async function fontRules(fonts: readonly FontUse[], font: FileParts['font']): Promise<string> {
  const rules = await Promise.all(
    fonts.map(async ({ family, weight, style, range, url }) => {
      const bytes = await font(url);
      if (bytes === undefined) return '';
      return `@font-face{font-family:"${family}";font-weight:${weight};font-style:${style};${range === '' ? '' : `unicode-range:${range};`}src:url(data:font/woff2;base64,${bytes.toString('base64')}) format("woff2")}`;
    }),
  );
  return rules.join('');
}

/** `page` as an SVG that needs nothing else. Throws what to tell the user when it can't be one. */
export async function sheetFile(
  page: DrawnPage,
  fonts: readonly FontUse[],
  parts: FileParts,
  refused: (why: string) => void = (why) => console.warn(`agent-board: refused a drawn whiteboard: ${why}`),
): Promise<string> {
  const check = (svg: string, image: (href: string) => string | undefined): string => {
    let why = '';
    const checked = checkedPicture(svg, (reason) => refused((why = reason)), { maxLength: MAX_DRAWN, maxWritten: MAX_SVG, image });
    if (checked === undefined) throw new Error(why.startsWith('too') ? TOO_BIG : NOT_DRAWN);
    return checked;
  };
  // Checked before any file it names is read.
  const named = new Set<string>();
  check(page.svg, (href) => {
    named.add(href);
    return '';
  });
  const images = new Map<string, string>();
  let size = 0;
  for (const href of named) {
    const image = await parts.image(href);
    if (image === undefined) {
      // One of the app's own that has gone: a deleted file, or a diagram no longer kept. Any other address is refused below.
      if (href.startsWith('agent-board-image://')) throw new Error(NOT_READ);
      continue;
    }
    images.set(href, image);
    size += image.length;
    if (size > MAX_SVG) throw new Error(TOO_BIG);
  }
  const checked = check(page.svg, (href) => images.get(href));
  const rules = await fontRules(fonts, parts.font);
  if (rules === '') return checked;
  const open = checked.indexOf('>') + 1;
  return `${checked.slice(0, open)}<style>${rules}</style>${checked.slice(open)}`;
}

/** The most px a side of a PNG, and in all. */
export const MAX_PNG_SIDE = 8_000;
const MAX_PNG_PIXELS = 32_000_000;
/** Picture px for each of the sheet's, for one that fits: sharp on any screen. */
const PNG_SCALE = 2;

/** How many picture px each px of a sheet `width` by `height` gets, in a picture of at most `side` px a side. */
export function pngScale({ width, height }: { width: number; height: number }, side = MAX_PNG_SIDE): number {
  return Math.min(PNG_SCALE, side / Math.max(width, height), Math.sqrt(MAX_PNG_PIXELS / (width * height)));
}

/** The most points a side of a PDF's page, and the points of a px. */
const MAX_PDF_SIDE = 14_400;
const POINTS = 0.75;

/** How big a page is printed: 1, or less when a PDF can't have a page that big. */
export const pdfScale = ({ width, height }: { width: number; height: number }): number => Math.min(1, MAX_PDF_SIDE / POINTS / Math.max(width, height));

/** A page's size in CSS px as it is printed. */
export function pdfSize({ width, height }: { width: number; height: number }): { width: number; height: number } {
  const scale = pdfScale({ width, height });
  return { width: Math.max(1, Math.ceil(width * scale)), height: Math.max(1, Math.ceil(height * scale)) };
}
