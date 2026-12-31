import { STICK_DISTANCE, stillFollowing, type ScrollAt } from './chat-follow';
import { backTo, readingOf, scaleOf, type KeptReading, type Rows } from './chat-reading';

/** A part of the chat, and where its top is in the window. */
export interface ChatPart {
  isConnected: boolean;
  getBoundingClientRect(): { top: number };
}

/** The chat's scroller: its own box too, and how large that is in the window. */
export interface ChatLog extends ScrollAt {
  offsetWidth: number;
  offsetHeight: number;
  getBoundingClientRect(): { height: number };
}

/** Where a press left a chat that still follows, and the chat's box then. */
interface Held {
  top: number;
  width: number;
  height: number;
}

/** What opens or closes something in the chat when it is pressed. */
const OPENERS = '[aria-expanded], summary, .chat-agents-hidden button';

const toEnd = ({ scrollHeight, scrollTop, clientHeight }: ScrollAt) => scrollHeight - scrollTop - clientHeight;

/**
 * Where a chat is scrolled to: at the end of its conversation, which it follows, or where the reader left it. Opening or
 * closing something by hand moves nothing the reader was looking at, at the end too. After it the chat follows only while
 * its end is within reach: once what was opened pushes the end further off, then or as it loads, the reader is reading
 * that, until they scroll to the end or close it. So are they when the chat scrolls up to show a panel they opened.
 */
export class ChatPlace {
  #follows = true;
  /** Where the last scroll left it: a scroll up from there is the reader's. */
  #lastTop = 0;
  /** While this is set the chat stays where a press left it, though it follows. */
  #held: Held | undefined;
  /** Where the reader is, kept for the chat that takes this one's place. */
  readonly #kept: KeptReading | undefined;
  /** It has shown the conversation, so where it is scrolled to is where the reader is. */
  #begun = false;

  constructor(kept?: KeptReading) {
    this.#kept = kept;
  }

  /** The conversation gained something, or is drawn another way. */
  gained(log: ChatLog): void {
    this.#held = undefined;
    this.resized(log);
  }

  /** The conversation is drawn. The first time, it goes to where the reader was in the chat it took the place of. */
  begins(log: ChatLog & Rows): void {
    if (this.#begun) return;
    this.#begun = true;
    const reading = this.#kept?.get();
    if (reading === undefined || !backTo(log, reading)) return;
    this.leave();
    this.#lastTop = log.scrollTop;
  }

  /**
   * Notes where the reader is, once a scroll has ended: not on each frame of one, and not as the chat goes, when it may
   * be behind another tab. A chat that isn't drawn has no rows to tell by.
   */
  note(log: ChatLog & Rows): void {
    if (this.#begun && log.clientHeight > 0) this.#kept?.set(this.#follows ? undefined : readingOf(log));
  }

  /** The chat, or something in it, changed size. */
  resized(log: ChatLog): void {
    const held = this.#held;
    if (held) {
      // Its own box changed, as under a message box that grew: it goes to its end, as it would with nothing opened.
      const reshaped = log.offsetWidth !== held.width || log.offsetHeight !== held.height;
      // Otherwise it is what was opened that grew.
      if (!reshaped) this.#follows = toEnd(log) < STICK_DISTANCE;
      if (reshaped || !this.#follows) this.#held = undefined;
    }
    if (this.#follows && !this.#held) log.scrollTop = log.scrollHeight;
  }

  /** The chat scrolled, by the reader's hand or its own. */
  scrolled(log: ChatLog): void {
    const own = this.#held !== undefined && Math.abs(log.scrollTop - this.#held.top) < 1;
    if (!own) {
      // A scroll by hand from where a press left it, down too, is the reader reading: only the end follows again.
      this.#follows = stillFollowing(this.#follows && !this.#held, log, this.#lastTop);
      this.#held = undefined;
    }
    this.#lastTop = log.scrollTop;
  }

  /** It was scrolled to a message further up: it stops following. */
  leave(): void {
    this.#follows = false;
    this.#held = undefined;
  }

  /**
   * Something is about to open or close by hand. Returns what puts `still` back where it is now, once that is drawn. One
   * that goes with what it closed is put nowhere: the chat stays scrolled to where it was.
   */
  pressed(log: ChatLog, still: ChatPart, opens = true): () => void {
    const before = still.getBoundingClientRect().top;
    return () => {
      if (still.isConnected) {
        const moved = still.getBoundingClientRect().top - before;
        if (moved !== 0) log.scrollTop += moved / scaleOf(log);
      }
      const left = toEnd(log);
      this.#follows = left < STICK_DISTANCE;
      // What was opened may load yet, so only a closing goes on with the end at once.
      const holds = this.#follows && (opens || left > 1);
      this.#held = holds ? { top: log.scrollTop, width: log.offsetWidth, height: log.offsetHeight } : undefined;
      this.#lastTop = log.scrollTop;
    };
  }
}

/** How a page tells of its changes and its next frame. */
interface PageWatch {
  Changes: new (told: () => void) => Pick<MutationObserver, 'observe' | 'disconnect'>;
  frame(run: () => void): void;
}

/**
 * Runs `then` as soon as what a press in `log` opens or closes is in the page, which is before the press's own task ends.
 * Not in the next frame: under load that comes late, and would undo a scroll the reader made since. A press that has
 * changed nothing by then is let go.
 */
export function onceDrawn(
  log: Node,
  then: () => void,
  { Changes, frame }: PageWatch = { Changes: MutationObserver, frame: (run) => void requestAnimationFrame(run) },
): void {
  const changes = new Changes(() => {
    changes.disconnect();
    then();
  });
  changes.observe(log, { childList: true, subtree: true, characterData: true, attributeFilter: ['aria-expanded', 'open'] });
  frame(() => changes.disconnect());
}

/**
 * What to keep still for a press on `target` in a chat, if it opens or closes something, and which of the two it does.
 * That is the control pressed, but for Show all, which stands under the text it opens: there it is the text, whose first
 * lines are being read.
 */
export function heldStill(target: Element): { still: Element; opens: boolean } | undefined {
  const control = target.closest(OPENERS);
  if (!control) return undefined;
  const opens = isShut(control);
  const above = opens && control.matches('.chat-more') ? control.previousElementSibling : null;
  return { still: above ?? control, opens };
}

/** Whether what a control opens is shut now. */
function isShut(control: Element): boolean {
  const expanded = control.getAttribute('aria-expanded');
  if (expanded !== null) return expanded === 'false';
  if (control.matches('summary')) return !(control.parentElement as HTMLDetailsElement | null)?.open;
  return true;
}
