import { expect, type ElectronApplication, type Page } from '@playwright/test';
import type { Agent } from '@agent-board/daemon/protocol';
import { createFakeGitHub, FAKE_GITHUB_STATE } from '@agent-board/tracker/testing';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { latestAgent, listFinishedTurns, openNeedsYou, pressAgain, pressThen, screen, sessionWindow, setClickOpens, spawnNew, tile, TURN_MS, withApp } from './agent-helpers.ts';
import { test } from './launch.ts';
import { scratch, type Scratch } from './scratch.ts';

const item = (window: Page, sessionId: string) => window.locator(`[data-testid="inbox-item"][data-session-id="${sessionId}"]`);
/** The Needs-you pill: how many agents wait, in `data-count`. */
const count = (window: Page) => window.getByTestId('inbox-count');

/**
 * Opens the inbox from the Needs-you pill if it is closed: it closes when the focus leaves it, as for a terminal.
 * Given the app, from the menu bar: the pill fades while a session window is open.
 */
async function openInbox(window: Page, app?: ElectronApplication): Promise<void> {
  if (!(await window.getByTestId('needs-you-inbox').isVisible())) await (app === undefined ? count(window).click() : openNeedsYou(app));
  await expect(window.getByTestId('needs-you-inbox')).toBeVisible();
}

/** Opens the agent's session window from its tile. Dispatched, not clicked: on a small window the inbox may cover it. */
const openFromTile = (window: Page, agent: Agent) =>
  tile(window).and(window.locator(`[data-session-id="${agent.sessionId}"]`)).dispatchEvent('dblclick');

/**
 * Runs `body` with the app open on a fresh repo zone, its agents running the fake claude with `scratch`'s scenario, and
 * Needs you listing every finished turn, as most of these tests are of an agent waiting at its prompt; with
 * `explicitOnly`, as by default.
 */
const withInbox = (setup: Scratch, body: (window: Page, app: ElectronApplication) => Promise<void>, env: Record<string, string> = {}, explicitOnly = false) =>
  withApp(body, { setup, env, ...(explicitOnly ? {} : { before: listFinishedTurns }) });

test('by default, an agent whose turn ended stays out of Needs you, and one that flags is listed with its reason until it is opened', async () => {
  await withInbox(
    scratch('orchestrate'),
    async (window) => {
      const done = await spawnNew(window, 'Write the handover');
      await expect(tile(window).and(window.locator(`[data-session-id="${done.sessionId}"]`))).toHaveAttribute('data-state', /idle|waiting/);
      const flagged = await spawnNew(window, 'Flag: PR #12 is ready for review.');
      const flaggedTile = tile(window).and(window.locator(`[data-session-id="${flagged.sessionId}"]`));
      await expect(flaggedTile.getByTestId('tile-flag')).toHaveText('⚑ PR #12 is ready for review.');
      await expect(flaggedTile).toHaveAttribute('data-needs-you', 'true');
      await expect(count(window)).toHaveAttribute('data-count', '1');

      await openInbox(window);
      await expect(item(window, done.sessionId)).toHaveCount(0);
      const row = item(window, flagged.sessionId);
      await expect(row.getByTestId('inbox-kind')).toHaveText('flagged');
      await expect(row.getByTestId('inbox-flag')).toHaveText('PR #12 is ready for review.');
      await expect(window.getByTestId('inbox-foot')).toContainText('Explicit requests only');

      // Opening its session is the look it asked for: the flag goes.
      await row.getByRole('button', { name: `Open ${flagged.name}` }).click();
      await expect(count(window)).toHaveAttribute('data-count', '0');
      await expect(flaggedTile.getByTestId('tile-flag')).toHaveCount(0);
    },
    {},
    true,
  );
});

