import { writeFileSync } from 'node:fs';
import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { launch, spawnAgent, tile } from './agent-helpers.ts';
import { boardZoom, settledBox, viewSettled } from './board-helpers.ts';
import { test, browseForZone, pickFolderNext, removeDataDir, tempDataDir } from './launch.ts';
import { scratch } from './scratch.ts';

/** Everything that says how the terminal lands on the screen, for a failure to show. */
const layout = (terminal: Locator) =>
  terminal.evaluate((pane) => {
    const screen = pane.querySelector<HTMLElement>('.xterm-screen')!;
    const xterm = pane.querySelector<HTMLElement>('.xterm')!;
    const canvas = screen.querySelector<HTMLCanvasElement>('canvas:not([class*="-layer"])');
    const scaled: string[] = [];
    for (let element: Element | null = pane; element !== null; element = element.parentElement) {
      const style = getComputedStyle(element);
      if (style.transform !== 'none' || style.scale !== 'none' || style.zoom !== '1') scaled.push(`${element.getAttribute('class')}: ${style.transform} ${style.scale} ${style.zoom}`);
    }
    return {
      dpr: globalThis.devicePixelRatio,
      renderer: xterm.dataset.renderer,
      canvas: canvas === null ? null : { width: canvas.width, height: canvas.height, css: canvas.style.cssText },
      screen: { box: screen.getBoundingClientRect().toJSON(), transform: screen.style.transform },
      xterm: { box: xterm.getBoundingClientRect().toJSON(), width: getComputedStyle(xterm).width },
      scaled,
      animations: document.getAnimations().map((each) => `${(each as CSSAnimation).animationName ?? '?'} ${each.playState}`),
    };
  });

/** The numbers that say whether it blurs: the canvas against its on-screen box × dpr, the scale it is under, and its corner. */
const measure = (terminal: Locator) =>
  terminal.evaluate((pane) => {
    const screen = pane.querySelector<HTMLElement>('.xterm-screen')!;
    const xterm = pane.querySelector<HTMLElement>('.xterm')!;
    const canvas = screen.querySelector<HTMLCanvasElement>('canvas:not([class*="-layer"])')!;
    const box = screen.getBoundingClientRect();
    const dpr = globalThis.devicePixelRatio;
    const own = new DOMMatrix(getComputedStyle(screen).transform === 'none' ? '' : getComputedStyle(screen).transform);
    return {
      dpr,
      canvas: { width: canvas.width, height: canvas.height },
      onScreen: { width: box.width * dpr, height: box.height * dpr },
      corner: { x: box.left * dpr, y: box.top * dpr },
      /** The scale the terminal is under from its ancestors: its on-screen width over its layout width. */
      under: xterm.getBoundingClientRect().width / parseFloat(getComputedStyle(xterm).width),
      /** The screen's own transform's scale (the sharpener's grid fix-up). */
      own: { x: own.a, y: own.d },
    };
  });

/** What blurs that the geometry doesn't see: a drawing buffer smaller than the canvas (stretched to it), and the font the glyphs are drawn in. */
const audit = (terminal: Locator) =>
  terminal.evaluate((pane) => {
    const screen = pane.querySelector<HTMLElement>('.xterm-screen')!;
    const canvas = screen.querySelector<HTMLCanvasElement>('canvas:not([class*="-layer"])')!;
    const gl = canvas.getContext('webgl2');
    const measureElement = pane.querySelector<HTMLElement>('.xterm-char-measure-element');
    const font = measureElement === null ? null : getComputedStyle(measureElement);
    const glyphCanvas = pane.querySelector('.xterm > canvas') ?? pane.ownerDocument.querySelector('.xterm > canvas');
    return {
      drawingBuffer: gl === null ? null : { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight },
      font: font === null ? null : { family: font.fontFamily, size: font.fontSize, weight: font.fontWeight },
      // The smoothing of the hidden canvas the glyphs are drawn on: this terminal's, or the one it shares with terminals
      // of its font and size, in whichever terminal's element that sits now. Null with no such canvas on the page.
      smoothing: glyphCanvas === null ? null : getComputedStyle(glyphCanvas).getPropertyValue('-webkit-font-smoothing'),
    };
  });

/** The pop-up's edges are on whole CSS pixels of the window, where its text is drawn sharp: no half pixel from centring. */
async function expectWholePixels(popup: Locator, when: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const box = (await popup.boundingBox())!;
        return [box.x, box.y, box.width, box.height].every((each) => Math.abs(each - Math.round(each)) < 0.01) ? 'whole' : JSON.stringify(box);
      },
      { message: `${when}: the pop-up on whole pixels` },
    )
    .toBe('whole');
}

/** Nothing on the page is animating any more. */
const animationsEnded = (page: Page) =>
  expect.poll(() => page.evaluate(() => document.getAnimations().filter((each) => each.playState === 'running' && each.effect?.getComputedTiming().iterations !== Infinity).length)).toBe(0);

