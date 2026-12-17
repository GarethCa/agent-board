import { expect, type Page } from '@playwright/test';
import { issueBranchName } from '@agent-board/tracker';
import { createFakeGitHub, FAKE_GITHUB_STATE, type FakeGitHubPullRequest, createTempKeychain } from '@agent-board/tracker/testing';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test, connectedDaemonPid, launchApp, pickFolderNext, removeDataDir, tempDataDir, browseForZone } from './launch.ts';
import { agents, expectCardBesideTile, LINEAR_API_KEY, listFinishedTurns, serveLinearFixtures, openIssues, setZoneTracker, tileAction, untilStarted } from './agent-helpers.ts';
import { scratch } from './scratch.ts';
import { showTileParts } from './settings-helpers.ts';

const tile = (window: Page, sessionId: string) =>
  window.locator(`[data-testid="agent-tile"][data-session-id="${sessionId}"]`);

test('a zone connects to Linear, an agent starts from an issue on its branch, and another is linked to an issue', async () => {
  // The key goes to a throwaway keychain file, which only macOS has. Elsewhere the store is the user's own (the Secret
  // Service on Linux), which tests never touch.
  test.skip(process.platform !== 'darwin', 'needs a throwaway macOS keychain');
  // Only the fixtures' `subject` is relied on, so this holds however they were recorded.
  const { subject, interactions, server: linear } = await serveLinearFixtures();
  const { scope, knownIssue, searchTerm } = subject;
  const listed = interactions.find((i) => JSON.stringify(i.request.body).includes('issues(filter'))!.response.body as {
    data: { issues: { nodes: unknown[] } };
  };
  const branch = issueBranchName(knownIssue);
  const keychain = createTempKeychain();
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const app = await launchApp(dataDir, {
    ...env,
    AGENT_BOARD_LINEAR_API_URL: linear.url,
    AGENT_BOARD_KEYCHAIN: keychain.path,
  });
  try {
    const window = await app.firstWindow();
    await connectedDaemonPid(window);
    await showTileParts(window, ['chips', 'branchAlways']);
    await pickFolderNext(app, repo);
    await browseForZone(window);

    execFileSync('security', ['add-generic-password', '-s', 'agent-board', '-a', 'other-account', '-w', 'keep-me', keychain.path]);

    // Pick the zone's team: the first time, Linear wants an API key.
    const zoneTab = window.getByTestId('zone-tab');
    await zoneTab.getByRole('button', { name: 'Zone tracker' }).click();
    const trackerDialog = window.getByRole('dialog', { name: 'Zone tracker' });
    await trackerDialog.getByLabel('Linear API key').fill(LINEAR_API_KEY);
    await trackerDialog.getByRole('button', { name: 'Connect' }).click();
    await expect(trackerDialog.getByLabel('Linear team')).toHaveValue(scope);
    await trackerDialog.getByRole('button', { name: 'Save' }).click();
    await expect(trackerDialog).toBeHidden();
    await expect(zoneTab.getByRole('button', { name: 'Zone tracker' })).toHaveText(scope);

    // The key is in the keychain, and nowhere in the database.
    const stored = execFileSync(
      'security',
      ['find-generic-password', '-s', 'agent-board', '-a', 'linear', '-w', keychain.path],
      {
        encoding: 'utf8',
      },
    );
    expect(stored.trim()).toBe(LINEAR_API_KEY);
    for (const file of readdirSync(dataDir).filter((name) => name.includes('.db'))) {
      expect(readFileSync(join(dataDir, file)).includes(LINEAR_API_KEY)).toBe(false);
    }

    // The key can be taken out again: the dialog asks for one the next time, and the keychain no longer holds it.
    await zoneTab.getByRole('button', { name: 'Zone tracker' }).click();
    await trackerDialog.getByRole('button', { name: 'Disconnect' }).click();
    await expect(trackerDialog.getByLabel('Linear API key')).toBeVisible();
    // Only Linear's key went: another account's entry in the keychain stays.
    expect(
      execFileSync('security', ['find-generic-password', '-s', 'agent-board', '-a', 'other-account', '-w', keychain.path], { encoding: 'utf8' }).trim(),
    ).toBe('keep-me');
    expect(() =>
      execFileSync('security', ['find-generic-password', '-s', 'agent-board', '-a', 'linear', '-w', keychain.path], { stdio: 'pipe' }),
    ).toThrow();
    await trackerDialog.getByLabel('Linear API key').fill(LINEAR_API_KEY);
    await trackerDialog.getByRole('button', { name: 'Connect' }).click();
    await trackerDialog.getByRole('button', { name: 'Save' }).click();
    await expect(trackerDialog).toBeHidden();

    // Start an agent from an issue.
    await zoneTab.getByRole('button', { name: 'New agent' }).click();
    const newAgent = window.getByRole('dialog', { name: 'New agent' });
    const card = await openIssues(newAgent);
    const issues = card.getByRole('listbox', { name: 'Issues' });
    await expect(issues.getByRole('option')).toHaveCount(listed.data.issues.nodes.length);
    await card.getByLabel('Search issues').fill(searchTerm);
    await expect(issues.getByRole('option').first()).toContainText(knownIssue.id);
    await issues.getByRole('option').filter({ hasText: knownIssue.id }).click();
    // Its pick closes the card and heads the task, which has the cursor for anything to add.
    await expect(card).toBeHidden();
    await expect(newAgent.getByLabel('Task')).toBeFocused();
    await expect(newAgent.getByTestId('selected-issue')).toContainText(knownIssue.id);
    await newAgent.getByRole('button', { name: 'Start' }).click();
    await expect(newAgent).toBeHidden();
    await untilStarted(window);

    const [fromIssue] = await agents(window);
    expect(fromIssue!.branch).toBe(branch);
    expect(branch).toMatch(new RegExp(`^${knownIssue.id.toLowerCase()}-`));
    expect(
      execFileSync('git', ['-C', fromIssue!.worktree, 'branch', '--show-current'], { encoding: 'utf8' }).trim(),
    ).toBe(fromIssue!.branch);
    // It starts as a ticket, whose card leads its about line with its issue's id.
    const first = tile(window, fromIssue!.sessionId);
    await expect(first.getByTestId('ticket-id')).toContainText(knownIssue.id);
    // Its issue's card sits beside it, joined by the "issue brief" edge.
    await expectCardBesideTile(window, knownIssue.id, first);
    // Its title is the id's tooltip.
    expect(await first.getByTestId('ticket-id').getAttribute('title')).toContain(knownIssue.title);

    // Link a second agent to the issue from its tile.
    await zoneTab.getByRole('button', { name: 'New agent' }).click();
    await newAgent.getByLabel('Task').fill('Look around');
    await newAgent.getByRole('button', { name: 'Start' }).click();
    await expect(newAgent).toBeHidden();
    await untilStarted(window);
    const second = (await agents(window)).find((agent) => agent.sessionId !== fromIssue!.sessionId)!;
    const secondTile = tile(window, second.sessionId);
    await expect(secondTile.getByTestId('ticket-id')).toHaveCount(0);
    await tileAction(secondTile, 'Link issue', 'Settings');
    const linkDialog = window.getByRole('dialog', { name: 'Link issue' });
    await linkDialog.getByRole('option').filter({ hasText: knownIssue.id }).click();
    await linkDialog.getByRole('button', { name: 'Link', exact: true }).click();
    await expect(linkDialog).toBeHidden();
    await expect(secondTile.getByTestId('ticket-id')).toContainText(knownIssue.id);
    // Its branch stays the one it started on.
    await expect(secondTile).toContainText(second.branch);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
    keychain.remove();
    await linear.close();
  }
});

