import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Terminal } from '@xterm/xterm';
import { boardMoving, boardSettled, onBoardSettled, onResolutionChange, raster, screenZoom, sharpen, snapOffset, type RasterInput } from './terminal-sharpness';

// The mono's measure at 13 px, as Chromium gives it.
const INPUT: RasterInput = { charWidth: 7.8, charHeight: 15, lineHeight: 1, letterSpacing: 0, dpr: 2, zoom: 1, cols: 115, rows: 32 };

/** How many device pixels the canvas covers on the screen, per canvas pixel, once its screen has the transform. */
const coverage = ({ dpr, zoom }: RasterInput, out: ReturnType<typeof raster>) => ({
  x: (out.css.canvas.width * out.screenScale.x * dpr * zoom) / out.device.canvas.width,
  y: (out.css.canvas.height * out.screenScale.y * dpr * zoom) / out.device.canvas.height,
});

/** The grid's size on the screen, in CSS pixels before the board's zoom: its layout's exact grid, at every zoom. */
const shown = (out: ReturnType<typeof raster>) => ({ width: out.css.canvas.width * out.screenScale.x, height: out.css.canvas.height * out.screenScale.y });

describe('raster', () => {
  const ZOOMS = [0.4, 0.5, 0.58, 0.69, 0.83, 1, 1.06, 1.16, 1.2, 1.35, 1.44, 1.73, 1.9365, 2];

  it.each(ZOOMS)('at a zoom of %d shows the grid at its exact layout size, so it fills its pane as at 100% and keeps its proportions', (zoom) => {
    const out = raster({ ...INPUT, zoom });
    // 115 cells of 7.5 CSS pixels by 32 of 15.
    expect(shown(out).width).toBeCloseTo(115 * 7.5, 6);
    expect(shown(out).height).toBeCloseTo(32 * 15, 6);
  });

  it.each(ZOOMS)('at a zoom of %d draws as many canvas pixels as it covers on the screen, to within half a device pixel a cell', (zoom) => {
    const input = { ...INPUT, zoom };
    const out = raster(input);
    const { x, y } = coverage(input, out);
    expect(Math.abs(x - 1)).toBeLessThanOrEqual(0.5 / out.device.cell.width + 1e-9);
    expect(Math.abs(y - 1)).toBeLessThanOrEqual(0.5 / out.device.cell.height + 1e-9);
  });

  it.each([1, 1.2, 2])('at a zoom of %d, where cells are whole, lands each canvas pixel on one device pixel', (zoom) => {
    const input = { ...INPUT, zoom };
    const { x, y } = coverage(input, raster(input));
    expect(x).toBeCloseTo(1, 10);
    expect(y).toBeCloseTo(1, 10);
  });

  it('at 100% has the cells xterm itself computes, whole device pixels of the measured character', () => {
    const out = raster(INPUT);
    expect(out.device.cell).toEqual({ width: 15, height: 30 });
    expect(out.device.char).toEqual({ width: 15, height: 30, top: 0, left: 0 });
    expect(out.device.canvas).toEqual({ width: 115 * 15, height: 32 * 30 });
    expect(out.css.cell).toEqual({ width: 7.5, height: 15 });
    expect(out.devicePixelRatio).toBe(2);
  });

  it.each(ZOOMS)('at a zoom of %d keeps what layout sees, so no zoom ever resizes the session', (zoom) => {
    expect(raster({ ...INPUT, zoom }).css).toEqual(raster(INPUT).css);
  });

  it('lands each canvas pixel on one device pixel at an odd column count, where half of an odd width rounds up', () => {
    const out = raster(INPUT);
    expect(out.device.canvas.width % 2).toBe(1);
    expect(out.css.canvas.width).toBe(863);
    expect(coverage(INPUT, out).x).toBeCloseTo(1, 10);
  });

  it.each(ZOOMS)('at a zoom of %d takes the whole pixels nearest the zoomed cell', (zoom) => {
    const { device } = raster({ ...INPUT, zoom });
    expect(Math.abs(15 * zoom - device.cell.width)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(30 * zoom - device.cell.height)).toBeLessThanOrEqual(0.5);
  });

  it('keeps the glyphs in proportion to the cells, and no taller or wider than they fit', () => {
    const out = raster({ ...INPUT, zoom: 1.44 });
    // 21.6 × 43.2 device pixels, held as 22 × 43: the height is the tighter.
    expect(out.device.cell).toEqual({ width: 22, height: 43 });
    expect(out.devicePixelRatio).toBeCloseTo((2 * 43) / 30, 10);
  });

  it('does not lose a pixel to a zoom measured from a float box', () => {
    expect(raster({ ...INPUT, zoom: 1.1999999 }).device.cell.width).toBe(18);
  });

  it('stops shrinking at very low zoom, where text is past reading, leaving the rest to the transform', () => {
    const input = { ...INPUT, zoom: 0.05 };
    const out = raster(input);
    expect(out.device.cell.width).toBeGreaterThanOrEqual(3);
    // Each canvas pixel is more than one device pixel's worth of the zoomed board: scaled down, on purpose.
    expect((out.css.canvas.width * out.screenScale.x * input.dpr * input.zoom) / out.device.canvas.width).toBeCloseTo((0.05 / 0.25) * (3.75 / 4), 10);
    expect(shown(out).width).toBeCloseTo(115 * 7.5, 6);
  });

  it('caps a huge canvas, leaving the rest of the zoom to the transform', () => {
    const out = raster({ ...INPUT, cols: 400, rows: 120, zoom: 2 });
    expect(out.device.canvas.width * out.device.canvas.height).toBeLessThanOrEqual(16_000_000);
    expect(shown(out).width).toBeCloseTo(400 * 7.5, 6);
  });

  it('keeps letter spacing and line height as xterm does', () => {
    const out = raster({ ...INPUT, lineHeight: 1.2, letterSpacing: 2 });
    expect(out.device.cell).toEqual({ width: 17, height: 36 });
    expect(out.device.char).toEqual({ width: 15, height: 30, top: 3, left: 1 });
  });

  it('at a ratio of 1, where a pixel is much of a cell, still fills the layout', () => {
    for (const zoom of [0.3, 0.4, 0.48, 0.571, 0.69, 0.83, 0.856, 1.1, 1.2]) {
      const out = raster({ ...INPUT, dpr: 1, zoom });
      expect(Math.abs(7 * zoom - out.device.cell.width)).toBeLessThanOrEqual(0.5 + 1e-9);
      expect(shown(out).width).toBeCloseTo(115 * 7, 6);
      expect(shown(out).height).toBeCloseTo(32 * 15, 6);
    }
  });

  it('holds at a fractional ratio and one above 2', () => {
    for (const dpr of [1.25, 1.5, 3]) {
      for (const zoom of [1, 1.44]) {
        const input = { ...INPUT, dpr, zoom };
        const out = raster(input);
        const { x, y } = coverage(input, out);
        expect(Math.abs(x - 1)).toBeLessThanOrEqual(0.5 / out.device.cell.width + 1e-9);
        expect(Math.abs(y - 1)).toBeLessThanOrEqual(0.5 / out.device.cell.height + 1e-9);
        expect(shown(out).width).toBeCloseTo((115 * Math.floor(7.8 * dpr)) / dpr, 6);
      }
    }
  });
});

