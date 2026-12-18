// How wide a chat's words run, kept for each look: picked on a slider from Narrow (about 60 characters a line) to Full
// (the whole pane), in a chat's View menu or in Settings › Agents › Chat beside the look, and heard by every window.
// A look never set takes the one width set, when exactly one look has one; otherwise its own default.

import { useSyncExternalStore, type CSSProperties } from 'react';
import { storedValue } from '../stored-value';
import { CHAT_STYLES, type ChatStyle } from './chat-style';

/** The slider's near end: about 60 characters a line of the chat's body. */
export const CHAT_WIDTH_NARROW = 480;

/** The widest width short of Full. */
export const CHAT_WIDTH_WIDEST = 1200;

/** The slider's notches: a kept width sits on one, so each look's default does too. */
export const CHAT_WIDTH_STEP = 20;

/** The slider's far end, a notch past the widest: the words take the whole pane. It is kept as `full`, not as this number. */
export const CHAT_WIDTH_FULL = CHAT_WIDTH_WIDEST + CHAT_WIDTH_STEP;

/** Each look's own width, as its stylesheet draws it while none is set: Cards runs the whole pane, so its default is Full. */
export const LOOK_WIDTHS: Record<ChatStyle, number> = {
  thread: 720,
  hover: 720,
  chips: 720,
  folded: 720,
  cards: CHAT_WIDTH_FULL,
  column: 720,
};

/** The widths set, by look: a look missing has never had one set. */
export type ChatWidths = Partial<Record<ChatStyle, number>>;

const stored = storedValue('agent-board.chat-width');

function onNotch(width: number): number {
  const notch = CHAT_WIDTH_NARROW + Math.round((width - CHAT_WIDTH_NARROW) / CHAT_WIDTH_STEP) * CHAT_WIDTH_STEP;
  return Math.min(CHAT_WIDTH_FULL, Math.max(CHAT_WIDTH_NARROW, notch));
}

/** How Full is kept, so a change to the widest width or the step leaves it Full. */
const KEPT_FULL = 'full';

/** The widths a stored value keeps, each on its notch short of Full, and Full as `full`; what isn't a look's width is dropped. */
export function chatWidthsOf(value: string | undefined): ChatWidths {
  if (value === undefined) return {};
  let read: unknown;
  try {
    read = JSON.parse(value);
  } catch {
    return {};
  }
  if (typeof read !== 'object' || read === null || Array.isArray(read)) return {};
  const widths: ChatWidths = {};
  for (const look of CHAT_STYLES) {
    const width = (read as Record<string, unknown>)[look];
    if (width === KEPT_FULL) widths[look] = CHAT_WIDTH_FULL;
    else if (typeof width === 'number' && Number.isFinite(width)) widths[look] = Math.min(CHAT_WIDTH_WIDEST, onNotch(width));
  }
  return widths;
}

/** What is stored for the widths: nothing while no look has one. */
export function storedChatWidths(widths: ChatWidths): string | undefined {
  const entries = Object.entries(widths).map(([look, width]) => [look, width >= CHAT_WIDTH_FULL ? KEPT_FULL : width]);
  return entries.length === 0 ? undefined : JSON.stringify(Object.fromEntries(entries));
}

/**
 * The width a look is drawn at: its own once set; else, when exactly one look has a width set, that one; else none,
 * and the look keeps its own default.
 */
export function chatWidthFor(look: ChatStyle, widths: ChatWidths): number | undefined {
  const own = widths[look];
  if (own !== undefined) return own;
  const set = Object.values(widths);
  return set.length === 1 ? set[0] : undefined;
}

/** Where the slider sits for a look: the width it is drawn at, its default included. */
export function shownChatWidth(look: ChatStyle, widths: ChatWidths): number {
  return chatWidthFor(look, widths) ?? LOOK_WIDTHS[look];
}

/** A width in words, for beside the slider and for a screen reader. */
export function chatWidthText(width: number): string {
  if (width >= CHAT_WIDTH_FULL) return 'Full';
  if (width <= CHAT_WIDTH_NARROW) return 'Narrow';
  return `${width} px`;
}

/** What a width sets on the chat's scroller: nothing for a look at its default, and the whole pane for Full. */
export function chatWidthStyle(width: number | undefined): CSSProperties | undefined {
  if (width === undefined) return undefined;
  const value = width >= CHAT_WIDTH_FULL ? '100vw' : `${width}px`;
  return { '--chat-width': value } as CSSProperties;
}

/** Sets how wide a look's words run, in every window. */
export function setChatWidth(look: ChatStyle, width: number): void {
  stored.set(storedChatWidths({ ...chatWidthsOf(stored.get()), [look]: onNotch(width) }));
}

/** A width a menu's slider shows while it is dragged: drawn in this window, and kept only once the drag is let go. */
let preview: { look: ChatStyle; width: number } | undefined;
const previewListeners = new Set<() => void>();

function previewChanged(): void {
  for (const listener of previewListeners) listener();
}

/** Shows a width as a menu's slider is dragged, without keeping it. */
export function previewChatWidth(look: ChatStyle, width: number): void {
  preview = { look, width: onNotch(width) };
  previewChanged();
}

/** Ends a preview: what is kept is drawn again (set what the drag was let go at first, to keep it). */
export function endChatWidthPreview(): void {
  if (preview === undefined) return;
  preview = undefined;
  previewChanged();
}

/** The widths set, with the one a menu's slider previews over them. */
export function chatWidthsShown(kept: string | undefined): ChatWidths {
  const widths = chatWidthsOf(kept);
  return preview === undefined ? widths : { ...widths, [preview.look]: preview.width };
}

/** The width a chat is drawn at: none on the rail, which keeps its own, else its look's. */
export function drawnChatWidth(look: ChatStyle, widths: ChatWidths, rail: boolean): number | undefined {
  return rail ? undefined : chatWidthFor(look, widths);
}

function subscribe(listener: () => void): () => void {
  previewListeners.add(listener);
  const unsubscribe = stored.subscribe(listener);
  return () => {
    previewListeners.delete(listener);
    unsubscribe();
  };
}

const snapshot = () => `${stored.get() ?? ''}|${preview === undefined ? '' : `${preview.look}:${preview.width}`}`;

/** The widths set, kept current as one is picked here or in another window, and as a menu's slider previews one. */
export function useChatWidths(): ChatWidths {
  useSyncExternalStore(subscribe, snapshot, () => '');
  return chatWidthsShown(stored.get());
}