/**
 * The terminal's canvas is drawn at exactly the size it has on the screen, under no scale, its corner on a whole device
 * pixel: no resampling.
 */
async function expectExactlySharp(terminal: Locator, when: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const m = await measure(terminal);
        const stretch = Math.max(Math.abs(m.onScreen.width - m.canvas.width), Math.abs(m.onScreen.height - m.canvas.height));
        const offCorner = Math.max(Math.abs(m.corner.x - Math.round(m.corner.x)), Math.abs(m.corner.y - Math.round(m.corner.y)));
        const scaled = Math.max(Math.abs(m.under - 1), Math.abs(m.own.x - 1), Math.abs(m.own.y - 1));
        return stretch < 0.05 && offCorner < 0.05 && scaled < 1e-3 ? 'sharp' : JSON.stringify({ ...m, layout: await layout(terminal) });
      },
      { timeout: 5_000, message: `${when}: the terminal drawn at its size on the screen` },
    )
    .toBe('sharp');
}

/**
 * How crisp the glyph edges are in a crop of the window: of the pixels with any ink, the share part-way between the
 * background and the ink (fewer is sharper), and the mean step across an edge, as a share of background to ink (bigger
 * is sharper).
 */
function edges(bitmap: Buffer, width: number, height: number): { inked: number; partial: number; step: number; ink: number } {
  // BGRA, four bytes a pixel.
  const luma = Array.from({ length: width * height }, (_, i) => 0.0722 * bitmap[i * 4]! + 0.7152 * bitmap[i * 4 + 1]! + 0.2126 * bitmap[i * 4 + 2]!);
  const counts = new Map<number, number>();
  for (const l of luma) counts.set(Math.round(l), (counts.get(Math.round(l)) ?? 0) + 1);
  const background = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  const ink = luma.reduce((far, l) => (Math.abs(l - background) > Math.abs(far - background) ? l : far), background);
  const span = Math.abs(ink - background) || 1;
  const t = luma.map((l) => Math.abs(l - background) / span);
  const inked = t.filter((each) => each > 0.1);
  const partial = inked.filter((each) => each < 0.9).length / (inked.length || 1);
  const steps: number[] = [];
  for (let y = 0; y < height; y++)
    for (let x = 1; x < width; x++) {
      const d = Math.abs(t[y * width + x]! - t[y * width + x - 1]!);
      if (d > 0.1) steps.push(d);
    }
  // How much ink the glyphs carry, on average over their pixels: thinner, dimmer strokes carry less.
  const mean = inked.reduce((a, b) => a + b, 0) / (inked.length || 1);
  return { inked: inked.length, ink: Number(mean.toFixed(3)), partial: Number(partial.toFixed(3)), step: Number((steps.reduce((a, b) => a + b, 0) / (steps.length || 1)).toFixed(3)) };
}

/** Captures the top left of the terminal's screen (its first three rows of text, above the cursor) as Electron draws it, keeps it with the test's output as `name`.png and measures its edges. */
async function crop(app: ElectronApplication, terminal: Locator, name: string): Promise<ReturnType<typeof edges>> {
  const box = (await terminal.locator('.xterm-screen').boundingBox())!;
  const rect = { x: Math.ceil(box.x), y: Math.ceil(box.y), width: Math.min(420, Math.floor(box.width) - 2), height: 48 };
  const { png, bitmap, width, height } = await app.evaluate(async ({ BrowserWindow }, r) => {
    const image = await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(r);
    return { png: image.toPNG().toString('base64'), bitmap: image.toBitmap().toString('base64'), ...image.getSize() };
  }, rect);
  const path = test.info().outputPath(`${name}.png`);
  writeFileSync(path, Buffer.from(png, 'base64'));
  await test.info().attach(name, { path, contentType: 'image/png' });
  return edges(Buffer.from(bitmap, 'base64'), width, height);
}

/** Zooms the board with its buttons as near to 100% as they go, waiting for `subject` to stop moving each time. */
async function zoomNearOne(page: Page, subject: Locator): Promise<number> {
  let best = await boardZoom(page);
  for (let i = 0; i < 16 && Math.abs(best - 1) > 0.005; i++) {
    await page.getByRole('button', { name: best < 1 ? 'Zoom In' : 'Zoom Out' }).click();
    await settledBox(subject);
    const next = await boardZoom(page);
    // Past 100% and no nearer: step back and stop.
    if (Math.sign(next - 1) !== Math.sign(best - 1) && Math.abs(next - 1) >= Math.abs(best - 1)) {
      await page.getByRole('button', { name: next < 1 ? 'Zoom In' : 'Zoom Out' }).click();
      await settledBox(subject);
      return boardZoom(page);
    }
    best = next;
  }
  return best;
}

/** Two screens, the window filling each: a 3440×1440 monitor at 1×, a 14" laptop at 2×. */
const SCREENS = [
  { name: 'monitor-1x', scale: '1', width: 3440, height: 1440 },
  { name: 'laptop-2x', scale: '2', width: 1512, height: 982 },
] as const;

