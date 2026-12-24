// Where an item's chip goes: on the step that works on it, or along its line where it covers no step, else as a dot. Pure,
// so it is unit-tested; LiveChips draws it.
import type { IntakeLiveItem } from '@agent-board/daemon/protocol';
import { samplePath } from '../board/connectors/geometry';
import { overlaps, type Rect } from './flow-board-layout';

/** A chip as flowboard.css draws it: a character's width, its padding and border, its height, and `--size-flow-item-chip`. */
const CHAR = 7;
const EDGES = 18;
const HEIGHT = 22;
const WIDEST = 160;
/** The least share of its line a chip goes along: with less, it would only flash by. */
const LEAST = 1 / 3;
/** How far apart the places tried on a line are. */
const EVERY = 4;

/** How an item going along its line is drawn: with its title, or as a dot; `from` one share of its length `to` another. */
export interface GoingChip {
  dot: boolean;
  from: number;
  to: number;
}

/** The items at rest on one step: the first by its title, the rest as a count that tells theirs. */
export interface StepItems {
  nodeId: string;
  /** The titled item's id. */
  itemId: string;
  title: string;
  more: readonly { itemId: string; title: string }[];
}

/** The items being worked on, by the step that works on each, but for those still `going` there. */
export function itemsAtRest(items: readonly IntakeLiveItem[], going: ReadonlySet<string>): StepItems[] {
  const resting = new Map<string, IntakeLiveItem[]>();
  for (const item of items) {
    if (item.place === 'running' && item.nodeId !== null && !going.has(item.itemId)) resting.set(item.nodeId, [...(resting.get(item.nodeId) ?? []), item]);
  }
  return [...resting].map(([nodeId, [first, ...more]]) => ({ nodeId, itemId: first!.itemId, title: first!.title, more: more.map(({ itemId, title }) => ({ itemId, title })) }));
}

/** The longest part of the line `path` that `title`'s chip can go along without covering one of `steps`; as a dot, all of it. */
export function goingChip(path: string, title: string, steps: readonly Rect[]): GoingChip {
  const clear = new Set(clearShares(path, title, steps));
  let best = { from: 0, to: 0 };
  let from: number | null = null;
  for (const share of sharesOf(lengthOf(samplePath(path)))) {
    if (!clear.has(share)) from = null;
    else {
      from ??= share;
      if (share - from > best.to - best.from) best = { from, to: share };
    }
  }
  return best.to - best.from < LEAST ? { dot: true, from: 0, to: 1 } : { dot: false, ...best };
}

type Point = Pick<Rect, 'x' | 'y'>;

const lengthOf = (points: readonly Point[]): number => points.slice(1).reduce((sum, to, index) => sum + Math.hypot(to.x - points[index]!.x, to.y - points[index]!.y), 0);

/** The places tried on a line `length` long, as shares of it, in order. */
const sharesOf = (length: number): number[] => {
  const count = Math.max(1, Math.ceil(length / EVERY));
  return Array.from({ length: count + 1 }, (_, index) => index / count);
};

/** The places on the line `path` where `title`'s chip covers none of `kept`. */
function clearShares(path: string, title: string, kept: readonly Rect[]): number[] {
  const width = Math.min(WIDEST, title.length * CHAR + EDGES);
  const points = samplePath(path);
  const length = lengthOf(points);
  return sharesOf(length).filter((share) => {
    const { x, y } = pointAt(points, share * length);
    const chip = { x: x - width / 2, y: y - HEIGHT / 2, width, height: HEIGHT };
    return !kept.some((each) => overlaps(chip, each, 0));
  });
}

/** The point `along` the line through `points`. */
function pointAt(points: readonly Point[], along: number): Point {
  let left = along;
  for (const [index, to] of points.slice(1).entries()) {
    const from = points[index]!;
    const stretch = Math.hypot(to.x - from.x, to.y - from.y);
    if (left <= stretch && stretch > 0) return { x: from.x + ((to.x - from.x) * left) / stretch, y: from.y + ((to.y - from.y) * left) / stretch };
    left -= stretch;
  }
  return points.at(-1) ?? { x: 0, y: 0 };
}
