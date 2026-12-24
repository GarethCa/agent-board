import { expect, type Locator, type Page } from '@playwright/test';
import { agentNoteSize } from '@agent-board/daemon/agent-notes';
import { MIN_AGENT_NOTE_SIZE } from '@agent-board/daemon/protocol';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { agents, launch, listFinishedTurns, spawnAgent, tile, TURN_MS, zones } from '../agent-helpers.ts';
import { test, pickFolderNext, removeDataDir, tempDataDir, browseForZone, type LaunchOptions } from '../launch.ts';
import { RENDER_ARGS, RENDER_ENV, VIEWPORT, ignorePointer, pinFonts, pinNow, pinRandomText, settle } from '../render.ts';
import { scratch } from '../scratch.ts';
import { openSettings } from '../settings-helpers.ts';
import { untilStill, viewTransform, withDaemon } from '../board-helpers.ts';

// Visual regression for the Workbench theme, in one spec file per surface so Playwright runs them on several workers.
// Baselines are per platform (`-linux`, `-darwin`) and both are committed, in `e2e/visual.spec.ts-snapshots/` (the
// `visual` project's snapshotPathTemplate keeps them there, so a split moves no shot); a test runs against the ones for
// the platform it is on, and fails, never skips, if they are missing. `pnpm visual:update` regenerates this machine's;
// `pnpm visual:check` compares them. The baselines are for macOS.

/** Tight: a recoloured PR chip is a few hundred pixels. Shots are stable to the pixel run to run. */
export const SHOT = { maxDiffPixels: 100, animations: 'disabled' as const, caret: 'hide' as const };

/**
 * The Settings groups that only some builds have: a requires block cuts them where their feature is left out. Every
 * shot of the Settings window hides their sidebar rows, so one baseline holds for both builds.
 */
export const CUT_SETTINGS_GROUPS: readonly string[] = [
];

/**
 * Opens the Settings window for a shot, as `openSettings` does, with the sidebar rows of `CUT_SETTINGS_GROUPS` hidden.
 * Visual specs open Settings only through this.
 */
export async function openSettingsForShot(window: Page, pane?: string): Promise<Page> {
  const settings = await openSettings(window, pane);
  const css = CUT_SETTINGS_GROUPS.map((id) => `.settings-group[data-group="${id}"] { display: none; }`).join('\n');
  await settings.evaluate((content) => {
    if (document.getElementById('cut-settings-groups') !== null) return;
    const style = document.createElement('style');
    style.id = 'cut-settings-groups';
    style.textContent = content;
    document.head.append(style);
  }, css);
  return settings;
}

const SNAPSHOTS = join(import.meta.dirname, '..', 'visual.spec.ts-snapshots');

/** Fails the test, saying how to fix it, if any of its `shots` has no baseline for this platform, unless baselines are being written. */
/** The Captain's tile, muted with subagents at work: its badge and bell show, and its subagents perch after the badge, not under it. */
export async function expectCaptainClear(tile: Locator): Promise<void> {
  await expect(tile.getByTestId('tile-muted')).toBeVisible();
  const [badge, perch] = await Promise.all([tile.getByTestId('master-badge').boundingBox(), tile.getByTestId('subagent-perch').boundingBox()]);
  expect(perch!.x).toBeGreaterThanOrEqual(badge!.x + badge!.width);
}

export function needsBaselines(...shots: string[]) {
  const { updateSnapshots } = test.info().config;
  if (updateSnapshots === 'all' || updateSnapshots === 'changed') return;
  const missing = shots.filter((shot) => !existsSync(join(SNAPSHOTS, `${shot}-visual-${process.platform}.png`)));
  expect(missing, `no ${process.platform} baseline for these shots: run \`pnpm visual:update\`, look at each PNG, and commit them`).toEqual([]);
}

/** Waits until the board's view stops moving: after a fit or a jump, which animate. */
export const viewSettled = (window: Page): Promise<void> => untilStill(() => viewTransform(window));

/** Waits until every node on the board (tiles, zones, notes) holds its place and size: after an arrange or a zone growing round its crew. A zone is placed by `left` and `top`, the rest by a transform. */
export const nodesStill = (window: Page): Promise<void> =>
  untilStill(
    () =>
      window.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.react-flow__node')].map((node) => `${node.dataset.id} ${node.style.transform} ${node.style.left},${node.style.top} ${node.offsetWidth}x${node.offsetHeight}`).join('|'),
      ),
    { timeout: 4 * TURN_MS },
  );

