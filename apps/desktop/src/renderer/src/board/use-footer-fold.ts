import { useCallback, useLayoutEffect, useRef, useState, type RefCallback } from 'react';
import { createFoldMemory, footerMeasureKey, type FoldMemory, type FooterFolds } from './footer-folds';
import { onRestyle } from './on-restyle';
import { FOOTER_LINES, footerFold, foldsDetail, foldsPlus, type FooterItem } from './tile-footer';

/**
 * Keeps a tile's footer to its one line (`FOOTER_LINES`): the lowest-ranked badges fold into the "+N" chip, which is the child
 * with `data-folded-chip` (always drawn, so it can be measured; hidden while nothing it holds is folded). The first `badges`
 * children without a rank of their own are badges and `ranking` their indexes in the order they fold (see `foldRanking`); any
 * other child that can fold, among them or after, carries `data-fold-rank` (see `EXTRA_FOLD_RANK`, the lower folding first); a button shown only on hover
 * (`data-on-hover`) gives way before any of them, quietly (see `footerFold`). The rest stay. `plusShown` is whether pull requests past the second are in the chip already, and the
 * "+N" shows only once a child ranked `plusFrom` or above has folded (a huddle's band: its pull request). It
 * hides a chip's part marked `data-fold-detail` when the row is still too long (see `foldsDetail`), then a "+N" marked
 * `data-fold-plus` (see `foldsPlus`). It
 * measures with every child showing at its natural width, then hides the folded ones with `data-folded`, before the
 * browser paints, so nothing flickers. It folds again whenever `key` (what the footer says) or the footer's width
 * changes, as it did the last time it said that at that width (`createFoldMemory`), else as it measures; it measures
 * afresh when the page restyles (`onRestyle`). It returns how many badges and chips folded.
 */
export function useFooterFold({ key, badges, ranking, plusShown, plusFrom = 0 }: { key: string; badges: number; ranking: number[]; plusShown: boolean; plusFrom?: number }): { ref: RefCallback<HTMLElement>; folded: number } {
  const footer = useRef<HTMLElement | null>(null);
  const latest = useRef({ key, badges, ranking, plusShown, plusFrom });
  latest.current = { key, badges, ranking, plusShown, plusFrom };
  const [folded, setFolded] = useState(0);

  const memory = useRef<FoldMemory>(undefined);
  memory.current ??= createFoldMemory();
  /** The footer's width when it was last read, which the page was laid out for already. */
  const width = useRef(0);

  const fold = useCallback(() => {
    const element = footer.current;
    if (element === null) return;
    setFolded(foldFooter(element, latest.current, memory.current!, width));
  }, []);

  // Not on the width alone: a badge's text or the state pill changing can need another line.
  useLayoutEffect(fold, [fold, key]);
  const ref = useCallback<RefCallback<HTMLElement>>(
    (element) => {
      footer.current = element;
      if (element === null) return;
      return watchFooter(element, memory.current!, width, fold);
    },
    [fold],
  );
  return { ref, folded };
}

/** What a footer says and which of its children fold, as its tile gives them to `useFooterFold`. */
type FooterSays = Required<Parameters<typeof useFooterFold>[0]>;

/**
 * Folds the footer as `memory` has it for the same words at the same width, else as it measures, which it then remembers.
 * `width` is the footer's when it was last read. Returns how many badges and chips folded.
 */
export function foldFooter(element: HTMLElement, says: FooterSays, memory: FoldMemory, width: { current: number }): number {
  const tile = element.closest<HTMLElement>('.hybrid-tile');
  // A tile under the pointer or holding the focus can hide a chip for its button: that fold is for then alone.
  const passing = tile?.matches(':is(:hover, :focus-within)') === true;
  const words = [...element.children].filter((child) => !child.hasAttribute('data-folded-chip')).map((child) => `${child.getAttribute('class') ?? ''} ${child.textContent}`);
  const measureKey = () => footerMeasureKey({ ...says, words, huddle: tile?.dataset.huddle !== undefined, width: width.current, scale: window.devicePixelRatio });
  const known = passing ? undefined : memory.get(measureKey());
  const now = known ?? measureFolds(element, says);
  if (known === undefined) {
    // The page is laid out by now, so this costs nothing, and a width that changed since is the one it was measured at.
    width.current = element.clientWidth;
    if (!passing) memory.set(measureKey(), now);
  }
  showFolds(element, says, now);
  return now.count;
}

type FoldRanks = Omit<FooterSays, 'key'>;

