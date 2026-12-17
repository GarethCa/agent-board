// Whether the prompt a chat draws is in sight, for the bar that says the agent waits on one: it has nothing to add to a
// prompt the reader is looking at.

import { useLayoutEffect } from 'react';

/** `in` or `out` of sight in the chat, or `none`: the agent waits, and the chat draws no prompt for it. */
export type PromptSeen = 'in' | 'out' | 'none';

/** A box and what shows of it, from the top of either. */
export interface Span {
  top: number;
  bottom: number;
}

/** Whether `prompt` is in sight in `view`: half of it shows, or it fills half of the view. */
export function inSight(prompt: Span, view: Span): boolean {
  const shows = Math.min(prompt.bottom, view.bottom) - Math.max(prompt.top, view.top);
  return shows > 0 && (shows * 2 >= prompt.bottom - prompt.top || shows * 2 >= view.bottom - view.top);
}

const promptIn = (root: ParentNode) => root.querySelector<HTMLElement>('.chat-prompt, .chat-card-prompt');

/** Tells `onSeen` whether the prompt drawn in `log` is in sight, as it scrolls and resizes, while `drawn`. */
export function usePromptSeen(log: HTMLElement | null, drawn: boolean, onSeen: ((seen: PromptSeen) => void) | undefined): void {
  useLayoutEffect(() => {
    if (!log || !drawn || !onSeen) return;
    const tell = () => {
      const prompt = promptIn(log);
      if (prompt !== null && log.offsetHeight > 0) onSeen(inSight(prompt.getBoundingClientRect(), log.getBoundingClientRect()) ? 'in' : 'out');
    };
    tell();
    log.addEventListener('scroll', tell, { passive: true });
    const sizes = new ResizeObserver(tell);
    sizes.observe(log);
    for (const child of log.children) sizes.observe(child);
    return () => {
      log.removeEventListener('scroll', tell);
      sizes.disconnect();
    };
  }, [log, drawn, onSeen]);
}

/**
 * Scrolls the chat round `from` to the prompt it draws, if it draws one, and gives it the keyboard: the button that asked
 * goes once the prompt is in sight. To its box, not to Allow, which a second Return would press.
 */
export function showPromptIn(from: HTMLElement): boolean {
  const chat = from.closest('.session-window-main')?.querySelector('.chat-view');
  const prompt = chat && promptIn(chat);
  prompt?.scrollIntoView({ block: 'end' });
  prompt?.focus({ preventScroll: true });
  return prompt !== null && prompt !== undefined;
}
