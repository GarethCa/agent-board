import { expect, type Locator, type Page } from '@playwright/test';
import type { Board, Zone } from '@agent-board/daemon/protocol';
import { fakeBinDir } from '@agent-board/fake-harness';
import { createFakeGitHub, createTempKeychain, FAKE_GITHUB_STATE, type FakeGitHubPullRequest } from '@agent-board/tracker/testing';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { agents, launch, listFinishedTurns, pickChatLook, screen, sessionWindow, setClickOpens, tile, tileAction } from './agent-helpers.ts';
import { showTethers, tokenOf, untilStill, viewSettled, viewTransform, withDaemon } from './board-helpers.ts';
import { demoReady, makeRepo, pinLines, pinPaths, pinRandomLooks, scenarioPicker, seedBoard, stillBoard } from './demo-board.ts';
import { fakePhone, IPHONE } from './fake-phone.ts';
import { openAddZone, OWN_TAB, removeDataDir, tempDataDir, test } from './launch.ts';
import { ignorePointer, RENDER_ARGS, RENDER_ENV, settle, VIEWPORT } from './render.ts';
import { scratch } from './scratch.ts';
import { putDocsOnBoard, showTileParts } from './settings-helpers.ts';

// The README's screenshots, made by `pnpm readme:screenshots`. The app runs on the fake claude with a seeded demo
// board, drawn the way the visual spec draws it (./render.ts: software rendering, one device pixel per CSS pixel, motion
// off, a fixed locale and time zone). Unlike the visual spec the fonts are the app's own, so the shots show its real look.
// Light theme, but for one shot of the board in the dark one. Each PNG is recompressed to a small palette before it is written to docs/assets/screenshots/.
test.use({ viewport: null });

/** The app as people get it: its own tile design and chat look, where `launch` gives the other specs the older ones. */
const README_ENV = { ...RENDER_ENV, AGENT_BOARD_TILE_DESIGN: '', AGENT_BOARD_CHAT_LOOK: '' };

const OUT = join(import.meta.dirname, '..', '..', '..', 'docs', 'assets', 'screenshots');

/** Writes `png` to `docs/assets/screenshots/<name>.png`, quantised: UI flat colours take a fraction of the bytes. */
async function write(name: string, png: Buffer): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await sharp(png).png({ palette: true, quality: 90, effort: 10, compressionLevel: 9 }).toFile(join(OUT, `${name}.png`));
}


/**
 * Shoots the whole window once the page is still. Taken through the DevTools protocol at two device pixels per CSS pixel
 * for retina screens: Playwright's own screenshot of an Electron window is at one. A window that already paints at two
 * (demo mode's) comes out at four, and is scaled down to two.
 */
async function shoot(page: Page, name: string, size: { width: number; height: number } = VIEWPORT): Promise<void> {
  const restorePointer = await ignorePointer(page);
  await settle(page);
  await stillBoard(page);
  const session = await page.context().newCDPSession(page);
  const { data } = await session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip: { x: 0, y: 0, ...size, scale: 2 } });
  await session.detach();
  const width = size.width * 2;
  const shot = Buffer.from(data, 'base64');
  // Demo mode's offscreen window paints at two device pixels already (reporting one), so its capture comes out at four.
  await write(name, (await sharp(shot).metadata()).width === width ? shot : await sharp(shot).resize(width, size.height * 2, { kernel: 'lanczos3' }).png().toBuffer());
  await restorePointer();
}

/** Like `shoot`, for a window with a web tab: that page is a view of its own over the window, so it is shot on its own and laid over the window's shot at the tab's area. */
async function shootWithPage(page: Page, webPage: Page, area: { x: number; y: number; width: number; height: number }, name: string, pin: () => Promise<void>): Promise<void> {
  const restorePointer = await ignorePointer(page);
  await settle(page);
  await stillBoard(page);
  await pin();
  const shotOf = async (target: Page, clip: { x: number; y: number; width: number; height: number }) => {
    const session = await target.context().newCDPSession(target);
    const { data } = await session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip: { ...clip, scale: 2 } });
    await session.detach();
    return Buffer.from(data, 'base64');
  };
  const board = await shotOf(page, { x: 0, y: 0, ...VIEWPORT });
  const inner = await webPage.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const content = await shotOf(webPage, { x: 0, y: 0, width: Math.min(inner.width, Math.round(area.width)), height: Math.min(inner.height, Math.round(area.height)) });
  const composed = await sharp(board).composite([{ input: content, left: Math.round(area.x * 2), top: Math.round(area.y * 2) }]).png().toBuffer();
  await write(name, composed);
  await restorePointer();
}


test('the README screenshots: the board, an expanded tile, the session window, the inbox and Add zone', async () => {
  const { dir, env } = scratch('output');
  const github = createFakeGitHub({
    ...FAKE_GITHUB_STATE,
    repos: [
      { nameWithOwner: 'acme/storefront', description: 'The web storefront' },
      { nameWithOwner: 'acme/billing-api', description: 'Invoices and payments' },
      { nameWithOwner: 'acme/design-system', description: 'Shared components' },
    ],
  });
  const dataDir = tempDataDir();
  const { app, window } = await launch(
    dataDir,
    { ...env, ...README_ENV, PATH: `${scenarioPicker(dir, 'demo-work')}:${env.PATH}`, AGENT_BOARD_GH: github.gh, SHELL: '/bin/sh' },
    RENDER_ARGS,
  );
  await listFinishedTurns(window);
  try {
    await window.setViewportSize(VIEWPORT);
    await seedFullBoard(window, dir);
    await demoReady(window);
    await hideMinimap(window);
    // Fit View frames the nodes as they are: let them stop growing, shrinking and moving first.
    await stillBoard(window);
    await window.getByRole('button', { name: 'Fit View' }).click();
    await pinRandomLooks(window);
    await pinPaths(window);
    await shoot(window, 'board');

    await window.getByTestId('inbox-count').click();
    await expect(window.getByTestId('needs-you-inbox')).toBeVisible();
    const prompts = window.getByTestId('inbox-prompt');
    await expect(prompts).toHaveCount(2);
    await expect(prompts.filter({ hasText: 'rm -rf dist' })).toHaveCount(1);
    await expect(prompts.filter({ hasText: 'Its general-purpose subagent wants to use Bash' }).filter({ hasText: 'rm -rf build' })).toHaveCount(1);
    await pinRandomLooks(window);
    await shoot(window, 'inbox');
    await window.keyboard.press('Escape');

    const popover = await openAddZone(window, 'GitHub');
    await expect(popover.getByRole('option').first()).toBeVisible();
    await pinRandomLooks(window);
    await pinPaths(window);
    await shoot(window, 'add-zone');
    await window.keyboard.press('Escape');

    // A double-click opens the session window; Expand in place is the setting that opens the tile where it sits instead.
    const finished = tile(window).filter({ has: window.getByText('Fix checkout flake', { exact: true }) });
    await finished.dblclick();
    await expect(sessionWindow(window)).toBeVisible();
    await expect(screen(window)).toContainText('12 passed');
    await pinRandomLooks(window);
    await shoot(window, 'session-window');
    await sessionWindow(window).getByRole('button', { name: 'Close session window' }).click();

    await setClickOpens(window, 'Expand in place');
    // The tile expanded in place pushes the api-service zone up above it, and that zone's sticky would land under the
    // floating toolbar: the board's other shots have shown it, so this one takes it off.
    await window.evaluate(async () => {
      const sticky = (await globalThis.window.agentBoard.items.list()).find((item) => item.kind === 'sticky' && String((item.data as { text?: unknown }).text).startsWith('**Ship Friday**'));
      if (sticky === undefined) throw new Error('no Ship Friday sticky on the board');
      await globalThis.window.agentBoard.items.delete(sticky.id);
    });
    await expect(window.getByText('cache decision')).toHaveCount(0);
    await finished.dblclick();
    await expect(window.getByTestId('expanded-tile')).toBeVisible();
    await expect(screen(window)).toContainText('12 passed');
    // The board's heading and its zones' tops sit under the floating toolbar: scroll the board down, on bare desk left
    // of the zone, until the zone's tab is well clear of it.
    await viewSettled(window);
    const zoneTab = window.getByTestId('zone-tab').filter({ hasText: 'web-app' });
    for (let i = 0; i < 12 && (await zoneTab.boundingBox())!.y < 150; i++) {
      await window.mouse.move(24, 400);
      await window.mouse.wheel(0, -40);
      await untilStill(() => viewTransform(window));
    }
    expect((await zoneTab.boundingBox())!.y).toBeGreaterThanOrEqual(150);
    await pinRandomLooks(window);
    await shoot(window, 'expanded-tile');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    github.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Lets go of what is selected, by a click on the bare board at its left edge, halfway down, and checks it took. */
async function hideMinimap(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Minimap', exact: true }).click();
  await expect(page.locator('.board-minimap')).toHaveCount(0);
}

/** The demo board with a third zone, two more agents and a queue: as full as a real one, for the board's own shots. */
async function seedFullBoard(page: Page, dir: string): Promise<void> {
  await seedBoard(page, dir);
  const zone = await addZone(page, makeRepo(dir, 'docs-site'), { x: 920, y: 490, width: 640, height: 320 }, '#f76707');
  await startAgent(page, { zoneId: zone.id, name: 'Rewrite the quick start', prompt: 'Rewrite the quick start', position: { x: 30, y: 50 } });
  await startAgent(page, { zoneId: zone.id, name: 'Fix broken links', prompt: 'Fix broken links', position: { x: 30, y: 190 } });
  await page.evaluate(async (zoneId) => {
    const { items } = window.agentBoard;
    const queue = await items.create({ kind: 'queue', zoneId, x: 310, y: 50, width: 300, height: 240, data: { title: 'Docs backlog', madeBy: { kind: 'user' }, audience: 'agents', noAgents: false, count: 0 } });
    for (const text of ['Shots for the tour', 'Explain hand-offs', 'Update the FAQ']) await items.changeQueue(queue.id, { action: 'add', text });
  }, zone.id);
  await expect(tile(page)).toHaveCount(8);
}

async function deselectAll(page: Page): Promise<void> {
  const pane = (await page.locator('.board .react-flow__pane').first().boundingBox())!;
  await page.mouse.click(pane.x + 16, pane.y + pane.height / 2);
  await expect(page.getByRole('button', { name: /Ask Claude…/ })).toHaveCount(0);
}

/** Draws every time of day in `locator`'s text as the demo's morning, in place of the clock's at the run. */
async function pinTimes(locator: Locator): Promise<void> {
  await locator.evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      node.data = node.data.replace(/\b\d{2}:\d{2}\b/g, '09:14');
    }
  });
}

