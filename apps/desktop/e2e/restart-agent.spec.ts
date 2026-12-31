import { expect, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { agents, expandedTile, launch, liveSessions, pressAgain, setClickOpens, SHELL_ENV, spawnAgent, tile, tileAction } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';
import { showTileParts } from './settings-helpers.ts';

const expandedScreen = (page: Page) => expandedTile(page).getByTestId('session-terminal').locator('.xterm-rows');

test('an agent that exits drops its pane into a shell in its worktree, and Wake brings the agent back there, asking first while the shell runs something', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await showTileParts(window, ['statePill']);
    await setClickOpens(window, 'Expand in place');
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await expect(tile(window)).toHaveAttribute('data-state', 'waiting');
    const [agent] = await agents(window);

    // Quit claude at its prompt, as the user would.
    await tile(window).dblclick();
    await expect(expandedScreen(window)).toContainText('Which database should I use');
    await expandedTile(window).getByTestId('session-terminal').click();
    await window.keyboard.press('Control+D');

    // Its pane drops into a shell, marked as such, under the agent's last output.
    const banner = expandedTile(window).getByTestId('agent-exit-banner');
    await expect(banner).toContainText('Done. Wake carries on this conversation.');
    await expect(expandedTile(window).getByTestId('expanded-tile-shell')).toHaveText('ended · shell');
    await expect(expandedScreen(window)).toContainText('Which database should I use');
    // Typing works straight away, in the agent's worktree.
    await expandedTile(window).getByTestId('session-terminal').click();
    await window.keyboard.type('pwd');
    await window.keyboard.press('Enter');
    await expect(expandedScreen(window)).toContainText(agent!.cwd);

    // Something running in the shell: Wake from the tile's menu asks before it ends the shell.
    await window.keyboard.type("printf 'st%s\\n' arted; sleep 60");
    await window.keyboard.press('Enter');
    await expect(expandedScreen(window)).toContainText('started');
    // Wake over the pane asks in its place, and the second press of a double never answers that.
    await banner.getByTestId('restart-agent').click();
    const busy = banner.getByTestId('restart-agent-busy');
    const anyway = (await busy.getByRole('button', { name: 'Wake anyway' }).boundingBox())!;
    await window.mouse.move(anyway.x + anyway.width / 2, anyway.y + anyway.height / 2);
    await pressAgain(window);
    await expect(busy).toBeVisible();
    expect((await agents(window))[0]!.endedAt).not.toBeNull();
    await busy.getByRole('button', { name: 'Cancel' }).click();
    await expandedTile(window).locator('.session-window-head-fill').click();
    await window.keyboard.press('Escape');
    await expect(expandedTile(window)).toHaveCount(0);
    // Its tile says it ended, and how, in its state pill: no Restart row pushes its footer out of it.
    await expect(tile(window).locator('.hybrid-tile-footer .ui-pill')).toHaveText('ended · exit 0');
    await expect(tile(window).getByTestId('restart-agent')).toHaveCount(0);
    const [footer, card] = [await tile(window).locator('.hybrid-tile-footer').boundingBox(), await tile(window).boundingBox()];
    expect(footer!.y + footer!.height, 'footer bottom').toBeLessThanOrEqual(card!.y + card!.height + 0.5);
    await tileAction(tile(window), 'Wake');
    const confirm = window.getByRole('alertdialog', { name: 'Wake it?' });
    await expect(confirm).toContainText('running something');
    await confirm.getByRole('button', { name: 'Wake anyway' }).click();

    // The shell goes, and the agent carries on its conversation in a live session of its own, in the same pane.
    await expect(confirm).toBeHidden();
    await expect.poll(async () => {
      const [restarted] = await agents(window);
      return { endedAt: restarted!.endedAt, shellSessionId: restarted!.shellSessionId };
    }).toEqual({ endedAt: null, shellSessionId: null });
    expect((await liveSessions(window)).map((session) => session.id)).toContain(agent!.sessionId);
    await tile(window).dblclick();
    await expect(expandedTile(window).getByTestId('agent-exit-banner')).toBeHidden();
    await expect(expandedTile(window).getByTestId('expanded-tile-shell')).toHaveCount(0);
    await expect(expandedScreen(window)).toContainText('Which database should I use');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
