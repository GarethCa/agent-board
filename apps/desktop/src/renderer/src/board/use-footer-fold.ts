import { useCallback, useLayoutEffect, useRef, useState, type RefCallback } from 'react';
import { onRestyle } from './on-restyle';
import { FOOTER_LINES, footerFold, type FooterItem } from './tile-footer';

/**
 * Keeps a tile's footer to its one line (`FOOTER_LINES`): the lowest-ranked badges fold into the "+N" chip, which is the child
 * with `data-folded-chip` (always drawn, so it can be measured; hidden while nothing it holds is folded). The first `badges`
 * children are badges and `ranking` their indexes in the order they fold (see `foldRanking`); any later child that can
 * fold carries `data-fold-rank` (see `EXTRA_FOLD_RANK`, the lower folding first); a button shown only on hover
 * (`data-on-hover`) gives way before any of them, quietly (see `footerFold`); a huddle's crew row (`data-crew`) ranks above
 * every badge, and draws tight (`data-tight`: one robot and a "+N") only when the line is still too long with them all
 * folded; when even that is too long, the footer is `data-squeezed`, and keeps to its line with its state word cut short
 * (see `footerFold`). The rest stay. `plusShown` is whether pull requests past the second are in the chip already, and the
 * "+N" shows only once a child ranked `plusFrom` or above has folded (a huddle's band: its pull request). It
 * measures with every child showing at its natural width, then hides the folded ones with `data-folded`, before the
 * browser paints, so nothing flickers. It measures again whenever `key` (what the footer says) or the footer's width
 * changes, and when the page restyles (`onRestyle`), and returns how many badges and chips folded.
 */
export function useFooterFold({ key, badges, ranking, plusShown, plusFrom = 0 }: { key: string; badges: number; ranking: number[]; plusShown: boolean; plusFrom?: number }): { ref: RefCallback<HTMLElement>; folded: number } {
  const footer = useRef<HTMLElement | null>(null);
  const latest = useRef({ badges, ranking, plusShown, plusFrom });
  latest.current = { badges, ranking, plusShown, plusFrom };
  const [folded, setFolded] = useState(0);

  const fold = useCallback(() => {
    const element = footer.current;
    if (element === null) return;
    const { badges, ranking, plusShown, plusFrom } = latest.current;
    const children = [...element.children] as (HTMLElement | SVGElement)[];
    const rankOf = (child: HTMLElement | SVGElement, index: number): number | undefined => {
      if (child.dataset.foldRank !== undefined) return Number(child.dataset.foldRank);
      const rank = index < badges ? ranking.indexOf(index) : -1;
      return rank >= 0 ? rank : undefined;
    };
    // Everything showing, so each child has its own width.
    for (const child of children) child.removeAttribute('data-folded');
    // Each child at its natural width, none shrunk: a footer that doesn't wrap squeezes its state word to fit, which
    // would hide that the line is too long.
    element.setAttribute('data-fold-measuring', '');
    element.removeAttribute('data-squeezed');
    const crew = children.find((child) => child.hasAttribute('data-crew'));
    crew?.removeAttribute('data-tight');
    const items: FooterItem[] = children.map((child, index) => {
      const width = widthOf(child);
      if (child.hasAttribute('data-folded-chip')) return { kind: 'plus', width };
      if (child === crew) {
        child.setAttribute('data-tight', '');
        const tightWidth = widthOf(child);
        child.removeAttribute('data-tight');
        return { kind: 'crew', width, tightWidth };
      }
      if (child.hasAttribute('data-on-hover')) return { kind: 'hover', width };
      const rank = rankOf(child, index);
      return rank === undefined ? { kind: 'fixed', width } : { kind: 'badge', width, rank };
    });
    element.removeAttribute('data-fold-measuring');
    const style = getComputedStyle(element);
    const { hoverHidden, folded: count, crewTight, squeezed } = footerFold({ items, available: contentWidth(element.clientWidth, style), gap: parseFloat(style.columnGap) || 0, maxLines: FOOTER_LINES, plusShown, plusFrom });
    const foldable = children.flatMap((child, index) => {
      const rank = rankOf(child, index);
      return rank === undefined ? [] : [{ child, rank }];
    });
    const gone = foldable.sort((a, b) => a.rank - b.rank).slice(0, count);
    for (const { child } of gone) child.setAttribute('data-folded', '');
    if (hoverHidden) for (const child of children) if (child.hasAttribute('data-on-hover')) child.setAttribute('data-folded', '');
    if (crewTight) crew?.setAttribute('data-tight', '');
    if (squeezed) element.setAttribute('data-squeezed', '');
    if (!plusShown && !gone.some(({ rank }) => rank >= plusFrom)) element.querySelector('[data-folded-chip]')?.setAttribute('data-folded', '');
    setFolded(count);
  }, []);

  // Not on the width alone: a badge's text or the state pill changing can need another line.
  useLayoutEffect(fold, [fold, key]);
  const ref = useCallback<RefCallback<HTMLElement>>(
    (element) => {
      footer.current = element;
      if (element === null) return;
      let width = element.clientWidth;
      const observer = new ResizeObserver(() => {
        if (element.clientWidth === width) return;
        width = element.clientWidth;
        fold();
      });
      observer.observe(element);
      // Its own width can stay while its children's change: fonts that load later, or a style sheet, design or theme set
      // after it first folded. Fold again then, as `useShrinkingLine` fits again.
      const unwatch = onRestyle(fold);
      return () => {
        observer.disconnect();
        unwatch();
      };
    },
    [fold],
  );
  return { ref, folded };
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
