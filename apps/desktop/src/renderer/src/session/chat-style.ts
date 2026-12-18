// How every chat view looks, one choice for the app: picked in Settings › Agents › Chat or from a window's View menu, and
// heard by every window. What each look is called and how it draws is in `chat-looks.tsx`.

import { useSyncExternalStore } from 'react';
import { storedValue } from '../stored-value';

/** The chat's looks, in the order Settings shows them. Cards is the chat as it was before 0.12, kept under its old id. */
export const CHAT_STYLES = ['thread', 'hover', 'chips', 'folded', 'cards', 'column'] as const;
export type ChatStyle = (typeof CHAT_STYLES)[number];

/** The look a chat has until another is picked. */
export const DEFAULT_CHAT_STYLE: ChatStyle = 'folded';

const offered = (value: string | null | undefined): ChatStyle | undefined => CHAT_STYLES.find((style) => style === value);

/**
 * The look before one is picked: Folded, unless the window's query names another. Only an unpackaged build's main
 * process puts one there, so the end-to-end specs written for Column keep it.
 */
export const defaultChatStyle = (search: string): ChatStyle => offered(new URLSearchParams(search).get('chatLook')) ?? DEFAULT_CHAT_STYLE;

const WINDOW_DEFAULT = defaultChatStyle(typeof location === 'undefined' ? '' : location.search);

const stored = storedValue('agent-board.chat-style');

/**
 * The stored look, or the default for none or one this version doesn't know: a look since taken away (Side notes,
 * Compact, Document, the old Timeline and Status line) opens as the default, and is kept until another is picked.
 */
export function chatStyleOf(value: string | undefined, fallback: ChatStyle = WINDOW_DEFAULT): ChatStyle {
  return offered(value) ?? fallback;
}

/** Picks the look for every chat, in every window. */
export function setChatStyle(style: ChatStyle): void {
  stored.set(style);
}

/** The chosen look, kept current as it is picked here or in another window. */
export function useChatStyle(): ChatStyle {
  return useSyncExternalStore(stored.subscribe, () => chatStyleOf(stored.get()), () => WINDOW_DEFAULT);
}
