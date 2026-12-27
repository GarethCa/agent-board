import { realpathSync, rmSync } from 'node:fs';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { launch, sessionWindow, SHELL_ENV, spawnAgent, tile, windowKey } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

const tabs = (page: Page) => sessionWindow(page).getByTestId('session-tab');
const tabNamed = (page: Page, name: string) => tabs(page).filter({ has: page.getByRole('tab', { name, exact: true }) });
const names = (page: Page) => tabs(page).getByRole('tab').allTextContents();
const shells = (page: Page) => page.evaluate(() => window.agentBoard.shells.list());
/** Names a shell tab, as its Rename does: the name is its pane's. */
const nameTab = (page: Page, id: string, name: string) =>
  page.evaluate(async ([id, name]) => {
    const shell = (await window.agentBoard.shells.list()).find((each) => each.id === id)!;
    if (shell.layout.type !== 'pane') throw new Error('the tab is split');
    await window.agentBoard.shells.setPaneName(id, shell.layout.sessionId, name);
  }, [id, name] as const);
const message = (page: Page) => page.getByText('Undo opens a new, empty shell in its folder');

const confirmClose = (page: Page) => page.getByRole('alertdialog', { name: 'Close tab?' }).getByRole('button', { name: 'Close tab' }).click();

/** Closes the tab showing, saying yes to ending its shell. */
async function closeShell(page: Page): Promise<void> {
  await page.keyboard.press(windowKey('w'));
  await confirmClose(page);
}

/** Reopens by the key on macOS, where it has one, and from the menu of the tab named `on` elsewhere. */
async function reopen(page: Page, on: string): Promise<void> {
  if (process.platform === 'darwin') return page.keyboard.press('Meta+Shift+t');
  await tabNamed(page, on).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Reopen closed tab/ }).click();
}

const reopenItem = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find((each) => each.label === 'File')?.submenu?.items.find((each) => each.label === 'Reopen Closed Tab')?.enabled);

test('a closed tab opens again with its name and place: a shell as a new one in its folder, by Undo, ⌘⇧T or a menu', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await tile(window).dblclick();

    // Two shells, the first one named. Nothing closed yet, so its menu's row is dimmed.
    await window.keyboard.press(windowKey('t'));
    await expect.poll(async () => (await shells(window)).length).toBe(1);
    const first = (await shells(window))[0]!;
    await nameTab(window, first.id, 'api');
    await expect(tabNamed(window, 'api')).toHaveAttribute('data-active', 'true');
    await window.keyboard.press(windowKey('t'));
    await expect(tabs(window)).toHaveCount(3);
    const before = await names(window);
    const other = (await shells(window)).find((each) => each.id !== first.id)!;
    await tabNamed(window, 'api').click({ button: 'right' });
    await expect(window.getByRole('menuitem', { name: /^Reopen closed tab/ })).toBeDisabled();
    await window.keyboard.press('Escape');

    // Closed, the message says what Undo does; pressed, a new shell is where it was, under its name.
    await tabNamed(window, 'api').getByRole('tab').click();
    await closeShell(window);
    await expect(tabs(window)).toHaveCount(2);
    await expect(message(window)).toBeVisible();
    if (process.platform === 'darwin') await expect.poll(() => reopenItem(app)).toBe(true);
    await window.getByRole('button', { name: /^Undo/ }).click();
    await expect.poll(() => names(window)).toEqual(before);
    await expect(tabNamed(window, 'api')).toHaveAttribute('data-active', 'true');
    await expect(message(window)).toHaveCount(0);
    const again = (await shells(window)).filter((each) => each.id !== other.id);
    expect(again).toHaveLength(1);
    expect(again[0]!.id).not.toBe(first.id);
    expect(realpathSync(again[0]!.cwd)).toBe(realpathSync(first.cwd));

    // Closed again, the key brings it back, and takes the message with it.
    await closeShell(window);
    await expect(message(window)).toBeVisible();
    await reopen(window, 'Terminal');
    await expect.poll(() => names(window)).toEqual(before);
    await expect(message(window)).toHaveCount(0);

    // Closed from behind another tab, it still opens in front; from another tab's menu too. Then nothing is left to reopen.
    await tabs(window).last().getByRole('tab').click();
    await expect(tabNamed(window, 'api')).not.toHaveAttribute('data-active', 'true');
    await tabNamed(window, 'api').click({ button: 'right' });
    await window.getByRole('menuitem', { name: /^Close/ }).click();
    await confirmClose(window);
    await expect(tabs(window)).toHaveCount(2);
    await expect(tabs(window).last()).toHaveAttribute('data-active', 'true');
    await tabs(window).last().click({ button: 'right' });
    await window.getByRole('menuitem', { name: /^Reopen closed tab/ }).click();
    await expect.poll(() => names(window)).toEqual(before);
    await expect(tabNamed(window, 'api')).toHaveAttribute('data-active', 'true');
    if (process.platform === 'darwin') await expect.poll(() => reopenItem(app)).toBe(false);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
