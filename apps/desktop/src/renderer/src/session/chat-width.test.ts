import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { CHAT_STYLES, type ChatStyle } from './chat-style';
import {
  CHAT_WIDTH_FULL,
  CHAT_WIDTH_NARROW,
  CHAT_WIDTH_STEP,
  CHAT_WIDTH_WIDEST,
  chatWidthFor,
  chatWidthsOf,
  chatWidthStyle,
  chatWidthText,
  drawnChatWidth,
  endChatWidthPreview,
  LOOK_WIDTHS,
  previewChatWidth,
  setChatWidth,
  shownChatWidth,
  storedChatWidths,
  WIDTH_PLACES,
} from './chat-width';

describe('the width a look is drawn at in a place', () => {
  test("is the look's own for that place, before the other place's", () => {
    const widths = { column: { board: 600, fullScreen: 900 } };
    expect(chatWidthFor('column', 'board', widths)).toBe(600);
    expect(chatWidthFor('column', 'fullScreen', widths)).toBe(900);
  });

  test("is the look's own for the other place, before another look's for this one", () => {
    const widths = { column: { board: 600 }, thread: { fullScreen: 900 } };
    expect(chatWidthFor('column', 'fullScreen', widths)).toBe(600);
    expect(chatWidthFor('thread', 'board', widths)).toBe(900);
  });

  test("is the one look set's, for a look never set: this place's, then the other's", () => {
    expect(chatWidthFor('thread', 'board', { column: { board: 600, fullScreen: 900 } })).toBe(600);
    expect(chatWidthFor('thread', 'fullScreen', { column: { board: 600, fullScreen: 900 } })).toBe(900);
    expect(chatWidthFor('hover', 'board', { cards: { fullScreen: CHAT_WIDTH_FULL } })).toBe(CHAT_WIDTH_FULL);
  });

  test.each(WIDTH_PLACES)("is the look's own default (%s) when no look is set, or two or more others are", (place) => {
    const others = { column: { board: 600 }, thread: { fullScreen: 900 } };
    for (const widths of [{}, others]) {
      expect(chatWidthFor('hover', place, widths)).toBeUndefined();
      expect(shownChatWidth('hover', place, storedChatWidths(widths))).toBe(LOOK_WIDTHS.hover);
    }
    expect(shownChatWidth('cards', place, undefined)).toBe(CHAT_WIDTH_FULL);
  });
});

describe('the widths kept', () => {
  const both = (width: number) => ({ board: width, fullScreen: width });

  test('read back what was stored, for each place', () => {
    const widths = { column: { board: 600 }, thread: { board: 700, fullScreen: 900 }, cards: { fullScreen: CHAT_WIDTH_FULL } };
    expect(chatWidthsOf(storedChatWidths(widths))).toEqual(widths);
  });

  test("read an earlier version's one width a look as set in both places", () => {
    const earlier = JSON.stringify({ column: 600, cards: 'full' });
    expect(chatWidthsOf(earlier)).toEqual({ column: both(600), cards: both(CHAT_WIDTH_FULL) });
    for (const place of WIDTH_PLACES) expect(drawnChatWidth('column', place, earlier)).toBe(600);
  });

  test('sit on a notch, within Narrow and the widest: only `full` reads as Full', () => {
    expect(chatWidthsOf(JSON.stringify({ column: 611, thread: { board: 10, fullScreen: 99999 } }))).toEqual({
      column: both(620),
      thread: { board: CHAT_WIDTH_NARROW, fullScreen: CHAT_WIDTH_WIDEST },
    });
  });

  test('keep Full as its own value, not a width in pixels', () => {
    expect(storedChatWidths({ column: { board: 600, fullScreen: CHAT_WIDTH_FULL } })).toBe(JSON.stringify({ column: { board: 600, fullScreen: 'full' } }));
  });

  test('drop what is not a width, a place or a look, and read nothing for nothing or garbage', () => {
    expect(chatWidthsOf(JSON.stringify({ column: 'wide', bubbles: 600, hover: {}, chips: null, thread: { board: 700, fullScreen: 'wide', rail: 500 } }))).toEqual({ thread: { board: 700 } });
    for (const value of [undefined, '{not json', '[600]', 'null']) expect(chatWidthsOf(value)).toEqual({});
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
  const stored = () => saved.get('agent-board.chat-width');
  const drawn = (look: ChatStyle) => WIDTH_PLACES.map((place) => drawnChatWidth(look, place, stored()));
  beforeEach(() => {
    saved.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    });
  });
  afterEach(() => {
    endChatWidthPreview();
    vi.unstubAllGlobals();
  });

  test('in one place takes the other along until it is set too', () => {
    setChatWidth('column', 'board', 600);
    expect(drawn('column')).toEqual([600, 600]);
    setChatWidth('column', 'fullScreen', 900);
    expect(drawn('column')).toEqual([600, 900]);
    setChatWidth('column', 'board', 500);
    expect(drawn('column')).toEqual([500, 900]);
    setChatWidth('column', 'fullScreen', CHAT_WIDTH_FULL);
    expect(drawn('column')).toEqual([500, CHAT_WIDTH_FULL]);
  });

  test("moves one place alone of a width an earlier version kept, and leaves the other looks' as they were", () => {
    saved.set('agent-board.chat-width', JSON.stringify({ column: 600, thread: 900 }));
    setChatWidth('column', 'board', 500);
    expect(drawn('column')).toEqual([500, 600]);
    expect(drawn('thread')).toEqual([900, 900]);
  });

  test("from a menu's slider is only shown while dragged, in its place alone, and kept once let go", () => {
    setChatWidth('column', 'board', 600);
    const before = stored();
    previewChatWidth('column', 'board', 560);
    // Full screen follows the board's here, but only what is kept.
    expect(drawn('column')).toEqual([560, 600]);
    expect(stored()).toBe(before);
    setChatWidth('column', 'board', 560);
    endChatWidthPreview();
    expect(drawn('column')).toEqual([560, 560]);
  });

  test("from a menu's slider put back, or closed mid-drag, leaves what is kept as it was, a change made meanwhile too", () => {
    setChatWidth('thread', 'board', 900);
    previewChatWidth('column', 'board', 560);
    // Set in Settings, or another window, while the drag goes on.
    setChatWidth('hover', 'board', 620);
    endChatWidthPreview();
    expect(chatWidthsOf(stored())).toEqual({ thread: { board: 900 }, hover: { board: 620 } });
    expect(drawn('column')).toEqual([undefined, undefined]);
  });
});

describe('a chat drawn at its width', () => {
  test("takes its look's width, and nothing on the rail", () => {
    const kept = storedChatWidths({ column: { board: 600 } });
    for (const place of WIDTH_PLACES) {
      expect(drawnChatWidth('column', place, kept)).toBe(600);
      expect(drawnChatWidth('column', place, kept, true)).toBeUndefined();
    }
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
});
