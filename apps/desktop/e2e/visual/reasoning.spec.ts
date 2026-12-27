import { expect } from '@playwright/test';
import { rmSync } from 'node:fs';
import { launch, listFinishedTurns, openSubmenu, pickInChip, spawnAgent, tile, TURN_MS, zoneNamed } from '../agent-helpers.ts';
import { test, pickFolderNext, removeDataDir, tempDataDir, browseForZone } from '../launch.ts';
import { RENDER_ARGS, RENDER_ENV, VIEWPORT, ignorePointer, pinFonts, pinRandomText, settle } from '../render.ts';
import { scratch } from '../scratch.ts';
import { SHOT, needsBaselines, shootAtRest } from './shared.ts';

test.use({ viewport: null });

// A reasoning effort where it is picked: New agent's Reasoning chip with a level, and a running agent's ⋯ › Reasoning,
// its levels saying what the outer ones cost. Its badges on tiles are in the tile gallery's shots.
test('the Reasoning chip with a level picked, and a running agent’s Reasoning submenu', async () => {
  needsBaselines('new-agent-reasoning', 'agent-menu-reasoning');
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
  await listFinishedTurns(window);
  try {
    await window.setViewportSize(VIEWPORT);
    await pinFonts(window);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });

    await zoneNamed(window, 'monorepo').getByRole('button', { name: 'New agent' }).click();
    const form = window.getByRole('dialog', { name: 'New agent' });
    await expect(form.getByRole('button', { name: 'Reasoning: Default' })).toHaveText('Reasoning');
    await pickInChip(form, 'Reasoning', 'High');
    await expect(form.getByRole('button', { name: 'Reasoning: High' })).toHaveText('High');
    await shootAtRest(window, form, 'new-agent-reasoning.png');
    await form.getByRole('button', { name: 'Cancel' }).click();
    await expect(form).toBeHidden();

    await tile(window).getByRole('button', { name: 'More', exact: true }).click();
    await openSubmenu(window, 'Agent');
    await window.getByRole('menuitem', { name: /^Reasoning/ }).focus();
    await window.keyboard.press('ArrowRight');
    await expect(window.getByRole('menuitem', { name: /^Max/ })).toBeVisible();
    await pinRandomText(window);
    const restorePointer = await ignorePointer(window);
    await settle(window);
    await expect.soft(window.locator('body')).toHaveScreenshot('agent-menu-reasoning.png', {
      ...SHOT,
      // The Copy rows show this run's branch, worktree and session id.
      mask: [window.getByRole('menuitem', { name: /^(Branch name|Worktree path|Session id)/ }).locator('.ui-menu-detail')],
    });
    await restorePointer();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
