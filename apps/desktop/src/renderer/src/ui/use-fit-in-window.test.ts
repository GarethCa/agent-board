import { describe, expect, it } from 'vitest';
import type { Room } from './placement';
import { fitCard, translateOf, type CardMoves } from './use-fit-in-window';

const ROOM: Room = { width: 1100, height: 720, edge: 8 };

/** A menu 200 wide and `height` tall that Radix placed at `at`: `draw` draws the last move asked for, as React's commit does. */
function card({ at, height }: { at: { x: number; y: number }; height: number }) {
  const moves: CardMoves = { wanted: { x: 0, y: 0 }, asked: { x: 0, y: 0 } };
  let drawn = { x: 0, y: 0 };
  const style = { translate: '' };
  const element = {
    style,
    getBoundingClientRect: () => ({ left: at.x + drawn.x, top: at.y + drawn.y, width: 200, height }) as DOMRect,
  };
  return {
    moves,
    /** Radix places it again, as its button moves. */
    place: (to: { x: number; y: number }) => void (at = to),
    fit: () => fitCard(element, moves, ROOM),
    draw() {
      drawn = moves.asked;
      // The page drops a second length of 0: `5px 0px` reads back as `5px`.
      style.translate = (translateOf(drawn) ?? '').replace(/ 0px$/, '');
    },
    top: () => element.getBoundingClientRect().top,
    left: () => element.getBoundingClientRect().left,
  };
}

describe('fitCard', () => {
  it('moves a card in from the edge it is past, and asks for nothing more once it is drawn there', () => {
    const menu = card({ at: { x: 1000, y: 40 }, height: 300 });
    expect(menu.fit()).toEqual({ x: -108, y: 0 });
    menu.draw();
    expect(menu.left()).toBe(892);
    expect(menu.fit()).toBeUndefined();
  });

  it('keeps a card inside when it is fitted twice before the first move is drawn', () => {
    const menu = card({ at: { x: 400, y: 8 }, height: 704 });
    menu.fit();
    // Its button goes 300 px up, out of the window; Radix places it again, and its size is looked at, in one frame.
    menu.place({ x: 400, y: -292 });
    menu.fit();
    menu.fit();
    menu.draw();
    expect(menu.top()).toBe(8);
  });

  it('keeps a card inside when Radix moves it twice before the first move is drawn', () => {
    const menu = card({ at: { x: 400, y: -50 }, height: 300 });
    menu.fit();
    menu.draw();
    menu.place({ x: 400, y: -120 });
    menu.fit();
    menu.place({ x: 400, y: 60 });
    menu.fit();
    menu.draw();
    expect(menu.top()).toBe(60);
  });

  it('moves a card from where it is drawn to where it is dragged, as near as fits', () => {
    const menu = card({ at: { x: 400, y: 40 }, height: 300 });
    menu.moves.wanted = { x: -100, y: 0 };
    menu.fit();
    menu.moves.wanted = { x: -150, y: 900 };
    menu.fit();
    menu.draw();
    expect([menu.left(), menu.top()]).toEqual([250, 412]);
  });
});
