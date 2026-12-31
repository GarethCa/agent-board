// Where the reader of an agent's review is, for the Review drawn in its stead as it moves between the row of tabs and a
// side. Kept only while one is drawn, or for the moment between two, so one opened anew is on its latest round. No React
// here, so it is unit-tested.

/** The round picked, of the `rounds` there were, and how far down each round read was. */
export interface ReviewPlace {
  rounds: number;
  picked?: string | undefined;
  down: ReadonlyMap<string, number>;
}

interface Kept {
  /** How many of the agent's reviews are drawn in this window. */
  drawn: number;
  place?: ReviewPlace;
}
const kept = new Map<string, Kept>();

/** The place kept for the agent's review of `rounds` rounds; a round come since starts it afresh, on that round. */
export function reviewPlace(implementer: string, rounds: number): ReviewPlace {
  const place = kept.get(implementer)?.place;
  return place?.rounds === rounds ? place : { rounds, down: new Map() };
}

/** Keeps `change` of the place, while the agent's review is drawn. */
export function keepReviewPlace(implementer: string, rounds: number, change: { picked: string } | { round: string; down: number }): void {
  const review = kept.get(implementer);
  if (review === undefined) return;
  const place = reviewPlace(implementer, rounds);
  review.place = 'picked' in change ? { ...place, picked: change.picked } : { ...place, down: new Map(place.down).set(change.round, change.down) };
}

/** Counts a review of the agent as drawn until the returned call. The place goes with the last, unless another takes over at once. */
export function holdReviewPlace(implementer: string): () => void {
  const review = kept.get(implementer) ?? { drawn: 0 };
  kept.set(implementer, review);
  review.drawn += 1;
  return () => {
    review.drawn -= 1;
    setTimeout(() => {
      if (review.drawn === 0 && kept.get(implementer) === review) kept.delete(implementer);
    });
  };
}
