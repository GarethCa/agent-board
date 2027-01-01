// Where the Needs-you sign goes over a window on the board (NeedsYouSign.tsx). Pure, so unit-tested.
import { needWords } from '../../../shared/needs-you';
import type { Rect } from '../geometry';

/** What the sign says: how many need you on the board shown, and on the others that aren't muted; undefined for none. */
export function signWords(here: number, elsewhere: number): string | undefined {
  if (here === 0) return elsewhere === 0 ? undefined : `${needWords(elsewhere)} elsewhere`;
  return elsewhere === 0 ? needWords(here) : `${needWords(here)} · ${elsewhere} elsewhere`;
}

/** The least room, px, between the sign and a window by it, and the board's top edge. */
const SIGN_GAP = 4;

/**
 * The sign's top edge on the board: level with the islands' row, whose middle is at `middle`; in the middle of what is
 * free above a window that reaches under it; undefined where that is too little.
 */
export function signTop(sign: { x: number; width: number; height: number }, middle: number, window: Rect): number | undefined {
  const inRow = middle - sign.height / 2;
  const beside = window.x + window.width + SIGN_GAP <= sign.x || window.x >= sign.x + sign.width + SIGN_GAP;
  if (beside || window.y >= inRow + sign.height + SIGN_GAP) return inRow;
  return window.y < sign.height + 2 * SIGN_GAP ? undefined : (window.y - sign.height) / 2;
}