/** The footer's children that can fold, each with its rank. */
function foldable(element: HTMLElement, { badges, ranking }: FoldRanks): Map<Element, number> {
  const children = [...element.children] as (HTMLElement | SVGElement)[];
  const unranked = children.filter((child) => child.dataset.foldRank === undefined);
  return new Map(
    children.flatMap((child): [Element, number][] => {
      if (child.dataset.foldRank !== undefined) return [[child, Number(child.dataset.foldRank)]];
      const index = unranked.indexOf(child);
      const rank = index < badges ? ranking.indexOf(index) : -1;
      return rank >= 0 ? [[child, rank]] : [];
    }),
  );
}

/** What the footer folds, measured with everything showing, which it leaves so. */
function measureFolds(element: HTMLElement, ranks: FoldRanks): FooterFolds {
  const children = [...element.children];
  const rankOf = foldable(element, ranks);
  // Everything showing, so each child has its own width.
  const detail = element.querySelector('[data-fold-detail]');
  for (const child of [...children, detail]) child?.removeAttribute('data-folded');
  // Each child at its natural width, none shrunk: a footer that doesn't wrap squeezes its state word to fit, which
  // would hide that the line is too long.
  element.setAttribute('data-fold-measuring', '');
  const items: FooterItem[] = children.map((child) => {
    const width = widthOf(child);
    if (child.hasAttribute('data-folded-chip')) return { kind: 'plus', width };
    if (child.hasAttribute('data-on-hover')) return { kind: 'hover', width };
    const rank = rankOf.get(child);
    return rank === undefined ? { kind: 'fixed', width } : { kind: 'badge', width, rank };
  });
  const detailWidth = detail === null ? 0 : widthOf(detail);
  element.removeAttribute('data-fold-measuring');
  const style = getComputedStyle(element);
  const { plusShown, plusFrom } = ranks;
  const fit = { items, available: contentWidth(element.clientWidth, style), gap: parseFloat(style.columnGap) || 0, maxLines: FOOTER_LINES, plusShown, plusFrom };
  const { hoverHidden, folded: count } = footerFold(fit);
  return { count, hover: hoverHidden, detail: detail !== null && foldsDetail(fit, count), plus: foldsPlus(fit, count, detailWidth) };
}

/** Hides what `folds` says and shows the rest, touching only what changes. */
function showFolds(element: HTMLElement, ranks: FoldRanks, folds: FooterFolds): void {
  const { plusShown, plusFrom } = ranks;
  const gone = [...foldable(element, ranks)].sort(([, a], [, b]) => a - b).slice(0, folds.count);
  const hidden = new Set<Element | null>(gone.map(([child]) => child));
  const detail = element.querySelector('[data-fold-detail]');
  if (folds.detail) hidden.add(detail);
  if (folds.plus) hidden.add(element.querySelector('[data-fold-plus]'));
  if (folds.hover) for (const child of element.children) if (child.hasAttribute('data-on-hover')) hidden.add(child);
  if (!plusShown && !gone.some(([, rank]) => rank >= plusFrom)) hidden.add(element.querySelector('[data-folded-chip]'));
  for (const child of [...element.children, detail]) {
    if (child !== null && child.hasAttribute('data-folded') !== hidden.has(child)) child.toggleAttribute('data-folded');
  }
}

/**
 * Folds the footer again as its width changes, and measures it afresh as the page restyles: its own width can stay while
 * its children's change, with fonts that load later, or a style sheet, design or theme set after it first folded, as
 * `useShrinkingLine` fits again. Returns the call that stops watching.
 */
export function watchFooter(element: HTMLElement, memory: FoldMemory, width: { current: number }, fold: () => void): () => void {
  // What another element folded to, in another design, says nothing of this one.
  memory.clear();
  width.current = element.clientWidth;
  const observer = new ResizeObserver(() => {
    if (element.clientWidth === width.current) return;
    width.current = element.clientWidth;
    fold();
  });
  observer.observe(element);
  const unwatch = onRestyle(() => {
    memory.clear();
    fold();
  });
  return () => {
    observer.disconnect();
    unwatch();
  };
}

/** The room its children have: its width inside its padding (a Shelf band's padding takes from the row, Classic's footer has none). */
export function contentWidth(clientWidth: number, style: Pick<CSSStyleDeclaration, 'paddingLeft' | 'paddingRight'>): number {
  return clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
}

/**
 * A child's width as laid out, unscaled by the board's zoom. A bare <svg> (a Shelf band's glyph) has no `offsetWidth`, and
 * an undefined width read as fitting, so nothing folded: it reads its used width instead.
 */
export function widthOf(child: Element, computed: (element: Element) => Pick<CSSStyleDeclaration, 'width'> = getComputedStyle): number {
  const { offsetWidth } = child as Partial<HTMLElement>;
  return typeof offsetWidth === 'number' ? offsetWidth : parseFloat(computed(child).width) || 0;
}
