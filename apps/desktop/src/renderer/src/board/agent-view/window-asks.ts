/**
 * A session window's Review asks, counted from its first. Asked before it opened, it opens on its Review; a tab asked
 * for as it opens (a row of its tile's shells chip) wins over that, so those asks count as seen.
 */
export function reviewAsksSeenAtOpen({ tabPending, asks }: { tabPending: boolean; asks: number }): number {
  return tabPending ? asks : 0;
}

/** Whether there are asks not yet seen, so the window opens its Review. */
export function askedAgain(asks: number, seen: number): boolean {
  return asks > seen;
}
