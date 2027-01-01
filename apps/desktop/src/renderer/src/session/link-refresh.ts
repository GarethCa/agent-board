import type { Terminal } from '@xterm/xterm';

/** A terminal's links, looked for again as it draws. */
export interface FreshLinks {
  /** Looks again for the link under the pointer, if anything was drawn since the last look. `linkPresses` calls it on a press. */
  look(event: MouseEvent): void;
  dispose(): void;
}

/**
 * Tells `terminal` the pointer has left it, as it leaves the page: an element taken away from under the pointer hears no
 * such event. Else it would come back with the link it had, its hint showing and a click opening it, wherever the
 * pointer is by then.
 */
export function leaveLinks(terminal: Pick<Terminal, 'element'>): void {
  terminal.element?.querySelector('.xterm-screen')?.dispatchEvent(new Event('mouseleave'));
}

/**
 * Has `terminal` look for links again where the pointer is, once it has drawn something new. Call it once the terminal
 * is open.
 *
 * xterm keeps the links it found on the pointer's row until the pointer changes row. A full-screen program draws its
 * rows again in place, so a ⌘-click there did nothing, or opened the address that was there before.
 *
 * The pointer leaving the row and coming back is what makes xterm look again, so before a move or a press is heard it is
 * told of both. Those events don't bubble: neither the program (which may be reporting the mouse) nor the board hears them.
 */
export function refreshLinks(terminal: Pick<Terminal, 'element' | 'rows' | 'onRender'>): FreshLinks {
  const root = terminal.element;
  const screen = root?.querySelector('.xterm-screen');
  if (!root || !screen) return { look() {}, dispose() {} };
  let drawn = false;
  const rendered = terminal.onRender(() => {
    drawn = true;
  });
  const look = (event: MouseEvent) => {
    // A press keeps the link it was made on: a move while it is held is a drag, or a click's own tremble.
    if (!drawn || (event.type === 'mousemove' && event.buttons !== 0)) return;
    if (!(event.target instanceof Node) || !screen.contains(event.target)) return;
    drawn = false;
    const { bottom, height } = screen.getBoundingClientRect();
    const row = height / terminal.rows;
    const { clientX, clientY } = event;
    const away = clientY + row < bottom ? clientY + row : clientY - row;
    for (const y of [away, clientY]) screen.dispatchEvent(new MouseEvent('mousemove', { clientX, clientY: y }));
  };
  root.addEventListener('mousemove', look, true);
  return {
    look,
    dispose() {
      rendered.dispose();
      root.removeEventListener('mousemove', look, true);
    },
  };
}
