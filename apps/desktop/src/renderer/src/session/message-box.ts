// What the message box of an agent's chat holds: its words, its attachments, and how waking its agent to send them goes.
// It is kept here by agent and not in the box, as the chat's box is drawn afresh each time the chat changes side, or is
// left for the terminal and come back to. Only ever in memory, each window with its own: it goes as it is sent, once its
// agent is deleted for good (`doc/drafts.ts` says when), and as the window closes.
import { attachmentTools, createAttachments, type AttachmentTools } from './attachments';

interface Held {
  text: string;
  /** An ended agent is being woken for the message, which must not be sent twice. */
  waking: boolean;
  /** Why the last try to wake it failed. */
  wakeError?: string;
  /** The command its terminal last refused, until the box is empty: words that are just it go there again, never as a message. */
  refused?: string;
  /** Why it was refused, until the words change or the box is drawn again: the terminal may have been seen to since. */
  notTyped?: string;
}

export function createMessageBox(tools: AttachmentTools = attachmentTools) {
  let held: Held = { text: '', waking: false };
  const listeners = new Set<() => void>();
  return {
    attachments: createAttachments(tools),
    get: () => held,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    set(change: Partial<Held>) {
      held = { ...held, ...change };
      for (const listener of listeners) listener();
    },
  };
}

export type MessageBox = ReturnType<typeof createMessageBox>;

const boxes = new Map<string, MessageBox>();

/** What the message box of an agent's chat holds, wherever in this window the chat is drawn. */
export function messageBoxOf(sessionId: string): MessageBox {
  let box = boxes.get(sessionId);
  if (box === undefined) boxes.set(sessionId, (box = createMessageBox()));
  return box;
}

export const dropMessageBox = (sessionId: string): void => void boxes.delete(sessionId);
