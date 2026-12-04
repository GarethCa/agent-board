/** The parts of a reading view whose size decides its rail and whether its column fills its pane. */
interface RoomParts {
  /** The whole view: its width decides the rail. */
  view: Element;
  /** What scrolls the text: the room the column has, which the rail showing or hiding changes. */
  scroller: Element | null;
  /** The hidden copy of the column: how wide it would be, which the reading font loading changes. */
  column: Element | null;
}

type Observer = Pick<ResizeObserver, 'observe' | 'disconnect'>;

/**
 * Watches every part whose size moves the reading view's room: `onView` hears the view's new width, `onChange` any
 * change at all (the view's, the scroller's or the column's). Returns the stop.
 */
export function watchRoom(
  parts: RoomParts,
  onView: (width: number) => void,
  onChange: () => void,
  make: (callback: ResizeObserverCallback) => Observer = (callback) => new ResizeObserver(callback),
): () => void {
  const observer = make((entries) => {
    for (const entry of entries) if (entry.target === parts.view) onView(entry.contentRect.width);
    onChange();
  });
  for (const part of [parts.view, parts.scroller, parts.column]) if (part) observer.observe(part);
  return () => observer.disconnect();
}
