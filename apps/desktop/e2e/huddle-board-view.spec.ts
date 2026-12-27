import { expect } from '@playwright/test';
import { launch, sessionWindow } from './agent-helpers.ts';
import { removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';
import { addRepoZone, huddlesOpenAs, startAgent } from './huddle-helpers.ts';

test("with Board picked in Settings a huddle's tile rests as its card and a double-click takes the user into its board; its own switch overrides the setting, and Open the huddle's board goes in whatever the view", async () => {
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    const zone = await addRepoZone(window, repo);
    const chat = await startAgent(window, { zoneId: zone.id, prompt: 'Watch settings for a zone', huddleChat: true });
    await startAgent(window, { zoneId: zone.id, prompt: 'Build the watch settings', huddle: chat.sessionId, role: 'implementer' });
    const nodeId = `agent:${chat.sessionId}`;
    const opened = window.locator(`[data-testid="expanded-tile"][data-session-id="${chat.sessionId}"]`);
    const card = window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    const board = window.getByTestId('huddle-board');
    const menuRow = async (on: typeof card, name: string) => {
      await on.getByRole('button', { name: 'More', exact: true }).click();
      await window.getByRole('menuitem', { name }).click();
    };
    const views = () => window.evaluate(() => globalThis.window.agentBoard.view.get('huddles.views'));

    // Its card by default; Board in Settings keeps it at rest as its tile too.
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(opened).toBeHidden();
    await huddlesOpenAs(window, 'Board');
    await expect(opened).toBeHidden();
    await expect(card).toBeVisible();

    // A double-click takes the user into its board; Esc comes back out to its card.
    await card.getByTestId('tile-description').dblclick();
    await expect(board).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(board).toBeHidden();
    await expect(card).toBeVisible();
    await expect(opened).toBeHidden();

    // Its own switch in its ⋯ menu overrides the setting, saved: Show as a terminal opens its terminal.
    await menuRow(card, 'Show as a terminal');
    await expect(opened).toHaveAttribute('data-huddle-open', 'terminal');
    await expect.poll(views).toEqual({ [nodeId]: 'terminal' });

    // Open the huddle's board goes in from the terminal view too, and leaves the tile's view as it was.
    await menuRow(opened, "Open the huddle's board");
    await expect(board).toBeVisible();
    await window.getByTestId('huddle-board-back').click();
    await expect(board).toBeHidden();
    await expect(opened).toHaveAttribute('data-huddle-open', 'terminal');

    // Show as a board switches it by hand and takes the user in; the setting turned to Card changes it no more.
    await menuRow(opened, 'Show as a board');
    await expect(board).toBeVisible();
    await expect.poll(views).toEqual({ [nodeId]: 'board' });
    await window.keyboard.press('Escape');
    await expect(board).toBeHidden();
    await expect(opened).toBeHidden();
    await huddlesOpenAs(window, 'Card');
    await expect.poll(views).toEqual({ [nodeId]: 'board' });

    // Its ⋯ menu at rest does the same: Show as a card puts it back, Show as a board takes the user in again.
    await menuRow(card, 'Show as a card');
    await expect.poll(views).toEqual({ [nodeId]: 'card' });
    await menuRow(card, 'Show as a board');
    await expect(board).toBeVisible();
    await expect.poll(views).toEqual({ [nodeId]: 'board' });
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("in the board view, the tile's one button opens the chat that asks, not the huddle's board", async () => {
  // A question put through the question tool needs the user whatever the needs-you setting; one in plain words at the end
  // of a turn only does when that setting counts finished turns.
  const { repo, env } = scratch('ask-questions');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    const zone = await addRepoZone(window, repo);
    await huddlesOpenAs(window, 'Board');
    const chat = await startAgent(window, { zoneId: zone.id, prompt: 'Watch settings for a zone', huddleChat: true });
    const card = window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    const answer = card.getByTestId('tile-act');
    // Its own ask is an agent tile's: Open, as on any agent that asks. A helper's ask says Answer.
    await expect(answer).toHaveText(/Open/, { timeout: 30_000 });
    await answer.click();
    await expect(sessionWindow(window)).toHaveAttribute('data-session-id', chat.sessionId);
    await expect(window.getByTestId('huddle-board')).toBeHidden();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
