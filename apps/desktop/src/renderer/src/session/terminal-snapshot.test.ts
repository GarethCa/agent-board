import { describe, expect, it } from 'vitest';
import xtermHeadless from '@xterm/headless';
import { showSnapshot } from './terminal-snapshot';

const terminalShowing = async (data: string) => {
  const terminal = new xtermHeadless.Terminal({ cols: 60, rows: 12, allowProposedApi: true });
  await new Promise<void>((resolve) => terminal.write(data, resolve));
  return terminal;
};

/** The lines the terminal holds, scrollback included, without the blank ones. */
function lines({ buffer: { active } }: xtermHeadless.Terminal): string[] {
  return Array.from({ length: active.length }, (_, row) => active.getLine(row)!.translateToString(true)).filter((line) => line !== '');
}

const snapshot = (terminal: xtermHeadless.Terminal, data: string) => new Promise<void>((resolve) => showSnapshot(terminal, data, resolve));

const LIVE = '\x1b[?1049h\x1b[HAll tests pass.';
const KEPT = 'All tests pass.\r\nResume this session with:';

describe('showSnapshot', () => {
  it('takes the place of what the terminal shows', async () => {
    const terminal = await terminalShowing(LIVE);
    await snapshot(terminal, KEPT);
    expect(lines(terminal)).toEqual(['All tests pass.', 'Resume this session with:']);
  });

  // A paused agent's last output and the screen kept of it arrive together, and xterm draws what it is sent later.
  it('takes the place of output the terminal has not drawn yet', async () => {
    const terminal = await terminalShowing(LIVE);
    terminal.write('\x1b[?1049l\r\nResume this session with:\r\n');
    await snapshot(terminal, KEPT);
    expect(lines(terminal)).toEqual(['All tests pass.', 'Resume this session with:']);
  });

  it.each([
    ['a control sequence', '\x1b[?10'],
    ['a window title', '\x1b]0;claude'],
  ])('is whole after output cut off in %s', async (_, cut) => {
    const terminal = await terminalShowing(LIVE);
    terminal.write(cut);
    await snapshot(terminal, KEPT);
    expect(lines(terminal)).toEqual(['All tests pass.', 'Resume this session with:']);
  });
});
