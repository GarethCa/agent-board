import { expect, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { launch, sessionWindow, showTerminalView, spawnAgent, tile, TURN_MS, windowKey } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

const tabs = (page: Page) => sessionWindow(page).getByTestId('session-tab');
const tabNamed = (page: Page, name: string) => tabs(page).filter({ has: page.getByRole('tab', { name, exact: true }) });
/** The tab showing: its panes, and the terminal of its focused pane. */
const shown = (page: Page) => sessionWindow(page).locator('[data-testid="session-tab-view"]:not([hidden])');
const shownScreen = (page: Page) => shown(page).locator('.shell-pane[data-focused="true"] .xterm-rows');
/** The focused pane's terminal input, in the tab showing. */
const paneInput = (page: Page) => shown(page).locator('.shell-pane[data-focused="true"] .xterm-helper-textarea');
const liveSessions = (page: Page) => page.evaluate(() => window.agentBoard.sessions.list());

/** An agent waiting at its prompt, its session window open on its own tab. */
async function openAgent(page: Page, app: Parameters<typeof pickFolderNext>[0], repo: string): Promise<void> {
  await pickFolderNext(app, repo);
  await browseForZone(page);
  await spawnAgent(page, 'monorepo', 'Pick a database');
  await expect(tile(page)).toHaveCount(1);
  await tile(page).dblclick();
  await showTerminalView(page);
  await expect(shownScreen(page)).toContainText('Which database should I use', { timeout: TURN_MS });
}

test("Chat picked in the header while a shell tab shows turns the agent's own tab to its chat, and its shell tabs stay terminals", async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await openAgent(window, app, repo);
    await window.keyboard.press(windowKey('t'));
    await expect(tabNamed(window, 'Shell')).toHaveAttribute('data-active', 'true');

    // The header's switch is for the agent: the shell tab stays on, a terminal, and the agent's own tab is now its chat.
    const chat = sessionWindow(window).getByTestId('chat-view');
    const composer = sessionWindow(window).getByLabel('Message to the agent');
    await sessionWindow(window).locator('.session-window-head').getByRole('group', { name: 'View of every agent in this pop-up' }).getByRole('button', { name: 'Chat' }).click();
    await expect(tabNamed(window, 'Shell')).toHaveAttribute('data-active', 'true');
    await expect(tabNamed(window, 'Chat')).toHaveCount(1);
    await expect(chat).toBeHidden();
    await expect(shown(window).locator('.xterm')).toBeVisible();
    // A shell tab has no message box or chat actions for the agent under it.
    await expect(composer).toHaveCount(0);
    await expect(sessionWindow(window).getByRole('button', { name: 'Expand all' })).toHaveCount(0);

    await tabNamed(window, 'Chat').getByRole('tab').click();
    await expect(chat).toBeVisible();
    await expect(chat.getByTestId('chat-assistant')).toHaveText(['Which database should I use, Postgres or SQLite?']);
    await expect(composer).toBeVisible();

    // Its shell, a terminal again, and back on the agent's tab, its chat.
    await tabNamed(window, 'Shell').getByRole('tab').click();
    await expect(chat).toBeHidden();
    await expect(composer).toHaveCount(0);
    await tabNamed(window, 'Chat').getByRole('tab').click();
    await expect(chat).toBeVisible();
    await expect(composer).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a shell tab closes by ⌘W, a middle-click or its ×, asking first while its shell runs; the agent tab never closes', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await openAgent(window, app, repo);
    const ask = window.getByRole('alertdialog', { name: 'Close tab?' });

    // Alone, the agent has no row, so no tab to close.
    await expect(tabs(window)).toHaveCount(0);

    // ⌘W on a live shell asks; Cancel keeps it. Beside it, the agent's own tab has no ×.
    await window.keyboard.press(windowKey('t'));
    await expect(tabNamed(window, 'Shell')).toHaveAttribute('data-active', 'true');
    await expect(tabNamed(window, 'Terminal').getByRole('button', { name: /^Close/ })).toHaveCount(0);
    const first = await shown(window).getByTestId('shell-pane').getAttribute('data-session-id');
    await window.keyboard.press(windowKey('w'));
    await expect(ask).toBeVisible();
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(ask).toHaveCount(0);
    await expect(tabs(window)).toHaveCount(2);
    await expect(paneInput(window)).toBeFocused();

    // Asked again and confirmed, the tab goes, its shell ends, and the agent shows alone again, with no row.
    await window.keyboard.press(windowKey('w'));
    await ask.getByRole('button', { name: 'Close tab' }).click();
    await expect(tabs(window)).toHaveCount(0);
    await expect.poll(async () => (await liveSessions(window)).some((session) => session.id === first)).toBe(false);
    await expect(shownScreen(window)).toContainText('Which database should I use');
    // The keyboard goes to the tab now showing, so the window's shortcuts still work.
    await expect(paneInput(window)).toBeFocused();

    // ⌘W with the agent's own tab showing closes the session window, never the agent, and asks nothing.
    await window.keyboard.press(windowKey('w'));
    await expect(ask).toHaveCount(0);
    await expect(sessionWindow(window)).toHaveCount(0);
    expect(window.isClosed()).toBe(false);
    await expect(tile(window)).toHaveCount(1);
    await tile(window).dblclick();
    // Alone again, the agent has no row.
    await expect(tabs(window)).toHaveCount(0);

    // A middle-click asks too.
    await window.keyboard.press(windowKey('t'));
    await expect(tabNamed(window, 'Shell')).toHaveAttribute('data-active', 'true');
    await tabNamed(window, 'Shell').getByRole('tab').click({ button: 'middle' });
    await ask.getByRole('button', { name: 'Close tab' }).click();
    await expect(tabs(window)).toHaveCount(0);

    // A tab whose shell has ended closes at once, by its ×.
    await window.keyboard.press(windowKey('t'));
    await expect(tabNamed(window, 'Shell')).toHaveAttribute('data-active', 'true');
    await shown(window).getByTestId('session-terminal').click();
    await window.keyboard.type('exit');
    await window.keyboard.press('Enter');
    await expect(sessionWindow(window).getByTestId('session-window-status')).toContainText('exited');
    await tabNamed(window, 'Shell').getByRole('button', { name: 'Close Shell' }).click();
    await expect(ask).toHaveCount(0);
    await expect(tabs(window)).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