/**
 * Puts `sessionId` on a daily clock whose card sits at `at` in zone `zoneId`. A new clock heads its zone's top row,
 * moving the rest of the zone down and its edge with them: they are put back as they were.
 */
async function scheduleInPlace(page: Page, zoneId: string, sessionId: string, at: { x: number; y: number }): Promise<void> {
  const before = await page.evaluate(async (id) => {
    const board = window.agentBoard;
    return {
      zone: (await board.zones.list()).find((each) => each.id === id)!,
      agents: (await board.agents.list()).filter((each) => each.zoneId === id),
      items: (await board.items.list()).filter((each) => each.zoneId === id),
    };
  }, zoneId);
  const clocks = page.getByTestId('clock');
  const count = await clocks.count();
  await page.evaluate((id) => window.agentBoard.agents.setSchedule(id, { cron: '30 6 * * *', prompt: 'Check last night’s build' }), sessionId);
  await expect(clocks).toHaveCount(count + 1);
  await page.evaluate(
    async ({ zone, agents, items, at }) => {
      const board = window.agentBoard;
      await board.zones.update(zone.id, { x: zone.x, y: zone.y, width: zone.width, height: zone.height });
      for (const agent of agents) if (agent.position) await board.agents.move(agent.sessionId, { zoneId: zone.id, x: agent.position.x, y: agent.position.y });
      for (const item of items) await board.items.update({ id: item.id, x: item.x, y: item.y });
      const known = new Set(items.map((item) => item.id));
      const clock = (await board.items.list()).find((item) => item.kind === 'clock' && item.zoneId === zone.id && !known.has(item.id))!;
      await board.items.update({ id: clock.id, ...at });
    },
    { ...before, at },
  );
}

/**
 * The README's wide hero: one zone at work, framed close enough that its tiles read at the README's width (960 px):
 * an agent writing a document, one running subagents, one on a clock and one asking to run a command.
 */
const HERO_VIEWPORT = { width: 1440, height: 800 };

