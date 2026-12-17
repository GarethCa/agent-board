import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import xtermHeadless from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import { eraseAboveSafely } from '../src/erase-above.ts';

const COLS = 10;
const ROWS = 4;
const FULL = Array.from({ length: ROWS }, (_, row) => String(row).repeat(COLS)).join('');

/** The screen after `writes`, in a terminal that was `taller` rows before them. */
async function screen(writes: string[], taller = ROWS) {
  const terminal = new xtermHeadless.Terminal({ cols: COLS, rows: taller, scrollback: 50, allowProposedApi: true });
  eraseAboveSafely(terminal);
  terminal.resize(COLS, ROWS);
  for (const data of writes) await new Promise<void>((done) => terminal.write(data, done));
  const buffer = terminal.buffer.active;
  const rows = Array.from({ length: buffer.length }, (_, y) => buffer.getLine(y)!);
  return { text: rows.map((row) => row.translateToString(true)), wrapped: rows.map((row) => row.isWrapped), x: buffer.cursorX, y: buffer.cursorY };
}

describe('erasing the screen above the cursor', () => {
  it.each([
    ['a screen that has not scrolled', '', ROWS],
    ["a full-screen program's screen, opened after the terminal was made shorter", '\x1b[?1049h', ROWS + 2],
  ])('clears %s from its bottom-right cell, and draws what comes next', async (_, open, taller) => {
    const erased = await screen([open + FULL + '\x1b[1J'], taller);
    expect(erased.text).toEqual(['', '', '', '']);
    expect(erased.wrapped).toEqual([false, false, false, false]);
    // The cursor stays past the row it filled, so more text starts a new row, as after any full row.
    expect(erased).toMatchObject({ x: COLS, y: ROWS - 1 });
    expect((await screen([open + FULL + '\x1b[1J', '\x1b[Hnext'], taller)).text).toEqual(['next', '', '', '']);
  });

  it('clears a screen of one row', async () => {
    const terminal = new xtermHeadless.Terminal({ cols: COLS, rows: 1, allowProposedApi: true });
    eraseAboveSafely(terminal);
    await new Promise<void>((done) => terminal.write('0123456789\x1b[1J', done));
    expect(terminal.buffer.active.getLine(0)!.translateToString(true)).toBe('');
  });

  it('keeps protected text when the program asks for that', async () => {
    const some = '\x1b[1;1H\x1b[1"qkeep\x1b[0"qgone\x1b[4;1H\x1b[1"qhold\x1b[0"q123456';
    expect((await screen([some + '\x1b[?1J'])).text).toEqual(['keep', '', '', 'hold']);
    expect((await screen([some + '\x1b[1J'])).text).toEqual(['', '', '', '']);
  });

  it('leaves every other erase to xterm', async () => {
    expect((await screen([FULL + '\x1b[4;5H\x1b[1J'])).text).toEqual(['', '', '', '     33333']);
    expect((await screen([FULL + '\x1b[2;5H\x1b[J'])).text).toEqual(['0000000000', '1111', '', '']);
    expect((await screen(['old\r\n' + FULL + '\x1b[1J'])).text).toEqual(['old', '', '', '', '']);
  });

  it.each(['@xterm/headless', '@xterm/xterm'])('finds the names it uses in %s', (name) => {
    const require = createRequire(new URL(name === '@xterm/xterm' ? '../../../apps/desktop/package.json' : '../package.json', import.meta.url));
    const bundle = readFileSync(require.resolve(name), 'utf8');
    for (const used of ['this._core=', 'this._inputHandler=', 'eraseInDisplay(', 'eraseInLine(', 'get buffer()', 'ybase']) expect(bundle, used).toContain(used);
  });
});
