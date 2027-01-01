import { expect, type ElectronApplication, type Page } from '@playwright/test';
import type { Agent } from '@agent-board/daemon/protocol';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clickPopOut, latestAgent, openNeedsYou, pressAgain, screen, sessionWindow, spawnNew, tile, windowKey, withApp } from './agent-helpers.ts';
import { OWN_TAB, test } from './launch.ts';
import { serveWebPages } from './web-server.ts';
import { putDocsOnBoard, showTileParts } from './settings-helpers.ts';

// An agent asks the user and presents plans through the board MCP, and the user answers from the inbox and
// the Plan tab. The fake claude's `ask-plan` scenario does the asking; nothing here answers for the user.

const item = (window: Page, agent: Agent) => window.locator(`[data-testid="inbox-item"][data-session-id="${agent.sessionId}"]`);
const agentTile = (window: Page, agent: Agent) => tile(window).and(window.locator(`[data-session-id="${agent.sessionId}"]`));
const planView = (window: Page) => sessionWindow(window).getByTestId('plan-view');

/** Opens the inbox if it is closed: from the Needs-you pill, or, given the app, from the menu bar, as the pill fades while a window is open. */
async function openInbox(window: Page, app?: ElectronApplication): Promise<void> {
  if (!(await window.getByTestId('needs-you-inbox').isVisible())) await (app === undefined ? window.getByTestId('inbox-count').click() : openNeedsYou(app));
  await expect(window.getByTestId('needs-you-inbox')).toBeVisible();
}

const notifications = (app: ElectronApplication) => app.evaluate(() => (globalThis.agentBoardNotifications ?? []).map(({ title, body }) => ({ title, body })));

/** Runs `body` on a fresh repo zone of `ask-plan` agents whose tiles draw their chips and state pill. */
const withPlans = (body: (window: Page, app: ElectronApplication) => Promise<void>) => withApp(body, { before: (window) => showTileParts(window, ['chips', 'statePill']) });

test('a question an agent asks waits in the inbox, a button per option, and the one the user clicks is its answer', async () => {
  await withPlans(async (window, app) => {
    const agent = await spawnNew(window, 'Ask: Which cache should the product pages use? | Redis | In-memory LRU | CDN only');

    // The tile keeps its orange border, shows the question and its options, and says it asks you.
    await expect(agentTile(window, agent)).toHaveAttribute('data-state', 'waiting');
    await expect(agentTile(window, agent).getByTestId('tile-ask')).toHaveText('Which cache should the product pages use?\nRedis · In-memory LRU · CDN only');
    await expect(agentTile(window, agent).getByText('asks you')).toBeVisible();
    await expect.poll(() => notifications(app)).toContainEqual({ title: `${agent.name} asks you`, body: 'Which cache should the product pages use? (Redis · In-memory LRU · CDN only)' });

    await openInbox(window);
    const card = item(window, agent).getByTestId('inbox-ask');
    await expect(card).toContainText('Which cache should the product pages use?');
    await expect(card).toContainText(/Waits \d+ more minutes, then carries on without an answer/);
    await expect(card.getByLabel(`Reply to ${agent.name}`)).toHaveAttribute('placeholder', 'Or reply in your own words…');
    await card.getByRole('button', { name: 'In-memory LRU', exact: true }).click();

    await expect(item(window, agent)).toHaveCount(0);
    await agentTile(window, agent).dispatchEvent('dblclick');
    await expect(screen(window)).toContainText('The user answered: In-memory LRU');
  });
});

