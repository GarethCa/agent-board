import { describe, expect, it } from 'vitest';
import { CHAT_JUMP_TTL, chatJumpOf, findJumpTarget, jumpNeedles } from './chat-jump';

/** An element as the finder reads it: its words, its `data-at` and its children. */
interface Fake {
  name: string;
  textContent: string;
  at?: string;
  children: Fake[];
  getAttribute(name: string): string | null;
}
const el = (name: string, at: string | undefined, ...parts: (string | Fake)[]): Fake => ({
  name,
  at,
  textContent: parts.map((part) => (typeof part === 'string' ? part : part.textContent)).join(''),
  children: parts.filter((part): part is Fake => typeof part !== 'string'),
  getAttribute: (attribute) => (attribute === 'data-at' ? (at ?? null) : null),
});
const found = (log: Fake, at: string, needles: string[]) => (findJumpTarget(log as unknown as Element, at, needles) as unknown as Fake | undefined)?.name;
const marking = (text: string, word: string) => Array.from({ length: word.length }, (_, n) => text.indexOf(word) + n);

describe('jumpNeedles', () => {
  it('looks for the words round the first match, then fewer, then the word alone', () => {
    const text = 'we saw the flaky retry in the gate again today';
    expect(jumpNeedles(text, marking(text, 'retry'))).toEqual(['the flaky retry in the', 'flaky retry in', 'retry']);
  });

  it('leaves out the ellipsis of a snippet cut from its message', () => {
    const text = '…the flaky retry…';
    expect(jumpNeedles(text, marking(text, 'retry'))).toEqual(['the flaky retry', 'retry']);
  });

  it('keeps to the words there are at either end', () => {
    const text = 'retry it now please';
    expect(jumpNeedles(text, marking(text, 'retry'))[0]).toBe('retry it now please');
  });

  it('has nothing to look for in an empty message', () => {
    expect(jumpNeedles('', [])).toEqual([]);
  });
});

describe('findJumpTarget', () => {
  const log = el(
    'log',
    undefined,
    el('older', 'T1', el('older-words', undefined, 'the flaky retry in the gate')),
    el('newer', 'T2', 'the flaky\n retry  in the gate again'),
    el('run', 'T3 T4', el('call', 'T4', 'Bash pnpm retry')),
    el('twin-a', 'T5', 'first of two at once'),
    el('twin-b', 'T5', 'second of two at once'),
  );

  it('finds the message written at the time the hit names, whatever words a later message shares', () => {
    expect(found(log, 'T1', ['flaky retry in the gate'])).toBe('older');
    expect(found(log, 'T2', ['flaky retry in the gate'])).toBe('newer');
  });

  it('finds a call in a folded run by any of its times, and the call itself once the run is open', () => {
    expect(found(log, 'T3', ['retry'])).toBe('run');
    expect(found(log, 'T4', ['retry'])).toBe('call');
  });

  it('tells messages written at the same time apart by their words', () => {
    expect(found(log, 'T5', ['first of two'])).toBe('twin-a');
    expect(found(log, 'T5', ['nowhere'])).toBe('twin-b');
  });

  it('finds nothing when no message drawn was written then, though others hold the words', () => {
    expect(found(log, 'T9', ['flaky retry'])).toBeUndefined();
  });
});

describe('chatJumpOf', () => {
  const raw = JSON.stringify({ sessionId: 's1', messageAt: 'T1', text: 'retry', marks: [0, 1], asked: 1_000 });

  it('reads a jump for this session while it is fresh, or for any session when none is named', () => {
    expect(chatJumpOf(raw, 's1', 1_000 + CHAT_JUMP_TTL)).toEqual({ sessionId: 's1', messageAt: 'T1', text: 'retry', marks: [0, 1], asked: 1_000 });
    expect(chatJumpOf(raw, undefined, 1_000)?.sessionId).toBe('s1');
  });

  it('ignores one for another session, one gone stale, and one that is no jump', () => {
    expect(chatJumpOf(raw, 's2', 1_000)).toBeUndefined();
    expect(chatJumpOf(raw, 's1', 1_001 + CHAT_JUMP_TTL)).toBeUndefined();
    expect(chatJumpOf('{', 's1', 1_000)).toBeUndefined();
    expect(chatJumpOf('{"sessionId":"s1"}', 's1', 1_000)).toBeUndefined();
    expect(chatJumpOf(JSON.stringify({ sessionId: 's1', text: 'retry', marks: [], asked: 1_000 }), 's1', 1_000)).toBeUndefined();
    expect(chatJumpOf(undefined, 's1', 1_000)).toBeUndefined();
  });
});
