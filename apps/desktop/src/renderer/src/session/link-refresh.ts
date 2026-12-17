import type { Terminal } from '@xterm/xterm';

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
export function refreshLinks(terminal: Pick<Terminal, 'element' | 'rows' | 'onRender'>): { dispose(): void } {
  const root = terminal.element;
  const screen = root?.querySelector('.xterm-screen');
  if (!root || !screen) return { dispose() {} };
  let drawn = false;
  const rendered = terminal.onRender(() => {
    drawn = true;
  });
  const refresh = (event: MouseEvent) => {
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
  root.addEventListener('mousemove', refresh, true);
  root.addEventListener('mousedown', refresh, true);
  return {
    dispose() {
      rendered.dispose();
      root.removeEventListener('mousemove', refresh, true);
      root.removeEventListener('mousedown', refresh, true);
    },
  };
}
