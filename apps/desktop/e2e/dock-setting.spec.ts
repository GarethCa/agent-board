import { expect, type Page } from '@playwright/test';
import { launch, minimiseWindow, sessionWindow, SHELL_ENV, windowKey } from './agent-helpers.ts';
import { openSettings } from './settings-helpers.ts';
import { newShell, removeDataDir, tempDataDir, test } from './launch.ts';

// Settings › Board › What shows › Dock: Show everything (the default), Only what I pin, or Off. Whatever the dock leaves out is
// still found in ⌘K, as any session is.

const dockItems = (page: Page) => page.getByTestId('dock-item');
const spotlight = (page: Page) => page.getByRole('dialog', { name: 'Jump to a session, zone or setting' });
const SPOTLIGHT_KEY = windowKey('k');

/** Opens a shell's window and minimises it; resolves with the shell's id. */
async function minimisedShell(page: Page): Promise<string> {
  await newShell(page);
  await expect(sessionWindow(page)).toHaveAttribute('data-state', 'attached');
  const id = (await sessionWindow(page).getAttribute('data-shell-id'))!;
  await minimiseWindow(page);
  await expect(sessionWindow(page)).toBeHidden();
  return id;
}

/** Opens ⌘K, which lists no Windows group, and opens the shell `id` from its one row. */
async function openFromSwitcher(page: Page, id: string) {
  await page.keyboard.press(SPOTLIGHT_KEY);
  await expect(spotlight(page)).toBeVisible();
  await expect(spotlight(page).locator('.spotlight-group').filter({ hasText: 'Windows' })).toHaveCount(0);
  const row = spotlight(page).locator(`[data-testid="spotlight-row"][id$="-shell:${id}"]`);
  await expect(row).toHaveCount(1);
  await row.hover();
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Shift+Enter');
}

