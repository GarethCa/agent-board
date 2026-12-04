// A terminal's font, loaded before it draws with WebGL. xterm's WebGL renderer draws each glyph once into an atlas and
// keeps it, shared by every terminal of the same font and size: an atlas drawn before the bundled mono has loaded holds
// the fallback's thinner glyphs, on the same cells, and every terminal at that size shows them. So a terminal waits for
// its font (`GpuTerminal.fontReady`) before it takes WebGL, on the DOM renderer meanwhile, and never longer than a
// short wait: a font that never comes draws in the fallback rather than not at all.
import type { ITerminalOptions } from '@xterm/xterm';

/** The longest a terminal waits for its font before it draws with WebGL anyway, in ms. */
export const FONT_WAIT_MS = 1_000;

/** The CSS fonts its canvas draws its glyphs in: its regular and its bold, at its size, in its whole family list. */
export function terminalFonts({ fontFamily, fontSize, fontWeight = 'normal', fontWeightBold = 'bold' }: Pick<ITerminalOptions, 'fontFamily' | 'fontSize' | 'fontWeight' | 'fontWeightBold'>): string[] {
  const fonts = [fontWeight, fontWeightBold].map((weight) => `${weight} ${fontSize}px ${fontFamily}`);
  return [...new Set(fonts)];
}

/** Whether the CSS font-family list `fontFamily` names `family` (a font face's, quoted or not). */
export function namesFamily(fontFamily: string, family: string): boolean {
  const bare = (name: string) => name.trim().replace(/^(['"])(.*)\1$/, '$2');
  return fontFamily.split(',').some((name) => bare(name) === bare(family));
}

/** The page's font set, as the gate uses it: `document.fonts`. */
export type FontSet = Pick<FontFaceSet, 'load' | 'check'>;

export interface FontGate {
  /** True once `fonts` are in (or gave up on); else what settles as they are. */
  ready(fonts: readonly string[]): true | Promise<void>;
  /** A terminal draws in `fonts` now, in a fallback for any not in yet: their coming in redraws it. */
  drawing(fonts: readonly string[]): void;
}

/**
 * Loads each font once, through the page's font set, for every terminal that waits for it. A font counts as in once it
 * is loaded already, has loaded, failed, or kept a terminal waiting `waitMs`. Without a font set, all are in.
 *
 * `redraw` runs once a font comes in that a terminal drew without: one that drew while it loaded, or that stopped
 * waiting for it. Fonts that come in together redraw once, and a font in already, or one every terminal waited for,
 * never does: redrawing a glyph atlas is not free, and its glyphs drawn again can come out lighter than first drawn.
 */
export function fontGate(set: FontSet | undefined, redraw: () => void, waitMs = FONT_WAIT_MS): FontGate {
  /** Fonts a terminal may draw in: in already, loaded, failed, or waited for as long as a terminal waits. */
  const settled = new Set<string>();
  /** Fonts still loading, each with what settles when it does. */
  const loading = new Map<string, Promise<void>>();
  /** Fonts still loading that a terminal drew without. */
  const missed = new Set<string>();
  let redrawing = false;
  const cameIn = (font: string) => {
    if (!missed.delete(font) || redrawing) return;
    redrawing = true;
    queueMicrotask(() => {
      redrawing = false;
      redraw();
    });
  };
  /** In already: settled and not loading still, or in the font set without a load. */
  const isIn = (font: string): boolean => {
    if (settled.has(font) && !loading.has(font)) return true;
    if (!set!.check(font)) return false;
    settled.add(font);
    return true;
  };
  const load = (font: string): Promise<void> => {
    let wait = loading.get(font);
    if (wait !== undefined) return wait;
    wait = new Promise<void>((done) => {
      const settle = () => {
        clearTimeout(timer);
        settled.add(font);
        done();
      };
      // Waited out, a terminal draws in the fallback: the font coming in later redraws it.
      const timer = setTimeout(() => {
        missed.add(font);
        settle();
      }, waitMs);
      let loaded: Promise<unknown>;
      try {
        loaded = set!.load(font);
      } catch (error) {
        loaded = Promise.reject(error);
      }
      loaded.then(
        () => {
          loading.delete(font);
          settle();
          cameIn(font);
        },
        () => {
          loading.delete(font);
          missed.delete(font);
          settle();
        },
      );
    });
    loading.set(font, wait);
    return wait;
  };
  const waits = new Map<string, Promise<void>>();
  return {
    ready(fonts) {
      if (set === undefined) return true;
      const missing = fonts.filter((font) => !settled.has(font) && !isIn(font));
      if (missing.length === 0) return true;
      // The same promise for the same fonts, so terminals waiting together are seated together.
      const key = missing.join('\n');
      let wait = waits.get(key);
      if (wait === undefined) {
        wait = Promise.all(missing.map(load)).then(() => {
          waits.delete(key);
        });
        waits.set(key, wait);
      }
      return wait;
    },
    drawing(fonts) {
      if (set === undefined) return;
      for (const font of fonts) {
        if (isIn(font)) continue;
        missed.add(font);
        void load(font);
      }
    },
  };
}
