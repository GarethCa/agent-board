import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { ZoneScreenshot } from '@agent-board/daemon/protocol';
import { withDaemon } from './board-helpers.ts';
import { clickPopOut, launch, sessionWindow, SHELL_ENV } from './agent-helpers.ts';
import { newShell, removeDataDir, tempDataDir, test } from './launch.ts';
import { openSettings } from './settings-helpers.ts';
import { serveWebPages } from './web-server.ts';

// Settings › General › Appearance › Interface size: every window a person sees is drawn at it, at once and from the next
// launch's first paint, and opens large enough to hold what it held at 100%.

/** The narrowest and shortest the Settings window gets at 100% (main/index.ts). */
const SETTINGS_FLOOR = { width: 620, height: 400 };

/** The OS window `page` is in, as the main process has it: its place, its least size, its zoom and its display's work area. */
async function osWindow(app: ElectronApplication, page: Page) {
  const window = await app.browserWindow(page);
  const { bounds, minimum, zoom } = await window.evaluate((each) => ({ bounds: each.getBounds(), minimum: each.getMinimumSize(), zoom: each.webContents.getZoomFactor() }));
  const workArea = await app.evaluate(({ screen }, at) => screen.getDisplayMatching(at).workArea, bounds);
  return { bounds, minimum, zoom, workArea };
}

const pageWidth = (page: Page) => page.evaluate(() => window.innerWidth);
const sizeButton = (settings: Page, size: number) => settings.getByRole('group', { name: 'Interface size' }).getByRole('button', { name: `${size}%`, exact: true });

/** Checks the Settings window can always take the size back: its page keeps its floor, or the control scrolls into view whole. */
async function expectControlReachable(settings: Page): Promise<void> {
  const button = sizeButton(settings, 100);
  await button.scrollIntoViewIfNeeded();
  await expect(button).toBeInViewport({ ratio: 1 });
  await expect(sizeButton(settings, 200)).toBeInViewport({ ratio: 1 });
}

test('draws every window at the size picked, at once and after a relaunch, and no window grows by it', async () => {
  const dataDir = tempDataDir();
  let { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await newShell(window);
    const opening = app.waitForEvent('window');
    await clickPopOut(sessionWindow(window));
    const popped = await opening;
    await expect(popped.getByTestId('session-terminal').first()).toBeVisible();
    // Put somewhere of the person's own choosing, which is kept for the next launch.
    const placed = await (await app.browserWindow(popped)).evaluate((each) => {
      const { x, y } = each.getBounds();
      each.setBounds({ x: x + 20, y: y + 10, width: 900, height: 620 });
      return each.getBounds();
    });
    const terminalWidth = () => popped.getByTestId('session-terminal').first().evaluate((element) => element.clientWidth);
    await expect.poll(() => pageWidth(popped)).toBe(placed.width);
    const widthBefore = await terminalWidth();

    const settings = await openSettings(window, 'general.appearance');
    await expect(sizeButton(settings, 100)).toHaveAttribute('aria-pressed', 'true');
    await sizeButton(settings, 200).click();
    await expect(sizeButton(settings, 200)).toHaveAttribute('aria-pressed', 'true');

    for (const page of [window, popped, settings]) await expect.poll(async () => (await osWindow(app, page)).zoom).toBe(2);
    // The popped-out window has no floor: it keeps its place, its page half as wide, its terminal fitted to it.
    expect((await osWindow(app, popped)).bounds).toEqual(placed);
    await expect.poll(terminalWidth).toBeLessThan(widthBefore);
    // Settings grew to its floor at 200%, as far as the display allows.
    const { bounds, minimum, workArea } = await osWindow(app, settings);
    const least = [Math.min(2 * SETTINGS_FLOOR.width, workArea.width), Math.min(2 * SETTINGS_FLOOR.height, workArea.height)];
    expect(minimum).toEqual(least);
    expect(bounds.width).toBeGreaterThanOrEqual(least[0]!);
    if (workArea.width >= 2 * SETTINGS_FLOOR.width) await expect.poll(() => pageWidth(settings)).toBeGreaterThanOrEqual(SETTINGS_FLOOR.width);
    await expectControlReachable(settings);

    await expect.poll(() => window.evaluate(() => globalThis.window.agentBoard.view.get('popOutBounds')).then(JSON.stringify)).toContain(`"width":${placed.width}`);
    await app.close();
    ({ app, window } = await launch(dataDir, SHELL_ENV));

    // Known before the page paints, and the popped-out window is back where it was, no larger.
    await expect.poll(async () => (await osWindow(app, window)).zoom).toBe(2);
    const again = await expect
      .poll(() => app.windows().some((page) => page.url().includes('popOut=')))
      .toBe(true)
      .then(() => app.windows().find((page) => page.url().includes('popOut='))!);
    await expect.poll(async () => (await osWindow(app, again)).zoom).toBe(2);
    expect((await osWindow(app, again)).bounds).toEqual(placed);

    // And taken back from Settings opened at 200%.
    const reopened = await openSettings(window, 'general.appearance');
    await expectControlReachable(reopened);
    await sizeButton(reopened, 100).click();
    for (const page of [window, again, reopened]) await expect.poll(async () => (await osWindow(app, page)).zoom).toBe(1);
    expect((await osWindow(app, reopened)).minimum).toEqual([SETTINGS_FLOOR.width, SETTINGS_FLOOR.height]);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
  }
});

