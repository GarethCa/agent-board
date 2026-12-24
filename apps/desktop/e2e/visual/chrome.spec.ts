import { expect, type Locator, type Page } from '@playwright/test';
import type { Agent } from '@agent-board/daemon/protocol';
import { createFakeGitHub, FAKE_GITHUB_STATE, type FakeGitHubPullRequest } from '@agent-board/tracker/testing';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { agents, launch, listFinishedTurns, LONG_MODEL, narrowBy, pickInChip, screen, sessionWindow, setClickOpens, spawnAgent, startBadgedAgent, startCrowdedAgent, tile, TURN_MS, windowKey, zoneNamed } from '../agent-helpers.ts';
import { test, connectedDaemonPid, killHard, pickFolderNext, removeDataDir, tempDataDir, browseForZone, newShell } from '../launch.ts';
import { RENDER_ARGS, RENDER_ENV, VIEWPORT, ignorePointer, pinFonts, pinRandomText, settle } from '../render.ts';
import { scratch } from '../scratch.ts';
import { settingsSection, showTileParts } from '../settings-helpers.ts';
import { SETTINGS_GROUPS } from '../../src/renderer/src/chrome/settings-ia.ts';
import { withDaemon } from '../board-helpers.ts';
import { CUT_SETTINGS_GROUPS, SHOT, THEMES, gallerySection, launchGallery, needsBaselines, openSettingsForShot, viewSettled } from './shared.ts';

test.use({ viewport: null });

