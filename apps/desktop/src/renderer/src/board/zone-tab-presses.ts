// Presses on a zone's tab where a picked thing's resize handles cross it. The handles are drawn over everything on the
// board, the tab included, so on their own they would take the presses meant for its buttons.
import { useEffect, type RefObject } from 'react';

/** An element at the pointer, asked only what it is in. */
type Hit = Pick<Element, 'closest'>;

/**
 * Whether a zone's tab takes the press under the handles, given `hits`, all that is at a point from the top down, and `x`,
 * how far along the window the point is. It does from its first button (or the field its name is typed in) on, the gaps
 * between buttons included, so the tab stays hovered from one to the next. Over the dot and the name the edge keeps its
 * presses: a tab can be longer than a tile, whose top edge would otherwise be nowhere to drag. Its tools count only while
 * they show: unseen, they have no width (app.css).
 */
export function tabUnderHandles(hits: readonly Hit[], x: number): boolean {
  const under = hits.find((hit) => hit.closest('.item-handles') === null);
  const first = under?.closest('.zone-tab-strip')?.querySelector('button, input');
  if (under === undefined || first == null || x < first.getBoundingClientRect().left) return false;
  const tools = under.closest('.zone-tab-tools');
  return tools === null || tools.clientWidth > 0;
}

/**
 * Lets the pointer through the resize handles in `ref` while it is over the buttons of a zone's tab, and gives them it back once
 * it is off them. They look the same throughout. A tile over the tab, as an expanded one is, keeps its presses, and so does a
 * drag under way.
 */
export function useTabPressesThrough(ref: RefObject<Element | null>): void {
  useEffect(() => {
    const follow = (event: PointerEvent) => {
      const handles = ref.current;
      if (handles === null || event.buttons !== 0) return;
      // Off the handles and with nothing to give back, there is nothing to look up.
      if (!handles.hasAttribute('data-over-tab') && !handles.contains(event.target as Node)) return;
      handles.toggleAttribute('data-over-tab', tabUnderHandles(document.elementsFromPoint(event.clientX, event.clientY), event.clientX));
    };
    // `pointerover` comes with the pointer still too, as what is under it changes: the buttons move away, or handles are
    // drawn. Not as one edge slides along under it onto a button: that waits for the pointer to move.
    const events = ['pointermove', 'pointerover'] as const;
    for (const name of events) window.addEventListener(name, follow, { capture: true });
    return () => {
      for (const name of events) window.removeEventListener(name, follow, { capture: true });
    };
  }, [ref]);
}