test("⌘+, ⌘− and ⌘0 step it on the board, in a popped-out window and in Settings, and size a terminal's text with the focus in it", async () => {
  const isMac = process.platform === 'darwin';
  const [larger, smaller, reset] = isMac ? ['Meta+Equal', 'Meta+Minus', 'Meta+Digit0'] : ['Control+Shift+Equal', 'Control+Shift+Minus', 'Control+Shift+Digit0'];
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    const zoom = async (page: Page) => (await osWindow(app, page)).zoom;
    await newShell(window);
    const opening = app.waitForEvent('window');
    await clickPopOut(sessionWindow(window));
    const popped = await opening;
    const terminal = popped.getByTestId('session-terminal').first();
    await terminal.click();
    await expect(terminal.locator('.xterm-helper-textarea')).toBeFocused();
    const rowHeight = () => terminal.locator('.xterm-rows > div').first().evaluate((row) => (row as HTMLElement).offsetHeight);
    await expect.poll(rowHeight).toBeGreaterThan(0);
    const before = await rowHeight();
    await popped.keyboard.press(larger!);
    await popped.keyboard.press(larger!);
    await expect.poll(rowHeight).toBeGreaterThan(before);
    expect(await zoom(popped)).toBe(1);

    await terminal.locator('.xterm-helper-textarea').evaluate((element) => (element as HTMLElement).blur());
    await popped.keyboard.press(larger!);
    await expect.poll(() => zoom(popped)).toBe(1.25);
    await expect.poll(() => zoom(window)).toBe(1.25);

    await window.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await window.keyboard.press(larger!);
    await expect.poll(() => zoom(window)).toBe(1.5);

    const settings = await openSettings(window, 'general.appearance');
    await expect(sizeButton(settings, 150)).toHaveAttribute('aria-pressed', 'true');
    await settings.keyboard.press(smaller!);
    await expect(sizeButton(settings, 125)).toHaveAttribute('aria-pressed', 'true');
    await settings.keyboard.press(reset!);
    await expect(sizeButton(settings, 100)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => zoom(popped)).toBe(1);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
  }
});

