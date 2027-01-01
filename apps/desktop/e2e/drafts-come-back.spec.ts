import { expect, type ElectronApplication, type Page } from '@playwright/test';
import type { Agent } from '@agent-board/daemon/protocol';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clickPopOut, launch, minimiseWindow, sessionWindow, setClickOpens, spawnAgent, tile, windowKey } from './agent-helpers.ts';
import { tokenOf, withDaemon } from './board-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';
import { putDocsOnBoard, showTileParts } from './settings-helpers.ts';
import { clickClosing } from './windows.ts';

// Whatever takes a session window's place, the text typed in its Document or Plan tab and not saved is there again, in
// Edit, when the tab next shows.

const MINE = '# Release 1.4 plan\n\nMine, not saved.\n';

const tileOf = (window: Page, agent: Agent) => tile(window).and(window.locator(`[data-session-id="${agent.sessionId}"]`));
const source = (page: Page) => page.getByLabel('Markdown of Release 1.4 plan');

async function spawn(page: Page, prompt: string): Promise<Agent> {
  const before = await page.evaluate(() => window.agentBoard.agents.list());
  await spawnAgent(page, 'monorepo', prompt);
  const after = await page.evaluate(() => window.agentBoard.agents.list());
  return after.find((agent) => !before.some((known) => known.sessionId === agent.sessionId))!;
}

/** The app with two agents in one zone, each of which has shown a document. */
async function withApp(body: (window: Page, app: ElectronApplication, writer: Agent, other: Agent, dataDir: string) => Promise<void>): Promise<void> {
  const setup = scratch('ask-plan');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...setup.env, FAKE_HARNESS_PRINT_IDENTITY: '1' });
  try {
    await showTileParts(window, ['chips']);
    await pickFolderNext(app, setup.repo);
    await browseForZone(window);
    const writer = await spawn(window, 'Doc: plan.md');
    const other = await spawn(window, 'Doc: other.md');
    await expect(tileOf(window, writer).getByTestId('tile-docs')).toHaveText('1 doc');
    await body(window, app, writer, other, dataDir);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(setup.dir, { recursive: true, force: true });
  }
}

async function edit(window: Page, agent: Agent): Promise<void> {
  if ((await sessionWindow(window).count()) === 0) await tileOf(window, agent).getByTestId('tile-docs').click();
  await sessionWindow(window).getByTestId('document-view').getByRole('button', { name: 'Edit' }).click();
  await source(window).fill(MINE);
}

/** Opens the agent from ⌘K: in a session window with ↵, which switches it; on the board with ⇧↵, as ↵ there shows its tile. */
async function jumpTo(window: Page, agent: Agent, key: 'Enter' | 'Shift+Enter' = 'Enter'): Promise<void> {
  await window.keyboard.press(windowKey('k'));
  const switcher = window.getByRole('dialog', { name: 'Jump to a session, zone or setting' });
  await switcher.getByRole('combobox').fill(agent.name);
  const row = switcher.getByTestId('spotlight-row').first();
  await expect(row).toContainText(agent.name);
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await window.keyboard.press(key);
}
const shows = (window: Page, agent: Agent) => expect(sessionWindow(window)).toHaveAttribute('data-session-id', agent.sessionId);

