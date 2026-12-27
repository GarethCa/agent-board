/** `items` with `item` added, or replacing the one with the same key. */
export function upsertBy<T>(items: readonly T[], item: T, key: (item: T) => string): T[] {
  const index = items.findIndex((known) => key(known) === key(item));
  return index < 0 ? [...items, item] : items.with(index, item);
}
