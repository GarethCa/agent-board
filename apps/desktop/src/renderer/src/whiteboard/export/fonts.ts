// The app's font files, for the text of an export: the same style sheets main.tsx loads, read as text. A page can't read
// the rules of a sheet it loaded from a file, and main takes only the address of each from here.
import caveat from '@fontsource/caveat/600.css?inline';
import inter from '@fontsource-variable/inter/index.css?inline';
import jetbrainsMono from '@fontsource-variable/jetbrains-mono/index.css?inline';
import manrope from '@fontsource-variable/manrope/index.css?inline';
import type { FontUse } from '../../../../shared/whiteboard-export';

const SHEETS = [caveat, inter, jetbrainsMono, manrope];

/** Every font file the text of a sheet may be drawn in. */
export function appFonts(): FontUse[] {
  return SHEETS.flatMap((css) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    return [...sheet.cssRules].flatMap((rule) => {
      if (!(rule instanceof CSSFontFaceRule)) return [];
      const read = (name: string) => rule.style.getPropertyValue(name).trim();
      const file = /url\(\s*["']?([^"')]+\.woff2)["']?\s*\)/.exec(read('src'))?.[1];
      if (file === undefined) return [];
      return [{ family: read('font-family').replace(/^["']|["']$/g, ''), weight: read('font-weight') || '400', style: read('font-style') === 'italic' ? 'italic' : 'normal', range: read('unicode-range'), url: new URL(file, document.baseURI).href }];
    });
  });
}