test('a document’s unsaved draft is back after the dock, ⌘K, ‹ ›, the Window menu, a switch of board and a pop-up', async () => {
  await withApp(async (window, app, writer, other, dataDir) => {
    const dock = (agent: Agent) => window.getByTestId('dock-item').and(window.locator(`[data-session-id="${agent.sessionId}"]`)).locator('.session-dock-open');
    // The other agent waits in the dock, for the dock and the Window menu to bring forward.
    await tileOf(window, other).getByTestId('tile-docs').click();
    await minimiseWindow(window);
    await edit(window, writer);

    const back = async (how: string) => {
      await shows(window, writer);
      // Each way is judged by itself: one that loses the draft is reported, and the next starts from a new one.
      await expect.soft(source(window), `after ${how}`).toHaveValue(MINE);
      if ((await source(window).count()) === 0) await edit(window, writer);
    };

    await test.step('the dock', async () => {
      await dock(other).click();
      await shows(window, other);
      await dock(writer).click();
      await back('the dock');
    });
    await test.step('⌘K', async () => {
      await jumpTo(window, other);
      await shows(window, other);
      await jumpTo(window, writer);
      await back('⌘K');
    });
    await test.step('‹ ›', async () => {
      await sessionWindow(window).getByRole('button', { name: 'Next session' }).click();
      await shows(window, other);
      await sessionWindow(window).getByRole('button', { name: 'Previous session' }).click();
      await back('‹ ›');
    });
    await test.step('the Window menu', async () => {
      // Shown from the dock, the other one leaves the writer in it; the menu lists what is there.
      const pick = (name: string) =>
        app.evaluate(({ Menu }, name) => {
          const items = Menu.getApplicationMenu()!.items.find((item) => item.label === 'Window')!.submenu!.items;
          const item = items.slice(items.findIndex((each) => each.label === 'Minimised') + 1).find((each) => each.label.includes(name));
          item?.click();
          return item !== undefined;
        }, name);
      if ((await dock(other).count()) === 0) {
        await jumpTo(window, other);
        await shows(window, other);
        await minimiseWindow(window);
        await jumpTo(window, writer, 'Shift+Enter');
        await back('⌘K');
      }
      await expect.poll(() => pick(other.name)).toBe(true);
      await shows(window, other);
      await expect.poll(() => pick(writer.name)).toBe(true);
      await back('the Window menu');
    });
    await test.step('a switch of board', async () => {
      const side = await window.evaluate(() => globalThis.window.agentBoard.boards.create({ name: 'Side' }));
      const switchTo = async (name: string) => {
        await window.keyboard.press(windowKey('k'));
        const switcher = window.getByRole('dialog', { name: 'Jump to a session, zone or setting' });
        await switcher.getByRole('combobox').fill(name);
        await switcher.locator('[data-testid="spotlight-row"][data-kind="board"]').filter({ hasText: name }).click();
        await expect(window.getByTestId('board-menu').getByRole('button', { name: `Board: ${name}` })).toBeVisible();
      };
      await switchTo(side.name);
      await expect(sessionWindow(window)).toHaveCount(0);
      await switchTo('My board');
      await dock(writer).click();
      await back('a switch of board');
    });
    await test.step('a pop-up', async () => {
      // A notification's click opens the agent's pop-up, which takes the place of its window.
      await setClickOpens(window, 'Pop-up');
      await shows(window, writer);
      await withDaemon(dataDir, async (client) => client.call('board.needsYou', { token: await tokenOf(client, writer.sessionId), reason: 'The plan is ready.' }));
      const click = () =>
        app.evaluate((_electron, id) => {
          const raised = (globalThis.agentBoardNotifications ?? []).find((each) => each.sessionId === id);
          raised?.click();
          return raised !== undefined;
        }, writer.sessionId);
      await expect.poll(click).toBe(true);
      const popup = window.getByTestId('agent-popup');
      await expect(popup).toBeVisible();
      await expect(sessionWindow(window)).toHaveCount(0);
      await popup.getByRole('tab', { name: /plan\.md/ }).click();
      await expect(popup.getByLabel('Markdown of Release 1.4 plan'), 'after a pop-up').toHaveValue(MINE);
    });
  });
});

test('a draft goes with its window as it pops out and comes back, says when the agent wrote the file meanwhile, and goes once cancelled', async () => {
  await withApp(async (window, app, writer, other) => {
    await edit(window, writer);
    const [popped] = await Promise.all([app.waitForEvent('window'), clickPopOut(sessionWindow(window))]);
    await expect(source(popped)).toHaveValue(MINE);
    await source(popped).fill(`${MINE}\nMore.\n`);
    await clickClosing(popped, popped.getByRole('button', { name: 'Back to board' }));
    await expect(source(window)).toHaveValue(`${MINE}\nMore.\n`);

    // Away while the agent writes the file: the draft is back, beside the choice of theirs or yours.
    await jumpTo(window, other);
    await shows(window, other);
    const { worktree } = await window.evaluate((id) => globalThis.window.agentBoard.agents.list().then((all) => all.find((agent) => agent.sessionId === id)!), writer.sessionId);
    writeFileSync(join(worktree, 'plan.md'), '# Release 1.4 plan\n\nTheirs.\n');
    await jumpTo(window, writer);
    await expect(source(window)).toHaveValue(`${MINE}\nMore.\n`);
    await expect(sessionWindow(window).getByTestId('doc-rewritten')).toBeVisible();

    await sessionWindow(window).getByRole('button', { name: 'Cancel' }).click();
    await expect(sessionWindow(window).getByTestId('doc-body')).toContainText('Theirs.');
  });
});

test('a plan’s unsaved draft is back after ⌘K, and holds the decision on its card while its window is away', async () => {
  await withApp(async (window, _app, _writer, other) => {
    await putDocsOnBoard(window);
    const planner = await spawn(window, 'Plan doc on the board: docs/migration.md');
    const card = window.getByTestId('plan-card');
    const review = window.getByTestId('plan-card-review');
    const mine = '# Zone id migration\n\n## Steps\n\n- Mine, not saved\n';
    const plan = window.getByLabel('Markdown of Zone id migration');
    await expect(card.getByTestId('plan-card-stamp')).toHaveText('waiting on you');
    await card.getByTestId('plan-card-review-button').click();
    await review.getByRole('button', { name: /Edit in the Plan tab/ }).click();
    await sessionWindow(window).getByTestId('plan-view').getByRole('button', { name: 'Edit' }).click();
    await plan.fill(mine);

    await jumpTo(window, other);
    await shows(window, other);
    await jumpTo(window, planner);
    await expect(plan).toHaveValue(mine);

    await jumpTo(window, other);
    await shows(window, other);
    await minimiseWindow(window);
    await card.getByTestId('plan-card-review-button').click();
    await expect(review.getByTestId('plan-held')).toBeVisible();
    await expect(review.getByRole('button', { name: `Approve plan v1 for ${planner.name}` })).toBeDisabled();
  });
});
