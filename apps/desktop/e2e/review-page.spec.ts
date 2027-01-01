import { expect, type Page } from '@playwright/test';
import { createFakeGitHub, FAKE_GITHUB_STATE } from '@agent-board/tracker/testing';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { agents, launch, screen, sessionWindow, spawnAgent, tile } from './agent-helpers.ts';
import { tokenOf, withDaemon } from './board-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

const PR = 'acme/app#41';
const showing = (page: Page) => sessionWindow(page).locator('[data-testid="session-tab-view"]:not([hidden])');

/** A file of `lines` added lines, the last ones far below what a pane shows at once. */
const patch = (lines: number) => [`@@ -0,0 +1,${lines} @@`, ...Array.from({ length: lines }, (_, at) => `+const line${at + 1} = ${at + 1};`)].join('\n');

const review = {
  pr: PR,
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
            { id: 'f1', severity: 'blocker', title: 'Retry can charge twice', file: 'src/charge.ts', line: 88, why: 'No idempotency key.', code: 'await bank.charge(card, amount);' },
            { id: 'f2', severity: 'major', title: 'The backoff never gives up, so a bank outage keeps every process retrying', file: 'src/charge.ts', line: 31, why: 'No cap on attempts.', buttons: [{ id: 'fix-f2', label: 'Fix it' }] },
          ],
        },
      ],
    },
    {
      name: 'Notes',
      icon: 'eye',
      blocks: [
        { kind: 'markdown', text: 'Waits longer each time, from `retry.ts`. See the [notes](https://example.com/retry).\n\n```ts\nconst wait = 2 ** attempt * 100;\n```' },
        { kind: 'code', file: 'src/charge.ts', start: 86, end: 87, lines: [{ sign: 'context', text: 'try {' }, { sign: 'removed', text: '  charge()' }, { sign: 'added', text: '  charge(key)' }] },
        { kind: 'files', rows: [{ path: 'src/charge.ts', added: 120, removed: 3, note: 'the retry' }] },
        { kind: 'callout', text: 'Only the retry was read.', tone: 'blue' },
      ],
    },
    { name: 'Draft', icon: 'eye', blocks: [{ kind: 'draft', event: 'request_changes', body: 'One thing first.', comments: [{ file: 'src/charge.ts', line: 88, body: 'Add a key.' }] }] },
  ],
  buttons: [
    { id: 'post', label: 'Request changes', primary: true, confirm: true },
    { id: 'recheck', label: 'Check again' },
  ],
};

