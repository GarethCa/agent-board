import { expect, type Page } from '@playwright/test';
import { launch, sessionWindow } from './agent-helpers.ts';
import { removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';
import { openSettings } from './settings-helpers.ts';

/** Starts an agent in `zoneId` through the daemon, with `fields`: a huddle's chat, or one of its helpers. */
const start = (window: Page, params: { zoneId: string; prompt: string; huddleChat?: boolean; huddle?: string; role?: string }) =>
  window.evaluate(async (asked) => {
    const result = await globalThis.window.agentBoard.agents.spawn({ ...asked, cols: 100, rows: 30 });
    if (result.status !== 'started') throw new Error(result.message);
    return result.agent;
  }, params);

/** Picks what huddles open as in Settings › Board › Agent tiles. */
async function openAs(window: Page, choice: 'Terminal' | 'Card'): Promise<void> {
  const settings = await openSettings(window, 'board.tiles');
  const button = settings.getByRole('group', { name: 'Huddles open as' }).getByRole('button', { name: choice });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await settings.close();
}

test("a huddle's tile rests as its card, opens as its terminal when Settings says so until switched by hand, has a tab for each helper with no ×, and ⌥-click opens the helper's window", async () => {
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    const zone = await window.evaluate(async (path) => {
      const result = await globalThis.window.agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 1600, height: 900, color: '#4c6ef5' });
      if (result.status !== 'added') throw new Error(result.message);
      return result.zone;
    }, repo);
    const chat = await start(window, { zoneId: zone.id, prompt: 'Watch settings for a zone', huddleChat: true });
    const helper = await start(window, { zoneId: zone.id, prompt: 'Build the watch settings', huddle: chat.sessionId, role: 'implementer' });
    const nodeId = `agent:${chat.sessionId}`;
    const opened = window.locator(`[data-testid="expanded-tile"][data-session-id="${chat.sessionId}"]`);
    const card = window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    const tabs = opened.getByTestId('agent-popup-tabs').getByRole('tab');

    // By default it rests as its card, as an agent's tile does.
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(opened).toBeHidden();

    // Set to open as its terminal, it is its full view, tile-sized: its chat, then a tab for its helper with no ×, no
    // Board tab, and Collapse as any agent's.
    await openAs(window, 'Terminal');
    await expect(opened).toHaveAttribute('data-huddle-open', 'terminal', { timeout: 30_000 });
    await expect(opened.getByTestId('session-terminal')).toBeVisible();
    await expect(tabs).toHaveCount(2);
    await expect(tabs.last()).toContainText('Build the watch settings');
    await expect(tabs.filter({ hasText: 'Board' })).toHaveCount(0);
    await tabs.last().click();
    await expect(opened.getByRole('button', { name: 'Close Build the watch settings' })).toHaveCount(0);
    await tabs.first().click();

    // The Settings default moves every tile not switched by hand: Card puts it back to its card, Terminal opens it again.
    await openAs(window, 'Card');
    await expect(opened).toBeHidden();
    await expect(card).toBeVisible();
    await openAs(window, 'Terminal');
    await expect(opened).toHaveAttribute('data-huddle-open', 'terminal');

    // Switched by hand to its card, from its ⋯, it stays one, saved, whatever the default says.
    await opened.getByRole('button', { name: 'More', exact: true }).click();
    await window.getByRole('menuitem', { name: 'Show as a card' }).click();
    await expect(opened).toBeHidden();
    await expect(card).toBeVisible();
    await expect.poll(() => window.evaluate(() => globalThis.window.agentBoard.view.get('huddles.views'))).toEqual({ [nodeId]: 'card' });
    await openAs(window, 'Card');
    await openAs(window, 'Terminal');
    await expect(card).toBeVisible();
    await expect(opened).toBeHidden();

    // At rest it is one agent tile: its helper has no tile and no head on its face, and opens from its ⋯ menu's board.
    await expect(card.getByTestId('huddle-helper')).toHaveCount(0);
    await expect(window.locator(`[data-session-id="${helper.sessionId}"]`)).toHaveCount(0);
    await card.getByRole('button', { name: 'More', exact: true }).click();
    await window.getByRole('menuitem', { name: 'Show as a terminal' }).click();
    await expect(opened).toHaveAttribute('data-huddle-open', 'terminal');

    // Collapse puts it back to its card, by hand, as its ⋯ does: it stays one.
    await opened.getByRole('button', { name: 'Collapse', exact: true }).click();
    await expect(opened).toBeHidden();
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'More', exact: true }).click();
    await window.getByRole('menuitem', { name: 'Show as a terminal' }).click();
    await expect(opened).toHaveAttribute('data-huddle-open', 'terminal');

    // ⌥-click on a helper's tab opens its own session window instead.
    await tabs.last().click({ modifiers: ['Alt'] });
    await expect(sessionWindow(window)).toHaveAttribute('data-session-id', helper.sessionId);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
