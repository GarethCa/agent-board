// A message of an agent's conversation that ⌘K found, for the agent's chat to show: opening a chat hit opens the
// agent's view, which may be in another window, and its chat scrolls to the message and flashes it. Kept in a stored
// value every window hears, and good for a short while: a chat that opens much later starts at its end as usual.

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { storedValue } from '../stored-value';

/** The message to show: when it was written, which the chat's entry carries too, and its words as the search found them. */
export interface ChatJump {
  sessionId: string;
  /** The message's `at`, as its transcript gives it. */
  messageAt: string;
  text: string;
  marks: readonly number[];
  /** When it was asked for, in milliseconds since the epoch. */
  asked: number;
}

/** How long a jump waits for its chat to show. */
export const CHAT_JUMP_TTL = 30_000;

const stored = storedValue('agent-board.chat-jump');

/** Asks the chat of `sessionId`, in whichever window shows it, to show this message. */
export function requestChatJump(sessionId: string, hit: { messageAt: string; text: string; marks: readonly number[] }, now = Date.now()): void {
  stored.set(JSON.stringify({ sessionId, messageAt: hit.messageAt, text: hit.text, marks: hit.marks, asked: now } satisfies ChatJump));
}

/** Forgets the jump asked for, once a chat has shown it. */
export function chatJumpDone(): void {
  stored.set(undefined);
}

/** The jump `raw` holds, if it is one and still fresh at `now`: for `sessionId`, unless that is left out. */
export function chatJumpOf(raw: string | undefined, sessionId: string | undefined, now: number): ChatJump | undefined {
  if (raw === undefined) return undefined;
  try {
    const jump = JSON.parse(raw) as Partial<ChatJump>;
    if (typeof jump.sessionId !== 'string' || typeof jump.messageAt !== 'string' || typeof jump.text !== 'string' || !Array.isArray(jump.marks) || typeof jump.asked !== 'number') return undefined;
    if (sessionId !== undefined && jump.sessionId !== sessionId) return undefined;
    return now - jump.asked <= CHAT_JUMP_TTL ? (jump as ChatJump) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The jump asked for this session's chat, if any, kept current as one is asked for here or in another window: the
 * same object until another is asked for. One no chat showed is forgotten as it goes stale, its words with it.
 */
export function useChatJump(sessionId: string | undefined): ChatJump | undefined {
  const raw = useSyncExternalStore(stored.subscribe, stored.get, () => undefined);
  const jump = useMemo(() => (sessionId === undefined ? undefined : chatJumpOf(raw, sessionId, Date.now())), [raw, sessionId]);
  useEffect(() => {
    if (raw === undefined) return;
    const asked = chatJumpOf(raw, undefined, Date.now());
    const forget = () => {
      if (stored.get() === raw) chatJumpDone();
    };
    if (asked === undefined) {
      forget();
      return;
    }
    const timer = setTimeout(forget, asked.asked + CHAT_JUMP_TTL - Date.now());
    return () => clearTimeout(timer);
  }, [raw]);
  return jump;
}

/**
 * What to look for in the chat to find the message, most telling first: the words round the first match, then fewer
 * of them, then the matched word alone. A snippet is cut from the message with an ellipsis at a cut end, which the
 * chat doesn't show, and the chat may draw the words in other elements, so each is a short run of whole words.
 */
export function jumpNeedles(text: string, marks: readonly number[]): string[] {
  const words = [...text.matchAll(/[^\s…]+/g)].map((match) => ({ word: match[0], from: match.index, to: match.index + match[0].length }));
  if (words.length === 0) return [];
  const first = marks.length === 0 ? 0 : Math.min(...marks);
  const at = Math.max(0, words.findIndex((word) => word.to > first));
  const around = (count: number) => {
    const from = Math.max(0, Math.min(at - Math.floor(count / 2), words.length - count));
    return words
      .slice(from, from + count)
      .map((word) => word.word)
      .join(' ');
  };
  return [...new Set([around(5), around(3), words[at]!.word])];
}

/** Text with its runs of white space as one space, as it reads. */
function collapsed(text: string | null): string {
  return (text ?? '').replace(/\s+/g, ' ');
}

/** The elements of `log` that carry `at` in their `data-at`, in the conversation's order. */
function elementsAt(log: Element, at: string): Element[] {
  const found: Element[] = [];
  const visit = (element: Element) => {
    for (const child of Array.from(element.children)) {
      if (child.getAttribute('data-at')?.split(' ').includes(at)) found.push(child);
      visit(child);
    }
  };
  visit(log);
  return found;
}

/**
 * The message of `log` written at `at`: the last element carrying it, the innermost, as a folded run of calls holds
 * its calls once opened. Where several messages share the time, the first needle that one of them holds tells them
 * apart. None when nothing drawn carries it: never a message of other words.
 */
export function findJumpTarget(log: Element, at: string, needles: readonly string[]): Element | undefined {
  const candidates = elementsAt(log, at);
  for (const needle of needles) {
    const found = candidates.findLast((element) => collapsed(element.textContent).includes(needle));
    if (found !== undefined) return found;
  }
  return candidates.at(-1);
}
