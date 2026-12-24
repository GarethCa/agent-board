// The whiteboard open in its pop-up over the board: which, and the object it was opened from. It lives here, not in the
// object, as the board stops drawing one off screen.
import { shared } from './queue-board';

export interface OpenWhiteboard {
  id: string;
  /** Its object's node, which the focus goes back to as it closes. */
  nodeId: string;
}

const open = shared<OpenWhiteboard>();

export const openWhiteboard = (whiteboard: OpenWhiteboard): void => open.set(whiteboard);
export const closeWhiteboard = (): void => open.set(undefined);
export const useOpenWhiteboard = open.use;

/** Whether Esc is the sheet's, with `focused` having the focus: while it has something to leave (a tool, what is picked, Present, a text being typed). Else it closes the pop-up. */
export function escIsTheSheets(focused: Element | null): boolean {
  const sheet = focused?.closest('.whiteboard-sheet');
  if (!sheet) return false;
  return focused!.matches('input, textarea, [contenteditable="true"]') || sheet.querySelector('[data-own-escape]') !== null;
}
