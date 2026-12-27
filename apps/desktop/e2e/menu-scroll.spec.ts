import { expect, type Locator, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { launch, openSubmenu, SHELL_ENV, zoneNamed } from './agent-helpers.ts';
import { settledBox } from './board-helpers.ts';
import { addEmptyZone, browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { savePrefabs } from './menu-helpers.ts';
import { scratch } from './scratch.ts';

// A menu too tall for the window scrolls its rows and shows it: they fade at each edge with more past it, it opens cut
// after a whole row, and the row the keys are on is always clear of the fade. The New agent menu keeps its last rows
// in view under them.

/** Fails unless the menu's rows run past their room, fade at the bottom, and are cut after a whole row. */
async function expectOpensCutWhole(menu: Locator): Promise<void> {
  const rows = menu.locator('.ui-menu-rows');
  await expect(rows).toHaveAttribute('data-fade', 'bottom');
  const cutInTwo = () =>
    rows.evaluate((list) => {
      const end = list.getBoundingClientRect().bottom;
      return [...list.children].filter((row) => row.getBoundingClientRect().top < end - 1 && row.getBoundingClientRect().bottom > end + 1).map((row) => row.textContent);
    });
  await expect.poll(cutInTwo, 'rows cut in two').toEqual([]);
}

/** The row the keys are on, and whether it is whole and clear of the menu's fade. Runs in the page. */
const focusedRow = () => {
  const row = document.activeElement!;
  const box = row.getBoundingClientRect();
  const list = row.closest('.ui-menu-rows');
  const room = (list ?? row.closest('.ui-menu')!).getBoundingClientRect();
  const fade = list === null ? 0 : Number.parseFloat(getComputedStyle(list).scrollPaddingBlockStart);
  const edges = list?.getAttribute('data-fade') ?? '';
  const top = room.top + (['top', 'both'].includes(edges) ? fade : 0);
  const bottom = room.bottom - (['bottom', 'both'].includes(edges) ? fade : 0);
  return { name: row.getAttribute('aria-label') ?? row.textContent, clear: box.top >= top - 1 && box.bottom <= bottom + 1 };
};

/** Presses the down arrow for each of the menu's rows that can be picked, and fails unless it goes through them in order, each whole and clear of the fade. */
async function expectKeysReachEveryRow(page: Page, menu: Locator): Promise<void> {
  const wanted = await menu.locator('[role^="menuitem"]:not([data-disabled])').evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label') ?? row.textContent));
  const reached: Array<string | null> = [];
  await page.keyboard.press('Home');
  await expect(menu.locator('[role^="menuitem"]:not([data-disabled])').first()).toBeFocused();
  while (reached.length < wanted.length) {
    const at = await page.evaluate(focusedRow);
    // The list marks where it fades a frame after it scrolls.
    if (!at.clear) await expect.poll(async () => (await page.evaluate(focusedRow)).clear, `${at.name}: whole, and clear of the fade`).toBe(true);
    reached.push(at.name);
    // The menu moves the focus a moment after the key.
    const from = await page.evaluateHandle(() => document.activeElement);
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction((row) => document.activeElement !== row, from);
  }
  expect(reached).toEqual(wanted);
}

test('the New agent menu keeps its last three rows in view while the crews scroll over them', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await window.setViewportSize({ width: 1280, height: 800 });
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await savePrefabs(window, 1, 3);
    await zoneNamed(window, 'monorepo').getByRole('button', { name: 'More ways to start' }).click();
    const menu = window.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: /^Saved crew 3/ })).toBeVisible();
    await settledBox(menu);
    await expectOpensCutWhole(menu);

    // Crews saved while it is open come into the rows that scroll, cut after a whole row again.
    await savePrefabs(window, 4, 6);
    await expect(menu.getByRole('menuitem', { name: /^Saved crew/ })).toHaveCount(6);
    await settledBox(menu);

    const foot = menu.locator('.ui-menu-foot').getByRole('menuitem');
    await expect(foot).toHaveText(['Make a prefab…', 'Describe a crew…', 'Crew library…']);
    const footInView = async () => {
      for (const row of await foot.all()) await expect(row).toBeInViewport({ ratio: 0.99 });
    };
    await expectOpensCutWhole(menu);
    await footInView();
    await expectKeysReachEveryRow(window, menu);

    // Scrolled to the end, there is more only above, and the foot is where it was.
    await menu.locator('.ui-menu-rows').evaluate((rows) => rows.scrollTo({ top: rows.scrollHeight }));
    await expect(menu.locator('.ui-menu-rows')).toHaveAttribute('data-fade', 'top');
    await footInView();

    // Up from the first row, Home and typing a row's first letters go to the foot and back.
    await window.keyboard.press('Home');
    await expect(menu.getByRole('menuitem', { name: /^New agent/ })).toBeFocused();
    await window.keyboard.press('ArrowUp');
    await expect(foot.last(), 'up from the first row wraps to the last').toBeFocused();
    await window.keyboard.type('new');
    await expect(menu.getByRole('menuitem', { name: /^New agent/ })).toBeFocused();
    await expect(menu.getByRole('menuitem', { name: /^New agent/ })).toBeInViewport({ ratio: 0.99 });
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the New agent menu in a short window, its button half way down, scrolls its last rows with the crews', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await window.setViewportSize({ width: 1280, height: 800 });
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await savePrefabs(window, 1, 3);
    await window.setViewportSize({ width: 1280, height: 480 });
    // Half way down, where there is the least room both above it and below: the board is panned to put it there.
    const button = zoneNamed(window, 'monorepo').getByRole('button', { name: 'More ways to start' });
    const from = await settledBox(button);
    await window.mouse.move(640, 300);
    // The board pans half as far as the wheel turns.
    await window.mouse.wheel(0, 2 * (from.y - 231));
    await expect.poll(async () => Math.abs((await settledBox(button)).y - 231), 'the button is half way down').toBeLessThan(3);
    await button.click();
    const menu = window.getByRole('menu');
    await expect(menu).toBeVisible();
    await settledBox(menu);
    const rows = menu.locator('.ui-menu-rows');
    await expect(rows.locator('.ui-menu-foot'), 'its last rows scroll with the rest').toHaveCount(1);
    await expectOpensCutWhole(menu);
    await expect(menu.getByRole('menuitem', { name: /^Saved crew 3/ }), 'a crew shows whole').toBeInViewport({ ratio: 0.99 });
    await expectKeysReachEveryRow(window, menu);

    // Given room for them while the keys are on one, they stay in view under the crews again, the keys still on it.
    await window.keyboard.press('ArrowUp');
    const last = menu.getByRole('menuitem', { name: 'Crew library…' });
    await expect(last).toBeFocused();
    await window.setViewportSize({ width: 1280, height: 800 });
    await expect(rows.locator('.ui-menu-foot')).toHaveCount(0);
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 0.99 });
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a zone's menu in a short window shows that it scrolls, and its submenu opens beside its row", async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    // Added with room for it, then the window made short: added in a short one, its tab is under the toolbar.
    await window.setViewportSize({ width: 1100, height: 800 });
    await addEmptyZone(window, 'Short');
    await window.setViewportSize({ width: 1100, height: 480 });
    await window.getByRole('button', { name: /^(Zone|Project) options$/ }).click();
    // The zone's own menu, by its head: its submenu is a menu too.
    const menu = window.getByRole('menu').filter({ has: window.locator('.ui-menu-head') });
    await expect(menu).toBeVisible();
    await settledBox(menu);
    await expectOpensCutWhole(menu);
    await expect(menu.locator('.ui-menu-head')).toBeInViewport({ ratio: 0.99 });
    await expectKeysReachEveryRow(window, menu);

    const colours = await openSubmenu(window, 'Colour and fill');
    const [row, beside] = [await settledBox(menu.getByRole('menuitem', { name: /^Colour and fill/ })), await settledBox(colours)];
    expect(beside.y, 'its submenu starts no lower than its row').toBeLessThanOrEqual(row.y + 1);
    expect(beside.y + beside.height, 'and reaches it').toBeGreaterThanOrEqual(row.y);

    // Given more room while it is open, it grows into it, and with room for every row nothing fades.
    await window.setViewportSize({ width: 1100, height: 1000 });
    const rows = menu.locator('.ui-menu-rows');
    await expect(rows).not.toHaveAttribute('data-fade');
    expect(await rows.evaluate((list) => list.scrollHeight - list.clientHeight), 'nothing left to scroll').toBeLessThanOrEqual(1);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
