import { rmSync } from 'node:fs';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { run } from './board-helpers.ts';
import { launch, sessionWindow, setClickOpens, SHELL_ENV, spawnAgent, tile, windowKey } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

// Where the messages sit (`.ui-toasts`): measured here, as jsdom lays nothing out.

/** No toast lies over anything `under` matches. */
async function check(page: Page, name: string, under: string) {
  await expect(page.locator('.ui-toast').first()).toBeVisible();
  await page.waitForTimeout(300);
  const found = await page.evaluate((under) => {
    const toasts = [...document.querySelectorAll('.ui-toast')].map((each) => each.getBoundingClientRect()).filter((each) => each.width > 0);
    const hit = [...document.querySelectorAll(under)].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && !el.closest('.ui-toasts') && toasts.some((t) => t.left < r.right && r.left < t.right && t.top < r.bottom && r.top < t.bottom);
    });
    return { hit: hit.map((el) => el.getAttribute('aria-label') ?? el.textContent?.slice(0, 40) ?? el.className) };
  }, under);
  expect(found.hit, name).toEqual([]);
}

const size = (app: ElectronApplication, width: number) => app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setContentSize(width, 800), width);
const BAR = '.island-top-left button, .island-top-right button, .create-toolbar button, .paused-bar button, .restart-banner button';
const HEADS = '[data-testid=agent-popup] button, .session-window-head button, .session-window-head [role=tab], [data-testid=session-tab], [role=tablist] button, .shell-pane-head, .shell-pane-head button';
const confirmClose = (page: Page) => page.getByRole('alertdialog', { name: 'Close tab?' }).getByRole('button', { name: 'Close tab' }).click();

type Opened = { app: ElectronApplication; window: Page };

