import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFoldMemory } from './footer-folds';
import { contentWidth, foldFooter, watchFooter, widthOf } from './use-footer-fold';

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

  it('counts a flow chip as its icon in each footer that keeps to one row, so no other chip folds for its words', () => {
    const rule = /:is\(([^{]*)\)\[data-fold-measuring\] > \.ui-chip\.tile-flow-chip \{([^}]*)\}/.exec(css);
    const oneRow = ['.porthole-meta', '.shelf-tile-band', ".hybrid-tile-agent[data-huddle][data-tile-state='needs-you'] .hybrid-tile-footer"];
    expect(rule?.[1]?.split(', ')).toEqual(oneRow);
    expect(rule?.[2]).toMatch(/[^-]width: var\(--size-chip\);\s*min-width: var\(--size-chip\);/);
    // After the chip's own rule, which lets it shrink and weighs less.
    expect(rule?.index).toBeGreaterThan(css.indexOf('.ui-chip.tile-flow-chip {'));
  });
});

describe('what a footer remembers of its folds', () => {
  const remembered = { count: 1, hover: false, detail: false, plus: false };
  let resized: () => void;
  let restyled: () => void;
  let fontLoaded: (() => void) | undefined;
  let fontsReady: () => void;

  beforeEach(() => {
    const observer = (made: (callback: () => void) => void) =>
      class {
        constructor(callback: () => void) {
          made(callback);
        }
        observe() {}
        disconnect() {}
      };
    vi.stubGlobal('ResizeObserver', observer((callback) => (resized = callback)));
    vi.stubGlobal('MutationObserver', observer((callback) => (restyled = callback)));
    const fonts = {
      ready: new Promise<void>((resolve) => (fontsReady = resolve)),
      addEventListener: (_: string, listener: () => void) => (fontLoaded = listener),
      removeEventListener: () => (fontLoaded = undefined),
    };
    vi.stubGlobal('document', { documentElement: {}, head: {}, fonts });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A footer watched, with a fold remembered since; `fold` notes what was remembered as it was called. */
  const watched = () => {
    const element = { clientWidth: 240 };
    const memory = createFoldMemory();
    const width = { current: 0 };
    const known: boolean[] = [];
    memory.set('before', remembered);
    const stop = watchFooter(element as HTMLElement, memory, width, () => known.push(memory.get('now') !== undefined));
    const before = memory.get('before');
    memory.set('now', remembered);
    return { element, memory, width, known, stop, before };
  };

  it('starts empty with each footer drawn, as another design draws another', () => {
    const { before, width } = watched();
    expect(before).toBeUndefined();
    expect(width.current).toBe(240);
  });

  it.each([
    ['the fonts are ready', () => fontsReady()],
    ['a font loads later', () => fontLoaded!()],
    ['the theme or a style sheet changes', () => restyled()],
  ])('is forgotten before it folds again when %s', async (_, change) => {
    const { known } = watched();
    change();
    await Promise.resolve();
    expect(known).toEqual([false]);
  });

  it('is kept as its width changes, which it is remembered under', () => {
    const { element, width, known } = watched();
    resized();
    expect(known).toEqual([]);
    element.clientWidth = 300;
    resized();
    expect(known).toEqual([true]);
    expect(width.current).toBe(300);
  });

  it('is watched no more once the footer goes', async () => {
    const { known, stop } = watched();
    stop();
    fontsReady();
    await Promise.resolve();
    expect(fontLoaded).toBeUndefined();
    expect(known).toEqual([]);
  });
});

describe('folding a footer', () => {
  /** Just what folding asks of an element. Each read of a child's width is counted, as it is what lays the page out. */
  class FakeElement {
    children: FakeElement[] = [];
    clientWidth = 0;
    dataset: Record<string, string> = {};
    tile: FakeElement | null = null;
    /** What the tile is just now: under the pointer, holding the focus. */
    states: string[] = [];
    reads = 0;
    private readonly attributes = new Set<string>();
    textContent: string;
    private readonly wide: number;
    constructor(textContent = '', wide = 0, ...attributes: string[]) {
      this.textContent = textContent;
      this.wide = wide;
      for (const attribute of attributes) this.attributes.add(attribute);
    }
    get offsetWidth() {
      this.reads++;
      return this.wide;
    }
    getAttribute(name: string) {
      return this.attributes.has(name) ? '' : null;
    }
    hasAttribute(name: string) {
      return this.attributes.has(name);
    }
    setAttribute(name: string) {
      this.attributes.add(name);
    }
    removeAttribute(name: string) {
      this.attributes.delete(name);
    }
    toggleAttribute(name: string) {
      if (!this.attributes.delete(name)) this.attributes.add(name);
    }
    querySelector(selector: string): FakeElement | null {
      const name = selector.slice(1, -1);
      return this.children.find((child) => child.hasAttribute(name)) ?? null;
    }
    closest() {
      return this.tile;
    }
    matches(selector: string) {
      return this.states.some((state) => selector.includes(state));
    }
  }

  beforeEach(() => {
    vi.stubGlobal('window', { devicePixelRatio: 2 });
    vi.stubGlobal('getComputedStyle', () => ({ paddingLeft: '0px', paddingRight: '0px', columnGap: '0px' }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A footer with room for two of its three badges, folding the last first, and its "+N". */
  const drawn = () => {
    const badges = [new FakeElement('one', 100), new FakeElement('two', 100), new FakeElement('three', 100)];
    const plus = new FakeElement('+1', 30, 'data-folded-chip');
    const footer = new FakeElement();
    footer.children = [...badges, plus];
    footer.clientWidth = 240;
    footer.tile = new FakeElement();
    const memory = createFoldMemory();
    const remembered = vi.spyOn(memory, 'set');
    const width = { current: 240 };
    const says = { key: 'working', badges: 3, ranking: [2, 1, 0], plusShown: false, plusFrom: 0 };
    /** Folds it, and says how many folded, which of its children are hidden, and whether it measured. */
    const fold = (key = says.key) => {
      const before = badges[0]!.reads;
      const folded = foldFooter(footer as unknown as HTMLElement, { ...says, key }, memory, width);
      return { folded, hidden: footer.children.filter((child) => child.hasAttribute('data-folded')).map((child) => child.textContent), measured: badges[0]!.reads > before };
    };
    return { badges, footer, tile: footer.tile, width, remembered, fold };
  };

  const asMeasured = { folded: 1, hidden: ['three'], measured: true };

  it('measures the same words at the same width once, and hides the same children the second time', () => {
    const { fold } = drawn();
    expect(fold()).toEqual(asMeasured);
    expect(fold()).toEqual({ ...asMeasured, measured: false });
  });

  it('hides what it remembers of the words it goes back to, whatever was hidden in between', () => {
    const { badges, footer, fold } = drawn();
    fold();
    footer.children = [badges[0]!, badges[1]!, footer.children[3]!];
    expect(fold('waiting')).toEqual({ folded: 0, hidden: ['+1'], measured: true });
    footer.children = [...badges, footer.children[2]!];
    expect(fold()).toEqual({ ...asMeasured, measured: false });
  });

  it('measures again when a child’s words change under the same key', () => {
    const { badges, fold } = drawn();
    fold();
    badges[1]!.textContent = 'two more';
    expect(fold()).toEqual(asMeasured);
  });

  it('measures again at another width', () => {
    const { footer, width, fold } = drawn();
    fold();
    footer.clientWidth = width.current = 300;
    expect(fold()).toEqual({ folded: 0, hidden: ['+1'], measured: true });
  });

  it('measures again at another interface size, which zooms the page and so changes its pixel ratio', () => {
    const { fold } = drawn();
    fold();
    vi.stubGlobal('window', { devicePixelRatio: 2.5 });
    expect(fold()).toEqual(asMeasured);
  });

  it.each([
    ['is under the pointer', ({ tile }: ReturnType<typeof drawn>) => tile.states.push(':hover')],
    ['holds the focus', ({ tile }: ReturnType<typeof drawn>) => tile.states.push(':focus-within')],
  ])('measures each time while its tile %s, and remembers none of it', (_, change) => {
    const footer = drawn();
    change(footer);
    expect(footer.fold()).toEqual(asMeasured);
    expect(footer.fold()).toEqual(asMeasured);
    expect(footer.remembered).not.toHaveBeenCalled();
  });

  it('measures once with an open pull request’s chip in it, whose state is not the tile’s', () => {
    const { badges, fold } = drawn();
    badges[0]!.setAttribute("data-state='open'");
    expect(fold()).toEqual(asMeasured);
    expect(fold()).toEqual({ ...asMeasured, measured: false });
  });
});
