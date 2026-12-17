import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Terminal } from '@xterm/xterm';
import { holdRedrawsWhileHidden } from './hidden-redraw';

type Point = [number, number] | undefined;

const ROWS = 24;
const COLS = 80;

/**
 * An open terminal drawn as xterm 6 draws it, as far as the gate reaches: its render service pauses only once the page's
 * observer reports, a frame after its element is hidden, and its DOM renderer draws at once for a blur, a focus, a
 * selection, a resize or a link, paused or not. Each cell drawn while the element has no box is measured again, with a layout.
 */
function xtermLike() {
  const page = { boxed: true, measuredHidden: 0, draws: [] as [number, number][] };
  const draw = (start: number, end: number) => {
    page.draws.push([start, end]);
    if (!page.boxed) page.measuredHidden += (end - start + 1) * COLS;
  };
  const domRenderer = () => ({
    focused: true,
    selected: undefined as Point,
    renderRows(start: number, end: number) {
      draw(start, end);
    },
    _setCellUnderline(_x: number, _x2: number, y: number, y2: number) {
      draw(y, y2);
    },
    handleBlur() {
      this.focused = false;
      this.renderRows(0, ROWS - 1);
    },
    handleFocus() {
      this.focused = true;
      this.renderRows(5, 5);
    },
    handleSelectionChanged(start: Point) {
      this.selected = start;
      this.renderRows(0, ROWS - 1);
    },
    handleResize() {
      this.handleSelectionChanged(this.selected);
    },
  });
  let queued: [number, number] | undefined;
  const service = {
    _isPaused: false,
    _needsFullRefresh: false,
    _renderer: { value: domRenderer() as Partial<ReturnType<typeof domRenderer>> },
    setRenderer(renderer: Partial<ReturnType<typeof domRenderer>>) {
      this._renderer.value = renderer;
      this.refreshRows(0, ROWS - 1);
    },
    refreshRows(start: number, end: number) {
      if (this._isPaused) this._needsFullRefresh = true;
      else queued = queued === undefined ? [start, end] : [Math.min(queued[0], start), Math.max(queued[1], end)];
    },
  };
  return {
    terminal: { rows: ROWS, element: { checkVisibility: () => page.boxed }, _core: { _renderService: service } } as unknown as Terminal,
    page,
    service,
    domRenderer,
    renderer: () => service._renderer.value as ReturnType<typeof domRenderer>,
    /** An animation frame: the rows xterm queued are drawn. */
    frame() {
      const rows = queued;
      queued = undefined;
      if (rows !== undefined) service._renderer.value.renderRows!(...rows);
    },
    /** The page's observer reports whether the terminal is in view. */
    observed(inView: boolean) {
      service._isPaused = !inView;
      if (!inView || !service._needsFullRefresh) return;
      service.refreshRows(0, ROWS - 1);
      service._needsFullRefresh = false;
    },
  };
}

type Like = ReturnType<typeof xtermLike>;

const REDRAWS: [string, (xterm: Like) => void][] = [
  ['loses the keyboard', (xterm) => xterm.renderer().handleBlur()],
  ['takes the keyboard', (xterm) => xterm.renderer().handleFocus()],
  ['scrolls or its selection changes', (xterm) => xterm.renderer().handleSelectionChanged([1, 2])],
  ['is resized', (xterm) => xterm.renderer().handleResize()],
  ['leaves a link', (xterm) => xterm.renderer()._setCellUnderline(0, 9, 3, 4)],
  ['had rows queued as it was hidden', (xterm) => (xterm.service._isPaused ? undefined : xterm.service.refreshRows(0, ROWS - 1))],
  [
    'gives up its GPU context',
    (xterm) => {
      xterm.service.setRenderer(xterm.domRenderer());
      xterm.renderer().handleResize();
    },
  ],
];

