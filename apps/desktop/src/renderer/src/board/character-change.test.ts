import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHARACTER_POSES } from "@agent-board/daemon/character";
import {
  ACT_MS,
  ACTING,
  claimMove,
  DIP_MS,
  HeldLook,
  isOnScreen,
  lookChangeDelay,
  lookKey,
  Move,
  poseChangeDelay,
  settleMs,
  SPRING_MS,
  SQUASH_MS,
  type MovePhase,
} from "./character-change";

describe("a change of pose", () => {
  it("waits out the three seconds since the last change", () => {
    expect(poseChangeDelay("thinking", "running", 1000, 2000)).toBe(2000);
    expect(poseChangeDelay("thinking", "running", 1000, 4000)).toBe(0);
  });

  it("never holds up a tile coming to rest, so the character never contradicts its word", () => {
    expect(poseChangeDelay("thinking", "idle", 1000, 1001)).toBe(0);
    expect(poseChangeDelay("running", "done", 1000, 1001)).toBe(0);
    expect(poseChangeDelay("idle", "thinking", 1000, 1001)).toBe(0);
  });

  it("never holds off what the board must show, or holds it up as it goes", () => {
    expect(poseChangeDelay("thinking", "waiting", 1000, 1001)).toBe(0);
    expect(poseChangeDelay("failed", "running", 1000, 1001)).toBe(0);
  });
});

describe("a change of the agent's face or prop", () => {
  it("moves as a change of pose does: a new face or prop on the same working pose waits out the hold too", () => {
    expect(
      lookChangeDelay(
        { pose: "reading" },
        { pose: "reading", face: "puzzled" },
        1000,
        2000,
      ),
    ).toBe(2000);
    expect(
      lookChangeDelay(
        { pose: "reading", prop: "book" },
        { pose: "reading", prop: "magnifier" },
        1000,
        4000,
      ),
    ).toBe(0);
    expect(
      lookChangeDelay(
        { pose: "waiting-on-review" },
        { pose: "waiting-on-review", face: "sleepy" },
        1000,
        1001,
      ),
    ).toBe(0);
  });

  it("does not move for the same drawing set by someone else", () => {
    expect(
      lookChangeDelay(
        { pose: "testing", prop: "flask", setBy: null },
        { pose: "testing", prop: "flask", setBy: "lead" },
        1000,
        1001,
      ),
    ).toBeNull();
  });
});

describe("a tile's character as looks come in", () => {
  /** Wants each look at its time, and records each drawing shown: a tile dips once for each new one. */
  const drawingsOf = (held: HeldLook) => {
    const drawn = [lookKey(held.shown)];
    const note = () => {
      if (lookKey(held.shown) !== drawn.at(-1)) drawn.push(lookKey(held.shown));
    };
    return {
      drawn,
      want: (look: Parameters<HeldLook["want"]>[0], now: number) => {
        const wait = held.want(look, now);
        note();
        return wait;
      },
      settle: (now: number) => {
        held.settle(now);
        note();
      },
    };
  };

  it("shows a new face or prop on the same pose at once, as one change, when nothing changed in the hold", () => {
    const held = new HeldLook({ pose: "reading", setBy: null }, 0);
    const tile = drawingsOf(held);
    expect(
      tile.want({ pose: "reading", face: "puzzled", setBy: null }, 10_000),
    ).toBeNull();
    expect(held.shown).toEqual({
      pose: "reading",
      face: "puzzled",
      setBy: null,
    });
    expect(tile.drawn).toEqual(["reading//", "reading/puzzled/"]);
  });

  it("holds a second change in the hold, then shows the last one wanted, as one more change", () => {
    const held = new HeldLook({ pose: "reading", setBy: null }, 0);
    const tile = drawingsOf(held);
    tile.want({ pose: "reading", face: "puzzled", setBy: null }, 10_000);
    expect(
      tile.want({ pose: "reading", prop: "magnifier", setBy: null }, 11_000),
    ).toBe(2000);
    expect(
      tile.want(
        { pose: "reading", face: "focused", prop: "magnifier", setBy: null },
        11_500,
      ),
    ).toBe(1500);
    expect(held.shown.face).toBe("puzzled");
    tile.settle(13_000);
    expect(held.shown).toEqual({
      pose: "reading",
      face: "focused",
      prop: "magnifier",
      setBy: null,
    });
    expect(tile.drawn).toEqual([
      "reading//",
      "reading/puzzled/",
      "reading/focused/magnifier",
    ]);
  });

  it("shows the same drawing set by someone else at once, with no change to dip for", () => {
    const held = new HeldLook(
      { pose: "testing", prop: "flask", setBy: null },
      0,
    );
    const tile = drawingsOf(held);
    tile.want({ pose: "testing", face: "happy", setBy: null }, 10_000);
    expect(
      tile.want({ pose: "testing", face: "happy", setBy: "lead" }, 10_500),
    ).toBeNull();
    expect(held.shown.setBy).toBe("lead");
    expect(tile.drawn).toEqual(["testing//flask", "testing/happy/"]);
  });

  it("never holds off the board's own state", () => {
    const held = new HeldLook(
      { pose: "reading", face: "puzzled", setBy: null },
      9_000,
    );
    expect(held.want({ pose: "needs-permission" }, 10_000)).toBeNull();
    expect(held.shown).toEqual({ pose: "needs-permission" });
  });
});