test("an orchestrator's ask to remove tiles it didn't start is one prompt: the running tile stays unless ticked, and Allow removes the rest and tells it", async () => {
  await withInbox(
    scratch('orchestrate'),
    async (window) => {
      const tileOf = (agent: Agent) => tile(window).and(window.locator(`[data-session-id="${agent.sessionId}"]`));
      const agentNow = (agent: Agent) => window.evaluate(async (id) => (await self.agentBoard.agents.list()).find((each) => each.sessionId === id), agent.sessionId);
      const finished = await spawnNew(window, 'Finish: The docs are updated', { name: 'docs worker' });
      await expect.poll(async () => (await agentNow(finished))?.workFinishedAt ?? null).not.toBeNull();
      const busy = await spawnNew(window, 'Work until interrupted', { name: 'busy worker' });
      await expect(tileOf(busy)).toHaveAttribute('data-state', /running|thinking/);
      const lead = await spawnNew(window, 'Ask to remove: docs worker, busy worker', { name: 'tidy lead' });
      await expect.poll(async () => (await agentNow(lead))?.removeAsk?.tiles.length ?? 0).toBe(2);

      await openInbox(window);
      const ask = item(window, lead.sessionId).getByTestId('inbox-remove-ask');
      await expect(ask).toContainText("Wants to remove 2 tiles it didn't start");
      await expect(ask.getByTestId('inbox-remove-tile')).toHaveText(['docs worker']);
      await expect(ask.getByTestId('inbox-remove-held')).toContainText('busy worker');
      await expect(ask.getByRole('checkbox')).not.toBeChecked();
      // Nothing goes before the user presses Allow.
      await expect(tileOf(finished)).toHaveCount(1);

      const allow = ask.getByRole('button', { name: 'Allow tidy lead to remove them' });
      await expect(allow).toHaveText('Remove 1');
      await allow.click();
      await expect(tileOf(finished)).toHaveCount(0);
      await expect(tileOf(busy)).toHaveCount(1);
      await expect(ask).toHaveCount(0);
      // The ask returned at once; the answer comes to the lead's prompt as a message, and the fake says it back in a
      // turn of its own.
      await expect.poll(async () => (await agentNow(lead))?.lastMessage ?? '', { timeout: TURN_MS }).toContain('The user allowed it. Removed “docs worker”');
      await expect.poll(async () => (await agentNow(lead))?.lastMessage ?? '').toContain('“busy worker” stays');
    },
    // Each prompt plays the scenario, the answer typed at the lead's prompt too.
    { FAKE_HARNESS_REPEAT: '1' },
    true,
  );
});

test('answering a waiting agent from the inbox delivers the text and it resumes; answered in its terminal instead, it leaves the inbox too', async () => {
  await withInbox(scratch('waiting'), async (window, app) => {
    await expect(count(window)).toHaveAttribute('data-count', '0');
    const agent = await spawnNew(window, 'Pick a database');

    const waiting = item(window, agent.sessionId);
    await expect(count(window)).toHaveAttribute('data-count', '1');
    await openInbox(window);
    await expect(waiting).toBeVisible();
    await expect(waiting.getByTestId('inbox-last-message')).toHaveText('Which database should I use, Postgres or SQLite?');
    // Every control says whose it is, so two waiting agents don't read as "Open, Answer, Send" twice.
    await expect(waiting.getByRole('button', { name: `Open ${agent.name}`, exact: true })).toBeVisible();
    await expect(waiting.getByRole('button', { name: `Send to ${agent.name}`, exact: true })).toBeVisible();
    await waiting.getByLabel('Answer').fill('SQLite');
    await waiting.getByRole('button', { name: 'Send' }).click();

    // It resumed, and once it waits again the item is back with its new last message.
    await expect(waiting.getByTestId('inbox-last-message')).toHaveText('Going with SQLite.');
    await openFromTile(window, agent);
    await expect(screen(window)).toContainText('Going with SQLite.');

    // Answered in its terminal, not the inbox: the item goes all the same.
    await window.getByTestId('session-terminal').click();
    await window.keyboard.type('Ship it');
    await window.keyboard.press('Enter');
    await expect(count(window)).toHaveAttribute('data-count', '0');
    await expect(screen(window)).toContainText('Done: Ship it.');
    // ...until it waits once more.
    await openInbox(window, app);
    await expect(waiting.getByTestId('inbox-last-message')).toHaveText('Done: Ship it.');
  });
});