describe('snapOffset', () => {
  it('leaves a corner on a device pixel alone', () => {
    expect(snapOffset(100.5, 2, 1)).toBe(0);
  });

  it('moves a corner to the nearest device pixel, in the CSS pixels of the zoomed element', () => {
    // 97.6 CSS pixels is 195.2 device pixels, so 0.2 device pixels back: 0.1 on the screen, 0.1 / 1.2 in the element.
    expect(snapOffset(97.6, 2, 1.2)).toBeCloseTo(-0.1 / 1.2, 10);
  });
});

describe('screenZoom', () => {
  it('reads the scale off the on-screen and layout sizes', () => {
    expect(screenZoom(1242.72, 863)).toBeCloseTo(1.44, 10);
  });

  it('is 1 for an element with no size', () => {
    expect(screenZoom(0, 0)).toBe(1);
  });
});

describe('sharpen', () => {
  /** A terminal as far as the patch reaches, with a WebGL renderer that does what xterm's does with its dimensions. */
  function fake({ scale = 1.44, left = 97.6, top = 251.2 } = {}) {
    const style = { transform: '', transformOrigin: '', removeProperty(name: string) { (this as unknown as Record<string, string>)[name === 'transform' ? 'transform' : 'transformOrigin'] = ''; } };
    const box = { left, top };
    const screen = { style, isConnected: true, getBoundingClientRect: () => box };
    const size = { width: 863 * scale };
    const animations: unknown[] = [];
    const layout = { width: '863px' };
    const window = {
      devicePixelRatio: 2,
      document: { addEventListener: vi.fn(), removeEventListener: vi.fn(), getAnimations: () => animations },
      getComputedStyle: () => layout,
      MutationObserver: class {
        observe() {}
        disconnect() {}
      },
    };
    const dimensions = {
      device: { char: { width: 0, height: 0, top: 0, left: 0 }, cell: { width: 0, height: 0 }, canvas: { width: 0, height: 0 } },
      css: { cell: { width: 0, height: 0 }, canvas: { width: 0, height: 0 } },
    };
    const canvasWrites: [number, number][] = [];
    const webgl = {
      dimensions,
      _devicePixelRatio: 2,
      _updateDimensions: vi.fn(),
      _setCanvasDevicePixelDimensions: (w: number, h: number) => canvasWrites.push([w, h]),
      renderRows: vi.fn(),
    };
    const render = {
      _renderer: { value: webgl as unknown },
      handleResize: vi.fn(() => webgl._updateDimensions()),
      handleDevicePixelRatioChange: vi.fn(),
    };
    const browser = { window, onDprChange: vi.fn(() => ({ dispose: vi.fn() })) };
    const terminal = {
      cols: 115,
      rows: 32,
      options: {},
      buffer: { active: { viewportY: 0, getNullCell: () => ({}), getLine: () => undefined } },
      onRender: () => ({ dispose() {} }),
      element: { offsetWidth: 863, closest: () => null, getBoundingClientRect: () => size },
      _core: { _coreBrowserService: browser, _charSizeService: { width: 7.8, height: 15 }, _renderService: render, screenElement: screen },
    };
    return { terminal: terminal as unknown as Terminal, animations, screen, layout, webgl, render, browser, style, size, box, canvasWrites };
  }

  it('draws for the zoom through the WebGL renderer, with the layout unchanged, once it takes WebGL', () => {
    const { terminal, webgl, style, browser } = fake();
    sharpen(terminal).setRenderer('webgl');
    expect(webgl.dimensions.device.cell).toEqual({ width: 22, height: 43 });
    expect(webgl.dimensions.css.cell).toEqual({ width: 7.5, height: 15 });
    expect(webgl.renderRows).toHaveBeenCalledWith(0, 31);
    expect(style.transform).toMatch(/^translate\(.*\) scale\(.*\)$/);
    expect(style.transformOrigin).toBe('0 0');
    // The atlas and the glyphs read this.
    expect((browser as unknown as { dpr: number }).dpr).toBeCloseTo((2 * 43) / 30, 10);
  });

  it('reads the zoom against the exact layout width, not the rounded offsetWidth, so a fractional pane at 100% keeps its cells', () => {
    const { terminal, webgl, size, layout } = fake();
    (terminal.element as unknown as { offsetWidth: number }).offsetWidth = 501;
    layout.width = '500.5px';
    size.width = 500.5;
    sharpen(terminal).setRenderer('webgl');
    expect(webgl.dimensions.device.cell).toEqual({ width: 15, height: 30 });
  });

  it('draws nothing for the passing scale of an animation around it, and settles when it ends', () => {
    const { terminal, animations, screen, render, size } = fake();
    size.width = 863 * 0.985;
    animations.push({ playState: 'running', effect: { target: { contains: (node: unknown) => node === screen }, getComputedTiming: () => ({ iterations: 1 }), getKeyframes: () => [{ scale: '0.985' }] } });
    const sharp = sharpen(terminal);
    sharp.setRenderer('webgl');
    expect(render.handleResize).not.toHaveBeenCalled();
    animations.length = 0;
    size.width = 863;
    sharp.settle();
    expect(render.handleResize).toHaveBeenCalledTimes(1);
  });

  it('is not held up by an animation elsewhere, or one that never ends', () => {
    const { terminal, animations, screen, render } = fake();
    animations.push({ playState: 'running', effect: { target: { contains: () => false }, getComputedTiming: () => ({ iterations: 1 }), getKeyframes: () => [{ scale: '0.985' }] } });
    animations.push({ playState: 'running', effect: { target: { contains: (node: unknown) => node === screen }, getComputedTiming: () => ({ iterations: Infinity }), getKeyframes: () => [{ scale: '0.985' }] } });
    sharpen(terminal).setRenderer('webgl');
    expect(render.handleResize).toHaveBeenCalledTimes(1);
  });

  it('is not held up by an animation that only pulses a shadow', () => {
    const { terminal, animations, screen, render } = fake();
    animations.push({ playState: 'running', effect: { target: { contains: (node: unknown) => node === screen }, getComputedTiming: () => ({ iterations: 1 }), getKeyframes: () => [{ boxShadow: 'none' }] } });
    sharpen(terminal).setRenderer('webgl');
    expect(render.handleResize).toHaveBeenCalledTimes(1);
  });

  it('draws again at the new pixel ratio when its window moves between a Retina and a 1× screen, and back', () => {
    const { terminal, webgl, render, browser } = fake({ scale: 1, left: 96, top: 250 });
    const sharp = sharpen(terminal);
    sharp.setRenderer('webgl');
    expect(webgl.dimensions.device.cell).toEqual({ width: 15, height: 30 });

    browser.window.devicePixelRatio = 1;
    expect(sharp.settle()).toBe(true);
    expect(webgl.dimensions.device.cell).toEqual({ width: 7, height: 15 });
    expect(webgl._devicePixelRatio).toBe(1);
    expect(render.handleResize).toHaveBeenCalledTimes(2);

    browser.window.devicePixelRatio = 2;
    expect(sharp.settle()).toBe(true);
    expect(webgl.dimensions.device.cell).toEqual({ width: 15, height: 30 });
  });

  it('turns off the canvas observer that would undo it', () => {
    const { terminal, webgl, canvasWrites } = fake();
    sharpen(terminal).setRenderer('webgl');
    webgl._setCanvasDevicePixelDimensions(1726, 960);
    expect(canvasWrites).toEqual([]);
  });

  it('redraws for a new zoom, and only moves for a pan', () => {
    const { terminal, webgl, render, size, box, style } = fake();
    const sharp = sharpen(terminal);
    sharp.setRenderer('webgl');
    expect(render.handleResize).toHaveBeenCalledTimes(1);

    // Panned, a new position at the same zoom: the same pixels, moved.
    box.left = 120.3;
    const placed = style.transform;
    expect(sharp.settle(), 'a pan draws nothing again').toBe(false);
    expect(render.handleResize).toHaveBeenCalledTimes(1);
    expect(style.transform).not.toBe(placed);

    size.width = 863;
    expect(sharp.settle(), 'a zoom draws again').toBe(true);
    expect(render.handleResize).toHaveBeenCalledTimes(2);
    expect(webgl.dimensions.device.cell).toEqual({ width: 15, height: 30 });
  });

  it('shows the grid at the same size on its screen at every zoom, so a zoom never moves or squeezes it', () => {
    const { terminal, size, style } = fake();
    const sharp = sharpen(terminal);
    sharp.setRenderer('webgl');
    const scaleOf = () => style.transform.replace(/^translate\(.*?\) /, '');
    const zoomed = scaleOf();
    for (const zoom of [1, 0.69, 1.16, 1.73]) {
      size.width = 863 * zoom;
      sharp.settle();
      expect(scaleOf()).toBe(zoomed);
    }
  });

  it('measures where the screen would be without its own offset', () => {
    const { terminal, box, style } = fake({ scale: 1, left: 100.2, top: 50 });
    const sharp = sharpen(terminal);
    sharp.setRenderer('webgl');
    expect(style.transform).toContain('translate(-0.2');
    // The box now reads where the transform put it: settling again must not move it further.
    box.left = 100;
    sharp.settle();
    expect(style.transform).toContain('translate(-0.2');
  });

  it('on the DOM renderer gives everything back, and the renderer takes its true sizes', () => {
    const { terminal, render, style, browser } = fake();
    const sharp = sharpen(terminal);
    sharp.setRenderer('webgl');
    sharp.setRenderer('dom');
    expect(style.transform).toBe('');
    expect(style.transformOrigin).toBe('');
    expect((browser as unknown as { dpr: number }).dpr).toBe(2);
    expect(render.handleDevicePixelRatioChange).toHaveBeenCalledTimes(1);
    // Nothing to draw through until it has WebGL again.
    render.handleResize.mockClear();
    sharp.settle();
    expect(render.handleResize).not.toHaveBeenCalled();
  });

  it('settles when something around it finishes moving, and not for what moves elsewhere', () => {
    const { terminal, browser, render, size } = fake();
    const sharp = sharpen(terminal);
    sharp.setRenderer('webgl');
    size.width = 863;
    render.handleResize.mockClear();
    const listen = browser.window.document.addEventListener.mock.calls as unknown as [string, (event: unknown) => void][];
    const arrived = listen.find(([name]) => name === 'animationend')![1];
    // In the test's node environment there is no `Node` global: give it the one the listener reads.
    vi.stubGlobal('Node', class {});
    const around = Object.assign(new (globalThis as unknown as { Node: new () => object }).Node(), { contains: () => true });
    const elsewhere = Object.assign(new (globalThis as unknown as { Node: new () => object }).Node(), { contains: () => false });
    arrived({ target: elsewhere });
    expect(render.handleResize).not.toHaveBeenCalled();
    arrived({ target: around });
    expect(render.handleResize).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('warns loudly when xterm has no services to reach', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sharp = sharpen({} as Terminal);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('terminal-sharpness'));
    sharp.setRenderer('webgl');
    sharp.settle();
    warn.mockRestore();
  });

  it('warns when the renderer it took is not the WebGL one it knows', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { terminal, render } = fake();
    render._renderer.value = {};
    sharpen(terminal).setRenderer('webgl');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('WebGL'));
    warn.mockRestore();
  });

  // The patch reaches into xterm's private fields. If an upgrade renames them this fails, not just the visual shots.
  it('still matches the shipped xterm and WebGL addon internals it patches', () => {
    const require = createRequire(import.meta.url);
    const xterm = readFileSync(require.resolve('@xterm/xterm/lib/xterm.js'), 'utf8');
    for (const name of ['_core', '_coreBrowserService', '_charSizeService', '_renderService', '_renderer', 'screenElement', 'onDprChange', 'handleDevicePixelRatioChange', 'handleResize', 'dpr', 'devicePixelRatio']) expect(xterm, name).toContain(name);
    const addon = readFileSync(require.resolve('@xterm/addon-webgl'), 'utf8');
    for (const name of ['_updateDimensions', '_setCanvasDevicePixelDimensions', '_devicePixelRatio', 'renderRows', 'dimensions']) expect(addon, name).toContain(name);
  });
});

