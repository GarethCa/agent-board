import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import type { CharacterLook } from "@agent-board/daemon/character";
import type { Harness } from "@agent-board/daemon/protocol";
import { Character, POSE_LABELS } from "./Character";
import {
  claimMove,
  HeldLook,
  isOnScreen,
  lookKey,
  Move,
  MOVE_PHASES,
  settleMs,
} from "./character-change";
import type { DrawnStyle } from "./characters";

/** Holds `look` back while the character changed less than three seconds ago (`HeldLook`), and says what to show. */
function useHeldLook(look: CharacterLook): CharacterLook {
  const [held] = useState(() => new HeldLook(look, 0));
  const [shown, setShown] = useState(look);
  const wanted = useRef(look);
  wanted.current = look;
  const key = lookKey(look);
  useEffect(() => {
    const wait = held.want(wanted.current, Date.now());
    setShown(held.shown);
    if (wait === null) return;
    const timer = setTimeout(() => {
      held.settle(Date.now());
      setShown(held.shown);
    }, wait);
    return () => clearTimeout(timer);
  }, [held, key, look.setBy]);
  return shown;
}

/**
 * How big the board draws `span`: the zoom, or 0 where it can't be seen (not laid out, off screen, or in a window that
 * isn't showing). Read only as it changes, at most every three seconds, so nothing hears the board's every move.
 */
function seenZoom(span: HTMLElement): number {
  if (document.hidden || span.offsetHeight === 0) return 0;
  const box = span.getBoundingClientRect();
  return isOnScreen(box, innerWidth, innerHeight)
    ? box.height / span.offsetHeight
    : 0;
}

/**
 * Moves `element` once whenever `look` changes, not when it first shows, and answers the look to draw: `look`, but for
 * Softer body and Little lamp the one before it until they are down. The phase is set on the element, so no redraw.
 */
function useMove(
  element: RefObject<HTMLElement | null>,
  look: CharacterLook,
  style: DrawnStyle,
): CharacterLook {
  const [leaving, setLeaving] = useState<CharacterLook | null>(null);
  const latest = useRef(look);
  const before = useRef(look);
  const [move] = useState(
    () =>
      new Move((phase) => {
        for (const each of MOVE_PHASES)
          element.current?.toggleAttribute(`data-${each}`, each === phase);
        const draw = () => setLeaving(phase === "squash" ? before.current : null);
        // The settle starts from a timer, where React would draw the new look later: the old one could be seen coming up.
        if (phase === "settle") flushSync(draw);
        else draw();
      }),
  );
  const key = lookKey(look);
  // Before the new look is painted, so one that squashes first never flashes it.
  useLayoutEffect(() => {
    before.current = latest.current;
    latest.current = look;
    const span = element.current;
    if (lookKey(before.current) === key || span === null) return;
    const claim = () =>
      claimMove(
        () => seenZoom(span),
        matchMedia("(prefers-reduced-motion: reduce)").matches,
      );
    if (style === "soft" || style === "lamp")
      move.squash(claim, () => settleMs(latest.current.pose));
    else move.dip(claim);
    // The key is the whole look, but for who set it.
  }, [element, move, key, style]);
  useLayoutEffect(() => () => move.stop(), [move, style]);
  return leaving ?? look;
}

/** What hovering the character says: whose pose it is, when it is the agent's own. The board's says nothing more than its word. */
function characterTitle({ pose, setBy }: CharacterLook): string | undefined {
  if (setBy === undefined) return undefined;
  // The agent's own word where the board's differs: it set "running a tool", drawn as the board's running.
  const label = pose === "running" ? "running a tool" : POSE_LABELS[pose];
  const word = label.charAt(0).toUpperCase() + label.slice(1);
  return setBy === null
    ? `${word} · set by the agent`
    : `${word} · set by ◎ ${setBy}`;
}

/**
 * An agent's own character on its tile, in the picked style: `pose` as the tile's word says it, or the agent's own pose
 * with its face and prop, held and moved as the rules for a change say.
 */
export const TileCharacter = memo(function TileCharacter({
  harness,
  pose,
  face,
  prop,
  setBy,
  style,
  height,
}: CharacterLook & { harness: Harness; style: DrawnStyle; height: number }) {
  const element = useRef<HTMLSpanElement>(null);
  const shown = useMove(
    element,
    useHeldLook({ pose, face, prop, setBy }),
    style,
  );
  return (
    <span
      ref={element}
      className="tile-character"
      data-pose={shown.pose}
      title={characterTitle(shown)}
    >
      {/* The tile's name and its status word say what this does. */}
      <Character
        harness={harness}
        pose={shown.pose}
        face={shown.face}
        prop={shown.prop}
        style={style}
        height={height}
        testId="tile-character"
        decorative
      />
    </span>
  );
});
