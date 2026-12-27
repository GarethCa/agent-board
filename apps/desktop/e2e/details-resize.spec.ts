import { expect, type Page } from '@playwright/test';
import { launch, liveSessions, screen, SHELL_ENV, sessionWindow, showDetails, windowKey } from './agent-helpers.ts';
import { test, newShell, removeDataDir, tempDataDir } from './launch.ts';
import { dragBy } from './board-helpers.ts';

const strip = (page: Page) => sessionWindow(page).locator('.session-details');
const handle = (page: Page) => sessionWindow(page).getByTestId('details-handle');
const stripWidth = async (page: Page) => Math.round((await strip(page).boundingBox())!.width);

test('the details strip resizes on its handle: terminal columns follow, below the minimum it collapses to the rail, double-click resets, and the width outlasts a restart', async () => {
  const dataDir = tempDataDir();
  let current = await launch(dataDir, SHELL_ENV);
  try {
    let { window } = current;
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    // The strip opens collapsed to its icon rail; the rail's Show details opens it at the default width.
    await expect(strip(window)).toHaveClass(/session-details-rail/);
    await showDetails(sessionWindow(window));
    await expect(handle(window)).toHaveAttribute('role', 'separator');
    // Settled: the window eases in as it opens.
    await expect.poll(() => stripWidth(window)).toBe(316);
    const initial = 316;
    const [before] = await liveSessions(window);

    // Dragging the handle in narrows the strip and gives the terminal more columns.
    await dragBy(window, handle(window), -80, 0);
    await expect.poll(() => stripWidth(window)).toBe(initial - 80);
    await expect(handle(window)).toHaveAttribute('aria-valuenow', String(initial - 80));
    await expect.poll(async () => (await liveSessions(window))[0]?.cols).toBeGreaterThan(before!.cols);

    // Out again, and the arrow keys step it.
    await dragBy(window, handle(window), 120, 0);
    await expect.poll(() => stripWidth(window)).toBe(initial + 40);
    await handle(window).focus();
    await window.keyboard.press('ArrowLeft');
    await expect.poll(() => stripWidth(window)).toBe(initial + 40 - 16);

    // Never past half the window.
    await dragBy(window, handle(window), 2000, 0);
    const half = Math.floor((await sessionWindow(window).locator('.session-window-body').boundingBox())!.width / 2);
    await expect.poll(() => stripWidth(window)).toBe(half);

    // Pulled below the minimum it collapses to the icon rail; dragging out from the rail opens it again.
    await dragBy(window, handle(window), -2000, 0);
    await expect(strip(window)).toHaveClass(/session-details-rail/);
    await dragBy(window, handle(window), 300, 0);
    await expect(strip(window)).not.toHaveClass(/session-details-rail/);
    await expect.poll(() => stripWidth(window)).toBeGreaterThan(250);

    // Double-click on the handle goes back to the default width.
    await dragBy(window, handle(window), -60, 0);
    await handle(window).dblclick();
    await expect.poll(() => stripWidth(window)).toBe(initial);

    // The width outlives a restart.
    await dragBy(window, handle(window), -50, 0);
    await expect.poll(() => stripWidth(window)).toBe(initial - 50);
    await window.waitForTimeout(500);
    await current.app.close();
    current = await launch(dataDir, SHELL_ENV);
    window = current.window;
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    // Each window opens collapsed; ⌘I opens it at the remembered width.
    await expect(strip(window)).toHaveClass(/session-details-rail/);
    await window.keyboard.press(windowKey('i'));
    await expect(strip(window)).not.toHaveClass(/session-details-rail/);
    await expect.poll(() => stripWidth(window)).toBe(initial - 50);
    await expect(screen(window)).toBeVisible();
  } finally {
    await current.app.close().catch(() => {});
    await removeDataDir(dataDir);
  }
});