/**
 * Waits until `terminal`, a terminal drawn by the DOM renderer, fits its pane: the columns and rows its pane holds are
 * those its session has and those it draws. A terminal refits a moment after its pane changes size, and its drawn rows
 * follow later still on a slow frame, so a shot taken then has a rows box (which shots mask) of the old size. Holding
 * still is not enough for this: the old size holds still too.
 */
export async function terminalFitted(terminal: Locator, sessionId: string): Promise<void> {
  await expect(async () => {
    const sessions = await terminal.page().evaluate(() => globalThis.window.agentBoard.sessions.list());
    const { cols, rows } = sessions.find((session) => session.id === sessionId)!;
    const drawn = await terminal.locator('.xterm').evaluate((xterm, cols) => {
      // As xterm's fit addon sizes it: the pane's size, less xterm's padding and its 14 px scrollbar, in whole cells.
      const pane = getComputedStyle(xterm.parentElement!);
      const own = getComputedStyle(xterm);
      const width = parseInt(pane.width) - parseInt(own.paddingLeft) - parseInt(own.paddingRight) - 14;
      const height = parseInt(pane.height) - parseInt(own.paddingTop) - parseInt(own.paddingBottom);
      const lines = xterm.querySelector<HTMLElement>('.xterm-rows')!.children;
      const cellWidth = xterm.querySelector<HTMLElement>('.xterm-screen')!.offsetWidth / cols;
      return { paneCols: Math.floor(width / cellWidth), paneRows: Math.floor(height / parseFloat((lines[0] as HTMLElement).style.height)), rows: lines.length };
    }, cols);
    expect(drawn, `the terminal fits its pane (its session is ${cols}×${rows})`).toEqual({ paneCols: cols, paneRows: rows, rows });
  }).toPass({ timeout: TURN_MS });
}

/**
 * Scrolls a log to its very end and waits until it holds there: its scroll position, height and shown height unchanged
 * between two reads. A chat follows its conversation to its end, but on a slow frame a row can grow after a follow, and a
 * shot taken before the chat's next follow catches up shows the log a pixel short of its end. Scrolling again on each
 * read takes up any such growth.
 */
export const scrolledToEnd = (log: Locator): Promise<void> =>
  untilStill(() =>
    log.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return `${element.scrollTop} ${element.scrollHeight} ${element.clientHeight}`;
    }),
  );

/**
 * Waits until the cards matching `selector` hold their colours: no finite animation or transition running on the board,
 * and their computed background and border unchanged between two reads. A card can paint a pale first frame and ease to
 * its colour, and a shot taken then differs. Fails if fewer than two match, so a renamed selector can't empty the wait.
 */
export async function coloursSettled(window: Page, selector: string): Promise<void> {
  await expect
    .poll(() =>
      window
        .locator('.board')
        .evaluate((board) => board.getAnimations({ subtree: true }).filter((each) => each.effect?.getTiming().iterations !== Infinity).length),
    )
    .toBe(0);
  await untilStill(() =>
    window.evaluate((css) => {
      const cards = [...document.querySelectorAll<HTMLElement>(css)];
      if (cards.length < 2) throw new Error(`only ${cards.length} match ${css}`);
      return cards.map((el) => `${getComputedStyle(el).backgroundColor} ${getComputedStyle(el).borderColor}`).join('|');
    }, selector),
  );
}

/**
 * The theme packs shot, a few standing for all of them (tokens.test.ts holds every pack to the same rules): a dark one,
 * a warm light one and the colour-blind-safe one.
 */
export const PACK_SHOTS = [
  { theme: 'catppuccin-mocha', scheme: 'dark' },
  { theme: 'gruvbox-light', scheme: 'light' },
  { theme: 'clear-sight-light', scheme: 'light' },
] as const;

/**
 * Times that differ run to run, pinned: those the chat counts or reads from the transcript to `4.1s`, how long a
 * held permission prompt has left to `20 s`, and the session id of an agent a message names.
 */
export async function pinChatTimes(page: Page) {
  await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      node.data = node.data.replace(/\bwithin \d+ s\b/, 'within 20 s');
      // The fake agent echoes a sender mark, whose ref is the sender's session id: in the chat, and in the sidebar's last message.
      node.data = node.data.replace(/\bagent:[0-9a-f]{8}\b/g, 'agent:00000000');
      if (node.parentElement?.closest('.chat-frame') == null) continue;
      node.data = node.data.replace(/\b(?:\d+h )?(?:\d+m )?\d+(?:\.\d)?s\b/g, '4.1s');
    }
    // The clock times down the side of the Simplified design's Timeline rail: each turn's first, as a run that crosses a
    // minute shows another (the time column keeps its width without them).
    for (const turn of document.querySelectorAll('[data-testid="timeline-turn"]')) {
      turn.querySelectorAll('[data-testid="timeline-time"]').forEach((time, index) => (time.textContent = index === 0 ? '9:14' : ''));
    }
  });
}

