// ⌘K across boards: it finds a session on another board, with that board's chip, and ↵ switches there and lands on it;
// it finds the boards themselves by name, and b: lists only them.
import { expect, type Page } from '@playwright/test';
import type { Board, Zone } from '@agent-board/daemon/protocol';
import { withDaemon } from './board-helpers.ts';
import { launch, SHELL_ENV, windowKey, zoneNamed } from './agent-helpers.ts';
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

test('⌘K finds a shell on another board, switches there and lands on it, and switches board by name', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await expect(boardButton(window, 'My board')).toBeVisible();
    const sideZone = await withDaemon(dataDir, async (client) => {
      const [mine] = (await client.call('boards.list')) as Board[];
      const side = await client.call('boards.create', { name: 'Side' });
      await client.call('zone.addUnbound', { name: 'Main zone', x: 0, y: 0, boardId: mine!.id });
      return (await client.call('zone.addUnbound', { name: 'Side zone', x: 0, y: 0, boardId: side.id })) as Zone;
    });
    await shellIn(window, 'Side terminal', sideZone.id);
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
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});
