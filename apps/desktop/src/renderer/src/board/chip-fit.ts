import { createContext, useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { onRestyle } from './on-restyle';

/**
 * How a row of chips makes room when their names are too long for it: the words around the names go short first, then
 * the chips take as many lines as they need. The row says which in `data-tight` (app.css).
 */
export type Tight = 'words' | 'lines';

/** How tight the row round a chip is, for a chip whose tooltip says what the row has no room for. */
export const RowTight = createContext<Tight | undefined>(undefined);

/** Which of a row's chips are cut: one that gives way to the rest can be left too little to read; any other is cut at a width of its own. */
export interface Cut {
  gives: boolean;
  other: boolean;
}

/** How tight a row has to be, from which chips are `cut` at each step as it is drawn. The last one drawn is the answer. */
export function fitChips(cut: (tight: Tight | undefined) => Cut): Tight | undefined {
  const full = cut(undefined);
  if (!full.gives && !full.other) return undefined;
  // A chip cut at a width of its own is still long enough to read, so it alone asks for no more lines.
  return cut('words').gives ? (cut('lines'), 'lines') : 'words';
}

/** Which chips of `row` are cut. One named by the user keeps to its own width whatever the rest do, so it doesn't count. */
function cutIn(row: HTMLElement): Cut {
  const cut = [...row.querySelectorAll<HTMLElement>('.new-agent-chip:not(.new-agent-named-role)')].filter((chip) => {
    const text = chip.querySelector('.agent-setup-text');
    return text !== null && text.scrollWidth > text.clientWidth;
  });
  const gives = cut.filter((chip) => chip.hasAttribute('data-gives')).length;
  return { gives: gives > 0, other: cut.length > gives };
}

/** A ref for a row of chips that keeps their names readable, and how tight that left it: fitted as it is drawn, and as its width or the page's styles change. */
export function useChipFit(): [row: RefObject<HTMLDivElement | null>, tight: Tight | undefined] {
  const [fitted, setFitted] = useState<Tight>();
  const row = useRef<HTMLDivElement>(null);
  const fit = useCallback(() => {
    const element = row.current;
    if (element === null) return;
    // Drawn on one line to measure it, a row of two leaves a scrolled pop-up shorter for a moment, which would move it.
    const body = element.closest('.ui-dialog-body');
    const scrolled = body?.scrollTop ?? 0;
    const tightness = fitChips((tight) => {
      if (tight === undefined) delete element.dataset.tight;
      else element.dataset.tight = tight;
      return cutIn(element);
    });
    if (body !== null && body.scrollTop !== scrolled) body.scrollTop = scrolled;
    setFitted(tightness);
  }, []);
  // After every draw: a chip may read something else.
  useLayoutEffect(fit);
  useLayoutEffect(() => {
    const resized = new ResizeObserver(fit);
    resized.observe(row.current!);
    const unwatch = onRestyle(fit);
    return () => {
      resized.disconnect();
      unwatch();
    };
  }, [fit]);
  return [row, fitted];
}
