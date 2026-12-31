/** A side of an agent's screen made bigger, over the others, which stay as they were behind it. Kept nowhere. */
export interface Bigger {
  /** Whose screen it is. */
  key: string;
  pane: string;
  /** The sides there were then. */
  sides: readonly string[];
}

/** The side drawn over the others now, among `sides`: none once it has closed, a side has come, or another's screen is shown. */
export function biggerSide(big: Bigger | undefined, key: string | undefined, sides: readonly string[]): string | undefined {
  if (big === undefined || big.key !== key || sides.length < 2 || !sides.includes(big.pane)) return undefined;
  return sides.every((side) => big.sides.includes(side)) ? big.pane : undefined;
}
