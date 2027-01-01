import { expect } from '@playwright/test';
import { rmSync } from 'node:fs';
import { agents, launch, listFinishedTurns, spawnAgent, tile, TURN_MS, windowKey, zones } from '../agent-helpers.ts';
import { test, pickFolderNext, removeDataDir, tempDataDir, browseForZone } from '../launch.ts';
import { RENDER_ARGS, RENDER_ENV, VIEWPORT, ignorePointer, pinFonts, pinNow, pinRandomText, settle } from '../render.ts';
import { scratch } from '../scratch.ts';
import { centreOf, drag, settledBox } from '../board-helpers.ts';
import { putDocsOnBoard, settingsSection } from '../settings-helpers.ts';
import { SHOT, needsBaselines, openSettingsForShot, viewSettled, coloursSettled, THEMES, shootAtRest } from './shared.ts';

test.use({ viewport: null });

/**
 * A shape's style bar where the theme paints some slots alike: Latte folds Blue into Accent, Dracula folds more, each
 * folded swatch with its dashed ring.
 */
for (const { theme, scheme } of [
  { theme: 'catppuccin-latte', scheme: 'light' },
  { theme: 'dracula', scheme: 'dark' },
] as const) {
  test(`the shape style bar shows each distinct colour once, ${theme}`, async () => {
    needsBaselines(`shape-bar-${theme}`);
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, { ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme }, RENDER_ARGS);
    await listFinishedTurns(window);
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: scheme });
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(window);
      const pane = (await window.locator('.react-flow__pane').boundingBox())!;
      await window.mouse.click(pane.x + pane.width - 20, pane.y + pane.height / 2);
      await window.keyboard.press('s');
      await drag(window, { x: pane.x + 300, y: pane.y + 400 }, { x: pane.x + 500, y: pane.y + 510 });
      await window.getByTestId('shape').click();
      const bar = window.getByRole('toolbar', { name: 'Shape style' });
      await expect(bar).toBeVisible();
      await shootAtRest(window, bar, `shape-bar-${theme}.png`);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

