import { expect, type CDPSession, type Page } from '@playwright/test';
import type { DaemonClient } from '@agent-board/daemon/client';
import type { Agent, Zone } from '@agent-board/daemon/protocol';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { installRecorders, pan, phase, zoomTo, type Phase, type Tracer } from './bench-helpers.ts';
import { tokenOf, withDaemon } from './board-helpers.ts';
import { makeRepo } from './demo-board.ts';
import { test, connectedDaemonPid, launchApp, removeDataDir, tempDataDir } from './launch.ts';

/**
 * What characters cost as they change on a board of 40 agents, run by hand, never by a gate:
 * `pnpm build && pnpm --filter @agent-board/desktop exec playwright test characters-bench --project bench`.
 *
 * The before is Classic with its one dip, the after Softer body and Little lamp with their acts, in one app, on one
 * board, one after another. In each, eight agents in a turn change their pose together, so four move and four just
 * change: with the board at rest, then as it pans and zooms. Then nothing changes, and nothing may move. The window
 * paints offscreen, as every spec's does. It measures for a little over a minute, after filling the board.
 */
const AGENTS = 40;
const MOVERS = 8;
const STYLES = ['bean', 'soft', 'lamp'] as const;
/** Longer than the three seconds a working pose is held, so each round is a change. */
const ROUND_MS = 3300;
const POSES = ['reading', 'testing', 'writing', 'running-a-tool'] as const;
const ZOOM = 0.6;

/** The 40: the ones that change in a turn that never ends, the rest paused at their prompt, so few processes run. */
async function seed(client: DaemonClient, dir: string): Promise<{ zone: Zone; movers: Agent[] }> {
  const zone = await client.call('zone.add', { path: makeRepo(dir, 'project'), x: 0, y: 0, trustsFolder: true });
  const spawn = (name: string, prompt: string) => client.call('agent.spawn', { zoneId: zone.id, prompt, name, harness: 'claude', noTemplate: true, cols: 100, rows: 30 });
  const until = async (ids: string[], states: Agent['state'][]) => {
    for (let tries = 0; tries < 240; tries++) {
      const agents = await client.call('agent.list');
      if (ids.every((id) => states.includes(agents.find((agent) => agent.sessionId === id)!.state))) return;
      await sleep(250);
    }
    throw new Error(`timed out waiting for ${ids.length} agents to be ${states.join(' or ')}`);
  };
  const movers: Agent[] = [];
  for (let index = 0; index < MOVERS; index++) movers.push(await spawn(`mover ${index + 1}`, 'Keep busy: refactor the store'));
  await until(movers.map((agent) => agent.sessionId), ['running', 'thinking']);
  for (let first = MOVERS; first < AGENTS; first += 8) {
    const batch: string[] = [];
    for (let index = first; index < Math.min(first + 8, AGENTS); index++) batch.push((await spawn(`agent ${index + 1}`, 'Look around the repo')).sessionId);
    await until(batch, ['idle', 'waiting']);
    for (const sessionId of batch) await client.call('agent.pause', { sessionId });
    await until(batch, ['hibernated']);
  }
  return { zone, movers };
}