/** An orchestrator's signature at the end of a note it writes: 🤖, its name and the time of day it wrote it. */
const SIGNED_AT = /(\n\n🤖 [^\n]* · )\d\d:\d\d$/;

/**
 * The time an orchestrator signed its notes with, pinned to `at` in the notes themselves, as the daemon wrote them at
 * the time of day the run happened. Pinned in the stored text, not the drawn one, as a sticky's font size is fitted to
 * its text. Only the time changes, so the orchestrator still takes each note for its own. Call it once the crew holds
 * still, as a note it writes again is signed again.
 */
export async function pinNoteSignatures(window: Page, dataDir: string, at = '11:56') {
  const signed = await withDaemon(dataDir, async (client) => {
    const notes = (await client.call('item.list', undefined)).filter((item) => item.kind === 'sticky' && typeof item.data.text === 'string' && SIGNED_AT.test(item.data.text));
    for (const note of notes) await client.call('item.update', { id: note.id, data: { ...note.data, text: (note.data.text as string).replace(SIGNED_AT, `$1${at}`) } });
    return notes.length;
  });
  expect(signed, 'the orchestrator signed notes to pin').toBeGreaterThan(0);
  const stickies = window.getByTestId('sticky');
  await expect.poll(async () => (await stickies.allInnerTexts()).filter((text) => /🤖/.test(text) && !text.trimEnd().endsWith(at)), { message: `every signed note drawn at ${at}` }).toEqual([]);
}

/** Each theme the galleries are shot in: the light one under the original names, the dark one with `-dark`. */
export const THEMES = [
  { theme: 'light', suffix: '' },
  { theme: 'dark', suffix: '-dark' },
] as const;

/** The whole gallery starts over in 1.5 s, but in more than a step's 5 s when the app's own tests run beside these. */
const GALLERY_MS = 20_000;

/** Launches on the gallery (`#gallery`, or the page `hash`) in `theme`, a theme of `scheme`'s mode, and in `options`' design, with `env` on top. */
export async function launchGallery(dataDir: string, theme: string, scheme: 'light' | 'dark' = theme === 'dark' ? 'dark' : 'light', options: LaunchOptions = {}, hash = '#gallery', env: Record<string, string> = {}) {
  const launched = await launch(dataDir, { ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, ...env }, RENDER_ARGS, options);
  await listFinishedTurns(launched.window);
  const { window } = launched;
  await window.setViewportSize(VIEWPORT);
  // Playwright pins the page to light; the setting has the window in its mode, as macOS would.
  await window.emulateMedia({ colorScheme: scheme });
  await window.evaluate((page) => {
    location.hash = page;
    location.reload();
  }, hash);
  await expect(window.locator('html')).toHaveAttribute('data-theme', theme, { timeout: GALLERY_MS });
  return launched;
}

/**
 * The gallery's hash that shows the section with test id `section` alone, every other section hidden (Gallery.tsx), so
 * no section above it, growing, moves its shots.
 */
export function gallerySection(section: string) {
  return `#gallery?section=${encodeURIComponent(section)}`;
}

/** Shows the gallery's section with test id `section` alone, in a gallery already open, and waits for it to be drawn so. */
export async function showSection(window: Page, section: string) {
  await window.evaluate((hash) => (location.hash = hash), gallerySection(section));
  await expect(window.locator('.gallery')).toHaveAttribute('data-section', section);
  await expect(window.getByTestId(section)).toBeVisible();
  await window.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
}

/** The text of the Simplified shot's note with a line budget. */
const BUDGETED_TEXT = '**ENG-199 · round 2 of 3**\n\n- Implementer: fixing findings, `2 of 3` done\n- Reviewer: idle until `R2` arrives\n- Then the gate, and I merge **#185**';

