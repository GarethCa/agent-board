import { useEffect, type RefObject } from 'react';

/** A pixel past an edge is rounding, not more to see. Two cut the last letter. */
const EDGE_SLACK = 1;

/** Marks the sides of a box that scrolls sideways with more past them (`data-left`, `data-right`), for the line and the fade there. */
export function useEdges(box: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = box.current;
    if (element === null) return undefined;
    const mark = (): void => {
      element.toggleAttribute('data-left', element.scrollLeft > EDGE_SLACK);
      element.toggleAttribute('data-right', element.scrollWidth - element.clientWidth - element.scrollLeft > EDGE_SLACK);
    };
    mark();
    const sized = new ResizeObserver(mark);
    sized.observe(element);
    // What it holds too: a message still streaming in widens it inside a box that keeps its size.
    if (element.firstElementChild !== null) sized.observe(element.firstElementChild);
    element.addEventListener('scroll', mark, { passive: true });
    return () => {
      sized.disconnect();
      element.removeEventListener('scroll', mark);
    };
  }, [box]);
}
