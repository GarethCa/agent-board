// The board menu's Boards section: a row per board, in the user's order, that switches to it, renames it from its ⋯,
// mutes it and drags to a new place; ⌘1–9 show the nth board, and a double-click on the island's name renames the board
// shown. What it changes is the daemon's, so it is all still there after a restart. A new board opens on its settings,
// whose default repo new agents with no zone start in, tagged as the board's; set to None, they ask. Pause board…
// asks first, and a paused board's bar resumes it.
import { rmSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import type { Board } from '@agent-board/daemon/protocol';
import { withDaemon } from './board-helpers.ts';
import { launch, SHELL_ENV } from './agent-helpers.ts';
import { test, pickFolderNext, placeWithTool, removeDataDir, stopDaemon, tempDataDir } from './launch.ts';
import { scratch } from './scratch.ts';

/** The island's board button, named after the board shown. */
const boardButton = (window: Page, name: string) => window.getByTestId('board-menu').getByRole('button', { name: `Board: ${name}` });

/** The Boards section's rows. */
const rows = (window: Page) => window.getByTestId('board-row');

/** The row of the board named `name`. */
const row = (window: Page, name: string) => rows(window).filter({ has: window.locator('.board-menu-board-open', { hasText: name }) });

/** The boards' names as the section lists them. */
const listed = (window: Page) => rows(window).locator('.board-menu-board-name').allInnerTexts();

async function openMenu(window: Page, shown: string) {
  await boardButton(window, shown).click();
  await expect(window.getByTestId('board-menu-boards')).toBeVisible();
}

async function rowMenu(window: Page, name: string, item: string) {
  await row(window, name).hover();
  await window.getByRole('button', { name: `More for ${name}` }).click();
  await window.getByRole('menuitem', { name: item }).click();
}

test('the Boards section switches, renames, mutes and reorders boards, ⌘1–9 show them, and all of it survives a restart', async () => {
  const dataDir = tempDataDir();
  let { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await expect(boardButton(window, 'My board')).toBeVisible();
    await withDaemon(dataDir, async (client) => {
      await client.call('boards.create', { name: 'Side' });
      await client.call('boards.create', { name: 'Third' });
    });

    // Listed in order, the board shown ticked and marked as the current page.
    await openMenu(window, 'My board');
    await expect.poll(() => listed(window)).toEqual(['My board', 'Side', 'Third']);
    await expect(row(window, 'My board')).toHaveAttribute('data-current', 'true');
    await expect(row(window, 'My board').locator('.board-menu-board-open')).toHaveAttribute('aria-current', 'page');

    // A row shows its board, and the menu closes.
    await row(window, 'Side').locator('.board-menu-board-open').click();
    await expect(boardButton(window, 'Side')).toBeVisible();
    await expect(window.getByTestId('board-menu-boards')).toBeHidden();

    // Rename from the ⋯, in place.
    await openMenu(window, 'Side');
    await rowMenu(window, 'Side', 'Rename');
    const name = window.getByRole('textbox', { name: 'Board name' });
    await name.fill('Side work');
    await name.press('Enter');
    await expect(row(window, 'Side work')).toBeVisible();
    await expect(boardButton(window, 'Side work')).toBeVisible();

    // Mute from the ⋯: the row says so, and its menu offers Unmute.
    await rowMenu(window, 'Third', 'Mute');
    await expect(row(window, 'Third')).toHaveAttribute('data-muted', 'true');
    await expect(row(window, 'Third').getByLabel('Muted')).toBeVisible();

    // Dragged onto the first row, Third goes first.
    await row(window, 'Third').dragTo(row(window, 'My board'));
    await expect.poll(() => listed(window)).toEqual(['Third', 'My board', 'Side work']);
    await window.keyboard.press('Escape');

    // ⌘1 (Ctrl+1 off macOS) shows the first board in that order, ⌘3 the third.
    await window.locator('.board').click({ position: { x: 400, y: 400 } });
    await window.keyboard.press('ControlOrMeta+1');
    await expect(boardButton(window, 'Third')).toBeVisible();
    await window.keyboard.press('ControlOrMeta+3');
    await expect(boardButton(window, 'Side work')).toBeVisible();

    // A double-click on the island's name renames the board shown, there.
    await boardButton(window, 'Side work').dblclick();
    const island = window.getByTestId('board-menu').getByRole('textbox', { name: 'Board name' });
    await island.fill('Side');
    await island.press('Enter');
    await expect(boardButton(window, 'Side')).toBeVisible();

    // Restarted: the names, the order and the mute are the daemon's, and the app opens on the board last shown.
    await app.close();
    await stopDaemon(dataDir);
    ({ app, window } = await launch(dataDir, SHELL_ENV));
    await expect(boardButton(window, 'Side')).toBeVisible();
    await openMenu(window, 'Side');
    await expect.poll(() => listed(window)).toEqual(['Third', 'My board', 'Side']);
    await expect(row(window, 'Third')).toHaveAttribute('data-muted', 'true');
    const saved = await withDaemon(dataDir, (client) => client.call('boards.list') as Promise<Board[]>);
    expect([...saved].sort((a, b) => a.position - b.position).map((board) => [board.name, board.muted])).toEqual([
      ['Third', true],
      ['My board', false],
      ['Side', false],
    ]);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("Pause board… asks first, pauses the board with its bar and the row's Paused tag, and the bar's Resume runs it again", async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await expect(boardButton(window, 'My board')).toBeVisible();
    await openMenu(window, 'My board');
    await rowMenu(window, 'My board', 'Pause board…');

    // The confirm counts what it pauses: nothing is awake on an empty board.
    const confirm = window.getByRole('dialog', { name: 'Pause board' });
    await expect(confirm).toContainText('Pause My board?');
    await expect(confirm.getByTestId('pause-board-agents')).toHaveText('No agent is awake on it.');
    await confirm.getByRole('button', { name: 'Pause board' }).click();
    await expect(confirm).toBeHidden();

    const bar = window.getByTestId('paused-bar');
    await expect(bar).toContainText('Board paused');
    await openMenu(window, 'My board');
    await expect(row(window, 'My board')).toHaveAttribute('data-paused', 'true');
    await expect(row(window, 'My board')).toContainText('Paused');
    await window.keyboard.press('Escape');

    await bar.getByRole('button', { name: 'Resume' }).click();
    await expect(bar).toBeHidden();
    const [saved] = await withDaemon(dataDir, (client) => client.call('boards.list') as Promise<Board[]>);
    expect(saved!.pausedAt).toBeNull();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("New board opens its settings; the default repo saved there starts New agent with no zone, tagged the board's, and None clears it", async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  const sheet = window.getByRole('dialog', { name: 'Board settings' });
  const newAgent = window.getByRole('dialog', { name: 'New agent' });
  const chip = window.getByTestId('board-menu').locator('.board-menu-repo');
  try {
    // New board makes a board, shows it and opens its settings.
    await openMenu(window, 'My board');
    await window.getByRole('button', { name: 'New board…' }).click();
    // The sheet is modal, so the island behind it is out of reach until it closes: its name is checked after Save.
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('board-settings-name')).toHaveValue('New board');
    await expect(sheet.getByTestId('board-settings-repo')).toHaveText('None');

    // Named and given a repo there, the island shows the repo as a chip.
    await sheet.getByTestId('board-settings-name').fill('Checkout');
    await pickFolderNext(app, repo);
    await sheet.getByRole('button', { name: 'Choose…' }).click();
    await expect(sheet.getByTestId('board-settings-folder')).toHaveText('Whole repo');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toBeHidden();
    await expect(boardButton(window, 'Checkout')).toBeVisible();
    await expect(chip).toHaveText('monorepo');

    // New agent on bare board starts in the board's repo, tagged so.
    await placeWithTool(window, 'New agent');
    const field = newAgent.getByRole('group', { name: 'Repo' });
    await expect(field).toContainText('monorepo');
    await expect(field).toContainText('board default');
    await newAgent.getByRole('button', { name: 'Cancel' }).click();
    await expect(newAgent).toHaveCount(0);

    // Board settings… from the row's ⋯: × sets the repo to None, and the chip goes.
    await openMenu(window, 'Checkout');
    await rowMenu(window, 'Checkout', 'Board settings…');
    await sheet.getByRole('button', { name: 'No default repo' }).click();
    await expect(sheet.getByTestId('board-settings-repo')).toHaveText('None');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toBeHidden();
    await expect(chip).toHaveCount(0);
    const saved = await withDaemon(dataDir, (client) => client.call('boards.list') as Promise<Board[]>);
    expect(saved.find((board) => board.name === 'Checkout')).toMatchObject({ defaultRepo: null, defaultFolder: null });

    // With no default, New agent asks: nothing is tagged the board's.
    await placeWithTool(window, 'New agent');
    await expect(newAgent.getByRole('group', { name: 'Repo' })).toBeVisible();
    await expect(newAgent.getByRole('group', { name: 'Repo' })).not.toContainText('board default');
    await newAgent.getByRole('button', { name: 'Cancel' }).click();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