describe("a place to move", () => {
  it("stays still under Still, reduced motion and below half zoom", () => {
    expect(claimMove(() => 1, false, "still")).toBeUndefined();
    expect(claimMove(() => 1, true, "move")).toBeUndefined();
    expect(claimMove(() => 0.49, false, "move")).toBeUndefined();
  });

  it("measures nothing for a character that may not move anyway", () => {
    const zoom = vi.fn(() => 1);
    claimMove(zoom, false, "still");
    claimMove(zoom, true, "move");
    const places = [1, 2, 3, 4].map(() => claimMove(() => 1, false, "move"));
    claimMove(zoom, false, "move");
    for (const release of places) release!();
    expect(zoom).not.toHaveBeenCalled();
  });

  it("lets four move at once, and another once one is over", () => {
    const places = [1, 2, 3, 4].map(() => claimMove(() => 0.5, false, "move"));
    expect(places.every((release) => release !== undefined)).toBe(true);
    expect(claimMove(() => 1, false, "move")).toBeUndefined();
    places[0]!();
    places[0]!();
    const next = claimMove(() => 1, false, "move");
    expect(next).toBeDefined();
    expect(claimMove(() => 1, false, "move")).toBeUndefined();
    next!();
    for (const release of places) release!();
  });
});

describe("whether a character is on screen", () => {
  const box = (left: number, top: number) => ({
    left,
    top,
    right: left + 30,
    bottom: top + 34,
  });

  it("is while any of it is in the window, and isn't past an edge", () => {
    expect(isOnScreen(box(100, 100), 800, 600)).toBe(true);
    expect(isOnScreen(box(-20, -20), 800, 600)).toBe(true);
    for (const [left, top] of [
      [-30, 100],
      [800, 100],
      [100, -34],
      [100, 600],
    ] as const)
      expect(isOnScreen(box(left, top), 800, 600)).toBe(false);
  });
});

