import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react';
import { fitInWindow, windowRoom, type Room } from './placement';

interface Offset {
  x: number;
  y: number;
}

const NONE: Offset = { x: 0, y: 0 };

/** How far a card is to be moved from where Radix placed it. */
export interface CardMoves {
  /** Where the user dragged it to. */
  wanted: Offset;
  /** How far it was last asked to be moved: `wanted`, as near as fits. Not drawn until React next commits. */
  asked: Offset;
}

/** Asks for `card` to be moved so it fits in `room`, as near to where it is wanted as it can be: the move, if it is a new one. */
export function fitCard(card: Pick<HTMLElement, 'getBoundingClientRect'> & { style: { translate: string } }, moves: CardMoves, room: Room): Offset | undefined {
  const box = card.getBoundingClientRect();
  // Off with the move it is drawn with, which is not the last one asked for when this runs twice before a commit.
  const drawn = drawnMove(card.style.translate);
  const placedX = box.left - drawn.x;
  const placedY = box.top - drawn.y;
  const at = fitInWindow({ x: placedX + moves.wanted.x, y: placedY + moves.wanted.y, width: box.width, height: box.height }, room);
  const next = { x: Math.round(at.x - placedX), y: Math.round(at.y - placedY) };
  if (next.x === moves.asked.x && next.y === moves.asked.y) return undefined;
  moves.asked = next;
  return next;
}

/** The move a card's `translate` style draws: the page leaves out a second length of 0. */
function drawnMove(translate: string): Offset {
  const [x = 0, y = 0] = translate.split(' ').map((length) => Number.parseFloat(length) || 0);
  return { x, y };
}

/** A move as the card's `translate` style, or undefined for none. */
export const translateOf = ({ x, y }: Offset): string | undefined => (x === 0 && y === 0 ? undefined : `${x}px ${y}px`);

/**
 * Keeps a card Radix places beside its button (a menu or popover) wholly inside the window and clear of the traffic
 * lights: from the moment it opens, as the window is resized, and as its button moves under it (the board panned or
 * zoomed). Radix places it; this moves it in from there by `translate`, which stacks on Radix's own placing, only as
 * far as it must. `handle` lets it be dragged too, by whatever it is spread on: a drag moves it from where Radix placed
 * it, and it is still kept inside wherever it is dragged.
 */
export function useFitInWindow(card: RefObject<HTMLElement | null>) {
  const [applied, setApplied] = useState<Offset>(NONE);
  const [dragging, setDragging] = useState(false);
  const moves = useRef<CardMoves>({ wanted: NONE, asked: NONE });
  const start = useRef<{ pointerX: number; pointerY: number; offset: Offset } | undefined>(undefined);

  const fit = useCallback(() => {
    const element = card.current;
    // Until Radix has placed it, its wrapper holds it out of sight, and there is nothing to fit yet.
    if (element === null || !placed(element)) return;
    const next = fitCard(element, moves.current, windowRoom());
    if (next !== undefined) setApplied(next);
  }, [card]);

  useEffect(() => {
    fit();
    window.addEventListener('resize', fit);
    // Radix moves the card by its wrapper's style as it places it and as its button moves; and the card's own size
    // changes as what it shows does.
    const element = card.current;
    const moved = new MutationObserver(fit);
    const resized = new ResizeObserver(fit);
    if (element !== null) {
      if (element.parentElement !== null) moved.observe(element.parentElement, { attributes: true, attributeFilter: ['style'] });
      resized.observe(element);
    }
    return () => {
      window.removeEventListener('resize', fit);
      moved.disconnect();
      resized.disconnect();
    };
  }, [fit, card]);

  const handle = {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      // From where it is now, which may already be moved in from an edge.
      moves.current.wanted = moves.current.asked;
      start.current = { pointerX: event.clientX, pointerY: event.clientY, offset: moves.current.asked };
      setDragging(true);
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const from = start.current;
      if (from === undefined) return;
      event.stopPropagation();
      moves.current.wanted = { x: from.offset.x + event.clientX - from.pointerX, y: from.offset.y + event.clientY - from.pointerY };
      fit();
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      if (start.current === undefined) return;
      start.current = undefined;
      // Kept where it ended up, so a later fit does not pull it toward where it was dragged past an edge.
      moves.current.wanted = moves.current.asked;
      setDragging(false);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    },
    onPointerCancel() {
      start.current = undefined;
      moves.current.wanted = moves.current.asked;
      setDragging(false);
    },
  };

  const translate = translateOf(applied);
  const style: CSSProperties | undefined = translate === undefined ? undefined : { translate };
  return { handle, style, dragging };
}

/** Whether Radix has placed the card: until it has, its wrapper holds it above the window (`translate(0, -200%)`). */
function placed(card: HTMLElement): boolean {
  return !(card.parentElement?.style.transform ?? '').includes('-200%');
}
