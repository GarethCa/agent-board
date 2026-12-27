import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** One of a zone tab's chips that can fold into its ⋯ menu, and its width on the tab. */
export interface FoldingChip {
  key: string;
  width: number;
}

/**
 * Which of a zone tab's `chips` fold into ⋯ for the tab to fit in `room`: from the first (the least needed),
 * only as many as it takes. `rest` is the width of the rest of the tab, its name in full, and `gap` the space before
 * each chip. With every chip folded and still no fit, the name gives way, cut short with an ellipsis.
 */
export function chipsToFold(room: number, rest: number, chips: readonly FoldingChip[], gap: number): ReadonlySet<string> {
  const folded = new Set<string>();
  let width = chips.reduce((sum, chip) => sum + chip.width + gap, rest);
  for (const chip of chips) {
    if (width <= room) break;
    folded.add(chip.key);
    width -= chip.width + gap;
  }
  return folded;
}

/**
 * How much room a chip needs to spare to unfold. The tab is measured in whole pixels, and with a chip folded or not its
 * rest can read a pixel apart: with none to spare, a tab that fits to the pixel folds a chip, measures a pixel less,
 * unfolds it again, and so on until React gives up on the board.
 */
const UNFOLD_SLACK = 3;

/**
 * Which chips fold now: `chipsToFold`, except that chips already `folded` unfold only if there is `UNFOLD_SLACK` to
 * spare once they have, which leaves a tab at the edge of fitting as it is.
 */
export function foldedNext(folded: ReadonlySet<string>, room: number, rest: number, chips: readonly FoldingChip[], gap: number): ReadonlySet<string> {
  const fits = chipsToFold(room, rest, chips, gap);
  if (fits.size >= folded.size) return fits;
  const roomy = chipsToFold(room - UNFOLD_SLACK, rest, chips, gap);
  if (roomy.size < folded.size) return roomy;
  // Held as it is only while it is still the chips that fold first: a changed order (a zone's priority raised) or a chip
  // gone leaves another set to fold, which is `fits`.
  const firsts = chips.slice(0, folded.size).map((chip) => chip.key);
  return firsts.length === folded.size && firsts.every((key) => folded.has(key)) ? folded : fits;
}

const sameKeys = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((key) => b.has(key));

/**
 * Calls `onChange` whenever the tab may have to fold again: its `strip`, the room it may take, changes size, or anything on
 * the `tab` changes, whoever draws it (its text, the to-do badge, the field its name is renamed in). Not when the tab itself
 * changes size, as it does on every hover when its tools show. Returns the stop.
 */
export function watchTab(strip: Element, tab: Element, onChange: () => void): () => void {
  const room = new ResizeObserver(onChange);
  room.observe(strip);
  const content = new MutationObserver(onChange);
  content.observe(tab, { childList: true, characterData: true, subtree: true });
  return () => {
    room.disconnect();
    content.disconnect();
  };
}

/** How much wider the tab is with its tools showing: each tool at its own of `widths`, and the `gap` before it. None take none. */
export function toolsRoom(widths: readonly number[], gap: number): number {
  return widths.reduce((sum, width) => sum + width + gap, 0);
}

/**
 * The width of the tab without its folding chips: `tab` less those `shown` on it, plus what of its text is `cut`. At rest
 * its tools take no room on it, so ⋯, the one of them that never folds, is counted in by its own width (`unseen`).
 */
export const restOfTab = ({ tab, shown, cut, unseen, gap }: { tab: number; shown: number; cut: number; unseen: readonly number[]; gap: number }): number =>
  tab - shown + cut + toolsRoom(unseen, gap);

/** What on a zone's tab gives way, cut short, once its chips have all folded: its name, and a clone's progress. */
const SHRINKS = '.zone-tab-name, .zone-clone-text';

/**
 * Folds the chips of a zone's tab into its ⋯ menu as the zone gets too narrow for them, and back as it widens.
 * `order` names the chips on the tab now, the least needed first; each is drawn in an element with `data-fold` set to
 * its key while it isn't folded. The strip is the room the tab may take, less the least the chip beside it needs, with
 * `beside` whether there is one. With one, the tab carries what its tools add to its width, `--zone-tab-tools-room`, so
 * that opening them on hover can cover that chip instead of pushing it along (app.css).
 */
