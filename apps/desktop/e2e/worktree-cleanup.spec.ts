import { expect } from '@playwright/test';
import { createFakeGitHub, FAKE_GITHUB_STATE, type FakeGitHubPullRequest } from '@agent-board/tracker/testing';
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, spawnAgent, TURN_MS } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, runDesign, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';
import { openSettings } from './settings-helpers.ts';

const git = (repo: string, ...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });

test('with cleaning up turned on, a merged worktree goes and its tile says so, and one with an uncommitted file is listed with why', async () => {
  const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, pullRequests: [] });
  const { dir, repo, env } = scratch('waiting');
  // gh names acme/app from origin.
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, TMPDIR: dir, AGENT_BOARD_GH: github.gh, AGENT_BOARD_PULL_REQUEST_POLL_MS: '200' });
  const agents = () => window.evaluate(() => self.agentBoard.agents.list());
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Fix the login redirect');
    await spawnAgent(window, 'monorepo', 'Tidy the tokens');
    await expect.poll(async () => (await agents()).filter((agent) => agent.state === 'waiting').length, { timeout: TURN_MS }).toBe(2);
    const started = await agents();
    const merged = started.map((agent, index): FakeGitHubPullRequest => {
      git(agent.worktree, 'commit', '-q', '--allow-empty', '-m', 'Its work');
      const head = git(agent.worktree, 'rev-parse', 'HEAD').trim();
      return { repo: 'acme/app', number: 41 + index, title: 'Its work', headRefName: agent.branch, state: 'MERGED', isDraft: false, statusCheckRollup: [], headRefOid: head, commits: [head] };
    });
    const [clean, unsaved] = started;
    writeFileSync(join(unsaved!.worktree, 'notes.txt'), 'Not committed\n');
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: merged });
    await expect.poll(async () => (await agents()).filter((agent) => agent.pullRequests[0]?.state === 'merged').length, { timeout: TURN_MS }).toBe(2);
    for (const { sessionId } of started) await window.evaluate((id) => self.agentBoard.agents.stop(id), sessionId);
    await expect.poll(async () => (await agents()).every((agent) => agent.endedAt !== null), { timeout: TURN_MS }).toBe(true);

    expect(existsSync(clean!.worktree)).toBe(true);
    // Turning it on looks at once, but an agent that has just ended can still count as running something, and the next look
    // is 5 minutes away: so it is turned off and on again until the worktree is gone. Not from Settings, which measures the
    // worktrees as it opens and shows that reading for a minute.
    await expect(async () => {
      await window.evaluate(async () => {
        await self.agentBoard.flowEdges.setSettings({ cleanUpWorktrees: false });
        await self.agentBoard.flowEdges.setSettings({ cleanUpWorktrees: true });
      });
      await expect.poll(() => existsSync(clean!.worktree), { timeout: 5000 }).toBe(false);
    }).toPass({ timeout: TURN_MS });

    // Nothing is left running in it, so its tile is a chip by now: that says so, and so does the full tile it unfolds to.
    const cleanTile = window.locator(`[data-testid="agent-tile"][data-session-id="${clean!.sessionId}"]`);
    await expect(cleanTile).toHaveAttribute('title', /worktree cleaned up/, { timeout: TURN_MS });
    await expect(cleanTile).toHaveAttribute('data-folded');
    if (runDesign() !== 'simplified') await expect(cleanTile.locator('.ui-pill')).toHaveText('cleaned up');
    await window.screenshot({ path: test.info().outputPath('chip.png') });
    await cleanTile.click();
    await expect(cleanTile.getByTestId('tile-cleaned-up')).toHaveText('worktree cleaned up');
    expect(existsSync(join(unsaved!.worktree, 'notes.txt'))).toBe(true);
    await window.screenshot({ path: test.info().outputPath('tile.png') });

    const settings = await openSettings(window, 'advanced.worktrees');
    await expect(settings.getByTestId('clean-up-worktrees')).toBeChecked();
    await expect(settings.getByTestId('worktree-kept')).toContainText('it has 1 uncommitted file', { timeout: TURN_MS });
    await expect(settings.getByTestId('worktree-cleaned')).toHaveCount(1);
    await settings.screenshot({ path: test.info().outputPath('settings.png') });
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    github.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});
