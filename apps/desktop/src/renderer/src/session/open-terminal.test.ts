import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Terminal } from '@xterm/xterm';
import { openTerminal } from './open-terminal';

type Point = [number, number] | undefined;

/** A terminal shaped like xterm 6's, whose render service exists only once it is open, and which is out of view. */
function hiddenTerminal() {
  const renderer = { handleSelectionChanged: vi.fn() };
  const core: { _renderService?: { handleSelectionChanged(start: Point, end: Point, columnSelectMode: boolean): void } } = {};
  const terminal = {
    _core: core,
    open: vi.fn(() => {
      core._renderService = {
        _isPaused: true,
        _needsFullRefresh: false,
        _needsSelectionRefresh: false,
        _selectionState: { start: undefined as Point, end: undefined as Point, columnSelectMode: false },
        handleSelectionChanged(start: Point, end: Point, columnSelectMode: boolean) {
          renderer.handleSelectionChanged(start, end, columnSelectMode);
        },
      } as never;
    }),
  };
  return { terminal: terminal as unknown as Terminal, core, renderer };
}

describe('openTerminal', () => {
  it('opens the terminal in its element', () => {
    const { terminal } = hiddenTerminal();
    const element = {} as HTMLElement;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    openTerminal(terminal, element);
    expect(terminal.open).toHaveBeenCalledWith(element);
    vi.restoreAllMocks();
  });

  // The slow path this guards: a terminal hidden under an agent's chat view redrew every row each time it scrolled.
  it('holds a hidden terminal from redrawing its selection as it scrolls', () => {
    const { terminal, core, renderer } = hiddenTerminal();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    openTerminal(terminal, {} as HTMLElement);
    for (let index = 0; index < 100; index++) core._renderService!.handleSelectionChanged(undefined, undefined, false);
    expect(renderer.handleSelectionChanged).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('paused-selection'));
    warn.mockRestore();
  });

  it('is how the terminal pane opens its terminal', () => {
    const pane = readFileSync(new URL('./TerminalPane.tsx', import.meta.url), 'utf8');
    expect(pane).toContain('openTerminal(terminal, element)');
    expect(pane).not.toMatch(/\.open\(element\)/);
  });
});