describe('board settling', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] }));
  afterEach(() => {
    boardMoving();
    vi.useRealTimers();
  });
  /** Runs the next frame. */
  const frame = () => vi.advanceTimersToNextFrame();

  it('reaches each listener until it stops listening', () => {
    const heard = vi.fn(() => true);
    const stop = onBoardSettled(heard);
    boardSettled();
    frame();
    stop();
    boardSettled();
    frame();
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('draws one terminal a frame, from the next frame on, and the ones that draw nothing take no frame', () => {
    const order: string[] = [];
    const listener = (name: string, draws: boolean) => () => {
      order.push(name);
      return draws;
    };
    const stops = [
      onBoardSettled(listener('a', true)),
      onBoardSettled(listener('hidden', false)),
      onBoardSettled(listener('b', true)),
      onBoardSettled(listener('c', true)),
    ];
    boardSettled();
    expect(order).toEqual([]);
    frame();
    expect(order).toEqual(['a']);
    frame();
    expect(order).toEqual(['a', 'hidden', 'b']);
    frame();
    expect(order).toEqual(['a', 'hidden', 'b', 'c']);
    frame();
    expect(order).toHaveLength(4);
    for (const stop of stops) stop();
  });

  it('starts again from the first on a new rest, and a move stops what is left', () => {
    const heard: string[] = [];
    const stops = ['a', 'b', 'c'].map((name) =>
      onBoardSettled(() => {
        heard.push(name);
        return true;
      }),
    );
    boardSettled();
    frame();
    boardSettled();
    frame();
    expect(heard).toEqual(['a', 'a']);
    boardMoving();
    frame();
    frame();
    expect(heard).toEqual(['a', 'a']);
    for (const stop of stops) stop();
  });

  it('skips a listener that stopped while it waited', () => {
    const a = vi.fn(() => true);
    const b = vi.fn(() => true);
    const stopA = onBoardSettled(a);
    const stopB = onBoardSettled(b);
    boardSettled();
    frame();
    stopB();
    frame();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    stopA();
  });
});

