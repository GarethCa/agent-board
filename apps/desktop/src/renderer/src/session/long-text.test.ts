import { describe, expect, test } from 'vitest';
import { CLAMP_LINES } from './agent-message';
import { hidesLines, isLong, isShort, OWN_LINES } from './long-text';

describe('when a message is long', () => {
  test('it has more lines than the fold shows', () => {
    expect(isLong('a\nb\nc\nd', 4)).toBe(false);
    expect(isLong('a\nb\nc\nd\ne', 4)).toBe(true);
    expect(isLong('a\nb\nc\nd\ne', OWN_LINES)).toBe(false);
  });

  test('just over the limit, not at it', () => {
    const lines = (count: number) => Array.from({ length: count }, () => 'x').join('\n');
    expect([isLong(lines(OWN_LINES), OWN_LINES), isLong(lines(OWN_LINES + 1), OWN_LINES)]).toEqual([false, true]);
    expect([isLong(lines(CLAMP_LINES), CLAMP_LINES), isLong(lines(CLAMP_LINES + 1), CLAMP_LINES)]).toEqual([false, true]);
  });

  test('or one line long enough to wrap past them', () => {
    expect(isLong('x'.repeat(40), 4)).toBe(false);
    expect(isLong('word '.repeat(80), 4)).toBe(true);
  });
});

describe('when a folded message hides lines', () => {
  test('it is taller than its fold by a line or more', () => {
    expect(hidesLines({ scrollHeight: 180, clientHeight: 160 })).toBe(true);
    expect(hidesLines({ scrollHeight: 160, clientHeight: 160 })).toBe(false);
  });

  test('never by the foot of its letters, which a tight line leaves outside it', () => {
    expect(hidesLines({ scrollHeight: 89, clientHeight: 86 })).toBe(false);
  });
});

describe('when a message is short', () => {
  test('it is one line of a sentence or two', () => {
    expect(isShort('What is still open in the release?')).toBe(true);
    expect(isShort('What is still open?\n')).toBe(true);
  });

  test('never several lines, or a paragraph', () => {
    expect(isShort('Two things:\n- one')).toBe(false);
    expect(isShort('word '.repeat(40))).toBe(false);
  });
});
