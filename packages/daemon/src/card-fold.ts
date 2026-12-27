// The size a queue, to-do list or steps card takes as it folds and unfolds. Pure: the app folds a card by hand with it,
// and the daemon folds the cards in a zone's top row.
import { isCardSize, type CardSize } from './protocol.ts';

/** A card as `foldTo` reads it: its size on the board and its saved data. */
interface Sized {
  width: number;
  height: number;
  data: Record<string, unknown>;
}

/**
 * The size a card folds or unfolds to, and the data that keeps the size it leaves. Each way keeps its own size, which
 * the user may have given it: folding keeps the open size and gives back the icon's (`sizes.folded` for one that kept
 * none); unfolding keeps the icon's and gives back the open size (`sizes.open` for one that kept none).
 */
export function foldTo(
  card: Sized,
  folded: boolean,
  sizes: { folded: CardSize; open: CardSize },
): { size: CardSize; kept: { openSize?: CardSize; foldedSize?: CardSize } } {
  const now = { width: card.width, height: card.height };
  if (folded) return { size: keptSize(card.data.foldedSize) ?? sizes.folded, kept: { openSize: now } };
  return { size: keptSize(card.data.openSize) ?? sizes.open, kept: { foldedSize: now } };
}

const keptSize = (size: unknown): CardSize | undefined => (isCardSize(size) ? { width: size.width, height: size.height } : undefined);

/** Refuses, as `fail` words it, a card's kept sizes that are not sizes. */
export function checkCardSizes(data: Record<string, unknown>, fail: (problem: string) => Error): void {
  if (data.openSize !== undefined && !isCardSize(data.openSize)) throw fail('openSize must be { width, height }');
  if (data.foldedSize !== undefined && !isCardSize(data.foldedSize)) throw fail('foldedSize must be { width, height }');
}
