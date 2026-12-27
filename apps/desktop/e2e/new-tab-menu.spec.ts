import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, sessionWindow, spawnAgent, tile } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

const field = (page: Page) => page.getByRole('combobox', { name: 'Script, session, page or folder' });
const side = (page: Page) => page.getByTestId('new-tab-side');
const picked = (page: Page) => page.locator('.new-tab-menu .ui-menu-item[data-active="true"]');
const openMenu = async (page: Page) => {
  await sessionWindow(page).getByRole('button', { name: 'New tab' }).first().click();
  await expect(field(page)).toBeFocused();
};

test('the new tab menu is worked from its field: it finds a script by typing and opens it beside, lists it as run lately, steps in and out of its lists, and says when a folder is not there', async () => {
  const { dir, repo, env } = scratch('waiting');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { build: 'echo built', greet: 'echo hello' } }));
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'scripts']);
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await tile(window).dblclick();

    // New shell is picked as it opens; typing finds the script, and ⇧↵ runs it in a pane beside the chat.
    await openMenu(window);
    await expect(picked(window)).toContainText('New shell');
    await expect(window.getByRole('menuitem', { name: /^Run a script/ })).toContainText('2');
    await window.keyboard.type('gre');
    await expect(picked(window)).toHaveText('greet');
    await window.keyboard.press('Shift+Enter');
    await expect(field(window)).toHaveCount(0);
    await expect(sessionWindow(window).getByTestId('window-pane')).toHaveCount(2);

    // → opens a row's list at its side, inside the window, the script run last first; ← comes back to the row.
    await openMenu(window);
    const row = window.getByRole('menuitem', { name: /^Run a script/ });
    await window.keyboard.press('ArrowDown');
    await window.keyboard.press('ArrowDown');
    await expect(picked(window)).toContainText('Run a script');
    await window.keyboard.press('ArrowRight');
    await expect(side(window).getByText('Run lately')).toBeVisible();
    await expect(side(window).getByRole('menuitem')).toHaveText(['greet', 'build', 'greet']);
    const list = (await side(window).boundingBox())!;
    const card = (await window.locator('.new-tab-menu').boundingBox())!;
    expect(list.x >= card.x + card.width || list.x + list.width <= card.x).toBe(true);
    expect(list.x).toBeGreaterThanOrEqual(0);
    expect(list.x + list.width).toBeLessThanOrEqual(await window.evaluate(() => innerWidth));
    await window.keyboard.press('ArrowLeft');
    await expect(side(window)).toHaveCount(0);
    await expect(row).toHaveAttribute('data-active', 'true');

    // A folder that isn't there has no row. Esc clears the field, then closes the menu, leaving the window open.
    await window.keyboard.type(join(repo, 'nowhere'));
    await expect(window.getByText('There is no folder at this path.')).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(field(window)).toHaveValue('');
    await window.keyboard.press('Escape');
    await expect(field(window)).toHaveCount(0);
    await expect(sessionWindow(window)).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
