import { expect, type Page } from '@playwright/test';
import { createFakeGitHub, FAKE_GITHUB_STATE, type FakeGitHubPullRequest } from '@agent-board/tracker/testing';
import { execFileSync } from 'node:child_process';
import type { Agent } from '@agent-board/daemon/protocol';
import { closeAgent, launch, windowKey } from '../agent-helpers.ts';
import { makeRepo, pinPaths, pinRandomLooks, scenarioPicker, stillBoard } from '../demo-board.ts';
import { removeDataDir, tempDataDir, test } from '../launch.ts';
import { RENDER_ARGS, RENDER_ENV, VIEWPORT, pinNow, settle } from '../render.ts';
import { scratch } from '../scratch.ts';
import { SHOT, needsBaselines, THEMES } from './shared.ts';

test.use({ viewport: null });

/**
 * A zone on status shelves the way a busy one is: about 30 agents, from the fake harness. The picker steers each by its
 * name: "Clear build output…" asks to run a command (needs you), "Resize images…" works on with subagents, "Pick a
 * cache…" ends its turn at its prompt (started, quiet); the rest finish a turn, and some get an open pull request
 * (waiting on review), some are closed (done); those started with no prompt have not begun (to do). A lead with the
 * orchestrator role is pinned top-left.
 */
const NEEDS_YOU = ['Clear build output in docs', 'Clear build output in web', 'Clear build output in api'];
const WORKING = ['Resize images on the gallery', 'Resize images for email', 'Resize images in the docs', 'Resize images on cards', 'Resize images for print', 'Resize images on mobile'];
const QUIET = ['Pick a cache for search', 'Pick a cache for images', 'Pick a cache for sessions', 'Pick a cache for prices', 'Pick a cache for feeds'];
const REVIEW = ['Fix checkout flake', 'Add invoice export', 'Tighten the auth check', 'Trim the bundle', 'Retry failed webhooks', 'Paginate the orders list'];
const TO_DO = ['Audit log', 'Search facets', 'Rate-limit headers', 'Docs sweep', 'Invite flow'];
const DONE = ['Dark theme', 'Login copy', 'Avatar upload', 'Health check'];

/** The ring a jump draws round the tile it comes to, as `watchPulse` saw it. */
type Pulse = { id?: string; over: boolean; observer: MutationObserver };

/** Watches for the ring a jump draws round the tile it comes to, which goes again after a moment. */
async function watchPulse(page: Page) {
  await page.evaluate(() => {
    const observer = new MutationObserver((records) => {
      for (const { target, oldValue } of records) {
        const id = (target as HTMLElement).dataset.id;
        if (oldValue === null) Object.assign(pulse, { id, over: false });
        else if (id === pulse.id) pulse.over = true;
      }
    });
    const pulse: Pulse = { over: false, observer };
    pulse.observer.observe(document.body, { subtree: true, attributeFilter: ['data-pulse'], attributeOldValue: true });
    (window as unknown as { pulse: Pulse }).pulse = pulse;
  });
}

/** Waits for the jump's ring to go, then draws it again, still, so the shot has it however slow the machine is. */
async function holdPulse(page: Page) {
  await expect.poll(() => page.evaluate(() => (window as unknown as { pulse: Pulse }).pulse.over), { message: 'the jump pulsed its tile' }).toBe(true);
  await page.evaluate(() => {
    const { pulse } = window as unknown as { pulse: Pulse };
    pulse.observer.disconnect();
    document.querySelector(`.react-flow__node[data-id="${CSS.escape(pulse.id!)}"]`)!.setAttribute('data-pulse', '');
  });
}