test('opening a waiting agent marks it seen: it stops needing you until it asks again', async () => {
  await withInbox(scratch('waiting'), async (window, app) => {
    const agent = await spawnNew(window, 'Pick a database');
    const agentTile = tile(window).and(window.locator(`[data-session-id="${agent.sessionId}"]`));
    await expect(count(window)).toHaveAttribute('data-count', '1');
    await expect(agentTile).not.toHaveAttribute('data-seen', /.*/);

    await openFromTile(window, agent);

    // Seen: no orange on the tile, nothing counted, but still waiting in the inbox, read.
    await expect(count(window)).toHaveAttribute('data-count', '0');
    await expect(agentTile).toHaveAttribute('data-seen', 'true');
    await expect(agentTile).toHaveAttribute('data-state', 'waiting');
    await openInbox(window, app);
    await expect(item(window, agent.sessionId)).toHaveAttribute('data-read', 'true');

    // It works on an answer and waits again: it needs you once more, though its window is still open.
    await window.getByTestId('session-terminal').click();
    await window.keyboard.type('SQLite');
    await window.keyboard.press('Enter');
    await expect(screen(window)).toContainText('Going with SQLite.');
    await expect(count(window)).toHaveAttribute('data-count', '1');
    await expect(agentTile).not.toHaveAttribute('data-seen', /.*/);

    // Clicking into the still-open window is looking at it: the new ask is seen and the counter drops.
    await window.getByTestId('session-terminal').click();
    await expect(count(window)).toHaveAttribute('data-count', '0');
    await expect(agentTile).toHaveAttribute('data-seen', 'true');
  });
});

test('every way into a waiting agent marks it seen: ‹ › in the session window', async () => {
  await withInbox(scratch('waiting'), async (window) => {
    const first = await spawnNew(window, 'Pick a database');
    const second = await spawnNew(window, 'Pick a cache');
    const third = await spawnNew(window, 'Pick a queue');
    const tileOf = (agent: Agent) => tile(window).and(window.locator(`[data-session-id="${agent.sessionId}"]`));
    await expect(count(window)).toHaveAttribute('data-count', '3');

    // ‹ › swaps the window to the next waiting agent, which is seen as it shows.
    await openFromTile(window, first);
    await expect(count(window)).toHaveAttribute('data-count', '2');
    const shown = sessionWindow(window);
    await shown.getByRole('button', { name: 'Next session' }).click();
    await expect(count(window)).toHaveAttribute('data-count', '1');
    await shown.getByRole('button', { name: 'Previous session' }).click();
    await shown.getByRole('button', { name: 'Previous session' }).click();
    await expect(count(window)).toHaveAttribute('data-count', '0');
    for (const agent of [first, second, third]) await expect(tileOf(agent)).toHaveAttribute('data-seen', 'true');
    await window.getByTestId('session-window').getByRole('button', { name: 'Back to its tile' }).click();
  });
});

test('the inbox’s Open shows a waiting agent as seen', async () => {
  await withInbox(scratch('waiting'), async (window) => {
    const first = await spawnNew(window, 'Pick a database');
    await spawnNew(window, 'Pick a cache');
    await expect(count(window)).toHaveAttribute('data-count', '2');

    await openInbox(window);
    await item(window, first.sessionId).getByRole('button', { name: 'Open' }).click();
    await expect(sessionWindow(window)).toBeVisible();
    await expect(count(window)).toHaveAttribute('data-count', '1');
  });
});

test('an expanded tile marks its agent seen when it opens and each time it is brought to the front', async () => {
  await withInbox(scratch('waiting'), async (window) => {
    await setClickOpens(window, 'Expand in place');
    const agent = await spawnNew(window, 'Pick a database');
    await expect(count(window)).toHaveAttribute('data-count', '1');

    await tile(window).and(window.locator(`[data-session-id="${agent.sessionId}"]`)).dblclick();
    const expanded = window.getByTestId('expanded-tile');
    await expect(expanded).toBeVisible();
    await expect(count(window)).toHaveAttribute('data-count', '0');

    // It works and asks again while still expanded: it needs you, until the tile is clicked to the front.
    await expanded.getByTestId('session-terminal').click();
    await window.keyboard.type('SQLite');
    await window.keyboard.press('Enter');
    await expect(count(window)).toHaveAttribute('data-count', '1');
    await expanded.locator('.session-window-head-fill').click();
    await expect(count(window)).toHaveAttribute('data-count', '0');
  });
});

