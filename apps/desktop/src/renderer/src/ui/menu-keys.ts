// Which row of a menu a key moves to. Pure, so unit-tested.

/** The place in a menu of `count` rows that `key` moves to from `at`, wrapping round; undefined for a key that moves to none. */
export function rowAt(key: string, at: number, count: number): number | undefined {
  if (count === 0) return undefined;
  if (key === 'ArrowDown') return (at + 1) % count;
  if (key === 'ArrowUp') return (at - 1 + count) % count;
  if (key === 'Home' || key === 'PageUp') return 0;
  if (key === 'End' || key === 'PageDown') return count - 1;
  return undefined;
}

/**
 * The row typing `typed` goes to from the one at `at` (-1 for none): the first whose text starts so, whatever the case,
 * wrapping round. One letter, or the same one again and again, goes to the next such row; more letters stay where they
 * fit. Undefined for none.
 */
export function rowTyped(typed: string, at: number, texts: readonly string[]): number | undefined {
  const wanted = typed.toLowerCase();
  const steps = [...wanted].every((letter) => letter === wanted[0]);
  const start = steps ? wanted.slice(0, 1) : wanted;
  const from = at === -1 ? 0 : at + (steps ? 1 : 0);
  const order = texts.map((_, index) => (from + index) % texts.length);
  return order.find((index) => texts[index]!.toLowerCase().startsWith(start));
}
