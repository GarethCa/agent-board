// The Boards home: ⌘⇧B, All boards and the app's mark open every board as a card, with a small map of its zones; the
// search narrows the cards and ↵ shows the first; Esc clears the search, then closes; a card shows its board, and so does
// ⌘1–9; a right-click has the board's own menu, whose Rename Esc cancels; a card dragged onto another reorders the boards.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import type { Board } from '@agent-board/daemon/protocol';
import { withDaemon } from './board-helpers.ts';
import { launch, SHELL_ENV } from './agent-helpers.ts';
import { test, removeDataDir, tempDataDir } from './launch.ts';

const boardButton = (window: Page, name: string) => window.getByTestId('board-menu').getByRole('button', { name: `Board: ${name}` });
const home = (window: Page) => window.getByTestId('boards-home');
const card = (window: Page, name: string) => window.getByTestId('boards-home-card').filter({ has: window.locator('.boards-home-name', { hasText: name }) });
const search = (window: Page) => home(window).getByRole('searchbox', { name: 'Find a board' });
const cards = (window: Page) => window.getByTestId('boards-home-card').locator('.boards-home-name').allInnerTexts();

test('the Boards home opens from ⌘⇧B, All boards and the mark, finds, shows, mutes, renames and reorders boards, and Esc closes it', async () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'ab-e2e-boards-home-')));
  const repo = join(scratch, 'payments');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '--quiet', repo]);
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await expect(boardButton(window, 'My board')).toBeVisible();
    await withDaemon(dataDir, async (client) => {
      const side = (await client.call('boards.create', { name: 'Payments' })) as Board;
      await client.call('boards.create', { name: 'Docs' });
      await client.call('zone.add', { path: repo, x: 0, y: 0, trustsFolder: true, boardId: side.id });
    });

    // ⌘⇧B opens it: a card per board in order, the one shown ringed, Payments' map with its zone.
    await window.locator('.board').click({ position: { x: 400, y: 400 } });
    await window.keyboard.press('ControlOrMeta+Shift+B');
    await expect(home(window)).toBeVisible();
    await expect.poll(() => cards(window)).toEqual(['My board', 'Payments', 'Docs']);
    await expect(card(window, 'My board')).toHaveAttribute('data-current', 'true');
    await expect(card(window, 'Payments').locator('.boards-home-map-zone')).toHaveCount(1);
    await expect(card(window, 'Payments').locator('.boards-home-tally')).toHaveText('1 zone · 0 running');
    await expect(card(window, 'Docs').locator('.boards-home-tally')).toHaveText('Empty board');

    // The search has the focus: it narrows the cards. Esc clears it and the home stays; Esc again closes it.
    await window.keyboard.type('pay');
    await expect.poll(() => cards(window)).toEqual(['Payments']);
    await window.keyboard.press('Escape');
    await expect(search(window)).toHaveValue('');
    await expect.poll(() => cards(window)).toEqual(['My board', 'Payments', 'Docs']);
    await expect(home(window)).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(home(window)).toBeHidden();

    // ↵ in the search shows the first card's board; the home closes.
    await window.keyboard.press('ControlOrMeta+Shift+B');
    await window.keyboard.type('pay');
    await expect.poll(() => cards(window)).toEqual(['Payments']);
    await window.keyboard.press('Enter');
    await expect(home(window)).toBeHidden();
    await expect(boardButton(window, 'Payments')).toBeVisible();

    // The app's mark opens it; a right-click on a card has the board's menu, whose Mute greys its count.
    await window.getByRole('button', { name: 'All boards', exact: true }).click();
    await expect(home(window)).toBeVisible();
    await card(window, 'Docs').click({ button: 'right' });
    await window.getByRole('menuitem', { name: 'Mute' }).click();
    await expect(card(window, 'Docs')).toHaveAttribute('data-muted', 'true');
    await expect(card(window, 'Docs').locator('.boards-home-tally')).toHaveText('Muted · Empty board');

    // Esc in a card's rename cancels the rename, and the home stays open.
    await card(window, 'Docs').click({ button: 'right' });
    await window.getByRole('menuitem', { name: 'Rename' }).click();
    const field = home(window).getByTestId('rename-field');
    await expect(field).toBeFocused();
    await field.fill('Not kept');
    await field.press('Escape');
    await expect(field).toBeHidden();
    await expect(home(window)).toBeVisible();
    await expect.poll(() => cards(window)).toEqual(['My board', 'Payments', 'Docs']);

    // Dragged onto the first card, Docs goes first; ⌘⇧B closes the home, the focus in its search all the same.
    await card(window, 'Docs').dragTo(card(window, 'My board'));
    await expect.poll(() => cards(window)).toEqual(['Docs', 'My board', 'Payments']);
    await window.keyboard.press('ControlOrMeta+Shift+B');
    await expect(home(window)).toBeHidden();

    // ⌘2 in the home, from its search, shows the second board.
    await window.keyboard.press('ControlOrMeta+Shift+B');
    await expect(search(window)).toBeFocused();
    await window.keyboard.press('ControlOrMeta+2');
    await expect(home(window)).toBeHidden();
    await expect(boardButton(window, 'My board')).toBeVisible();

    // All boards in the board menu opens it; a click on a card shows that board.
    await boardButton(window, 'My board').click();
    await window.getByTestId('board-menu-boards').getByRole('button', { name: 'All boards…' }).click();
    await expect(home(window)).toBeVisible();
    await card(window, 'Payments').locator('.boards-home-open').click();
    await expect(home(window)).toBeHidden();
    await expect(boardButton(window, 'Payments')).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(scratch, { recursive: true, force: true });
  }
});
