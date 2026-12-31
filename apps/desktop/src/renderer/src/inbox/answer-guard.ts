/** How long a question must have been up before its answers can be pressed. */
export const ANSWERS_AFTER_MS = 500;

/**
 * Whether a press of an answer was meant for the question it is on. One question can take another's place, or a list's,
 * under the pointer: the next press of a quick run would then answer what the user has not read. So no press of a run
 * counts unless its first was on this question once it was `settled`. A short pause starts a new run.
 */
export function answerGuard() {
  let settled = false;
  /** The run of presses going on began here. */
  let mouse = false;
  /** False from a key pressed too soon until its click has come. */
  let key = true;
  return {
    settle() {
      settled = true;
    },
    /** The mouse went down anywhere, `here` on this question or not; `count` is which press of a run it is (`MouseEvent.detail`). */
    down(count: number, here: boolean) {
      if (count <= 1) mouse = settled && here;
    },
    /** Return or Space went down, and not as a repeat: Space's click comes only as it goes up. */
    key() {
      key = settled;
    },
    /** Whether a click counts; the keyboard's, and a card's answer keys', have a `count` of 0. */
    takes(count: number): boolean {
      if (count > 0) return settled && mouse;
      const counts = settled && key;
      key = true;
      return counts;
    },
  };
}
