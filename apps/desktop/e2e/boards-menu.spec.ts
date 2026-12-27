// The board menu's Boards section: a row per board, in the user's order, that switches to it, renames it from its ⋯,
// mutes it and drags to a new place; ⌘1–9 show the nth board, and a double-click on the island's name renames the board
// shown. What it changes is the daemon's, so it is all still there after a restart. New board asks for a name first, and
// a board's default repo is where new agents with no zone start, tagged as the board's; set to None, they ask. Pause board…
// asks first, and a paused board's bar resumes it.
import { rmSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import type { Board } from '@agent-board/daemon/protocol';
import { withDaemon } from './board-helpers.ts';
import { launch, SHELL_ENV, windowKey } from './agent-helpers.ts';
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

test("tabbing through the board menu brings each row clear of the fade at its scrolling part's edges", async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await withDaemon(dataDir, async (client) => {
      for (let n = 1; n <= 12; n++) await client.call('boards.create', { name: `Board ${n}` });
    });
    await window.setViewportSize({ width: 1100, height: 520 });
    await openMenu(window, 'My board');
    await expect(rows(window)).toHaveCount(13);
    const sections = window.locator('.board-menu-sections');
    expect(await sections.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    /** How far the focused control in the scrolling part reaches into a fade that is drawn, in px; null once focus has left it. */
    const faded = () =>
      sections.evaluate((el) => {
        const focused = document.activeElement;
        if (focused === null || focused === el || !el.contains(focused)) return null;
        const [box, row] = [el.getBoundingClientRect(), focused.getBoundingClientRect()];
        const fade = Number.parseFloat(getComputedStyle(el).scrollPaddingBottom);
        const drawn = (el as HTMLElement).dataset.fade ?? '';
        const above = drawn === 'top' || drawn === 'both' ? box.top + fade - row.top : 0;
        const below = drawn === 'bottom' || drawn === 'both' ? row.bottom - (box.bottom - fade) : 0;
        return Math.round(Math.max(0, above, below));
      });
    expect(await sections.evaluate((el) => Number.parseFloat(getComputedStyle(el).scrollPaddingBottom))).toBeGreaterThan(0);

    await window.getByTestId('board-menu-boards').getByRole('button').first().focus();
    for (const key of ['Tab', 'Shift+Tab']) {
      let stops = 0;
      for (; stops < 80; stops++) {
        await window.keyboard.press(key);
        if ((await faded()) === null) break;
        await expect.poll(faded).toBe(0);
      }
      expect(stops).toBeGreaterThan(12);
      // Back in at the last row, to go up through them.
      if (key === 'Tab') await sections.getByRole('button').last().focus();
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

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

test("Pause board… asks first, pauses the board with its bar, the row's Paused tag and the top bar's pill; the bar's Resume, ⌘K and the Boards home card pause and resume it too", async () => {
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
    const pill = window.getByTestId('board-menu').getByTestId('board-paused-pill');
    await expect(bar).toContainText('Board paused');
    await expect(pill).toHaveText('Paused');
    await openMenu(window, 'My board');
    await expect(row(window, 'My board')).toHaveAttribute('data-paused', 'true');
    await expect(row(window, 'My board')).toContainText('Paused');
    await window.keyboard.press('Escape');

    await bar.getByRole('button', { name: 'Resume' }).click();
    await expect(bar).toBeHidden();
    await expect(pill).toHaveCount(0);
    const [saved] = await withDaemon(dataDir, (client) => client.call('boards.list') as Promise<Board[]>);
    expect(saved!.pausedAt).toBeNull();

    // ⌘K's Pause board… asks first too.
    await window.keyboard.press(windowKey('k'));
    const switcher = window.getByTestId('spotlight');
    await switcher.getByRole('combobox').fill('pause');
    await switcher.getByTestId('spotlight-row').filter({ hasText: 'Pause board…' }).click();
    await confirm.getByRole('button', { name: 'Pause board' }).click();
    await expect(pill).toBeVisible();

    // The Boards home's card resumes it, with no confirm. ⌘⇧B opens the home, as the top row may fold its mark away.
    await window.keyboard.press('ControlOrMeta+Shift+B');
    await window.getByRole('button', { name: 'Resume My board' }).click();
    await expect(pill).toHaveCount(0);
    await expect(bar).toBeHidden();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("New board asks for a name first and Esc makes nothing; the default repo set in its settings starts New agent with no zone, tagged the board's, and None clears it", async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  const make = window.getByRole('dialog', { name: 'New board' });
  const sheet = window.getByRole('dialog', { name: 'Board settings' });
  const newAgent = window.getByRole('dialog', { name: 'New agent' });
  const chip = window.getByTestId('board-menu').locator('.board-menu-repo');
  try {
    // New board asks first: with no name there is nothing to make, and Esc makes no board.
    await openMenu(window, 'My board');
    await window.getByRole('button', { name: 'New board…' }).click();
    await expect(make).toBeVisible();
    await expect(make.getByTestId('new-board-repo')).toHaveText('None');
    await expect(make.getByRole('button', { name: 'Make board' })).toBeDisabled();
    await window.keyboard.press('Escape');
    await expect(make).toHaveCount(0);
    expect(await withDaemon(dataDir, (client) => client.call('boards.list') as Promise<Board[]>)).toHaveLength(1);

    // Named, with no repo and nothing to start, it makes the board and shows it.
    await openMenu(window, 'My board');
    await window.getByRole('button', { name: 'New board…' }).click();
    await make.getByTestId('new-board-name').fill('Checkout');
    await make.getByRole('button', { name: 'Make board' }).click();
    await expect(make).toHaveCount(0);
    await expect(boardButton(window, 'Checkout')).toBeVisible();
    await expect(chip).toHaveCount(0);

    // Given a repo in its settings, the island shows the repo as a chip.
    await openMenu(window, 'Checkout');
    await rowMenu(window, 'Checkout', 'Board settings…');
    await pickFolderNext(app, repo);
    await sheet.getByRole('button', { name: 'Choose…' }).click();
    await expect(sheet.getByTestId('board-settings-folder')).toHaveText('Whole repo');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toBeHidden();
    await expect(chip).toHaveText('monorepo');

    // New agent on bare board starts in the board's repo, tagged so.
    await placeWithTool(window, 'New agent');
    const field = newAgent.getByRole('button', { name: /^Repo:/ });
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
    await expect(newAgent.getByRole('button', { name: /^Repo:/ })).toBeVisible();
    await expect(newAgent.getByRole('button', { name: /^Repo:/ })).not.toContainText('board default');
    await newAgent.getByRole('button', { name: 'Cancel' }).click();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('New board from a repo makes the board with a zone for the repo and switches to it; the board it left keeps its own', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  const make = window.getByRole('dialog', { name: 'New board' });
  try {
    await openMenu(window, 'My board');
    await window.getByRole('button', { name: 'New board…' }).click();
    // The repo picked names the board until a name is typed.
    await pickFolderNext(app, repo);
    await make.getByTestId('new-board-repo').click();
    await window.getByRole('menuitem', { name: /Browse/ }).click();
    await expect(make.getByTestId('new-board-name')).toHaveValue('monorepo');
    await make.getByRole('button', { name: 'Make board' }).click();
    await expect(make).toHaveCount(0);
    await expect(boardButton(window, 'monorepo')).toBeVisible();

    const { boards, zones } = await withDaemon(dataDir, async (client) => ({
      boards: (await client.call('boards.list')) as Board[],
      zones: (await client.call('zone.list')) as { boardId: string; name: string }[],
    }));
    const made = boards.find((board) => board.name === 'monorepo')!;
    expect(boards.at(-1)?.id).toBe(made.id);
    expect(made.defaultRepo).not.toBeNull();
    expect(zones.filter((zone) => zone.boardId === made.id)).toHaveLength(1);
    await expect(window.locator('.react-flow__node-zone')).toHaveCount(1);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("New board from a crew prefab, with no repo, makes a zone for the crew and opens the prefab's prompt box in it", async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  const make = window.getByRole('dialog', { name: 'New board' });
  const prompt = window.getByTestId('crew-prompt');
  try {
    await openMenu(window, 'My board');
    await window.getByRole('button', { name: 'New board…' }).click();
    await make.getByTestId('new-board-name').fill('Triage');
    await make.getByRole('button', { name: 'A crew prefab' }).click();
    await make.getByTestId('new-board-prefab').selectOption('Implementer + reviewer');
    await make.getByRole('button', { name: 'Make board' }).click();
    await expect(make).toHaveCount(0);

    // The prompt box opens in the new board's zone, ready for the crew's prompt: nothing asks for a zone first.
    // (It is modal, so the board menu behind it is out of reach until it closes.)
    await expect(prompt.getByRole('heading', { name: 'Implementer + reviewer in Triage' })).toBeVisible();
    await expect(prompt.getByRole('button', { name: 'Add a zone' })).toHaveCount(0);
    await expect(prompt.getByRole('textbox', { name: 'Prompt' })).toBeEnabled();
    const zones = await withDaemon(dataDir, (client) => client.call('zone.list') as Promise<{ boardId: string; name: string }[]>);
    const boards = await withDaemon(dataDir, (client) => client.call('boards.list') as Promise<Board[]>);
    expect(zones.filter((zone) => zone.boardId === boards.find((board) => board.name === 'Triage')?.id).map((zone) => zone.name)).toEqual(['Triage']);
    await prompt.getByRole('button', { name: 'Cancel' }).click();
    await expect(boardButton(window, 'Triage')).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
