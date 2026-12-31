// When a character on a tile changes, and whether it moves as it does: one 600 ms dip, or for Softer body and Little lamp
// a squash, a spring and one small act. Then it holds still. Nothing loops.

import type { CharacterLook } from "@agent-board/daemon/character";
import type { CharacterPose } from "./character-figures";
import { characterMotionNow } from "./characters";

/** A character changes at most this often: changes within it collapse into the last one. */
const HOLD_MS = 3000;

/** How long one dip lasts: `--motion-dip`. */
export const DIP_MS = 600;

/** Softer body's and Little lamp's move: down in the old look (`--motion-squash`), up in the new (`--motion-spring`), then its act (`--motion-act`). */
export const SQUASH_MS = 220;
export const SPRING_MS = 400;
export const ACT_MS = 1100;

/** The poses with an act of their own, each in app.css. What wants you has none: its ring already calls. */
export const ACTING: ReadonlySet<CharacterPose> = new Set([
  "starting",
  "thinking",
  "running",
  "reading",
  "writing",
  "testing",
  "on-command",
  "handing-off",
  "rate-limited",
  "done",
  "idle",
  "failed",
]);

/** How long a character takes to settle into `pose`, its act included. */
export const settleMs = (pose: CharacterPose): number =>
  SPRING_MS + (ACTING.has(pose) ? ACT_MS : 0);

/** At most this many characters move at once, so a board of agents changing together stays calm. */
const MAX_MOVING = 4;

/** Below this zoom no character moves: it could not be seen. */
const MIN_MOVE_ZOOM = 0.5;

/** What an agent moves between many times a turn: only these wait, or a tile coming to rest would contradict its word. */
const WORKING: ReadonlySet<CharacterPose> = new Set([
  "running",
  "thinking",
  "reading",
  "writing",
  "testing",
]);

/** How long a change from `shown` to `pose` waits, in ms, given when the character last changed. */
export function poseChangeDelay(
  shown: CharacterPose,
  pose: CharacterPose,
  lastChangeAt: number,
  now: number,
): number {
  if (!WORKING.has(pose) || !WORKING.has(shown)) return 0;
  return Math.max(0, lastChangeAt + HOLD_MS - now);
}

/** A look as one string: two looks are the same drawing when theirs are equal. */
export const lookKey = ({ pose, face, prop }: CharacterLook): string =>
  `${pose}/${face ?? ""}/${prop ?? ""}`;

/**
 * How long a change from the look `shown` to `look` waits, in ms, as a change of pose does: a new face or prop on the
 * same working pose waits out the hold too. Null when both are the same drawing, so nothing moves (who set it may still
 * differ, and its tooltip follows at once).
 */
export function lookChangeDelay(
  shown: CharacterLook,
  look: CharacterLook,
  lastChangeAt: number,
  now: number,
): number | null {
  return lookKey(shown) === lookKey(look)
    ? null
    : poseChangeDelay(shown.pose, look.pose, lastChangeAt, now);
}

/**
 * What a tile's character shows as looks come in: a change shows at once, unless the character changed less than the
 * hold ago, when it waits and the last look wanted in the wait is the one shown. The same drawing set by someone else
 * shows at once, as no change of drawing (its tooltip follows; nothing dips).
 */
export class HeldLook {
  /** The look drawn now. */
  shown: CharacterLook;
  #wanted: CharacterLook;
  #lastChangeAt: number;

  constructor(shown: CharacterLook, lastChangeAt: number) {
    this.shown = shown;
    this.#wanted = shown;
    this.#lastChangeAt = lastChangeAt;
  }

  /** Wants `look` from `now`: shows it at once and answers null, or answers how long to wait before `settle`. */
  want(look: CharacterLook, now: number): number | null {
    this.#wanted = look;
    const delay = lookChangeDelay(this.shown, look, this.#lastChangeAt, now);
    if (delay === null) {
      if (this.shown.setBy !== look.setBy) this.shown = look;
      return null;
    }
    if (delay > 0) return delay;
    this.settle(now);
    return null;
  }

  /** The wait is over at `now`: shows the last look wanted. */
  settle(now: number): void {
    if (lookKey(this.#wanted) !== lookKey(this.shown)) this.#lastChangeAt = now;
    this.shown = this.#wanted;
  }
}

let moving = 0;

/**
 * Takes a place to move, if motion allows it, fewer than four are moving and it is big enough at its `zoom`; undefined if
 * not. The zoom is measured last, only for one that may move. Call what this returns once the move is over.
 */
export function claimMove(
  zoom: () => number,
  reducedMotion: boolean,
  motion = characterMotionNow(),
): (() => void) | undefined {
  if (
    motion === "still" ||
    reducedMotion ||
    moving >= MAX_MOVING ||
    zoom() < MIN_MOVE_ZOOM
  )
    return undefined;
  moving++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    moving--;
  };
}

/** Whether any of `box` is inside a window `width` by `height`. */
export const isOnScreen = (
  box: Pick<DOMRect, "left" | "top" | "right" | "bottom">,
  width: number,
  height: number,
): boolean =>
  box.right > 0 && box.bottom > 0 && box.left < width && box.top < height;

/** The part of a move being played: the one dip, or the squash in the old look and the settling into the new. */
export type MovePhase = "dip" | "squash" | "settle";
export const MOVE_PHASES: readonly MovePhase[] = ["dip", "squash", "settle"];

/** One character's moves, one at a time. `show` hears each phase as it starts, and undefined once it is still. */
export class Move {
  readonly #show: (phase: MovePhase | undefined) => void;
  #phase: MovePhase | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #release: (() => void) | undefined;

  constructor(show: (phase: MovePhase | undefined) => void) {
    this.#show = show;
  }

  /** Dips once in the new look, if `claim` gives it a place. */
  dip(claim: () => (() => void) | undefined): void {
    if (this.#take(claim)) this.#play("dip", DIP_MS, () => this.stop());
  }

  /**
   * Squashes in the old look, then settles into the new for as long as `settle` says, if `claim` gives it a place. A
   * change during the squash starts nothing: the look wanted last is the one it settles into.
   */
  squash(claim: () => (() => void) | undefined, settle: () => number): void {
    if (this.#phase === "squash" || !this.#take(claim)) return;
    this.#play("squash", SQUASH_MS, () =>
      this.#play("settle", settle(), () => this.stop()),
    );
  }

  /** Stands still at once, in the new look, its place given back. */
  stop(): void {
    if (this.#phase === undefined) return;
    clearTimeout(this.#timer);
    this.#release?.();
    this.#release = undefined;
    this.#phase = undefined;
    this.#show(undefined);
  }

  /** Ends the move before, so its place is free, and claims one. */
  #take(claim: () => (() => void) | undefined): boolean {
    this.stop();
    this.#release = claim();
    return this.#release !== undefined;
  }

  #play(phase: MovePhase, ms: number, then: () => void): void {
    this.#phase = phase;
    // Before it is shown: drawing it may bring in another look, whose own move then takes this one's place.
    this.#timer = setTimeout(then, ms);
    this.#show(phase);
  }
}
