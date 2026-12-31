import { expect, type Page } from '@playwright/test';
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
