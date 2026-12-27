// A list that scrolls inside its card shows it: which of its edges have rows past them, for the CSS to fade, and where to
// cut it so its last row shows whole.
import { useCallback, useRef } from 'react';

/** Which edges of a list have rows past them, for its fade: none when it all fits. */
export type FadeEdges = 'top' | 'bottom' | 'both';

/** A pixel or so of rounding is not a row past the edge. */
const SLACK = 1;

/** Which edges of a scrolled list have rows past them, from its scroll position and its sizes. */
export function fadeEdges({ scrollTop, clientHeight, scrollHeight }: { scrollTop: number; clientHeight: number; scrollHeight: number }): FadeEdges | undefined {
  const above = scrollTop > SLACK;
  const below = scrollTop + clientHeight < scrollHeight - SLACK;
  return above && below ? 'both' : above ? 'top' : below ? 'bottom' : undefined;
}

/**
 * The height a list `room` tall is cut to so its last row in view shows whole, from where each row ends (`bottoms`, in
 * order, from the list's top): the end of the last row that fits. A list that fits, or whose first row is taller than
 * its room, is left as it is (undefined), and so is one the cut would leave shorter than `least`.
 */
export function wholeRowsHeight(room: number, bottoms: readonly number[], least = 0): number | undefined {
  const last = bottoms.at(-1);
  if (last === undefined || last <= room + SLACK) return undefined;
  const cut = bottoms.filter((bottom) => bottom <= room + SLACK).at(-1);
  return cut === undefined || cut < least ? undefined : cut;
}

/**
 * Whether a list with `room` above its foot can keep the foot in view: it fits there, or is cut to no less than `least`.
 * With less, the foot scrolls with the rows, so every row can still be seen whole.
 */
export function keepsFoot(room: number, bottoms: readonly number[], least: number): boolean {
  const last = bottoms.at(-1);
  return last === undefined || last <= room + SLACK || wholeRowsHeight(room, bottoms, least) !== undefined;
}

/** What a list that scrolls inside its card also does, beyond its fade. */
interface ScrollFadeOptions {
  /**
   * Cut to its last row that shows whole when it runs past its room, so no sliver of the next row shows. A selector
   * says which of its children are rows to end on, where it has others too, such as a menu's lines and headings.
   */
  whole?: boolean | string;
  /** Never cut shorter than its tallest row and the fade at both its edges (its `scroll-padding`), so each row can be scrolled clear of them. */
  roomForRow?: boolean;
  /**
   * The rows under the list that stay in view as it scrolls: a selector for their box, which is beside the list, or its
   * last child while they scroll with it. `onScrolls` is told which it is to be, as its room changes.
   */
  foot?: { box: string; onScrolls(scrolls: boolean): void };
  /** Told how many rows (a row as tall as its shortest `.listcard-row`) its room holds, as that changes. */
  onRows?(rows: number): void;
}

/** Where each of a list's rows ends, from its top: in the list's own pixels, which the board's zoom does not scale. `rows` picks which of its children count. */
export const rowBottoms = (element: HTMLElement, rows = '*'): number[] =>
  [...element.children].filter((row) => row.matches(rows)).map((row) => (row as HTMLElement).offsetTop - element.offsetTop + (row as HTMLElement).offsetHeight);

/** The least height a list is cut to: its tallest row, clear of the fade at both edges. */
function leastHeight(element: HTMLElement, rows: string, foot: Element | null): number {
  const heights = [...element.children].filter((row) => row !== foot && row.matches(rows)).map((row) => (row as HTMLElement).offsetHeight);
  const fade = Number.parseFloat(getComputedStyle(element).scrollPaddingTop) || 0;
  return Math.max(0, ...heights) + 2 * fade;
}

/**
 * A ref for a list that scrolls inside its card: it marks `data-fade` with the edges that have rows past them, so the
 * CSS fades them out. It reads again as the list scrolls, as the card or a row is resized, as rows come and go,
 * and as a menu's room in the window changes.
 */
export function useScrollFade<Element extends HTMLElement>({ whole = false, roomForRow = false, foot, onRows }: ScrollFadeOptions = {}): (element: Element | null) => (() => void) | undefined {
  const told = useRef(onRows);
  told.current = onRows;
  const footed = useRef(foot);
  footed.current = foot;
  return useCallback(
    (element: Element | null) => {
      if (element === null) return undefined;
      let rows: number | undefined;
      const measure = () => {
        if (!whole && told.current === undefined) return;
        const { scrollTop } = element;
        // Its room is its height uncut: the card's, less its head and foot.
        element.style.maxHeight = '';
        const room = element.clientHeight;
        if (whole !== false) {
          const rows = whole === true ? '*' : whole;
          const bottoms = rowBottoms(element, rows);
          const box = footed.current === undefined ? null : (element.parentElement?.querySelector<HTMLElement>(footed.current.box) ?? null);
          const least = roomForRow ? leastHeight(element, rows, box) : 0;
          const cut = wholeRowsHeight(room, bottoms, least);
          if (box !== null) {
            const scrolls = box.parentElement === element;
            // Scrolling with the rows, it goes back under them when all fits, or with a little room to spare: at the very
            // edge, a pixel's rounding would send it to and fro.
            const keeps = scrolls ? element.scrollHeight <= room || keepsFoot(room - box.offsetHeight - 2 * SLACK, bottoms.slice(0, -1), least) : keepsFoot(room, bottoms, least);
            if (keeps === scrolls) footed.current?.onScrolls(!keeps);
          }
          if (cut !== undefined) element.style.maxHeight = `${cut}px`;
        }
        // Uncut for a moment, a list scrolled to its end has less to scroll, and the page moves it back: it stays where it was.
        if (element.scrollTop !== scrollTop) element.scrollTop = scrollTop;
        // A row's height is its shortest one's: on the selected card a long row wraps in full, and the count stays put.
        const heights = [...element.querySelectorAll<HTMLElement>(':scope > .listcard-row')].map((each) => each.offsetHeight).filter((height) => height > 0);
        const row = heights.length > 0 ? Math.min(...heights) : 0;
        const fit = row > 0 ? Math.floor(room / row) : undefined;
        if (fit !== undefined && fit !== rows) told.current?.((rows = fit));
      };
      const mark = () => {
        const edges = fadeEdges(element);
        if (edges === undefined) delete element.dataset.fade;
        else element.dataset.fade = edges;
      };
      const read = () => {
        measure();
        mark();
      };
      element.addEventListener('scroll', mark, { passive: true });
      // Its rows too: a row that wraps in full on the selected card grows the list without a change to the page. And
      // its card, which a resize changes, as a list cut short does not grow with it.
      const resized = new ResizeObserver(read);
      const watch = () => [element, element.parentElement, ...element.children].forEach((each) => each !== null && resized.observe(each));
      watch();
      read();
      const changed = new MutationObserver(() => {
        watch();
        read();
      });
      changed.observe(element, { childList: true, subtree: true, characterData: true });
      // The room Radix gives a menu is in its wrapper's style. More of it (the window made taller) does not grow a menu
      // whose list is cut short, so no resize tells of it.
      const wrapper = element.closest('[data-radix-popper-content-wrapper]');
      if (wrapper !== null) changed.observe(wrapper, { attributes: true, attributeFilter: ['style'] });
      return () => {
        element.removeEventListener('scroll', mark);
        resized.disconnect();
        changed.disconnect();
      };
    },
    [whole, roomForRow],
  );
}