test('the Workbench theme: the empty board, a busy board, its menu and inbox, a waiting tile, an expanded tile, and the session window', async () => {
  needsBaselines('empty-board', 'tile-waiting', 'board', 'board-menu', 'inbox', 'expanded-tile', 'session-window');
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
  await listFinishedTurns(window);
  try {
    await window.setViewportSize(VIEWPORT);
    await pinFonts(window);
    // The chrome on a first launch: the islands over an empty board, and its welcome.
    let restorePointer = await ignorePointer(window);
    await settle(window);
    await expect.soft(window.locator('.board')).toHaveScreenshot('empty-board.png', SHOT);
    await restorePointer();

    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
    await spawnAgent(window, 'monorepo', 'Tidy the tokens');
    await expect(tile(window)).toHaveCount(2);
    await expect(tile(window).nth(1)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });

    // Branch names end in a random suffix, and the worktrees' folders and the daemon's pid differ run to run: pinned.
    await pinRandomText(window);
    // Soft, so one run reports (and writes an actual for) every shot that changed.
    restorePointer = await ignorePointer(window);
    await settle(window);
    await expect.soft(tile(window).first()).toHaveScreenshot('tile-waiting.png', SHOT);
    await expect.soft(window.locator('.board')).toHaveScreenshot('board.png', SHOT);
    await restorePointer();

    // The board menu, open: its zones, sessions and its Settings… row.
    await window.getByRole('button', { name: 'Board menu' }).click();
    await expect(window.getByRole('dialog', { name: 'Board menu' })).toBeVisible();
    await pinRandomText(window);
    restorePointer = await ignorePointer(window);
    await settle(window);
    await expect.soft(window.locator('body')).toHaveScreenshot('board-menu.png', SHOT);
    await restorePointer();
    await window.keyboard.press('Escape');
    await expect(window.getByRole('dialog', { name: 'Board menu' })).toBeHidden();

    // The inbox, open from the Needs-you pill.
    await window.getByTestId('inbox-count').click();
    await expect(window.getByTestId('needs-you-inbox')).toBeVisible();
    restorePointer = await ignorePointer(window);
    await settle(window);
    await expect.soft(window.locator('body')).toHaveScreenshot('inbox.png', SHOT);
    await restorePointer();
    await window.keyboard.press('Escape');
    // Gone before the board menu is opened again, or the inbox, still leaving, covers the button.
    await expect(window.getByTestId('needs-you-inbox')).toBeHidden();

    // A tile expanded in place: its shelves collapsed to their rail on the left, its terminal beside them, the tile beside it pushed clear.
    await setClickOpens(window, 'Expand in place');
    const viewport = () => window.locator('.react-flow__viewport').evaluate((element) => (element as HTMLElement).style.transform);
    const unmoved = await viewport();
    await tile(window).first().dblclick();
    const expandedTile = window.getByTestId('expanded-tile');
    await expect(screen(window)).toContainText('Which database should I use');
    // It opens past the board's edge, so the view follows it once a double-click can no longer come: shot after that,
    // which a slow run would otherwise race.
    await expect.poll(viewport).not.toBe(unmoved);
    let last = '';
    await expect
      .poll(async () => {
        const now = await viewport();
        const still = now === last;
        last = now;
        return still;
      })
      .toBe(true);
    await pinRandomText(window);
    restorePointer = await ignorePointer(window);
    await settle(window);
    await expect.soft(window.locator('.board')).toHaveScreenshot('expanded-tile.png', { ...SHOT, mask: [screen(window)] });
    await restorePointer();
    await expandedTile.getByRole('button', { name: 'Collapse', exact: true }).click();
    await expect(expandedTile).toHaveCount(0);

    await setClickOpens(window, 'Session window');
    await tile(window).first().dblclick();
    await expect(screen(window)).toContainText('Which database should I use');
    await pinRandomText(window);
    // The terminal's text and cursor are masked, not its background.
    await ignorePointer(window);
    await settle(window);
    await expect.soft(window.locator('body')).toHaveScreenshot('session-window.png', { ...SHOT, mask: [screen(window)] });
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a crowded tile at its narrowest, and New agent with a long model id: nothing runs past its container', async () => {
  needsBaselines('tile-crowded-narrow', 'new-agent-long-model');
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
  await listFinishedTurns(window);
  try {
    await showTileParts(window, ['chips']);
    await window.setViewportSize(VIEWPORT);
    await pinFonts(window);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await startCrowdedAgent(window);
    for (let step = 0; step < 4; step++) await narrowBy(window, tile(window), -60);
    await expect(tile(window).getByTestId('tile-folded')).toBeVisible();
    await pinRandomText(window);
    let restorePointer = await ignorePointer(window);
    await settle(window);
    // A follow-up reviewer's branch line names the commit it reviews, which differs run to run.
    await expect.soft(tile(window)).toHaveScreenshot('tile-crowded-narrow.png', { ...SHOT, mask: [tile(window).locator('.hybrid-tile-branch')] });
    await restorePointer();

    // The pickers in the task box, with a typed model id as long as one gets.
    await zoneNamed(window, 'monorepo').getByRole('button', { name: 'New agent' }).click();
    const form = window.getByRole('dialog', { name: 'New agent' });
    await pickInChip(form, 'Model', 'Other…');
    await form.getByRole('textbox', { name: 'Model id' }).fill(LONG_MODEL);
    await pickInChip(form, 'Role', 'Follow-up reviewer');
    restorePointer = await ignorePointer(window);
    await settle(window);
    await expect.soft(form).toHaveScreenshot('new-agent-long-model.png', SHOT);
    await restorePointer();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a tile with model and role badges gains two PR chips, which stay while the rest folds into +N', async () => {
  needsBaselines('tile-crowded-pr');
  const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, pullRequests: [] });
  const { dir, repo, env } = scratch('waiting');
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git']);
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0', AGENT_BOARD_GH: github.gh, AGENT_BOARD_PULL_REQUEST_POLL_MS: '200' }, RENDER_ARGS);
  await listFinishedTurns(window);
  try {
    await showTileParts(window, ['chips']);
    await window.setViewportSize(VIEWPORT);
    await pinFonts(window);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await startBadgedAgent(window);
    // Its state is in the shot: a turn still under way draws "thinking", one that has finished "waiting".
    await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
    const [agent] = await agents(window);
    const pullRequest = (number: number): FakeGitHubPullRequest => ({
      repo: 'acme/app',
      number,
      title: `Pull request ${number}`,
      headRefName: agent!.branch,
      headRefOid: 'b'.repeat(40),
      state: 'OPEN',
      isDraft: false,
      body: 'A change.',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/acme/app/actions/runs/1' }],
      files: [],
      comments: [],
      reviewComments: [],
    });
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [pullRequest(41), pullRequest(42)] });
    await expect(tile(window).getByTestId('tile-pr')).toHaveCount(2, { timeout: 20_000 });
    await expect(tile(window).getByTestId('tile-folded')).toBeVisible();
    await pinRandomText(window);
    const restorePointer = await ignorePointer(window);
    await settle(window);
    await expect.soft(tile(window)).toHaveScreenshot('tile-crowded-pr.png', { ...SHOT, mask: [tile(window).locator('.hybrid-tile-branch')] });
    await restorePointer();

  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a finished agent says it finished, with what it is for under its name', async () => {
  needsBaselines('tile-finished-status');
  const { dir, repo, env } = scratch('board');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
  await listFinishedTurns(window);
  try {
    await window.setViewportSize(VIEWPORT);
    await pinFonts(window);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Look around');
    // Its turn over (its CLI calls take a turn's worth of time) it waits, its tile saying what it last said. Stopped, it
    // says it finished.
    await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
    await tile(window).getByRole('button', { name: 'Expand' }).click();
    const expanded = window.getByTestId('expanded-tile');
    await expanded.locator('.expanded-tile-head').getByRole('button', { name: 'More', exact: true }).click();
    await window.getByRole('menuitem', { name: /^Stop/ }).click();
    await window.getByRole('alertdialog', { name: 'Stop agent?' }).getByRole('button', { name: 'Stop agent' }).click();
    await expanded.getByRole('button', { name: 'Collapse', exact: true }).click();
    // What it is for stays under its name; its line says it finished.
    await expect(tile(window).getByTestId('tile-about')).toHaveText('Look around');
    await expect(tile(window).getByTestId('tile-description')).toHaveText(/^Finished \d\d:\d\d$/);
    // When it finished is the clock's: a fixed time keeps the shot the same from run to run.
    await tile(window).getByTestId('tile-description').evaluate((line) => (line.textContent = 'Finished 18:02'));
    await pinRandomText(window);
    const restorePointer = await ignorePointer(window);
    await settle(window);
    await expect.soft(tile(window)).toHaveScreenshot('tile-finished-status.png', { ...SHOT, mask: [tile(window).locator('.hybrid-tile-branch')] });
    await restorePointer();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Gives an agent's zone a gate command, and pauses the agent. */
const gateAndPause = (page: Page, agent: Agent, command: string) =>
  page.evaluate(
    async ([zoneId, sessionId, gateCommand]) => {
      await window.agentBoard.zones.configure(zoneId, { gateCommand });
      await window.agentBoard.agents.pause(sessionId);
    },
    [agent.zoneId!, agent.sessionId, command] as const,
  );

/** Takes `target`'s picture in each theme. */
async function shootInThemes(page: Page, shot: string, target: Locator) {
  // Off what was last clicked, into the board's corner: a header shows more of its buttons while the pointer is on it.
  await page.mouse.move(2, 2);
  for (const { theme, suffix } of THEMES) {
    // The Appearance setting too: tests start with it on light.
    await page.evaluate((mode) => globalThis.window.agentBoard.appearance.set({ mode, theme: 'agent-board' }), theme);
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await pinRandomText(page);
    const restorePointer = await ignorePointer(page);
    await settle(page);
    await expect.soft(target).toHaveScreenshot(`${shot}${suffix}.png`, SHOT);
    await restorePointer();
  }
}

test("a header with a gate, light and dark: an expanded tile's, paused with Run gate and then failed, and a narrow window's", async () => {
  needsBaselines(...THEMES.flatMap(({ suffix }) => ['expanded-tile-paused-run-gate', 'expanded-tile-gate-failed', 'narrow-header-gate-failed'].map((shot) => `${shot}${suffix}`)));
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, TMPDIR: dir, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
  await listFinishedTurns(window);
  try {
    await window.setViewportSize(VIEWPORT);
    await pinFonts(window);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Validate the cart');
    const [agent] = await agents(window);
    await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
    // Set before its tile opens: a header reads its zone's gate as it opens.
    const gate = fileURLToPath(new URL('../../../../fixtures/gate/fake-gate.sh', import.meta.url));
    await gateAndPause(window, agent!, `sh '${gate}' fail`);
    await expect(tile(window)).toHaveAttribute('data-state', 'hibernated', { timeout: TURN_MS });

    await tile(window).getByRole('button', { name: 'Expand' }).click();
    const head = window.getByTestId('expanded-tile').locator('.expanded-tile-head');
    await expect(head.getByRole('button', { name: 'Wake' })).toBeVisible();
    await expect(head.getByTestId('header-run-gate')).toBeVisible();
    await shootInThemes(window, 'expanded-tile-paused-run-gate', head);

    await head.getByRole('button', { name: 'Wake' }).click();
    // Its board tile is not drawn while it is expanded, so its state is read from the daemon.
    await expect.poll(async () => (await agents(window))[0]!.state, { timeout: TURN_MS }).toBe('waiting');
    await head.getByTestId('header-run-gate').click();
    await expect(head.getByTestId('header-gate')).toHaveAttribute('data-status', 'failed', { timeout: TURN_MS });
    await shootInThemes(window, 'expanded-tile-gate-failed', head);

    // A narrow window's: the status is its dot and the gate its shield, and the name still says whose it is.
    await window.getByTestId('expanded-tile').getByRole('button', { name: 'Collapse', exact: true }).click();
    await tile(window).dblclick();
    await window.setViewportSize({ width: 640, height: VIEWPORT.height });
    const narrow = sessionWindow(window).locator('.session-window-head');
    await expect(narrow.getByTestId('header-gate').locator('svg')).toBeVisible();
    expect(await narrow.locator('.session-window-name').evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(80);
    await shootInThemes(window, 'narrow-header-gate-failed', narrow);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const design of ['classic', 'simplified'] as const) {
  test(`a ${design} header with a failed gate keeps its buttons in view, its name findable and no word cut, however narrow`, async () => {
    const { dir, repo, env } = scratch('waiting');
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, TMPDIR: dir, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS, { design, technical: true });
    try {
      await window.setViewportSize(VIEWPORT);
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      // As long as a name may be, near enough: the field stops at 60 characters.
      await spawnAgent(window, 'monorepo', 'Validate the cart', { name: 'Make the checkout retry wait for the payment provider first' });
      await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
      const [agent] = await agents(window);
      const gate = fileURLToPath(new URL('../../../../fixtures/gate/fake-gate.sh', import.meta.url));
      await window.evaluate(([zoneId, gateCommand]) => globalThis.window.agentBoard.zones.configure(zoneId, { gateCommand }), [agent!.zoneId!, `sh '${gate}' fail`] as const);
      await tile(window).dblclick();
      const head = sessionWindow(window).locator('.session-window-head');
      await head.getByTestId('header-run-gate').click();
      await expect(head.getByTestId('header-gate')).toHaveAttribute('data-status', 'failed', { timeout: TURN_MS });

      /** What is wrong at this width: buttons past the header's end, words cut, or a name too short to tell whose it is. */
      const wrong = () =>
        head.evaluate((el) => {
          const right = el.getBoundingClientRect().right;
          const past = [...el.querySelectorAll('button')].filter((button) => button.getBoundingClientRect().width > 0 && button.getBoundingClientRect().right > right);
          // Folded words are 1 px wide, for a screen reader.
          const cut = [...el.querySelectorAll('.ui-pill-label, .session-nav-count, .session-window-zone-name')].filter((word) => word.clientWidth > 1 && word.scrollWidth > word.clientWidth + 1);
          const name = el.querySelector('.session-window-name')!.getBoundingClientRect().width;
          return [...past.map((button) => `past: ${button.getAttribute('aria-label') ?? button.textContent}`), ...cut.map((word) => `cut: ${word.textContent}`), ...(name < 80 ? [`name: ${name}px`] : [])];
        });
      // It opens filling the board, inside its 24 px gutters.
      for (const width of [1000, 860, 700, 660, 592]) {
        await window.setViewportSize({ width: width + 48, height: VIEWPORT.height });
        await expect.poll(() => sessionWindow(window).evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(width);
        await expect.poll(wrong, { message: `a ${width}px window` }).toEqual([]);
      }
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const design of ['classic', 'simplified'] as const) {
  test(`a ${design} session window with a gate, light and dark: its open ⋯, its zone's rows above Delete agent, and its header at 870 px once a restart stopped it`, async () => {
    const of = design === 'simplified' ? '-simplified' : '';
    const [menuShot, stoppedShot] = [`session-window-menu${of}`, `narrow-header-stopped${of}`];
    needsBaselines(...THEMES.flatMap(({ suffix }) => [`${menuShot}${suffix}`, `${stoppedShot}${suffix}`]));
    const { dir, repo, env } = scratch('waiting');
    const dataDir = tempDataDir();
    const start = () => launch(dataDir, { ...env, ...RENDER_ENV, TMPDIR: dir, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS, { design, technical: true });
    const first = await start();
    const apps = [first.app];
    const { window } = first;
    try {
      // Tall enough for the whole menu, which scrolls in a shorter window.
      await window.setViewportSize({ width: VIEWPORT.width, height: 1000 });
      await pinFonts(window);
      await pickFolderNext(first.app, repo);
      await browseForZone(window);
      // Two, so there is another to step to.
      for (const [index, name] of ['Validate the cart', 'Tidy the tokens'].entries()) {
        await spawnAgent(window, 'monorepo', name, { name });
        await expect(tile(window)).toHaveCount(index + 1);
        await expect(tile(window).nth(index)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
      }
      const [agent] = await agents(window);
      await window.evaluate((zoneId) => globalThis.window.agentBoard.zones.configure(zoneId, { gateCommand: 'true' }), agent!.zoneId!);
      await tile(window).first().dblclick();
      const head = sessionWindow(window).locator('.session-window-head');
      await expect(head.getByTestId('header-run-gate')).toBeVisible();
      await head.getByRole('button', { name: 'More', exact: true }).click();
      const menu = window.getByRole('menu').filter({ has: window.getByRole('menuitem', { name: 'Delete agent' }) });
      await expect(menu.getByRole('menuitem').last()).toContainText('Delete agent');
      await expect(menu.getByRole('menuitem').last()).toBeInViewport({ ratio: 1 });
      await expect(menu.getByRole('menuitem', { name: /^Next/ })).toBeEnabled();
      await expect(menu.getByRole('menuitem', { name: 'Go to another in monorepo' })).toHaveCount(design === 'simplified' ? 1 : 0);
      await shootInThemes(window, menuShot, menu);
      await window.keyboard.press('Escape');

      // Long enough for its window to be saved, then a restart of the computer: its chip is down to "Stopped".
      await sleep(4_000);
      await killHard(first.app, await connectedDaemonPid(window));
      const second = await start();
      apps.push(second.app);
      const again = second.window;
      await again.setViewportSize({ width: 870 + 48, height: VIEWPORT.height });
      await pinFonts(again);
      await expect.poll(() => sessionWindow(again).evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(870);
      const stopped = sessionWindow(again).locator('.session-window-head');
      await expect(stopped.getByTestId('frozen-chip')).toContainText('Stopped');
      await expect(stopped.getByTestId('header-run-gate')).toBeVisible();
      expect(await stopped.locator('.session-window-name').evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(80);
      await shootInThemes(again, stoppedShot, stopped);
    } finally {
      for (const app of apps) await app.close().catch(() => {});
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('a dock of fifteen sessions scrolls with a fade at its edge', async () => {
  needsBaselines('session-dock-overflow');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...RENDER_ENV, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
  await listFinishedTurns(window);
  try {
    await window.setViewportSize(VIEWPORT);
    await pinFonts(window);
    for (let count = 0; count < 15; count++) {
      await newShell(window);
      await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
      await window.getByRole('button', { name: 'Minimise session window' }).click();
      await expect(window.getByTestId('dock-item')).toHaveCount(count + 1);
    }
    const dock = window.getByTestId('session-dock');
    await expect(dock).toHaveAttribute('data-more', 'start');
    const restorePointer = await ignorePointer(window);
    await settle(window);
    await expect.soft(dock).toHaveScreenshot('session-dock-overflow.png', SHOT);
    await restorePointer();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a shell tile's session window with tabs, split into two panes each with its strip", async () => {
  needsBaselines('shell-window-tabs');
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
  await listFinishedTurns(window);
  try {
    await window.setViewportSize(VIEWPORT);
    await pinFonts(window);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await window.getByTestId('zone').getByRole('button', { name: 'New shell in zone' }).click();
    const tabs = sessionWindow(window).getByTestId('session-tab');
    await expect(tabs).toHaveCount(1);
    await window.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control+Shift'}+t`);
    await expect(tabs).toHaveCount(2);
    // The window has opened to its size: a split looks at the pane's room.
    await settle(window);
    await window.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control+Shift'}+d`);
    await expect(sessionWindow(window).getByTestId('window-pane')).toHaveCount(2);
    await expect(sessionWindow(window).locator('.xterm-rows')).toHaveCount(3);
    // Each pane's tab shows its state: no bar above the tabs says it again.
    await expect(sessionWindow(window).locator('.session-window-strip')).toHaveCount(0);
    await pinRandomText(window);
    await ignorePointer(window);
    await settle(window);
    // The shells' prompts and the tile's folder (a temporary one) differ run to run.
    await expect.soft(window.locator('body')).toHaveScreenshot('shell-window-tabs.png', {
      ...SHOT,
      mask: [sessionWindow(window).locator('.xterm-rows'), sessionWindow(window).locator('.session-window-where')],
    });
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a session window resized up to the board\'s top edge clears the macOS traffic lights, windowed, and reaches the top in full screen', async () => {
  needsBaselines('session-window-top-edge', 'session-window-top-edge-full-screen');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...RENDER_ENV, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
  await listFinishedTurns(window);
  try {
    await window.setViewportSize(VIEWPORT);
    await pinFonts(window);
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    await window.getByRole('button', { name: 'Restore session window' }).click();
    const dragTopEdgeUp = async () => {
      const edge = (await sessionWindow(window).locator('[data-edge="n"]').boundingBox())!;
      await window.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
      await window.mouse.down();
      await window.mouse.move(edge.x + edge.width / 2, -200, { steps: 8 });
      await window.mouse.up();
    };
    // The terminal is masked; the lights themselves are the OS's, so the shot shows the room kept for them.
    const shoot = async (name: string) => {
      const restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(name, { ...SHOT, mask: [screen(window), sessionWindow(window).locator('.session-window-where')] });
      await restorePointer();
    };
    await dragTopEdgeUp();
    await shoot('session-window-top-edge.png');
    // What the page does when the main process says the window went full screen, which hides the lights: the flag, and
    // the lights' safe zone gone (renderer/src/main.tsx).
    await window.evaluate(() => {
      const root = document.documentElement;
      root.dataset.fullScreen = 'true';
      root.style.setProperty('--traffic-lights-right', '0px');
      root.style.setProperty('--traffic-lights-bottom', '0px');
    });
    // The page has taken it in: the bounds a drag stays inside follow the flag.
    await window.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await dragTopEdgeUp();
    await shoot('session-window-top-edge-full-screen.png');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

/**
 * Zones in four colours with every fill opacity from none to the most, a zone's menu with its 16 colours and slider
 *, and the ▾ beside its Clean up: Clean up now and its spacing.
 */
for (const { theme, suffix } of [
  { theme: 'light', suffix: '' },
  { theme: 'dark', suffix: '-dark' },
] as const) {
  test(`zone colours and fill opacity: four zones and the zone menu, ${theme}`, async () => {
    needsBaselines(`zone-looks${suffix}`, `zone-menu${suffix}`, `zone-spacing-menu${suffix}`);
    const { dir, env } = scratch('waiting');
    const dataDir = tempDataDir();
    const appearance: Record<string, string> = theme === 'dark' ? { AGENT_BOARD_APPEARANCE: 'dark' } : {};
    const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, ...appearance, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
    await listFinishedTurns(window);
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(window);
      const looks = [
        { name: 'Theme default', color: '#4c6ef5', fillOpacity: null },
        { name: 'Outline only', color: '#fd7e14', fillOpacity: 0 },
        { name: 'Soft', color: '#be4bdb', fillOpacity: 20 },
        { name: 'Strong', color: '#495057', fillOpacity: 40 },
      ];
      await window.evaluate(async (wanted) => {
        const { zones } = globalThis.window.agentBoard;
        for (const [index, look] of wanted.entries()) {
          const zone = await zones.addUnbound({ name: look.name, x: (index % 2) * 320, y: Math.floor(index / 2) * 220, width: 300, height: 200 });
          await zones.setLook(zone.id, { color: look.color, fillOpacity: look.fillOpacity });
        }
      }, looks);
      await expect(window.getByTestId('zone')).toHaveCount(4);
      await window.getByRole('button', { name: /^Fit view/ }).click();
      await viewSettled(window);
      await pinRandomText(window);
      let restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('.board')).toHaveScreenshot(`zone-looks${suffix}.png`, SHOT);
      await restorePointer();

      await window.getByTestId('zone').first().getByRole('button', { name: 'Zone options' }).click();
      await expect(window.getByRole('slider', { name: 'Fill opacity' })).toBeVisible();
      restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(`zone-menu${suffix}.png`, SHOT);
      await restorePointer();
      await window.keyboard.press('Escape');
      await expect(window.getByRole('menu')).toBeHidden();

      // A zone wide enough for Clean up and its ▾ to stay on its tab.
      await window.evaluate(() => globalThis.window.agentBoard.zones.addUnbound({ name: 'Spacing', x: 0, y: 460, width: 720, height: 200 }));
      const spacious = zoneNamed(window, 'Spacing');
      await spacious.getByRole('button', { name: 'Clean up and spacing' }).click();
      await expect(window.getByRole('menuitemradio', { name: /Roomy/ })).toHaveAttribute('aria-checked', 'true');
      await expect(window.getByRole('menuitem', { name: /Roomy · Settings/ })).toBeVisible();
      restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(`zone-spacing-menu${suffix}.png`, SHOT);
      await restorePointer();
    } finally {
      await app.close().catch(() => {});
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

/** A zone's tab in Classic: a repo's, a group's, and a zone too narrow for its tools, at rest and then with the repo zone selected, so its tools are out. */
for (const { theme, suffix } of THEMES) {
  test(`a zone's tab at rest and with its tools out, ${theme}`, async () => {
    needsBaselines(`zone-tab-rest${suffix}`, `zone-tab-tools${suffix}`);
    const { dir, repo, env } = scratch('waiting');
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
    await listFinishedTurns(window);
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme === 'dark' ? 'dark' : 'light' });
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await expect(window.getByTestId('zone')).toHaveCount(1);
      await window.evaluate(async () => {
        const { zones } = globalThis.window.agentBoard;
        const [zone] = await zones.list();
        await zones.addUnbound({ name: 'Research', x: zone!.x, y: zone!.y + zone!.height + 60, width: 620, height: 200 });
        await zones.addUnbound({ name: 'Narrow zone', x: zone!.x + 680, y: zone!.y + zone!.height + 60, width: 240, height: 200 });
      });
      await expect(window.getByTestId('zone')).toHaveCount(3);
      await window.getByRole('button', { name: /^Fit view/ }).click();
      await viewSettled(window);
      await window.locator('.react-flow__pane').click({ position: { x: 20, y: 300 } });
      await expect(window.locator('.react-flow__node.selected')).toHaveCount(0);
      await pinRandomText(window);
      const restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('.board')).toHaveScreenshot(`zone-tab-rest${suffix}.png`, SHOT);
      await restorePointer();

      const tab = zoneNamed(window, 'monorepo').getByTestId('zone-tab');
      await tab.locator('.zone-tab-name').click();
      await expect(window.locator('.react-flow__node.selected')).toHaveCount(1);
      await ignorePointer(window);
      await settle(window);
      await expect(tab.locator('.zone-tab-tools')).toHaveCSS('opacity', '1');
      await expect.soft(window.locator('.board')).toHaveScreenshot(`zone-tab-tools${suffix}.png`, SHOT);
    } finally {
      await app.close().catch(() => {});
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const { theme, suffix } of [
  { theme: 'light', suffix: '' },
  { theme: 'dark', suffix: '-dark' },
] as const) {
  test(`the ⌘K switcher over the board, before and after typing, ${theme}`, async () => {
    needsBaselines(`spotlight-empty${suffix}`, `spotlight-typed${suffix}`, `spotlight-chat${suffix}`);
    const { dir, repo, env } = scratch('waiting');
    const dataDir = tempDataDir();
    const appearance: Record<string, string> = theme === 'dark' ? { AGENT_BOARD_APPEARANCE: 'dark' } : {};
    const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, ...appearance, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
    await listFinishedTurns(window);
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await spawnAgent(window, 'monorepo', 'Pick a database');
      await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
      // Its task says more than its name: its chat holds a word neither its name nor its question does.
      await spawnAgent(window, 'monorepo', 'Tidy the tokens, then pick a colour for each', { name: 'Tidy the tokens' });
      await expect(tile(window)).toHaveCount(2);
      await expect(tile(window).nth(1)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
      // Seen, so it moves from Needs you to Recent.
      await tile(window).filter({ hasText: 'Tidy the tokens' }).dblclick();
      await window.getByRole('button', { name: 'Close session window' }).click();
      await expect(sessionWindow(window)).toHaveCount(0);

      await window.keyboard.press(windowKey('k'));
      const switcher = window.getByRole('dialog', { name: 'Jump to a session, zone or setting' });
      await expect(switcher.getByTestId('spotlight-row')).toHaveCount(3);
      await pinRandomText(window);
      let restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(`spotlight-empty${suffix}.png`, SHOT);
      await restorePointer();

      // The agent, and under it the settings its letters find too: Tidying, and Arrange spacing in it.
      await window.keyboard.type('tid');
      await expect(switcher.getByTestId('spotlight-row')).toHaveCount(3);
      await pinRandomText(window);
      restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(`spotlight-typed${suffix}.png`, SHOT);
      await restorePointer();

      // The agent whose name has the word, and under it the one whose chat said it, with the words around it.
      await window.keyboard.press(windowKey('a'));
      await window.keyboard.type('pick');
      await expect(switcher.getByTestId('spotlight-row')).toHaveCount(2, { timeout: TURN_MS });
      await expect(switcher.getByTestId('spotlight-row').nth(1)).toContainText('Tidy the tokens');
      await expect(switcher.getByTestId('spotlight-row').nth(1).locator('[data-field="chat"]')).toHaveText(/^chat · you · /);
      await pinRandomText(window);
      restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(`spotlight-chat${suffix}.png`, SHOT);
      await restorePointer();
    } finally {
      await app.close().catch(() => {});
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

/** Settings › General › Appearance's Mode switch and Theme control, and the Theme popover open over the Settings window. */
for (const { theme, suffix } of [
  { theme: 'light', suffix: '' },
  { theme: 'dark', suffix: '-dark' },
] as const) {
  test(`the Theme control and its popover, ${theme}`, async () => {
    needsBaselines(`theme-control${suffix}`, `theme-popover${suffix}`);
    const dataDir = tempDataDir();
    const appearance: Record<string, string> = theme === 'dark' ? { AGENT_BOARD_APPEARANCE: 'dark' } : {};
    const { app, window } = await launch(dataDir, { ...RENDER_ENV, ...appearance }, RENDER_ARGS);
    await listFinishedTurns(window);
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      const settings = await openSettingsForShot(window, 'general.appearance');
      await settings.emulateMedia({ colorScheme: theme });
      await expect.poll(() => settings.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(settings);
      const mode = settings.getByRole('group', { name: 'Mode' });
      const control = settings.getByRole('button', { name: 'Theme: Agent Board' });
      await expect(mode.getByRole('button', { name: theme === 'dark' ? 'Dark' : 'Light' })).toHaveAttribute('aria-pressed', 'true');
      let restorePointer = await ignorePointer(settings);
      await settle(settings);
      // The fieldsets, the outer of each name (the Mode switch inside its fieldset is a group named Mode too).
      const top = (await mode.first().boundingBox())!;
      const bottom = (await settings.getByRole('group', { name: 'Theme' }).first().boundingBox())!;
      const clip = { x: top.x - 8, y: top.y - 8, width: Math.max(top.width, bottom.width) + 16, height: bottom.y + bottom.height - top.y + 16 };
      await expect.soft(settings).toHaveScreenshot(`theme-control${suffix}.png`, { ...SHOT, clip });
      await restorePointer();

      await control.click();
      const popover = settings.getByRole('dialog', { name: 'Themes' });
      await expect(popover.getByRole('option', { name: 'Agent Board' })).toHaveAttribute('aria-selected', 'true');
      restorePointer = await ignorePointer(settings);
      await settle(settings);
      await expect.soft(popover).toHaveScreenshot(`theme-popover${suffix}.png`, SHOT);
      await restorePointer();
    } finally {
      await app.close().catch(() => {});
      await removeDataDir(dataDir);
    }
  });
}

for (const { theme, suffix } of [
  { theme: 'light', suffix: '' },
  { theme: 'dark', suffix: '-dark' },
] as const) {
  test(`the keyboard cheat sheet over the board, opened with ? on a selected tile, ${theme}`, async () => {
    needsBaselines(`cheat-sheet${suffix}`);
    const { dir, repo, env } = scratch('waiting');
    const dataDir = tempDataDir();
    const appearance: Record<string, string> = theme === 'dark' ? { AGENT_BOARD_APPEARANCE: 'dark' } : {};
    const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, ...appearance, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
    await listFinishedTurns(window);
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await spawnAgent(window, 'monorepo', 'Pick a database');
      await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });

      // The count and the minimap follow the setting `listFinishedTurns` made: the shot waits for them.
      await expect(window.getByTestId('inbox-count')).toHaveAttribute('data-count', '1');

      await tile(window).click({ position: { x: 40, y: 70 } });
      await window.keyboard.press('?');
      await expect(window.getByRole('dialog', { name: 'Keyboard' })).toBeVisible();
      await pinRandomText(window);
      const restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(`cheat-sheet${suffix}.png`, SHOT);
      await restorePointer();
    } finally {
      await app.close().catch(() => {});
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

/** The board menu with more zones than fit a short window: it stays inside the window, scrolls, and its Settings… row can be reached. */
test('the board menu with a dozen zones in a short window stays inside it and scrolls to its Settings… row', async () => {
  needsBaselines('board-menu-overflow');
  const { dir, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
  await listFinishedTurns(window);
  try {
    await window.setViewportSize({ width: VIEWPORT.width, height: 700 });
    await pinFonts(window);
    await window.evaluate(async () => {
      const { zones } = globalThis.window.agentBoard;
      for (let index = 0; index < 12; index++) {
        await zones.addUnbound({ name: `Zone ${index + 1}`, x: (index % 4) * 320, y: Math.floor(index / 4) * 220, width: 300, height: 200 });
      }
    });
    await expect(window.getByTestId('zone')).toHaveCount(12);
    await window.getByRole('button', { name: 'Board menu' }).click();
    const menu = window.getByRole('dialog', { name: 'Board menu' });
    await expect(menu).toBeVisible();
    await pinRandomText(window);

    // The popover ends inside the window, and the sections are what scroll.
    const bottom = await menu.evaluate((element) => element.getBoundingClientRect().bottom);
    expect(bottom).toBeLessThanOrEqual(700);
    const sections = menu.locator('.board-menu-sections');
    expect(await sections.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);

    const restorePointer = await ignorePointer(window);
    await settle(window);
    await expect.soft(window.locator('body')).toHaveScreenshot('board-menu-overflow.png', SHOT);
    await restorePointer();

    // The Settings… row scrolls into view and is clickable.
    const row = menu.getByRole('button', { name: /^Settings…/ });
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeInViewport();
    await row.click({ trial: true });
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The top-left island names the board shown, with nothing needing you: an amber board with a default repo (its dot's
 * letter dark, the repo as a chip), then a long name, cut short. At 1280 px, where Classic keeps the mark but gives up
 * the chip and Find's hint, and in a 1440 px window, where it has room for both. Shot as the top row alone, so the
 * toolbar's place beside the island is in the picture.
 */
for (const { label, theme, design, width, suffix } of [
  { label: 'Classic, light', theme: 'light', design: 'classic', width: VIEWPORT.width, suffix: '' },
  { label: 'Classic, dark', theme: 'dark', design: 'classic', width: VIEWPORT.width, suffix: '-dark' },
  { label: 'Classic, light, 1440 px', theme: 'light', design: 'classic', width: 1440, suffix: '-1440' },
  { label: 'Simplified, light', theme: 'light', design: 'simplified', width: VIEWPORT.width, suffix: '-simplified' },
  { label: 'Simplified, dark', theme: 'dark', design: 'simplified', width: VIEWPORT.width, suffix: '-simplified-dark' },
] as const) {
  test(`the board's name in the top-left island: an amber board with a default repo, and a long name, ${label}`, async () => {
    needsBaselines(`board-island-repo${suffix}`, `board-island-long${suffix}`);
    const dataDir = tempDataDir();
    const appearance: Record<string, string> = theme === 'dark' ? { AGENT_BOARD_APPEARANCE: 'dark' } : {};
    const { app, window } = await launch(dataDir, { ...RENDER_ENV, ...appearance, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS, { design });
    try {
      await window.setViewportSize({ ...VIEWPORT, width });
      await window.emulateMedia({ colorScheme: theme });
      await pinFonts(window);
      const [board] = await window.evaluate(() => globalThis.window.agentBoard.boards.list());
      const topRow = async (shot: string) => {
        // The board menu's folds go in their order, none skipped.
        const order = ['repo', 'hint', 'mark', 'name', 'title', 'caret'];
        const folds = ((await window.locator('.board').getAttribute('data-folds')) ?? '').split(' ').filter((token) => order.includes(token));
        expect.soft(folds, `${shot}: ${folds.join(' ')}`).toEqual(order.slice(0, folds.length));
        await window.mouse.move(width - 4, VIEWPORT.height / 2);
        await pinRandomText(window);
        const restorePointer = await ignorePointer(window);
        await settle(window);
        await expect.soft(window).toHaveScreenshot(shot, { ...SHOT, clip: { x: 0, y: 0, width, height: 72 } });
        await restorePointer();
      };

      await withDaemon(dataDir, (client) => client.call('boards.update', { id: board!.id, name: 'Payments', color: '#f59f00', defaultRepo: '/Users/me/code/checkout-service' }));
      await expect(window.getByRole('button', { name: 'Board: Payments' })).toBeVisible();
      await expect(window.locator('.board-dot')).toHaveAttribute('data-ink', 'dark');
      await topRow(`board-island-repo${suffix}.png`);

      await withDaemon(dataDir, (client) => client.call('boards.update', { id: board!.id, name: 'Infrastructure migrations Q1', color: '#4c6ef5', defaultRepo: null }));
      await expect(window.getByRole('button', { name: 'Board: Infrastructure migrations Q1' })).toBeVisible();
      await topRow(`board-island-long${suffix}.png`);
    } finally {
      await app.close().catch(() => {});
      await removeDataDir(dataDir);
    }
  });
}

/**
 * The board menu's Boards section, drawn open in the gallery: the board shown ticked, counts of the agents that need
 * you, a muted board's count grey with its bell off, a paused board, a long name cut short, a flow board with what waits at its Your approval,
 * then New board, New flow board and All boards. Then the same searched, with only the board it finds and no grip. Beside them a board's settings sheet with a
 * default repo and folder, each with its ×.
 */
for (const { theme, suffix } of THEMES) {
  test(`the Boards section in the board menu, and a board's settings sheet, ${theme}`, async () => {
    needsBaselines(`board-menu-boards${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, gallerySection('boards-gallery'));
    try {
      const gallery = window.getByTestId('boards-gallery');
      await gallery.scrollIntoViewIfNeeded();
      const menu = gallery.getByRole('dialog', { name: 'Board menu', exact: true });
      await expect(menu.getByTestId('board-row')).toHaveCount(6);
      const searched = gallery.getByRole('dialog', { name: 'Board menu, searched' });
      await expect(searched.getByTestId('board-row')).toHaveCount(1);
      await expect(searched.getByTestId('board-row')).toContainText('Payments');
      await expect(searched.getByTestId('board-row')).toHaveAttribute('draggable', 'false');
      await expect(menu.locator('[data-testid="board-row"][data-current="true"]')).toContainText('Payments');
      await expect(gallery.locator('[data-testid="board-row"][data-muted="true"]')).toContainText('Docs');
      await expect(gallery.getByRole('button', { name: 'No default folder' })).toBeVisible();
      await expect(gallery.getByTestId('board-settings-repo').nth(1)).toHaveText('None');
      // Each of the two sheets holds the People heading, hidden.
      const people = gallery.getByText('People · later');
      await expect(people).toHaveCount(2);
      for (const heading of await people.all()) await expect(heading).toBeHidden();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(gallery).toHaveScreenshot(`board-menu-boards${suffix}.png`, SHOT);
    } finally {
      await app.close().catch(() => {});
      await removeDataDir(dataDir);
    }
  });
}

/**
 * Delete…'s confirm, drawn open in the gallery: a board with live agents (Cancel on the left, Close them and delete,
 * then Move them to the board used last, picked above), and a board with only notes, deleted plainly.
 */
for (const { theme, suffix } of THEMES) {
  test(`a board's delete confirm, ${theme}`, async () => {
    needsBaselines(`delete-board${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, gallerySection('delete-board-gallery'));
    try {
      const gallery = window.getByTestId('delete-board-gallery');
      await gallery.scrollIntoViewIfNeeded();
      const [live, plain] = [gallery.getByTestId('delete-board').first(), gallery.getByTestId('delete-board').last()];
      await expect(live.getByTestId('delete-board-contents')).toHaveText('It has 3 live agents, 1 shell and 5 notes.');
      await expect(live.getByTestId('delete-board-to')).toHaveValue('brd-payments');
      await expect(live.getByRole('button', { name: 'Move them to Payments' })).toBeVisible();
      await expect(live.getByRole('button', { name: 'Close them and delete' })).toBeVisible();
      await expect(plain.getByTestId('delete-board-contents')).toHaveText('No live agents. Its 4 notes go too.');
      await expect(plain.getByRole('button', { name: 'Delete board' })).toBeVisible();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(gallery).toHaveScreenshot(`delete-board${suffix}.png`, SHOT);
    } finally {
      await app.close().catch(() => {});
      await removeDataDir(dataDir);
    }
  });
}

/**
 * New board, drawn open in the gallery: as it opens (no name, no repo, empty, the next colour no board has), and filled
 * in (a repo picked, its own name typed, starting from a crew prefab).
 */
for (const { theme, suffix } of THEMES) {
  test(`the New board dialog, ${theme}`, async () => {
    needsBaselines(`new-board${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, gallerySection('new-board-gallery'));
    try {
      const gallery = window.getByTestId('new-board-gallery');
      await gallery.scrollIntoViewIfNeeded();
      const [opened, filled] = [gallery.getByTestId('new-board').first(), gallery.getByTestId('new-board').last()];
      await expect(opened.getByTestId('new-board-repo')).toHaveText('None');
      await expect(opened.getByRole('button', { name: 'Make board' })).toBeDisabled();
      await expect(filled.getByTestId('new-board-name')).toHaveValue('Website');
      await expect(filled.getByTestId('new-board-prefab')).toHaveValue('Implementer + reviewer');
      await expect(filled.getByRole('button', { name: 'Make board' })).toBeEnabled();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(gallery).toHaveScreenshot(`new-board${suffix}.png`, SHOT);
    } finally {
      await app.close().catch(() => {});
      await removeDataDir(dataDir);
    }
  });
}

/**
 * Pause board, drawn in the gallery: its confirm for a busy board (agents that pause now, mid-turn and waiting on you,
 * clocks that hold) and for a quiet one, then the paused board's bar and the top bar's Paused pill. Under Classic and
 * Simplified, in both themes.
 */
for (const { theme, suffix: themed } of THEMES) {
  for (const design of ['classic', 'simplified'] as const) {
    const suffix = `${design === 'simplified' ? '-simplified' : ''}${themed}`;
    test(`Pause board's confirm, the paused bar and the Paused pill, ${design}, ${theme}`, async () => {
      needsBaselines(`pause-board${suffix}`);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, { design }, gallerySection('pause-board-gallery'));
      try {
        const gallery = window.getByTestId('pause-board-gallery');
        await gallery.scrollIntoViewIfNeeded();
        const [busy, quiet] = [gallery.getByTestId('pause-board').first(), gallery.getByTestId('pause-board').last()];
        await expect(busy.getByTestId('pause-board-agents')).toContainText('3 agents pause now.');
        await expect(busy.getByTestId('pause-board-clocks')).toContainText('2 clocks hold.');
        await expect(quiet.getByTestId('pause-board-agents')).toHaveText('No agent is awake on it.');
        await expect(gallery.getByTestId('paused-bar')).toContainText('Board paused · 4 resting · 2 clocks held');
        await expect(gallery.getByTestId('board-paused-pill')).toHaveText('Paused');
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`pause-board${suffix}.png`, SHOT);
      } finally {
        await app.close().catch(() => {});
        await removeDataDir(dataDir);
      }
    });
  }
}

/**
 * The Boards home, drawn open in the gallery: a card per board with its map, the board shown ringed, a count of the
 * agents that need you, a muted board's count grey with its bell off, a paused board veiled, an empty board, a flow board with what waits at
 * its Your approval, and the line in the head with how many need you on how many boards. Under Classic in both themes, and under Simplified.
 */
for (const { label, theme, design, suffix } of [
  ...THEMES.map((each) => ({ ...each, label: each.theme, design: 'classic' as const })),
  { label: 'Simplified', theme: 'light', design: 'simplified' as const, suffix: '-simplified' },
]) {
  test(`the Boards home, ${label}`, async () => {
    needsBaselines(`boards-home${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, { design }, gallerySection('boards-home-gallery'));
    try {
      const gallery = window.getByTestId('boards-home-gallery');
      await gallery.scrollIntoViewIfNeeded();
      await expect(gallery.getByTestId('boards-home-card')).toHaveCount(6);
      await expect(gallery.locator('[data-testid="boards-home-card"][data-current="true"]')).toContainText('Payments');
      await expect(gallery.locator('[data-testid="boards-home-card"][data-muted="true"]')).toContainText('Docs');
      await expect(gallery.locator('[data-testid="boards-home-card"][data-paused="true"]')).toContainText('Paused');
      await expect(gallery.getByTestId('boards-home-asking')).toBeVisible();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(gallery).toHaveScreenshot(`boards-home${suffix}.png`, SHOT);
    } finally {
      await app.close().catch(() => {});
      await removeDataDir(dataDir);
    }
  });
}

/**
 * Needs you across boards, drawn in the gallery: "+3 elsewhere" beside the pill, the list it opens (each other board's
 * count with its waiting agents under it, the muted board last, grey, with its bell off), and the inbox's heading with
 * the board's name over its Other boards group, unfolded.
 */
for (const { theme, suffix } of THEMES) {
  test(`needs you on other boards: +N elsewhere, its list, and the inbox's Other boards, ${theme}`, async () => {
    needsBaselines(`needs-you-elsewhere${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, gallerySection('elsewhere-gallery'));
    try {
      const gallery = window.getByTestId('elsewhere-gallery');
      await gallery.scrollIntoViewIfNeeded();
      await expect(gallery.getByTestId('needs-you-elsewhere-count')).toHaveText('+3 elsewhere');
      await expect(gallery.getByTestId('elsewhere-board')).toHaveCount(3);
      await expect(gallery.locator('[data-testid="elsewhere-board"][data-muted]')).toContainText('Recipes app · muted');
      await expect(gallery.getByTestId('elsewhere-agent')).toHaveCount(3);
      await expect(gallery.getByTestId('inbox-other-board')).toHaveCount(3);
      await expect(gallery.getByRole('heading', { name: 'Needs you · Payments' })).toBeVisible();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(gallery).toHaveScreenshot(`needs-you-elsewhere${suffix}.png`, SHOT);
    } finally {
      await app.close().catch(() => {});
      await removeDataDir(dataDir);
    }
  });
}

test('the compact window setting: Off by default, then a custom window with its field', async () => {
  needsBaselines('settings-compact-window', 'settings-compact-window-custom');
  const { dir, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
  await listFinishedTurns(window);
  try {
    const settings = await openSettingsForShot(window, 'agents.context');
    await pinFonts(settings);
    const menu = settingsSection(settings, 'Context');
    const select = menu.getByLabel("Compact agents' context at");
    await expect(select).toHaveValue('0');
    await select.selectOption('custom');
    const custom = menu.getByLabel('Custom window, in tokens');
    // Settings takes a save up as the daemon tells its window, which can be after the daemon holds it: text typed before
    // then is overwritten with the saved window, and Enter then changes nothing. Listen before saving.
    await settings.evaluate(() => {
      const heard = new Promise<void>((resolve) => {
        const off = globalThis.window.agentBoard.flowEdges.onSettingsChanged((change) => {
          if (change.settings.compactWindow !== 300_000) return;
          off();
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
      });
      Object.assign(globalThis, { compactWindowHeard: heard });
    });
    await custom.fill('300000');
    await custom.press('Enter');
    await settings.evaluate(() => (globalThis as unknown as { compactWindowHeard: Promise<void> }).compactWindowHeard);
    await expect.poll(() => window.evaluate(() => globalThis.window.agentBoard.flowEdges.settings().then((settings) => settings.compactWindow))).toBe(300_000);
    // The range comes from one place: a window outside it is refused and the field goes back.
    await custom.fill('50000');
    await custom.press('Enter');
    await expect(custom).toHaveValue('300000');
    // It says why at the top of the window, over the page, until it is dismissed: its shadow would fall on the field.
    const refused = settings.locator('.ui-toast', { hasText: 'Could not change the compact window' });
    await expect(refused).toBeVisible();
    await refused.getByRole('button', { name: 'Dismiss' }).click();
    await expect(refused).toHaveCount(0);
    const restorePointer = await ignorePointer(settings);
    await settle(settings);
    // The hints above wrap to fractional line heights, so where a field lands in the page (and so how its text is snapped to pixels) depends
    // on layout and scroll that differ from run to run: the label drifts a row, the box is one pixel taller. Lift the field out of the flow
    // to a whole pixel, as wide as it was and on the colour it sat on, and shoot it there.
    const wholePixelShot = async (field: Locator, name: string) => {
      await field.scrollIntoViewIfNeeded();
      const lift = await field.evaluate((element) => {
        const box = element.getBoundingClientRect();
        let behind = 'transparent';
        for (let node = element.parentElement; node !== null && behind === 'transparent'; node = node.parentElement) {
          behind = getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0)' ? 'transparent' : getComputedStyle(node).backgroundColor;
        }
        const before = element.getAttribute('style');
        element.setAttribute('style', `${before ?? ''};position:fixed;top:40px;left:40px;width:${box.width}px;margin:0;z-index:9999;background:${behind}`);
        return before;
      });
      await expect.soft(field).toHaveScreenshot(name, SHOT);
      await field.evaluate((element, before) => (before === null ? element.removeAttribute('style') : element.setAttribute('style', before)), lift);
    };
    await wholePixelShot(menu.locator('.ui-field', { hasText: "Compact agents' context at" }), 'settings-compact-window.png');
    await wholePixelShot(menu.locator('.ui-field', { hasText: 'Custom window, in tokens' }), 'settings-compact-window-custom.png');
    await restorePointer();
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The groups shot here: all but the ones some builds cut. */
const SHOT_GROUPS = SETTINGS_GROUPS.filter((group) => !CUT_SETTINGS_GROUPS.includes(group.id));

/** The Settings window on each of its groups' pages, the Background service row with its Restart, and searching, light and dark. */
for (const { theme, suffix } of [
  { theme: 'light', suffix: '' },
  { theme: 'dark', suffix: '-dark' },
] as const) {
  test(`the Settings window on each group, ${theme}`, async () => {
    const shots = [
      ...SHOT_GROUPS.map((group) => `settings-window-${group.id}${suffix}`),
      `settings-window-advanced-service${suffix}`,
      `settings-window-board-tidying${suffix}`,
      `settings-window-search${suffix}`,
    ];
    needsBaselines(...shots);
    const dataDir = tempDataDir();
    const appearance: Record<string, string> = theme === 'dark' ? { AGENT_BOARD_APPEARANCE: 'dark' } : {};
    const { app, window } = await launch(dataDir, { ...RENDER_ENV, ...appearance }, RENDER_ARGS);
    try {
      const settings = await openSettingsForShot(window);
      await settings.emulateMedia({ colorScheme: theme });
      await expect.poll(() => settings.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(settings);
      for (const group of SHOT_GROUPS) {
        await openSettingsForShot(window, group.id);
        await pinRandomText(settings);
        const restorePointer = await ignorePointer(settings);
        await settle(settings);
        await expect.soft(settings.locator('body')).toHaveScreenshot(`settings-window-${group.id}${suffix}.png`, SHOT);
        await restorePointer();
      }

      // Advanced › Background service, below the fold on its group's page: its reading, Restart and hint.
      await openSettingsForShot(window, 'advanced.service');
      const service = settings.locator('#settings-section-advanced-service');
      await expect(service.getByRole('button', { name: 'Restart' })).toBeVisible();
      await pinRandomText(settings);
      const restoreServicePointer = await ignorePointer(settings);
      await settle(settings);
      await expect.soft(service).toHaveScreenshot(`settings-window-advanced-service${suffix}.png`, SHOT);
      await restoreServicePointer();

      // Board › Tidying, below the fold on its group's page: the cluster layout's two choices and its hint.
      await openSettingsForShot(window, 'board.tidying');
      const tidying = settings.locator('#settings-section-board-tidying');
      await expect(tidying.getByText('Grid rows and pins', { exact: true })).toBeVisible();
      await pinRandomText(settings);
      const restoreTidyingPointer = await ignorePointer(settings);
      await settle(settings);
      await expect.soft(tidying).toHaveScreenshot(`settings-window-board-tidying${suffix}.png`, SHOT);
      await restoreTidyingPointer();

      // Searching: the sidebar filtered to what holds "path", the page those sections with the matches highlighted.
      await settings.getByRole('searchbox', { name: 'Search settings' }).fill('path');
      await expect(settings.getByRole('main', { name: 'Search' })).toBeVisible();
      await pinRandomText(settings);
      const restorePointer = await ignorePointer(settings);
      await settle(settings);
      await expect.soft(settings.locator('body')).toHaveScreenshot(`settings-window-search${suffix}.png`, SHOT);
      await restorePointer();
    } finally {
      await app.close().catch(() => {});
      await removeDataDir(dataDir);
    }
  });
}

/** Settings › Board › Agent tiles: its switches, two of them on, light and dark. */
for (const { theme, suffix } of [
  { theme: 'light', suffix: '' },
  { theme: 'dark', suffix: '-dark' },
] as const) {
  test(`the Agent tiles section with two parts turned back on, ${theme}`, async () => {
    needsBaselines(`settings-agent-tiles${suffix}`);
    const dataDir = tempDataDir();
    const appearance: Record<string, string> = theme === 'dark' ? { AGENT_BOARD_APPEARANCE: 'dark' } : {};
    const { app, window } = await launch(dataDir, { ...RENDER_ENV, ...appearance }, RENDER_ARGS);
    try {
      const settings = await openSettingsForShot(window, 'board.tiles');
      await settings.emulateMedia({ colorScheme: theme });
      await expect.poll(() => settings.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(settings);
      const section = settingsSection(settings, 'Agent tiles');
      for (const name of ['Expand and ⋯, without hovering', 'Who set its status line']) {
        const toggle = section.getByRole('switch', { name });
        await toggle.click();
        await expect(toggle).toBeChecked();
      }
      const box = section.locator('.settings-box');
      await box.scrollIntoViewIfNeeded();
      const restorePointer = await ignorePointer(settings);
      await settle(settings);
      await expect.soft(box).toHaveScreenshot(`settings-agent-tiles${suffix}.png`, SHOT);
      await restorePointer();
    } finally {
      await app.close().catch(() => {});
      await removeDataDir(dataDir);
    }
  });
}
