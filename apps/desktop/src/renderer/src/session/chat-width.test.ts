import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { CHAT_STYLES } from './chat-style';
import {
  CHAT_WIDTH_FULL,
  CHAT_WIDTH_NARROW,
  CHAT_WIDTH_STEP,
  CHAT_WIDTH_WIDEST,
  chatWidthFor,
  chatWidthsOf,
  chatWidthStyle,
  chatWidthsShown,
  chatWidthText,
  drawnChatWidth,
  endChatWidthPreview,
  LOOK_WIDTHS,
  previewChatWidth,
  setChatWidth,
  shownChatWidth,
  storedChatWidths,
} from './chat-width';

describe('the width a look is drawn at', () => {
  test('is its own, once set', () => {
    expect(chatWidthFor('column', { column: 600 })).toBe(600);
    expect(chatWidthFor('thread', { column: 600, thread: 900 })).toBe(900);
  });

  test('is the one width set, for a look never set, when exactly one look has one', () => {
    expect(chatWidthFor('thread', { column: 600 })).toBe(600);
    expect(chatWidthFor('hover', { cards: CHAT_WIDTH_FULL })).toBe(CHAT_WIDTH_FULL);
  });

  test("is the look's own default when no look has a width set", () => {
    expect(chatWidthFor('column', {})).toBeUndefined();
    expect(shownChatWidth('column', {})).toBe(LOOK_WIDTHS.column);
    expect(shownChatWidth('cards', {})).toBe(CHAT_WIDTH_FULL);
  });

  test("is the look's own default when two or more other looks have widths set", () => {
    const widths = { column: 600, thread: 900 };
    expect(chatWidthFor('hover', widths)).toBeUndefined();
    expect(shownChatWidth('hover', widths)).toBe(LOOK_WIDTHS.hover);
  });
});

describe('the widths kept', () => {
  test('read back what was stored, on its notch', () => {
    expect(chatWidthsOf(storedChatWidths({ column: 600, cards: CHAT_WIDTH_FULL }))).toEqual({ column: 600, cards: CHAT_WIDTH_FULL });
    expect(chatWidthsOf(JSON.stringify({ column: 611 }))).toEqual({ column: 620 });
  });

  test('keep a number within Narrow and the widest: only `full` reads as Full', () => {
    expect(chatWidthsOf(JSON.stringify({ column: 10, thread: 99999 }))).toEqual({ column: CHAT_WIDTH_NARROW, thread: CHAT_WIDTH_WIDEST });
    expect(chatWidthsOf(JSON.stringify({ column: 'full' }))).toEqual({ column: CHAT_WIDTH_FULL });
  });

  test('keep Full as its own value, not a width in pixels', () => {
    expect(storedChatWidths({ column: 600, thread: CHAT_WIDTH_FULL })).toBe(JSON.stringify({ column: 600, thread: 'full' }));
  });

  test('drop what is not a width or not a look, and read nothing for nothing or garbage', () => {
    expect(chatWidthsOf(JSON.stringify({ column: 'wide', bubbles: 600, thread: 700 }))).toEqual({ thread: 700 });
    expect(chatWidthsOf(undefined)).toEqual({});
    expect(chatWidthsOf('{not json')).toEqual({});
    expect(chatWidthsOf('[600]')).toEqual({});
  });

  test('store nothing when no look has a width', () => {
    expect(storedChatWidths({})).toBeUndefined();
  });
});

describe('the slider', () => {
  test('runs from Narrow, about 60 characters, to Full, a notch past the widest', () => {
    expect(CHAT_WIDTH_NARROW).toBe(480);
    expect(CHAT_WIDTH_FULL).toBe(CHAT_WIDTH_WIDEST + CHAT_WIDTH_STEP);
    for (const width of Object.values(LOOK_WIDTHS)) expect((width - CHAT_WIDTH_NARROW) % CHAT_WIDTH_STEP).toBe(0);
  });

  test('words its ends and the widths between', () => {
    expect(chatWidthText(CHAT_WIDTH_NARROW)).toBe('Narrow');
    expect(chatWidthText(CHAT_WIDTH_FULL)).toBe('Full');
    expect(chatWidthText(720)).toBe('720 px');
  });
});