describe('a move to a screen of another pixel ratio', () => {
  /** A window whose media queries for its resolution change when the test moves it. */
  function screens(dpr: number) {
    const queries: { media: string; listeners: Set<() => void> }[] = [];
    const win = {
      devicePixelRatio: dpr,
      matchMedia(media: string) {
        const query = { media, listeners: new Set<() => void>() };
        queries.push(query);
        return {
          media,
          addEventListener: (_: string, listener: () => void) => query.listeners.add(listener),
          removeEventListener: (_: string, listener: () => void) => query.listeners.delete(listener),
        } as unknown as MediaQueryList;
      },
    };
    const moveTo = (next: number) => {
      const matching = queries.filter((query) => query.media === `(resolution: ${win.devicePixelRatio}dppx)`);
      win.devicePixelRatio = next;
      for (const query of matching) for (const listener of [...query.listeners]) listener();
    };
    const listening = () => queries.filter((query) => query.listeners.size > 0).map((query) => query.media);
    return { win, moveTo, listening };
  }

  it('is heard with the new ratio, to a 1× screen and back again', () => {
    const { win, moveTo, listening } = screens(2);
    const heard = vi.fn();
    onResolutionChange(win, heard);
    expect(listening()).toEqual(['(resolution: 2dppx)']);
    moveTo(1);
    expect(heard).toHaveBeenLastCalledWith(1);
    expect(listening()).toEqual(['(resolution: 1dppx)']);
    moveTo(2);
    expect(heard).toHaveBeenLastCalledWith(2);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('is not heard once stopped', () => {
    const { win, moveTo, listening } = screens(2);
    const heard = vi.fn();
    onResolutionChange(win, heard)();
    moveTo(1);
    expect(heard).not.toHaveBeenCalled();
    expect(listening()).toEqual([]);
  });
});
