import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Terminal } from '@xterm/xterm';
import { openTerminal } from './open-terminal';

/** A terminal shaped like xterm 6's, whose render service exists only once it is open, and which is hidden. */
function hiddenTerminal() {
  const renderRows = vi.fn();
  const renderer = { renderRows, _setCellUnderline: vi.fn() };
  const core: { _renderService?: object } = {};
  const terminal = {
    _core: core,
    rows: 24,
    element: { checkVisibility: () => false },
    open: vi.fn(() => {
      core._renderService = { _isPaused: false, _renderer: { value: renderer }, setRenderer: vi.fn(), refreshRows: vi.fn() };
    }),
  };
  return { terminal: terminal as unknown as Terminal, renderer, renderRows };
}

describe('openTerminal', () => {
  // The slow path this guards: a terminal in a tab behind another measured every cell again at each redraw.
  it('opens the terminal in its element, and holds a hidden one from redrawing its rows', () => {
    const { terminal, renderer, renderRows } = hiddenTerminal();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const element = {} as HTMLElement;
    openTerminal(terminal, element);
    expect(terminal.open).toHaveBeenCalledWith(element);
    renderer.renderRows(0, 23);
    expect(renderRows).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('hidden-redraw'));
    warn.mockRestore();
  });

  it('is how the terminal pane opens its terminal', () => {
    const pane = readFileSync(new URL('./TerminalPane.tsx', import.meta.url), 'utf8');
    expect(pane).toContain('openTerminal(terminal, element)');
    expect(pane).not.toMatch(/\.open\(element\)/);
  });
});
