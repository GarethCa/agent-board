// What a tile's footer folded to, remembered: measuring it makes the browser lay the page out there and then, and a busy
// agent's footer goes back and forth between the same few words.

/** What a footer hides to keep to its line, as `useFooterFold` measured it. */
export interface FooterFolds {
  /** How many of its badges and chips fold, the lowest ranked first. */
  count: number;
  /** Whether its button shown only on hover, its `data-fold-detail` part and its `data-fold-plus` chip go too. */
  hover: boolean;
  detail: boolean;
  plus: boolean;
}

/** All that a footer's fold is measured from: with each the same, it folds the same. */
export interface FooterMeasure {
  /** What the footer says, as its tile gives it. */
  key: string;
  badges: number;
  ranking: readonly number[];
  plusShown: boolean;
  plusFrom: number;
  /** Its children as drawn, but for the "+N", which says what folded. */
  words: readonly string[];
  /** Whether its tile is a huddle's, whose footer is styled apart. */
  huddle: boolean;
  /** Its width, and the size the page is drawn at, which rounds its text's. */
  width: number;
  scale: number;
}

export const footerMeasureKey = ({ key, badges, ranking, plusShown, plusFrom, words, huddle, width, scale }: FooterMeasure): string =>
  JSON.stringify([key, badges, ranking, plusShown, plusFrom, words, huddle, width, scale]);

/** The most folds one tile remembers: more than the words it goes between, and few enough that a tile resized for long keeps little. */
export const FOLDS_REMEMBERED = 24;

export interface FoldMemory {
  get(key: string): FooterFolds | undefined;
  /** Remembers `folds`, forgetting the one used longest ago once there are more than `most`. */
  set(key: string, folds: FooterFolds): void;
  clear(): void;
}

export function createFoldMemory(most = FOLDS_REMEMBERED): FoldMemory {
  const known = new Map<string, FooterFolds>();
  const set = (key: string, folds: FooterFolds) => {
    // Last in the map's order, so the first is the one used longest ago.
    known.delete(key);
    known.set(key, folds);
    if (known.size > most) known.delete(known.keys().next().value!);
  };
  return {
    get(key) {
      const folds = known.get(key);
      if (folds !== undefined) set(key, folds);
      return folds;
    },
    set,
    clear: () => known.clear(),
  };
}
