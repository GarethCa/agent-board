import { describe, expect, test } from 'vitest';
import { chatStyleOf, defaultChatStyle } from './chat-style';

describe('the chat look kept for every window', () => {
  test('is the one stored, or Folded for none or one this version does not know', () => {
    expect(chatStyleOf('thread')).toBe('thread');
    expect(chatStyleOf('column')).toBe('column');
    // Cards kept from before the looks.
    expect(chatStyleOf('cards')).toBe('cards');
    expect(chatStyleOf(undefined)).toBe('folded');
    expect(chatStyleOf('bubbles')).toBe('folded');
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