export function useZoneTabFold<Key extends string>(
  order: readonly Key[],
  beside: boolean,
): {
  stripRef: RefObject<HTMLDivElement | null>;
  tabRef: RefObject<HTMLDivElement | null>;
  folded: ReadonlySet<Key>;
} {
  const stripRef = useRef<HTMLDivElement>(null);
  const tabRef = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState<ReadonlySet<Key>>(new Set());
  // A folded chip isn't drawn, so it can't be measured: it keeps the width it had when it was last on the tab. If its
  // text changes meanwhile it may unfold a step early or late, and folds again at once when measured.
  const widths = useRef(new Map<string, number>());
  const [changed, setChanged] = useState(0);

  useLayoutEffect(() => {
    const [strip, tab] = [stripRef.current, tabRef.current];
    if (strip === null || tab === null) return;
    return watchTab(strip, tab, () => setChanged((count) => count + 1));
  }, []);

  const orderKey = order.join(' ');
  // Measured only when the zone's width, the chips, or what is on the tab change: never as the zone is merely dragged.
  useLayoutEffect(() => {
    const [strip, tab] = [stripRef.current, tabRef.current];
    if (strip === null || tab === null) return;
    const gap = parseFloat(getComputedStyle(tab).columnGap) || 0;
    // At rest the tools, ⋯ among them, take no room on the tab, so they aren't in its width. They are counted as if shown either way,
    // so none folds or unfolds on hover.
    const tools = tab.querySelector<HTMLElement>('.zone-tab-tools');
    const atRest = tools !== null && tools.offsetWidth === 0;
    let shown = 0;
    for (const chip of tab.querySelectorAll<HTMLElement>('[data-fold]')) {
      widths.current.set(chip.dataset.fold!, chip.offsetWidth);
      if (!atRest || !tools.contains(chip)) shown += chip.offsetWidth + gap;
    }
    let cut = 0;
    for (const text of tab.querySelectorAll<HTMLElement>(SHRINKS)) cut += text.scrollWidth - text.clientWidth;
    const unseen = atRest ? [...tools.children].filter((tool): tool is HTMLElement => tool instanceof HTMLElement && tool.dataset.fold === undefined).map((tool) => tool.offsetWidth) : [];
    const rest = restOfTab({ tab: tab.offsetWidth, shown, cut, unseen, gap });
    const chips = order.map((key) => ({ key, width: widths.current.get(key) ?? 0 }));
    const chipBeside = strip.querySelector('.zone-flow-chip');
    const kept = chipBeside === null ? 0 : (parseFloat(getComputedStyle(chipBeside).minWidth) || 0) + (parseFloat(getComputedStyle(strip).columnGap) || 0);
    // Not `chipsToFold`: a tab at the edge of fitting measures a pixel apart folded or not, and would fold and unfold for ever.
    const next = foldedNext(folded, strip.clientWidth - kept, rest, chips, gap) as ReadonlySet<Key>;
    if (!sameKeys(next, folded)) setFolded(next);
    // `order` is read through `orderKey`, so a new array with the same chips measures nothing.
  }, [orderKey, folded, changed, beside]);

  // From the tools themselves, not the tab, so it is the same whether they show or not, and kept as their font or words change.
  useLayoutEffect(() => {
    const tab = tabRef.current;
    const tools = tab?.querySelector('.zone-tab-tools');
    if (!beside || tab === null || !tools) return;
    const measure = () => {
      const widths = [...tools.children].map((tool) => parseFloat(getComputedStyle(tool).width) || 0);
      tab.style.setProperty('--zone-tab-tools-room', `${toolsRoom(widths, parseFloat(getComputedStyle(tools).columnGap) || 0)}px`);
    };
    measure();
    const resized = new ResizeObserver(measure);
    for (const tool of tools.children) resized.observe(tool);
    return () => {
      resized.disconnect();
      tab.style.removeProperty('--zone-tab-tools-room');
    };
    // The tools on the tab are those of `order` that aren't folded.
  }, [orderKey, folded, beside]);

  return { stripRef, tabRef, folded };
}