describe('what a width sets on the chat', () => {
  test('is nothing for a look at its own default', () => {
    expect(chatWidthStyle(undefined)).toBeUndefined();
  });

  test('is the width, or the whole pane for Full', () => {
    expect(chatWidthStyle(600)).toEqual({ '--chat-width': '600px' });
    expect(chatWidthStyle(CHAT_WIDTH_FULL)).toEqual({ '--chat-width': '100vw' });
  });
});

describe("each look's default", () => {
  test('is the width its stylesheet draws it at, so the slider sits where the words are', () => {
    const tokens = readFileSync(join(import.meta.dirname, '../tokens.css'), 'utf8');
    const px = (name: string) => Number(new RegExp(`${name}:\\s*(\\d+)px`).exec(tokens)?.[1]);
    expect(LOOK_WIDTHS).toEqual({
      column: px('--size-chat-measure'),
      thread: px('--size-chat-measure'),
      hover: px('--size-chat-measure'),
      chips: px('--size-chat-measure'),
      folded: px('--size-chat-measure'),
      cards: CHAT_WIDTH_FULL,
    });
  });
});

describe('setting a width', () => {
  const saved = new Map<string, string>();
  const kept = () => chatWidthsOf(saved.get('agent-board.chat-width'));
  beforeEach(() => {
    saved.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  test('keeps it for that look alone, beside the others', () => {
    setChatWidth('column', 600);
    setChatWidth('thread', CHAT_WIDTH_FULL);
    expect(kept()).toEqual({ column: 600, thread: CHAT_WIDTH_FULL });
  });

  test("from a menu's slider is only shown while dragged, and kept once let go", () => {
    previewChatWidth('column', 560);
    expect(chatWidthsShown(saved.get('agent-board.chat-width'))).toEqual({ column: 560 });
    expect(saved.has('agent-board.chat-width')).toBe(false);
    setChatWidth('column', 600);
    endChatWidthPreview();
    expect(kept()).toEqual({ column: 600 });
    expect(chatWidthsShown(saved.get('agent-board.chat-width'))).toEqual({ column: 600 });
  });

  test("from a menu's slider put back, or closed mid-drag, leaves what is kept as it was, a change made meanwhile too", () => {
    setChatWidth('thread', 900);
    previewChatWidth('column', 560);
    // Set in Settings, or another window, while the drag goes on.
    setChatWidth('hover', 620);
    endChatWidthPreview();
    expect(kept()).toEqual({ thread: 900, hover: 620 });
    expect(chatWidthsShown(saved.get('agent-board.chat-width'))).toEqual({ thread: 900, hover: 620 });
  });
});

describe('a chat drawn at its width', () => {
  test("takes its look's width, or the one width set, and nothing on the rail", () => {
    expect(drawnChatWidth('column', { column: 600 }, false)).toBe(600);
    expect(drawnChatWidth('hover', { column: 600 }, false)).toBe(600);
    expect(drawnChatWidth('column', {}, false)).toBeUndefined();
    expect(drawnChatWidth('column', { column: 600 }, true)).toBeUndefined();
  });

  // Every rule in the looks' sheet, as its selector and what it declares.
  const rules = [...readFileSync(join(import.meta.dirname, 'chat-looks.css'), 'utf8').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector = '', body = '']) => ({
    selector: selector.trim(),
    body,
  }));

  test.each(CHAT_STYLES)('%s follows the width picked for it', (look) => {
    const follows = rules.filter(({ selector, body }) => selector.includes(`[data-style='${look}']`) && body.includes('var(--chat-width'));
    expect(follows).not.toEqual([]);
  });

  test('Cards runs the whole pane by default, so its default draws as its Full does', () => {
    expect(shownChatWidth('cards', {})).toBe(CHAT_WIDTH_FULL);
  });
});