test('a zone takes its issues from a GitHub repo through gh, an agent starts from one, and its tile shows its PRs', async () => {
  const github = createFakeGitHub();
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const app = await launchApp(dataDir, { ...env, AGENT_BOARD_GH: github.gh, AGENT_BOARD_PULL_REQUEST_POLL_MS: '200' });
  try {
    const window = await app.firstWindow();
    await connectedDaemonPid(window);
    await showTileParts(window, ['chips', 'statePill']);
    // Its waiting pill, which sets how many PR chips fold, reads as needing you once Needs you lists finished turns.
    await listFinishedTurns(window);
    await pickFolderNext(app, repo);
    await browseForZone(window);

    // GitHub never asks for a token: gh is already logged in.
    await setZoneTracker(
      window,
      'monorepo',
      async (dialog) => {
        await dialog.getByLabel('Tracker').selectOption('github');
        await dialog.getByLabel('GitHub repo').fill('Acme/App');
      },
      'acme/app',
    );

    await window.getByTestId('zone-tab').getByRole('button', { name: 'New agent' }).click();
    const newAgent = window.getByRole('dialog', { name: 'New agent' });
    const issues = (await openIssues(newAgent)).getByRole('listbox', { name: 'Issues' });
    await expect(issues.getByRole('option')).toHaveCount(2);
    await issues.getByRole('option').filter({ hasText: '#34' }).click();
    await newAgent.getByRole('button', { name: 'Start' }).click();
    await expect(newAgent).toBeHidden();
    await untilStarted(window);

    const [agent] = await agents(window);
    expect(agent!.branch).toBe('gh-34-fix-the-login-redirect');
    const agentTile = tile(window, agent!.sessionId);
    await expect(agentTile.getByTestId('ticket-id')).toContainText('#34');
    // GitHub zones get the card too, beside the tile.
    await expectCardBesideTile(window, '#34', agentTile);
    await expect(agentTile.getByTestId('tile-pr')).toHaveCount(0);

    // The agent opens a PR from its branch; its checks fail.
    const pullRequest = (number: number, fields: Partial<FakeGitHubPullRequest> = {}): FakeGitHubPullRequest => ({
      repo: 'acme/app',
      number,
      title: 'Fix the login redirect',
      headRefName: agent!.branch,
      state: 'OPEN',
      isDraft: false,
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'check', status: 'COMPLETED', conclusion: 'FAILURE' }],
      ...fields,
    });
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [pullRequest(41)] });
    const pr = agentTile.getByTestId('tile-pr');
    await expect(pr).toHaveText('#41');
    await expect(pr).toHaveAttribute('data-state', 'open');
    await expect(pr).toHaveAttribute('data-checks', 'failing');

    // Its turn ends with a question: from here its footer holds its waiting mark and its Open button, seen or not, so
    // the PR chips below are counted against them. Under load the turn can end late. (That the fold measures again when
    // only the mark changes is a unit test, of footerFoldKey: here the PR chips change too.)
    await expect.poll(async () => (await agents(window))[0]!.state).toBe('waiting');

    // Clicking it opens the PR in a PR tab of the agent's window (pr-tab.spec.ts), whose GitHub button opens it in the
    // browser (stubbed here). The window stays open over the tile: what follows reads the tile's chips, not clicks them.
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { opened?: string[] }).opened = opened;
      shell.openExternal = async (url: string) => void opened.push(url);
    });
    // Beside the waiting mark and Open, one PR chip fits or folds into the +N by a few pixels of type: from
    // either it opens the same PR tab.
    const plus = agentTile.getByTestId('tile-folded');
    await expect(pr.filter({ visible: true }).or(plus.filter({ visible: true }))).toBeVisible();
    if (await pr.isVisible()) await pr.click();
    else {
      await plus.click();
      await window.getByTestId('tile-folded-row').filter({ hasText: /^#41 / }).click();
    }
    const prView = window.getByTestId('pr-view');
    await prView.getByRole('button', { name: 'GitHub' }).click();
    await expect
      .poll(() => app.evaluate(() => (globalThis as { opened?: string[] }).opened))
      .toEqual(['https://github.com/acme/app/pull/41']);

    // The footer is one line. Two PRs have chips and the third folds into its +N; the chips that don't fit beside its
    // waiting mark and its Open button fold too (the mark and the button never fold). However many fit, no PR is lost:
    // each is a chip or named in the +N's label (its list, a click away, is in tile-chip-overflow.spec.ts: the PR tab
    // stays open over this tile).
    github.setState({
      ...FAKE_GITHUB_STATE,
      pullRequests: [pullRequest(44, { isDraft: true }), pullRequest(43, { state: 'MERGED' }), pullRequest(41)],
    });
    await expect(agentTile.getByTestId('tile-pr')).toHaveText(['#44', '#43']);
    await expect(plus).toHaveAttribute('aria-label', /^\d more: .*#41 /s);
    await expect
      .poll(async () => {
        const shown = await agentTile.getByTestId('tile-pr').filter({ visible: true }).allTextContents();
        const folded = (await plus.getAttribute('aria-label'))?.match(/#\d+/g) ?? [];
        return [...shown, ...folded].sort();
      })
      .toEqual(['#41', '#43', '#44']);

    // The agent commits and pushes onto another branch's PR, as a fix agent cut from it does: its tile shows
    // that PR, marked as pushed to, open and once merged. It is only shown: the agent has no PR of its own to merge.
    const inWorktree = (...args: string[]) => execFileSync('git', ['-C', agent!.worktree, ...args]);
    const mirror = join(dir, 'mirror.git');
    inWorktree('init', '--quiet', '--bare', mirror);
    inWorktree('remote', 'add', 'mirror', mirror);
    inWorktree('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'fix');
    inWorktree('push', '--quiet', 'mirror', 'HEAD:gh-30-the-original-fix');
    const pushedTo = pullRequest(30, { headRefName: 'gh-30-the-original-fix', statusCheckRollup: [] });
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [pushedTo] });
    await expect(agentTile.getByTestId('tile-pr')).toHaveText(['#30']);
    await expect(agentTile.getByTestId('tile-pr')).toHaveAttribute('data-state', 'open');
    await expect(agentTile.getByTestId('tile-pr')).toHaveAttribute('data-pushed', 'true');
    await expect(agentTile.getByTestId('tile-pr')).toHaveAttribute('aria-label', 'Pushed to pull request #30, open, no checks');
    expect((await agents(window))[0]!.pullRequests).toEqual([]);
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [{ ...pushedTo, state: 'MERGED' }] });
    await expect(agentTile.getByTestId('tile-pr')).toHaveAttribute('data-state', 'merged');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
    github.dispose();
  }
});

