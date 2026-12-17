import type { Terminal } from '@xterm/headless';

/** What of xterm's own objects the erase goes through. The bundles keep these names (the test fails if they don't). */
interface Core {
  buffer: { x: number; y: number; ybase: number; lines: { get(row: number): { isWrapped: boolean } | undefined } };
  _inputHandler: Record<'eraseInDisplay' | 'eraseInLine', (params: { params: number[] }, respectProtect: boolean) => boolean>;
}

/**
 * Makes `ESC [ 1 J` (erase the screen up to the cursor) safe from the bottom-right cell. There xterm 6.0.0 marks the
 * row under the cursor as not wrapped, and throws when the buffer has no such row: a screen that hasn't scrolled yet, or
 * a full-screen program's, opened after the terminal was made shorter. The throw comes from a timer, so in the daemon it
 * ends the process.
 */
export function eraseAboveSafely(terminal: Pick<Terminal, 'cols' | 'parser'>) {
  for (const prefix of [undefined, '?'])
    terminal.parser.registerCsiHandler({ ...(prefix === undefined ? {} : { prefix }), final: 'J' }, (params) => {
      const core = (terminal as unknown as { _core: Core })._core;
      const buffer = core.buffer;
      if (params[0] !== 1 || buffer.x + 1 < terminal.cols || buffer.lines.get(buffer.y + 1) !== undefined) return false;
      // The cursor's row by itself, then the rows above it from the row before, which has one under it.
      const above = { params: [1] };
      const respectProtect = prefix === '?';
      core._inputHandler.eraseInLine(above, respectProtect);
      buffer.lines.get(buffer.ybase + buffer.y)!.isWrapped = false;
      if (buffer.y > 0) {
        buffer.y--;
        core._inputHandler.eraseInDisplay(above, respectProtect);
        buffer.y++;
      }
      return true;
    });
}