async function seedShelvedZone(page: Page, dir: string, github: ReturnType<typeof createFakeGitHub>): Promise<string> {
  const repo = makeRepo(dir, 'web-app');
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/web-app.git']);
  const zone = await page.evaluate(async (path) => {
    const result = await window.agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 1700, height: 900, color: '#4c6ef5' });
    if (result.status !== 'added') throw new Error(result.message);
    return result.zone;
  }, repo);
  const spawn = (name: string, prompt: string | undefined, role?: string) =>
    page.evaluate(
      async (params) => {
        const result = await window.agentBoard.agents.spawn(params);
        if (result.status !== 'started') throw new Error(result.message);
        return result.agent;
      },
      { zoneId: zone.id, name, ...(prompt === undefined ? {} : { prompt }), ...(role === undefined ? {} : { role }), cols: 100, rows: 30 },
    );
  // Read from the daemon, not the tiles: with this many, the board draws only those in view.
  const listed = (name: string) => page.evaluate(async (wanted) => (await window.agentBoard.agents.list()).find((agent) => agent.name === wanted), name);
  const settled = (names: readonly string[], ready: (agent: Agent) => boolean) =>
    expect.poll(async () => (await Promise.all(names.map(listed))).every((agent) => agent !== undefined && ready(agent)), { timeout: 60_000 }).toBe(true);
  // One at a time, so each starts after the one before: the order they are listed in on their shelves.
  await spawn('Lead the web crew', 'Lead the web crew', 'orchestrator');
  const needsYou: Agent[] = [];
  for (const name of NEEDS_YOU) needsYou.push(await spawn(name, name));
  const working: Agent[] = [];
  for (const name of WORKING) working.push(await spawn(name, name));
  const quiet: Agent[] = [];
  for (const name of QUIET) quiet.push(await spawn(name, name));
  const review: Agent[] = [];
  for (const name of REVIEW) review.push(await spawn(name, name));
  for (const name of TO_DO) await spawn(name, undefined);
  const done: Agent[] = [];
  for (const name of DONE) done.push(await spawn(name, name));

  await settled(NEEDS_YOU, (agent) => agent.state === 'needs-permission' || agent.permissions.length > 0);
  await settled(WORKING, (agent) => agent.subagents.length >= 3);
  await settled([...QUIET, ...REVIEW, ...DONE, 'Lead the web crew'], (agent) => agent.finishedAt !== null && (agent.state === 'idle' || agent.state === 'waiting'));
  // Started with no prompt: at its prompt, no turn begun.
  await settled(TO_DO, (agent) => agent.state === 'idle' && agent.finishedAt === null);
  // Agents a hand-off joins share a stack: the three clearing build output are one unit of work, as are two of those
  // resizing images and two picking a cache.
  const join = (from: Agent, to: Agent) => page.evaluate(({ from, to }) => window.agentBoard.flowEdges.create({ from, to, payload: 'handover', path: 'handover.md' }), { from: from.sessionId, to: to.sessionId });
  await join(needsYou[0]!, needsYou[1]!);
  await join(needsYou[1]!, needsYou[2]!);
  await join(working[0]!, working[1]!);
  await join(quiet[0]!, quiet[1]!);
  // Those under review: an open pull request each, on its branch.
  const pullRequests = review.map(
    (agent, index): FakeGitHubPullRequest => ({
      repo: 'acme/web-app',
      number: 40 + index,
      title: agent.name,
      headRefName: agent.branch,
      headRefOid: 'b'.repeat(40),
      state: 'OPEN',
      isDraft: false,
      author: 'maria',
      body: '',
      statusCheckRollup: [],
      files: [],
      comments: [],
      reviewComments: [],
    }),
  );
  github.setState({ ...FAKE_GITHUB_STATE, repos: [{ nameWithOwner: 'acme/web-app', description: 'The web app', squashMergeAllowed: true }], pullRequests });
  await settled(REVIEW, (agent) => agent.pullRequests.some((pr) => pr.state === 'open'));
  for (const agent of done) await closeAgent(page, agent.sessionId);
  await settled(DONE, (agent) => agent.endedAt !== null && agent.shellSessionId === null);
  return zone.id;
}

/**
 * Fit View, once nothing moves, every random look pinned. With `tab`, the board a little lower, so the zone's tab, and
 * its Tidy, shows under the toolbar.
 */
async function framed(page: Page, { tab = false } = {}) {
  await stillBoard(page);
  await page.getByRole('button', { name: 'Fit View' }).click();
  await settle(page);
  if (tab) {
    const board = (await page.locator('.board').boundingBox())!;
    await page.mouse.move(board.x + 12, board.y + board.height / 2);
    await page.mouse.wheel(0, -96);
    await settle(page);
  }
  await stillBoard(page);
  await pinRandomLooks(page);
  await pinPaths(page);
}

/** Nothing selected as the board is shot: a drag that selected the zone late would show its handles. */
async function unselected(page: Page) {
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
}

/** Drags the zone's first labelled cluster by its label, `dx`, `dy` on the screen, and lets it go there. */
async function dragLabel(page: Page, dx: number, dy: number) {
  const box = (await page.getByTestId('zone-cluster-label').first().boundingBox())!;
  const from = { x: box.x + Math.min(24, box.width / 2), y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 4 });
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 4 });
  await page.mouse.up();
  // The label's drag is the cluster's: it selects nothing, the zone included.
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
}

