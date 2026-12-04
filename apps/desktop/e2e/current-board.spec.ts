// The board you're on: the window shows one board at a time, named in the board menu's island, switches when a board
// is opened (by RPC here, as the CLI and agents do), keeps each board's camera, and opens on the board last used.
import { expect, type Page } from '@playwright/test';
import type { Board } from '@agent-board/daemon/protocol';
import { withDaemon } from './board-helpers.ts';
import { launch, SHELL_ENV, zoneNamed } from './agent-helpers.ts';
import { test, removeDataDir, stopDaemon, tempDataDir } from './launch.ts';

/** The island's board button, named after the board shown. */
const boardButton = (window: Page, name: string) => window.getByTestId('board-menu').getByRole('button', { name: `Board: ${name}` });

/** Board `id`'s camera as the daemon keeps it. */
const savedCamera = (page: Page, id: string) => page.evaluate((id) => window.agentBoard.view.get(`camera:${id}`), id);

/** Where the board's view is, as React Flow draws it. */
const drawnCamera = (window: Page) => window.locator('.board .react-flow__viewport').evaluate((element) => getComputedStyle(element).transform);

/** Pans the board by a wheel over its middle. */
async function panBoard(window: Page, dx: number, dy: number) {
  const board = (await window.locator('.board').boundingBox())!;
  await window.mouse.move(board.x + board.width / 2, board.y + board.height / 2);
  await window.mouse.wheel(dx, dy);
}

test("shows one board at a time, each at its own camera, and opens on the board last used", async () => {
  const dataDir = tempDataDir();
  let { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await expect(boardButton(window, 'My board')).toBeVisible();
    const { mine, side } = await withDaemon(dataDir, async (client) => {
      const [mine] = (await client.call('boards.list')) as Board[];
      const side = await client.call('boards.create', { name: 'Side' });
      await client.call('zone.addUnbound', { name: 'Main zone', x: 0, y: 0, boardId: mine!.id });
      await client.call('zone.addUnbound', { name: 'Side zone', x: 0, y: 0, boardId: side.id });
      return { mine: mine!, side };
    });
    // The board shown has its zone; the other board's isn't drawn, nor in the zone strip.
    await expect(zoneNamed(window, 'Main zone')).toBeVisible();
    await expect(zoneNamed(window, 'Side zone')).toHaveCount(0);
    // Panned on My board first, so it has a camera of its own to come back to.
    await panBoard(window, -80, -160);
    await expect.poll(() => savedCamera(window, mine.id)).not.toBeNull();
    const mineCamera = await drawnCamera(window);

    await withDaemon(dataDir, (client) => client.call('boards.open', { id: side.id }));
    await expect(boardButton(window, 'Side')).toBeVisible();
    await expect(zoneNamed(window, 'Side zone')).toBeVisible();
    await expect(zoneNamed(window, 'Main zone')).toHaveCount(0);

    // Panned on Side, its camera is saved under its own key, and My board's is left as it was.
    const mineBefore = await savedCamera(window, mine.id);
    await panBoard(window, 120, 240);
    await expect.poll(() => savedCamera(window, side.id)).not.toBeNull();
    await expect.poll(() => drawnCamera(window)).not.toBe(mineCamera);
    const sideCamera = await drawnCamera(window);
    expect(await savedCamera(window, mine.id)).toEqual(mineBefore);

    // Restarted, the app opens on Side, where its view was.
    await app.close();
    await stopDaemon(dataDir);
    ({ app, window } = await launch(dataDir, SHELL_ENV));
    await expect(boardButton(window, 'Side')).toBeVisible();
    await expect(zoneNamed(window, 'Side zone')).toBeVisible();
    await expect.poll(() => drawnCamera(window)).toBe(sideCamera);

    // Back on My board, its zone shows again, Side's goes, and the view is where it was left on My board.
    await withDaemon(dataDir, (client) => client.call('boards.open', { id: mine.id }));
    await expect(boardButton(window, 'My board')).toBeVisible();
    await expect(zoneNamed(window, 'Main zone')).toBeVisible();
    await expect(zoneNamed(window, 'Side zone')).toHaveCount(0);
    await expect.poll(() => drawnCamera(window)).toBe(mineCamera);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
