// Delete… in a board's ⋯: a board with a shell on it asks what becomes of it, and Move them to <board> takes everything
// to the board used last, still running, then deletes it and shows that board; a board with only notes goes at once,
// and the toast's Undo puts it back with its notes. The only board's Delete… is greyed.
import { expect, type Page } from '@playwright/test';
import type { Board, BoardItem, Shell } from '@agent-board/daemon/protocol';
import { withDaemon } from './board-helpers.ts';
import { launch, SHELL_ENV } from './agent-helpers.ts';
import { test, removeDataDir, tempDataDir } from './launch.ts';

const boardButton = (window: Page, name: string) => window.getByTestId('board-menu').getByRole('button', { name: `Board: ${name}` });
const rows = (window: Page) => window.getByTestId('board-row');
const row = (window: Page, name: string) => rows(window).filter({ has: window.locator('.board-menu-board-open', { hasText: name }) });
const listed = (window: Page) => rows(window).locator('.board-menu-board-name').allInnerTexts();
const toast = (window: Page) => window.getByRole('list', { name: 'Notifications' }).getByRole('listitem').last();
const confirm = (window: Page) => window.getByTestId('delete-board');

async function openMenu(window: Page, shown: string) {
  await boardButton(window, shown).click();
  await expect(window.getByTestId('board-menu-boards')).toBeVisible();
}

async function deleteFromMenu(window: Page, shown: string, name: string) {
  await openMenu(window, shown);
  await row(window, name).hover();
  await window.getByRole('button', { name: `More for ${name}` }).click();
  await window.getByRole('menuitem', { name: 'Delete…' }).click();
  await expect(confirm(window)).toBeVisible();
}

const sticky = (text: string, boardId: string, x: number) => ({ kind: 'sticky' as const, zoneId: null, boardId, x, y: 200, width: 160, height: 160, data: { text, color: '#fff3a3' } });

test('Delete… moves a board’s shell to the board used last, or deletes a board of notes with Undo; the only board can’t go', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await expect(boardButton(window, 'My board')).toBeVisible();
    const seeded = await withDaemon(dataDir, async (client) => {
      const [mine] = (await client.call('boards.list')) as Board[];
      const side = await client.call('boards.create', { name: 'Side' });
      const third = await client.call('boards.create', { name: 'Third' });
      const zone = await client.call('zone.addUnbound', { name: 'Web', x: 80, y: 120, width: 560, height: 420, boardId: side.id });
      const shell = await client.call('shell.create', { zoneId: zone.id });
      for (const [index, text] of ['A', 'B'].entries()) await client.call('item.create', sticky(text, third.id, 200 + index * 240));
      return { mine: mine!, side, third, shell };
    });
    const shells = () => withDaemon(dataDir, (client) => client.call('shell.list')) as Promise<Shell[]>;
    const notesOn = async (boardId: string) => ((await withDaemon(dataDir, (client) => client.call('item.list'))) as BoardItem[]).filter((item) => item.boardId === boardId).length;

    // Shown, Side is deleted from its own row: it has a shell, so the confirm asks, the board used last picked.
    await openMenu(window, 'My board');
    await row(window, 'Side').locator('.board-menu-board-open').click();
    await expect(boardButton(window, 'Side')).toBeVisible();
    await deleteFromMenu(window, 'Side', 'Side');
    await expect(confirm(window)).toContainText('Delete Side?');
    await expect(confirm(window).getByTestId('delete-board-contents')).toHaveText('It has 1 shell and 1 zone.');
    await expect(confirm(window).getByTestId('delete-board-to')).toHaveValue(seeded.mine.id);
    await expect(confirm(window).getByRole('button', { name: 'Close them and delete' })).toBeVisible();
    await window.screenshot({ path: test.info().outputPath('delete-asks.png') });

    // Move takes the zone and its shell, still running, then the board goes and the app shows where they went.
    await confirm(window).getByRole('button', { name: 'Move them to My board' }).click();
    await expect(confirm(window)).toBeHidden();
    await expect(toast(window)).toContainText('Moved everything to My board and deleted Side');
    await expect(boardButton(window, 'My board')).toBeVisible();
    await expect.poll(async () => (await shells()).map((shell) => [shell.id, shell.boardId, shell.endedPanes.length])).toEqual([[seeded.shell.id, seeded.mine.id, 0]]);
    await openMenu(window, 'My board');
    await expect.poll(() => listed(window)).toEqual(['My board', 'Third']);
    await window.keyboard.press('Escape');

    // Third holds only notes: a plain confirm, deleted at once, and Undo puts it back with them.
    await deleteFromMenu(window, 'My board', 'Third');
    await expect(confirm(window).getByTestId('delete-board-contents')).toHaveText('No live agents. Its 2 notes go too.');
    await confirm(window).getByRole('button', { name: 'Delete board' }).click();
    await expect(toast(window)).toContainText('Deleted Third');
    await toast(window).getByRole('button', { name: 'Undo' }).click();
    await expect(toast(window)).toContainText('Put back Third');
    await openMenu(window, 'My board');
    await expect.poll(() => listed(window)).toEqual(['My board', 'Third']);
    await window.keyboard.press('Escape');
    expect(await notesOn(seeded.third.id)).toBe(2);

    // Deleted again, My board is the only one, and its Delete… is greyed.
    await deleteFromMenu(window, 'My board', 'Third');
    await confirm(window).getByRole('button', { name: 'Delete board' }).click();
    await expect(toast(window)).toContainText('Deleted Third');
    await openMenu(window, 'My board');
    await expect.poll(() => listed(window)).toEqual(['My board']);
    await row(window, 'My board').hover();
    await window.getByRole('button', { name: 'More for My board' }).click();
    await expect(window.getByRole('menuitem', { name: 'Delete…' })).toBeDisabled();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
