import { expect } from '@playwright/test';
import { launch } from './agent-helpers.ts';
import { test, tempDataDir, removeDataDir } from './launch.ts';
import { isSettingsWindow, openSettings, settingsSection } from './settings-helpers.ts';

// Settings › Intake › Flow boards: Open shows the flow board in the board's window, opening that window if it was closed.

test('Open in Settings › Intake shows the flow board, with the board window open or closed', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, {});
  try {
    await window.evaluate(() => globalThis.window.agentBoard.boards.create({ name: 'Intake', kind: 'flow' }));
    const open = async (from: typeof window) => {
      const settings = await openSettings(from, 'intake.flows');
      return settingsSection(settings, 'Flow boards').getByRole('button', { name: 'Open Intake' });
    };

    // Over the Boards home: it closes, and the flow board shows.
    const first = await open(window);
    await window.getByRole('button', { name: 'All boards' }).click();
    await expect(window.getByTestId('boards-home')).toHaveCount(1);
    await first.click();
    await expect(window.getByTestId('boards-home')).toHaveCount(0);
    await expect(window.getByTestId('flow-board')).toBeVisible();
    await expect.poll(() => window.context().pages().filter(isSettingsWindow)).toHaveLength(0);

    // With the board window closed, it opens again on the flow board.
    const again = await open(window);
    await window.close();
    const [board] = await Promise.all([window.context().waitForEvent('page'), again.click()]);
    await expect(board.getByTestId('flow-board')).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