for (const screen of SCREENS) {
  test.describe.serial(`full screen on a ${screen.width}×${screen.height} screen at ${screen.scale}×`, () => {
    /** The glyphs' weights, the pop-up's first draw's and the tile's, for the test after to compare. */
    let weights: { popup: ReturnType<typeof edges>; tile: ReturnType<typeof edges> } | undefined;

    test("the pop-up's terminal fills it on whole pixels, drawn at its size, opened and resized", async () => {
      test.setTimeout(120_000);
      const { repo, env } = scratch('waiting');
      const dataDir = tempDataDir();
      const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_CLICK_OPENS: '', AGENT_BOARD_TERMINAL_RENDERER: 'auto', AGENT_BOARD_TEST_DEVICE_SCALE: screen.scale });
      try {
        await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setContentSize(size.width, size.height), screen);
        await pickFolderNext(app, repo);
        await browseForZone(window);
        await spawnAgent(window, 'monorepo', 'Pick a database');

        // The pop-up, filling the screen.
        await tile(window).filter({ hasText: 'Pick a database' }).dblclick();
        const popup = window.getByTestId('agent-popup');
        await expect(popup).toBeVisible();
        const fill = popup.getByTestId('agent-popup-fill');
        if ((await fill.count()) > 0 && (await fill.getAttribute('aria-pressed')) !== 'true') await fill.click();
        const terminalButton = popup.getByRole('button', { name: 'Terminal', exact: true });
        if ((await terminalButton.count()) > 0 && (await terminalButton.getAttribute('aria-pressed')) !== 'true') await terminalButton.click();
        const inPopup = popup.getByTestId('session-terminal');
        await expect(inPopup.locator('.xterm')).toHaveAttribute('data-renderer', 'webgl');
        await animationsEnded(window);
        await window.waitForTimeout(300);
        await expectWholePixels(popup, `${screen.name}, pop-up`);
        await expectExactlySharp(inPopup, `${screen.name}, pop-up`);
        const popupAudit = await audit(inPopup);
        // A drawing buffer smaller than its canvas (a GPU's limit) is stretched to it.
        const { canvas } = await measure(inPopup);
        expect(popupAudit.drawingBuffer).toEqual({ width: canvas.width, height: canvas.height });
        // The browser's default smoothing, the one a glyph's canvas has before the page's styles reach it: under the
        // page's own, a glyph drawn before they did is heavier than one drawn after. Only a tripwire (should the canvas
        // move out of the terminal's element): the weight test after this one is what checks the glyphs come out the same.
        expect(popupAudit.smoothing).toBe('auto');
        // Its first draw: the first terminal on the page, so its glyphs are drawn as the app's font comes in.
        const popupEdges = await crop(app, inPopup, `${screen.name}-popup`);

        // Resized from its edge by an odd number of pixels: it stays centred, still on whole pixels.
        const edge = window.getByTestId('agent-popup-edge-e');
        const handle = (await edge.boundingBox())!;
        await window.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
        await window.mouse.down();
        await window.mouse.move(handle.x + handle.width / 2 - 41, handle.y + handle.height / 2, { steps: 4 });
        await window.mouse.up();
        await animationsEnded(window);
        await expectWholePixels(popup, `${screen.name}, pop-up resized`);
        await expectExactlySharp(inPopup, `${screen.name}, pop-up resized`);

        // The same terminal expanded in place on its tile, the board as near 100% as its buttons go.
        await popup.getByRole('button', { name: 'Expand', exact: true }).click();
        await expect(popup).toHaveCount(0);
        const expanded = window.getByTestId('expanded-tile');
        await viewSettled(window);
        await zoomNearOne(window, expanded);
        await animationsEnded(window);
        await window.waitForTimeout(300);
        const inTile = expanded.getByTestId('session-terminal');
        await expect(inTile.locator('.xterm')).toHaveAttribute('data-renderer', 'webgl');
        const tileAudit = await audit(inTile);
        expect(popupAudit.font).toEqual(tileAudit.font);
        expect(tileAudit.smoothing).toBe('auto');
        weights = { popup: popupEdges, tile: await crop(app, inTile, `${screen.name}-tile`) };
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });

    test("the pop-up's first draw is as crisp and as heavy as its tile's", () => {
      expect(weights, 'the test before measured both').toBeDefined();
      const { popup, tile } = weights!;
      // Glyphs drawn in a fallback font, before the app's loaded, are thinner and softer than the tile's, drawn later; so
      // are glyphs drawn under the page's antialiased smoothing rather than the default.
      expect(popup.partial, JSON.stringify(weights)).toBeLessThanOrEqual(tile.partial + 0.05);
      expect(popup.ink, JSON.stringify(weights)).toBeGreaterThanOrEqual(tile.ink - 0.03);
    });
  });
}