test("an agent's review page opens beside its pull request, its chip jumps to the line, its buttons send, one after asking, clearing it closes the tab, and it reads on once its agent has ended", async () => {
  const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, pullRequests: [] });
  const { dir, repo, env } = scratch('orchestrate');
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git']);
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_GH: github.gh });
  const setSize = (width: number) => app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows()[0]!.setContentSize(to, 1000), width);
  try {
    await setSize(1600);
    github.setState({
      ...FAKE_GITHUB_STATE,
      pullRequests: [
        {
          repo: 'acme/app',
          state: 'OPEN',
          isDraft: false,
          statusCheckRollup: [],
          number: 41,
          title: 'Retry a failed charge',
          headRefName: 'retry',
          author: 'monalisa',
          files: [{ filename: 'src/charge.ts', status: 'added', additions: 120, deletions: 0, patch: patch(120) }],
        },
      ],
    });
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Print your board identity');
    const [agent] = await agents(window);
    const token = await withDaemon(dataDir, (client) => tokenOf(client, agent!.sessionId));
    await tile(window).dblclick();
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');

    // Written, it opens by itself: the review in one pane, its pull request in the other.
    await withDaemon(dataDir, (client) => client.call('board.setReview', { token, ...review } as never));
    const page = showing(window).getByTestId('review-page');
    const pullRequest = showing(window).getByTestId('pr-view');
    await expect(page).toContainText('Retry a failed charge');
    await expect(sessionWindow(window).getByRole('tab', { name: 'Review #41', exact: true })).toBeVisible();
    await expect(sessionWindow(window).getByTestId('window-pane')).toHaveCount(2);
    // Its finding is marked right under its line of the diff.
    const under = pullRequest.locator('tr', { hasText: 'const line88 = 88;' }).locator('xpath=following-sibling::tr[1]');
    await expect(under.getByTestId('pr-diff-finding')).toContainText('Blocker · from');

    // The chip scrolls the diff to its line, and marks it.
    const line = pullRequest.locator('tr[data-jumped]');
    await expect(line).toHaveCount(0);
    await page.locator('.review-block-chip').first().click();
    await expect(line).toContainText('const line88 = 88;');
    await expect(line).toBeInViewport();
    await page.getByRole('tab', { name: 'Notes' }).click();
    await expect(page).toContainText('Only the retry was read.');
    await page.getByRole('tab', { name: 'Findings' }).click();

    // A plain button sends at once.
    await page.getByRole('button', { name: 'Check again' }).click();
    const activity = page.getByTestId('review-activity');
    await expect(activity).toContainText('You pressed “Check again”');

    // One marked confirm asks first, with the draft it is about, and sends the note along.
    await page.getByRole('button', { name: 'Request changes' }).click();
    const sheet = window.getByTestId('review-press-sheet');
    await expect(sheet).toContainText('One thing first.');
    await sheet.getByRole('textbox').fill('Keep it kind');

    // Rewritten meanwhile, nothing is sent: the page says so, stacked in a narrow window too, and keeps the note.
    await withDaemon(dataDir, (client) => client.call('board.setReview', { token, ...review } as never));
    await expect(sheet).toBeHidden();
    await expect(page).toContainText('The agent rewrote its review, so nothing was sent.');
    await setSize(900);
    // Its tabs stay on one row: the keyboard brings the last into view, with its line and focus ring whole.
    const tabs = window.getByRole('tablist', { name: "The agent's tabs" });
    await tabs.getByRole('tab', { name: 'Findings' }).press('ArrowLeft');
    await expect(tabs.getByRole('tab', { name: 'Draft' })).toBeFocused();
    // Not 1: a tab's width is a fraction of a pixel, and the row scrolls by whole ones.
    await expect(tabs.getByRole('tab', { name: 'Draft' })).toBeInViewport({ ratio: 0.99 });
    await tabs.getByRole('tab', { name: 'Draft' }).press('ArrowRight');
    await setSize(1600);
    await page.getByRole('button', { name: 'Request changes' }).click();
    await expect(sheet.getByRole('textbox')).toHaveValue('Keep it kind');
    await sheet.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(sheet).toBeHidden();
    await expect(activity).toContainText('Keep it kind');

    // The agent's answer shows in the list.
    await withDaemon(dataDir, async (client) => {
      const [written] = await client.call('reviewPage.read', { sessionId: agent!.sessionId });
      const press = written!.presses.find((each) => each.buttonId === 'post')!;
      await client.call('board.reviewReply', { token, press: press.id, text: 'Requested changes on GitHub', ok: true, link: 'https://github.com/acme/app/pull/41' });
    });
    await expect(activity).toContainText('Requested changes on GitHub');

    // Cleared by its agent, its tab closes and the pull request's stays.
    await withDaemon(dataDir, (client) => client.call('board.setReview', { token, pr: PR, clear: true }));
    await expect(page).toHaveCount(0);
    await expect(pullRequest).toBeVisible();

    // Its agent ended, a review still reads, and says why its buttons are off.
    await withDaemon(dataDir, (client) => client.call('board.setReview', { token, ...review } as never));
    await expect(page).toContainText('Retry can charge twice');
    await window.evaluate((id) => globalThis.window.agentBoard.agents.stop(id), agent!.sessionId);
    await expect(page).toContainText('has ended, so its buttons are off.');
    await expect(page.getByRole('button', { name: 'Request changes' })).toBeDisabled();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
    github.dispose();
  }
});

