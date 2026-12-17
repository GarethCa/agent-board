import { expect, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { launch, spawnAgent, tile, tileAction } from './agent-helpers.ts';
import { test, pickFolderNext, removeDataDir, tempDataDir, browseForZone } from './launch.ts';
import { scratch } from './scratch.ts';

/** How many conversations the agent has had before the one it is in now. */
async function earlier(page: Page): Promise<number> {
  const [agent] = await page.evaluate(() => window.agentBoard.agents.list());
  return agent!.earlierConversations.length;
}

/** How many conversations the agent has had before this one, and how its clock's last run went. */
async function runOver(page: Page): Promise<{ earlier: number; outcome: string | undefined; reason: string | null | undefined }> {
  const [agent] = await page.evaluate(() => window.agentBoard.agents.list());
  const run = agent!.schedule?.lastRun ?? undefined;
  return { earlier: agent!.earlierConversations.length, outcome: run?.outcome, reason: run?.reason };
}

test('a clock that starts its agent fresh wakes it in a new conversation each run, and Wake in a new conversation in ⋯ does it once', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(page);
    await spawnAgent(page, 'monorepo', 'Check the build');
    await expect(tile(page)).toHaveAttribute('data-state', 'waiting');

    await tileAction(tile(page), 'Schedule', 'Settings');
    const dialog = page.getByRole('dialog', { name: 'Clock' });
    await dialog.getByLabel(/^Cron/).fill('30 6 * * *');
    await dialog.getByLabel('Each run sends it').fill('Check last night’s build');
    const each = dialog.getByRole('group', { name: 'Each run' });
    // It carries on its conversation unless told otherwise.
    await expect(each.getByRole('button', { name: 'Same conversation' })).toHaveAttribute('aria-pressed', 'true');
    await each.getByRole('button', { name: 'New conversation' }).click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(tile(page)).toHaveAttribute('data-state', 'scheduled');
    const [agent] = await page.evaluate(() => window.agentBoard.agents.list());
    expect(agent!.schedule).toMatchObject({ startsFresh: true });
    expect(await earlier(page)).toBe(0);

    // Two runs, each in a new conversation in the same tile. Each is woken once the one before is over: the tile shows
    // scheduled again before then, and a run asked for while one is still open is skipped.
    for (const runs of [1, 2]) {
      await tileAction(tile(page), 'Wake now');
      await expect.poll(() => runOver(page), { timeout: 30_000 }).toEqual({ earlier: runs, outcome: 'done', reason: null });
      await expect(tile(page)).toHaveAttribute('data-state', 'scheduled', { timeout: 30_000 });
    }
    await expect(tile(page)).toHaveCount(1);

    // Wake in a new conversation, in ⋯, is a one-off: the clock still starts it fresh.
    await tileAction(tile(page), 'Wake in a new conversation');
    await expect.poll(() => earlier(page), { timeout: 30_000 }).toBe(3);
    const [after] = await page.evaluate(() => window.agentBoard.agents.list());
    expect(after!.schedule).toMatchObject({ startsFresh: true });
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
