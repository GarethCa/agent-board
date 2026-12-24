// How wide a chat's words run, kept for each look twice: on the board, and in full screen. Each is picked on a slider from
// Narrow (about 60 characters a line) to Full (the whole pane), in a chat's View menu or in Settings › Agents › Chat
// beside the look, and heard by every window. `chatWidthFor` says which width a chat takes.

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

/**
 * Where a chat is, for its width: on the board (a tile opened in place, the Captain's panel), or in full screen (an
 * agent's pop-up, or a window of its own).
 */
export const WIDTH_PLACES = ['board', 'fullScreen'] as const;
export type WidthPlace = (typeof WIDTH_PLACES)[number];

/** What each place's slider is called. */
export const WIDTH_PLACE_LABELS: Record<WidthPlace, string> = { board: 'Width on the board', fullScreen: 'Width in full screen' };

/** A look's widths set, by place: a place missing has never had one set. */
type PlaceWidths = Partial<Record<WidthPlace, number>>;

/** The widths set, by look: a look missing has never had one set, in either place. */
export type ChatWidths = Partial<Record<ChatStyle, PlaceWidths>>;

const stored = storedValue('agent-board.chat-width');

function onNotch(width: number): number {
  const notch = CHAT_WIDTH_NARROW + Math.round((width - CHAT_WIDTH_NARROW) / CHAT_WIDTH_STEP) * CHAT_WIDTH_STEP;
  return Math.min(CHAT_WIDTH_FULL, Math.max(CHAT_WIDTH_NARROW, notch));
}

/** How Full is kept, so a change to the widest width or the step leaves it Full. */
const KEPT_FULL = 'full';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One kept width, on its notch short of Full, and Full as `full`; undefined for what isn't a width. */
function readWidth(kept: unknown): number | undefined {
  if (kept === KEPT_FULL) return CHAT_WIDTH_FULL;
  return typeof kept === 'number' && Number.isFinite(kept) ? Math.min(CHAT_WIDTH_WIDEST, onNotch(kept)) : undefined;
}

/** The widths a stored value keeps. A look with one width, as earlier versions kept it, has it set in both places; what isn't a look's width is dropped. */
export function chatWidthsOf(value: string | undefined): ChatWidths {
  if (value === undefined) return {};
  let read: unknown;
  try {
    read = JSON.parse(value);
  } catch {
    return {};
  }
  if (!isRecord(read)) return {};
  const widths: ChatWidths = {};
  for (const look of CHAT_STYLES) {
    const kept = read[look];
    const set: PlaceWidths = {};
    for (const place of WIDTH_PLACES) {
      const width = readWidth(isRecord(kept) ? kept[place] : kept);
      if (width !== undefined) set[place] = width;
    }
    if (Object.keys(set).length > 0) widths[look] = set;
  }
  return widths;
}

/** What is stored for the widths: nothing while no look has one. */
export function storedChatWidths(widths: ChatWidths): string | undefined {
  if (Object.keys(widths).length === 0) return undefined;
  return JSON.stringify(widths, (_key, value: unknown) => (typeof value === 'number' && value >= CHAT_WIDTH_FULL ? KEPT_FULL : value));
}

/** A look's width for a place: the place's own, else the other place's, which it follows until it is set too. */
function placeWidth(set: PlaceWidths, place: WidthPlace): number | undefined {
  return set[place] ?? set[place === 'board' ? 'fullScreen' : 'board'];
}

/**
 * The width a look is drawn at in a place: the look's own, once set in either place; else, when exactly one look has
 * been set, that look's; else none, and the look keeps its own default.
 */
export function chatWidthFor(look: ChatStyle, place: WidthPlace, widths: ChatWidths): number | undefined {
  const own = widths[look];
  if (own !== undefined) return placeWidth(own, place);
  const [only, ...others] = Object.values(widths);
  return only !== undefined && others.length === 0 ? placeWidth(only, place) : undefined;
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

/** Sets how wide a look's words run in a place, in every window. */
export function setChatWidth(look: ChatStyle, place: WidthPlace, width: number): void {
  const widths = chatWidthsOf(stored.get());
  stored.set(storedChatWidths({ ...widths, [look]: { ...widths[look], [place]: onNotch(width) } }));
}

/** A width a slider shows while it is dragged: drawn in this window, in its place alone, and kept only once the drag is let go. */
let preview: { look: ChatStyle; place: WidthPlace; width: number } | undefined;
const previewListeners = new Set<() => void>();

function previewChanged(): void {
  for (const listener of previewListeners) listener();
}

/** Shows a width as a slider is dragged, without keeping it. */
export function previewChatWidth(look: ChatStyle, place: WidthPlace, width: number): void {
  preview = { look, place, width: onNotch(width) };
  previewChanged();
}

/** Ends a preview: what is kept is drawn again (set what the drag was let go at first, to keep it). */
export function endChatWidthPreview(): void {
  if (preview === undefined) return;
  preview = undefined;
  previewChanged();
}

/** Keeps what is previewed, as its drag is let go, and ends the preview. A drag put back where it began sets nothing. */
export function keepChatWidthPreview(): void {
  if (preview === undefined) return;
  const { look, place, width } = preview;
  preview = undefined;
  if (width !== shownChatWidth(look, place, stored.get())) setChatWidth(look, place, width);
  previewChanged();
}

/**
 * The width a chat is drawn at: the one previewed for its look and place, else what is kept for them. A place that
 * follows the one previewed moves only once it is kept. None on the rail, which keeps its own.
 */
export function drawnChatWidth(look: ChatStyle, place: WidthPlace, kept: string | undefined, rail = false): number | undefined {
  if (rail) return undefined;
  if (preview?.look === look && preview.place === place) return preview.width;
  return chatWidthFor(look, place, chatWidthsOf(kept));
}

/** Where the slider sits for a look in a place: the width it is drawn at, its default included. */
export function shownChatWidth(look: ChatStyle, place: WidthPlace, kept: string | undefined): number {
  return drawnChatWidth(look, place, kept) ?? LOOK_WIDTHS[look];
}

function subscribe(listener: () => void): () => void {
  previewListeners.add(listener);
  const unsubscribe = stored.subscribe(listener);
  return () => {
    previewListeners.delete(listener);
    unsubscribe();
  };
}

/** The width a chat is drawn at, kept current as one is picked here or in another window, and as a slider previews one. */
export function useDrawnChatWidth(look: ChatStyle, place: WidthPlace, rail: boolean): number | undefined {
  return useSyncExternalStore(subscribe, () => drawnChatWidth(look, place, stored.get(), rail), () => undefined);
}

/** Where the slider sits for a look in a place, kept current the same way. */
export function useShownChatWidth(look: ChatStyle, place: WidthPlace): number {
  return useSyncExternalStore(subscribe, () => shownChatWidth(look, place, stored.get()), () => LOOK_WIDTHS[look]);
}