test('a double press on an answer in the inbox leaves the question that moves up under it unanswered', async () => {
  await withPlans(async (window) => {
    await spawnNew(window, 'Ask only: Which cache? | Redis | CDN only');
    await spawnNew(window, 'Ask only: Which store? | Redis | CDN only');
    await openInbox(window);
    const asks = window.getByTestId('inbox-ask');
    await expect(asks).toHaveCount(2);
    const redis = asks.first().getByRole('button', { name: 'Redis', exact: true });
    const at = (await redis.boundingBox())!;
    await redis.click();
    await expect(asks).toHaveCount(1);
    // The other question's answer is where the pressed one was.
    expect((await redis.boundingBox())!.y).toBeCloseTo(at.y, 0);
    await pressAgain(window);
    await expect(asks).toHaveCount(1);
    await redis.click();
    await expect(asks).toHaveCount(0);
  });
});

test('a question answered in the user’s own words, and one skipped, each reach the agent as they were', async () => {
  await withPlans(async (window) => {
    const words = await spawnNew(window, 'Ask in words: What should the banner say?');
    await openInbox(window);
    const card = item(window, words).getByTestId('inbox-ask');
    await card.getByLabel(`Reply to ${words.name}`).fill('Free shipping over £50');
    await card.getByRole('button', { name: `Send to ${words.name}` }).click();
    await expect(item(window, words)).toHaveCount(0);

    const skipped = await spawnNew(window, 'Ask only: Which cache? | Redis | CDN only');
    await openInbox(window);
    const only = item(window, skipped).getByTestId('inbox-ask');
    // Only its options: no reply field.
    await expect(only.getByRole('button', { name: 'Redis', exact: true })).toBeVisible();
    await expect(only.getByLabel(`Reply to ${skipped.name}`)).toHaveCount(0);
    await only.getByRole('button', { name: `Skip ${skipped.name}'s question` }).click();
    await expect(item(window, skipped)).toHaveCount(0);

    await agentTile(window, words).dispatchEvent('dblclick');
    await expect(screen(window)).toContainText('The user answered: Free shipping over £50');
    await window.keyboard.press('Escape');
    await agentTile(window, skipped).dispatchEvent('dblclick');
    await expect(screen(window)).toContainText('The user skipped the question');
  });
});

test('a question asked on the board is put there as a steps card the agent waits on, answered and sent from the card', async () => {
  await withPlans(async (window) => {
    const agent = await spawnNew(window, 'Ask on the board: Which cache should the product pages use? | Redis | CDN only');
    const card = window.getByTestId('steps-card');
    await expect(card).toContainText('Which cache should the product pages use?');
    // The tile points at its card, with no chip of its own; the inbox says where it is answered.
    await expect(agentTile(window, agent).getByTestId('tile-ask')).toHaveText('Asking you on a steps card');
    await expect(agentTile(window, agent).getByTestId('ask-chip')).toHaveCount(0);
    await openInbox(window);
    await expect(item(window, agent)).toContainText('Answer it on its steps card on the board.');
    await window.keyboard.press('Escape');

    await card.getByTestId('steps-now').getByRole('button', { name: /Answer/ }).click();
    await card.getByRole('button', { name: /CDN only/ }).click();
    await card.getByTestId('steps-send').click();
    await expect(card).toContainText('Answers sent');
    await expect(agentTile(window, agent).getByTestId('tile-ask')).toHaveCount(0);

    await agentTile(window, agent).dispatchEvent('dblclick');
    await expect(screen(window)).toContainText('The user answered: CDN only');
  });
});