/** The Simplified design's agent notes: bubbles from their agents' faces, one cut to its line budget, one with no author, beside a sticky and a waiting agent tile, one with long markdown. */
export async function shootSimplifiedNotes(appearanceTheme: string, scheme: 'light' | 'dark', shot: string) {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(
    dataDir,
    { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: appearanceTheme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' },
    RENDER_ARGS,
    { design: 'simplified' },
  );
  await listFinishedTurns(window);
  try {
    await window.setViewportSize(VIEWPORT);
    await window.emulateMedia({ colorScheme: scheme });
    await expect(window.locator('html')).toHaveAttribute('data-design', 'simplified');
    await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(appearanceTheme);
    await pinFonts(window);
    await pinNow(window);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Master Orchestrator');
    await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
    const [lead] = await agents(window);
    const [zone] = await zones(window);
    await window.evaluate(
      async ({ zoneId, sessionId, budgetedText, budgetedHeight }) => {
        const board = globalThis.window.agentBoard;
        const agent = { sessionId, name: 'Master Orchestrator', harness: 'claude', role: 'orchestrator' };
        // A time of its own, in the render's UTC, so the shot doesn't change with the clock.
        const writtenAt = '2026-10-15T14:02:00.000Z';
        await board.agents.move(sessionId, { zoneId, x: 330, y: 330 });
        await board.items.create({ kind: 'sticky', zoneId, x: 30, y: 40, width: 200, height: 170, data: { text: 'ask reviewer to check the flaky retry test before merge!', color: '#fff3a3' } });
        await board.items.create({
          kind: 'agent-note',
          zoneId,
          x: 270,
          y: 40,
          width: 272,
          // Given a line budget, and as tall as the daemon makes it for those lines: its text fades into a chip that counts the lines past it.
          height: budgetedHeight,
          data: { text: budgetedText, agent, about: sessionId, writtenAt, editedByUser: true, lines: 3 },
        });
        await board.items.create({
          kind: 'agent-note',
          zoneId,
          x: 580,
          y: 40,
          width: 272,
          height: 200,
          // Sized by the user, shorter than its text: it scrolls inside the card and says there is more.
          data: {
            text: '**3 risks, 1 gap**\n\n1. Orders writes Postgres, then the queue: use an *outbox*.\n2. Cache tokens at the gateway.\n3. Retries on the payment call are not idempotent.\n4. Sessions are never revoked.\n5. Logs carry the card number.\n\n**Gap:** no load test for the checkout path.',
            agent,
            writtenAt,
            editedByUser: false,
            asked: "What's risky here?",
            userSized: true,
          },
        });
        // No known author: its first line reads just Note.
        await board.items.create({
          kind: 'agent-note',
          zoneId,
          x: 30,
          y: 240,
          width: 240,
          height: 100,
          data: { text: 'Nobody signed this one.', agent: { sessionId: '', name: '', harness: 'claude', role: null }, writtenAt, editedByUser: false },
        });
      },
      { zoneId: zone!.id, sessionId: lead!.sessionId, budgetedText: BUDGETED_TEXT, budgetedHeight: agentNoteSize(BUDGETED_TEXT, 272, MIN_AGENT_NOTE_SIZE.height, 3).height },
    );
    await expect(window.getByTestId('agent-note')).toHaveCount(3);
    // The zone grows round its moved crew and the notes take their size after they mount: fit the view to the board they
    // settle at, not to one still on its way (the other shots wait for this too).
    await nodesStill(window);
    await window.getByRole('button', { name: /^Fit view/ }).click();
    await viewSettled(window);
    await nodesStill(window);
    await pinRandomText(window);
    const restorePointer = await ignorePointer(window);
    await settle(window);
    await expect.soft(window.locator('.board')).toHaveScreenshot(`${shot}.png`, SHOT);
    await restorePointer();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A glance tile's foot shows its age whole, with every shown chip ending before it. */
export async function expectAgeWhole(tile: Locator): Promise<void> {
  const foot = await tile.getByTestId('tile-times').evaluate((times) => {
    const age = times.querySelector('.glance-age')!.getBoundingClientRect();
    const box = times.getBoundingClientRect();
    const corner = times.parentElement!;
    const others = [...corner.parentElement!.children].filter((each) => each !== corner && getComputedStyle(each).display !== 'none');
    return { whole: age.width > 0 && age.left >= box.left - 0.5 && age.right <= box.right + 0.5, clear: others.every((each) => each.getBoundingClientRect().right <= age.left + 0.5) };
  });
  expect(foot).toEqual({ whole: true, clear: true });
}

/** On hover, a glance tile's Expand and More sit in its name's row, after the name and, on a reviewer's tile, after its mark. */
export async function expectControlsClear(tile: Locator): Promise<void> {
  const [name, controls] = await Promise.all([tile.locator('.glance-tile-name').boundingBox(), tile.getByTestId('tile-controls').boundingBox()]);
  expect(name!.x + name!.width).toBeLessThanOrEqual(controls!.x + 0.5);
  for (const mark of await tile.getByTestId('tile-reviewer-mark').all()) {
    await expect(mark).toBeVisible();
    const box = await mark.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(controls!.x + 0.5);
  }
}
