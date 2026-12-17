// How every chat view looks, one choice for the app: picked in Settings › Agents › Chat or from a window's View menu, and
// heard by every window. What each look is called and how it draws is in `chat-looks.tsx`.

import { useSyncExternalStore } from 'react';
import { storedValue } from '../stored-value';

/** The chat's looks, in the order Settings shows them. */
export const CHAT_STYLES = ['column', 'notes', 'compact', 'document'] as const;
export type ChatStyle = (typeof CHAT_STYLES)[number];

export const DEFAULT_CHAT_STYLE: ChatStyle = 'column';

const stored = storedValue('agent-board.chat-style');

/** The stored look, or the default for none or one this version doesn't know, as the styles it used to have. */
export function chatStyleOf(value: string | undefined): ChatStyle {
  return CHAT_STYLES.find((style) => style === value) ?? DEFAULT_CHAT_STYLE;
}

/** Picks the look for every chat, in every window. */
export function setChatStyle(style: ChatStyle): void {
  stored.set(style);
}

/** The chosen look, kept current as it is picked here or in another window. */
export function useChatStyle(): ChatStyle {
  return useSyncExternalStore(stored.subscribe, () => chatStyleOf(stored.get()), () => DEFAULT_CHAT_STYLE);
}
