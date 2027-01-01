import { expect, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { launch, sessionWindow, TURN_MS, windowKey } from './agent-helpers.ts';
import { viewport } from './board-helpers.ts';
import { removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';
import { addRepoZone, startAgent } from './huddle-helpers.ts';
import { holdsHelpers } from '../src/renderer/src/board/tiles.ts';

const spotlight = (page: Page) => page.getByRole('dialog', { name: 'Jump to a session, zone or setting' });
const field = (page: Page) => spotlight(page).getByRole('combobox', { name: 'Jump to a session, zone or setting' });

test("⌘K finds a helper from the main board on its huddle's tile and a note on the huddle's own board; Needs you there picks the helper on that board; the minimap marks the huddle's tile", async () => {
  test.setTimeout(120_000);
  const { dir, repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    const zone = await addRepoZone(window, repo);
    const chat = await startAgent(window, { zoneId: zone.id, prompt: 'Watch settings for a zone', huddleChat: true });
    const helper = await startAgent(window, { zoneId: zone.id, prompt: 'Run: pnpm test | Run the test suite', name: 'Build the watch settings', huddle: chat.sessionId, position: { x: 400, y: 40 } });
    await window.evaluate(
      (huddle) => globalThis.window.agentBoard.items.create({ kind: 'sticky', huddle, zoneId: null, x: 0, y: 220, width: 200, height: 160, rotation: 0, data: { text: 'Make the dot 8 px on dark', color: '#fff3a3' } }),
      chat.sessionId,
    );
    const board = window.getByTestId('huddle-board');
    const member = (sessionId: string) => board.locator(`.react-flow__node[data-id="member:${sessionId}"]`);

    // The minimap marks the huddle's tile, which has a board of its own, and no other.
    await expect(window.locator('.board-minimap').getByTestId('minimap-huddle-mark')).toHaveCount(1);
    // While its chat starts, the helper has a tile of its own; once the chat holds its helpers, its tile holds it. Picked
    // before then, the helper's own tile would be selected and then go. So wait for the chat to have started, with
    // nothing waiting on a click to reach it: the board's own test of whether it holds its helpers.
    await expect
      .poll(
        async () => {
          const agents = await window.evaluate(() => globalThis.window.agentBoard.agents.list());
          const drawn = agents.find((each) => each.sessionId === chat.sessionId);
          return drawn !== undefined && holdsHelpers(drawn);
        },
        { timeout: TURN_MS },
      )
      .toBe(true);
    await expect(window.locator(`.react-flow__node[data-id="agent:${chat.sessionId}"]`)).toHaveCount(1);
    await expect(window.locator(`.react-flow__node[data-id="agent:${helper.sessionId}"]`)).toHaveCount(0);

    // ⌘K from the main board: the helper's row says the huddle it is on, and ↵ shows it here.
    await window.keyboard.press(windowKey('k'));
    await field(window).fill('Build the watch');
    const helperRow = spotlight(window).getByTestId('spotlight-row').filter({ hasText: 'Build the watch settings' });
    await expect(helperRow).toContainText(chat.name);
    await expect(helperRow).toHaveAttribute('aria-selected', 'true');
    await window.keyboard.press('Enter');
    // The tile that draws it is picked: the huddle's tile, which holds the helper.
    await expect(window.locator(`.react-flow__node.selected[data-id="agent:${chat.sessionId}"]`)).toHaveCount(1);
    await expect(board).toBeHidden();

    // ⇧↵ opens the helper instead, and the board goes to the huddle's tile behind its window.
    await window.getByRole('button', { name: 'Zoom out' }).click();
    await window.getByRole('button', { name: 'Zoom out' }).click();
    await expect.poll(async () => (await viewport(window)).zoom).toBeLessThan(1);
    await window.keyboard.press(windowKey('k'));
    await field(window).fill('Build the watch');
    await expect(helperRow).toHaveAttribute('aria-selected', 'true');
    await window.keyboard.press('Shift+Enter');
    await expect(sessionWindow(window)).toHaveAttribute('data-session-id', helper.sessionId);
    await expect(window.locator(`.react-flow__node.selected[data-id="agent:${chat.sessionId}"]`)).toHaveCount(1);
    await expect.poll(async () => (await viewport(window)).zoom).toBeGreaterThanOrEqual(1);
    await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();
    await expect(sessionWindow(window)).toHaveCount(0);

    // ⌘K finds the note on the huddle's board, under the huddle's name, and zooms in to show it there: it is on no other.
    await window.keyboard.press(windowKey('k'));
    await field(window).fill('dot 8 px');
    const noteRow = spotlight(window).getByTestId('spotlight-row').filter({ hasText: 'Make the dot 8 px on dark' });
    await expect(noteRow).toHaveAttribute('data-kind', 'item');
    await expect(noteRow).toContainText(chat.name);
    // Enter picks the active row: wait until the results have settled on the note's.
    await expect(noteRow).toHaveAttribute('aria-selected', 'true');
    await window.keyboard.press('Enter');
    await expect(board).toBeVisible();
    await expect(board.locator('.react-flow__node.selected')).toContainText('Make the dot 8 px on dark');

    // Needs you, from the huddle's board: the helper that asks permission is picked on that board, its window over it.
    // From the main board, Needs you on a helper opens its window there, as for any agent: that path is the inbox's own.
    // A helper's permission prompt always reaches the user. It was seen when ⌘K picked it, so the pill's count leaves it
    // out, but the list still holds it; the pill opens the list, which closes when the focus leaves it.
    await expect.poll(() => window.evaluate(async (id) => (await globalThis.window.agentBoard.agents.list()).find((a) => a.sessionId === id)?.permissions.length ?? 0, helper.sessionId), { timeout: TURN_MS }).toBeGreaterThan(0);
    await window.getByTestId('inbox-count').dispatchEvent('click');
    const asking = window.getByTestId('needs-you-inbox').locator(`[data-testid="inbox-item"][data-session-id="${helper.sessionId}"]`);
    await expect(asking).toHaveAttribute('data-kind', 'permission');
    await asking.getByRole('button', { name: `Open ${helper.name}`, exact: true }).click();
    await expect(board).toBeAttached();
    await expect(member(helper.sessionId)).toHaveClass(/selected/);
    await expect(sessionWindow(window)).toHaveAttribute('data-session-id', helper.sessionId);
    await expect(sessionWindow(window).getByTestId('session-terminal')).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