test('a plan opens in a Plan tab from the inbox, changes requested there come back as v2, and the approval reaches the agent', async () => {
  await withPlans(async (window, app) => {
    const agent = await spawnNew(window, 'Plan: Cache product pages in Redis');

    await expect(agentTile(window, agent).getByTestId('tile-plan')).toHaveText('plan v1');
    await expect(agentTile(window, agent).getByText('plan to review')).toBeVisible();
    await expect.poll(() => notifications(app)).toContainEqual({ title: `${agent.name} has a plan to review`, body: 'Cache product pages in Redis · v1' });

    await openInbox(window);
    await expect(item(window, agent).getByTestId('inbox-plan')).toContainText('Cache product pages in Redis');
    await item(window, agent).getByRole('button', { name: `Show ${agent.name}'s plan` }).click();

    // Rendered as the PR tab renders Markdown: its raw HTML dropped, so its script neither runs nor shows.
    const body = planView(window).getByTestId('plan-body');
    await expect(body.getByRole('heading', { name: 'Steps' })).toBeVisible();
    await expect(body.locator('code', { hasText: 'getProduct()' })).toBeVisible();
    await expect(body).not.toContainText('document.title');
    await expect(planView(window).getByTestId('plan-version')).toHaveCount(1);

    const decision = planView(window).getByTestId('plan-decision');
    await expect(decision.getByRole('button', { name: `Request changes to plan v1 for ${agent.name}` })).toBeDisabled();
    await decision.getByLabel(`Comments on plan v1 for ${agent.name}`).fill('Also bust on the nightly stock import');
    await decision.getByRole('button', { name: `Request changes to plan v1 for ${agent.name}` }).click();

    // v2 comes back with the change in it, above v1, which is stamped with what was asked.
    await expect(planView(window).getByTestId('plan-version')).toHaveCount(2);
    await expect(body).toContainText('Also bust on the nightly stock import');
    await expect(planView(window).getByTestId('plan-version').first()).toContainText('To review');
    await planView(window).getByTestId('plan-version').last().click();
    await expect(planView(window).getByTestId('plan-decided')).toContainText('Changes requested');
    await expect(planView(window).getByTestId('plan-decided')).toContainText('Also bust on the nightly stock import');
    await expect(agentTile(window, agent).getByTestId('tile-plan')).toHaveText('plan v2');

    // Approved from the inbox this time.
    await openInbox(window, app);
    await item(window, agent).getByRole('button', { name: `Approve plan v2 for ${agent.name}` }).click();
    await expect(item(window, agent)).toHaveCount(0);
    await expect(planView(window).getByTestId('plan-version').first()).toContainText('Approved');
    await sessionWindow(window).getByRole('tab', { name: OWN_TAB }).click();
    await expect(screen(window)).toContainText('The user approved plan v2. Go ahead with it.');
  });
});

test('a double press in the Plan tab never approves the version that comes up under it', async () => {
  await withPlans(async (window) => {
    const agent = await spawnNew(window, 'Plan: Cache product pages in Redis');
    await openInbox(window);
    await item(window, agent).getByRole('button', { name: `Show ${agent.name}'s plan` }).click();
    const decision = planView(window).getByTestId('plan-decision');
    await decision.getByLabel(`Comments on plan v1 for ${agent.name}`).fill('Also bust on the nightly stock import');
    await decision.getByRole('button', { name: `Request changes to plan v1 for ${agent.name}` }).click();

    // The next press of the same run, on v2's Approve as soon as it is there.
    const approve = decision.getByRole('button', { name: `Approve plan v2 for ${agent.name}` });
    await expect(approve).toBeVisible();
    const { x, y, width, height } = (await approve.boundingBox())!;
    await window.mouse.move(x + width / 2, y + height / 2);
    await pressAgain(window);
    await expect(planView(window).getByTestId('plan-version').first()).toContainText('To review');

    await approve.click();
    await expect(planView(window).getByTestId('plan-version').first()).toContainText('Approved');
  });
});

