import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AT_THE_CAP } from './PortholeTileGallery';
import { fitElement, fitLine, LINE_STEPS, type LineMeasure } from './use-shrinking-line';

const tokensCss = readFileSync(join(import.meta.dirname, '..', 'tokens.css'), 'utf8');

const ROOT = tokensCss.slice(tokensCss.indexOf(':root {'), tokensCss.indexOf('\n}', tokensCss.indexOf(':root {')));

/** A token's value, through any token it names. */
function tokenOf(name: string): string {
  const value = ROOT.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1]?.trim();
  if (value === undefined) throw new Error(`no ${name} in tokens.css`);
  return value.startsWith('var(') ? tokenOf(value.slice(4, -1)) : value;
}

const WIDTH = 184; // a Porthole line beside its robot
const BOX = 60;

/**
 * Lays `text` out in whole words on lines `width` px wide, each character about 0.47 of the text size wide (the app's
 * font, Manrope, as drawn: the gallery's line at the cap takes five lines at 12px, so more than 0.465, and four at
 * 11.5px, so at most 0.485), and gives the height it takes. A wider font gives its own `charWidth`.
 */
function wrapped(text: string, fontSize: number, lineHeight: number, charWidth = 0.47, width = WIDTH): number {
  const perLine = Math.floor(width / (fontSize * charWidth));
  let lines = 1;
  let used = 0;
  for (const word of text.split(' ')) {
    const wants = used === 0 ? word.length : used + 1 + word.length;
    if (wants <= perLine) used = wants;
    else {
      lines += Math.ceil(word.length / perLine);
      used = word.length % perLine || perLine;
    }
  }
  return lines * lineHeight;
}

/** The fitter as a tile runs it, its steps resolved from the tokens; `tried` lists the sizes it drew. */
function fit(text: string, { command = false, charWidth = 0.47 }: { command?: boolean; charWidth?: number } = {}) {
  const steps = LINE_STEPS[command ? 'command' : 'sans'];
  const tried: string[] = [];
  const result = fitLine(BOX, steps.length, (step): LineMeasure => {
    const [size, line] = steps[step]!;
    const fontSize = tokenOf(size);
    const lineHeight = parseFloat(tokenOf(line));
    tried.push(fontSize);
    return { fontSize, lineHeight, textHeight: wrapped(text, parseFloat(fontSize), lineHeight, charWidth) };
  });
  return { ...result, size: tokenOf(steps[result.step]![0]), tried };
}

const words = (count: number, word: string) => Array.from({ length: count }, () => word).join(' ');

describe("a glance tile's line in its fixed box", () => {
  it('draws a short line at body size, on up to three lines', () => {
    expect(fit('Running checks: 2 of 3 suites passed')).toEqual({ step: 0, size: '13px', tried: ['13px'] });
  });

  it('takes the next size down for a line of about 110 characters', () => {
    const line = 'Moving the session ids into the daemon so every window reads one list, then the tests for it all';
    expect(line.length).toBeGreaterThan(90);
    expect(fit(`${line} to go.`)).toMatchObject({ step: 1, size: '12px' });
  });

  it('takes a smaller step for a 120-character line of long words, and it still fits', () => {
    const line = words(8, 'reconfigurations').slice(0, 120);
    expect(line).toHaveLength(120);
    expect(fit(line)).not.toHaveProperty('clamp');
  });

  it("fits the gallery's line at the cap, in the app's font, two steps down", () => {
    expect(AT_THE_CAP).toHaveLength(120);
    expect(fit(AT_THE_CAP)).toEqual({ step: 2, size: '11.5px', tried: ['13px', '12px', '11.5px'] });
  });

  it('fits it at the last step in a wide font, one whose characters are about 0.52 of its size', () => {
    // DejaVu Sans as drawn: the line takes five lines at 11px (so more than 0.507) and four at 10.5px (so at most 0.531).
    expect(fit(AT_THE_CAP, { charWidth: 0.52 })).toEqual({ step: 3, size: '10.5px', tried: ['13px', '12px', '11.5px', '10.5px'] });
  });

  it('counts whole lines, so a last line that overhangs its box by a pixel still fits', () => {
    expect(fitLine(BOX, 1, () => ({ fontSize: '12px', lineHeight: 15, textHeight: 61 }))).toEqual({ step: 0 });
  });

  it('clamps past the last step to the lines that fit, for text no cap holds', () => {
    expect(fit(words(40, 'question'))).toEqual({ step: 3, clamp: 4, size: '10.5px', tried: ['13px', '12px', '11.5px', '10.5px'] });
  });

  it("steps a command's mono text 12, 11.5 then 11", () => {
    expect(fit(words(40, 'pnpm'), { command: true })).toMatchObject({ step: 2, tried: ['12px', '11.5px', '11px'] });
  });
});

describe("a glance tile's line as drawn", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A line of `text` in a box `box` px tall: what `fitElement` reads of an element, laid out as `wrapped` does. */
  function lineIn(box: number, text: string) {
    const styles = new Map<string, string>();
    const flags = new Set<string>();
    const sizes = { fontSize: '', lineHeight: '' };
    const drawn = (key: keyof typeof sizes) => tokenOf(sizes[key].slice(4, -1));
    const line = {
      text,
      clientHeight: box,
      get scrollHeight() {
        return wrapped(line.text, parseFloat(drawn('fontSize')), parseFloat(drawn('lineHeight')));
      },
      dataset: {},
      hasAttribute: (name: string) => flags.has(name),
      setAttribute: (name: string) => flags.add(name),
      removeAttribute: (name: string) => flags.delete(name),
      style: Object.assign(sizes, {
        setProperty: (name: string, value: string) => styles.set(name, value),
        removeProperty: (name: string) => styles.delete(name),
      }),
    };
    vi.stubGlobal('getComputedStyle', () => ({ fontSize: drawn('fontSize'), lineHeight: drawn('lineHeight') }));
    return { line, styles, flags, fit: () => fitElement(line as unknown as HTMLElement) };
  }

  it.each([
    [45, 3],
    [46, 3],
    [50, 3],
    [53, 3],
    [59, 3],
    [60, 4],
    [72, 4],
  ])('in a box %i px tall paints %i whole lines and nothing of the next', (box, lines) => {
    const { styles, flags, fit } = lineIn(box, words(40, 'question'));
    fit();
    expect(flags).toContain('data-over');
    expect(styles.get('-webkit-line-clamp')).toBe(String(lines));
    expect(styles.get('clip-path')).toBe(`inset(0 0 calc(100% - ${lines * 15}px) 0)`);
  });

  it('is clipped no more once the whole of it fits', () => {
    const { line, styles, flags, fit } = lineIn(53, words(40, 'question'));
    fit();
    line.text = 'Running checks';
    fit();
    expect(flags).not.toContain('data-over');
    expect([...styles.keys()]).toEqual([]);
  });
});
