import { expect, type Page } from '@playwright/test';
import { viewTransform } from './board-helpers.ts';
import { launch, minimiseWindow, sessionWindow, setClickOpens, spawnAgent, spawnNew, tile, withApp } from './agent-helpers.ts';
import { test, addEmptyZone, browseForZone, pickFolderNext, removeDataDir, tempDataDir } from './launch.ts';
import { scratch } from './scratch.ts';

const zoneButton = (page: Page, name: string) => page.getByRole('group', { name: 'Zones' }).getByRole('button', { name });
const tileNamed = (page: Page, name: string) => tile(page).filter({ hasText: name });
const dockItemNamed = (page: Page, name: string) => page.getByTestId('dock-item').filter({ hasText: name });

test('with a session window maximised, a click where a zone button was only minimises it and the dock keeps working; a window opened from a compact tile leaves it compact', async () => {
  const { repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    // Reduced motion from the start: a jump is instant, so a click that did take the view somewhere has moved it by the
    // time it is read, and nothing fades. Turned on later, it cancels a popover's fade still in flight, and Radix then
    // never unmounts that popover: a board menu closed a moment before stayed on screen and caught the double-click.
    await window.emulateMedia({ reducedMotion: 'reduce' });
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await expect(window.getByTestId('zone')).toHaveCount(1);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await spawnAgent(window, 'monorepo', 'Second');
    await addEmptyZone(window, 'Elsewhere');
    await window.getByRole('button', { name: 'Fit View' }).click();
    await expect(window.getByRole('dialog', { name: 'Board menu' })).toBeHidden();

    // The second session is docked; the first is maximised.
    await tileNamed(window, 'Second').dblclick();
    await minimiseWindow(window);
    await expect(dockItemNamed(window, 'Second')).toHaveAttribute('data-placement', 'docked');
    const elsewhere = (await zoneButton(window, 'Elsewhere').boundingBox())!;
    await tileNamed(window, 'Pick a database').dblclick();
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');

    // The zone buttons have faded. A click where one was lands on the board: it minimises the window, and does not also
    // take the view to that zone.
    const before = await viewTransform(window);
    await expect(zoneButton(window, 'Elsewhere')).toBeHidden();
    await window.mouse.click(elsewhere.x + elsewhere.width / 2, elsewhere.y + elsewhere.height / 2);
    await expect(dockItemNamed(window, 'Pick a database')).toHaveAttribute('data-placement', 'docked');
    expect(await viewTransform(window)).toBe(before);

    // With nothing maximised, the button is back, and does take the view there.
    await zoneButton(window, 'Elsewhere').click();
    await expect.poll(() => viewTransform(window)).not.toBe(before);

    // The dock keeps working while a window is maximised: its item swaps the window shown, and its close button works.
    // The jump left the tiles out of view.
    await window.getByRole('button', { name: 'Fit View' }).click();
    await tileNamed(window, 'Pick a database').dblclick();
    await expect(sessionWindow(window)).toContainText('Pick a database');
    await dockItemNamed(window, 'Second').getByRole('button', { name: /Second/ }).first().click();
    await expect(sessionWindow(window)).toContainText('Second');
    await expect(dockItemNamed(window, 'Pick a database')).toHaveAttribute('data-placement', 'docked');
    await dockItemNamed(window, 'Pick a database').getByRole('button', { name: 'Close Pick a database' }).click();
    await expect(window.getByTestId('dock-item')).toHaveCount(0);

    // Windows opened from compact tiles leave them compact.
    await window.getByTestId('session-window').getByRole('button', { name: 'Back to its tile' }).click();
    await expect(tile(window)).toHaveCount(2);
    await expect(window.getByTestId('expanded-tile')).toHaveCount(0);

    // Nothing is left swallowing clicks: a zone button works at once.
    await window.getByRole('button', { name: 'Fit View' }).click();
    const fitted = await viewTransform(window);
    await zoneButton(window, 'Elsewhere').click();
    await expect.poll(() => viewTransform(window)).not.toBe(fitted);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("under Maximised session window a window opens filling the board, its frame's button restores and maximises it, and a restored one stays restored while it is open", async () => {
  await withApp(
    async (window) => {
      await spawnNew(window, 'Pick a database');
      await setClickOpens(window, 'Maximised session window');
      const maximised = (yes: boolean) => expect(sessionWindow(window)).toHaveAttribute('data-maximised', String(yes));
      const press = (name: string) => sessionWindow(window).getByRole('button', { name, exact: true }).click();

      await tile(window).dblclick();
      await maximised(true);
      await press('Restore session window');
      await maximised(false);
      await press('Maximise session window');
      await maximised(true);
      await press('Restore session window');
      // Nothing makes it full again while it is open.
      await window.waitForTimeout(500);
      await maximised(false);
      await press('Back to its tile');
      await expect(sessionWindow(window)).toBeHidden();
      await tile(window).dblclick();
      await maximised(true);
    },
    { setup: scratch('waiting') },
  );
});