test("a zone's issue picker narrows to a GitHub Project and one of its milestones, and remembers it", async () => {
  const github = createFakeGitHub();
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const app = await launchApp(dataDir, { ...env, AGENT_BOARD_GH: github.gh });
  try {
    const window = await app.firstWindow();
    await connectedDaemonPid(window);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await setZoneTracker(
      window,
      'monorepo',
      async (dialog) => {
        await dialog.getByLabel('Tracker').selectOption('github');
        await dialog.getByLabel('GitHub repo').fill('acme/app');
      },
      'acme/app',
    );

    const openPicker = async () => {
      await window.getByTestId('zone-tab').getByRole('button', { name: 'New agent' }).click();
      const dialog = window.getByRole('dialog', { name: 'New agent' });
      const card = await openIssues(dialog);
      return { dialog, card, project: card.getByLabel('Project or milestone'), issues: card.getByRole('listbox', { name: 'Issues' }).getByRole('option') };
    };
    const first = await openPicker();
    // The whole repo first, then each project with its milestones under it.
    await expect(first.project.locator('option:checked')).toHaveText('All of acme/app');
    await expect(first.project.locator('optgroup')).toHaveAttribute('label', 'Roadmap');
    await expect(first.issues).toHaveCount(2);

    // The project holds issues of another repo too; only this repo's are listed.
    await first.project.selectOption({ label: 'All of Roadmap' });
    await expect(first.issues).toHaveText([/#34/, /#12/]);
    await first.project.selectOption({ label: 'v1.0' });
    await expect(first.issues).toHaveText([/#12/]);
    await first.card.getByLabel('Search issues').fill('login');
    await expect(first.card.getByText('No issues found')).toBeVisible();
    // Escape closes the card alone; the next one closes New agent.
    await window.keyboard.press('Escape');
    await expect(first.card).toBeHidden();
    await expect(first.dialog).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(first.dialog).toBeHidden();

    // The zone remembers its choice.
    const again = await openPicker();
    await expect(again.project.locator('option:checked')).toHaveText('v1.0');
    await expect(again.issues).toHaveText([/#12/]);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
    github.dispose();
  }
});
