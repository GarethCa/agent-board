import { expect, type Locator } from '@playwright/test';
import { GRID_ORIGIN } from '@agent-board/daemon/board-layout';
import { createFakeGitHub } from '@agent-board/tracker/testing';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { agents, launch, openIssues, pickInChip, setZoneTracker, zoneNamed } from '../agent-helpers.ts';
import { test, addEmptyZone, pickFolderNext, removeDataDir, tempDataDir } from '../launch.ts';
import { RENDER_ARGS, RENDER_ENV, VIEWPORT, ignorePointer, pinFonts, settle } from '../render.ts';
import { scratch } from '../scratch.ts';
import { SHOT, needsBaselines } from './shared.ts';

test.use({ viewport: null });

// Each card a chip of New agent opens, over the pop-up in the smallest window the app has: in a group, where each has
// the most fields it can.
test('New agent’s cards in the smallest window: branch, issue, launch settings, reviews and checkout', async () => {
  needsBaselines(...['branch', 'issue', 'launch', 'reviews', 'checkout'].map((card) => `new-agent-card-${card}`));
  const github = createFakeGitHub();
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, AGENT_BOARD_GH: github.gh }, RENDER_ARGS);
  try {
    await pinFonts(window);
    await addEmptyZone(window, 'Payments');
    await setZoneTracker(
      window,
      'Payments',
      async (dialog) => {
        await dialog.getByLabel('Tracker').selectOption('github');
        await dialog.getByLabel('GitHub repo').fill('acme/app');
      },
      'acme/app',
    );
    await zoneNamed(window, 'Payments').getByRole('button', { name: 'New agent' }).click();
    const form = window.getByRole('dialog', { name: 'New agent' });
    await window.setViewportSize({ width: 640, height: 480 });
    await pickFolderNext(app, repo);
    await form.getByRole('button', { name: /^Repo:/ }).click();
    await window.getByRole('menuitem', { name: /^Browse…/ }).click();

    const cardNamed = (name: string) => window.getByRole('dialog', { name, exact: true });
    const shoot = async (name: string, card: Locator) => {
      await expect(card).toBeVisible();
      // Off the chip it was opened from, whose hover fill may or may not have gone by the time of the shot.
      await window.mouse.move(4, 4);
      const restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(`new-agent-card-${name}.png`, SHOT);
      await restorePointer();
      await window.keyboard.press('Escape');
      await expect(card).toBeHidden();
    };

    await form.getByRole('button', { name: /^New branch from/ }).click();
    await cardNamed('Branch').getByRole('textbox', { name: 'Base branch' }).fill('main');
    await shoot('branch', cardNamed('Branch'));

    const issues = await openIssues(form);
    await expect(issues.getByRole('option').filter({ hasText: '#34' })).toBeVisible();
    await shoot('issue', issues);

    await form.getByRole('button', { name: 'Launch settings' }).click();
    await cardNamed('Launch settings').getByRole('textbox').fill('LOG_LEVEL=debug');
    await shoot('launch', cardNamed('Launch settings'));

    await pickInChip(form, 'Role', 'Reviewer');
    await form.getByRole('button', { name: /^Reviews/ }).click();
    await shoot('reviews', cardNamed('Reviews'));

    await pickInChip(form, 'Role', 'Orchestrator');
    await form.getByRole('button', { name: /^In the main checkout/ }).click();
    await cardNamed('Checkout').getByRole('button', { name: 'New worktree' }).click();
    await cardNamed('Checkout').getByRole('textbox', { name: 'New branch' }).fill('ledger-crew');
    await shoot('checkout', cardNamed('Checkout'));
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('New agent in a group, dark, with its repo chip locked to the repo of the agent it reviews', async () => {
  needsBaselines('new-agent-locked-repo-dark');
  const { dir, repo, env } = scratch('waiting');
  const ledger = join(dir, 'ledger');
  execFileSync('git', ['clone', '--quiet', repo, ledger]);
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: 'dark' }, RENDER_ARGS);
  try {
    await window.setViewportSize(VIEWPORT);
    await window.emulateMedia({ colorScheme: 'dark' });
    await pinFonts(window);
    await addEmptyZone(window, 'Payments');
    // Where the first tile goes, below the zone's tab: one over the tab would take the press on its New agent.
    await window.evaluate(async ({ path, position }) => {
      const [zone] = await self.agentBoard.zones.list();
      await self.agentBoard.agents.start({ zoneId: zone!.id, harness: 'claude', repo: { path }, branch: 'ledger-totals', name: 'Builder', prompt: 'Build it', position, cols: 120, rows: 32 });
    }, { path: ledger, position: GRID_ORIGIN });
    await expect.poll(async () => (await agents(window)).map((agent) => agent.name)).toEqual(['Builder']);
    await zoneNamed(window, 'Payments').getByRole('button', { name: 'New agent' }).click();
    const form = window.getByRole('dialog', { name: 'New agent' });
    await pickInChip(form, 'Role', 'Reviewer');
    await expect(form.getByRole('button', { name: 'Repo: ledger' })).toHaveAttribute('aria-disabled', 'true');
    const restorePointer = await ignorePointer(window);
    await settle(window);
    await expect.soft(form).toHaveScreenshot('new-agent-locked-repo-dark.png', SHOT);
    await restorePointer();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
