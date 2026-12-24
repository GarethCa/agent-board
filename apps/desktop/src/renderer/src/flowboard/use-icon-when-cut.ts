// A flow link's chip gives way before what it sits beside. Cut to a few letters it would name no flow, so it folds to its icon.
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { onRestyle } from '../board/on-restyle';

/** How many letters of a chip's words must show, before its ellipsis, for them to say which flow it is. */
const LEAST_LETTERS = 8;

/** Whether words `whole` wide say too little in the `shown` width they have: fewer than `least` of their `letters`, and the ellipsis. */
export function cutTooShort({ shown, whole, letters, least }: { shown: number; whole: number; letters: number; least: number }): boolean {
  if (shown >= whole) return false;
  return shown < whole * Math.min(1, (least + 1) / letters);
}

/**
 * Folds the chip round `words` to its icon (`data-icon-only`) while they are cut too short, or cut at all with
 * `wholeOnly`. `lead` is what comes before the flow's name in them, which names nothing by itself. It measures with the
 * words showing, before the browser paints, then again on the frame after its row or anything in it changes size.
 * Returns the ref for the words.
 */
export function useIconWhenCut(words: string, { lead = '', wholeOnly = false }: { lead?: string; wholeOnly?: boolean } = {}): RefObject<HTMLSpanElement | null> {
  const ref = useRef<HTMLSpanElement>(null);
  const least = wholeOnly ? words.length : lead.length + LEAST_LETTERS;
  useLayoutEffect(() => {
    const text = ref.current;
    const chip = text?.closest('.flow-link-chip');
    const row = chip?.parentElement;
    if (text === null || !chip || !row) return;
    const measure = () => {
      chip.removeAttribute('data-icon-only');
      if (cutTooShort({ shown: text.clientWidth, whole: text.scrollWidth, letters: words.length, least })) chip.setAttribute('data-icon-only', '');
    };
    measure();
    // On the next frame: folding resizes what is watched, which a resize observer may not do as it reports.
    let frame = 0;
    const resized = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    const watch = () => {
      resized.disconnect();
      for (const each of [row, ...row.children]) resized.observe(each);
    };
    watch();
    const changed = new MutationObserver(watch);
    changed.observe(row, { childList: true });
    const unwatch = onRestyle(measure);
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      changed.disconnect();
      unwatch();
    };
  }, [words, least]);
  return ref;
}
