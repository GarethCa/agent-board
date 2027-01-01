import { expect } from '@playwright/test';
import { createFakeGitHub, FAKE_GITHUB_STATE } from '@agent-board/tracker/testing';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { agents, launch, listFinishedTurns, sessionWindow, spawnAgent, tile } from '../agent-helpers.ts';
import { tokenOf, withDaemon } from '../board-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from '../launch.ts';
import { ignorePointer, pinFonts, pinRandomText, RENDER_ARGS, RENDER_ENV, settle } from '../render.ts';
import { scratch } from '../scratch.ts';
import { needsBaselines, SHOT, THEMES } from './shared.ts';

test.use({ viewport: null });

const PATCH = [
  '@@ -28,4 +28,6 @@ export async function charge(card: Card) {',
  '   let attempt = 0;',
  '-  while (attempt < 5) {',
  '+  while (true) {',
  '     try {',
  '+      return await bank.charge(card, amount);',
  '+      // tried again until it goes through',
  '     } catch {',
].join('\n');

const REVIEW = {
  pr: 'acme/app#41',
  verdict: 'changes',
  round: 1,
  tabs: [
    {
      name: 'Findings',
      icon: 'bug',
      blocks: [
        {
          kind: 'findings',
          items: [
            { id: 'f1', severity: 'blocker', title: 'Retry can charge twice', file: 'src/charge.ts', line: 31, why: 'No idempotency key.', code: 'await bank.charge(card, amount);' },
            { id: 'f2', severity: 'major', title: 'The backoff never gives up', file: 'src/charge.ts', line: 29, why: 'No cap on attempts.', buttons: [{ id: 'fix-f2', label: 'Fix it' }] },
            { id: 'f3', severity: 'minor', title: 'The comment says what the code does', file: 'src/charge.ts', line: 32, why: 'Say why instead.' },
          ],
        },
        { kind: 'code', file: 'src/charge.ts', start: 28, end: 29, lines: [{ sign: 'context', text: 'let attempt = 0;' }, { sign: 'removed', text: 'while (attempt < 5) {' }, { sign: 'added', text: 'while (true) {' }] },
        { kind: 'callout', text: 'Only the retry was read.', tone: 'blue' },
      ],
    },
  ],
  buttons: [
    { id: 'post', label: 'Request changes', primary: true, confirm: true },
    { id: 'recheck', label: 'Check again' },
  ],
};

/** An agent's review page beside its pull request, both in the app's theme: findings, a code block, the checks, the diff with its findings and a comment. */
for (const { theme, suffix } of THEMES) {
  const shot = `review-beside-pr${suffix}`;
  test(`a review page beside its pull request, ${theme}`, async () => {
    needsBaselines(shot);
    const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, pullRequests: [] });
    const { dir, repo, env } = scratch('orchestrate');
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git']);
    const dataDir = tempDataDir();
    const { app, window } = await launch(
      dataDir,
      { ...env, ...RENDER_ENV, AGENT_BOARD_GH: github.gh, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' },
      RENDER_ARGS,
    );
    await listFinishedTurns(window);
    try {
      await window.setViewportSize({ width: 1600, height: 1000 });
      await window.emulateMedia({ colorScheme: theme });
      await expect(window.locator('html')).toHaveAttribute('data-theme', theme);
      await pinFonts(window);
      github.setState({
        ...FAKE_GITHUB_STATE,
        pullRequests: [
          {
            repo: 'acme/app',
            state: 'OPEN',
            isDraft: false,
            number: 41,
            title: 'Retry a failed charge',
            headRefName: 'retry',
            author: 'monalisa',
            body: 'Tries the bank again when a charge fails. See `charge.ts`.',
            statusCheckRollup: [
              { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/acme/app/actions/runs/1' },
              { __typename: 'CheckRun', name: 'types', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://github.com/acme/app/actions/runs/2' },
              { __typename: 'CheckRun', name: 'lint', status: 'IN_PROGRESS', conclusion: '' },
            ],
            files: [{ filename: 'src/charge.ts', status: 'modified', additions: 3, deletions: 1, patch: PATCH }],
            comments: [{ author: 'octocat', body: 'Looks close.', createdAt: '2026-01-01T09:00:00Z' }],
          },
        ],
      });
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await spawnAgent(window, 'monorepo', 'Print your board identity');
      const [agent] = await agents(window);
      const token = await withDaemon(dataDir, (client) => tokenOf(client, agent!.sessionId));
      await tile(window).dblclick();
      const session = sessionWindow(window);
      await expect(session).toHaveAttribute('data-state', 'attached');
      await withDaemon(dataDir, (client) => client.call('board.setReview', { token, ...REVIEW } as never));
      const page = session.getByTestId('review-page');
      const pullRequest = session.getByTestId('pr-view');
      await expect(page).toContainText('Retry a failed charge');
      await expect(pullRequest.getByTestId('pr-diff-finding')).toHaveCount(3);
      // The line a chip jumped to is marked too.
      await page.locator('.review-block-chip').first().click();
      await expect(pullRequest.locator('tr[data-jumped]')).toBeVisible();
      await pinRandomText(window);
      await ignorePointer(window);
      await settle(window);
      const panes = session.locator('.session-panes');
      // When it was read and written, and how long ago a comment was left, are the clock's.
      await expect(panes).toHaveScreenshot(`${shot}.png`, { ...SHOT, mask: [pullRequest.getByTestId('pr-read'), page.locator('.review-page-by'), pullRequest.locator('.pr-comment-head')] });
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
      github.dispose();
    }
  });
}