describe("a move", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A move, what it showed in order, and how many places it holds. */
  const recorded = () => {
    const phases: (string | undefined)[] = [];
    const places = { held: 0 };
    const move = new Move((phase) => phases.push(phase));
    const claim = () => {
      places.held++;
      return () => void places.held--;
    };
    return { move, phases, places, claim };
  };

  it("dips once, then gives its place back", () => {
    const { move, phases, places, claim } = recorded();
    move.dip(claim);
    vi.advanceTimersByTime(DIP_MS - 1);
    expect([phases, places.held]).toEqual([["dip"], 1]);
    vi.advanceTimersByTime(1);
    expect([phases, places.held]).toEqual([["dip", undefined], 0]);
  });

  it("squashes in the old look, settles in the new, and holds its place until its act is over", () => {
    const { move, phases, places, claim } = recorded();
    move.squash(claim, () => settleMs("running"));
    vi.advanceTimersByTime(SQUASH_MS - 1);
    expect(phases).toEqual(["squash"]);
    vi.advanceTimersByTime(1);
    expect(phases).toEqual(["squash", "settle"]);
    vi.advanceTimersByTime(SPRING_MS + ACT_MS - 1);
    expect(places.held).toBe(1);
    vi.advanceTimersByTime(1);
    expect([phases, places.held]).toEqual([["squash", "settle", undefined], 0]);
  });

  it("settles into the last look wanted while it squashed, without starting over", () => {
    const { move, phases, places, claim } = recorded();
    let pose: "running" | "waiting" = "running";
    move.squash(claim, () => settleMs(pose));
    vi.advanceTimersByTime(SQUASH_MS - 10);
    pose = "waiting";
    move.squash(claim, () => settleMs(pose));
    vi.advanceTimersByTime(10);
    expect([phases, places.held]).toEqual([["squash", "settle"], 1]);
    // Needs you has no act, so it is still as soon as it is up.
    vi.advanceTimersByTime(SPRING_MS);
    expect([phases, places.held]).toEqual([["squash", "settle", undefined], 0]);
  });

  it("starts over for a change while it settles, in one place, not two", () => {
    const { move, phases, places, claim } = recorded();
    move.squash(claim, () => settleMs("running"));
    vi.advanceTimersByTime(SQUASH_MS + 500);
    move.squash(claim, () => settleMs("done"));
    expect([phases, places.held]).toEqual([
      ["squash", "settle", undefined, "squash"],
      1,
    ]);
  });

  it("gives way to a change that comes in as its settle is drawn, whose own squash then lasts its time", () => {
    const phases: (MovePhase | undefined)[] = [];
    const claim = () => () => {};
    let changed = false;
    const move: Move = new Move((phase) => {
      phases.push(phase);
      if (phase !== "settle" || changed) return;
      changed = true;
      move.squash(claim, () => 50);
    });
    move.squash(claim, () => 10);
    vi.advanceTimersByTime(SQUASH_MS + SQUASH_MS - 1);
    expect(phases).toEqual(["squash", "settle", undefined, "squash"]);
    vi.advanceTimersByTime(1 + 50);
    expect(phases).toEqual(["squash", "settle", undefined, "squash", "settle", undefined]);
  });

  it("shows nothing without a place, and gives its place back when stopped", () => {
    const { move, phases, places, claim } = recorded();
    move.squash(() => undefined, () => 0);
    move.dip(() => undefined);
    move.stop();
    expect(phases).toEqual([]);
    move.squash(claim, () => 0);
    move.stop();
    vi.runAllTimers();
    expect([phases, places.held]).toEqual([["squash", undefined], 0]);
  });
});

describe("the stylesheet's half of a move", () => {
  const sheet = (file: string) =>
    readFileSync(join(import.meta.dirname, "..", file), "utf8");

  it("lasts as long as the code waits", () => {
    const tokens = sheet("tokens.css");
    for (const [token, ms] of [
      ["dip", DIP_MS],
      ["squash", SQUASH_MS],
      ["spring", SPRING_MS],
      ["act", ACT_MS],
    ] as const)
      expect(tokens).toContain(`--motion-${token}: ${ms}ms;`);
  });

  it("raises a Shelf tile's character by the pose drawn, never by the tile's own, which is ahead while it squashes", () => {
    const rules = [
      ...sheet("board/shelf-tile.css").matchAll(/^\.shelf-tile-peek.*data-pose.*$/gm),
    ].map(([rule]) => rule);
    expect(rules).toHaveLength(6);
    for (const rule of rules)
      expect(rule).toMatch(/^[^>]*data-style[^>]* > [^>]*data-pose[^>]*$/);
    for (const rule of rules) expect(rule.split(" > ")[0]).not.toContain("data-pose");
  });

  it("has an act for each pose that acts and no other, each defined, and none loops", () => {
    const css = sheet("app.css");
    const acts = [
      ...css.matchAll(/[^{}]*\[data-settle\][^{}]*\[data-pose=[^{}]*\{[^}]*\}/g),
    ].map(([rule]) => rule);
    const posed = acts.flatMap((rule) =>
      [...rule.matchAll(/data-pose='([\w-]+)'/g)].map(([, pose]) => pose),
    );
    expect(new Set(posed)).toEqual(ACTING);
    expect(CHARACTER_POSES.filter((pose) => !ACTING.has(pose))).toEqual([
      "waiting",
      "needs-permission",
      "waiting-on-review",
      "hibernated",
      "stopped-by-restart",
    ]);
    const keyframes = new Set(
      [...css.matchAll(/@keyframes (figure-[\w-]+)/g)].map(([, name]) => name),
    );
    const played = [
      ...css.matchAll(/animation(?:-name)?:[^;]*;/g),
    ]
      .map(([line]) => line)
      .filter((line) => line.includes("figure-"));
    for (const line of played) expect(line).not.toContain("infinite");
    const names = played.flatMap((line) =>
      [...line.matchAll(/(?<!-)figure-[\w-]+/g)].map(([name]) => name),
    );
    expect(new Set(names)).toEqual(keyframes);
  });
});
