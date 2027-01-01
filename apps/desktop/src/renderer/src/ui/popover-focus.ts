// Where the focus goes as a popover closes. Pure, so unit-tested.

/** Whether `button` is out of use: faded out with the controls round it (chrome.css), which its key or menu item opens it from all the same. */
export const outOfUse = (button: Element): boolean => getComputedStyle(button).pointerEvents === 'none';

/**
 * Where the focus goes as a popover closes, given where it is now and where it was as the popover opened: undefined for
 * its button, as ever. A button that is out of use can't take it, so it goes back where it was, or stays where
 * something that opened meanwhile took it (null).
 */
export function focusAfterClose<E extends { isConnected: boolean }>({ buttonOut, taken, before }: { buttonOut: boolean; taken: boolean; before: E | null }): E | null | undefined {
  if (!buttonOut) return undefined;
  return taken || before?.isConnected !== true ? null : before;
}