test("approving and denying a permission from the inbox answer the agent's PermissionRequest", async () => {
  await withInbox(scratch('permission'), async (window) => {
    const allowed = await spawnNew(window, 'Clean up');
    const asking = item(window, allowed.sessionId);
    await openInbox(window);
    await expect(asking).toContainText('Wants to use Bash');
    const asked = asking.getByTestId('inbox-tool-input');
    await expect(asked).toHaveText('rm -rf dist');
    // A command short enough to show whole has nothing to open, until its line is too narrow for it.
    const showAll = asking.getByRole('button', { name: 'Show all' });
    await expect(showAll).toHaveCount(0);
    await asked.evaluate((element) => (element.style.width = '40px'));
    await expect(showAll).toBeVisible();
    await asked.evaluate((element) => (element.style.width = ''));
    await expect(showAll).toHaveCount(0);
    await asking.getByRole('button', { name: 'Allow' }).click();
    // The inbox answered it: it ran.
    await expect(asking).not.toContainText('Wants to use Bash');
    await openFromTile(window, allowed);
    await expect(screen(window)).toContainText('Removed dist.');
    await window.getByTestId('session-window').getByRole('button', { name: 'Back to its tile' }).click();

    const denied = await spawnNew(window, 'Clean up again');
    const second = item(window, denied.sessionId);
    await openInbox(window);
    await expect(second).toContainText('Wants to use Bash');
    await second.getByRole('button', { name: 'Deny' }).click();
    await expect(second).not.toContainText('Wants to use Bash');
    await openFromTile(window, denied);
    await expect(screen(window)).toContainText('Okay, I left dist alone.');
  });
});

test('a permission asked by the Captain, loose on the board in no zone, reaches the inbox and can be answered there', async () => {
  await withInbox(scratch('permission'), async (window) => {
    const captain = await window.evaluate(() => self.agentBoard.agents.startMaster({ harness: 'claude', cols: 120, rows: 32 }));
    expect(captain).toMatchObject({ master: true, zoneId: null });
    const asking = item(window, captain.sessionId);
    await openInbox(window);
    await expect(asking).toContainText('Wants to use Bash');
    await expect(count(window)).toHaveAttribute('data-count', '1');
    await asking.getByRole('button', { name: 'Allow' }).click();
    await expect(asking).not.toContainText('Wants to use Bash');
  });
});

test("a permission asked by the Captain can be answered from the Captain's panel too", async () => {
  await withInbox(scratch('permission'), async (window) => {
    const captain = await window.evaluate(() => self.agentBoard.agents.startMaster({ harness: 'claude', cols: 120, rows: 32 }));
    await window.getByTestId('master-button').click();
    const row = window.getByTestId('master-for-you-item').filter({ hasText: captain.name });
    await expect(row).toContainText('Wants to use Bash');
    await row.getByRole('button', { name: `Allow Bash for ${captain.name}` }).click();
    await expect(row).toHaveCount(0);
  });
});

test('a permission asked by a plain agent loose on the board, in no zone, reaches the inbox and can be answered there', async () => {
  const setup = scratch('permission');
  await withInbox(setup, async (window) => {
    const sessionId = await window.evaluate(
      (path) => self.agentBoard.agents.start({ zoneId: null, harness: 'claude', repo: { path }, prompt: 'Clean up', position: { x: 2400, y: 1600 }, cols: 120, rows: 32 }),
      setup.repo,
    );
    const asking = item(window, sessionId);
    await openInbox(window);
    await expect(asking).toContainText('Wants to use Bash');
    await asking.getByRole('button', { name: 'Allow' }).click();
    await expect(asking).not.toContainText('Wants to use Bash');
  });
});

