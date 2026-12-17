import { describe, expect, test } from 'vitest';
import { chatStyleOf, DEFAULT_CHAT_STYLE } from './chat-style';

describe('the chat look kept for every window', () => {
  test('is the one stored, or Column for none or one this version does not know', () => {
    expect(chatStyleOf('compact')).toBe('compact');
    expect(chatStyleOf('column')).toBe('column');
    expect(chatStyleOf(undefined)).toBe('column');
    expect(chatStyleOf('bubbles')).toBe(DEFAULT_CHAT_STYLE);
  });

  test('is Column for a style the app used to have', () => {
    for (const old of ['cards', 'timeline', 'status-line']) expect(chatStyleOf(old)).toBe('column');
  });
});
