import { expect, type Page } from '@playwright/test';
import { launch, liveSessions, minimiseWindow, openNeedsYou, sessionWindow, SHELL_ENV, shrinkWindow, windowKey } from './agent-helpers.ts';
import { test, placeWithTool, removeDataDir, tempDataDir } from './launch.ts';

const dockItem = (page: Page) => page.getByTestId('dock-item');
const shellTiles = (page: Page) => page.getByTestId('shell-tile');

test('a click on the board outside a session window minimises it, selecting what was clicked; its own menus and dialogs do not', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    // A second shell, loose at the board's bottom right, for the window to leave showing.
    const board = await window.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await placeWithTool(window, 'New shell', { x: board.width - 160, y: 200 });
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    await minimiseWindow(window);
    await placeWithTool(window, 'New shell', { x: board.width - 160, y: board.height - 200 });
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    const shown = (await sessionWindow(window).getAttribute('data-shell-id'))!;
    await shrinkWindow(window);
    await expect(shellTiles(window)).toHaveCount(2);

    // The board's controls have faded, but for the dock, which leads to the next window; their keys still work.
    const menu = window.getByTestId('board-menu');
    await expect(menu).toBeHidden();
    for (const control of [window.getByRole('toolbar', { name: 'Create' }), window.getByTestId('inbox-count'), window.getByTestId('master-button')]) await expect(control).toBeHidden();
    await expect(dockItem(window).first()).toBeVisible();
    await sessionWindow(window).locator('.session-window-head-fill').click();
    await window.keyboard.press(windowKey('k'));
    await expect(window.getByRole('combobox')).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(window.getByRole('combobox')).toHaveCount(0);
    await expect(sessionWindow(window)).toBeVisible();
    // The menu bar's Needs You opens too, though its pill has faded: closed, the focus goes back to the window.
    await window.getByTestId('session-terminal').click();
    await openNeedsYou(app);
    const needsYou = window.getByRole('dialog', { name: 'Needs you' });
    await expect(needsYou).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(needsYou).toHaveCount(0);
    await expect.poll(() => sessionWindow(window).evaluate((element) => element.contains(document.activeElement))).toBe(true);

    // Its ⋯'s menu and a dialog opened from it (Delete asks first while a command runs) are not outside.
    await window.getByTestId('session-terminal').click();
    await window.keyboard.type('sleep 30');
    await window.keyboard.press('Enter');
    await sessionWindow(window).locator('.session-window-head').getByRole('button', { name: 'More', exact: true }).click();
    await window.getByRole('menuitem', { name: 'Delete shell' }).click();
    const confirm = window.getByRole('alertdialog', { name: 'Delete shell?' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);
    await expect(sessionWindow(window)).toBeVisible();

    // A drag that starts inside the window and ends outside leaves it open; so does its own resize handle.
    const head = (await sessionWindow(window).locator('.session-window-head-fill').boundingBox())!;
    await window.mouse.move(head.x + 4, head.y + head.height / 2);
    await window.mouse.down();
    await window.mouse.move(board.width - 50, 60, { steps: 6 });
    await window.mouse.up();
    await expect(sessionWindow(window)).toBeVisible();

    // The empty board: the window is minimised, the session still live.
    const win = (await sessionWindow(window).boundingBox())!;
    await window.mouse.click(Math.min(board.width - 20, win.x + win.width + 20), 20);
    await expect(sessionWindow(window)).toBeHidden();
    await expect(menu).toBeVisible();
    await expect(dockItem(window).and(window.locator(`[data-shell-id="${shown}"]`))).toHaveCount(1);
    expect((await liveSessions(window)).length).toBeGreaterThan(0);

    // A tile outside: the window minimises and the tile is selected.
    await dockItem(window).and(window.locator(`[data-shell-id="${shown}"]`)).locator('.session-dock-open').click();
    await expect(sessionWindow(window)).toBeVisible();
    await window.locator(`[data-testid="shell-tile"]:not([data-shell-id="${shown}"])`).click();
    await expect(sessionWindow(window)).toBeHidden();
    await expect(window.locator('.react-flow__node.selected').getByTestId('shell-tile')).not.toHaveAttribute('data-shell-id', shown);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
