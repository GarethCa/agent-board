import { describe, expect, test } from 'vitest';
import { CHAT_LOOKS } from './chat-looks';
import { CHAT_STYLES, chatStyleOf, DEFAULT_CHAT_STYLE, defaultChatStyle } from './chat-style';

describe('the chat look kept for every window', () => {
  test('is the one stored, or Folded for none or one this version does not know', () => {
    expect(chatStyleOf('thread')).toBe('thread');
    expect(chatStyleOf('column')).toBe('column');
    expect(chatStyleOf(undefined)).toBe('folded');
    expect(chatStyleOf('bubbles')).toBe('folded');
  });

  test('is Cards again for Cards kept from before the looks', () => {
    expect(chatStyleOf('cards')).toBe('cards');
  });

  test('is Folded for a look the app no longer has', () => {
    for (const old of ['notes', 'compact', 'document', 'timeline', 'status-line']) expect(chatStyleOf(old)).toBe('folded');
  });

  test('falls back to the look a window was opened with, as the end-to-end specs open theirs', () => {
    expect(chatStyleOf(undefined, 'column')).toBe('column');
    expect(chatStyleOf('compact', 'column')).toBe('column');
    expect(chatStyleOf('hover', 'column')).toBe('hover');
  });
});

describe('the look a window opens with before one is picked', () => {
  test('is Folded, unless its query names a look on offer', () => {
    expect(defaultChatStyle('')).toBe('folded');
    expect(defaultChatStyle('?chatLook=column')).toBe('column');
    expect(defaultChatStyle('?chatLook=notes')).toBe('folded');
  });
});

describe('the looks on offer', () => {
  test('are six, Thread first and Column last, with Folded the default', () => {
    expect(CHAT_STYLES).toEqual(['thread', 'hover', 'chips', 'folded', 'cards', 'column']);
    expect(CHAT_STYLES.map((style) => CHAT_LOOKS[style].name)).toEqual(['Thread', 'Hover', 'Chips', 'Folded', 'Cards', 'Column']);
    expect(DEFAULT_CHAT_STYLE).toBe('folded');
  });

  test('say Cards is the chat as it was before 0.12', () => {
    expect(CHAT_LOOKS.cards.about).toMatch(/before 0\.12/);
    expect(CHAT_LOOKS.cards.work).toBe('cards');
  });

  test('draw the work of Chips as chips between the words, and of Folded in one summary at the top of each reply', () => {
    expect(CHAT_LOOKS.chips.work).toBe('chips');
    expect(CHAT_LOOKS.folded.work).toBe('top');
  });

  test('draw the work of Thread and Hover as its own lines, hung off a rule between the words', () => {
    expect(CHAT_LOOKS.thread.work).toBe('ruled');
    expect(CHAT_LOOKS.hover.work).toBe('ruled');
  });
});
