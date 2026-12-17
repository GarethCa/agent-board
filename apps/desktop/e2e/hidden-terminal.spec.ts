import { expect, type Page } from '@playwright/test';
import { launch, sessionWindow, SHELL_ENV, windowKey } from './agent-helpers.ts';
import { run } from './board-helpers.ts';
import { newShell, removeDataDir, tempDataDir, test } from './launch.ts';
import { openSettings } from './settings-helpers.ts';

/** The app's own renderer choice, where every other spec keeps to the DOM renderer. */
const GPU_ENV = { ...SHELL_ENV, AGENT_BOARD_TERMINAL_RENDERER: 'auto' };

/** The shell's first tab, whether it shows or not. */
const firstTab = (window: Page) => sessionWindow(window).getByTestId('session-tab-view').first();

/** Keeps each glyph that xterm measures from here on while its terminal has no box, which no cache holds: `measuredHidden` reads them. */
const watchMeasuring = (window: Page) =>
  window.evaluate(() => {
    const measured = new Set<string>();
    (globalThis.window as unknown as { measuredHidden: Set<string> }).measuredHidden = measured;
    const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!;
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      ...width,
      get(this: HTMLElement) {
        const value = width.get!.call(this) as number;
        if (value === 0 && this.parentElement?.classList.contains('xterm-width-cache-measure-container')) measured.add(this.textContent.charAt(0));
        return value;
      },
    });
  });
const measuredHidden = (window: Page) => window.evaluate(() => [...(globalThis.window as unknown as { measuredHidden: Set<string> }).measuredHidden]);

test('a terminal behind another tab measures none of its text as it gives up its GPU context or loses the keyboard, and shows as it was', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, GPU_ENV);
  try {
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    const terminal = firstTab(window).locator('.xterm');
    await expect(terminal).toHaveAttribute('data-renderer', 'webgl');
    await terminal.click();
    await run(window, "clear; printf '\\033[31mselected\\033[0m kept-%s\\n' $((40 + 2))");
    // The first word on its first row, once the line is printed. WebGL draws no text to wait for, so a copy says what is selected.
    await expect
      .poll(async () => {
        await terminal.locator('.xterm-screen').dblclick({ position: { x: 20, y: 8 } });
        return terminal.evaluate((element) => {
          const data = new DataTransfer();
          element.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, cancelable: true, bubbles: true }));
          return data.getData('text/plain');
        });
      })
      .toBe('selected');
    const size = () => window.evaluate(async () => (await globalThis.window.agentBoard.sessions.list()).map(({ cols, rows }) => ({ cols, rows }))[0]);
    const before = await size();

    await window.keyboard.press(windowKey('t'));
    await expect(sessionWindow(window).getByTestId('session-tab-view')).toHaveCount(2);
    await expect(terminal).toBeHidden();
    await watchMeasuring(window);

    // Its context goes while it is hidden: a new DOM renderer, which has measured nothing yet.
    const settings = await openSettings(window, 'advanced.terminals');
    await settings.getByRole('switch', { name: 'GPU-accelerated terminals' }).click();
    await expect(terminal).toHaveAttribute('data-renderer', 'dom');
    // xterm sizes a hidden terminal's new renderer once the page is idle.
    await window.evaluate(() => new Promise((done) => requestIdleCallback(() => requestIdleCallback(done))));
    await terminal.locator('textarea').dispatchEvent('blur');
    // At most the one letter xterm spaces the new renderer's cells by, never the text.
    expect((await measuredHidden(window)).filter((glyph) => glyph !== 'W')).toEqual([]);

    await window.bringToFront();
    await window.keyboard.press(windowKey('1'));
    await expect(terminal).toBeVisible();
    await expect(terminal.locator('.xterm-rows')).toContainText('selected kept-42');
    await expect(terminal.locator('.xterm-rows .xterm-fg-1').first()).toHaveText('selected');
    await expect(terminal.locator('.xterm-selection div')).not.toHaveCount(0);
    await expect(terminal.locator('.xterm-rows.xterm-focus .xterm-cursor')).toHaveCount(1);
    expect((await size())?.rows).toBe(before?.rows);
    await run(window, 'echo after-$((40 + 3))');
    await expect(terminal.locator('.xterm-rows')).toContainText('after-43');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