async function opened(body: (at: Opened) => Promise<void>): Promise<void> {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await size(app, 1280);
    // A simulator booted on this machine would get a tile of its own over the shell's.
    await window.evaluate(() => globalThis.window.agentBoard.flowEdges.setSettings({ placeSimulatorTiles: false }));
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await body({ app, window });
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A shell that has exited, back as its tile, so Backspace deletes it with no question. */
async function exitedShell(window: Page) {
  await window.getByTestId('zone').getByRole('button', { name: 'New shell in zone' }).click();
  await expect(sessionWindow(window)).toBeVisible();
  // Typed once the shell is at its prompt, or it is lost.
  await window.waitForTimeout(1500);
  await run(window, 'exit');
  await window.waitForTimeout(1500);
  await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();
  return window.getByTestId('shell-tile');
}

async function deleteShell(window: Page) {
  const shellTile = window.getByTestId('shell-tile');
  await shellTile.click({ position: { x: 30, y: (await shellTile.boundingBox())!.height - 10 } });
  await window.keyboard.press('Backspace');
}

async function atWidths(app: ElectronApplication, window: Page, name: (width: number) => string, under: string) {
  for (const width of [1280, 900]) {
    await size(app, width);
    await window.waitForTimeout(400);
    await check(window, name(width), under);
  }
}

/** Opens shell tabs and closes the last, which shows a message there. `left` shell tabs stay in the row. */
async function closedTab(page: Page, left = 0) {
  for (let shells = 0; shells <= left; shells++) {
    await page.keyboard.press(windowKey('t'));
    await expect(page.getByTestId('session-tab')).toHaveCount(shells + 2);
  }
  await page.keyboard.press(windowKey('w'));
  await confirmClose(page);
}

/** A shell's own window, which draws its tabs in a strip of its own under its header. */
async function shellOpen(window: Page) {
  await window.getByTestId('zone').getByRole('button', { name: 'New shell in zone' }).click();
  await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
}

async function addTabs(page: Page, more: number) {
  const tabs = page.getByTestId('session-tab');
  for (let added = 0; added < more; added++) {
    const before = await tabs.count();
    await page.keyboard.press(windowKey('t'));
    await expect.poll(() => tabs.count()).toBeGreaterThan(before);
  }
}

/** Closes the focused tab, which shows a message; a shell still running is asked about first. */
async function closeTab(page: Page) {
  const tabs = page.getByTestId('session-tab');
  const before = await tabs.count();
  await page.keyboard.press(windowKey('w'));
  const ask = page.getByRole('alertdialog', { name: 'Close tab?' });
  await expect.poll(async () => (await ask.isVisible()) || (await tabs.count()) < before).toBe(true);
  if (await ask.isVisible()) await confirmClose(page);
  await expect(tabs).toHaveCount(before - 1);
}

async function agentOpen(window: Page, opens: 'Pop-up' | 'Session window') {
  await spawnAgent(window, 'monorepo', 'Pick a database');
  await setClickOpens(window, opens);
  await tile(window).dblclick();
  await expect(opens === 'Pop-up' ? window.getByTestId('agent-popup') : sessionWindow(window)).toBeVisible();
}

/** Waits out the last place's message: a second one stacks under it, lower than one alone sits. */
const gone = (page: Page) => expect(page.locator('.ui-toast')).toHaveCount(0, { timeout: 30_000 });

/** The message is by the top pane's header, not dropped to the lower pane's. */
async function aboveLowerPane(window: Page, pane: 'shell-pane' | 'window-pane') {
  const toast = (await window.locator('.ui-toast').first().boundingBox())!;
  const lower = (await window.getByTestId(pane).nth(1).boundingBox())!;
  expect(toast.y).toBeLessThan(lower.y);
}

const backToTile = (window: Page) => sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();

// One app for every place a message has a rule of its own for, as each launch is slow.
test('no message covers a button, wherever it shows', () =>
  opened(async ({ app, window }) => {
    test.setTimeout(240_000);

    await test.step('paused board', async () => {
      await exitedShell(window);
      await window.getByTestId('board-menu').getByRole('button', { name: 'Board: My board' }).click();
      await window.getByTestId('board-row').first().hover();
      await window.getByRole('button', { name: 'More for My board' }).click();
      await window.getByRole('menuitem', { name: 'Pause board…' }).click();
      await window.getByRole('dialog', { name: 'Pause board' }).getByRole('button', { name: 'Pause board' }).click();
      await window.keyboard.press('Escape');
      await expect(window.locator('.paused-bar')).toBeVisible();
      await deleteShell(window);
      await atWidths(app, window, (width) => `paused-${width}`, BAR);
      await window.locator('.paused-bar').getByRole('button', { name: 'Resume' }).click();
      await expect(window.locator('.paused-bar')).toBeHidden();
      await gone(window);
    });

    await size(app, 1280);
    await test.step('pop-up', async () => {
      await agentOpen(window, 'Pop-up');
      await closedTab(window, 2);
      await atWidths(app, window, (width) => `popup-${width}`, HEADS);
    });

    await test.step('popped-out window', async () => {
      await gone(window);
      const [own] = await Promise.all([app.waitForEvent('window'), window.getByTestId('agent-popup').getByRole('button', { name: 'Pop out', exact: true }).click()]);
      await expect(own.locator('.agent-popup-own-window')).toBeVisible();
      await closeTab(own);
      await check(own, 'popped-out', HEADS);
      await own.close();
    });

    await size(app, 1280);
    await test.step('session window', async () => {
      await setClickOpens(window, 'Session window');
      await tile(window).dblclick();
      await expect(sessionWindow(window)).toBeVisible();
      await addTabs(window, 1);
      await closeTab(window);
      await check(window, 'session-window', HEADS);
      await backToTile(window);
      await gone(window);
    });

    await test.step('shell window, then split into two strips', async () => {
      await shellOpen(window);
      await addTabs(window, 2);
      await closeTab(window);
      await atWidths(app, window, (width) => `shell-window-${width}`, HEADS);
      await gone(window);
      await size(app, 1280);
      // Dragged to the foot of the view, a tab takes a pane of its own under the first.
      const view = (await sessionWindow(window).getByTestId('session-tab-view').filter({ visible: true }).boundingBox())!;
      const from = (await window.getByTestId('session-tab').nth(1).boundingBox())!;
      await window.mouse.move(from.x + 20, from.y + from.height / 2);
      await window.mouse.down();
      await window.mouse.move(view.x + view.width / 2, view.y + view.height - 12, { steps: 16 });
      await window.mouse.up();
      await expect(window.getByTestId('window-pane')).toHaveCount(2);
      // The drag leaves the keyboard nowhere: a click in the top pane gives ⌘T a pane to add to.
      const top = (await window.getByTestId('window-pane').first().boundingBox())!;
      await window.mouse.click(top.x + top.width / 2, top.y + top.height / 2);
      await addTabs(window, 1);
      await closeTab(window);
      await check(window, 'split-window', HEADS);
      await aboveLowerPane(window, 'window-pane');
      await backToTile(window);
      await gone(window);
    });

    await test.step('split shell', async () => {
      await shellOpen(window);
      await sessionWindow(window).getByRole('navigation', { name: 'Session controls' }).getByRole('button', { name: 'Split vertically' }).click();
      await expect(window.getByTestId('shell-pane')).toHaveCount(2);
      await addTabs(window, 1);
      await closeTab(window);
      await check(window, 'split-shell-window', HEADS);
      await aboveLowerPane(window, 'shell-pane');
    });
  }));