/** Counts, each frame, the characters moving, and notes when the first was drawn. Installed before the page loads. */
function watchCharacters(): void {
  const seen = { most: 0, frames: 0, firstMs: undefined as number | undefined };
  (window as unknown as { characters: typeof seen }).characters = seen;
  const tick = () => {
    const moving = document.querySelectorAll('.tile-character:is([data-dip], [data-squash], [data-settle])').length;
    seen.most = Math.max(seen.most, moving);
    if (moving > 0) seen.frames++;
    if (seen.firstMs === undefined && document.querySelector('.tile-character') !== null) seen.firstMs = Math.round(performance.now());
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** The time the page's main thread spent on each part of drawing, ms, and how often: whether an act repaints there. */
const DRAWING = ['UpdateLayoutTree', 'Layout', 'PrePaint', 'Paint', 'Layerize', 'Commit'] as const;
type Drawing = Record<string, { ms: number; count: number }>;

function drawingTracer(session: CDPSession): Tracer & { drawing: Map<string, Drawing> } {
  const drawing = new Map<string, Drawing>();
  let events: { name: string; dur?: number }[] = [];
  session.on('Tracing.dataCollected', ({ value }) => events.push(...(value as unknown as typeof events)));
  return {
    drawing,
    async start() {
      events = [];
      await session.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline'] } });
    },
    async stop(name) {
      const done = new Promise<void>((resolve) => session.once('Tracing.tracingComplete', () => resolve()));
      await session.send('Tracing.end');
      await done;
      drawing.set(
        name,
        Object.fromEntries(
          DRAWING.map((part) => {
            const found = events.filter((event) => event.name === part);
            return [part, { ms: Math.round(found.reduce((sum, { dur = 0 }) => sum + dur, 0) / 100) / 10, count: found.length }];
          }),
        ),
      );
    },
  };
}

const takeSeen = (window: Page) =>
  window.evaluate(() => {
    const seen = (window as unknown as { characters: { most: number; frames: number; firstMs?: number } }).characters;
    const taken = { ...seen };
    Object.assign(seen, { most: 0, frames: 0 });
    return taken;
  });

/** Every character animation there is, running or not: none may be left on a board at rest. */
const animations = (window: Page) =>
  window.evaluate(() => [...document.querySelectorAll('.tile-character')].flatMap((element) => element.getAnimations({ subtree: true })).length);

test.describe.configure({ timeout: 300_000 });

test('characters changing on a board of 40 agents: Classic against Softer body and Little lamp', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ab-bench-characters-')));
  const home = join(dir, 'home');
  mkdirSync(home);
  const fake = fakeHarnessEnv({ scenario: 'busy', home, stepDelayMs: 1000, idleNotifyMs: 300, backlogLines: 0, base: {} });
  const env: Record<string, string> = {
    PATH: `${fake.PATH}:${process.env.PATH}`,
    HOME: home,
    FAKE_HARNESS_SCENARIO: fake.FAKE_HARNESS_SCENARIO!,
    FAKE_HARNESS_STEP_DELAY_MS: fake.FAKE_HARNESS_STEP_DELAY_MS!,
    FAKE_HARNESS_IDLE_NOTIFY_MS: fake.FAKE_HARNESS_IDLE_NOTIFY_MS!,
    // Each agent's token, for its pose to be set as the agent would.
    FAKE_HARNESS_PRINT_IDENTITY: '1',
    AGENT_BOARD_WORKTREES_DIR: join(dir, 'worktrees'),
    AGENT_BOARD_SCRATCH_DIR: join(dir, 'scratch'),
    AGENT_BOARD_LOGIN_SHELL: '0',
    SHELL: '/bin/sh',
  };
  const dataDir = tempDataDir();
  const app = await launchApp(dataDir, env);
  try {
    const window = await app.firstWindow();
    await connectedDaemonPid(window);
    await withDaemon(dataDir, async (client) => {
      const { zone, movers } = await seed(client, dir);
      const tokens = await Promise.all(movers.map((agent) => tokenOf(client, agent.sessionId)));
      let round = 0;
      const changeAll = async () => {
        const pose = POSES[round++ % POSES.length]!;
        await Promise.all(tokens.map((token) => client.call('board.setStatus', { token, character: { pose } })));
      };
      const tile = (agent: Agent) => window.getByTestId('agent-tile').filter({ hasText: agent.name }).first();
      const cdp = await app.context().newCDPSession(window);
      const trace = drawingTracer(cdp);
      await app.context().addInitScript(watchCharacters);

      const results: (Phase & { style: string; most: number; movingFrames: number; drawing: Drawing | undefined })[] = [];
      const firstDrawn: Record<string, number | undefined> = {};
      const left: Record<string, number> = {};
      for (const style of STYLES) {
        await window.evaluate((picked) => localStorage.setItem('agent-board.character-style', picked), style);
        await window.reload();
        const daemonPid = await connectedDaemonPid(window);
        await expect(window.locator(`.tile-character [data-style="${style}"]`).first()).toBeVisible();
        firstDrawn[style] = (await takeSeen(window)).firstMs;
        await installRecorders(window);
        await window.getByRole('button', { name: zone.name, exact: true }).click();
        await sleep(1000);
        const box = (await tile(movers[Math.floor(MOVERS / 2)]!).boundingBox())!;
        await zoomTo(window, ZOOM, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
        await sleep(500);
        const run = async (name: string, input: () => Promise<void>) => {
          await takeSeen(window);
          const measured = await phase(app, window, cdp, `${style}, ${name}`, input, { trace, daemonPid });
          const { most, frames } = await takeSeen(window);
          results.push({ ...measured, style, most, movingFrames: frames, drawing: trace.drawing.get(measured.name) });
        };
        await run('changing at rest', async () => {
          for (let each = 0; each < 2; each++) {
            await changeAll();
            await sleep(ROUND_MS);
          }
        });
        await run('changing as the board moves', async () => {
          for (let each = 0; each < 2; each++) {
            await changeAll();
            const endsAt = Date.now() + ROUND_MS;
            for (let way = 1; Date.now() < endsAt; way = -way) {
              await pan(window, 200 * way, 60 * way, 12);
              const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
              await zoomTo(window, ZOOM * 1.2, middle);
              await zoomTo(window, ZOOM, middle);
            }
          }
        });
        await run('nothing changing', () => sleep(3000));
        left[style] = await animations(window);
      }

      const path = test.info().outputPath('characters-bench.json');
      writeFileSync(path, `${JSON.stringify({ agents: AGENTS, movers: MOVERS, zoom: ZOOM, firstDrawn, left, results }, null, 2)}\n`);
      console.table(results.map(({ name, most, movingFrames, frames, p50Ms, p95Ms, p99Ms, maxMs, hitches, longTaskMs, rendererCpu, gpuCpu, commits }) => ({ name, most, movingFrames, frames, p50Ms, p95Ms, p99Ms, maxMs, hitches, longTaskMs, rendererCpu, gpuCpu, commits })));
      console.table(results.map(({ name, drawing }) => ({ name, ...Object.fromEntries(Object.entries(drawing ?? {}).map(([part, { ms, count }]) => [part, `${ms} ms, ${count}`])) })));
      console.log(`first robot drawn after a reload, ms: ${JSON.stringify(firstDrawn)}`);
      console.log(`results in ${path}`);

      // The measurement is only worth reading if four moved at once, and never more.
      for (const { name, most } of results) expect(most, name).toBe(name.endsWith('nothing changing') ? 0 : 4);
      expect(left).toEqual({ bean: 0, soft: 0, lamp: 0 });
    });
  } finally {
    // Stopping the daemon (in removeDataDir) ends its agents.
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
