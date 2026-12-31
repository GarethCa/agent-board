import { expect, type Locator, type Page } from '@playwright/test';
import { agents, sessionWindow, spawnAgent, tile, TURN_MS, withApp } from './agent-helpers.ts';
import { test } from './launch.ts';
import { scratch } from './scratch.ts';

/** Allows the one thing the one agent asks. */
async function allow(page: Page): Promise<void> {
  const [agent] = await agents(page);
  await page.evaluate(([sessionId, promptId]) => window.agentBoard.agents.decidePermission(sessionId, promptId, { behavior: 'allow' }), [agent!.sessionId, agent!.permissions[0]!.id] as const);
}

test("an agent's subagents stand on its message box: what each is doing in a box over it, the one that needs you marked, and one that finished goes", async () => {
  await withApp(
    async (window) => {
      // The scout works on; the cleaner asks before its one command.
      await spawnAgent(window, 'monorepo', 'Clean up', { name: 'cleaner' });
      await tile(window).filter({ hasText: 'cleaner' }).dblclick();
      const session = sessionWindow(window);
      await session.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();

      const robots = session.getByRole('group', { name: 'Subagents' }).getByRole('button');
      await expect(robots).toHaveCount(2, { timeout: TURN_MS });
      const scout = robots.and(session.getByRole('button', { name: /^Map the build folder: / }));
      const cleaner = robots.and(session.getByRole('button', { name: /^Remove build: / }));
      await expect(cleaner).toHaveAccessibleName(/^Remove build: Needs you/, { timeout: TURN_MS });
      await expect(cleaner).toHaveAttribute('data-needs', 'true');
      await expect(scout).not.toHaveAttribute('data-needs');

      // Pointed at: the box over it, and gone with the pointer.
      const box = window.getByTestId('subagent-box').first();
      await scout.hover();
      await expect(box).toContainText('Map the build folder');
      await session.getByTestId('chat-frame').hover();
      await expect(window.getByTestId('subagent-box')).toHaveCount(0);

      // By keyboard: the arrows go between them.
      await scout.focus();
      await expect(box).toContainText('Map the build folder');
      const first = await robots.first().getAttribute('data-robot');
      const scoutIsFirst = (await scout.getAttribute('data-robot')) === first;
      await window.keyboard.press(scoutIsFirst ? 'ArrowRight' : 'ArrowLeft');
      await expect(cleaner).toBeFocused();
      await expect(box).toContainText('Remove build');

      // The message box takes nothing while it asks, so Escape shuts the box alone, and the keyboard stays.
      await window.keyboard.press('Escape');
      await expect(window.getByTestId('subagent-box')).toHaveCount(0);
      await expect(cleaner).toBeFocused();
      await expect(session).toBeVisible();

      // Answered, it finishes and ticks, and stays past its tick while it has the keyboard. Then it leaves, and the scout stays.
      await allow(window);
      await expect(cleaner).toHaveAccessibleName(/^Remove build: Done/, { timeout: TURN_MS });
      // Its tick is 5 s and its fade 1.6 s.
      await window.waitForTimeout(7_000);
      await expect(cleaner).toBeFocused();
      const field = session.getByLabel('Message to the agent');
      await field.focus();
      await expect(robots).toHaveCount(1, { timeout: TURN_MS });

      // Escape shuts the box and goes back to the message, which can be written again now nothing is asked.
      await scout.focus();
      await expect(box).toContainText('Map the build folder');
      await window.keyboard.press('Escape');
      await expect(window.getByTestId('subagent-box')).toHaveCount(0);
      await expect(field).toBeFocused();
      await expect(session).toBeVisible();
    },
    { setup: scratch('subagent-ask'), env: { FAKE_HARNESS_SUBAGENT_WORK_MS: '600000', AGENT_BOARD_PERMISSION_HOLD_MS: '120000' } },
  );
});

test("a press of a robot opens that subagent's output, with what it asks answered there and nowhere else at once", async () => {
  await withApp(
    async (window) => {
      await spawnAgent(window, 'monorepo', 'Clean up', { name: 'cleaner' });
      await tile(window).filter({ hasText: 'cleaner' }).dblclick();
      const session = sessionWindow(window);
      await session.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
      const robots = session.getByRole('group', { name: 'Subagents' }).getByRole('button');
      await expect(robots).toHaveCount(2, { timeout: TURN_MS });
      const scout = robots.and(session.getByRole('button', { name: /^Map the build folder: / }));
      const cleaner = robots.and(session.getByRole('button', { name: /^Remove build: / }));
      const asked = session.getByTestId('chat-frame').getByRole('button', { name: 'Allow Bash' });
      await expect(asked).toBeVisible({ timeout: TURN_MS });
      const waiting = async () => (await agents(window))[0]!.permissions.length;

      // Its box is over the message box, with the question, which leaves the chat. The bar that points at the chat's stays away.
      const box = window.getByTestId('subagent-open');
      await cleaner.click();
      await expect(box.getByRole('button', { name: 'Allow Bash' })).toBeVisible();
      await expect(box.getByTestId('subagent-ask')).toContainText('rm -rf build');
      await expect(asked).toHaveCount(0);
      await expect(session.getByTestId('agent-blocked-banner')).toHaveCount(0);
      await expect(window.getByTestId('subagent-box')).toHaveCount(0);
      const [over, field] = [await box.boundingBox(), await session.locator('.composer-field').boundingBox()];
      expect(over!.y + over!.height).toBeLessThanOrEqual(field!.y);

      // Escape shuts it, and the question is back in the chat.
      await window.keyboard.press('Escape');
      await expect(box).toHaveCount(0);
      await expect(asked).toBeVisible();
      await expect(session).toBeVisible();

      // Return opens it from the keyboard, and another Return answers nothing.
      await cleaner.focus();
      await window.keyboard.press('Enter');
      await expect(box.getByTestId('subagent-output')).toBeFocused();
      await window.keyboard.press('Enter');
      expect(await waiting()).toBe(1);

      // Allowed there, it goes on, and its answer comes in the same box.
      await box.getByRole('button', { name: 'Allow Bash' }).click();
      await expect.poll(waiting).toBe(0);
      await expect(box.getByTestId('subagent-output')).toContainText('Removed build.', { timeout: TURN_MS });
      await expect(asked).toHaveCount(0);

      // Another robot's output takes its place, and stays while a message is written.
      await scout.click();
      await expect(box.getByTestId('subagent-output')).toContainText('Map the build folder');
      const message = session.getByLabel('Message to the agent');
      await message.click();
      await message.pressSequentially('And the docs');
      await expect(box).toBeVisible();

      // A press on the chat shuts it.
      await session.getByTestId('chat-frame').click({ position: { x: 5, y: 5 } });
      await expect(box).toHaveCount(0);
      await expect(session).toBeVisible();
    },
    { setup: scratch('subagent-ask'), env: { FAKE_HARNESS_SUBAGENT_WORK_MS: '600000', AGENT_BOARD_PERMISSION_HOLD_MS: '120000' } },
  );
});

