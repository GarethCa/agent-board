import { expect } from '@playwright/test';
import { test, removeDataDir, tempDataDir } from './launch.ts';
import { openSettings, settingsSection } from './settings-helpers.ts';
import { launchGallery } from './visual/shared.ts';

test.use({ viewport: null });

test("Settings › Tile design: Porthole until one is picked, a pick redraws every agent's tile at once from the Settings window, and the board keeps it through a reload, Classic too", async () => {
  const dataDir = tempDataDir();
  // The app's own default, not the one the other specs open in.
  const { app, window } = await launchGallery(dataDir, 'light', undefined, {}, undefined, { AGENT_BOARD_TILE_DESIGN: '' });
  try {
    const tile = window.getByTestId('tile-gallery').locator('[data-testid="agent-tile"][data-session-id="gallery-needs-permission"]');
    await expect(tile).toHaveAttribute('data-tile-design', 'porthole');
    const settings = await openSettings(window, 'general.design');
    const choices = settingsSection(settings, 'Design').getByRole('group', { name: 'Tile design' });
    await expect(choices.getByRole('button').first()).toHaveText('Porthole (default)');
    await expect(choices.getByRole('button', { name: 'Porthole' })).toHaveAttribute('aria-pressed', 'true');
    await choices.getByRole('button', { name: 'Shelf' }).click();
    // The board hears it from the other window, with no reload.
    await expect(tile).toHaveAttribute('data-tile-design', 'shelf');
    await expect(tile.getByTestId('tile-band')).toBeVisible();
    await expect(tile.getByTestId('porthole')).toHaveCount(0);
    await window.reload();
    await expect(tile).toHaveAttribute('data-tile-design', 'shelf');
    await choices.getByRole('button', { name: 'Classic' }).click();
    await expect(tile).toBeVisible();
    await expect(tile).not.toHaveAttribute('data-tile-design', /./);
    // Classic sticks, though it isn't the default.
    await window.reload();
    await expect(tile).toBeVisible();
    await expect(tile).not.toHaveAttribute('data-tile-design', /./);
    await choices.getByRole('button', { name: 'Porthole' }).click();
    await expect(tile).toHaveAttribute('data-tile-design', 'porthole');
    await expect(tile.getByTestId('porthole')).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