test('a plan shown on the board is a card beside its agent, decided from Review plan, and an edit in its Plan tab is approved as the user’s version', async () => {
  await withPlans(async (window, app) => {
    await putDocsOnBoard(window);
    const agent = await spawnNew(window, 'Plan doc on the board: docs/migration.md');

    const card = window.getByTestId('plan-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Zone id migration');
    await expect(card).toContainText('migration.md');
    await expect(card.getByTestId('plan-card-stamp')).toHaveText('waiting on you');
    await expect(card.getByTestId('plan-card-meta')).toHaveText('v1');
    const told = { title: `${agent.name} has a plan to review`, body: 'Zone id migration · v1' };
    await expect.poll(() => notifications(app)).toContainEqual(told);

    // Review plan opens the inbox's decision beside the card; the text is edited only in the Plan tab.
    await card.getByTestId('plan-card-review-button').click();
    const review = window.getByTestId('plan-card-review');
    await expect(review.getByRole('button', { name: `Approve plan v1 for ${agent.name}` })).toHaveText('Approve');
    await review.getByRole('button', { name: /Edit in the Plan tab/ }).click();
    await expect(planView(window)).toBeVisible();

    await planView(window).getByRole('button', { name: 'Edit' }).click();
    const source = planView(window).getByLabel('Markdown of Zone id migration');
    await expect(source).toBeFocused();
    const decision = planView(window).getByTestId('plan-decision');
    // Edit alone holds nothing; a change not yet saved holds every decision on the plan, the inbox's too.
    await expect(decision.getByRole('button', { name: `Approve plan v1 for ${agent.name}` })).toBeEnabled();
    await source.fill('# Zone id migration\n\n## Steps\n\n- Add zone_id, nullable\n- Backfill from the board file, with a down step\n- Make it NOT NULL\n');
    await expect(planView(window).getByTestId('plan-edit-hint')).toContainText('1 change');
    await expect(decision.getByRole('button', { name: `Approve plan v1 for ${agent.name}` })).toBeDisabled();
    // An unsaved edit keeps its window: ⌘Esc goes back to the draft, not away.
    await source.press(windowKey('Escape'));
    await expect(source).toBeFocused();
    await expect(source).toHaveValue(/Backfill from the board file/);
    await openInbox(window, app);
    await expect(item(window, agent).getByTestId('plan-held')).toBeVisible();
    await expect(item(window, agent).getByRole('button', { name: `Approve plan v1 for ${agent.name}` })).toBeDisabled();
    await source.press('ControlOrMeta+s');

    // Saved as v2, the user's, which Approve now approves with their edits.
    await expect(planView(window).getByTestId('plan-version')).toHaveCount(2);
    await expect(planView(window).getByTestId('plan-version').first()).toContainText('by you');
    // The tab lands on the version just saved.
    await expect(planView(window).getByTestId('plan-version').first()).toHaveAttribute('aria-current', 'true');
    await expect(item(window, agent).getByTestId('plan-held')).toHaveCount(0);
    await expect(planView(window).getByTestId('plan-version').last()).toContainText('Edited');
    await expect(decision.getByRole('button', { name: `Approve plan v2 for ${agent.name}` })).toHaveText('Approve with my edits');
    await expect(decision.getByTestId('plan-mine')).toContainText('Approving approves your version (v2)');
    // The user's own edit is no new plan to tell them of.
    expect((await notifications(app)).filter((each) => each.title === told.title)).toEqual([told]);

    await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();
    await expect(card.getByTestId('plan-card-meta')).toHaveText('v2 · by you');
    await card.getByTestId('plan-card-review-button').click();
    await review.getByRole('button', { name: `Approve plan v2 for ${agent.name}` }).click();
    await expect(card.getByTestId('plan-card-stamp')).toHaveText('✓ approved');
    await expect(card.getByTestId('plan-card-review-button')).toHaveCount(0);

    expect(readFileSync(join((await latestAgent(window, agent)).worktree, 'docs/migration.md'), 'utf8')).toContain('- Backfill from the board file, with a down step');
    await card.dispatchEvent('dblclick');
    await sessionWindow(window).getByRole('tab', { name: OWN_TAB }).click();
    await expect(screen(window)).toContainText('The user approved plan v2, their edit of your v1.');
  });
});