test("a long tool input is clamped in the Captain's panel, so Allow and Deny stay in view until it is shown whole", async () => {
  await withInbox(scratch('long-permission'), async (window) => {
    const captain = await window.evaluate(() => self.agentBoard.agents.startMaster({ harness: 'claude', cols: 120, rows: 32 }));
    await window.getByTestId('master-button').click();
    const panel = window.getByTestId('master-panel');
    const row = panel.getByTestId('master-for-you-item').filter({ hasText: captain.name });
    const allow = row.getByRole('button', { name: `Allow Bash for ${captain.name}` });
    await expect(allow).toBeInViewport();
    await expect(row.getByRole('button', { name: `Deny Bash for ${captain.name}` })).toBeInViewport();
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    const input = row.getByTestId('inbox-tool-input');
    await row.getByRole('button', { name: 'Show all' }).click();
    await expect(input).toHaveAttribute('data-open', 'true');
    // Every character of it is there, its end a scroll away in its own box.
    const asked = await window.evaluate(async (sessionId) => (await self.agentBoard.agents.list()).find((each) => each.sessionId === sessionId)?.permissions[0]?.toolInput, captain.sessionId);
    const { command } = asked as { command: string };
    expect(command.length).toBeGreaterThan(300);
    expect(await input.textContent()).toBe(command);
    // From the keyboard: the box is the stop before its button, and End reaches the command's end, with the answers in view.
    await window.keyboard.press('Shift+Tab');
    await expect(input).toBeFocused();
    await window.keyboard.press('End');
    await expect.poll(() => input.evaluate((element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 1)).toBe(true);
    await expect(allow).toBeInViewport({ ratio: 1 });
    await expect(row.getByRole('button', { name: `Deny Bash for ${captain.name}` })).toBeInViewport({ ratio: 1 });
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await row.getByRole('button', { name: 'Show less' }).click();
    await allow.click();
    await expect(row).toHaveCount(0);
  });
});

test("an edit in the Captain's panel is its path and how many lines change, and opens to its last line with Allow and Deny in view", async () => {
  await withInbox(scratch('edit-permission'), async (window) => {
    const captain = await window.evaluate(() => self.agentBoard.agents.startMaster({ harness: 'claude', cols: 120, rows: 32 }));
    await window.getByTestId('master-button').click();
    const row = window.getByTestId('master-panel').getByTestId('master-for-you-item').filter({ hasText: captain.name });
    const input = row.getByTestId('inbox-tool-input');
    await expect(input).toHaveText('src/deploy.ts · Replaces every match in the file');
    await expect(row.getByText('+40 −2', { exact: true })).toBeInViewport({ ratio: 1 });
    await row.getByRole('button', { name: 'Show all' }).click();
    const last = input.locator('.chat-diff-added').last();
    await expect(last).toContainText("} publish('everything');");
    await expect(last).not.toBeInViewport();
    await window.keyboard.press('Shift+Tab');
    await expect(input).toBeFocused();
    await window.keyboard.press('End');
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(row.getByRole('button', { name: `Allow Edit for ${captain.name}` })).toBeInViewport({ ratio: 1 });
    await expect(row.getByRole('button', { name: `Deny Edit for ${captain.name}` })).toBeInViewport({ ratio: 1 });
  });
});

test("a Claude agent's permission prompt stays answerable in the inbox long after the short hold, with its window never opened", async () => {
  await withInbox(
    scratch('permission'),
    async (window) => {
      const agent = await spawnNew(window, 'Clean up');
      const asking = item(window, agent.sessionId);
      await openInbox(window);
      await expect(asking).toContainText('Wants to use Bash');
      // Well past the short hold a Claude subagent's prompt gets: Claude asks in its terminal at the same time, so it is held on.
      await window.waitForTimeout(1_500);
      await expect(asking.getByTestId('inbox-prompt')).toHaveAttribute('data-held', 'true');
      await expect(asking.getByRole('button', { name: 'Deny' })).toBeVisible();
      await expect(asking).not.toContainText('Asking in its terminal now');

      await asking.getByRole('button', { name: 'Allow' }).click();
      await expect(count(window)).toHaveAttribute('data-count', '0');
      await openFromTile(window, agent);
      await expect(screen(window)).toContainText('Removed dist.');
    },
    { AGENT_BOARD_PERMISSION_HOLD_MS: '200' },
    // Its turn ends as soon as the prompt is answered: only explicit requests count, or the finished turn would too.
    true,
  );
});

test("a Claude agent's permission prompt answered in its terminal instead leaves the inbox", async () => {
  await withInbox(
    scratch('permission'),
    async (window, app) => {
      const agent = await spawnNew(window, 'Clean up');
      const asking = item(window, agent.sessionId);
      await openInbox(window);
      await expect(asking.getByRole('button', { name: 'Allow' })).toBeVisible();

      await asking.getByRole('button', { name: 'Open' }).click();
      await expect(screen(window)).toContainText('(y/n)');
      await expect(window.getByTestId('held-prompts-notice')).toHaveCount(0);
      await window.getByTestId('session-terminal').click();
      await window.keyboard.type('y');
      await window.keyboard.press('Enter');
      await expect(screen(window)).toContainText('Removed dist.');
      await expect(count(window)).toHaveAttribute('data-count', '0');
      // The click in its terminal marks the prompt seen, which empties the count too: the row itself must be gone.
      await openInbox(window, app);
      await expect(asking).toHaveCount(0);
    },
    {},
    // Its turn ends as soon as the prompt is answered: only explicit requests count, or the finished turn would too.
    true,
  );
});

test("Claude's question dialog shows in Needs you as the quick ask with no Allow, and picking an option there answers Claude's own dialog", async () => {
  await withInbox(
    scratch('ask-questions'),
    async (window) => {
      const agent = await spawnNew(window, 'Set up the build');
      const asking = item(window, agent.sessionId);
      await expect(count(window)).toHaveAttribute('data-count', '1');
      const onTile = tile(window).and(window.locator(`[data-session-id="${agent.sessionId}"]`));
      await expect(onTile.getByTestId('ask-chip')).toBeVisible();

      await openInbox(window);
      const dialog = asking.getByTestId('dialog-quick-ask');
      await expect(dialog).toContainText('Which cache should the build use?');
      await expect(dialog.locator('.quick-ask-option .quick-ask-label')).toHaveText(['RedisShared across machines', /^In memory/]);
      await expect(dialog.getByTestId('quick-ask-where')).toContainText("In Claude's dialog");
      await expect(asking.getByRole('button', { name: /^(Allow|Deny)/ })).toHaveCount(0);

      // Picking an option answers Claude's held hook: its dialog takes the answer, and nothing is typed into its terminal.
      await dialog.locator('.quick-ask-option', { hasText: 'Redis' }).click();
      await expect(count(window)).toHaveAttribute('data-count', '0');
      await openFromTile(window, agent);
      await expect(sessionWindow(window)).toBeVisible();
      await expect(screen(window)).toContainText('Going with Redis.');
    },
    {},
    true,
  );
});

test("two subagents asking at once each get a row in the inbox, answered on their own, and the agent's terminal says why it waits", async () => {
  await withInbox(scratch('subagent-permission'), async (window) => {
    const agent = await spawnNew(window, 'Clean up');
    const asking = item(window, agent.sessionId);
    const prompts = asking.getByTestId('inbox-prompt');
    await openInbox(window);
    await expect(prompts).toHaveCount(2);
    await expect(prompts.first()).toContainText('Its general-purpose subagent wants to use Bash');

    // Its terminal shows no prompt while the inbox holds them, and says so.
    await asking.getByRole('button', { name: 'Open' }).click();
    await expect(window.getByTestId('held-prompts-notice')).toContainText('held for an answer in the Needs you inbox');
    await window.getByTestId('session-window').getByRole('button', { name: 'Back to its tile' }).click();

    await openInbox(window);
    await prompts.filter({ hasText: 'rm -rf build' }).getByRole('button', { name: 'Deny' }).click();
    await expect(prompts).toHaveCount(1);
    await expect(prompts).toContainText('rm -rf dist');
    await expect(asking).toHaveAttribute('data-state', 'needs-permission');
    await prompts.getByRole('button', { name: 'Allow' }).click();
    await expect(prompts).toHaveCount(0);

    await openFromTile(window, agent);
    await expect(screen(window)).toContainText('Both workers are done.');
    await expect(screen(window)).toContainText('Removed dist.');
    await expect(screen(window)).toContainText('Left build alone.');
    await expect(screen(window)).not.toContainText('(y/n)');
    await expect(window.getByTestId('held-prompts-notice')).toHaveCount(0);
  });
});

test('three quick presses of Allow answer only the prompt pressed, not the one that moves up under the pointer', async () => {
  await withInbox(scratch('subagent-permission'), async (window) => {
    const agent = await spawnNew(window, 'Clean up');
    const prompts = item(window, agent.sessionId).getByTestId('inbox-prompt');
    await openInbox(window);
    await expect(prompts).toHaveCount(2);
    await prompts.first().getByRole('button', { name: 'Allow' }).click({ clickCount: 3, delay: 40 });
    // Long enough for another press's answer to have been taken.
    await window.waitForTimeout(1_000);
    await expect(prompts).toHaveCount(1);
    await prompts.getByRole('button', { name: 'Allow' }).click();
    await expect(prompts).toHaveCount(0);
  });
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();

/** The moment Undo has, shortened from 10 s for these tests. */
const ACCEPT_MS = 1_500;

/**
 * Starts an agent, commits a change in its worktree, opens its pull request #35, green, on the fake GitHub, and runs
 * `body` with Needs you open on its row. `merges` gives each `gh pr merge` run so far.
 */
async function withChanges(body: (window: Page, agent: Agent, head: string, merges: () => string[]) => Promise<void>): Promise<void> {
  const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, pullRequests: [] });
  const setup = scratch('waiting');
  git(setup.repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
  try {
    await withInbox(
      setup,
      async (window) => {
        const agent = await spawnNew(window, 'Tidy the docs');
        await expect.poll(async () => (await latestAgent(window, agent)).state, { timeout: TURN_MS }).toBe('waiting');
        writeFileSync(join(agent.worktree, 'docs.md'), '# Docs\n');
        git(agent.worktree, 'add', '.');
        git(agent.worktree, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'Tidy the docs');
        const head = git(agent.worktree, 'rev-parse', 'HEAD');
        github.setState({
          ...FAKE_GITHUB_STATE,
          pullRequests: [
            {
              repo: 'acme/app',
              number: 35,
              title: 'Tidy the docs',
              headRefName: agent.branch,
              headRefOid: head,
              state: 'OPEN',
              isDraft: false,
              statusCheckRollup: [{ __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' }],
              author: 'octocat',
            },
          ],
        });
        await openInbox(window);
        await expect(item(window, agent.sessionId)).toHaveAttribute('data-kind', 'accept', { timeout: TURN_MS });
        await body(window, agent, head, () => github.calls().map((call) => call.args.join(' ')).filter((call) => call.startsWith('pr merge')));
      },
      { AGENT_BOARD_GH: github.gh, AGENT_BOARD_PULL_REQUEST_POLL_MS: '200', AGENT_BOARD_ACCEPT_AFTER_MS: String(ACCEPT_MS) },
      true,
    );
  } finally {
    github.dispose();
  }
}

test('changes ready to accept: Accept changes waits a moment, Undo then merges nothing, and left alone it merges at the commit shown', async () => {
  await withChanges(async (window, agent, head, merges) => {
    const ready = item(window, agent.sessionId);
    // Its title is its name here, so the line doesn't say it twice.
    await expect(ready.getByTestId('inbox-accept-line')).toHaveText('Pull request #35 is ready to merge.');
    const accept = ready.getByRole('button', { name: `Accept ${agent.name}'s changes` });
    await expect(accept).toBeEnabled({ timeout: TURN_MS });
    await expect(ready.getByTestId('inbox-accept-why')).toHaveText(`Squash-merges it, then closes ${agent.name}, removes its worktree and deletes ${agent.branch}.`);

    // Undo inside the moment: nothing is merged, and Accept is back.
    await accept.click();
    await expect(ready.getByTestId('inbox-accept-wait')).toContainText('Merging in');
    await ready.getByRole('button', { name: `Undo accepting ${agent.name}'s changes` }).click();
    await expect(accept).toBeEnabled();
    await window.waitForTimeout(ACCEPT_MS + 1_000);
    expect(merges()).toEqual([]);

    // Left alone, it merges at the commit shown, with the clean-up last used here (all of it, the first time).
    await accept.click();
    await expect.poll(merges, { timeout: TURN_MS }).toEqual([`pr merge 35 --repo acme/app --squash --match-head-commit ${head}`]);
    await expect(ready).toHaveCount(0, { timeout: TURN_MS });
  });
});

test('Accept changes takes no press of a run that began on something else, and a double press on it is not undone', async () => {
  await withChanges(async (window, agent, _head, merges) => {
    const ready = item(window, agent.sessionId);
    const accept = ready.getByRole('button', { name: `Accept ${agent.name}'s changes` });
    await pressThen(window, ready.getByTestId('inbox-accept-line'), accept);
    await expect(ready.getByTestId('inbox-accept-wait')).toHaveCount(0);
    expect(merges()).toEqual([]);
    // The second press of a double on it lands on Undo, in its place, and undoes nothing.
    await accept.click();
    const undo = (await ready.getByRole('button', { name: `Undo accepting ${agent.name}'s changes` }).boundingBox())!;
    await window.mouse.move(undo.x + undo.width / 2, undo.y + undo.height / 2);
    await pressAgain(window);
    await expect.poll(merges, { timeout: TURN_MS }).toHaveLength(1);
  });
});

test('Continue on credits takes no press of a run that began on something else, and the next one it does', async () => {
  await withInbox(
    scratch('rate-limit'),
    async (window) => {
      const agent = await spawnNew(window, 'Fix the tests');
      const state = async () => (await latestAgent(window, agent)).state;
      await expect.poll(state, { timeout: TURN_MS }).toBe('rate-limited');
      await openInbox(window);
      const limited = item(window, agent.sessionId);
      const credits = limited.getByRole('button', { name: 'Continue on credits' });
      await pressThen(window, limited.getByTestId('inbox-problem-line'), credits);
      expect(await state()).toBe('rate-limited');
      await credits.click();
      await expect.poll(state, { timeout: TURN_MS }).not.toBe('rate-limited');
    },
    { FAKE_HARNESS_RATE_LIMIT_SCREEN: 'menu-credits-first' },
  );
});

test("Trust folder takes no press of a run that began on something else, and the next one it does", async () => {
  await withInbox(
    scratch('waiting'),
    async (window) => {
      const agent = await spawnNew(window, 'Pick a database');
      const folder = async () => (await latestAgent(window, agent)).trustFolder;
      await expect.poll(folder, { timeout: TURN_MS }).not.toBeNull();
      await openInbox(window);
      const row = item(window, agent.sessionId);
      const trust = row.getByRole('button', { name: `Trust ${agent.name}'s folder` });
      await pressThen(window, row.getByTestId('inbox-flag'), trust);
      expect(await folder()).not.toBeNull();
      await trust.click();
      await expect.poll(folder, { timeout: TURN_MS }).toBeNull();
    },
    { FAKE_HARNESS_TRUST_SCREEN: '1' },
  );
});

test('an accept is dropped, merging nothing, when the agent is sent more work before its moment comes', async () => {
  await withChanges(async (window, agent, _head, merges) => {
    const accept = item(window, agent.sessionId).getByRole('button', { name: `Accept ${agent.name}'s changes` });
    await expect(accept).toBeEnabled({ timeout: TURN_MS });
    const finished = (await latestAgent(window, agent)).finishedAt;
    await accept.click();
    // The user replies instead: the agent takes another turn, and its row (with Undo) may leave the list meanwhile.
    await window.evaluate(({ sessionId }) => self.agentBoard.agents.answer(sessionId, 'Also bump the version'), { sessionId: agent.sessionId });
    await expect.poll(async () => (await latestAgent(window, agent)).finishedAt, { timeout: TURN_MS }).not.toBe(finished);
    await window.waitForTimeout(ACCEPT_MS + 1_000);
    expect(merges()).toEqual([]);
    await expect(window.getByText(`Didn't merge #35: ${agent.name} has moved on since you accepted it.`)).toBeVisible();
  });
});

test('an agent that crashed is listed as a problem, saying so, until it is dismissed', async () => {
  await withInbox(
    scratch('crash'),
    async (window) => {
      const agent = await spawnNew(window, 'Do the work');
      await expect.poll(async () => (await latestAgent(window, agent)).state, { timeout: TURN_MS }).toBe('failed');
      await openInbox(window);
      const problem = item(window, agent.sessionId);
      await expect(problem).toHaveAttribute('data-kind', 'problem');
      await expect(problem.getByTestId('inbox-problem-line')).toHaveText(/^It stopped with an error/);
      // Opening it doesn't get it going again, so it stays listed until it is dismissed.
      await problem.getByRole('button', { name: `Open ${agent.name}` }).click();
      await expect(sessionWindow(window)).toBeVisible();
      await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();
      await openInbox(window);
      // A row's Dismiss shows only while the row is hovered or focused.
      await problem.hover();
      await problem.getByRole('button', { name: `Dismiss ${agent.name}'s request` }).click();
      await expect(problem).toHaveCount(0);
    },
    {},
    true,
  );
});