/** The chat of an agent whose subagents all ask at once, as `scenario` has them. */
async function asking(scenario: Parameters<typeof scratch>[0], count: number, check: (window: Page, chat: { session: Locator; waiting(): Promise<string[]> }) => Promise<void>): Promise<void> {
  await withApp(
    async (window) => {
      await spawnAgent(window, 'monorepo', 'Clean up', { name: 'cleaner' });
      await tile(window).filter({ hasText: 'cleaner' }).dblclick();
      const session = sessionWindow(window);
      await session.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
      const waiting = async () => (await agents(window))[0]!.permissions.map((prompt) => prompt.id);
      await expect.poll(async () => (await waiting()).length, { timeout: TURN_MS }).toBe(count);
      await check(window, { session, waiting });
    },
    { setup: scratch(scenario), env: { AGENT_BOARD_PERMISSION_HOLD_MS: '120000' } },
  );
}

/** Waits until `box` has stopped moving: it takes its place a frame after what is in it has changed. */
const atRest = (box: Locator) =>
  box.evaluate(async (element) => {
    for (let last = NaN, now = element.getBoundingClientRect().bottom; now !== last; now = element.getBoundingClientRect().bottom) {
      last = now;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  });

/** Long enough for a second press's answer to have been taken. */
const TAKEN_MS = 1_000;

test("a double press on the chat's Allow with a subagent's box open leaves that one's question unanswered", async () => {
  await asking('subagent-permission', 2, async (window, { session, waiting }) => {
    const inChat = session.getByTestId('chat-frame').getByRole('button', { name: 'Allow Bash' });
    // With the first one's box open, the chat asks for the other, and the press that answers it brings the first back.
    const [first] = (await agents(window))[0]!.permissions;
    await session.locator(`[data-robot="${first!.subagent!.id}"]`).click();
    await expect(window.getByTestId('subagent-ask')).toBeVisible();
    await inChat.dblclick({ delay: 40 });
    await expect(window.getByTestId('subagent-open')).toHaveCount(0);
    await window.waitForTimeout(TAKEN_MS);
    expect(await waiting()).toEqual([first!.id]);

    // The press left it ready: one of its own answers it.
    await inChat.click();
    await expect.poll(waiting).toEqual([]);
  });
});

test("three quick presses of the chat's Allow leave the question that takes its place unanswered", async () => {
  await asking('subagent-permission', 2, async (window, { session, waiting }) => {
    await session.getByTestId('chat-frame').getByRole('button', { name: 'Allow Bash' }).click({ clickCount: 3, delay: 40 });
    await window.waitForTimeout(TAKEN_MS);
    expect(await waiting()).toHaveLength(1);
  });
});

test("a double press on a row of all the subagents doesn't answer what that one asks", async () => {
  await asking('subagents-asking', 15, async (window, { session, waiting }) => {
    const box = window.getByTestId('subagent-open');
    const allow = box.getByRole('button', { name: 'Allow Bash' });
    await session.getByTestId('subagent-row-more').click();
    const rows = box.locator('.subagent-open-row');

    // Where a row's Allow comes, so a double press there on the list lands its second on it.
    await rows.last().click();
    await expect(allow).toBeVisible();
    await atRest(box);
    const at = (await allow.boundingBox())!;
    const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
    await box.getByRole('button', { name: /^All / }).click();
    await expect(rows).toHaveCount(14);
    await atRest(box);
    const onRow = await window.evaluate(([left, top]) => document.elementFromPoint(left!, top!)?.closest('.subagent-open-row') !== null, [x, y]);
    expect(onRow).toBe(true);
    await window.mouse.dblclick(x, y, { delay: 40 });
    await expect(allow).toBeVisible();
    await window.waitForTimeout(TAKEN_MS);
    expect(await waiting()).toHaveLength(15);
  });
});

test("a double press on Allow in a subagent's box answers one of the two things it asks", async () => {
  await asking('subagents-asking', 15, async (window, { session, waiting }) => {
    const box = window.getByTestId('subagent-open');
    const allow = box.getByRole('button', { name: 'Allow Bash' });
    await session.getByTestId('subagent-row-more').click();
    await box.locator('.subagent-open-row').filter({ hasText: /Remove part 1(?!\d)/ }).click();
    await allow.dblclick({ delay: 40 });
    await window.waitForTimeout(TAKEN_MS);
    expect(await waiting()).toHaveLength(14);
    await allow.click();
    await expect.poll(async () => (await waiting()).length).toBe(13);
  });
});
