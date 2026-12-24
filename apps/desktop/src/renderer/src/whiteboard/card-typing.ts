// What is typed of a whiteboard's card: its source, and a code card's path, language and first line. All of it is saved
// one way, so one typing is one undo and never writes back a field that was not typed in. No React here, so it is unit-tested.
import { MAX_ITEM_DATA_BYTES, type WhiteboardBlockData } from '@agent-board/daemon/protocol';

/** How long typing pauses before what was typed is saved, ms. */
const SAVE_PAUSE_MS = 400;

/** A card's fields as they are typed. */
export interface CardTyped {
  source: string;
  path: string;
  language: string;
  startLine: string;
}

const bytesOf = (typed: CardTyped): number => new TextEncoder().encode(JSON.stringify(typed)).length;

/** What `typed` comes to. A first line that is no line number is left as `was`. */
const keptAs = ({ source, path, language, startLine }: CardTyped, was: number) => ({
  source,
  path: path.trim(),
  language: language.trim(),
  startLine: /^\s*[1-9]\d{0,8}\s*$/.test(startLine) ? Number(startLine) : was,
});

export interface CardTypingOptions {
  /** The card as typing begins. */
  data: WhiteboardBlockData;
  save(edit: Partial<WhiteboardBlockData>): void;
  /** Takes the card away, left with nothing in it. */
  remove(): void;
}

export function createCardTyping({ data, save, remove }: CardTypingOptions) {
  const { source, path = '', language = '', startLine = 1 } = data;
  let typed: CardTyped = { source, path, language, startLine: String(startLine) };
  /** The card as this typing found it, or last saved it: only what differs is sent. */
  let saved = keptAs(typed, startLine);
  let pause: ReturnType<typeof setTimeout> | undefined;
  let gone = false;

  const flush = () => {
    clearTimeout(pause);
    if (gone) return;
    const next = keptAs(typed, saved.startLine);
    const edit = Object.fromEntries(Object.entries(next).filter(([field, value]) => value !== saved[field as keyof typeof saved]));
    saved = next;
    if (Object.keys(edit).length > 0) save(edit);
  };

  return {
    get typed() {
      return typed;
    },
    /** Takes `change`, saved once typing pauses. False, and nothing taken, when it would make more than a card holds. */
    type(change: Partial<CardTyped>): boolean {
      const next = { ...typed, ...change };
      const bytes = bytesOf(next);
      if (bytes > MAX_ITEM_DATA_BYTES && bytes > bytesOf(typed)) return false;
      typed = next;
      clearTimeout(pause);
      pause = setTimeout(flush, SAVE_PAUSE_MS);
      return true;
    },
    /** Saves what was typed since the last save. */
    flush,
    /** Typing ends. False when the card was left with nothing in it, and so is gone. */
    finish(): boolean {
      if (typed.source.trim() !== '' || typed.path.trim() !== '') {
        flush();
        return true;
      }
      clearTimeout(pause);
      if (!gone) remove();
      gone = true;
      return false;
    },
  };
}