// A shelved zone of about 30 agents, so "at a glance" can be judged: zoomed out with the lead pinned top-left and Done
// folded to its line; a needs-you stack fanned out by a jump to it; Done shown as chips; and the same zone in clusters.
// In Classic and the Simplified design, light and dark.
test('a zone of about 30 agents on status shelves (at a glance, a stack fanned out, Done shown) and in clusters, in both designs, light and dark', async () => {
  test.setTimeout(6 * 60_000);
  const combos = (['classic', 'simplified'] as const).flatMap((design) => THEMES.map(({ theme, suffix }) => ({ design, theme, name: `${design === 'simplified' ? 'simplified-' : ''}shelves${suffix}` })));
  needsBaselines(...combos.flatMap(({ name }) => [`${name}-overview`, `${name}-fanned`, `${name}-done`, `${name}-lanes`, ...['overview', 'placed', 'grid-overview', 'grid-pinned'].map((shot) => `${name.replace('shelves', 'clusters')}-${shot}`)]));
  const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, pullRequests: [] });
  const { dir, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(
    dataDir,
    { ...env, ...RENDER_ENV, PATH: `${scenarioPicker(dir)}:${env.PATH}`, AGENT_BOARD_GH: github.gh, AGENT_BOARD_PULL_REQUEST_POLL_MS: '200', SHELL: '/bin/sh' },
    RENDER_ARGS,
  );
  try {
    await page.setViewportSize(VIEWPORT);
    // A tile shows how long its agent has been in its state: the clock holds at the start of seeding, so a slow seed
    // never turns "just now" into "1 min".
    const seededAt = new Date();
    const zoneId = await seedShelvedZone(page, dir, github);
    await pinNow(page, seededAt);
    await page.evaluate((id) => window.agentBoard.zones.configure(id, { layoutMode: 'shelves' }), zoneId);
    await expect(page.getByTestId('shelves')).toHaveCount(1);
    for (const { design, theme, name } of combos) {
      await page.evaluate(
        async ({ design, mode }) => {
          await window.agentBoard.design.set(design);
          await window.agentBoard.appearance.set({ mode, theme: 'agent-board' });
        },
        { design, mode: theme },
      );
      // Classic marks nothing on the page; the Simplified design marks itself.
      if (design === 'simplified') await expect(page.locator('html')).toHaveAttribute('data-design', 'simplified');
      else await expect(page.locator('html')).not.toHaveAttribute('data-design', 'simplified');
      await expect(page.locator('html')).toHaveAttribute('data-scheme', theme);

      // At a glance: needs you first on Doing, those at work, those waiting on review, those not started, Done folded.
      await framed(page);
      await expect(page.getByTestId('shelf-done')).toHaveText(/4 done\s*Show/);
      await expect.soft(page.locator('.board')).toHaveScreenshot(`${name}-overview.png`, SHOT);

      // A jump to an agent that needs you fans its stack out, and comes to it.
      await page.keyboard.press(windowKey('k'));
      await page.getByTestId('spotlight').getByRole('combobox').fill(NEEDS_YOU[1]!);
      await watchPulse(page);
      await page.keyboard.press('Enter');
      // Its stack of three, open: the three tiles fanned out below the shelves, the rest of the zone stepped back.
      const stack = page.getByTestId('shelf-stack').filter({ hasText: NEEDS_YOU[0]! });
      await expect(stack).toHaveAttribute('aria-expanded', 'true');
      await expect(stack.getByTestId('shelf-stack-count')).toHaveText('3');
      await expect(page.getByTestId('shelf-scrim')).toBeVisible();
      await settle(page);
      await stillBoard(page);
      await pinRandomLooks(page);
      await pinPaths(page);
      await holdPulse(page);
      await expect.soft(page.locator('.board')).toHaveScreenshot(`${name}-fanned.png`, SHOT);
      await page.locator('.react-flow__node[data-pulse]').evaluate((node) => node.removeAttribute('data-pulse'));
      await page.keyboard.press('Escape');

      // Done, shown as chips.
      await page.getByTestId('shelf-done').click();
      await framed(page);
      await expect.soft(page.locator('.board')).toHaveScreenshot(`${name}-done.png`, SHOT);
      await page.getByTestId('shelf-done').click();

      // Selected, with a lanes area of its own: its dashed edge and corners inside the zone's handles, the rest free.
      const sized = await page.evaluate(async (id) => (await window.agentBoard.zones.list()).find((zone) => zone.id === id)!, zoneId);
      const laned = { x: sized.x, y: sized.y, width: sized.width + 480, height: sized.height };
      await page.evaluate(({ id, laned, lanes }) => window.agentBoard.zones.update(id, { ...laned, lanes }), { id: zoneId, laned, lanes: { x: 0, y: 0, width: sized.width, height: sized.height } });
      const zoneNode = page.getByTestId('zone');
      await expect(zoneNode).toHaveAttribute('data-width', String(laned.width));
      await framed(page);
      const box = (await zoneNode.boundingBox())!;
      const across = box.width / laned.width;
      // On the free area, bare zone: it selects the zone.
      await page.mouse.click(box.x + (sized.width + 240) * across, box.y + (sized.height / 2) * across);
      await expect(zoneNode.getByTestId('zone-lanes-area')).toBeVisible();
      await settle(page);
      await expect.soft(page.locator('.board')).toHaveScreenshot(`${name}-lanes.png`, SHOT);
      await page.evaluate(({ id, sized }) => window.agentBoard.zones.update(id, { x: sized.x, y: sized.y, width: sized.width, height: sized.height, lanes: null }), { id: zoneId, sized });
      await expect(zoneNode).toHaveAttribute('data-width', String(sized.width));

      // The same zone in clusters: each ticket's tiles together, what needs you first, the lead pinned top-left. Nothing
      // selected: the jump above selected the agent it came to, which clusters draw as a tile of its own.
      // On bare board beside the zone, wherever it is drawn: a click on its well would select it.
      const well = (await page.getByTestId('zone').boundingBox())!;
      const bare = await page.evaluate(({ x, y, width, height }) =>
        [{ x: x + width / 2, y: y + height + 16 }, { x: x - 16, y: y + height / 2 }, { x: x + width + 16, y: y + height / 2 }, { x: x + width / 2, y: y - 16 }]
          .find((at) => document.elementFromPoint(at.x, at.y)?.classList.contains('react-flow__pane') === true), well);
      expect(bare, 'bare board beside the zone').toBeDefined();
      await page.mouse.click(bare!.x, bare!.y);
      await expect(page.locator('.react-flow__node.selected')).toHaveCount(0);
      await page.evaluate((id) => window.agentBoard.zones.configure(id, { layoutMode: 'clusters' }), zoneId);
      await expect(page.getByTestId('clusters')).toHaveCount(1);
      await framed(page);
      const clustered = name.replace('shelves', 'clusters');
      await expect(page.getByTestId('clusters')).toHaveAttribute('data-style', 'islands');
      await unselected(page);
      await expect.soft(page.locator('.board')).toHaveScreenshot(`${clustered}-overview.png`, SHOT);
      // An island dragged by its label keeps where it was put, marked Placed, and the zone offers Tidy.
      await dragLabel(page, 160, 40);
      await expect(page.getByTestId('zone-cluster').filter({ hasText: 'Placed' })).toHaveCount(1);
      await expect(page.getByTestId('zone-clusters-tidy')).toHaveText('Tidy');
      await framed(page, { tab: true });
      await unselected(page);
      await expect.soft(page.locator('.board')).toHaveScreenshot(`${clustered}-placed.png`, SHOT);
      await page.evaluate((id) => window.agentBoard.zones.placeClusters(id, 'islands', null), zoneId);
      await expect(page.getByTestId('zone-clusters-tidy')).toHaveCount(0);
      // Grid rows and pins, picked in Settings for every zone in clusters: dashed blocks in rows; one dragged is pinned.
      await page.evaluate(() => window.agentBoard.flowEdges.setSettings({ clusterLayout: 'grid' }));
      await expect(page.getByTestId('clusters')).toHaveAttribute('data-style', 'grid');
      await framed(page);
      await unselected(page);
      await expect.soft(page.locator('.board')).toHaveScreenshot(`${clustered}-grid-overview.png`, SHOT);
      await dragLabel(page, 160, 40);
      await expect(page.getByTestId('zone-cluster-pin')).toHaveCount(1);
      await expect(page.getByTestId('zone-clusters-tidy')).toHaveText('Re-sort');
      await framed(page, { tab: true });
      await unselected(page);
      await expect.soft(page.locator('.board')).toHaveScreenshot(`${clustered}-grid-pinned.png`, SHOT);
      // Its pin puts it back in the rows; then back to islands, as they were left.
      await page.getByTestId('zone-cluster-pin').click();
      await expect(page.getByTestId('zone-cluster-pin')).toHaveCount(0);
      await page.evaluate(() => window.agentBoard.flowEdges.setSettings({ clusterLayout: 'islands' }));
      await expect(page.getByTestId('clusters')).toHaveAttribute('data-style', 'islands');
      await page.evaluate((id) => window.agentBoard.zones.configure(id, { layoutMode: 'shelves' }), zoneId);
      await expect(page.getByTestId('shelves')).toHaveCount(1);
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

// A zone in clusters with a huddle whose helper is inside its card, beside two lone tiles: the huddle draws as one tile,
// with no outline or label, on the same grid as the tiles beside it. In Classic and the Simplified design, light and dark.
test('a huddle holding its helper in its card draws as one tile in clusters, lined up with the lone tiles beside it, in both designs, light and dark', async () => {
  test.setTimeout(3 * 60_000);
  const combos = (['classic', 'simplified'] as const).flatMap((design) => THEMES.map(({ theme, suffix }) => ({ design, theme, name: `${design === 'simplified' ? 'simplified-' : ''}clusters-huddle${suffix}` })));
  needsBaselines(...combos.map(({ name }) => name));
  const { dir, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, { ...env, ...RENDER_ENV, SHELL: '/bin/sh' }, RENDER_ARGS);
  try {
    await page.setViewportSize(VIEWPORT);
    const seededAt = new Date();
    const repo = makeRepo(dir, 'web-app');
    const zone = await page.evaluate(async (path) => {
      const result = await window.agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 1300, height: 500, color: '#4c6ef5' });
      if (result.status !== 'added') throw new Error(result.message);
      return result.zone;
    }, repo);
    const spawn = (params: { name: string; huddleChat?: boolean; huddle?: string; role?: string }) =>
      page.evaluate(
        async (asked) => {
          const result = await window.agentBoard.agents.spawn(asked);
          if (result.status !== 'started') throw new Error(result.message);
          return result.agent;
        },
        { zoneId: zone.id, prompt: params.name, cols: 100, rows: 30, ...params },
      );
    const chat = await spawn({ name: 'Watch settings for a zone', huddleChat: true });
    await spawn({ name: 'Review the watch settings', huddle: chat.sessionId, role: 'reviewer' });
    await spawn({ name: 'Trim the bundle' });
    await spawn({ name: 'Retry failed webhooks' });
    await expect
      .poll(async () => {
        const all = await page.evaluate(() => window.agentBoard.agents.list());
        return all.length === 4 && all.every((agent) => agent.finishedAt !== null && (agent.state === 'idle' || agent.state === 'waiting'));
      }, { timeout: 60_000 })
      .toBe(true);
    await pinNow(page, seededAt);
    await page.evaluate((id) => window.agentBoard.zones.configure(id, { layoutMode: 'clusters' }), zone.id);
    await expect(page.getByTestId('clusters')).toHaveCount(1);
    // The helper is held in its huddle's card: three tiles, each its own group, with no outline or label.
    await expect(page.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('zone-cluster')).toHaveCount(3);
    await expect(page.locator('[data-testid="zone-cluster"][data-solo]')).toHaveCount(3);
    await expect(page.getByTestId('zone-cluster-label')).toHaveCount(0);
    for (const { design, theme, name } of combos) {
      await page.evaluate(
        async ({ design, mode }) => {
          await window.agentBoard.design.set(design);
          await window.agentBoard.appearance.set({ mode, theme: 'agent-board' });
        },
        { design, mode: theme },
      );
      if (design === 'simplified') await expect(page.locator('html')).toHaveAttribute('data-design', 'simplified');
      else await expect(page.locator('html')).not.toHaveAttribute('data-design', 'simplified');
      await framed(page);
      // Every card's top on one line.
      const tops = await page.locator('.react-flow__node[data-id^="agent:"]').evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().top)));
      expect(new Set(tops).size, 'cards on one line').toBe(1);
      await unselected(page);
      await expect.soft(page.locator('.board')).toHaveScreenshot(`${name}.png`, SHOT);
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

// A zone in clusters saved far bigger than it draws, with its tiles' saved places far right (as one grown round them was):
// it fits its clusters, with no empty strip beside them, and keeps that size; as islands, then refitted as a grid. Light
// and dark.
test('a zone in clusters saved far bigger than its clusters, its tiles saved far right, fits its clusters as islands and as a grid, light and dark', async () => {
  test.setTimeout(3 * 60_000);
  const styles = [
    { style: 'islands', combos: THEMES.map(({ theme, suffix }) => ({ theme, name: `clusters-fitted${suffix}` })) },
    { style: 'grid', combos: THEMES.map(({ theme, suffix }) => ({ theme, name: `clusters-fitted-grid${suffix}` })) },
  ] as const;
  needsBaselines(...styles.flatMap(({ combos }) => combos.map(({ name }) => name)));
  const { dir, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, { ...env, ...RENDER_ENV, SHELL: '/bin/sh' }, RENDER_ARGS);
  try {
    await page.setViewportSize(VIEWPORT);
    const seededAt = new Date();
    const repo = makeRepo(dir, 'web-app');
    const zone = await page.evaluate(async (path) => {
      const result = await window.agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 1300, height: 500, color: '#4c6ef5' });
      if (result.status !== 'added') throw new Error(result.message);
      return result.zone;
    }, repo);
    const names = ['Trim the bundle', 'Retry failed webhooks', 'Paginate the orders list'];
    const agents: Agent[] = [];
    for (const name of names) {
      agents.push(
        await page.evaluate(
          async (asked) => {
            const result = await window.agentBoard.agents.spawn(asked);
            if (result.status !== 'started') throw new Error(result.message);
            return result.agent;
          },
          { zoneId: zone.id, prompt: name, name, cols: 100, rows: 30 },
        ),
      );
    }
    await expect
      .poll(async () => {
        const all = await page.evaluate(() => window.agentBoard.agents.list());
        return all.length === names.length && all.every((agent) => agent.finishedAt !== null && (agent.state === 'idle' || agent.state === 'waiting'));
      }, { timeout: 60_000 })
      .toBe(true);
    await pinNow(page, seededAt);
    // Saved far right in a zone far wider than they need, then laid out in clusters.
    await page.evaluate(
      async ({ zoneId, ids }) => {
        await window.agentBoard.zones.update(zoneId, { x: 0, y: 0, width: 7228, height: 1624 });
        for (const [index, id] of ids.entries()) await window.agentBoard.agents.move(id, { zoneId, x: 5000 + index * 700, y: 200 + index * 400 });
        await window.agentBoard.zones.configure(zoneId, { layoutMode: 'clusters' });
      },
      { zoneId: zone.id, ids: agents.map((agent) => agent.sessionId) },
    );
    await expect(page.getByTestId('clusters')).toHaveCount(1);
    const saved = () => page.evaluate(async (id) => (await window.agentBoard.zones.list()).find((each) => each.id === id)!, zone.id);
    // Its strip on the right, in board pixels: from its rightmost tile to its edge.
    const strip = (width: number) =>
      page.evaluate(
        ({ id, width }) => {
          const box = document.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`)!.getBoundingClientRect();
          const right = Math.max(...[...document.querySelectorAll('.react-flow__node-tile')].map((tile) => tile.getBoundingClientRect().right));
          return ((box.right - right) * width) / box.width;
        },
        { id: zone.id, width },
      );
    let before: { width: number; height: number } | null = null;
    for (const { style, combos } of styles) {
      await page.evaluate((clusterLayout) => window.agentBoard.flowEdges.setSettings({ clusterLayout }), style);
      // Drawn in this style, then refitted to it: a size other than the last style's fit, with no strip beside it.
      await expect(page.getByTestId('clusters')).toHaveAttribute('data-style', style);
      await expect
        .poll(
          async () => {
            const now = await saved();
            const refitted = before === null || now.width !== before.width || now.height !== before.height;
            return refitted && now.width < 1300 && (await strip(now.width)) < 60;
          },
          { timeout: 10_000 },
        )
        .toBe(true);
      // Its layout settled: polled until the saved size holds still.
      let fitted = await saved();
      await expect
        .poll(async () => {
          const now = await saved();
          const same = now.width === fitted.width && now.height === fitted.height;
          fitted = now;
          return same;
        })
        .toBe(true);
      expect(fitted.height).toBeLessThan(600);
      for (const { theme, name } of combos) {
        await page.evaluate(async (mode) => window.agentBoard.appearance.set({ mode, theme: 'agent-board' }), theme);
        await expect(page.locator('html')).toHaveAttribute('data-scheme', theme);
        await framed(page);
        await unselected(page);
        // No empty strip beside its clusters: its padding, and an island's outline.
        expect(await strip(fitted.width)).toBeLessThan(60);
        await expect.soft(page.locator('.board')).toHaveScreenshot(`${name}.png`, SHOT);
      }
      // Fitted once: it stays that size.
      expect(await saved()).toMatchObject({ width: fitted.width, height: fitted.height });
      before = fitted;
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