test("a review page and its pull request are light in the app's light theme and dark in its dark one, their strips with them, while the terminal and its strip are dark in both", async () => {
  const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, pullRequests: [] });
  const { dir, repo, env } = scratch('orchestrate');
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git']);
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_GH: github.gh });
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 1000));
    github.setState({
      ...FAKE_GITHUB_STATE,
      pullRequests: [
        { repo: 'acme/app', state: 'OPEN', isDraft: false, statusCheckRollup: [], number: 41, title: 'Retry a failed charge', headRefName: 'retry', author: 'monalisa', files: [{ filename: 'src/charge.ts', status: 'added', additions: 120, deletions: 0, patch: patch(120) }] },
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
    await withDaemon(dataDir, (client) => client.call('board.setReview', { token, ...review } as never));
    await expect(showing(window).getByTestId('review-page')).toContainText('Retry a failed charge');
    await expect(showing(window).getByTestId('pr-diff-finding')).toHaveCount(2);

    const panes = session.getByTestId('window-pane');
    // From the page, not the window: a filter looks for it inside each pane.
    const reviewTab = window.getByRole('tab', { name: 'Review #41', exact: true });
    const reviewPane = panes.filter({ has: reviewTab });
    const pullRequestPane = panes.filter({ hasNot: reviewTab });
    /** A token's colour as `where` paints it, written as the browser writes a computed one. */
    const painted = (where: typeof panes, token: string) =>
      where.evaluate((element, name) => {
        const probe = element.appendChild(document.createElement('i'));
        probe.style.background = `var(${name})`;
        const { backgroundColor } = getComputedStyle(probe);
        probe.remove();
        return backgroundColor;
      }, token);
    const strip = (pane: typeof panes) => pane.locator('.session-tabs').evaluate((element) => getComputedStyle(element).backgroundColor);
    // For a plain rgb() colour, as the terminal's strip has.
    const brightest = (colour: string) => Math.max(...colour.match(/\d+/g)!.slice(0, 3).map(Number));
    // The app's own setting decides, not the light mode Playwright pins.
    await window.emulateMedia({ colorScheme: null });
    for (const theme of ['light', 'dark'] as const) {
      await reviewTab.click();
      await window.evaluate((mode) => globalThis.window.agentBoard.appearance.set({ mode, theme: 'agent-board' }), theme);
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      const [raised, text] = [await painted(window.locator('body'), '--raised'), await painted(window.locator('body'), '--text')];
      for (const id of ['review-page', 'pr-view']) {
        const drawn = await showing(window).getByTestId(id).evaluate((element) => ({ page: getComputedStyle(element).backgroundColor, ink: getComputedStyle(element).color, scheme: getComputedStyle(element).colorScheme }));
        expect(drawn, `${id}, ${theme}`).toEqual({ page: raised, ink: text, scheme: theme });
      }
      // Each strip is its page's own, which is not the dark one over a terminal.
      for (const [pane, id] of [[reviewPane, 'review-page'], [pullRequestPane, 'pr-view']] as const) {
        expect(await strip(pane), `${id}'s strip, ${theme}`).toBe(await painted(showing(window).getByTestId(id), '--window-panel'));
      }
      // The terminal, in the review's pane, once its tab is picked.
      await reviewPane.getByTestId('session-tab').first().click();
      await expect(screen(window)).toBeVisible();
      expect(brightest(await strip(reviewPane)), theme).toBeLessThan(96);
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
    github.dispose();
  }
});

test("a review page written while its agent waits on a permission goes in a tab behind the prompt in its window, shows once picked, and gives way to the prompt as the window opens on a new round", async () => {
  const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, pullRequests: [] });
  const { dir, repo, env } = scratch('permission');
  const dataDir = tempDataDir();
  // Stopped at its prompt, the agent can't be asked for its token, so it prints it as it starts.
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_GH: github.gh, FAKE_HARNESS_PRINT_IDENTITY: '1' });
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 1000));
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Clean up');
    const [agent] = await agents(window);
    const token = await withDaemon(dataDir, (client) => tokenOf(client, agent!.sessionId));
    await tile(window).dblclick();
    const session = sessionWindow(window);
    const banner = session.getByTestId('agent-blocked-banner');
    await expect(tile(window)).toHaveAttribute('data-state', 'needs-permission');
    await expect(banner).toContainText('Waiting on a permission prompt');

    // Written meanwhile, it is a tab, not the one shown; its pull request opens in a pane beside the prompt.
    await withDaemon(dataDir, (client) => client.call('board.setReview', { token, ...review } as never));
    const tab = session.getByRole('tab', { name: 'Review #41', exact: true });
    await expect(tab).toBeVisible();
    await expect(tab).toHaveAttribute('aria-selected', 'false');
    await expect(session.getByTestId('window-pane')).toHaveCount(2);
    await expect(showing(window).getByTestId('pr-view')).toBeVisible();
    await expect(showing(window).getByTestId('review-page')).toHaveCount(0);
    await expect(banner).toBeVisible();
    await expect(screen(window)).toContainText('(y/n)');

    // Picked, it shows.
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(showing(window).getByTestId('review-page')).toContainText('Retry can charge twice');

    // Its window closed on the review and a new round written, it opens on the prompt again.
    await window.getByTestId('session-window').getByRole('button', { name: 'Back to its tile' }).click();
    await expect(session).toBeHidden();
    const chip = tile(window).getByTestId('tile-verdict');
    await expect(chip).toContainText('Changes');
    await withDaemon(dataDir, (client) => client.call('board.setReview', { token, ...review, verdict: 'approve', round: 2 } as never));
    await expect(chip).toContainText('Approve');
    await tile(window).dblclick({ position: { x: 20, y: 60 } });
    await expect(tab).toHaveAttribute('aria-selected', 'false');
    await expect(showing(window).getByTestId('review-page')).toHaveCount(0);
    await expect(banner).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
    github.dispose();
  }
});