test('Show everything keeps every minimised window in the dock, with no pin to be seen, and ⌘K adds no Windows group', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    const id = await minimisedShell(window);
    await expect(dockItems(window)).toHaveCount(1);
    await expect(window.getByRole('button', { name: /^Unpin / })).toHaveCount(0);
    await window.keyboard.press(SPOTLIGHT_KEY);
    await expect(spotlight(window)).toBeVisible();
    await expect(spotlight(window).locator('.spotlight-group').filter({ hasText: 'Windows' })).toHaveCount(0);
    await window.keyboard.press('Escape');
    await dockItems(window).locator('.session-dock-open').click();
    await expect(sessionWindow(window)).toHaveAttribute('data-shell-id', id);
    await expect(window.getByRole('button', { name: 'Pin to the dock' })).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('Off hides the dock; a minimised window is found in ⌘K and restored from it with ⇧↵', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV, [], { dock: 'off' });
  try {
    // Minimising with no dock says where the window went: its row's hint, and a toast, once.
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    await sessionWindow(window).getByRole('button', { name: 'More', exact: true }).click();
    await expect(window.getByRole('menuitem', { name: /^Minimise/ })).toContainText('Find it with ⇧↵ in ⌘K, or in Window › Minimised');
    await window.keyboard.press('Escape');
    const id = (await sessionWindow(window).getAttribute('data-shell-id'))!;
    await minimiseWindow(window);
    await expect(sessionWindow(window)).toBeHidden();
    await expect(window.getByText('Minimised: ⇧↵ on it in ⌘K, or Window › Minimised, brings it back')).toBeVisible();
    await expect(window.getByTestId('session-dock')).toHaveCount(0);
    await openFromSwitcher(window, id);
    await expect(sessionWindow(window)).toHaveAttribute('data-shell-id', id);
    // No pin to offer where there is no dock.
    await expect(window.getByRole('button', { name: 'Pin to the dock' })).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('Only what I pin keeps pinned windows in the dock and leaves the others to ⌘K', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV, [], { dock: 'pinned' });
  try {
    // Not pinned: ⇧↵ in ⌘K to its tile minimises it, it is not in the dock, and a toast says how to bring it back.
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    const plain = (await sessionWindow(window).getAttribute('data-shell-id'))!;
    await window.keyboard.press(SPOTLIGHT_KEY);
    await expect(spotlight(window).getByTestId('spotlight-row').first()).toHaveAttribute('aria-selected', 'true');
    await window.keyboard.press('Shift+Enter');
    await expect(sessionWindow(window)).toBeHidden();
    await expect(window.getByText('Minimised: ⇧↵ on it in ⌘K, or Window › Minimised, brings it back')).toBeVisible();
    await expect(dockItems(window)).toHaveCount(0);

    // Pinned from its window's header, it stays in the dock once minimised.
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    const kept = (await sessionWindow(window).getAttribute('data-shell-id'))!;
    await window.getByRole('button', { name: 'Pin to the dock' }).click();
    await expect(window.getByRole('button', { name: 'Unpin from the dock' })).toHaveAttribute('aria-pressed', 'true');
    await minimiseWindow(window);
    await expect(dockItems(window)).toHaveCount(1);
    await expect(dockItems(window)).toHaveAttribute('data-shell-id', kept);

    // The unpinned one is in ⌘K, as any session is, and comes back from there.
    await openFromSwitcher(window, plain);
    await expect(sessionWindow(window)).toHaveAttribute('data-shell-id', plain);
    await minimiseWindow(window);

    // Unpinned from the dock, a window leaves it.
    await dockItems(window).getByRole('button', { name: /^Unpin / }).click();
    await expect(dockItems(window)).toHaveCount(0);

    // A live switch to Off, and back to Show everything, which shows both again.
    await window.evaluate(() => globalThis.window.agentBoard.dock.set('off'));
    await expect(window.locator('html')).toHaveAttribute('data-dock', 'off');
    await window.evaluate(() => globalThis.window.agentBoard.dock.set('all'));
    await expect(window.locator('html')).not.toHaveAttribute('data-dock');
    await expect(dockItems(window)).toHaveCount(2);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('a pinned window keeps its pin when it is switched to: step to it, minimise it, and it is in the dock', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV, [], { dock: 'pinned' });
  try {
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    const pinned = (await sessionWindow(window).getAttribute('data-shell-id'))!;
    await window.getByRole('button', { name: 'Pin to the dock' }).click();
    await minimiseWindow(window);
    await expect(dockItems(window)).toHaveCount(1);
    await minimisedShell(window);
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    // Stepping to the pinned one (the loose shells are one group) swaps it into this window.
    for (let step = 0; step < 3 && (await sessionWindow(window).getAttribute('data-shell-id')) !== pinned; step++) {
      await window.getByRole('button', { name: 'Next session' }).click();
      await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    }
    await expect(sessionWindow(window)).toHaveAttribute('data-shell-id', pinned);
    await expect(window.getByRole('button', { name: 'Unpin from the dock' })).toHaveAttribute('aria-pressed', 'true');
    await minimiseWindow(window);
    await expect(dockItems(window).and(window.locator(`[data-shell-id="${pinned}"]`))).toHaveCount(1);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('the Window menu lists a minimised window under Minimised, and a pick restores it', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV, [], { dock: 'off' });
  try {
    const id = await minimisedShell(window);
    const pick = () =>
      app.evaluate(({ Menu }) => {
        const items = Menu.getApplicationMenu()!.items.find((item) => item.label === 'Window')!.submenu!.items;
        const heading = items.findIndex((item) => item.label === 'Minimised');
        if (heading < 0) return null;
        const entry = items[heading + 1]!;
        entry.click();
        return entry.label;
      });
    // The menu is rebuilt when the board reports its minimised windows.
    await expect.poll(pick).not.toBeNull();
    await expect(sessionWindow(window)).toHaveAttribute('data-shell-id', id);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('the pick is in Settings, applies live, and is remembered', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    const settings = await openSettings(window, 'board.shows');
    const dock = settings.getByRole('group', { name: 'Dock' });
    await expect(dock.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    await dock.getByRole('button', { name: 'Pinned only' }).click();
    await expect(dock.getByRole('button', { name: 'Pinned only' })).toHaveAttribute('aria-pressed', 'true');
    await expect(window.locator('html')).toHaveAttribute('data-dock', 'pinned');
  } finally {
    await app.close();
  }
  const again = await launch(dataDir, SHELL_ENV);
  try {
    await expect(again.window.locator('html')).toHaveAttribute('data-dock', 'pinned');
  } finally {
    await again.app.close();
    await removeDataDir(dataDir);
  }
});
