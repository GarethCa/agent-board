import { useLayoutEffect, useRef, type RefObject } from 'react';

/** How much of its line what the tile is for can lose before its letters are cut: the space under them. */
const LINE_SLACK = 3;

/** What a tile gives up to make room: the name's second line, what the tile is for (its about line), its branch's line, and the row itself. */
const GIVES = ['data-short-name', 'data-no-about', 'data-no-branch', 'data-no-command'] as const;

/** The time beside its state, which goes first, and only where that saves its footer a row: a step is tried with it, then without. */
const NO_WHEN = 'data-no-when';

/** What it gives up for a part that never shrinks, from nothing on: the first that leaves room for the rest is kept. The row goes only once the lines over it can't make room. */
const STEPS: readonly (readonly (typeof GIVES)[number][])[] = [
  [],
  ['data-short-name'],
  ['data-short-name', 'data-no-about'],
  ['data-short-name', 'data-no-about', 'data-no-branch'],
  ['data-no-command'],
  ['data-short-name', 'data-no-command'],
  ['data-short-name', 'data-no-about', 'data-no-command'],
  GIVES,
];

/** What it gives up with no such part, for its lines and its footer: what it is for, then its branch's line, never the name, which says which agent it is. */
const LINE_STEPS: typeof STEPS = [[], ['data-no-about'], ['data-no-about', 'data-no-branch']];

/** The same where the branch's line warns that the agent isn't isolated, which always shows: there the name's second line goes instead. */
const WARNED_LINE_STEPS: typeof STEPS = [[], ['data-no-about'], ['data-short-name', 'data-no-about']];

/** What a tile tries in turn, each with the time beside its state and then without. `warned` is whether its branch's line warns that it isn't isolated. */
export const roomSteps = (fixed: boolean, warned: boolean): readonly (readonly string[])[] =>
  (fixed ? STEPS : warned ? WARNED_LINE_STEPS : LINE_STEPS).flatMap((each) => [each, [NO_WHEN, ...each]]);

/** A tile's plain status, which gives way before all else. Any other text (what it asks, its flag, its notice, a row with buttons) is why it needs you, and keeps a line. */
const PLAIN = '.hybrid-tile-description, .hybrid-tile-now';

/** Whether the tile's footer is pushed down past its place, into the space under it. What the tile says has a least height, so by itself it never shows that the tile is too full. */
function footerPushed(tile: Element): boolean {
  const footer = tile.querySelector<HTMLElement>(':scope > .hybrid-tile-footer');
  if (footer === null) return false;
  return footer.offsetTop + footer.offsetHeight > tile.clientHeight - parseFloat(getComputedStyle(tile).paddingBottom) + 1;
}

/**
 * Keeps the line under a tile's name (what it is for) whole or gone, never cut through its letters, and its footer in its
 * place. While `fixed`, it also
 * makes room for what the tile says that never shrinks (the row of the command it runs, a question's chip, a row's
 * buttons) and for a line of why it needs you. The ref is for the element that holds them. Its
 * plain status goes first, then what `STEPS` says, in that order. Otherwise the time goes, then that line, then its
 * branch's, and the name keeps both its lines (`LINE_STEPS`). It fits again whenever the tile or a part of it changes
 * size, and when a part or what it says comes or goes, not as the row's clock ticks. Where a question's chip leaves no line for the
 * question even with all given up, the chip alone asks, and the lines stay. Each fit starts from nothing given up, and
 * what it measures is not changed by the text fitted under it, so the same tile always ends the same way: a fit that its
 * own change of size sets off changes nothing.
 */
export function useTileRoom(fixed: boolean): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const said = ref.current;
    const tile = said?.closest('.hybrid-tile-agent');
    if (said === null || tile == null) return;
    const give = (step: readonly string[]) => {
      for (const each of [NO_WHEN, ...GIVES]) tile.toggleAttribute(each, step.includes(each));
    };
    const fit = () => {
      // With no command's row, the lines stay beside a question's chip: it asks alone unless there is room for both.
      const runs = said.querySelector(':scope > .hybrid-tile-command') !== null;
      const warned = tile.querySelector(':scope > .hybrid-tile-branch > .hybrid-tile-shared') !== null;
      for (const chipAsks of runs ? [false, true] : [true]) {
        for (const step of roomSteps(fixed, warned)) {
          give(step);
          if (!aboutCut(tile) && !footerPushed(tile) && (!fixed || roomNeeded(said, chipAsks) <= said.clientHeight)) return;
        }
      }
    };
    const sizes = new ResizeObserver(fit);
    const parts = new MutationObserver(() => {
      watch();
      fit();
    });
    const watch = () => {
      sizes.disconnect();
      parts.disconnect();
      for (const part of [tile, ...tile.children]) sizes.observe(part);
      // A line of the tile's own (its branch, a warning) can come with no other part changing size.
      parts.observe(tile, { childList: true });
      parts.observe(said, { childList: true });
      // One text can take another's element, so what kind it is shows in its class.
      for (const part of said.children) parts.observe(part, { attributes: true, attributeFilter: ['class'] });
    };
    watch();
    fit();
    return () => {
      sizes.disconnect();
      parts.disconnect();
      give([]);
    };
  }, [fixed]);
  return ref;
}

/** Whether the line under the name is cut through its letters. One with nothing to say (a huddle's, where its task is its name) has no height, and isn't. */
export function aboutCut(tile: Element): boolean {
  const about = tile.querySelector(':scope > .hybrid-tile-about');
  if (about === null || about.textContent === '' || getComputedStyle(about).display === 'none') return false;
  return about.clientHeight < parseFloat(getComputedStyle(about).lineHeight) - LINE_SLACK;
}

/** The least height what the tile says can take: its fixed parts, and a line of why it needs you, unless its question's chip asks for it. */
function roomNeeded(said: Element, chipAsks: boolean): number {
  const chip = said.querySelector(':scope > .quick-ask-row') !== null;
  const heights: number[] = [];
  for (const part of said.children) {
    if (!(part instanceof HTMLElement) || part.hasAttribute('data-yields')) continue;
    const style = getComputedStyle(part);
    if (style.display === 'none') continue;
    if (part.matches('.hybrid-tile-body')) {
      if (!part.matches(PLAIN) && !(chip && chipAsks)) heights.push(leastBody(part));
    } else {
      // The row's own margin only takes back the gap of a text that is gone, which is not counted here.
      const margins = part.matches('.hybrid-tile-command') ? 0 : parseFloat(style.marginTop) + parseFloat(style.marginBottom);
      heights.push(part.offsetHeight + margins);
    }
  }
  const gap = parseFloat(getComputedStyle(said).rowGap) || 0;
  return heights.reduce((sum, height) => sum + height, 0) + gap * Math.max(0, heights.length - 1);
}

/** One line of a tile's text, which can do without its padding; with buttons beside it, the padding too, so none is cut. */
function leastBody(body: HTMLElement): number {
  const line = parseFloat(getComputedStyle(body.querySelector('.hybrid-tile-text') ?? body).lineHeight);
  const buttons = [...body.querySelectorAll('button')].map((button) => button.offsetHeight);
  if (buttons.length === 0) return line;
  // Read as the stylesheet has it: `useFittedLines` may have taken the padding for want of room.
  const tight = body.hasAttribute('data-tight');
  body.removeAttribute('data-tight');
  const { paddingTop, paddingBottom } = getComputedStyle(body);
  const padding = parseFloat(paddingTop) + parseFloat(paddingBottom);
  body.toggleAttribute('data-tight', tight);
  return Math.max(line + padding, ...buttons);
}
