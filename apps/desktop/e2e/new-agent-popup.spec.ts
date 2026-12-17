// The New agent pop-up's layout and keys: in the smallest window, with everything in it as long as it gets, no control
// lies over another and none is cut off; and Escape and the start key work from its cards as from its own fields.
import { GRID_ORIGIN } from '@agent-board/daemon/board-layout';
import { createTempKeychain } from '@agent-board/tracker/testing';
import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { agents, launch, LONG_MODEL, pickInChip, windowKey, zoneNamed } from './agent-helpers.ts';
import { test, addEmptyZone, browseForZone, pickFolderNext, removeDataDir, tempDataDir } from './launch.ts';
import { scratch } from './scratch.ts';

const LONG_REPO = 'payments-platform-monorepo-with-a-very-long-folder-name-indeed';
const LONG_BASE = 'origin/release/2026-10-a-very-long-base-branch-name-indeed';
const LONG_BRANCH = 'agent/move-every-ledger-entry-to-the-new-reconciliation-service';

/**
 * What is wrong with the layout of the open pop-up: controls over each other, or out of the box that holds them, or a
 * text cut short with no ellipsis. Empty when nothing is.
 */
function faults(dialog: Locator): Promise<string[]> {
  return dialog.evaluate((form) => {
    const SLACK = 1;
    const found: string[] = [];
    const named = (el: Element) => el.getAttribute('aria-label') ?? (el.textContent?.trim().slice(0, 40) || el.className);
    const outside = (el: Element, box: DOMRect, what: string, sides: ('left' | 'right' | 'top' | 'bottom')[]) => {
      const own = el.getBoundingClientRect();
      for (const side of sides) {
        const over = side === 'left' || side === 'top' ? box[side] - own[side] : own[side] - box[side];
        if (over > SLACK) found.push(`${named(el)} is ${over.toFixed(1)}px past the ${side} of ${what}`);
      }
    };
    const all = ['left', 'right', 'top', 'bottom'] as const;
    const [head, body, foot] = ['head', 'body', 'foot'].map((part) => form.querySelector(`.ui-dialog-${part}`)!);
    outside(form, new DOMRect(0, 0, innerWidth, innerHeight), 'the window', [...all]);
    for (const part of [head!, body!, foot!]) outside(part, form.getBoundingClientRect(), 'the pop-up', [...all]);
    if (head!.getBoundingClientRect().bottom > body!.getBoundingClientRect().top + SLACK) found.push('the head is over the body');
    if (body!.getBoundingClientRect().bottom > foot!.getBoundingClientRect().top + SLACK) found.push('the body is over the foot');
    if (body!.scrollWidth > body!.clientWidth) found.push('the body runs on sideways');

    const CONTROLS = 'button, input, select, textarea, .ui-dialog-title';
    for (const part of [head!, body!, foot!]) {
      const controls = [...part.querySelectorAll(CONTROLS)].filter((el) => el.checkVisibility());
      for (const control of controls) outside(control, part.getBoundingClientRect(), 'its part', part === body ? ['left', 'right'] : [...all]);
      for (const [index, one] of controls.entries()) {
        for (const other of controls.slice(index + 1)) {
          if (one.contains(other) || other.contains(one)) continue;
          const [a, b] = [one.getBoundingClientRect(), other.getBoundingClientRect()];
          const [across, down] = [Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)];
          if (across > SLACK && down > SLACK) found.push(`${named(one)} and ${named(other)} overlap by ${across.toFixed(1)} × ${down.toFixed(1)}px`);
        }
      }
    }
    // The task's box holds its own controls, its writing space at least two lines.
    const task = form.querySelector('.new-agent-task')!;
    for (const control of task.querySelectorAll(CONTROLS)) outside(control, task.getBoundingClientRect(), "the task's box", [...all]);
    const writing = task.querySelector('textarea')!;
    const line = parseFloat(getComputedStyle(writing).lineHeight);
    if (writing.clientHeight < line * 2) found.push(`the task shows ${(writing.clientHeight / line).toFixed(1)} lines`);
    // Each chip's parts stay in the chip, and a text that doesn't fit ends in an ellipsis.
    for (const chip of form.querySelectorAll('.new-agent-chip')) {
      // A wording the chip isn't using has no box, and one cut short runs on under its text's box, which is checked itself.
      const parts = [...chip.querySelectorAll('svg, span')].filter((part) => part.checkVisibility() && part.parentElement!.closest('.agent-setup-text') === null);
      for (const part of parts) outside(part, chip.getBoundingClientRect(), `the chip ${named(chip)}`, ['left', 'right']);
      const text = chip.querySelector('.agent-setup-text')!;
      if (text.clientWidth < 12) found.push(`${named(chip)} has no room for its text`);
      // One that gives way is cut only once it has a line to itself, so what is left of a name can still be read.
      const cut = text.scrollWidth > text.clientWidth;
      if (cut && chip.matches('[data-gives]') && chip.clientWidth < chip.parentElement!.clientWidth / 2) found.push(`${named(chip)} is cut beside other chips`);
      // One of the app's own roles gets its whole text, however long the model beside it.
      if (chip.matches('[aria-label^="Role:"]') && !chip.matches('.new-agent-named-role') && text.scrollWidth > text.clientWidth) found.push(`the role ${text.textContent} is cut short`);
      if (text.scrollWidth > text.clientWidth && getComputedStyle(text).textOverflow !== 'ellipsis') found.push(`${named(chip)} is cut with no ellipsis`);
    }
    return found;
  });
}

