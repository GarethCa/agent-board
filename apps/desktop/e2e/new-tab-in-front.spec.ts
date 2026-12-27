import { expect, type Locator, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { launch, sessionWindow, spawnAgent, tile, tileAction, windowKey } from './agent-helpers.ts';
import { test, browseForZone, pickFolderNext, removeDataDir, tempDataDir } from './launch.ts';
import { scratch } from './scratch.ts';
import { openSettings, showTileParts } from './settings-helpers.ts';

/** How long the fake reviewer may take to write its review. */
const REVIEW_MS = 30_000;

/**
 * With the view whose tab is `view` on: a shell from the row's +, one from ⌘T and one opened beside with ⇧↵ each come to
 * the front with the keyboard, the view's tab staying in the row to go back to.
 */
async function opensInFront(window: Page, root: Locator, view: Locator): Promise<void> {
  const cover = root.getByTestId('session-window-cover');
  const tabs = root.getByTestId('agent-popup-tabs').getByTestId('session-tab');
  const toView = async () => {
    await view.getByRole('tab').click();
    await expect(view).toHaveAttribute('data-active', 'true');
    await expect(cover).toBeVisible();
  };
  const inFront = async () => {
    await expect(cover).toHaveCount(0);
    await expect(root.locator('.session-window-main')).toBeVisible();
    await expect(view).not.toHaveAttribute('data-active', 'true');
    await expect(root.locator('[data-testid="session-tab-view"][data-focused] .xterm-helper-textarea')).toBeFocused();
  };

  await toView();
  const before = await tabs.count();
  await root.getByTestId('agent-popup-plus').click();
  await window.getByRole('menuitem', { name: /^New shell/ }).click();
  await inFront();
  await expect(tabs).toHaveCount(before + 1);
  await expect(tabs.last()).toHaveAttribute('data-active', 'true');

  await toView();
  await window.keyboard.press(windowKey('t'));
  await inFront();
  await expect(tabs).toHaveCount(before + 2);
  await expect(tabs.last()).toHaveAttribute('data-active', 'true');

  await toView();
  await root.getByTestId('agent-popup-plus').click();
  await window.keyboard.press('Shift+Enter');
  await inFront();
  await expect(root.locator('[data-testid="window-panes"][data-panes="2"]')).toBeVisible();
  // Both panes show, the new shell's the one with the keyboard.
  await expect(root.locator('[data-testid="session-tab-view"]:not([hidden])')).toHaveCount(2);
  await expect(root.getByTestId('window-pane').last()).toHaveAttribute('data-focused', 'true');
}

/**
 * A web page opened over the view whose tab is `view`, the panes split: its address has the keyboard. ⌃Tab to the view and
 * back leaves the keyboard on the page's pane, which has no terminal to take it, so ⌃Tab still goes on from there.
 */
async function keepsKeysOnAPage(window: Page, root: Locator, view: Locator): Promise<void> {
  const cover = root.getByTestId('session-window-cover');
  await view.getByRole('tab').click();
  await expect(cover).toBeVisible();
  await root.getByTestId('agent-popup-plus').click();
  await window.getByRole('menuitem', { name: /^Web page…/ }).click();
  await expect(cover).toHaveCount(0);
  await expect(root.getByTestId('web-address')).toBeFocused();

  await window.keyboard.press('Control+Tab');
  await expect(cover).toBeVisible();
  await window.keyboard.press('Control+Tab');
  await expect(cover).toHaveCount(0);
  await expect(root.locator('[data-testid="session-tab-view"][data-focused]')).toBeFocused();
  await window.keyboard.press('Control+Tab');
  await expect(cover).toBeVisible();
}

/** ⌘W with the view whose tab is `view` on and shells hidden under it: `closed` says whether the view closes; every shell's tab stays. */
async function closesOnlyWhatShows(window: Page, root: Locator, view: Locator, closed: boolean): Promise<void> {
  // Every tab's panel, the hidden ones too: the panes' own strips aren't drawn under a view.
  const panels = root.getByTestId('session-tab-view');
  await view.getByRole('tab').click();
  await expect(root.getByTestId('session-window-cover')).toBeVisible();
  const before = await panels.count();
  await window.keyboard.press(windowKey('w'));
  if (closed) await expect(view).toHaveCount(0);
  else await expect(window.getByText("This tab can't be closed.")).toBeVisible();
  await expect(root).toBeVisible();
  await expect(root.getByTestId('session-window-cover')).toHaveCount(closed ? 0 : 1);
  await expect(panels).toHaveCount(before);
}

test("a shell opened from + or with ⌘T while a huddle's Board is on comes to the front, and one opened beside shows both panes", async () => {
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_CLICK_OPENS: '' });
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    const zone = await window.evaluate(async (path) => {
      const result = await globalThis.window.agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 1600, height: 900, color: '#4c6ef5' });
      if (result.status !== 'added') throw new Error(result.message);
      return result.zone;
    }, repo);
    const settings = await openSettings(window, 'board.tiles');
    await settings.getByRole('group', { name: 'Huddles open as' }).getByRole('button', { name: 'Card' }).click();
    await settings.close();
    const chat = await window.evaluate(async (zoneId) => {
      const result = await globalThis.window.agentBoard.agents.spawn({ zoneId, prompt: 'Watch settings for a zone', huddleChat: true, cols: 100, rows: 30 });
      if (result.status !== 'started') throw new Error(result.message);
      return result.agent;
    }, zone.id);
    const card = window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.dblclick();
    const popup = window.getByTestId('agent-popup');
    const view = popup.getByTestId('agent-popup-tabs').locator('[data-testid="session-tab"][data-tab="board"]');
    await opensInFront(window, popup, view);
    await keepsKeysOnAPage(window, popup, view);
    await closesOnlyWhatShows(window, popup, view, false);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
  }
});

test("a shell opened from + or with ⌘T while an agent's Review is on comes to the front, and one opened beside shows both panes", async () => {
  const { dir, repo, env } = scratch('review');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await showTileParts(window, ['chips']);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Write the code');
    const coder = tile(window).filter({ hasText: 'Write the code' });
    await expect(coder).toHaveAttribute('data-state', 'waiting');
    await tileAction(coder, 'Review its work', 'Agent');
    await expect(window.locator('[data-testid="agent-tile"][data-reviewer]')).toHaveAttribute('data-state', 'done', { timeout: REVIEW_MS });
    await coder.getByTestId('tile-review').click();
    const win = sessionWindow(window);
    const view = win.getByTestId('agent-popup-tabs').locator('[data-testid="session-tab"][data-tab="review"]');
    await opensInFront(window, win, view);
    await keepsKeysOnAPage(window, win, view);
    await closesOnlyWhatShows(window, win, view, true);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