for (const { theme, suffix } of THEMES) {
  test(`the text style bar with its font size control, ${theme}`, async () => {
    needsBaselines(`text-style-bar${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launch(
      dataDir,
      { ...RENDER_ENV, ...(theme === 'dark' ? { AGENT_BOARD_APPEARANCE: 'dark' } : {}), SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' },
      RENDER_ARGS,
    );
    await listFinishedTurns(window);
    try {
      await window.setViewportSize(VIEWPORT);
      if (theme === 'dark') await window.emulateMedia({ colorScheme: 'dark' });
      await pinFonts(window);
      await window.evaluate(async () => {
        await globalThis.window.agentBoard.items.create({
          kind: 'text',
          zoneId: null,
          x: 0,
          y: 0,
          width: 300,
          height: 60,
          data: { text: 'Launch week', size: 'h1', fontSize: 32, bold: true, italic: false, align: 'left', color: '#2b2a27', wrap: true },
        });
      });
      await window.getByRole('button', { name: /^Fit view/ }).click();
      await viewSettled(window);
      await window.getByTestId('text-item').click();
      const bar = window.getByRole('toolbar', { name: 'Text style' });
      await expect(bar).toBeVisible();
      await pinRandomText(window);
      await shootAtRest(window, bar, `text-style-bar${suffix}.png`);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

for (const { theme, suffix } of THEMES) {
  test(`Ask Claude about a selection: the popover beside it, then the answer with a suggested edit as a ghost, ${theme}`, async () => {
    needsBaselines(`ask-claude-popover${suffix}`, `ask-claude-answer${suffix}`);
    const { dir, repo, env } = scratch('waiting');
    const dataDir = tempDataDir();
    const { app, window } = await launch(
      dataDir,
      { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' },
      RENDER_ARGS,
    );
    await listFinishedTurns(window);
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(window);
      await pinNow(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await spawnAgent(window, 'monorepo', 'Checkout review');
      await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
      const [architect] = await agents(window);
      const [zone] = await zones(window);
      await window.evaluate(
        async ({ zoneId, sessionId }) => {
          const board = globalThis.window.agentBoard;
          const shape = (kind: string, text: string, x: number, y: number) =>
            board.items.create({
              kind: 'shape',
              zoneId,
              x,
              y,
              width: 120,
              height: 70,
              data: { shape: kind, fill: null, stroke: '#2b2a27', strokeWidth: 2, dashed: false, text, textSize: 'body', bold: false, textColor: '#2b2a27' },
            });
          const gateway = await shape('rounded', 'API gateway', 30, 80);
          const orders = await shape('service', 'Orders service', 210, 80);
          const postgres = await shape('database', 'Postgres', 390, 70);
          for (const [from, to] of [
            [gateway, orders],
            [orders, postgres],
          ] as const) {
            await board.connectors.create({ from: { type: 'item', id: from.id, side: 'right' }, to: { type: 'item', id: to.id, side: 'left' } });
          }
          await board.agents.move(sessionId, { zoneId, x: 560, y: 330 });
          const answer = await board.items.create({
            kind: 'agent-note',
            zoneId,
            x: 560,
            y: 40,
            width: 272,
            height: 230,
            data: {
              text: '**1 risk, 1 gap**\n\n1. Orders writes Postgres, then the queue: one can fail. Use an *outbox*.\n2. Gap: who reads `order-events`?',
              agent: { sessionId, name: 'Checkout review', harness: 'claude', role: 'architect' },
              // A time of its own, in the render's UTC, so the shot doesn't change with the clock.
              writtenAt: '2026-10-15T14:02:00.000Z',
              editedByUser: false,
              asked: "What's risky here?",
              suggestions: [
                {
                  id: '1',
                  title: 'Outbox',
                  shapes: [{ key: 's1', shape: 'database', text: 'outbox', x: 0, y: 0, width: 90, height: 70 }],
                  arrows: [{ from: { object: { type: 'item', id: orders.id } }, to: { shape: 's1' }, label: '' }],
                },
              ],
            },
          });
          // Joined to the selection's rightmost object, as the daemon joins an answer.
          await board.connectors.create({ from: { type: 'item', id: postgres.id, side: 'right' }, to: { type: 'item', id: answer.id, side: 'left' } });
          // The ghost goes under the orders service, on the board.
          const placed = (await board.zones.list()).find((each) => each.id === zoneId)!;
          const [note] = (await board.items.list()).filter((item) => item.kind === 'agent-note');
          const data = note!.data as { suggestions: { shapes: { x: number; y: number }[] }[] };
          data.suggestions[0]!.shapes[0]!.x = placed.x + 225;
          data.suggestions[0]!.shapes[0]!.y = placed.y + 230;
          await board.items.update({ id: note!.id, data });
        },
        { zoneId: zone!.id, sessionId: architect!.sessionId },
      );
      await expect(window.getByTestId('suggestion-ghost')).toHaveCount(1);
      await window.getByRole('button', { name: /^Fit view/ }).click();
      await viewSettled(window);
      await pinRandomText(window);
      const restorePointer = await ignorePointer(window);
      await settle(window);
      await coloursSettled(window, '.agent-note-bubble, [data-testid="agent-tile"]');
      await expect.soft(window.locator('.board')).toHaveScreenshot(`ask-claude-answer${suffix}.png`, SHOT);
      await restorePointer();

      // The three shapes selected, and the popover open from the button beside their label (CM).
      const shapes = window.getByTestId('shape');
      await shapes.nth(0).click();
      await shapes.nth(1).click({ modifiers: ['Shift'] });
      await shapes.nth(2).click({ modifiers: ['Shift'] });
      await window.getByRole('button', { name: /Ask Claude…/ }).click();
      await expect(window.getByRole('dialog', { name: 'Ask Claude' })).toBeVisible();
      await shootAtRest(window, window.locator('.board'), `ask-claude-popover${suffix}.png`);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`agent notes beside a sticky, one about its agent: the document card, then the terminal card, ${theme}`, async () => {
    needsBaselines(`agent-notes${suffix}`, `agent-notes-terminal${suffix}`);
    const { dir, repo, env } = scratch('waiting');
    const dataDir = tempDataDir();
    const { app, window } = await launch(
      dataDir,
      { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' },
      RENDER_ARGS,
    );
    await listFinishedTurns(window);
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(window);
      await pinNow(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await spawnAgent(window, 'monorepo', 'Master Orchestrator');
      await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
      const [lead] = await agents(window);
      const [zone] = await zones(window);
      await window.evaluate(
        async ({ zoneId, sessionId, below }) => {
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
            height: 200,
            data: { text: '**ENG-199 · round 2 of 3**\n\n- Implementer: fixing findings, `2 of 3` done\n- Reviewer: idle until `R2` arrives\n- Then the gate, and I merge **#185**', agent, about: sessionId, writtenAt, editedByUser: true },
          });
          await board.items.create({
            kind: 'agent-note',
            zoneId,
            x: 580,
            y: 40,
            width: 272,
            // Made too short for its text: it grows to show it all.
            height: 120,
            data: {
              text: '**3 risks, 1 gap**\n\n1. Orders writes Postgres, then the queue: use an *outbox*.\n2. Cache tokens at the gateway.\n3. Retries on the payment call are not idempotent.\n\n**Gap:** no load test for the checkout path.',
              agent,
              writtenAt,
              editedByUser: false,
              asked: "What's risky here?",
            },
          });
          // A note in another zone, given a line budget: its text fades into a chip that counts the lines past it; and a
          // short note outside every zone, from an agent of the other harness.
          const yellow = await board.zones.addUnbound({ name: 'Docs', color: '#fcc419', x: below.x, y: below.y, width: 560, height: 200 });
          const budgeted = {
            text: '**Docs pass** is waiting on the API names.\n\n- `board.items` and `board.zones` are named\n- `board.agents` is next\n- then the guide, page by page',
            agent,
            writtenAt,
            editedByUser: false,
            lines: 2,
          };
          await board.items.create({ kind: 'agent-note', zoneId: yellow.id, x: 30, y: 20, width: 272, height: 100, data: budgeted });
          const short = { text: '**Docs pass** is waiting on the API names.', agent: { ...agent, sessionId: '', name: 'Docs writer', harness: 'codex', role: null }, writtenAt, editedByUser: false };
          await board.items.create({ kind: 'agent-note', zoneId: null, x: below.x + 600, y: below.y + 20, width: 272, height: 100, data: short });
        },
        { zoneId: zone!.id, sessionId: lead!.sessionId, below: { x: zone!.x, y: zone!.y + zone!.height + 56 } },
      );
      await expect(window.getByTestId('agent-note')).toHaveCount(4);
      await window.getByRole('button', { name: /^Fit view/ }).click();
      await viewSettled(window);
      await pinRandomText(window);
      await shootAtRest(window, window.locator('.board'), `agent-notes${suffix}.png`);

      // The terminal card, every note at once, picked in the Settings window.
      const settings = await openSettingsForShot(window, 'board.notes');
      await settingsSection(settings, 'Agent notes').getByRole('button', { name: 'Terminal' }).click();
      // A click on bare board leaves nothing selected, as in the document card's shot.
      await window.mouse.click(VIEWPORT.width - 120, VIEWPORT.height / 2);
      await expect(window.getByTestId('agent-note').first()).toHaveAttribute('data-look', 'terminal');
      await shootAtRest(window, window.locator('.board'), `agent-notes-terminal${suffix}.png`);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`a question asked on the board: a steps card beside the asking agent's tile, ${theme}`, async () => {
    needsBaselines(`ask-on-board${suffix}`);
    const { dir, repo, env } = scratch('ask-plan');
    const dataDir = tempDataDir();
    const { app, window } = await launch(
      dataDir,
      { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' },
      RENDER_ARGS,
    );
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await spawnAgent(window, 'monorepo', 'Ask on the board: Which database should I use for the job cache? | SQLite | Postgres');
      await expect(window.getByTestId('steps-card')).toBeVisible({ timeout: TURN_MS });
      await window.getByRole('button', { name: /^Fit view/ }).click();
      await viewSettled(window);
      await pinRandomText(window);
      await shootAtRest(window, window.locator('.board'), `ask-on-board${suffix}.png`);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`a plan shown on the board: its card beside the waiting agent, and Review plan's decision beside it, ${theme}`, async () => {
    needsBaselines(`plan-card${suffix}`, `plan-card-review${suffix}`);
    const { dir, repo, env } = scratch('ask-plan');
    const dataDir = tempDataDir();
    const { app, window } = await launch(
      dataDir,
      { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' },
      RENDER_ARGS,
    );
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await putDocsOnBoard(window);
      await spawnAgent(window, 'monorepo', 'Plan doc on the board: docs/migration.md');
      const card = window.getByTestId('plan-card');
      await expect(card.getByTestId('plan-card-stamp')).toHaveText('waiting on you', { timeout: TURN_MS });
      await window.getByRole('button', { name: /^Fit view/ }).click();
      await viewSettled(window);
      await pinRandomText(window);
      await shootAtRest(window, window.locator('.board'), `plan-card${suffix}.png`);

      await card.getByTestId('plan-card-review-button').click();
      await expect(window.getByTestId('plan-card-review')).toBeVisible();
      await shootAtRest(window, window.locator('body'), `plan-card-review${suffix}.png`);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`the Plan tab of a plan with two versions: the newest picked, the one before it not, ${theme}`, async () => {
    needsBaselines(`plan-tab${suffix}`);
    const { dir, repo, env } = scratch('ask-plan');
    const dataDir = tempDataDir();
    const { app, window } = await launch(
      dataDir,
      { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' },
      RENDER_ARGS,
    );
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await spawnAgent(window, 'monorepo', 'Plan: Cache product pages in Redis');
      await window.getByTestId('inbox-count').dispatchEvent('click');
      await window.getByTestId('inbox-item').getByRole('button', { name: /^Show .+'s plan$/ }).click({ timeout: TURN_MS });
      const plan = window.getByTestId('session-window').getByTestId('plan-view');
      await plan.getByLabel(/^Comments on plan v1/).fill('Also bust on the nightly stock import');
      await plan.getByRole('button', { name: /^Request changes to plan v1/ }).click();
      await expect(plan.getByTestId('plan-version')).toHaveCount(2, { timeout: TURN_MS });
      await expect(plan.getByTestId('plan-version').first()).toHaveAttribute('aria-current', 'true');
      await expect(plan.getByTestId('plan-body')).toContainText('Also bust on the nightly stock import');
      await pinRandomText(window);
      const restorePointer = await ignorePointer(window);
      await settle(window);
      // A version's time is the clock's when it was presented.
      await expect.soft(window.locator('body')).toHaveScreenshot(`plan-tab${suffix}.png`, { ...SHOT, mask: [plan.locator('.review-round-when')] });
      await restorePointer();
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`a document an agent shows: its card beside the tile, open and as a slim bar, and its Document tab, read, searched with ⌘F and in Edit, ${theme}`, async () => {
    needsBaselines(`doc-card${suffix}`, `doc-card-bar${suffix}`, `doc-tab${suffix}`, `doc-tab-find${suffix}`, `doc-tab-edit${suffix}`);
    const { dir, repo, env } = scratch('ask-plan');
    const dataDir = tempDataDir();
    const { app, window } = await launch(
      dataDir,
      { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' },
      RENDER_ARGS,
    );
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await putDocsOnBoard(window);
      await spawnAgent(window, 'monorepo', 'Doc on the board: docs/release-plan.md');
      const card = window.getByTestId('doc-card');
      await expect(card.getByTestId('doc-card-preview')).toContainText('Merge the flake fix first', { timeout: TURN_MS });
      await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
      await window.getByRole('button', { name: /^Fit view/ }).click();
      await viewSettled(window);
      await pinRandomText(window);
      await shootAtRest(window, window.locator('.board'), `doc-card${suffix}.png`);

      await card.click();
      await window.getByRole('button', { name: 'Collapse to a bar' }).click();
      await expect(card).toHaveAttribute('data-collapsed', 'true');
      // Nothing selected: a click on bare board below the zone.
      await window.mouse.click(VIEWPORT.width / 2, VIEWPORT.height - 90);
      await shootAtRest(window, window.locator('.board'), `doc-card-bar${suffix}.png`);

      await card.dispatchEvent('dblclick');
      const doc = window.getByTestId('session-window').getByTestId('document-view');
      await expect(doc.getByTestId('doc-body')).toContainText('Merge the flake fix first');
      await pinRandomText(window);
      // Its line under the title names a time and a temporary folder.
      const meta = { ...SHOT, mask: [doc.getByTestId('doc-meta')] };
      let restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(`doc-tab${suffix}.png`, meta);
      await restorePointer();

      // ⌘F: every match tinted and underlined, the one it is on filled.
      // The document takes the keyboard first: ⌘F is for the tab with the keyboard or the pointer.
      await doc.getByTestId('doc-body').focus();
      await window.keyboard.press(windowKey('f'));
      await window.getByTestId('find-field').fill('the');
      await expect(window.getByTestId('find-count')).toHaveText(/^1 of ([2-9]|\d\d)$/);
      restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(`doc-tab-find${suffix}.png`, meta);
      await restorePointer();
      await window.getByTestId('find-field').press('Escape');

      await doc.getByRole('button', { name: 'Edit' }).click();
      await doc.getByLabel('Markdown of Release 1.4 plan').fill('# Release 1.4 plan\n\n## Order\nHold the pin bump to 1.5, then merge the [flake fix](https://example.com/fix).\n\n## Findings\n\n1. [minor] A typo in the notes.\n');
      await doc.getByLabel('Markdown of Release 1.4 plan').evaluate((field) => (field as HTMLTextAreaElement).blur());
      restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(`doc-tab-edit${suffix}.png`, meta);
      await restorePointer();
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`a document card dragged taller by its corner shows more of its page, ${theme}`, async () => {
    needsBaselines(`doc-card-resized${suffix}`);
    const { dir, repo, env } = scratch('ask-plan');
    const dataDir = tempDataDir();
    const { app, window } = await launch(
      dataDir,
      { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' },
      RENDER_ARGS,
    );
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await putDocsOnBoard(window);
      await spawnAgent(window, 'monorepo', 'Doc on the board: docs/long-plan.md');
      const card = window.getByTestId('doc-card');
      const preview = card.getByTestId('doc-card-preview');
      await expect(preview).toContainText('Step 14', { timeout: TURN_MS });
      await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
      await window.getByRole('button', { name: /^Fit view/ }).click();
      await viewSettled(window);
      const shownLines = () =>
        preview.evaluate((body) => {
          const end = body.getBoundingClientRect().bottom;
          return [...body.querySelectorAll('li')].filter((line) => line.getBoundingClientRect().bottom <= end).length;
        });
      const before = await shownLines();

      await card.click();
      const corner = centreOf(await settledBox(window.locator('.react-flow__resize-control.handle.bottom.right')));
      await drag(window, corner, { x: corner.x + 60, y: corner.y + 90 });
      await expect.poll(shownLines).toBeGreaterThan(before);
      // Nothing selected: a click on bare board below the zone.
      await window.mouse.click(VIEWPORT.width / 2, VIEWPORT.height - 40);
      await pinRandomText(window);
      await shootAtRest(window, window.locator('.board'), `doc-card-resized${suffix}.png`);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
