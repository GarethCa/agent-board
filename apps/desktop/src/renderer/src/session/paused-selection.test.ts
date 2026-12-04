import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Terminal } from '@xterm/xterm';
import { holdSelectionWhilePaused } from './paused-selection';

type Point = [number, number] | undefined;

/** xterm's render service as far as the patch reads it: paused while its screen is out of view. */
function renderService(paused: boolean) {
  const renderer = { handleSelectionChanged: vi.fn() };
  const service = {
    _isPaused: paused,
    _needsFullRefresh: false,
    _needsSelectionRefresh: false,
    _selectionState: { start: undefined as Point, end: undefined as Point, columnSelectMode: false },
    _renderer: { value: renderer },
    // As xterm 6 has it: the renderer redraws every row for a selection change, whether or not the terminal shows.
    handleSelectionChanged(start: Point, end: Point, columnSelectMode: boolean) {
      this._selectionState = { start, end, columnSelectMode };
      this._renderer.value.handleSelectionChanged(start, end, columnSelectMode);
    },
  };
  return { service, renderer, terminal: { _core: { _renderService: service } } as unknown as Terminal };
}

describe('holdSelectionWhilePaused', () => {
  it('keeps a hidden terminal from redrawing its rows for each selection change, however many come', () => {
    const { terminal, renderer } = renderService(true);
    holdSelectionWhilePaused(terminal);
    const service = (terminal as unknown as { _core: { _renderService: ReturnType<typeof renderService>['service'] } })._core._renderService;
    for (let index = 0; index < 100; index++) service.handleSelectionChanged(undefined, undefined, false);
    expect(renderer.handleSelectionChanged).not.toHaveBeenCalled();
  });

  it('leaves the change for xterm to draw, with every row, as the terminal shows again', () => {
    const { terminal, service } = renderService(true);
    holdSelectionWhilePaused(terminal);
    service.handleSelectionChanged([1, 2], [5, 2], true);
    expect(service._selectionState).toEqual({ start: [1, 2], end: [5, 2], columnSelectMode: true });
    expect(service._needsSelectionRefresh).toBe(true);
    expect(service._needsFullRefresh).toBe(true);
  });

  it('draws a change at once while the terminal shows', () => {
    const { terminal, service, renderer } = renderService(false);
    holdSelectionWhilePaused(terminal);
    service.handleSelectionChanged([0, 0], [3, 0], false);
    expect(renderer.handleSelectionChanged).toHaveBeenCalledWith([0, 0], [3, 0], false);
    expect(service._needsFullRefresh).toBe(false);
  });

  it('says so, and changes nothing, if xterm has moved its internals', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    holdSelectionWhilePaused({} as Terminal);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('_renderService'));
    warn.mockRestore();
  });

  // The patch reaches into xterm's render service. If an upgrade moves what it relies on, this fails, not just the profile.
  describe.each(['xterm.mjs', 'xterm.js'])('the shipped %s', (file) => {
    const bundle = readFileSync(createRequire(import.meta.url).resolve(`@xterm/xterm/lib/${file}`), 'utf8');

    it('still sends a selection change from the render service straight to its renderer, paused or not', () => {
      expect(bundle).toMatch(
        /handleSelectionChanged\((\w),(\w),(\w)\)\{this\._selectionState\.start=\1,this\._selectionState\.end=\2,this\._selectionState\.columnSelectMode=\3,this\._renderer\.value\?\.handleSelectionChanged\(\1,\2,\3\)\}/,
      );
    });

    it('still redraws every row as the terminal shows, when a redraw came while it was paused', () => {
      expect(bundle).toMatch(/_handleIntersectionChange\(\w\)\{this\._isPaused=[^}]*!this\._isPaused&&this\._needsFullRefresh&&/);
    });

    it('still draws a kept selection with the rows', () => {
      expect(bundle).toContain(
        'this._needsSelectionRefresh&&(this._renderer.value.handleSelectionChanged(this._selectionState.start,this._selectionState.end,this._selectionState.columnSelectMode)',
      );
    });

    it('still reaches its render service as _core._renderService', () => {
      expect(bundle).toMatch(/this\._core=this\._register\(new [\w.]+\(\w\)\)/);
      expect(bundle).toMatch(/this\._renderService=this\._register\(this\._instantiationService\.createInstance\([\w.]*RenderService\b|this\._renderService=this\._register\(this\._instantiationService\.createInstance\(\w+,/);
    });
  });
});
