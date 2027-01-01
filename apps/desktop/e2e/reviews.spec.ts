import { expect, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import type { ReviewRound } from '@agent-board/daemon/protocol';
import { agents, launch, sessionWindow, spawnAgent, tile, tileAction } from './agent-helpers.ts';
import { test, pickFolderNext, removeDataDir, tempDataDir, browseForZone } from './launch.ts';
import { scratch } from './scratch.ts';
import { showTileParts } from './settings-helpers.ts';

const rounds = (page: Page): Promise<ReviewRound[]> => page.evaluate(() => window.agentBoard.reviews.list());

/** How long the fake reviewer, or the implementer reading a doc, may take. */
const REVIEW_MS = 30_000;

test("a reviewer spawned from an implementer's tile leaves its doc and ends; the doc opens in a Review tab of the implementer's window, is sent back to it, and a second round approves", async () => {
  const { dir, repo, env } = scratch('review');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await showTileParts(window, ['chips']);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Write the code');
    const coder = tile(window).filter({ hasText: 'Write the code' });
    await expect(coder).toHaveAttribute('data-state', 'waiting');
    const [coderAgent] = await agents(window);

    // From its tile: a reviewer starts on the board, dashed, writes its review and is stopped.
    await tileAction(coder, 'Review its work', 'Agent');
    const reviewer = window.locator('[data-testid="agent-tile"][data-reviewer]');
    await expect(reviewer).toHaveCount(1);
    // Its round is a subtitle, not part of its name; the whole name is the tooltip.
    await expect(reviewer.locator('.hybrid-tile-name')).toHaveText('Write the code');
    await expect(reviewer.locator('.hybrid-tile-subtitle')).toHaveText('Review · r1');
    // The fake types its doc a word at a time: allow for a busy machine.
    await expect(reviewer).toHaveAttribute('data-state', 'done', { timeout: REVIEW_MS });
    await expect.poll(async () => (await rounds(window))[0]?.status).toBe('ready');

    // Its chip on the implementer's tile opens the implementer's window on the Review tab.
    await coder.getByTestId('tile-review').click();
    const win = sessionWindow(window);
    await expect(win).toHaveAttribute('data-session-id', coderAgent!.sessionId);
    await expect(win.getByRole('tab', { name: 'Review · round 1' })).toHaveAttribute('aria-selected', 'true');
    const viewer = win.getByTestId('review-viewer');
    await expect(viewer.getByTestId('review-verdict')).toContainText('Changes requested');
    await expect(viewer.getByTestId('review-verdict')).toContainText('1 blocker · 1 major · 1 minor left');
    await expect(viewer.getByRole('region', { name: 'Blocker' })).toContainText('The worktree moves while the PTY still holds its cwd');
    await expect(viewer.getByRole('button', { name: 'src/sessions/move.ts:88' })).toBeVisible();
    await expect(viewer.getByRole('button', { name: 'Approve and merge' })).toBeDisabled();
    await expect(viewer).toContainText('1 blocker still open.');
    await expect(viewer.getByTestId('review-cap')).toHaveText('cap 3');

    // Sent back, it is the implementer's next message (which the fake, typing a word at a time, takes a while to echo).
    await viewer.getByRole('button', { name: 'Send to implementer' }).click();
    await expect
      .poll(async () => (await agents(window)).find((agent) => agent.sessionId === coderAgent!.sessionId)?.lastMessage, { timeout: REVIEW_MS })
      .toMatch(/^Done: ⟨hand-off from “Write the code · review r1” · agent:[0-9a-f-]+⟩ Hand-off from “Write the code · review r1” \(its review, round 1\): # Review of the work so far Verdict: Changes requested/);
    await expect(viewer.getByTestId('review-round').first()).toContainText('sent');

    // The terminal is a tab away, still attached.
    await win.getByRole('tab', { name: 'Terminal' }).click();
    await expect(viewer).toHaveCount(0);
    await expect(win.getByTestId('session-terminal')).toBeVisible();
    await win.getByRole('tab', { name: 'Review · round 1' }).click();

    // A second round reviews the fixes: it approves, the old findings struck through.
    await viewer.getByRole('button', { name: 'Start round 2' }).click();
    await expect(win.getByRole('tab', { name: 'Review · round 2' })).toBeVisible();
    await expect(viewer.getByTestId('review-round')).toHaveCount(2);
    // Round 1's reviewer is done with: it goes, its doc kept.
    await expect(reviewer).toHaveCount(1);
    await expect(reviewer).toContainText('Review · r2');
    await expect(viewer.getByTestId('review-verdict')).toContainText('Approve', { timeout: REVIEW_MS });
    await expect(viewer.getByRole('region', { name: 'Blocker' })).toContainText('1 resolved');
    await expect(viewer.locator('[data-testid="review-finding"][data-resolved="true"]')).toHaveCount(2);
    // No pull request yet, so nothing to merge.
    await expect(viewer).toContainText('Write the code has no open pull request.');
    // Round 1 is still there to read.
    await viewer.getByTestId('review-round').first().click();
    await expect(viewer.getByTestId('review-verdict')).toContainText('Changes requested');

    // Dragged to an edge it is beside the terminal, on the round being read and as far down it; and so on the other edge.
    const panes = win.getByTestId('window-panes');
    // The Review hides them while it is the row's.
    const body = win.locator('[data-testid="window-panes"]:visible, [data-testid="session-window-cover"]');
    const dragTo = async (x: number) => {
      const [tab, over] = [(await win.getByRole('tab', { name: /^Review/ }).boundingBox())!, (await body.boundingBox())!];
      await window.mouse.move(tab.x + 20, tab.y + tab.height / 2);
      await window.mouse.down();
      await window.mouse.move(over.x + over.width * x, over.y + over.height / 2, { steps: 16 });
      await window.mouse.up();
      await expect(panes).toHaveAttribute('data-panes', '2');
      await expect(viewer).toHaveCount(1);
      await expect(win.getByTestId('session-terminal')).toBeVisible();
      await expect(viewer.getByTestId('review-verdict')).toContainText('Changes requested');
    };
    await dragTo(0.97);
    const down = await viewer.getByTestId('review-doc').evaluate((doc) => {
      doc.scrollTop = 40;
      return doc.scrollTop;
    });
    await dragTo(0.03);
    await expect.poll(() => viewer.getByTestId('review-doc').evaluate((doc) => doc.scrollTop)).toBe(down);

    // Dismissing an earlier round leaves the tab open on the latest.
    await viewer.getByRole('button', { name: 'Dismiss' }).click();
    await expect(viewer.getByRole('button', { name: 'Dismiss' })).toBeDisabled();
    await expect(win.getByRole('tab', { name: /^Review/ })).toHaveAttribute('aria-selected', 'true');

    // Dismissed, the latest round's tab closes and its reviewer goes; its doc stays.
    await viewer.getByTestId('review-round').last().click();
    await viewer.getByRole('button', { name: 'Dismiss' }).click();
    // Its tab goes, with its side.
    await expect(panes).toHaveAttribute('data-panes', '1');
    await expect(win.getByRole('tab', { name: /^Review/ })).toHaveCount(0);
    await expect(reviewer).toHaveCount(0);
    expect((await rounds(window)).map((round) => [round.round, round.status, round.dismissedAt !== null])).toEqual([
      [1, 'ready', true],
      [2, 'ready', true],
    ]);

    // Asked for again from the tile, the docs can still be read.
    await win.getByRole('button', { name: 'Back to its tile' }).click();
    await coder.getByTestId('tile-review').click();
    await expect(sessionWindow(window).getByRole('tab', { name: 'Review · round 2' })).toHaveAttribute('aria-selected', 'true');
    await expect(sessionWindow(window).getByTestId('review-verdict')).toContainText('Approve');
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const [view, clickOpens, testId] of [
  ['pop-up', '', 'agent-popup'],
  ['session window', undefined, 'session-window'],
] as const) {
  test(`Show its reviewer, from the ⋯ of an implementer's ${view}, puts the ${view} away and shows the reviewer's tile`, async () => {
    const { dir, repo, env } = scratch('review');
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, { ...env, ...(clickOpens === undefined ? {} : { AGENT_BOARD_CLICK_OPENS: clickOpens }) });
    try {
      await window.emulateMedia({ reducedMotion: 'reduce' });
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await spawnAgent(window, 'monorepo', 'Write the code');
      const coder = tile(window).filter({ hasText: 'Write the code' }).and(window.locator(':not([data-reviewer])'));
      await expect(coder).toHaveAttribute('data-state', 'waiting');
      await tileAction(coder, 'Review its work', 'Agent');
      const reviewer = window.locator('[data-testid="agent-tile"][data-reviewer]');
      await expect(reviewer).toHaveAttribute('data-state', 'done', { timeout: REVIEW_MS });

      await coder.dblclick();
      const open = window.getByTestId(testId);
      await expect(open).toBeVisible();
      await tileAction(open.locator('.session-window-head'), 'Show its reviewer', 'Board');
      await expect(open).toBeHidden();
      await expect(window.locator('.react-flow__node.selected')).toHaveCount(1);
      await expect(window.locator('.react-flow__node.selected').locator(reviewer)).toBeInViewport({ ratio: 1 });
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("a popped-out implementer's tile's Open review brings its window forward on its Review tab", async () => {
  const { dir, repo, env } = scratch('review');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Write the code');
    const coder = tile(window).filter({ hasText: 'Write the code' });
    await expect(coder).toHaveAttribute('data-state', 'waiting');
    const [coderAgent] = await agents(window);
    await tileAction(coder, 'Review its work', 'Agent');
    await expect.poll(async () => (await rounds(window))[0]?.status, { timeout: REVIEW_MS }).toBe('ready');

    // Popped out from its tile (the board keeps which agents are out), it is its pop-up in a window of its own.
    const [popped] = await Promise.all([
      app.waitForEvent('window'),
      tileAction(coder, 'Pop out'),
    ]);
    const own = popped.getByTestId('session-window');
    await expect(own).toHaveAttribute('data-session-id', coderAgent!.sessionId);
    const reviewTab = own.getByRole('tab', { name: 'Review · round 1' });
    // Before it is asked for, its Review view is in the sidebar only, not a tab in the row.
    await expect(reviewTab).toHaveCount(0);

    // Its tile's Open review goes to that window, on its Review tab; the board opens no session window of its own.
    await tileAction(coder, 'Open review', 'Agent');
    await expect(reviewTab).toHaveAttribute('aria-selected', 'true');
    await expect(own.getByTestId('review-viewer').getByTestId('review-verdict')).toContainText('Changes requested');
    await expect(sessionWindow(window)).toHaveCount(0);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
