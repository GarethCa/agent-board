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

// Expanded in place, and resting open in its terminal: the header's watches, and its ⋯'s pull request and Watches…, are the same in each.
// At rest a huddle is an ordinary agent tile, with no watches on its face: they show once it is opened.
for (const view of ['expanded', 'terminal'] as const) {
  test(`a huddle's watches, from its ${view} view: off until turned on in its Watches menu, a new review news in it with Read, and Read clears it`, async () => {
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
      if (view === 'expanded') {
        await expect(card).toHaveAttribute('data-session-id', chat.sessionId, { timeout: TURN_MS });
        await card.hover();
        await card.getByRole('button', { name: 'Expand' }).click();
      }
      await expect(huddle).toHaveAttribute('data-session-id', chat.sessionId, { timeout: TURN_MS });
      await expect(huddle).toHaveAttribute('data-huddle-open', view, { timeout: TURN_MS });
      if (view === 'expanded') {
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
      await expect
        .poll(() => window.evaluate(async (id) => (await self.agentBoard.agents.list()).find((agent) => agent.sessionId === id)?.pullRequests.length ?? 0, chat.sessionId), { timeout: TURN_MS })
        .toBe(1);
      // Nothing is on by default: no watch icons.
      await expect(huddle.getByTestId('huddle-watch-icon')).toHaveCount(0);

      // Its pull request and its Watches… are in its header's ⋯, not chips of their own.
      await expect(huddle.getByTestId('huddle-pr')).toHaveCount(0);
      await huddle.hover();
      const more = huddle.getByRole('button', { name: 'More', exact: true });
      await more.click();
      await expect(window.getByRole('menuitem', { name: /^PR #214/ })).toBeVisible();
      // Picked from the keyboard, its Watches… leaves the focus in the sheet it opens, under the ⋯.
      await window.getByRole('menuitem', { name: /^Watches…/ }).focus();
      await window.keyboard.press('Enter');
      const menu = window.getByRole('dialog', { name: 'What chat watches' });
      await expect(menu).toContainText('It never approves or merges.');
      await expect.poll(() => menu.evaluate((sheet) => sheet.contains(document.activeElement)), { timeout: TURN_MS }).toBe(true);
      const button = (await more.boundingBox())!;
      const sheet = (await menu.boundingBox())!;
      expect(sheet.y).toBeGreaterThanOrEqual(button.y + button.height);
      expect(Math.abs(sheet.x + sheet.width - (button.x + button.width))).toBeLessThan(24);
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
      // Esc closes it, and the ⋯ it hangs from has the focus back.
      await window.keyboard.press('Escape');
      await expect(menu).toBeHidden();
      await expect(more).toBeFocused();
      if (view === 'terminal') {
        // A click into its terminal closes the sheet, and the terminal keeps the focus: the ⋯ takes it back only from nowhere.
        await huddle.hover();
        await more.click();
        await window.getByRole('menuitem', { name: /^Watches…/ }).click();
        await expect(menu).toBeVisible();
        // Its top left, clear of the sheet under the ⋯ at its top right.
        await huddle.getByTestId('session-terminal').first().click({ position: { x: 24, y: 24 } });
        await expect(menu).toBeHidden();
        // A settle, not a wait for something: the sheet hands the focus on a moment after it closes, so the focus is
        // checked once that moment has passed. Which closes take it to ⋯ is unit-tested with `focusBackOnClose`.
        await window.evaluate(() => new Promise((done) => setTimeout(done, 100)));
        await expect(huddle.locator('.xterm-helper-textarea').first()).toBeFocused();
      }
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