test('an unsaved edit in a popped-out Plan tab holds the decision on the board’s plan card until it is cancelled', async () => {
  await withPlans(async (window, app) => {
    await putDocsOnBoard(window);
    const agent = await spawnNew(window, 'Plan doc on the board: docs/migration.md');
    const card = window.getByTestId('plan-card');
    await expect(card.getByTestId('plan-card-stamp')).toHaveText('waiting on you');
    await card.getByTestId('plan-card-review-button').click();
    await window.getByTestId('plan-card-review').getByRole('button', { name: /Edit in the Plan tab/ }).click();
    await expect(planView(window)).toBeVisible();

    // The Plan tab goes to a window of its own, and the draft is made there.
    const [popped] = await Promise.all([app.waitForEvent('window'), clickPopOut(sessionWindow(window))]);
    const tab = planView(popped);
    await tab.getByRole('button', { name: 'Edit' }).click();
    await tab.getByLabel('Markdown of Zone id migration').fill('# Zone id migration\n\n## Steps\n\n- Add zone_id\n');
    await expect(tab.getByTestId('plan-edit-hint')).toContainText('change');

    // The board's card, in another window, can't decide past it.
    await card.getByTestId('plan-card-review-button').click();
    const review = window.getByTestId('plan-card-review');
    await expect(review.getByTestId('plan-held')).toBeVisible();
    await expect(review.getByRole('button', { name: `Approve plan v1 for ${agent.name}` })).toBeDisabled();

    // Cancelled there, the card decides again.
    await tab.getByRole('button', { name: 'Cancel' }).click();
    await expect(review.getByTestId('plan-held')).toHaveCount(0);
    await expect(review.getByRole('button', { name: `Approve plan v1 for ${agent.name}` })).toBeEnabled();
  });
});