/** Checks that the role chip reads `role`, with none of it cut: the model beside it is what gives way. */
async function expectRoleWhole(form: Locator, role: string): Promise<void> {
  const text = form.getByRole('button', { name: `Role: ${role}`, exact: true }).locator('.agent-setup-text');
  await expect(text).toHaveText(role);
  await expect.poll(() => text.evaluate((el) => el.scrollWidth - el.clientWidth), { message: `${role} is cut` }).toBeLessThanOrEqual(0);
}

/** Whether the card `name` a chip opened lies wholly in the window, and none of it runs on sideways. */
async function expectCardFits(page: Page, name: string): Promise<Locator> {
  const card = page.getByRole('dialog', { name, exact: true });
  await expect(card).toBeVisible();
  await expect
    .poll(() =>
      card.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return { inside: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight, sideways: el.scrollWidth > el.clientWidth };
      }),
    )
    .toEqual({ inside: true, sideways: false });
  return card;
}

/** Makes the window as small as the app lets it be. */
async function toSmallest(app: ElectronApplication, window: Page): Promise<void> {
  const size = await app.evaluate(({ BrowserWindow }, url) => {
    const own = BrowserWindow.getAllWindows().find((each) => each.webContents.getURL() === url)!;
    const [width, height] = own.getMinimumSize();
    own.setSize(width!, height!);
    return own.getContentSize();
  }, window.url());
  await expect.poll(() => window.evaluate(() => [innerWidth, innerHeight])).toEqual(size);
}

