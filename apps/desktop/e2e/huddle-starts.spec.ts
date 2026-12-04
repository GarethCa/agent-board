import { expect, type Page } from '@playwright/test';
import { launch, SHELL_ENV, TURN_MS } from './agent-helpers.ts';
import { removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

// What a huddle starts goes inside it: its chat's starts, by the agent tool and by `agent-board new`, are its
// helpers, on its own board, not tiles on the main board.

/** Adds `repo` as a zone on the main board. */
const addZone = (window: Page, repo: string) =>
  window.evaluate(async (path) => {
    const result = await globalThis.window.agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 1600, height: 900, color: '#4c6ef5' });
    if (result.status !== 'added') throw new Error(result.message);
    return result.zone;
  }, repo);

/** Each agent's name, whether it is a huddle's chat, and the huddle it is a helper of. */
const agents = (window: Page) =>
  window.evaluate(async () => (await globalThis.window.agentBoard.agents.list()).map(({ sessionId, name, huddleChat, huddle }) => ({ sessionId, name, huddleChat, huddle })));

test("an agent a huddle's chat starts, by the agent tool or the CLI, is its helper and shows on the huddle's own board", async () => {
  test.setTimeout(120_000);
  const { env, repo } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    const zone = await addZone(window, repo);
    // A huddle whose chat starts `worker one` with the agent tool and `worker two` with `agent-board new`.
    const chat = await window.evaluate(async (zoneId) => {
      const result = await globalThis.window.agentBoard.agents.spawn({ zoneId, prompt: 'Lead two: Fix the flaky test', huddleChat: true, cols: 100, rows: 30 });
      if (result.status !== 'started') throw new Error(result.message);
      return result.agent;
    }, zone.id);
    expect(chat.newAgentsOn).toBe('huddle');

    // Each start, by the CLI a turn's worth of time, is a helper of the chat's huddle and no huddle of its own.
    await expect
      .poll(async () => (await agents(window)).filter((agent) => agent.sessionId !== chat.sessionId).map(({ name, huddleChat, huddle }) => ({ name, huddleChat, huddle })), {
        timeout: 2 * TURN_MS,
      })
      .toEqual(
        expect.arrayContaining([
          { name: 'worker one', huddleChat: false, huddle: chat.sessionId },
          { name: 'worker two', huddleChat: false, huddle: chat.sessionId },
        ]),
      );
    expect(await agents(window)).toHaveLength(3);

    // The huddle's ⋯ says where its starts go, and opens its board, where both are helper tiles beside the chat.
    const tile = window.locator(`[data-session-id="${chat.sessionId}"]`).filter({ has: window.getByRole('button', { name: 'More', exact: true }) }).first();
    const openBoard = window.getByRole('menuitem', { name: "Open the huddle's board" });
    await expect(async () => {
      if (await openBoard.isVisible()) return;
      await window.keyboard.press('Escape');
      // A short try, so that a press the tile drops while it redraws a helper that has just joined is tried again.
      await tile.getByRole('button', { name: 'More', exact: true }).click({ timeout: 2_000 });
      await expect(openBoard).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await expect(window.getByRole('menuitem', { name: /New agents go on: this huddle/ })).toBeVisible();
    await openBoard.click();
    const board = window.getByTestId('huddle-board');
    await expect(board).toBeVisible();
    await expect(board.getByTestId('huddle-board-chat')).toHaveCount(1);
    await expect(board.getByTestId('huddle-board-helper')).toHaveCount(2);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});