test('an HTML plan runs its script in a view of its own, and reaches neither the network, this machine, the app nor another page', async () => {
  const server = await serveWebPages();
  try {
    await withPlans(async (window, app) => {
      await app.evaluate(({ shell }) => {
        const opened: string[] = [];
        (globalThis as { opened?: string[] }).opened = opened;
        shell.openExternal = async (url: string) => void opened.push(url);
      });
      const windowsBefore = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
      const agent = await spawnNew(window, `Plan HTML: ${server.url}`);

      // Its chip, or its row in +N when the footer folds it.
      const chip = agentTile(window, agent).getByTestId('tile-plan');
      await expect(chip).toHaveCount(1);
      if (await chip.isVisible()) await chip.click();
      else {
        await agentTile(window, agent).getByTestId('tile-folded').click();
        await window.getByTestId('tile-folded-row').filter({ hasText: /plan/i }).first().click();
      }
      await expect(planView(window).getByTestId('plan-body')).toHaveAttribute('data-format', 'html');
      await expect(planView(window).getByTestId('plan-page')).toHaveAttribute('data-drawn', 'true');

      // The plan's page, as the main process has it (Playwright waits forever on a page whose navigation was stopped). Its
      // script ran, and found nothing to reach.
      const page = () =>
        app.evaluate(async ({ webContents }) => {
          const plan = webContents.getAllWebContents().find((contents) => contents.getURL().startsWith('agent-board-plan:'));
          return plan === undefined ? undefined : { url: plan.getURL(), title: plan.getTitle(), heading: await plan.executeJavaScript('document.getElementById("plan").textContent') };
        });
      await expect.poll(page).toEqual({ url: 'agent-board-plan:plan', title: 'fetch:blocked image:blocked app:none node:none', heading: 'The script ran' });

      // Its window.open, form post and navigation, tried after, went nowhere: the tab says so.
      await expect(planView(window).getByTestId('plan-problem')).toContainText("a plan's page stays on the plan");
      await window.waitForTimeout(500);
      expect((await page())?.url).toBe('agent-board-plan:plan');
      expect(server.hits()).toEqual([]);
      expect(await app.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual([]);
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(windowsBefore);

      // Still waiting on the user: only their click decides it.
      await planView(window).getByRole('button', { name: `Reject plan v1 for ${agent.name}` }).click();
      await sessionWindow(window).getByRole('tab', { name: OWN_TAB }).click();
      await expect(screen(window)).toContainText("The user rejected plan v1. Don't carry it out.");
    });
  } finally {
    await server.close();
  }
});

test('⌘F opens find after a click on a blank part of a plan or web tab, and in a split only in the pane the pointer is over', async () => {
  const server = await serveWebPages();
  try {
    await withPlans(async (window) => {
      const agent = await spawnNew(window, `Plan HTML: ${server.url}`);
      const chip = agentTile(window, agent).getByTestId('tile-plan');
      await expect(chip).toHaveCount(1);
      if (await chip.isVisible()) await chip.click();
      else {
        await agentTile(window, agent).getByTestId('tile-folded').click();
        await window.getByTestId('tile-folded-row').filter({ hasText: /plan/i }).first().click();
      }
      await expect(planView(window).getByTestId('plan-page')).toHaveAttribute('data-drawn', 'true');

      const view = (inside: string) => sessionWindow(window).getByTestId('session-tab-view').filter({ has: window.getByTestId(inside) });
      const findBars = sessionWindow(window).getByTestId('find-bar');
      // The end of the plan's title row and the strip above the web tab's address: nothing there takes the keyboard.
      const planHead = planView(window).locator('.plan-head');
      const webHead = sessionWindow(window).locator('.web-head');
      const blankOfPlan = async () => ({ x: (await planHead.boundingBox())!.width - 40, y: 4 });
      const blankOfWeb = async () => ({ x: (await webHead.boundingBox())!.width / 2, y: 2 });
      const findOpensAndShuts = async (inside: string) => {
        await window.keyboard.press(windowKey('f'));
        await expect(view(inside).getByTestId('find-bar')).toBeVisible();
        await expect(findBars).toHaveCount(1);
        await view(inside).getByTestId('find-field').press('Escape');
        await expect(findBars).toHaveCount(0);
      };

      await planHead.click({ position: await blankOfPlan() });
      await expect(view('plan-view')).toBeFocused();
      await findOpensAndShuts('plan-view');

      await sessionWindow(window).getByRole('button', { name: 'New tab' }).click();
      await window.getByRole('menuitem', { name: /^Web page…/ }).click();
      await sessionWindow(window).getByTestId('web-address').fill(server.url);
      await sessionWindow(window).getByTestId('web-address').press('Enter');
      await expect(sessionWindow(window).getByTestId('web-page')).toHaveAttribute('data-drawn', 'true');
      await webHead.click({ position: await blankOfWeb() });
      await expect(view('web-view')).toBeFocused();
      await findOpensAndShuts('web-view');

      // Split: the web tab dragged onto the right edge, which leaves the plan in the left pane.
      const box = (await view('web-view').boundingBox())!;
      const from = (await sessionWindow(window).getByTestId('session-tab').filter({ hasText: new URL(server.url).host }).boundingBox())!;
      await window.mouse.move(from.x + Math.min(20, from.width / 2), from.y + from.height / 2);
      await window.mouse.down();
      await window.mouse.move(box.x + box.width - 12, box.y + box.height / 2, { steps: 16 });
      await window.mouse.up();
      await expect(sessionWindow(window).getByTestId('window-pane')).toHaveCount(2);
      await expect(planView(window)).toBeVisible();

      // The keyboard left on the web tab and the pointer over the plan: neither pane's find opens.
      await webHead.click({ position: await blankOfWeb() });
      await expect(view('web-view')).toBeFocused();
      await planHead.hover({ position: await blankOfPlan() });
      await window.keyboard.press(windowKey('f'));
      await window.waitForTimeout(300);
      await expect(findBars).toHaveCount(0);
      await webHead.hover({ position: await blankOfWeb() });
      await findOpensAndShuts('web-view');
    });
  } finally {
    await server.close();
  }
});