test("a review page written while the app is closed shows its verdict on the agent's tile at the next start, whose chip opens the review, as its pop-up does", async () => {
  const { dir, repo, env } = scratch('orchestrate');
  // A tile opens in the pop-up, as it does until another way is picked; the specs' own default is the session window.
  Object.assign(env, { AGENT_BOARD_CLICK_OPENS: 'popup' });
  const dataDir = tempDataDir();
  let { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Print your board identity');
    const [agent] = await agents(window);
    const token = await withDaemon(dataDir, (client) => tokenOf(client, agent!.sessionId));
    await app.close();
    await withDaemon(dataDir, (client) => client.call('board.setReview', { token, ...review } as never));

    ({ app, window } = await launch(dataDir, env));
    const chip = tile(window).getByTestId('tile-verdict');
    const popup = window.getByTestId('agent-popup');
    const shown = popup.locator('[data-testid="session-tab-view"]:not([hidden])');
    const part = (name: string) => popup.getByRole('button', { name, exact: true });
    await expect(chip).toContainText('Changes · 1 blocker');
    await chip.click();
    await expect(shown.getByTestId('review-page')).toContainText('Retry can charge twice');

    // Esc closes it from the review, whose tab hides the terminal, and it opens from the tile itself on the review again.
    await window.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
    await tile(window).dblclick();
    await expect(shown.getByTestId('review-page')).toBeVisible();
    await expect(part('Review')).toHaveAttribute('aria-pressed', 'true');
    // Esc closes it from its pull request too.
    await part('PR').click();
    await expect(part('PR')).toHaveAttribute('aria-pressed', 'true');
    await window.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
    await tile(window).dblclick();
    await expect(part('Review')).toHaveAttribute('aria-pressed', 'true');

    // Pressed, the chip says so until its agent answers, then what was done.
    await shown.getByRole('button', { name: 'Check again' }).click();
    await expect(chip).toContainText('Sent');
    await withDaemon(dataDir, async (client) => {
      const [written] = await client.call('reviewPage.read', { sessionId: agent!.sessionId });
      await client.call('board.reviewReply', { token, press: written!.presses[0]!.id, text: 'checked', ok: true });
    });
    await expect(chip).toContainText('checked');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pop-up split by a review opening beside its pull request presses the button of the pane last used", async () => {
  const { dir, repo, env } = scratch('orchestrate');
  Object.assign(env, { AGENT_BOARD_CLICK_OPENS: 'popup' });
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Print your board identity');
    const [agent] = await agents(window);
    const token = await withDaemon(dataDir, (client) => tokenOf(client, agent!.sessionId));
    await tile(window).dblclick();
    const popup = window.getByTestId('agent-popup');
    await expect(popup).toBeVisible();
    await withDaemon(dataDir, (client) => client.call('board.setReview', { token, ...review } as never));
    const shown = popup.locator('[data-testid="session-tab-view"]:not([hidden])');
    await expect(shown).toHaveCount(2);

    const pressed = popup.getByTestId('agent-popup-switch').locator('button[aria-pressed="true"]');
    for (const name of ['Review', 'PR', 'Terminal', 'Review']) {
      await popup.getByTestId('agent-popup-switch').getByRole('button', { name, exact: true }).click();
      await expect(pressed).toHaveText([name]);
    }
    await expect(shown).toHaveCount(2);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** What the pop-up's header draws at its width: each of its items' edges, the switch's words that show, and the name's room. */
function headerNumbers(head: HTMLElement) {
  const { paddingLeft, paddingRight } = getComputedStyle(head);
  // What its narrow rules ask of it: its width inside its padding.
  const room = head.getBoundingClientRect().width - parseFloat(paddingLeft) - parseFloat(paddingRight);
  const items = (of: Element): Element[] => [...of.children].flatMap((child) => (getComputedStyle(child).display === 'contents' ? items(child) : [child]));
  const box = head.getBoundingClientRect();
  const drawn = items(head)
    .filter((each) => !each.classList.contains('session-window-head-fill') && each.getBoundingClientRect().width > 1)
    .map((each) => ({ what: each.getAttribute('class') ?? each.tagName, left: each.getBoundingClientRect().left, right: each.getBoundingClientRect().right }))
    .sort((a, b) => a.left - b.left);
  const outside = drawn.filter((each) => each.left < box.left - 0.5 || each.right > box.right + 0.5).map((each) => each.what);
  // Rename lies over the end of the name, which fades out under it: it takes no room of its own.
  const onName = (each: string, before: string) => each.includes('rename-button') && before.includes('session-window-name');
  const overlapping = drawn.flatMap((each, at) => {
    const before = drawn[at - 1];
    return before && each.left < before.right - 0.5 && !onName(each.what, before.what) ? [`${before.what} | ${each.what}`] : [];
  });
  const cut = [...head.querySelectorAll('.agent-popup-switch button, .agent-popup-switch .ui-segmented')].filter((each) => each.scrollWidth > each.clientWidth + 1).map((each) => each.textContent);
  const words = [...head.querySelectorAll('.agent-popup-switch .ui-segmented-label')].filter((each) => each.getBoundingClientRect().width > 2).map((each) => each.textContent);
  const width = (selector: string) => Math.round(head.querySelector(selector)?.getBoundingClientRect().width ?? 0);
  return { header: Math.round(room), spill: head.scrollWidth - head.clientWidth, name: width('.session-window-name'), switch: width('.agent-popup-switch'), words, outside, overlapping, cut };
}

test("the pop-up's header keeps the picked tab's word as it narrows, clipping and overlapping nothing", async () => {
  test.setTimeout(180_000);
  const { dir, repo, env } = scratch('orchestrate');
  Object.assign(env, { AGENT_BOARD_CLICK_OPENS: 'popup' });
  const dataDir = tempDataDir();
  let { app, window } = await launch(dataDir, env);
  const setSize = (width: number) => app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows()[0]!.setContentSize(to, 1000), width);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Print your board identity', { name: 'Retry a failed charge without ever charging the same card twice' });
    const [agent] = await agents(window);
    const token = await withDaemon(dataDir, (client) => tokenOf(client, agent!.sessionId));
    // Written while the app is closed, so it doesn't open by itself beside its pull request: the switch is measured over
    // one pane.
    await app.close();
    await withDaemon(dataDir, (client) => client.call('board.setReview', { token, ...review } as never));
    ({ app, window } = await launch(dataDir, env));
    await setSize(1400);
    await expect(tile(window).getByTestId('tile-verdict')).toBeVisible();
    await tile(window).dblclick();
    const popup = window.getByTestId('agent-popup');
    const head = popup.locator('.agent-popup-head');
    await expect(head).toBeVisible();

    // The window that gives the header `target` to lay out in: the pop-up keeps a margin round it.
    const headerAt = async (target: number) => {
      let width = target + 80;
      for (let tries = 0; tries < 4; tries++) {
        await setSize(width);
        await window.waitForTimeout(300);
        const off = target - (await head.evaluate(headerNumbers)).header;
        if (off === 0) return;
        width += Math.round(off);
      }
    };

    const tabs = ['Chat', 'Terminal', 'Review', 'PR'];
    await expect(head.locator('.agent-popup-switch button')).toHaveCount(tabs.length);
    for (const width of [1120, 1000, 870, 850]) {
      await headerAt(width);
      for (const tab of tabs) {
        await head.getByRole('button', { name: tab, exact: true }).click();
        await expect(head.getByRole('button', { name: tab, exact: true })).toHaveAttribute('aria-pressed', 'true');
        const numbers = await head.evaluate(headerNumbers);
        console.log(JSON.stringify({ width, tab, ...numbers }));
        expect.soft(numbers, `${width} ${tab}`).toMatchObject({ header: width, spill: 0, words: width > 860 ? [tab] : [], outside: [], overlapping: [], cut: [] });
        expect.soft(numbers.name, `${width} ${tab}: the name's room`).toBeGreaterThanOrEqual(80);
      }
      await head.getByRole('button', { name: 'Review', exact: true }).click();
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