describe('holdRedrawsWhileHidden', () => {
  describe.each(REDRAWS)('a hidden terminal that %s', (_name, redraw) => {
    it('measures no cell, before xterm has noticed it is hidden and after, and draws every row as it shows', () => {
      const xterm = xtermLike();
      holdRedrawsWhileHidden(xterm.terminal);
      xterm.service.refreshRows(0, 0);
      xterm.page.boxed = false;
      redraw(xterm);
      xterm.frame();
      xterm.observed(false);
      xterm.frame();
      redraw(xterm);
      xterm.frame();
      expect(xterm.page.measuredHidden).toBe(0);
      expect(xterm.page.draws).toEqual([]);

      xterm.page.boxed = true;
      xterm.observed(true);
      xterm.frame();
      expect(xterm.page.draws).toEqual([[0, ROWS - 1]]);
    });
  });

  it('draws nothing while it is laid out but out of view, then every row', () => {
    const xterm = xtermLike();
    holdRedrawsWhileHidden(xterm.terminal);
    xterm.observed(false);
    for (let index = 0; index < 100; index++) xterm.renderer().handleSelectionChanged(undefined);
    expect(xterm.page.draws).toEqual([]);
    xterm.observed(true);
    xterm.frame();
    expect(xterm.page.draws).toEqual([[0, ROWS - 1]]);
  });

  it('draws on the next frame if it was hidden and shown again before xterm noticed', () => {
    const xterm = xtermLike();
    holdRedrawsWhileHidden(xterm.terminal);
    xterm.page.boxed = false;
    xterm.renderer().handleBlur();
    xterm.page.boxed = true;
    xterm.frame();
    expect(xterm.page.draws).toEqual([[0, ROWS - 1]]);
  });

  it('still tells the renderer of the focus and selection it missed, so they are drawn right as it shows', () => {
    const xterm = xtermLike();
    holdRedrawsWhileHidden(xterm.terminal);
    xterm.page.boxed = false;
    xterm.renderer().handleBlur();
    xterm.renderer().handleSelectionChanged([4, 2]);
    expect(xterm.renderer()).toMatchObject({ focused: false, selected: [4, 2] });
  });

  it('draws at once while the terminal shows', () => {
    const xterm = xtermLike();
    holdRedrawsWhileHidden(xterm.terminal);
    xterm.renderer().handleFocus();
    xterm.renderer()._setCellUnderline(0, 9, 3, 4);
    expect(xterm.page.draws).toEqual([[5, 5], [3, 4]]);
  });

  it('leaves the WebGL renderer alone, which measures nothing in the page', () => {
    const xterm = xtermLike();
    holdRedrawsWhileHidden(xterm.terminal);
    const renderRows = vi.fn();
    const webgl = { renderRows };
    xterm.service.setRenderer(webgl);
    expect(webgl.renderRows).toBe(renderRows);
  });

  describe.each<[string, (xterm: Like) => object]>([
    ['_renderService', (xterm) => (xterm.terminal as unknown as { _core: object })._core],
    ['_isPaused', (xterm) => xterm.service],
    ['_renderer', (xterm) => xterm.service],
    ['setRenderer', (xterm) => xterm.service],
    ['refreshRows', (xterm) => xterm.service],
    ['renderRows', (xterm) => xterm.renderer()],
    ['_setCellUnderline', (xterm) => xterm.renderer()],
  ])('an xterm that has renamed %s', (member, owner) => {
    it('opens all the same, says so, and is left to draw as it does', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const xterm = xtermLike();
      const renderer = xterm.renderer();
      const moved = owner(xterm) as Record<string, unknown>;
      moved[`${member}Renamed`] = moved[member];
      delete moved[member];
      const members = [moved, xterm.service, renderer].map((each) => ({ ...each }));
      holdRedrawsWhileHidden(xterm.terminal);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('hidden-redraw'));
      // Nothing wrapped: each still has the very methods it had.
      expect([moved, xterm.service, renderer].map((each) => ({ ...each }))).toEqual(members);
      warn.mockRestore();
    });
  });

  it('says nothing of an xterm it knows', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    holdRedrawsWhileHidden(xtermLike().terminal);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  // The gate reaches into xterm's render service and DOM renderer. If an upgrade moves what it relies on, this fails.
  describe.each(['xterm.mjs', 'xterm.js'])('the shipped %s', (file) => {
    const bundle = readFileSync(createRequire(import.meta.url).resolve(`@xterm/xterm/lib/${file}`), 'utf8');

    it('still draws the DOM renderer’s rows for a blur, a focus and a selection through its own renderRows', () => {
      expect(bundle).toMatch(/handleBlur\(\)\{this\._rowContainer\.classList\.remove\(\w+\),this\.renderRows\(0,this\._bufferService\.rows-1\)\}/);
      expect(bundle).toMatch(/handleFocus\(\)\{this\._rowContainer\.classList\.add\(\w+\),this\.renderRows\(/);
      expect(bundle).toMatch(/this\._rowFactory\.handleSelectionChanged\(\w,\w,\w\),this\.renderRows\(0,this\._bufferService\.rows-1\)/);
    });

    it('still draws cells nowhere but there and in _setCellUnderline', () => {
      expect(bundle).toMatch(/_handleLinkLeave\(\w\)\{this\._setCellUnderline\(/);
      expect(bundle.match(/this\._rowFactory\.createRow\(/g)).toHaveLength(2);
    });

    it('still takes a new renderer through setRenderer, and holds it as _renderer.value', () => {
      expect(bundle).toMatch(/setRenderer\((\w)\)\{this\._renderer\.value=\1/);
    });

    it('still keeps a refresh asked for while paused, and redraws every row as the terminal shows', () => {
      expect(bundle).toMatch(/refreshRows\(\w,\w,\w=!1\)\{if\(this\._isPaused\)(\{this\._needsFullRefresh=!0;return\}|return void\(this\._needsFullRefresh=!0\))/);
      expect(bundle).toMatch(/_handleIntersectionChange\(\w\)\{this\._isPaused=[^}]*!this\._isPaused&&this\._needsFullRefresh&&/);
    });

    it('still reaches its render service as _core._renderService', () => {
      expect(bundle).toMatch(/this\._core=this\._register\(new [\w.]+\(\w\)\)/);
      expect(bundle).toMatch(/this\._renderService=this\._register\(this\._instantiationService\.createInstance\([\w.]*RenderService\b|this\._renderService=this\._register\(this\._instantiationService\.createInstance\(\w+,/);
    });
  });

  it('is still how the WebGL addon gives a terminal back to the DOM renderer', () => {
    const addon = readFileSync(createRequire(import.meta.url).resolve('@xterm/addon-webgl/lib/addon-webgl.mjs'), 'utf8');
    expect(addon).toMatch(/\.setRenderer\(this\._terminal\._core\._createRenderer\(\)\)/);
  });
});
