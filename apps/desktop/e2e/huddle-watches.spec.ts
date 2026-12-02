import { expect } from '@playwright/test';
import { connectDaemon } from '@agent-board/daemon/client';
import { daemonPaths } from '@agent-board/daemon/paths';
import { createFakeGitHub, FAKE_GITHUB_STATE, type FakeGitHubPullRequest } from '@agent-board/tracker/testing';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { launch, TURN_MS, zones } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';
import { openSettings } from './settings-helpers.ts';

const git = (repo: string, ...args: string[]) => execFileSync('git', ['-C', repo, ...args]);

const pullRequest = (branch: string, reviews: FakeGitHubPullRequest['reviews'] = []): FakeGitHubPullRequest => ({
  repo: 'acme/app',
  number: 214,
  title: 'Lock out after five tries',
  headRefName: branch,
  state: 'OPEN',
  isDraft: false,
  statusCheckRollup: [],
  reviews,
});

// Its card opened in place, and its terminal: the header's pull request, watches and Watches menu are the same in each.
// At rest a huddle is an ordinary agent tile, with no watches on its face: they show once it is opened.
for (const view of ['opened card', 'terminal'] as const) {
  test(`a huddle's watches, from its ${view}: off until turned on in its Watches menu, a new review news in it with Read, and Read clears it`, async () => {
    const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, pullRequests: [] });
    const { dir, repo, env } = scratch('waiting');
    // gh names acme/app from origin.
    git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, { ...env, TMPDIR: dir, AGENT_BOARD_GH: github.gh, AGENT_BOARD_PULL_REQUEST_POLL_MS: '200' });
    const daemon = await connectDaemon(daemonPaths(dataDir).socket);
    try {
      await pickFolderNext(app, repo);
      await browseForZone(window);
      const [zone] = await zones(window);
      if (view === 'terminal') {
        // Huddles rest as their card unless Settings says their terminal.
        const settings = await openSettings(window, 'board.tiles');
        const card = settings.getByRole('group', { name: 'Huddles open as' }).getByRole('button', { name: 'Terminal' });
        await card.click();
        await expect(card).toHaveAttribute('aria-pressed', 'true');
        await settings.close();
      }
      // The window has no way to start a huddle's chat yet: it starts as an agent's own `new` would.
      const chat = await daemon.call('agent.spawn', { zoneId: zone!.id, name: 'chat', huddleChat: true, cols: 120, rows: 40 });
      const card = window.locator('[data-huddle]');
      const huddle = window.locator(`[data-testid="expanded-tile"][data-session-id="${chat.sessionId}"]`);
      if (view === 'opened card') {
        await expect(card).toHaveAttribute('data-session-id', chat.sessionId, { timeout: TURN_MS });
        await card.hover();
        await card.getByRole('button', { name: 'Expand' }).click();
      }
      await expect(huddle).toHaveAttribute('data-session-id', chat.sessionId, { timeout: TURN_MS });
      await expect(huddle).toHaveAttribute('data-huddle-open', view === 'terminal' ? 'terminal' : 'card', { timeout: TURN_MS });
      if (view === 'opened card') {
        // Opened in place, the view follows it clear of the minimap: its footer, where the one ask goes, shows.
        const minimap = (await window.locator('.board-minimap').boundingBox())!;
        await expect
          .poll(async () => {
            const box = (await huddle.boundingBox())!;
            return box.x + box.width <= minimap.x || box.y + box.height <= minimap.y;
          }, { timeout: TURN_MS })
          .toBe(true);
      }

      github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [pullRequest(chat.branch)] });
      await expect(huddle.getByTestId('huddle-pr')).toHaveText('#214', { timeout: TURN_MS });
      // Nothing is on by default: no watch icons.
      await expect(huddle.getByTestId('huddle-watch-icon')).toHaveCount(0);

      await huddle.hover();
      await huddle.getByRole('button', { name: 'Watches' }).click();
      const menu = window.getByRole('dialog', { name: 'What chat watches' });
      await expect(menu).toContainText('It never approves or merges.');
      // Its switch follows the daemon's answer, so it is clicked, not checked.
      await menu.getByRole('switch', { name: 'Human reviews: on tile' }).click();
      await expect(menu.getByRole('switch', { name: 'Human reviews: on tile' })).toBeChecked({ timeout: TURN_MS });
      await expect(menu.getByRole('switch', { name: 'Human reviews: tell chat' })).not.toBeChecked();
      await expect(huddle.locator('[data-testid="huddle-watch-icon"][data-kind="reviews"]')).toBeVisible({ timeout: TURN_MS });
      await expect.poll(() => window.evaluate(async (id) => (await self.agentBoard.agents.list()).find((agent) => agent.sessionId === id)?.watch?.checkedAt ?? null, chat.sessionId), { timeout: TURN_MS }).not.toBeNull();

      // A review lands; changing the pace reads the pull request at once, as a push does.
      github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [pullRequest(chat.branch, [{ author: 'sam', state: 'CHANGES_REQUESTED', body: 'Cap the retries.', submittedAt: '2026-11-14T11:02:00Z' }])] });
      await menu.getByRole('button', { name: '2 min' }).click();
      const news = menu.getByTestId('huddle-watches-news');
      await expect(news).toContainText('sam requested changes', { timeout: TURN_MS });
      await expect(huddle.locator('[data-testid="huddle-watch-icon"][data-kind="reviews"]')).toHaveAttribute('data-tone', 'new');

      await news.getByRole('button', { name: 'Read' }).click();
      await expect(news).toBeHidden({ timeout: TURN_MS });
      await expect(huddle.locator('[data-testid="huddle-watch-icon"][data-kind="reviews"]')).toHaveAttribute('data-tone', 'quiet');
      // The watches only read: no review, approval or merge went to GitHub.
      expect(github.calls().filter((call) => call.args.includes('POST') || call.args.includes('merge') || call.args.includes('review'))).toEqual([]);
    } finally {
      daemon.close();
      await app.close();
      await removeDataDir(dataDir);
      github.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