test('the README screenshots: the wide hero, one zone at work', async () => {
  const { dir, env } = scratch('output');
  const dataDir = tempDataDir();
  // Demo mode gives the spec a camera that frames any part of the board, and hides the dev-only chrome.
  const { app, window: page } = await launch(dataDir, { ...env, ...README_ENV, AGENT_BOARD_DEMO: '1', PATH: `${scenarioPicker(dir, 'demo-work')}:${env.PATH}`, SHELL: '/bin/sh' }, RENDER_ARGS);
  await listFinishedTurns(page);
  try {
    await page.setViewportSize(HERO_VIEWPORT);
    // The zone shows a document's card, which only Settings' switch puts on the board.
    await putDocsOnBoard(page);
    const zone = await page.evaluate(async (path) => {
      const result = await window.agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 940, height: 480, color: '#f76707' });
      if (result.status !== 'added') throw new Error(result.message);
      return result.zone;
    }, makeRepo(dir, 'docs-site'));
    // Named for its work, as in the board-in-use shot: the fake claude picks its scenario by the worktree folder the name gives.
    const spawn = (name: string, prompt: string, x: number, y: number) =>
      page.evaluate(
        async (params) => {
          const result = await window.agentBoard.agents.spawn(params);
          if (result.status !== 'started') throw new Error(result.message);
          return result.agent;
        },
        { zoneId: zone.id, name, prompt, position: { x, y }, cols: 100, rows: 30 },
      );
    // Two columns of the zone are an agent and what sits to its right (its document's card, its clock).
    await spawn('Write the release plan', 'Doc on the board: docs/release-plan.md', 30, 40);
    await spawn('Build the search index', 'Build the search index', 640, 40);
    const scheduled = await spawn('Check the build', 'Check the build', 30, 300);
    await spawn('Clear the old build', 'Clear the old build', 640, 300);

    const named = (name: string) => tile(page).filter({ has: page.getByText(name, { exact: true }) });
    await expect(page.getByTestId('doc-card')).toContainText('Release 1.4 plan', { timeout: 60_000 });
    await expect(named('Build the search index').getByTestId('character')).toHaveCount(3, { timeout: 60_000 });
    await expect(named('Clear the old build')).toHaveAttribute('data-needs-you', 'true', { timeout: 60_000 });
    await expect(named('Check the build')).toHaveAttribute('data-state', 'idle', { timeout: 60_000 });
    await scheduleInPlace(page, zone.id, scheduled.sessionId, { x: 340, y: 300 });
    // Framed this close, the minimap would sit over the bottom-right tile: hidden with its own button, as a user would.
    await page.getByRole('button', { name: 'Minimap', exact: true }).click();
    await expect(page.locator('.board-minimap')).toHaveCount(0);
    await stillBoard(page);
    await page.evaluate(async (id) => {
      const framed = (await window.agentBoard.zones.list()).find((each) => each.id === id)!;
      await window.__demo!.camera!({ x: framed.x, y: framed.y, width: framed.width, height: framed.height }, 0);
    }, zone.id);
    await untilStill(() => viewTransform(page));
    await pinRandomLooks(page);
    await pinPaths(page);
    await pinLines(page, { 'Doc on the board: docs/release-plan.md': 'Write docs/release-plan.md' });
    await shoot(page, 'board-at-work', HERO_VIEWPORT);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README screenshots: the board in the dark theme', async () => {
  const { dir, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(
    dataDir,
    { ...env, ...README_ENV, AGENT_BOARD_APPEARANCE: 'dark', PATH: `${scenarioPicker(dir, 'demo-work')}:${env.PATH}`, SHELL: '/bin/sh' },
    RENDER_ARGS,
  );
  await listFinishedTurns(window);
  try {
    await window.setViewportSize(VIEWPORT);
    // Playwright pins the page to light; the setting has the window in dark mode, as macOS would.
    await window.emulateMedia({ colorScheme: 'dark' });
    await expect(window.locator('html')).toHaveAttribute('data-theme', 'dark');
    await seedFullBoard(window, dir);
    await demoReady(window);
    await hideMinimap(window);
    // Fit View frames the nodes as they are: let them stop growing, shrinking and moving first.
    await stillBoard(window);
    await window.getByRole('button', { name: 'Fit View' }).click();
    await pinRandomLooks(window);
    await pinPaths(window);
    await shoot(window, 'board-dark');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README screenshots: flows, the review doc and the chat view', async () => {
  const { dir, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, { ...env, ...README_ENV, PATH: `${scenarioPicker(dir, 'demo-work')}:${env.PATH}`, SHELL: '/bin/sh' }, RENDER_ARGS);
  await listFinishedTurns(page);
  try {
    await page.setViewportSize(VIEWPORT);
    // The review and PR chips are tile parts Settings turns on: the shot is about them.
    await showTileParts(page, ['chips']);
    const zone = await page.evaluate(async (path) => {
      const result = await window.agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 1260, height: 330, color: '#4c6ef5' });
      if (result.status !== 'added') throw new Error(result.message);
      return result.zone;
    }, makeRepo(dir, 'storefront'));
    const spawn = (prompt: string, x: number, y: number) =>
      page.evaluate(
        async (params) => {
          const result = await window.agentBoard.agents.spawn(params);
          if (result.status !== 'started') throw new Error(result.message);
          return result.agent;
        },
        { zoneId: zone.id, prompt, position: { x, y }, cols: 100, rows: 30 },
      );
    // A gap between the tiles (~275 for the plan edge, whose label is wide, ~185 for the other) leaves a visible line and arrowhead each side of each label; the reviewer sits below.
    const planner = await spawn('Plan the checkout', 20, 50);
    const coder = await spawn('Write the code', 550, 50);
    const shipper = await spawn('Ship the release', 990, 50);
    for (const name of ['Plan the checkout', 'Write the code', 'Ship the release']) {
      await expect(tile(page).filter({ hasText: name })).toHaveAttribute('data-state', 'idle', { timeout: 30_000 });
    }

    // Both edges hand on by themselves: the planner's plan when its turn ends, the coder's handover once the pull request's checks pass.
    writeFileSync(join(planner.worktree, 'plan.md'), '# Plan\n\n1. Validate the cart.\n2. Charge the card.\n');
    writeFileSync(join(coder.worktree, 'handover.md'), '# Handover\n\nThe checkout validates the cart and charges the card.\n');
    await page.evaluate(
      async ({ a, b, c }) => {
        await window.agentBoard.flowEdges.create({ from: a, to: b, payload: 'handover', path: 'plan.md', trigger: 'auto' });
        await window.agentBoard.flowEdges.create({ from: b, to: c, payload: 'handover', path: 'handover.md', conditions: [{ kind: 'pr-checks' }] });
      },
      { a: planner.sessionId, b: coder.sessionId, c: shipper.sessionId },
    );
    await expect(page.getByTestId('flow-edge')).toHaveCount(2);

    // The coder finishes a turn, and its hand-off is held: the pull request's checks can't pass with no pull request.
    await page.evaluate((id) => window.agentBoard.agents.answer(id, 'Now open the pull request'), coder.sessionId);
    await expect(page.getByTestId('rail-token-note').filter({ hasText: 'held' })).toHaveText('held until CI green', { timeout: 30_000 });

    // A reviewer: its tile is dashed, and it ends once its review doc is in.
    const coderTile = page.locator(`[data-testid="agent-tile"][data-session-id="${coder.sessionId}"]`);
    // Its buttons take a click once the pointer is on it.
    await coderTile.hover();
    await tileAction(coderTile, 'Review its work', 'Review & gate');
    const reviewer = page.locator('[data-testid="agent-tile"][data-reviewer]');
    await expect(reviewer).toHaveAttribute('data-state', 'done', { timeout: 60_000 });
    await expect.poll(async () => (await page.evaluate(() => window.agentBoard.reviews.list()))[0]?.status).toBe('ready');
    await expect(tile(page)).toHaveCount(4);
    // The reviewer lands beside its implementer: move it clear of both edges.
    await page.evaluate(
      async ([id, zoneId]) => window.agentBoard.agents.move(id as string, { zoneId: zoneId as string, x: 20, y: 320 }),
      [await reviewer.getAttribute('data-session-id'), zone.id],
    );

    // Fit View frames the nodes as they are: let them stop growing, shrinking and moving first.
    await stillBoard(page);
    await page.getByRole('button', { name: 'Fit View' }).click();
    await stillBoard(page);
    const rules = page.getByRole('complementary', { name: 'Edge rules' });
    await page.getByTestId('rail-token').filter({ hasText: 'handover.md' }).locator('.rail-token-open').click();
    await expect(rules).toBeVisible();
    await expect(rules).toContainText('Write the code');
    await expect(rules).toContainText('no pull request yet');
    await expect(rules.getByTestId('edge-rules-preview')).toContainText('The checkout validates the cart');
    // The panel slides in: zoom steps are taken about the pane's centre, so let it come to rest first.
    let panel = '';
    let panelStill = 0;
    await expect
      .poll(async () => {
        const now = JSON.stringify(await rules.boundingBox());
        panelStill = now === panel ? panelStill + 1 : 0;
        panel = now;
        return panelStill;
      }, { intervals: [100] })
      .toBeGreaterThanOrEqual(5);
    await stillBoard(page);
    // Zoom out two steps and pan the board into the space left of the panel, so the panel covers no tile or edge.
    // Each step settles before the next.
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await stillBoard(page);
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await stillBoard(page);
    await page.keyboard.press('h');
    const box = await page.getByTestId('zone').boundingBox();
    if (!box) throw new Error('the zone has no box');
    await page.mouse.move(600, 150);
    await page.mouse.down();
    await page.mouse.move(600 + 20 - box.x, 150, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.press('v');
    await stillBoard(page);
    await pinRandomLooks(page);
    await pinPaths(page);
    await shoot(page, 'flow-edges');
    await rules.getByRole('button', { name: 'Close edge rules' }).click();

    // The review doc is a tab of the implementer's window.
    await coderTile.hover();
    await tileAction(coderTile, 'Open review', 'Review & gate');
    const win = sessionWindow(page);
    await expect(win.getByRole('tab', { name: 'Review · round 1' })).toHaveAttribute('aria-selected', 'true');
    await expect(win.getByTestId('review-verdict')).toContainText('Changes requested');
    await pinRandomLooks(page);
    await pinPaths(page);
    await shoot(page, 'review-doc');
    await win.getByRole('button', { name: 'Close session window' }).click();

    // The chat view reads the agent's transcript.
    await coderTile.dblclick();
    await expect(win).toBeVisible();
    await win.getByRole('tab', { name: 'Terminal' }).click();
    await win.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
    const chat = win.getByTestId('chat-view');
    await expect(chat.getByTestId('chat-assistant').last()).toContainText('Done: Now open the pull request');
    // Folded, the look people start with: each turn's steps are one row, the last turn's opened to show them.
    await chat.getByTestId('chat-work').last().getByRole('button').first().click();
    await expect(chat.getByTestId('chat-tool').first()).toBeVisible();
    await pinRandomLooks(page);
    await shoot(page, 'chat-view');
    // The same chat in two of its other looks.
    for (const look of ['Thread', 'Cards'] as const) {
      await pickChatLook(win, look);
      await expect(chat.getByTestId('chat-assistant').last()).toBeVisible();
      // The picker's button lets go of the focus and its tooltip.
      await page.mouse.move(640, 790);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      await pinRandomLooks(page);
      await shoot(page, `chat-look-${look.toLowerCase()}`);
    }
    expect((await agents(page)).length).toBe(4);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README screenshots: an orchestrator with its crew', async () => {
  const { dir, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, { ...env, ...README_ENV, PATH: `${scenarioPicker(dir, 'demo-work')}:${env.PATH}`, SHELL: '/bin/sh' }, RENDER_ARGS);
  await listFinishedTurns(page);
  try {
    await page.setViewportSize(VIEWPORT);
    const zone = await page.evaluate(async (path) => {
      const result = await window.agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 1140, height: 560, color: '#4c6ef5' });
      if (result.status !== 'added') throw new Error(result.message);
      return result.zone;
    }, makeRepo(dir, 'storefront'));
    const spawn = (prompt: string, x: number, y: number) =>
      page.evaluate(
        async (params) => {
          const result = await window.agentBoard.agents.spawn(params);
          if (result.status !== 'started') throw new Error(result.message);
          return result.agent;
        },
        { zoneId: zone.id, prompt, position: { x, y }, cols: 100, rows: 30 },
      );

    // The orchestrator starts two workers through the board's MCP tool and CLI: each takes a turn's worth of time to start.
    const lead = await spawn('Lead two: Fix checkout flake', 40, 80);
    await expect(tile(page)).toHaveCount(3, { timeout: 60_000 });
    await expect(page.locator('[data-testid="agent-tile"][data-orchestrator]').getByTestId('crew-count')).toHaveText('2');
    await expect(tile(page).filter({ has: page.getByTitle('worker one', { exact: true }) })).toHaveAttribute('data-state', 'idle', { timeout: 30_000 });
    await expect(tile(page).filter({ has: page.getByTitle('worker two', { exact: true }) })).toHaveAttribute('data-state', 'idle', { timeout: 30_000 });
    // Their names steer the fake: named for their work for the shot.
    for (const [from, to] of [
      ['Lead two: Fix checkout flake', 'Fix checkout flake'],
      ['worker one', 'Retry declined cards'],
      ['worker two', 'Test the checkout'],
    ] as const) {
      const id = await tile(page).filter({ has: page.getByTitle(from, { exact: true }) }).getAttribute('data-session-id');
      await page.evaluate(([id, name]) => window.agentBoard.agents.setName(id as string, name as string), [id, to]);
      await expect(tile(page).filter({ has: page.getByTitle(to, { exact: true }) })).toHaveCount(1);
    }
    // The workers land beside the orchestrator: move them out so each tile has clear space around it.
    const crew = (await agents(page)).filter((agent) => agent.sessionId !== lead.sessionId);
    for (const [index, worker] of crew.entries()) {
      await page.evaluate(([id, zoneId, x]) => window.agentBoard.agents.move(id as string, { zoneId: zoneId as string, x: x as number, y: 80 }), [worker.sessionId, zone.id, 480 + index * 330]);
    }
    // What the crew works from: the lead's queue, its steps so far and a note.
    await page.evaluate(async (zoneId) => {
      const { items } = window.agentBoard;
      const queue = await items.create({ kind: 'queue', zoneId, x: 40, y: 280, width: 360, height: 240, data: { title: 'Checkout backlog', madeBy: { kind: 'user' }, audience: 'agents', noAgents: false, count: 0 } });
      for (const text of ['Retry a declined card once', 'Show the discount on the receipt', 'Drop the old cart cookie']) await items.changeQueue(queue.id, { action: 'add', text });
      await items.create({ kind: 'sticky', zoneId, x: 480, y: 290, width: 250, height: 180, rotation: 0, data: { text: '**Ship Friday**\n\n- validate the cart first\n- charge once\n- one PR per worker', color: '#fff3a3' } });
      await items.create({ kind: 'shape', zoneId, x: 800, y: 320, width: 290, height: 80, data: { shape: 'rounded', fill: '#d0ebff', stroke: '#3b5bdb', strokeWidth: 2.5, dashed: false, text: 'Release 1.4', textSize: 'body', bold: true, textColor: '#2b2a27' } });
    }, zone.id);
    // Fit View frames the nodes as they are: let them stop growing, shrinking and moving first.
    await stillBoard(page);
    await hideMinimap(page);
    await page.getByRole('button', { name: 'Fit View' }).click();
    // Left unselected: a selected tile's resize handle would sit on its crew count, the badge this shot is about.
    await pinRandomLooks(page);
    await pinPaths(page);
    await pinLines(page, { 'With Lead two: Fix checkout flake': 'With Fix checkout flake', 'Two workers started.': 'Two workers started: retries and tests.' });
    await shoot(page, 'orchestrator-crew');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README screenshots: a board in use, with a question, a document, a clock, a paused agent and the View popover', async () => {
  const { dir, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, { ...env, ...README_ENV, PATH: `${scenarioPicker(dir, 'demo-work')}:${env.PATH}`, SHELL: '/bin/sh' }, RENDER_ARGS);
  await listFinishedTurns(page);
  try {
    await page.setViewportSize(VIEWPORT);
    // The shot shows a document's card, which only Settings' switch puts on the board.
    await putDocsOnBoard(page);
    const zone = await page.evaluate(async (path) => {
      const result = await window.agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 1700, height: 700, color: '#4c6ef5' });
      if (result.status !== 'added') throw new Error(result.message);
      return result.zone;
    }, makeRepo(dir, 'storefront'));
    // Each agent is named for its work; the fake claude is steered by its name, which becomes its worktree folder (`scenarioPicker`); the prompts only feed the task lines the tiles show until the shot pins them.
    const spawn = (name: string, prompt: string, x: number, y: number) =>
      page.evaluate(
        async (params) => {
          const result = await window.agentBoard.agents.spawn(params);
          if (result.status !== 'started') throw new Error(result.message);
          return result.agent;
        },
        { zoneId: zone.id, name, prompt, position: { x, y }, cols: 100, rows: 30 },
      );
    const asking = await spawn('Pick a cache', 'Ask: Which cache should the product pages use? | Redis | In-memory LRU | CDN only', 400, 40);
    const writing = await spawn('Write the release plan', 'Doc on the board: docs/release-plan.md', 1000, 40);
    const limited = await spawn('Migrate the orders table', 'Hit the rate limit', 40, 330);
    const scheduled = await spawn('Check the build', 'Check the build', 760, 330);
    const resting = await spawn('Tidy the changelog', 'Tidy the changelog', 1200, 330);
    const taskLines: Record<string, string> = {
      'Ask: Which cache should the product pages use? | Redis | In-memory LRU | CDN only': 'Decide the cache for the product pages',
      'Doc on the board: docs/release-plan.md': 'Write docs/release-plan.md',
      'Hit the rate limit': 'Add the orders migration',
    };

    await expect(page.getByTestId('ask-chip')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('doc-card')).toContainText('Release 1.4 plan', { timeout: 60_000 });
    await expect(tile(page).filter({ has: page.getByText('Migrate the orders table', { exact: true }) })).toHaveAttribute('data-state', 'rate-limited', { timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Continue on credits' })).toBeVisible();
    for (const name of ['Check the build', 'Tidy the changelog']) {
      await expect(tile(page).filter({ hasText: name })).toHaveAttribute('data-state', 'idle', { timeout: 60_000 });
    }
    await scheduleInPlace(page, zone.id, scheduled.sessionId, { x: 450, y: 330 });
    await page.evaluate(
      async ({ restingId, limitedId, askingId }) => {
        const board = window.agentBoard;
        await board.agents.pause(restingId);
        await board.connectors.create({ from: { type: 'agent', id: limitedId, side: 'top' }, to: { type: 'agent', id: askingId, side: 'left' }, style: 'elbow' });
      },
      { restingId: resting.sessionId, limitedId: limited.sessionId, askingId: asking.sessionId },
    );
    await page.evaluate(
      async ({ zoneId, sessionId, name }) => {
        const board = window.agentBoard;
        await board.items.create({
          kind: 'agent-note',
          zoneId,
          x: 760,
          y: 520,
          width: 240,
          height: 150,
          data: {
            text: '**Round 2 of 3**\n\n- implementer: fixes in\n- reviewer: idle',
            agent: { sessionId, name, harness: 'claude', role: 'orchestrator' },
            about: sessionId,
            writtenAt: '2026-10-01T09:41:00Z',
            editedByUser: false,
          },
        });
        await board.items.create({
          kind: 'shape',
          zoneId,
          x: 40,
          y: 540,
          width: 300,
          height: 60,
          data: { shape: 'rounded', fill: '#d0ebff', stroke: '#3b5bdb', strokeWidth: 2.5, dashed: false, text: 'Release 1.4: ship on Friday', textSize: 'body', bold: true, textColor: '#2b2a27' },
        });
      },
      { zoneId: zone.id, sessionId: writing.sessionId, name: writing.name },
    );
    await expect(page.getByTestId('clock')).toHaveCount(1);
    await expect(tile(page).filter({ hasText: 'Tidy the changelog' })).toHaveAttribute('data-state', 'hibernated');
    // The agent note's tether to its agent is off by default: the shot shows it.
    await showTethers(page);
    // Fit View frames the nodes as they are: let them stop growing, shrinking and moving first.
    await stillBoard(page);
    await page.getByRole('button', { name: 'Fit View' }).click();
    await pinRandomLooks(page);
    await pinPaths(page);
    await pinLines(page, taskLines);
    await shoot(page, 'board-in-use');

    await page.getByRole('button', { name: 'View', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'View', exact: true })).toBeVisible();
    await pinRandomLooks(page);
    await pinLines(page, taskLines);
    await shoot(page, 'view-popover');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** What the PR tab carries that differs run to run: the time it read the pull request, and its branch, drawn as the window's header draws it (`pinRandomLooks` pinned that one). */
async function pinPullRequestLooks(page: Page, branch: string): Promise<void> {
  await page.evaluate((real) => {
    const pinned = document.querySelector('.session-window-where')?.textContent?.trim() ?? real;
    const walker = document.createTreeWalker(document.querySelector("[data-testid='pr-view']") ?? document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      node.data = node.data.replace(/Read \d{1,2}:\d{2} [AP]M/, 'Read 9:41 AM').split(real).join(pinned);
    }
  }, branch);
}

/** A page for the web tab to show: a storefront dev server's home, drawn the way a small app would draw it. */
const DEV_PAGE = `<!doctype html><meta charset="utf-8"><title>Storefront</title>
<style>
  body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: #f7f5ef; color: #2b2a27; }
  header { display: flex; align-items: center; justify-content: space-between; padding: 18px 48px; background: #fff; border-bottom: 1px solid #e3dfd3; }
  header b { font-size: 20px; } nav span { margin-left: 24px; color: #6b6860; }
  main { padding: 48px; max-width: 760px; } h1 { font-size: 36px; margin: 0 0 8px; } p { color: #6b6860; margin: 0 0 28px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
  .card { background: #fff; border: 1px solid #e3dfd3; border-radius: 12px; padding: 16px; } .card i { display: block; height: 90px; border-radius: 8px; margin-bottom: 12px; }
  .card b { display: block; } .card span { color: #6b6860; }
  button { margin-top: 28px; padding: 10px 18px; border: 0; border-radius: 8px; background: #3b5bdb; color: #fff; font: inherit; }
</style>
<header><b>Storefront</b><nav><span>Shop</span><span>Cart (1)</span></nav></header>
<main><h1>Checkout, fixed.</h1><p>The cart now validates before it charges the card.</p>
<div class="grid"><div class="card"><i style="background:#d0ebff"></i><b>Canvas tote</b><span>$24</span></div><div class="card"><i style="background:#ffd8a8"></i><b>Enamel mug</b><span>$14</span></div><div class="card"><i style="background:#c3fae8"></i><b>Sticker pack</b><span>$6</span></div></div>
<button>Go to checkout</button></main>`;

/** A shorter window, for what a full one would leave mostly empty: a huddle's board, the Boards home. */
const SHORT_VIEWPORT = { width: 1280, height: 640 };
/** The PR tab's window: taller than the rest, to show the whole pull request down to its reviews and comments. */
const PR_VIEWPORT = { width: 1280, height: 1000 };

test('the README screenshots: a session window with two panes, a PR tab and a web tab', async () => {
  const dev = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(DEV_PAGE);
  });
  await new Promise<void>((resolve) => dev.listen(0, '127.0.0.1', resolve));
  const devUrl = `http://127.0.0.1:${(dev.address() as AddressInfo).port}/`;
  const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, pullRequests: [] });
  const { dir, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(
    dataDir,
    { ...env, ...README_ENV, PATH: `${scenarioPicker(dir, 'demo-work')}:${env.PATH}`, AGENT_BOARD_GH: github.gh, AGENT_BOARD_PULL_REQUEST_POLL_MS: '200', SHELL: '/bin/sh' },
    RENDER_ARGS,
  );
  await listFinishedTurns(page);
  try {
    await page.setViewportSize(VIEWPORT);
    // The review and PR chips are tile parts Settings turns on: the shot is about them.
    await showTileParts(page, ['chips']);
    // gh finds the agent's pull requests in the repo its worktree's remote names.
    const repo = makeRepo(dir, 'storefront');
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/storefront.git']);
    const zone = await page.evaluate(async (path) => {
      const result = await window.agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 420, height: 400, color: '#4c6ef5' });
      if (result.status !== 'added') throw new Error(result.message);
      return result.zone;
    }, repo);
    const agent = await page.evaluate(
      async (params) => {
        const result = await window.agentBoard.agents.spawn(params);
        if (result.status !== 'started') throw new Error(result.message);
        return result.agent;
      },
      { zoneId: zone.id, prompt: 'Fix checkout flake', position: { x: 40, y: 80 }, cols: 100, rows: 30 },
    );
    await expect(tile(page)).toHaveAttribute('data-state', 'idle', { timeout: 30_000 });
    // Fit View frames the nodes as they are: let them stop growing, shrinking and moving first.
    await stillBoard(page);
    await page.getByRole('button', { name: 'Fit View' }).click();
    const pullRequest: FakeGitHubPullRequest = {
      repo: 'acme/storefront',
      number: 41,
      title: 'Validate the cart before charging the card',
      headRefName: agent.branch,
      headRefOid: 'b'.repeat(40),
      state: 'OPEN',
      isDraft: false,
      author: 'maria',
      body: 'Fixes the **flaky checkout**: the cart is validated first, so a bad cart never reaches the card charge.\n\n- validate items and stock\n- charge once, then clear the cart',
      statusCheckRollup: [
        { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/acme/storefront/actions/runs/1' },
        { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/acme/storefront/actions/runs/2' },
        { __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/acme/storefront/actions/runs/3' },
      ],
      files: [
        { filename: 'src/checkout.ts', status: 'modified', additions: 3, deletions: 1, patch: '@@ -10,4 +10,6 @@ export async function checkout(cart: Cart) {\n-  await charge(cart.total);\n+  validate(cart);\n+  await charge(cart.total);\n+  cart.clear();\n   return receipt(cart);\n }' },
      ],
      comments: [{ author: 'sam', body: 'Nice, this was biting us in the demo.', createdAt: '2026-10-01T09:00:00Z' }],
      reviewComments: [{ id: 9, author: 'sam', path: 'src/checkout.ts', line: 11, body: 'Should this throw on an empty cart?', createdAt: '2026-10-01T10:00:00Z' }],
    };
    github.setState({ ...FAKE_GITHUB_STATE, repos: [{ nameWithOwner: 'acme/storefront', description: 'The web storefront', squashMergeAllowed: true }], pullRequests: [pullRequest] });
    await expect(tile(page).getByTestId('tile-pr')).toHaveText('#41');

    // The agent's tile opens its window on a PR tab, in a taller window so the PR's reviews and comments show below its diff.
    await page.setViewportSize(PR_VIEWPORT);
    // Under the pointer the tile offers Open PR in the chip's place.
    await tile(page).hover();
    await tile(page).getByRole('button', { name: 'Open PR', exact: true }).click();
    const win = sessionWindow(page);
    const prView = win.getByTestId('pr-view');
    await expect(prView.getByTestId('pr-title')).toContainText('Validate the cart');
    await expect(prView.getByTestId('pr-check')).toHaveCount(3);
    await expect(prView.getByTestId('pr-comment')).toHaveCount(2);
    await expect(prView.getByTestId('pr-approve')).toBeVisible();
    await pinRandomLooks(page);
    await pinPaths(page);
    await pinPullRequestLooks(page, agent.branch);
    await expect(prView.getByText('Nice, this was biting us in the demo.')).toBeInViewport();
    await shoot(page, 'pr-tab', PR_VIEWPORT);
    await page.setViewportSize(VIEWPORT);

    // Two panes, each with its own strip: the agent beside a shell, the PR tab and a second shell.
    await win.getByRole('tab', { name: OWN_TAB }).click();
    await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control+Shift'}+d`);
    const panes = win.getByTestId('window-pane');
    await expect(panes).toHaveCount(2);
    const shell = win.locator('[data-testid="session-tab-view"][data-focused] .shell-pane[data-focused="true"]');
    await shell.getByTestId('session-terminal').click();
    await page.keyboard.type('ls');
    await page.keyboard.press('Enter');
    await expect(shell).toContainText('README.md');
    // The agent's own tab, found by the panel it shows: split into panes, it is named for the agent's command.
    const ownTabButton = '[role="tab"][aria-controls$="-tab-own"]';
    const ownTab = win.locator(ownTabButton);
    const agentPane = panes.filter({ has: page.locator(ownTabButton) });
    await ownTab.click();
    // Its latest work, not the start of its session: the narrower pane had left it scrolled part-way.
    const terminal = win.locator('[data-testid="session-tab-view"][data-focused]').getByTestId('session-terminal');
    await terminal.hover();
    await expect(async () => {
      await page.mouse.wheel(0, 10_000);
      await expect(terminal).toContainText('Done: Fix checkout flake', { timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await untilStill(() => terminal.innerText());
    await pinRandomLooks(page);
    await pinPaths(page);
    await pinPullRequestLooks(page, agent.branch);
    await shoot(page, 'session-panes');

    // A web tab from + › Web…, showing the agent's dev server.
    await agentPane.getByRole('button', { name: 'New tab' }).click();
    await page.getByRole('menuitem', { name: /^Web…/ }).click();
    const address = page.getByTestId('web-address');
    await expect(address).toBeFocused();
    await address.fill(devUrl);
    await address.press('Enter');
    const webPage = app.windows().find((candidate) => candidate.url().startsWith(devUrl)) ?? (await app.waitForEvent('window', (candidate) => candidate.url().startsWith(devUrl)));
    await expect(webPage.locator('h1')).toHaveText('Checkout, fixed.');
    await webPage.evaluate(() => document.fonts.ready);
    await expect(win.getByTestId('web-view')).toHaveAttribute('aria-busy', 'false');
    // The tab is named for its page's host once the page has stayed there a moment; until then it reads New tab.
    await expect(agentPane.getByRole('tab', { name: new URL(devUrl).host })).toBeVisible();
    // Nothing hovered or focused: the New tab button gets focus back from the dialog, and its tooltip shows for it.
    await page.mouse.move(640, 790);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    // The page is drawn by the main process over the tab's area, outside the window's own pixels: shot on its own and laid over the window's.
    const area = (await win.getByTestId('web-page').boundingBox())!;
    await pinRandomLooks(page);
    await pinPaths(page);
    const port = new URL(devUrl).port;
    const pinPort = () =>
      page.evaluate(
        ({ port }) => {
          // The dev server's port is the machine's: drawn as the usual one.
          for (const input of document.querySelectorAll<HTMLInputElement>("[data-testid='web-address']")) input.value = input.value.replace(`127.0.0.1:${port}`, 'localhost:5173');
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const node = walker.currentNode as Text;
            node.data = node.data.replace(`127.0.0.1:${port}`, 'localhost:5173');
          }
        },
        { port },
      );
    await shootWithPage(page, webPage, area, 'web-tab', pinPort);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    github.dispose();
    dev.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README screenshots: first-run onboarding', async () => {
  const { dir, env } = scratch('output');
  const github = createFakeGitHub();
  const dataDir = tempDataDir();
  const { app, window } = await launch(
    dataDir,
    { ...env, ...README_ENV, PATH: `${fakeBinDir}:${env.PATH}`, AGENT_BOARD_GH: github.gh, AGENT_BOARD_ONBOARDING: '1', SHELL: '/bin/sh' },
    RENDER_ARGS,
  );
  await listFinishedTurns(window);
  try {
    await window.setViewportSize(VIEWPORT);
    await expect(window.getByRole('dialog', { name: 'Welcome to agent-board' })).toBeVisible();
    await shoot(window, 'onboarding-welcome');
    await window.getByRole('button', { name: 'Get started' }).click();
    await expect(window.getByTestId('connect-summary')).toBeVisible();
    await expect(window.getByRole('img', { name: 'Checking' })).toHaveCount(0);
    await pinRandomLooks(window);
    await pinPaths(window);
    await shoot(window, 'onboarding-connect');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    github.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README screenshots: Add zone from a Linear team', async () => {
  // The key goes to a throwaway keychain file, which only macOS has (as in add-zone.spec.ts).
  test.skip(process.platform !== 'darwin', 'needs a throwaway macOS keychain: this shot is only made on a Mac');
  // A Linear that knows three invented teams and no projects or issues. It answers each query with the field that
  // query asks for: a connection the app reads (`projects.nodes`) but finds missing is an error in the popover.
  const connections = {
    teams: [{ key: 'WEB', name: 'Storefront' }, { key: 'PAY', name: 'Payments' }, { key: 'DSN', name: 'Design system' }],
  };
  const linear = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += String(chunk)));
    request.on('end', () => {
      const { query } = JSON.parse(body) as { query: string };
      const field = /{\s*(\w+)/.exec(query.slice(query.indexOf('{')))?.[1] ?? '';
      const nodes = connections[field as keyof typeof connections] ?? [];
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: { [field]: { nodes } } }));
    });
  });
  await new Promise<void>((resolve) => linear.listen(0, '127.0.0.1', resolve));
  const keychain = createTempKeychain();
  const { dir, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(
    dataDir,
    {
      ...env,
      ...README_ENV,
      AGENT_BOARD_LINEAR_API_URL: `http://127.0.0.1:${(linear.address() as AddressInfo).port}/graphql`,
      AGENT_BOARD_KEYCHAIN: keychain.path,
      SHELL: '/bin/sh',
    },
    RENDER_ARGS,
  );
  await listFinishedTurns(window);
  try {
    await window.setViewportSize(VIEWPORT);
    const popover = await openAddZone(window, 'Linear');
    await popover.getByRole('textbox', { name: 'Linear API key' }).fill('lin_api_demo0123456789');
    await popover.getByRole('button', { name: 'Connect Linear' }).click();
    await popover.getByRole('option').filter({ hasText: 'Storefront' }).click();
    await expect(popover.getByRole('textbox', { name: 'Zone name' })).toHaveValue('Storefront');
    await shoot(window, 'add-zone-linear');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    keychain.remove();
    linear.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Adds `path` as a zone, at the board's origin unless `size` says where, on the board shown. */
const addZone = (page: Page, path: string, size: { x?: number; y?: number; width: number; height: number }, color = '#4c6ef5') =>
  page.evaluate(
    async ({ path, params }) => {
      const result = await window.agentBoard.zones.addFolder(path, params);
      if (result.status !== 'added') throw new Error(result.message);
      return result.zone;
    },
    { path, params: { x: 0, y: 0, ...size, color } },
  );

/** Starts an agent through the daemon: in a zone, as a huddle's chat or one of its helpers. */
const startAgent = (page: Page, params: { zoneId: string; prompt: string; name?: string; position?: { x: number; y: number }; huddleChat?: boolean; huddle?: string; role?: string }) =>
  page.evaluate(async (asked) => {
    const result = await window.agentBoard.agents.spawn({ ...asked, cols: 100, rows: 30 });
    if (result.status !== 'started') throw new Error(result.message);
    return result.agent;
  }, params);

/** Launches the app on the fake claude steered by each agent's name (`scenarioPicker`), drawn for the README. */
async function launchForShots(more: Record<string, string> = {}): Promise<{ dir: string; dataDir: string; app: Awaited<ReturnType<typeof launch>>['app']; page: Page }> {
  const { dir, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, { ...env, ...README_ENV, PATH: `${scenarioPicker(dir, 'demo-work')}:${env.PATH}`, SHELL: '/bin/sh', ...more }, RENDER_ARGS);
  await listFinishedTurns(page);
  await page.setViewportSize(VIEWPORT);
  return { dir, dataDir, app, page };
}

test('the README screenshots: a huddle open with its helpers', async () => {
  const { dir, dataDir, app, page } = await launchForShots();
  try {
    const zone = await addZone(page, makeRepo(dir, 'storefront'), { width: 1180, height: 640 });
    const chat = await startAgent(page, { zoneId: zone.id, name: 'Discount codes', prompt: 'Add discount codes at checkout', huddleChat: true, position: { x: 40, y: 60 } });
    await startAgent(page, { zoneId: zone.id, name: 'Apply codes', prompt: 'Apply discount codes to the cart total', huddle: chat.sessionId, role: 'implementer' });
    await startAgent(page, { zoneId: zone.id, name: 'Review', prompt: 'Review the discount codes change', huddle: chat.sessionId, role: 'reviewer' });
    await startAgent(page, { zoneId: zone.id, name: 'Test codes', prompt: 'Test expired and unknown codes', huddle: chat.sessionId, role: 'tester' });
    // A second huddle, at rest as its card.
    await startAgent(page, { zoneId: zone.id, name: 'Gift cards', prompt: 'Plan gift cards', huddleChat: true, position: { x: 860, y: 60 } });
    await page.evaluate(
      (huddle) =>
        window.agentBoard.items.create({ kind: 'sticky', huddle, zoneId: null, x: 620, y: 40, width: 230, height: 150, rotation: 0, data: { text: '**Codes**\n\n- one per order\n- expire at midnight', color: '#fff3a3' } }),
      chat.sessionId,
    );
    await expect.poll(() => page.evaluate(async (id) => (await window.agentBoard.agents.list()).filter((agent) => agent.huddle === id).length, chat.sessionId), { timeout: 30_000 }).toBe(3);
    // Shot once they have all finished, so the terminal shows the work.
    await expect.poll(async () => (await agents(page)).filter((agent) => agent.state === 'idle').length, { timeout: 60_000 }).toBe(5);
    const card = page.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    await expect(card).toBeVisible({ timeout: 30_000 });

    // Opened in place as its terminal: its chat, and a tab for each helper.
    await card.hover();
    await card.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Show as a terminal' }).click();
    const opened = page.locator(`[data-testid="expanded-tile"][data-session-id="${chat.sessionId}"]`);
    await expect(opened).toHaveAttribute('data-huddle-open', 'terminal', { timeout: 30_000 });
    await expect(opened.getByTestId('agent-popup-tabs').getByRole('tab')).toHaveCount(4);
    await stillBoard(page);
    await hideMinimap(page);
    await page.getByRole('button', { name: 'Fit View' }).click();
    // Clicked clear of the zone, below it, so the open tile shows without its resize handles.
    await page.mouse.click(610, 750);
    await pinRandomLooks(page);
    await pinPaths(page);
    await shoot(page, 'huddle');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Small enough that a huddle's few tiles, never drawn above full size, fill the shot. */
const HUDDLE_VIEWPORT = { width: 1180, height: 500 };

test("the README screenshots: a huddle's own board, one helper done and one at work", async () => {
  // Each agent prints its board token, to say what it is doing with: no terminal is in the shot.
  const { dir, dataDir, app, page } = await launchForShots({ FAKE_HARNESS_PRINT_IDENTITY: '1' });
  try {
    const zone = await addZone(page, makeRepo(dir, 'storefront'), { width: 1180, height: 640 });
    const chat = await startAgent(page, { zoneId: zone.id, name: 'Discount codes', prompt: 'Add discount codes at checkout', huddleChat: true, position: { x: 40, y: 60 } });
    const apply = await startAgent(page, { zoneId: zone.id, name: 'Apply codes', prompt: 'Apply discount codes to the cart total', huddle: chat.sessionId, role: 'implementer' });
    const review = await startAgent(page, { zoneId: zone.id, name: 'Review', prompt: 'Review the discount codes change', huddle: chat.sessionId, role: 'reviewer' });
    const edges = await startAgent(page, { zoneId: zone.id, name: 'Edge cases', prompt: 'Test expired and unknown codes', huddle: chat.sessionId, role: 'tester' });
    await page.evaluate(
      (huddle) =>
        window.agentBoard.items.create({ kind: 'sticky', huddle, zoneId: null, x: 620, y: 40, width: 230, height: 130, rotation: 0, data: { text: '**Codes**\n\n- one per order\n- expire at midnight', color: '#fff3a3' } }),
      chat.sessionId,
    );
    // All but the tester, which works on, have ended their turn: a new prompt would clear a finished one's word.
    await expect.poll(async () => (await agents(page)).filter((agent) => agent.state === 'idle').length, { timeout: 60_000 }).toBe(3);
    const says = async (sessionId: string, status: { summary: string; done?: boolean }) => {
      const token = await withDaemon(dataDir, (client) => tokenOf(client, sessionId));
      await withDaemon(dataDir, (client) => client.call('board.setStatus', { token, ...status }));
    };
    await says(chat.sessionId, { summary: 'Codes come off at checkout. Testing the edge cases next.' });
    await says(apply.sessionId, { summary: 'Codes come off before tax', done: true });
    await says(review.sessionId, { summary: 'Waiting for the tests' });
    await says(edges.sessionId, { summary: 'Testing an expired code' });

    const card = page.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    await card.hover();
    await card.getByRole('button', { name: 'More', exact: true }).click();
    await page.setViewportSize(HUDDLE_VIEWPORT);
    await page.getByRole('menuitem', { name: "Open the huddle's board" }).click();
    const board = page.getByTestId('huddle-board');
    const helper = (name: string) => board.getByTestId('huddle-board-helper').filter({ has: page.getByText(name, { exact: true }) });
    await expect(helper('Apply codes')).toHaveAttribute('data-state', 'done');
    await expect(helper('Edge cases')).toHaveAttribute('data-state', 'working');
    await expect(helper('Review')).toContainText('Waiting for the tests');
    const pane = (await board.locator('.react-flow__pane').boundingBox())!;
    await page.mouse.click(pane.x + pane.width - 40, pane.y + pane.height - 40, { button: 'right' });
    await page.getByRole('menuitem', { name: /^Arrange/ }).click();
    await expect.poll(async () => (await agents(page)).filter((agent) => agent.huddlePlace !== undefined).length).toBe(4);
    await stillBoard(page);
    await pinRandomLooks(page);
    await pinPaths(page);
    await shoot(page, 'huddle-board', HUDDLE_VIEWPORT);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README screenshots: Ask Claude about a diagram, its answer and a suggested edit', async () => {
  const { dir, env } = scratch('ask-selection');
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, { ...env, ...README_ENV, SHELL: '/bin/sh' }, RENDER_ARGS);
  try {
    await page.setViewportSize(VIEWPORT);
    const zone = await addZone(page, makeRepo(dir, 'storefront'), { width: 1100, height: 600 });
    await page.evaluate(async (zoneId) => {
      const shapes = [
        { shape: 'rounded', text: 'API gateway', x: 60, y: 120 },
        { shape: 'service', text: 'Orders service', x: 300, y: 120 },
        { shape: 'database', text: 'Postgres', x: 540, y: 110 },
      ];
      const made = [];
      for (const { shape, text, x, y } of shapes) {
        const data = { shape, fill: '#d0ebff', stroke: '#3b5bdb', strokeWidth: 2, dashed: false, text, textSize: 'body', bold: false, textColor: '#2b2a27' };
        made.push(await window.agentBoard.items.create({ kind: 'shape', zoneId, x, y, width: 150, height: 80, data }));
      }
      for (const [from, to] of [
        [made[0]!, made[1]!],
        [made[1]!, made[2]!],
      ] as const) {
        await window.agentBoard.connectors.create({ from: { type: 'item', id: from.id, side: 'right' }, to: { type: 'item', id: to.id, side: 'left' } });
      }
    }, zone.id);
    const shapes = page.getByTestId('shape');
    await expect(shapes).toHaveCount(3);
    // Framed with room above the zone, so its tab clears the toolbar.
    await page.getByRole('button', { name: 'Fit View' }).click();
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await stillBoard(page);
    await shapes.nth(0).click();
    await shapes.nth(1).click({ modifiers: ['Shift'] });
    await shapes.nth(2).click({ modifiers: ['Shift'] });
    await page.getByRole('button', { name: /Ask Claude…/ }).click();
    const popover = page.getByRole('dialog', { name: 'Ask Claude' });
    await popover.getByRole('textbox', { name: 'What to ask' }).fill("What's risky in this design?");
    await stillBoard(page);
    await shoot(page, 'ask-claude');

    await popover.getByRole('button', { name: /^Ask/ }).click();
    await expect(popover).toBeHidden();
    const note = page.getByTestId('agent-note');
    await expect(note).toContainText('Saw 3 shapes', { timeout: 60_000 });
    await expect(page.getByTestId('suggestion-ghost')).toHaveCount(1);
    // The fake's answer says what it was sent, for the tests: written as an architect's answer for the shot.
    await page.evaluate(async () => {
      const item = (await window.agentBoard.items.list()).find((each) => each.kind === 'agent-note')!;
      const text = [
        '**One risk: orders can be lost**',
        '',
        '1. Orders writes to Postgres, then to the queue: either can fail alone.',
        '2. Write both in one transaction with an *outbox* table.',
        '3. A relay reads the outbox and publishes each event once.',
      ].join('\n');
      await window.agentBoard.items.update({ id: item.id, data: { ...(item.data as object), text } });
    });
    await expect(note).toContainText('One risk: orders can be lost');
    await page.getByRole('button', { name: 'Fit View' }).click();
    // A step out, so the zone's tab clears the toolbar.
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await stillBoard(page);
    // The shapes let go, by a click on the bare board left of the zone: the shot shows the answer, not the question bar.
    await deselectAll(page);
    await pinPaths(page);
    await pinLines(page, { '**Saw 3 shapes and 2 arrows**': 'One risk: orders can be lost.' });
    // The note's head reads the time it was written: drawn as the demo's morning.
    await pinTimes(note);
    await shoot(page, 'ask-claude-answer');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README screenshots: a work queue and a to-do list', async () => {
  const { dir, dataDir, app, page } = await launchForShots();
  try {
    const zone = await addZone(page, makeRepo(dir, 'billing-api'), { width: 1180, height: 560 }, '#12b886');
    await startAgent(page, { zoneId: zone.id, name: 'Invoice fixes', prompt: 'Look over the invoice code', position: { x: 40, y: 60 } });
    await startAgent(page, { zoneId: zone.id, name: 'Payout retries', prompt: 'Retry failed payouts', position: { x: 40, y: 220 } });
    await startAgent(page, { zoneId: zone.id, name: 'Tax rates', prompt: 'Load the new tax rates', position: { x: 40, y: 380 } });
    await page.evaluate(async (zoneId) => {
      const queue = await window.agentBoard.items.create({
        kind: 'queue',
        zoneId,
        x: 420,
        y: 60,
        width: 360,
        height: 330,
        data: { title: 'Billing backlog', madeBy: { kind: 'user' }, audience: 'agents', noAgents: false, count: 0 },
      });
      for (const text of ['Fix the invoice rounding', 'Add CSV exports', 'Email receipts in the customer’s language', 'Drop the old tax table', 'Chase unpaid invoices weekly']) {
        await window.agentBoard.items.changeQueue(queue.id, { action: 'add', text });
      }
      const at = new Date().toISOString();
      const lines = ['Approve the refund plan', 'Restart the app', 'Merge the webhooks fix', 'Reply on the pricing thread'];
      await window.agentBoard.items.create({
        kind: 'todo',
        zoneId,
        x: 820,
        y: 60,
        width: 320,
        height: 260,
        data: { owner: { kind: 'user' }, lines: lines.map((text, n) => ({ id: `line-${n}`, text, by: { kind: 'user' }, at, done: n < 2 ? { by: { kind: 'user' }, at } : null })) },
      });
      await window.agentBoard.items.create({ kind: 'sticky', zoneId, x: 820, y: 350, width: 320, height: 160, rotation: 0, data: { text: '**Before the 1st**\n\n- new tax rates in\n- refunds reviewed\n- payouts retried', color: '#fff3a3' } });
    }, zone.id);
    await expect(page.getByTestId('queue-card').locator('.listcard-row')).toHaveCount(5);
    await expect(page.getByTestId('todo-card').getByTestId('todo-line')).toHaveCount(4);
    for (const name of ['Invoice fixes', 'Payout retries', 'Tax rates']) {
      await expect(tile(page).filter({ has: page.getByText(name, { exact: true }) })).toHaveAttribute('data-state', /idle|waiting/, { timeout: 60_000 });
    }
    await stillBoard(page);
    await hideMinimap(page);
    await page.getByRole('button', { name: 'Fit View' }).click();
    await pinRandomLooks(page);
    await pinPaths(page);
    await shoot(page, 'queues-todos');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README screenshots: a crew started from a prefab, the crew library and a prefab on its own board', async () => {
  const { dir, dataDir, app, page } = await launchForShots();
  try {
    const zone = await addZone(page, makeRepo(dir, 'billing-api'), { width: 1140, height: 560 }, '#12b886');
    // Framed clear of the window's top, where its drag strip would take the zone tab's clicks.
    await stillBoard(page);
    await page.getByRole('button', { name: 'Fit View' }).click();
    await stillBoard(page);
    // The zone's plus: a prefab picked, its task typed, the crew started.
    await page.getByRole('button', { name: 'Blank huddle or prefab' }).click();
    await page.getByRole('menuitem', { name: /^Implementer \+ reviewer/ }).click();
    const box = page.getByRole('dialog', { name: 'Start a crew', exact: true });
    await box.getByRole('textbox', { name: 'Prompt' }).fill('Add CSV exports');
    await box.getByRole('button', { name: /Start crew/ }).click();
    const crew = page.getByTestId('crew-card').filter({ hasText: 'Add CSV exports' });
    await expect(crew.getByTestId('crew-card-row')).toHaveCount(2, { timeout: 60_000 });
    // The crew in the zone's top left, and the rest of the zone's work around it.
    const [implementer] = await agents(page);
    await page.evaluate(
      async ([id, zoneId]) => {
        const board = window.agentBoard;
        await board.agents.move(id as string, { zoneId: zoneId as string, x: 40, y: 60 });
        const card = (await board.items.list()).find((item) => item.kind === 'crew')!;
        await board.items.update({ id: card.id, x: 380, y: 60 });
      },
      [implementer!.sessionId, zone.id],
    );
    await startAgent(page, { zoneId: zone.id, name: 'Invoice fixes', prompt: 'Fix the invoice rounding', position: { x: 40, y: 380 } });
    await startAgent(page, { zoneId: zone.id, name: 'Payout retries', prompt: 'Retry failed payouts', position: { x: 380, y: 380 } });
    await page.evaluate(async (zoneId) => {
      const { items } = window.agentBoard;
      const queue = await items.create({ kind: 'queue', zoneId, x: 740, y: 60, width: 360, height: 320, data: { title: 'Billing backlog', madeBy: { kind: 'user' }, audience: 'agents', noAgents: false, count: 0 } });
      for (const text of ['Email receipts', 'Drop the old tax table', 'Chase unpaid invoices weekly']) await items.changeQueue(queue.id, { action: 'add', text });
    }, zone.id);
    // Shot once its agents are at work, not starting.
    await expect(crew).not.toContainText('starting', { timeout: 60_000 });
    await expect(page.locator('.react-flow__node').filter({ hasText: /starting Claude|Thinking/ })).toHaveCount(0, { timeout: 60_000 });
    await stillBoard(page);
    await hideMinimap(page);
    await page.getByRole('button', { name: 'Fit View' }).click();
    // Let go once the board is still, so no tile shows its handles.
    await stillBoard(page);
    await deselectAll(page);
    await pinRandomLooks(page);
    await pinPaths(page);
    // The implementer's role prompt comes before its task: its last line says the task.
    await page.evaluate(() => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) (walker.currentNode as Text).data = (walker.currentNode as Text).data.replace('You are the implementer for none', 'Add CSV exports');
    });
    // The card's log reads the time the crew started: drawn as the demo's morning.
    await pinTimes(crew);
    await shoot(page, 'crew-card');

    // The library, from the board's menu: the built-ins and their shapes.
    await page.getByTestId('board-menu').getByRole('button').first().click();
    await page.getByRole('button', { name: 'Crew library' }).click();
    const library = page.getByRole('dialog', { name: 'Crew library', exact: true });
    await expect(library.getByTestId('prefab-card').first()).toBeVisible();
    await shoot(page, 'crew-library');

    // A prefab on its own board: its agents and the lines between them.
    await library.getByTestId('prefab-card').filter({ hasText: 'Implementer + reviewer' }).getByRole('button', { name: 'Copy' }).click();
    const prefab = page.getByTestId('prefab-board');
    await prefab.getByRole('textbox', { name: 'Prefab name' }).fill('Build and review');
    await expect(prefab.getByTestId('prefab-prompt')).toBeVisible();
    await page.locator('body').click({ position: { x: 640, y: 780 } });
    await shoot(page, 'prefab-graph');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README screenshots: several boards in the Boards home', async () => {
  const { dir, dataDir, app, page } = await launchForShots();
  try {
    await seedBoard(page, dir);
    const [main] = await page.evaluate(() => window.agentBoard.boards.list());
    await page.evaluate((id) => window.agentBoard.boards.update({ id, name: 'Launch week' }), main!.id);
    for (const [name, repo, color] of [
      ['Payments', 'payments', '#f76707'],
      ['Docs site', 'docs-site', '#7048e8'],
      ['Mobile app', 'mobile-app', '#e64980'],
    ] as const) {
      // The window's own zone call adds to the board shown: these go through the daemon, onto their boards.
      const zone = await withDaemon(dataDir, async (client) => {
        const board = (await client.call('boards.create', { name })) as Board;
        return (await client.call('zone.add', { path: makeRepo(dir, repo), x: 0, y: 0, width: 700, height: 360, color, trustsFolder: true, boardId: board.id })) as Zone;
      });
      await startAgent(page, { zoneId: zone.id, name: `Tidy ${repo}`, prompt: `Tidy the ${repo} readme`, position: { x: 40, y: 60 } });
      await startAgent(page, { zoneId: zone.id, name: `Test ${repo}`, prompt: `Test ${repo} end to end`, position: { x: 380, y: 60 } });
    }
    // A shorter window: four boards fill one row.
    await page.setViewportSize(SHORT_VIEWPORT);
    await page.keyboard.press('ControlOrMeta+Shift+B');
    const home = page.getByTestId('boards-home');
    await expect(home.getByTestId('boards-home-card')).toHaveCount(4);
    await expect(home.getByTestId('boards-home-card').filter({ hasText: 'Mobile app' }).locator('.boards-home-tally')).toHaveText(/1 zone · 2 running/, { timeout: 60_000 });
    await home.getByRole('searchbox', { name: 'Find a board' }).blur();
    await pinRandomLooks(page);
    await shoot(page, 'boards-home', SHORT_VIEWPORT);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README screenshots: a whiteboard an agent and the user share', async () => {
  const { dir, dataDir, app, page } = await launchForShots({ AGENT_BOARD_CLICK_OPENS: 'popup' });
  try {
    const zone = await addZone(page, makeRepo(dir, 'storefront'), { width: 900, height: 420 });
    const chat = await startAgent(page, { zoneId: zone.id, name: 'Discount codes', prompt: 'Add discount codes at checkout', huddleChat: true, position: { x: 40, y: 60 } });
    await page.evaluate(async (sessionId) => {
      const { whiteboards } = window.agentBoard;
      const { id } = await whiteboards.create({ title: 'Discount codes at checkout', huddle: sessionId });
      const box = (as: string, x: number, y: number, text: string, fill: string, shape = 'rounded') => ({ op: 'add' as const, kind: 'shape' as const, as, x, y, width: 190, height: 80, data: { shape, text, fill, bold: true } });
      const line = (from: string, to: string, label = '') => ({ op: 'add' as const, kind: 'connector' as const, data: { from: { id: from }, to: { id: to }, label } });
      await whiteboards.change(id, [
        { op: 'add', kind: 'section', as: 'flow', x: 0, y: 0, width: 1180, height: 330, data: { title: 'How a code is applied', color: '#d0ebff' } },
        box('cart', 40, 80, 'Cart', '#d0ebff'),
        box('code', 330, 80, 'Code valid?', '#fff3bf', 'diamond'),
        box('off', 640, 80, 'Take it off', '#d3f9d8'),
        box('tax', 940, 80, 'Add tax', '#d0ebff'),
        box('codes', 330, 220, 'discount_codes', '#e5dbff', 'database'),
        line('cart', 'code'),
        line('code', 'off', 'yes'),
        line('off', 'tax'),
        line('codes', 'code'),
        { op: 'add', kind: 'section', as: 'notes', x: 0, y: 370, width: 1180, height: 330, data: { title: 'To settle', color: '#fff3bf' } },
        { op: 'add', kind: 'sticky', x: 40, y: 430, width: 220, height: 170, data: { text: 'Rules\n\n- one code per order\n- expires at midnight', color: '#fff3a3' } },
        { op: 'add', kind: 'code', x: 300, y: 430, width: 480, height: 190, data: { language: 'ts', path: 'src/cart/total.ts', startLine: 12, source: 'const discounted = applyDiscount(subtotal, cart.code);\nreturn withTax(discounted, cart.region);' } },
        { op: 'add', kind: 'agent', x: 820, y: 430, width: 220, height: 60, data: { sessionId } },
        { op: 'add', kind: 'sticky', x: 820, y: 515, width: 320, height: 150, data: { text: 'Do gift cards count as a code? Asking on Monday.', color: '#ffd6e0' } },
      ]);
    }, chat.sessionId);
    const card = page.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    await expect(card).toHaveAttribute('data-state', 'idle', { timeout: 60_000 });
    await card.getByTestId('tile-whiteboard').click();
    const sheet = page.getByTestId('agent-popup').getByTestId('whiteboard-sheet');
    await expect(sheet).toHaveAttribute('data-state', 'open');
    await expect(sheet.getByTestId('shape')).toHaveCount(5);
    await expect(sheet.locator('.react-flow__edge')).toHaveCount(4);
    await pinRandomLooks(page);
    await pinPaths(page);
    await pinTimes(sheet);
    await shoot(page, 'whiteboard');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the README screenshots: a flow board that sorts issues and incidents to agents', async () => {
  const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, repos: [{ nameWithOwner: 'acme/storefront', description: 'The web storefront', squashMergeAllowed: true }], pullRequests: [] });
  const { dir, dataDir, app, page } = await launchForShots({ AGENT_BOARD_GH: github.gh });
  try {
    const zone = await addZone(page, makeRepo(dir, 'storefront'), { width: 900, height: 420 });
    await page.evaluate(async (zoneId) => {
      const { boards, intake, items } = window.agentBoard;
      const queue = await items.create({ kind: 'queue', zoneId, x: 40, y: 60, width: 360, height: 280, data: { title: 'Bugs', madeBy: { kind: 'user' }, audience: 'agents', noAgents: false, count: 0 } });
      const board = await boards.create({ name: 'Intake', kind: 'flow' });
      const yourOk = { id: 'ok', kind: 'outcome' as const, name: 'Your approval', outcome: 'hold' as const, config: {} };
      const drop = { id: 'drop', kind: 'outcome' as const, name: 'Drop', outcome: 'drop' as const, config: {} };
      await intake.save({
        boardId: board.id,
        name: 'GitHub issues',
        graph: {
          sources: [{ id: 'issues', kind: 'github', name: 'New issues', next: 'kind', config: { repos: ['acme/storefront'] } }],
          nodes: [
            { id: 'kind', kind: 'rule', name: 'What is it?', config: { answers: [{ answer: 'bug', when: { field: 'labels', test: 'has', value: 'bug' } }], otherwise: 'other' }, next: { bug: 'bugs', other: 'worth' } },
            { id: 'worth', kind: 'quickAgent', name: 'Worth building?', config: { question: 'Is this a feature we would build this quarter?', answers: ['yes', 'no'], maxCost: 0.05 }, next: { yes: 'one', no: 'drop', unsure: 'ok' } },
            { id: 'one', kind: 'limit', name: 'One at a time', config: { atATime: 1, freesWhen: 'finished' }, next: 'build' },
            { id: 'build', kind: 'outcome', name: 'An agent builds it', outcome: 'huddle', config: { zoneId } },
            { id: 'bugs', kind: 'outcome', name: 'Bugs', outcome: 'queue', config: { zoneId, queue: queue.id } },
            yourOk,
            drop,
          ],
        },
      });
      await intake.save({
        boardId: board.id,
        name: 'Incidents',
        graph: {
          sources: [{ id: 'incidents', kind: 'webhook', name: 'Incidents', next: 'serious', config: {} }],
          nodes: [
            { id: 'serious', kind: 'rule', name: 'Serious?', config: { answers: [{ answer: 'yes', when: { field: 'text', test: 'hasAnyOf', value: ['critical', 'major'] } }], otherwise: 'no' }, next: { yes: 'two', no: 'later' } },
            { id: 'two', kind: 'limit', name: 'Two at a time', config: { atATime: 2, freesWhen: 'finished' }, next: 'respond' },
            { id: 'respond', kind: 'outcome', name: 'An agent responds', outcome: 'huddle', config: { zoneId } },
            { id: 'later', kind: 'outcome', name: 'The rest', outcome: 'queue', config: { zoneId, queue: queue.id } },
          ],
        },
      });
      await boards.open(board.id);
    }, zone.id);
    const board = page.getByTestId('flow-board');
    await expect(board.getByRole('group', { name: 'An agent responds', exact: true })).toBeVisible();
    await expect(board.getByRole('group', { name: 'An agent builds it', exact: true })).toBeVisible();
    await shoot(page, 'flow-board');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    github.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The storefront's app as an iPhone shows it: the cart with a code applied. In points; the picture is at two pixels each. */
const PHONE = { width: 402, height: 874 };
const phoneRow = (y: number, color: string, name: string, price: string) =>
  `<rect x="20" y="${y}" width="362" height="92" rx="18" fill="#fff"/><rect x="34" y="${y + 14}" width="64" height="64" rx="12" fill="${color}"/><text x="114" y="${y + 42}" font-size="18" font-weight="600">${name}</text><text x="114" y="${y + 66}" font-size="15" fill="#6b6860">Qty 1</text><text x="364" y="${y + 53}" font-size="18" font-weight="600" text-anchor="end">${price}</text>`;
const PHONE_SCREEN = `<svg xmlns="http://www.w3.org/2000/svg" width="${PHONE.width * 2}" height="${PHONE.height * 2}" viewBox="0 0 ${PHONE.width} ${PHONE.height}" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" fill="#2b2a27">
<rect width="402" height="874" fill="#f7f5ef"/><text x="52" y="40" font-size="17" font-weight="600">9:41</text><rect x="138" y="14" width="126" height="37" rx="18.5" fill="#000"/><rect x="332" y="27" width="26" height="13" rx="4" fill="#2b2a27"/>
<text x="20" y="118" font-size="34" font-weight="700">Your cart</text>
${phoneRow(144, '#d0ebff', 'Canvas tote', '$24')}${phoneRow(248, '#ffd8a8', 'Enamel mug', '$14')}${phoneRow(352, '#d3f9d8', 'Wool socks', '$12')}
<rect x="20" y="470" width="362" height="56" rx="16" fill="#fff"/><text x="38" y="505" font-size="17">Code <tspan font-weight="600">LAUNCH10</tspan></text><text x="364" y="505" font-size="17" fill="#2b8a3e" font-weight="600" text-anchor="end">−$5</text>
<text x="20" y="584" font-size="17" fill="#6b6860">Total</text><text x="382" y="588" font-size="28" font-weight="700" text-anchor="end">$45</text>
<rect x="20" y="756" width="362" height="58" rx="18" fill="#3b5bdb"/><text x="201" y="792" font-size="19" font-weight="600" fill="#fff" text-anchor="middle">Check out</text><rect x="131" y="856" width="140" height="5" rx="2.5" fill="#2b2a27"/></svg>`;

test('the README screenshots: an iPhone simulator beside the agent building its app', async () => {
  const phoneDir = tempDataDir();
  const png = await sharp(Buffer.from(PHONE_SCREEN)).png().toBuffer();
  const phone = fakePhone(phoneDir, { png, width: PHONE.width * 2, height: PHONE.height * 2 });
  const { dir, dataDir, app, page } = await launchForShots(phone.env);
  try {
    const zone = await addZone(page, makeRepo(dir, 'storefront-ios'), { width: 660, height: 620 });
    await startAgent(page, { zoneId: zone.id, name: 'Cart screen', prompt: 'Show the discount on the cart screen', position: { x: 40, y: 60 } });
    await startAgent(page, { zoneId: zone.id, name: 'Checkout button', prompt: 'Keep the checkout button in reach', position: { x: 360, y: 60 } });
    await page.evaluate(
      async ({ zoneId, udid }) => {
        const { items } = window.agentBoard;
        const queue = await items.create({ kind: 'queue', zoneId, x: 40, y: 250, width: 320, height: 300, data: { title: 'iOS backlog', madeBy: { kind: 'user' }, audience: 'agents', noAgents: false, count: 0 } });
        for (const text of ['Swipe to remove an item', 'Dark mode for the cart', 'Apple Pay at checkout']) await items.changeQueue(queue.id, { action: 'add', text });
        await items.create({ kind: 'sticky', zoneId, x: 400, y: 260, width: 220, height: 190, rotation: 0, data: { text: '**Cart screen**\n\n- code under the items\n- total in bold\n- one tap to pay', color: '#fff3a3' } });
        await items.create({ kind: 'simulator', zoneId: null, x: 720, y: 0, width: 320, height: 620, data: { udid, deviceName: 'iPhone 17 Pro' } });
      },
      { zoneId: zone.id, udid: IPHONE },
    );
    const card = page.getByTestId('simulator-card');
    await expect(card).toHaveAttribute('data-state', 'live', { timeout: 30_000 });
    await expect.poll(() => card.locator('.simulator-screen').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(PHONE.width * 2);
    for (const name of ['Cart screen', 'Checkout button']) {
      await expect(tile(page).filter({ has: page.getByText(name, { exact: true }) })).toHaveAttribute('data-state', 'idle', { timeout: 60_000 });
    }
    await stillBoard(page);
    await hideMinimap(page);
    await page.getByRole('button', { name: 'Fit View' }).click();
    await pinRandomLooks(page);
    await pinPaths(page);
    await shoot(page, 'simulator');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    await removeDataDir(phoneDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