test('at another size, a web tab stays over its area with its page at 100%, and Ask Claude draws the box it is given', async () => {
  const server = await serveWebPages();
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await newShell(window);
    await sessionWindow(window).getByRole('button', { name: 'New tab' }).click();
    await window.getByRole('menuitem', { name: /^Web page…/ }).click();
    const address = sessionWindow(window).getByTestId('web-address');
    await expect(address).toBeFocused();
    await address.fill(server.url);
    await address.press('Enter');

    /** How far the web tab's page is, at most, from its area as the window draws it, and the page's own zoom. */
    const drawn = async () => {
      const box = await sessionWindow(window).getByTestId('web-page').evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return [x, y, width, height];
      });
      return (await app.browserWindow(window)).evaluate((each, box) => {
        const view = each.contentView.children[0] as Electron.WebContentsView | undefined;
        if (view === undefined) return undefined;
        const { x, y, width, height } = view.getBounds();
        const zoom = each.webContents.getZoomFactor();
        const over = [x, y, width, height].every((value, index) => Math.abs(value - box[index]! * zoom) <= 1);
        return { zoom, over, pageZoom: view.webContents.getZoomFactor() };
      }, box);
    };
    await expect.poll(drawn).toEqual({ zoom: 1, over: true, pageZoom: 1 });
    for (const size of [150, 200, 100, 150] as const) {
      await window.evaluate((picked) => globalThis.window.agentBoard.interfaceSize.set(picked), size);
      await expect.poll(drawn).toEqual({ zoom: size / 100, over: true, pageZoom: 1 });
    }

    // A red box over everything, on blue: the picture of its box is all red.
    const box = { x: 60, y: 80, width: 120, height: 70 };
    const path = await window.evaluate(async (box) => {
      const place = (color: string, css: string) => {
        const element = document.createElement('div');
        element.style.cssText = `position: fixed; z-index: 2147483647; background: ${color}; ${css}`;
        document.body.append(element);
      };
      place('rgb(0, 0, 255)', 'inset: 0');
      place('rgb(255, 0, 0)', `left: ${box.x}px; top: ${box.y}px; width: ${box.width}px; height: ${box.height}px`);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return globalThis.window.agentBoard.agents.captureSelection(box, box.width * 2);
    }, box);
    const picture = await app.evaluate(({ nativeImage }, png) => {
      const image = nativeImage.createFromBuffer(Buffer.from(png, 'base64'));
      const { width, height } = image.getSize();
      const pixels = image.toBitmap();
      // BGRA, read two pixels in from each edge, where drawing it at another width blends them.
      const redAt = (x: number, y: number) => pixels[(y * width + x) * 4 + 2]! > 200 && pixels[(y * width + x) * 4]! < 60;
      return { width, height, red: [[2, 2], [width - 3, 2], [2, height - 3], [width - 3, height - 3]].map(([x, y]) => redAt(x!, y!)) };
    }, readFileSync(path).toString('base64'));
    expect(picture).toEqual({ width: 240, height: 140, red: [true, true, true, true] });
  } finally {
    await app.close().catch(() => {});
    await server.close();
    await removeDataDir(dataDir);
  }
});

test("a zone's picture, taken in a hidden window, is the same at 200% as at 100%", async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    const zone = await withDaemon(dataDir, async (client) => {
      const zone = await client.call('zone.addUnbound', { name: 'Release', x: 0, y: 0 });
      await client.call('item.create', { kind: 'sticky', zoneId: zone.id, x: 40, y: 60, width: 200, height: 180, data: { text: 'Ship by Friday', color: '#fff3a3' } });
      return zone;
    });
    const picture = (): Promise<ZoneScreenshot> => withDaemon(dataDir, (client) => client.call('orchestrator.screenshot', { zoneId: zone.id }));
    const before = await picture();
    await window.evaluate(() => globalThis.window.agentBoard.interfaceSize.set(200));
    await expect.poll(async () => (await osWindow(app, window)).zoom).toBe(2);
    const after = await picture();

    // Its size alone is not enough: laid out at 200% it would hold the zone's corner, drawn twice as large.
    const compared = await app.evaluate(({ nativeImage }, pngs) => {
      const [one, other] = pngs.map((png) => nativeImage.createFromBuffer(Buffer.from(png, 'base64')));
      const [was, is] = [one!.toBitmap(), other!.toBitmap()];
      let different = 0;
      for (let at = 0; at < was.length; at += 4) if ([0, 1, 2].some((channel) => Math.abs(was[at + channel]! - is[at + channel]!) > 16)) different++;
      return { sizes: [one!.getSize(), other!.getSize()], different: different / (was.length / 4) };
    }, [before.png, after.png]);
    expect(compared.sizes[1]).toEqual(compared.sizes[0]);
    expect(compared.different).toBeLessThan(0.001);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
  }
});
