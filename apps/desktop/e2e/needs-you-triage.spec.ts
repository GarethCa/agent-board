import { expect, type Page } from '@playwright/test';
import type { Agent } from '@agent-board/daemon/protocol';
import { rmSync } from 'node:fs';
import { launch, spawnAgent } from './agent-helpers.ts';
import { test, pickFolderNext, removeDataDir, tempDataDir, browseForZone } from './launch.ts';
import { scratch } from './scratch.ts';

/** The Needs-you pill: how many agents wait, in `data-count`. */
const count = (window: Page) => window.getByTestId('inbox-count');
const card = (window: Page) => window.getByTestId('triage-card');

/** Starts an agent in the repo's zone, waits until Needs you lists `waiting` requests, and returns it. */
async function spawn(page: Page, prompt: string, waiting: number): Promise<Agent> {
  const before = await page.evaluate(() => window.agentBoard.agents.list());
  await spawnAgent(page, 'monorepo', prompt);
  await expect(count(page)).toHaveAttribute('data-count', String(waiting));
  const after = await page.evaluate(() => window.agentBoard.agents.list());
  return after.find((agent) => !before.some((known) => known.sessionId === agent.sessionId))!;
}

test('a triage run answers three requests card by card: an answer, Later, Dismiss with Undo, Esc to leave, Resume, and All clear', async () => {
  const setup = scratch('ask-plan');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, setup.env);
  try {
    await pickFolderNext(app, setup.repo);
    await browseForZone(window);
    // Three One-click requests, oldest first: a question, then two flags.
    const asking = await spawn(window, 'Ask: Which cache should the product pages use? | Redis | In-memory LRU', 1);
    const first = await spawn(window, 'Flag: The flaky test is quarantined, have a look.', 2);
    const second = await spawn(window, 'Flag: Not a real request.', 3);

    await count(window).dispatchEvent('click');
    await expect(window.getByTestId('needs-you-inbox')).toBeVisible();
    await window.getByTestId('inbox-triage').click();
    await expect(window.getByTestId('triage-count')).toHaveText('1 of 3');
    await expect(card(window)).toHaveAttribute('data-session-id', asking.sessionId);

    // 2 answers with the second option; the answered card drops out and the run moves on.
    await window.keyboard.press('2');
    await expect(card(window)).toHaveAttribute('data-session-id', first.sessionId);
    // Later sends it to the end of its section.
    await window.keyboard.press('l');
    await expect(card(window)).toHaveAttribute('data-session-id', second.sessionId);
    // Dismiss hides it with an Undo, which brings the card back.
    await window.keyboard.press('d');
    await expect(card(window)).toHaveAttribute('data-session-id', first.sessionId);
    await window.getByRole('button', { name: 'Undo' }).click();
    await expect(card(window)).toHaveAttribute('data-session-id', second.sessionId);

    // Esc leaves the run, its place kept on the list; Resume takes it up there. The Undo pressed took the focus with
    // its toast: the run's keys still work.
    await window.keyboard.press('Escape');
    await expect(window.getByTestId('triage-run')).toHaveCount(0);
    await expect(window.getByTestId('triage-resume')).toContainText('Triage paused');
    await window.getByTestId('triage-resume').getByRole('button', { name: /Resume/ }).click();
    await expect(card(window)).toHaveAttribute('data-session-id', second.sessionId);

    // Dismissing both flags ends the run on All clear, with what was answered and dismissed.
    await window.keyboard.press('d');
    await expect(card(window)).toHaveAttribute('data-session-id', first.sessionId);
    await window.keyboard.press('d');
    const clear = window.getByTestId('triage-all-clear');
    await expect(clear).toContainText('All clear');
    await expect(clear).toContainText(/Dismissed\s*2/);
    // Once the dismissals land, the run still counts them dismissed: neither card comes back.
    await expect(count(window)).toHaveAttribute('data-count', '0', { timeout: 15_000 });
    await expect(clear).toContainText(/Dismissed\s*2/);
    await expect(card(window)).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(setup.dir, { recursive: true, force: true });
  }
});
