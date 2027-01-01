// ⌘K across boards: it finds a session on another board, with that board's chip, and ↵ switches there and shows it, ⇧↵ opens it;
// it finds the boards themselves by name, and b: lists only them.
import { expect, type Page } from '@playwright/test';
import type { Board, Zone } from '@agent-board/daemon/protocol';
import { withDaemon } from './board-helpers.ts';
import { clickPopOut, launch, sessionWindow, SHELL_ENV, windowKey, zoneNamed } from './agent-helpers.ts';
import { test, removeDataDir, tempDataDir } from './launch.ts';

const spotlight = (page: Page) => page.getByRole('dialog', { name: 'Jump to a session, zone or setting' });
const rows = (page: Page) => spotlight(page).getByTestId('spotlight-row');
/** The island's board button, named after the board shown. */
const boardButton = (window: Page, name: string) => window.getByTestId('board-menu').getByRole('button', { name: `Board: ${name}` });

/** Makes a shell tile named `name` in zone `zoneId`, which may be on another board, with the app's API. */
async function shellIn(page: Page, name: string, zoneId: string): Promise<void> {
  await page.evaluate(
    async ({ name, zoneId }) => {
      const shell = await window.agentBoard.shells.create({ zoneId, position: { x: 40, y: 60 } });
      await window.agentBoard.shells.setName(shell.id, name);
    },
    { name, zoneId },
  );
}

test('⌘K finds a shell on another board, switches there and shows it with ↵ or opens it with ⇧↵, the other way round from a session window, and switches board by name', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await expect(boardButton(window, 'My board')).toBeVisible();
    const { mainZone, sideZone } = await withDaemon(dataDir, async (client) => {
      const [mine] = (await client.call('boards.list')) as Board[];
      const side = await client.call('boards.create', { name: 'Side' });
      return {
        mainZone: (await client.call('zone.addUnbound', { name: 'Main zone', x: 0, y: 0, boardId: mine!.id })) as Zone,
        sideZone: (await client.call('zone.addUnbound', { name: 'Side zone', x: 0, y: 0, boardId: side.id })) as Zone,
      };
    });
    await shellIn(window, 'Side terminal', sideZone.id);
    await shellIn(window, 'Main terminal', mainZone.id);
    await expect(zoneNamed(window, 'Main zone')).toBeVisible();

    // The shell on Side is found from My board, with Side's chip, and ↵ switches to Side and selects it there.
    await window.locator('.react-flow__pane').click({ position: { x: 40, y: 200 } });
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('side term');
    const found = rows(window).filter({ hasText: 'Side terminal' });
    await expect(found.getByTestId('spotlight-board-chip')).toHaveText('Side');
    await window.keyboard.press('Enter');
    await expect(boardButton(window, 'Side')).toBeVisible();
    await expect(window.locator('.react-flow__node.selected').getByTestId('shell-tile')).toContainText('Side terminal');
    await expect(sessionWindow(window)).toHaveCount(0);

    // b: lists only the boards, the one shown too; a board's name switches to it.
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('b:');
    await expect(rows(window)).toHaveText([/My board.*Switch board/, /Side.*This board/]);
    await window.keyboard.press('Escape');
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('my bo');
    const boardRow = rows(window).filter({ hasText: 'My board' });
    await expect(boardRow).toHaveAttribute('data-kind', 'board');
    await window.keyboard.press('Enter');
    await expect(boardButton(window, 'My board')).toBeVisible();
    await expect(zoneNamed(window, 'Main zone')).toBeVisible();

    // ⇧↵ on the board opens the shell on the other board; from its window, ↵ opens the one picked there, and ⇧↵ shows its tile.
    const pick = async (typed: string, name: string, key: string) => {
      await window.keyboard.press(windowKey('k'));
      await window.keyboard.type(typed);
      await expect(rows(window).first()).toContainText(name);
      await window.keyboard.press(key);
    };
    const opened = async (board: string, name: string) => {
      await expect(boardButton(window, board)).toBeVisible();
      await expect(sessionWindow(window).getByRole('heading')).toHaveText(name);
    };
    await pick('side term', 'Side terminal', 'Shift+Enter');
    await opened('Side', 'Side terminal');
    await pick('main term', 'Main terminal', 'Enter');
    await opened('My board', 'Main terminal');
    await pick('side term', 'Side terminal', 'Shift+Enter');
    await expect(boardButton(window, 'Side')).toBeVisible();
    await expect(window.locator('.react-flow__node.selected').getByTestId('shell-tile')).toContainText('Side terminal');
    await expect(sessionWindow(window)).toHaveCount(0);

    // From a window of its own, ⇧↵ shows a tile of another board than the one shown, the Boards home over it closed.
    await pick('main term', 'Main terminal', 'Shift+Enter');
    await opened('My board', 'Main terminal');
    const [popped] = await Promise.all([app.waitForEvent('window'), clickPopOut(sessionWindow(window))]);
    await expect(popped.getByTestId('session-window').getByRole('heading')).toHaveText('Main terminal');
    await window.getByTestId('board-menu').getByRole('button', { name: 'All boards' }).click();
    await expect(window.getByTestId('boards-home')).toHaveCount(1);
    await popped.keyboard.press(windowKey('k'));
    await popped.keyboard.type('side term');
    await expect(rows(popped).first()).toContainText('Side terminal');
    await popped.keyboard.press('Shift+Enter');
    await expect(boardButton(window, 'Side')).toBeVisible();
    await expect(window.getByTestId('boards-home')).toHaveCount(0);
    await expect(window.locator('.react-flow__node.selected').getByTestId('shell-tile')).toContainText('Side terminal');
    await expect(popped.getByTestId('session-window').getByRole('heading')).toHaveText('Main terminal');

    // ↵ shows it in this window, and the board behind goes to its board, at its tile.
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('my bo');
    await expect(rows(window).filter({ hasText: 'My board' })).toHaveAttribute('data-kind', 'board');
    await window.keyboard.press('Enter');
    await expect(boardButton(window, 'My board')).toBeVisible();
    await popped.keyboard.press(windowKey('k'));
    await popped.keyboard.type('side term');
    await expect(rows(popped).first()).toContainText('Side terminal');
    await popped.keyboard.press('Enter');
    await expect(popped.getByTestId('session-window').getByRole('heading')).toHaveText('Side terminal');
    await expect(boardButton(window, 'Side')).toBeVisible();
    await expect(window.locator('.react-flow__node.selected').getByTestId('shell-tile')).toContainText('Side terminal');
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});
