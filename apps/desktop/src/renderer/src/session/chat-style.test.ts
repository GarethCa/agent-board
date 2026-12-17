import { describe, expect, test } from 'vitest';
import { CHAT_LOOKS } from './chat-looks';
import { CHAT_STYLES, chatStyleOf, DEFAULT_CHAT_STYLE } from './chat-style';

describe('the chat look kept for every window', () => {
  test('is the one stored, or Column for none or one this version does not know', () => {
    expect(chatStyleOf('compact')).toBe('compact');
    expect(chatStyleOf('column')).toBe('column');
    expect(chatStyleOf(undefined)).toBe('column');
    expect(chatStyleOf('bubbles')).toBe(DEFAULT_CHAT_STYLE);
  });

  test('is Cards again for Cards kept from before the looks', () => {
    expect(chatStyleOf('cards')).toBe('cards');
  });

  test('is Column for a style the app no longer has', () => {
    for (const old of ['timeline', 'status-line']) expect(chatStyleOf(old)).toBe('column');
  });
});

describe('the looks on offer', () => {
  test('are five, Cards last, with Column the default', () => {
    expect(CHAT_STYLES).toEqual(['column', 'notes', 'compact', 'document', 'cards']);
    expect(DEFAULT_CHAT_STYLE).toBe('column');
  });

  test('say Cards is the chat as it was before 0.12', () => {
    expect(CHAT_LOOKS.cards.name).toBe('Cards');
    expect(CHAT_LOOKS.cards.about).toMatch(/before 0\.12/);
    expect(CHAT_LOOKS.cards.work).toBe('cards');
  });
});