test('in the smallest window, with the longest names, nothing in New agent overlaps or is cut off', async () => {
  const { dir, repo, env } = scratch('waiting');
  const long = join(dir, LONG_REPO);
  execFileSync('git', ['clone', '--quiet', repo, long]);
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    await addEmptyZone(window, 'Payments platform and its ledgers');
    await zoneNamed(window, 'Payments platform and its ledgers').getByRole('button', { name: 'New agent' }).click();
    const form = window.getByRole('dialog', { name: 'New agent' });
    await toSmallest(app, window);
    await expect.poll(() => faults(form), { message: 'as it opens' }).toEqual([]);

    await form.getByLabel('Name (optional)').fill('move every ledger entry to the new reconciliation service, then retire the old one');
    await form.getByLabel('Task').fill(Array.from({ length: 12 }, (_, line) => `${line + 1}. Move a ledger, check its totals and write down what changed`).join('\n'));
    await pickFolderNext(app, long);
    await form.getByRole('button', { name: /^Repo:/ }).click();
    await window.getByRole('menuitem', { name: /^Browse…/ }).click();
    const repoChip = form.getByRole('button', { name: `Repo: ${LONG_REPO}` });
    await expect(repoChip).toBeVisible();
    await form.getByRole('button', { name: /^New branch from/ }).click();
    const branch = await expectCardFits(window, 'Branch');
    await branch.getByRole('textbox', { name: 'Base branch' }).fill(LONG_BASE);
    await branch.getByRole('textbox', { name: 'New branch' }).fill(LONG_BRANCH);
    await window.keyboard.press('Escape');
    await expect(branch).toBeHidden();

    // Codex, whose hook review adds a line to the form, on a typed model, with the longest reasoning and a named role.
    await pickInChip(form, 'Harness', 'Codex');
    await pickInChip(form, 'Model', 'Other…');
    await form.getByRole('textbox', { name: 'Model id' }).fill(LONG_MODEL);
    await expect.poll(() => faults(form), { message: 'with a model id typed in' }).toEqual([]);
    await form.getByRole('textbox', { name: 'Model id' }).press('Enter');
    await pickInChip(form, 'Reasoning', 'Extra high');
    await pickInChip(form, 'Role', 'Named role…');
    await form.getByRole('textbox', { name: 'Role name' }).fill('ledger migration checker');
    await expect.poll(() => faults(form), { message: 'with a role typed in' }).toEqual([]);
    await form.getByRole('textbox', { name: 'Role name' }).press('Enter');
    await expect.poll(() => faults(form), { message: 'with everything long' }).toEqual([]);

    // Cut short on the chips, each is whole in its tooltip.
    await expect(form.getByRole('button', { name: /^Agent and model:/ })).toHaveAttribute('title', `Codex · ${LONG_MODEL}`);
    await expect(form.getByRole('button', { name: `${LONG_BASE} → ${LONG_BRANCH}` })).toHaveAttribute('title', `${LONG_BASE} → ${LONG_BRANCH}`);
    await expect(repoChip).toHaveAttribute('title', long);

    // The cards fit the window too, and Start is in view throughout.
    await form.getByRole('button', { name: 'Launch settings' }).click();
    await expectCardFits(window, 'Launch settings');
    await window.keyboard.press('Escape');
    await pickInChip(form, 'Role', 'Reviewer');
    await expectRoleWhole(form, 'Reviewer');
    await pickInChip(form, 'Role', 'Follow-up reviewer');
    await expectRoleWhole(form, 'Follow-up reviewer');
    await expect.poll(() => faults(form), { message: "with the app's longest role" }).toEqual([]);
    await pickInChip(form, 'Role', 'Orchestrator');
    await expectRoleWhole(form, 'Orchestrator');
    await form.getByRole('button', { name: /^In the main checkout/ }).click();
    const checkout = await expectCardFits(window, 'Checkout');
    await checkout.getByRole('button', { name: 'New worktree' }).click();
    await expect(checkout.getByRole('textbox', { name: 'Base branch' })).toHaveValue(LONG_BASE);
    await expectCardFits(window, 'Checkout');
    for (const name of ['Base branch', 'New branch']) await expect(checkout.getByRole('textbox', { name })).toBeInViewport({ ratio: 1 });
    await window.keyboard.press('Escape');
    // Escape keeps what was typed: the chip names the worktree's branches.
    await expect(checkout).toBeHidden();
    const typed = form.getByRole('button', { name: `${LONG_BASE} → ${LONG_BRANCH}` });
    await expect(typed).toHaveAttribute('title', `${LONG_BASE} → ${LONG_BRANCH}`);
    // It opens on the choice, and the branches go with the main checkout.
    await typed.click();
    await expect(checkout.getByRole('button', { name: 'Main checkout' })).toBeFocused();
    await window.keyboard.press('Space');
    await expect(checkout.getByRole('textbox')).toHaveCount(0);
    await window.keyboard.press('Escape');
    await expect(form.getByRole('button', { name: /^In the main checkout/ })).toBeVisible();
    await expect.poll(() => faults(form), { message: 'for an orchestrator' }).toEqual([]);
    await expect(form.getByRole('button', { name: 'Start' })).toBeInViewport({ ratio: 1 });
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('in the smallest window, with the longest names, nothing in the box a crew starts from overlaps or is cut off', async () => {
  const { dir, repo, env } = scratch('waiting');
  const long = join(dir, LONG_REPO);
  execFileSync('git', ['clone', '--quiet', repo, long]);
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    const name = 'Payments platform and its ledgers, reconciled nightly for every region';
    await addEmptyZone(window, name);
    await toSmallest(app, window);
    // From the jump box, so it asks for its zone too.
    await window.keyboard.press(windowKey('k'));
    await window.getByRole('dialog', { name: 'Jump to a session, zone or setting' }).getByRole('combobox').fill('implementer + reviewer');
    await window.keyboard.press('Enter');
    const box = window.getByRole('dialog', { name: 'Start a crew', exact: true });
    await expect(box.getByRole('textbox', { name: 'Prompt' })).toBeFocused();
    await expect(box.getByRole('button', { name: `Zone: ${name}`, exact: true })).toBeVisible();
    await expect.poll(() => faults(box), { message: 'as it opens' }).toEqual([]);

    await box.getByLabel('Name (optional)').fill('move every ledger entry to the new reconciliation service, then retire the old one');
    await box.getByRole('textbox', { name: 'Prompt' }).fill(Array.from({ length: 12 }, (_, line) => `${line + 1}. Move a ledger, check its totals and write down what changed`).join('\n'));
    await pickFolderNext(app, long);
    await box.getByRole('button', { name: /^Repo:/ }).click();
    // A crew works in a repo: the entries for none aren't offered.
    await expect(window.getByRole('menuitem', { name: /^No repo/ })).toHaveCount(0);
    await window.getByRole('menuitem', { name: /^Browse…/ }).click();
    await expect(box.getByRole('button', { name: `Repo: ${LONG_REPO}` })).toHaveAttribute('title', long);
    // Beside a repo this long, the branch's name stays whole: the words around it are what goes.
    const branchChip = box.getByRole('button', { name: /^New branch from/ });
    await expect.poll(() => branchChip.innerText()).toMatch(/^From \S+$/);
    await expect.poll(() => faults(box), { message: 'with a long repo' }).toEqual([]);
    await branchChip.click();
    const branch = await expectCardFits(window, 'Branch');
    await branch.getByRole('textbox', { name: 'Base branch' }).fill(LONG_BASE);
    await branch.getByRole('textbox', { name: 'New branch' }).fill(LONG_BRANCH);
    await window.keyboard.press('Escape');
    await expect(branch).toBeHidden();
    await expect(box.getByRole('button', { name: `${LONG_BASE} → ${LONG_BRANCH}` })).toHaveAttribute('title', `${LONG_BASE} → ${LONG_BRANCH}`);
    await expect.poll(() => faults(box), { message: 'with everything long' }).toEqual([]);

    // A base that isn't there is refused, and what it says is in view over the buttons.
    await box.getByRole('button', { name: /^Start crew/ }).click();
    await expect(box.getByRole('alert')).toBeInViewport({ ratio: 1 });
    await expect.poll(() => faults(box), { message: 'with an error' }).toEqual([]);
    await expect(box.getByRole('button', { name: /^Start crew/ })).toBeInViewport({ ratio: 1 });

    // It was about the repo and base picked then: it goes with them.
    await box.getByRole('button', { name: /^Repo:/ }).click();
    await window.getByRole('menuitem', { name: new RegExp(`^${LONG_REPO}`) }).click();
    await expect(box.getByRole('alert')).toHaveCount(0);
    await expect(box.getByRole('button', { name: new RegExp(LONG_BASE) })).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('New agent’s chips lock from Start until the start fails, a card it was started from stays closed, and a late success closes no box opened since', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await addEmptyZone(window, 'Payments');
    await zoneNamed(window, 'Payments').getByRole('button', { name: 'New agent' }).click();
    const form = window.getByRole('dialog', { name: 'New agent' });
    await pickFolderNext(app, repo);
    await form.getByRole('button', { name: /^Repo:/ }).click();
    await window.getByRole('menuitem', { name: /^Browse…/ }).click();
    const repoChip = form.getByRole('button', { name: 'Repo: monorepo' });
    await expect(repoChip).toBeEnabled();

    // A start that is answered only when the test says so.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('agent:start');
      ipcMain.handle('agent:start', () => new Promise((_resolve, reject) => Object.assign(globalThis, { refuseStart: () => reject(new Error('No branch called main')) })));
    });
    await form.getByRole('button', { name: /^Launch settings/ }).click();
    const card = window.getByRole('dialog', { name: 'Launch settings', exact: true });
    await card.getByRole('textbox', { name: 'Launch settings' }).press('ControlOrMeta+Enter');

    await expect(form.getByRole('button', { name: 'Starting…' })).toBeVisible();
    await expect(card).toBeHidden();
    const chips = form.locator('.new-agent-chip');
    const count = await chips.count();
    expect(count).toBeGreaterThan(3);
    await expect(form.locator('.new-agent-chip:disabled')).toHaveCount(count);

    await app.evaluate(() => (globalThis as unknown as { refuseStart(): void }).refuseStart());
    await expect(form.getByRole('alert')).toContainText('No branch called main');
    await expect(form.locator('.new-agent-chip:enabled')).toHaveCount(count);
    await expect(card).toBeHidden();
    await expect(repoChip).toBeVisible();

    // Cancelled during a start, it can be opened again: the first start's success leaves the new one, and what it says, alone.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('agent:start');
      ipcMain.handle('agent:start', () => new Promise((resolve) => Object.assign(globalThis, { answerStart: () => resolve('started-late') })));
    });
    await form.getByRole('button', { name: /^Start/ }).click();
    await expect(form.getByRole('button', { name: 'Starting…' })).toBeVisible();
    await form.getByRole('button', { name: 'Cancel' }).click();
    await expect(form).toBeHidden();
    await zoneNamed(window, 'Payments').getByRole('button', { name: 'New agent' }).click();
    await form.getByLabel('Task').fill('Check the totals');
    await app.evaluate(() => (globalThis as unknown as { answerStart(): void }).answerStart());
    // Asked after that answer was sent, so it has arrived once this has.
    await window.evaluate(() => self.agentBoard.zones.list());
    await expect(form.getByLabel('Task')).toHaveValue('Check the totals');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a reviewer in a group shows the repo of the agent it reviews, and always has a branch to review', async () => {
  const { dir, repo, env } = scratch('waiting');
  const other = join(dir, 'ledger');
  execFileSync('git', ['clone', '--quiet', repo, other]);
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await addEmptyZone(window, 'Payments');
    // Where the first tile goes, below the zone's tab: one over the tab would take the press on its New agent.
    await window.evaluate(async ({ path, position }) => {
      const [zone] = await self.agentBoard.zones.list();
      await self.agentBoard.agents.start({ zoneId: zone!.id, harness: 'claude', repo: { path }, name: 'Builder', prompt: 'Build it', position, cols: 120, rows: 32 });
    }, { path: other, position: GRID_ORIGIN });
    await expect.poll(async () => (await agents(window)).map((agent) => agent.name)).toEqual(['Builder']);
    const [builder] = await agents(window);

    await zoneNamed(window, 'Payments').getByRole('button', { name: 'New agent' }).click();
    const form = window.getByRole('dialog', { name: 'New agent' });
    await pickFolderNext(app, repo);
    await form.getByRole('button', { name: /^Repo:/ }).click();
    await window.getByRole('menuitem', { name: /^Browse…/ }).click();
    await expect(form.getByRole('button', { name: 'Repo: monorepo' })).toBeVisible();
    await pickInChip(form, 'Role', 'Reviewer');
    const reviews = form.getByRole('button', { name: /^Reviews/ });
    await expect(reviews).toHaveText(`Reviews Builder · ${builder!.branch}`);
    // It runs in that agent's repo, which the chip gives and keeps to.
    const ledger = form.getByRole('button', { name: 'Repo: ledger' });
    await expect(ledger).toHaveAttribute('aria-disabled', 'true');
    await expect(ledger).toHaveAttribute('title', `The review runs in ledger, the reviewed agent's own repo: ${builder!.repoRoot}`);
    await pickInChip(form, 'Model', 'Other…');
    await form.getByRole('textbox', { name: 'Model id' }).fill('claude-sonnet-5-5-20261101');
    await form.getByRole('textbox', { name: 'Model id' }).press('Enter');
    await expectRoleWhole(form, 'Reviewer');
    await expect.poll(() => faults(form), { message: 'with a full model id' }).toEqual([]);

    // A branch of the repo's own gives the chip back, with the repo picked before.
    await reviews.click();
    await window.getByRole('dialog', { name: 'Reviews', exact: true }).getByRole('combobox', { name: 'Reviews' }).selectOption('');
    await window.keyboard.press('Escape');
    await expect(reviews).toHaveText("Reviews the repo's checked-out branch");
    await expect(form.getByRole('button', { name: 'Repo: monorepo' })).not.toHaveAttribute('aria-disabled');

    // A new scratch repo has no branch to review, so it is the agent's again.
    await form.getByRole('button', { name: /^Repo:/ }).click();
    await window.getByRole('menuitem', { name: /^No repo, scratch folder/ }).click();
    await expect(reviews).toHaveText(`Reviews Builder · ${builder!.branch}`);
    await expect(ledger).toHaveAttribute('aria-disabled', 'true');
    await expect(ledger).toBeFocused();
    // Locked, a press opens nothing, then or once another role unlocks it.
    await window.keyboard.press('Enter');
    await ledger.click({ force: true });
    await expect(window.getByRole('menu')).toHaveCount(0);
    await pickInChip(form, 'Role', 'Implementer');
    await expect(form.getByRole('button', { name: 'Repo: scratch repo' })).not.toHaveAttribute('aria-disabled');
    await expect(window.getByRole('menu')).toHaveCount(0);
    await pickInChip(form, 'Role', 'Reviewer');
    await expect(ledger).toHaveAttribute('aria-disabled', 'true');

    // Its own checked-out branch can still be picked: in the agent's repo, which can then be changed.
    await reviews.click();
    await window.getByRole('menuitem', { name: "The repo's checked-out branch" }).click();
    await expect(reviews).toHaveText("Reviews the repo's checked-out branch");
    await expect(reviews).toBeFocused();
    await expect(ledger).not.toHaveAttribute('aria-disabled');
    // The agent picked again in the card takes its branches away, and the card stays: Escape closes it alone.
    const reviewsCard = window.getByRole('dialog', { name: 'Reviews', exact: true });
    await reviews.click();
    await reviewsCard.getByRole('combobox', { name: 'Reviews' }).selectOption(builder!.sessionId);
    await expect(ledger).toHaveAttribute('aria-disabled', 'true');
    await expect(reviewsCard).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(reviewsCard).toBeHidden();
    await expect(form).toBeVisible();
    await expect(reviews).toBeFocused();
    await reviews.click();
    await window.getByRole('menuitem', { name: "The repo's checked-out branch" }).click();
    await expect(ledger).not.toHaveAttribute('aria-disabled');
    // Only the review takes up that repo: another role has the scratch repo picked before.
    await pickInChip(form, 'Role', 'Implementer');
    await expect(form.getByRole('button', { name: 'Repo: scratch repo' })).toBeVisible();
    await pickInChip(form, 'Role', 'Reviewer');
    await expect(reviews).toHaveText("Reviews the repo's checked-out branch");
    await pickFolderNext(app, repo);
    await ledger.click();
    await window.getByRole('menuitem', { name: /^Browse…/ }).click();
    await expect(form.getByRole('button', { name: 'Repo: monorepo' })).toBeVisible();
    await reviews.click();
    await window.getByRole('dialog', { name: 'Reviews', exact: true }).getByRole('combobox', { name: 'Reviews' }).selectOption(builder!.sessionId);
    await window.keyboard.press('Escape');
    await expect(ledger).toHaveAttribute('aria-disabled', 'true');
    // Started with another repo picked, the review still runs in the agent's.
    await form.getByRole('button', { name: 'Start' }).click();
    await expect(form).toBeHidden();
    await expect
      .poll(async () => (await agents(window)).filter((agent) => agent.role === 'reviewer').map((agent) => [agent.repoRoot, agent.reviews?.branch]))
      .toEqual([[builder!.repoRoot, builder!.branch]]);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('New agent opens on its task; Escape closes a card alone, and the start key works from a card, which comes back with a launch setting it can’t read', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  // Launch settings are kept in the keychain before the agent starts; off macOS they go to the data folder.
  const keychain = process.platform === 'darwin' ? createTempKeychain() : undefined;
  const { app, window } = await launch(dataDir, { ...env, ...(keychain && { AGENT_BOARD_KEYCHAIN: keychain.path }) });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await zoneNamed(window, 'monorepo').getByRole('button', { name: 'New agent' }).click();
    const form = window.getByRole('dialog', { name: 'New agent' });
    await expect(form.getByLabel('Task')).toBeFocused();
    await window.keyboard.type('Tidy up');
    await window.keyboard.press('Enter');
    await window.keyboard.type('Then test');
    await expect(form.getByLabel('Task')).toHaveValue('Tidy up\nThen test');
    await window.keyboard.press('Shift+Tab');
    await expect(form.getByLabel('Name (optional)')).toBeFocused();
    await window.keyboard.type('tidier');

    const launchChip = form.getByRole('button', { name: /^Launch settings/ });
    const card = window.getByRole('dialog', { name: 'Launch settings', exact: true });
    const settings = card.getByRole('textbox', { name: 'Launch settings' });
    await launchChip.click();
    await settings.fill('not a setting');
    await window.keyboard.press('Escape');
    await expect(card).toBeHidden();
    await expect(launchChip).toBeFocused();
    await expect(launchChip).toHaveText(/1$/);

    // Started from the name, it opens the card on the line that can't be read, and starts nothing.
    await form.getByLabel('Name (optional)').press('ControlOrMeta+Enter');
    await expect(settings).toHaveAttribute('aria-invalid', 'true');
    await expect(form).toBeVisible();
    expect(await agents(window)).toHaveLength(0);

    await settings.fill('LOG_LEVEL=debug');
    await settings.press('ControlOrMeta+Enter');
    await expect(form).toBeHidden();
    await expect.poll(async () => (await agents(window)).map((agent) => agent.name)).toEqual(['tidier']);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    keychain?.remove();
    rmSync(dir, { recursive: true, force: true });
  }
});
