import { expect, type Locator, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { CHAT_LOOKS, closeChatView, launch, openChatView, sessionWindow, spawnAgent, tile, TURN_MS } from './agent-helpers.ts';
import { openSettings, settingsSection } from './settings-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

// The chat shows Claude Code's live states in the look picked for every chat, and answers what waits on the user
// where it shows. The fake claude's `orchestrate` scenario plays each state by its prompt; nothing here answers for the
// user but the clicks.

/** Opens the agent named `name`'s session window on its chat, and returns the chat's frame. */
async function openChat(window: Page, name: string): Promise<Locator> {
  await tile(window).filter({ hasText: name }).dblclick();
  await sessionWindow(window).getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
  return sessionWindow(window).getByTestId('chat-frame');
}

async function closeChat(window: Page): Promise<void> {
  await window.getByRole('button', { name: 'Close session window' }).click();
  await expect(sessionWindow(window)).toBeHidden();
}

/** Picks Hover in Settings › Agents › Chat, with no window open: the six looks in order, Folded the app's own. */
async function pickHoverInSettings(window: Page): Promise<void> {
  const settings = await openSettings(window, 'agents.chat');
  const choices = settingsSection(settings, 'Chat').getByRole('radiogroup', { name: 'Chat look' });
  await expect(choices.getByRole('radio')).toHaveCount(CHAT_LOOKS.length);
  for (const [at, look] of CHAT_LOOKS.entries()) await expect(choices.getByRole('radio').nth(at)).toHaveAccessibleName(new RegExp(`^${look}`));
  await expect(choices.getByRole('radio', { name: /^Folded/ })).toBeChecked();
  await choices.getByText('Hover', { exact: true }).click();
  await expect(choices.getByRole('radio', { name: /^Hover/ })).toBeChecked();
}

for (const look of ['Column', 'Hover'] as const) {
  test(`in the ${look} look, the chat shows a permission prompt, a plan, a usage limit and a subagent, and answers them where they show`, async () => {
    const { dir, repo, env } = scratch('orchestrate');
    const dataDir = tempDataDir();
    // Hover starts from the app's own look, not the one the other specs set.
    const own: Record<string, string> = look === 'Hover' ? { AGENT_BOARD_CHAT_LOOK: '' } : {};
    // Claude's rate-limit menu with its usage-credits row first: Continue on credits closes it, picking no row.
    let { app, window } = await launch(dataDir, { ...env, ...own, FAKE_HARNESS_RATE_LIMIT_SCREEN: 'menu-credits-first' });
    try {
      await pickFolderNext(app, repo);
      await browseForZone(window);

      // A permission prompt, allowed from the chat: the turn goes on and ends, done.
      await spawnAgent(window, 'monorepo', 'Ask permission', { name: 'asker' });
      if (look === 'Hover') await pickHoverInSettings(window);
      let chat = await openChat(window, 'asker');
      await expect(chat).toHaveAttribute('data-style', look.toLowerCase());
      // View over the chat has the same choice, and every chat follows it.
      const menu = await openChatView(sessionWindow(window));
      await expect(menu.getByRole('radio', { name: look })).toBeChecked();
      await closeChatView(menu);
      const live = chat.getByTestId('chat-live');
      await expect(live).toHaveAttribute('data-live', 'permission', { timeout: TURN_MS });
      await expect(live).toContainText('Claude wants to run a command');
      await live.getByRole('button', { name: 'Allow Bash' }).click();
      await expect(live).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
      await expect(live).toContainText('Done');
      await closeChat(window);

      // A plan: Open plan shows it in the window's Plan tab, and Approve answers it in place.
      await spawnAgent(window, 'monorepo', 'Plan: Cache the product pages', { name: 'planner' });
      chat = await openChat(window, 'planner');
      await expect(chat.getByTestId('chat-live')).toHaveAttribute('data-live', 'plan', { timeout: TURN_MS });
      await expect(chat.getByTestId('chat-live')).toContainText('Cache the product pages');
      if (look === 'Column') {
        await chat.getByTestId('chat-live').getByRole('button', { name: 'Approve' }).click();
        await expect(chat.getByTestId('chat-live')).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
        await expect(chat.getByTestId('chat-assistant').last()).toContainText('approved');
      } else {
        await chat.getByTestId('chat-live').getByRole('button', { name: 'Open plan' }).click();
        await expect(sessionWindow(window).getByTestId('plan-view')).toBeVisible();
      }
      await closeChat(window);

      // A question: answered with one of its options, or in the user's own words.
      await spawnAgent(window, 'monorepo', 'Ask: Which cache should the product pages use? | Redis | In-memory LRU', { name: 'questioner' });
      chat = await openChat(window, 'questioner');
      const asking = chat.getByTestId('chat-live');
      await expect(asking).toHaveAttribute('data-live', 'ask', { timeout: TURN_MS });
      await expect(asking).toContainText('Which cache should the product pages use?');
      if (look === 'Hover') {
        await asking.getByRole('textbox', { name: 'Your answer' }).fill('Memcached');
        await asking.getByRole('button', { name: 'Reply', exact: true }).click();
      } else {
        await asking.getByRole('button', { name: 'Redis' }).click();
      }
      await expect(asking).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
      await expect(chat.getByTestId('chat-assistant').last()).toContainText(look === 'Hover' ? 'Memcached' : 'Redis');
      await closeChat(window);

      // A usage limit, moved on from the chat with Continue on credits.
      await spawnAgent(window, 'monorepo', 'Hit the rate limit', { name: 'limited' });
      chat = await openChat(window, 'limited');
      await expect(chat.getByTestId('chat-live')).toHaveAttribute('data-live', 'rate-limited', { timeout: TURN_MS });
      await expect(chat.getByTestId('chat-live')).toContainText('Usage limit');
      await chat.getByTestId('chat-live').getByRole('button', { name: 'Continue on credits' }).click();
      await expect(chat.getByTestId('chat-live')).not.toHaveAttribute('data-live', 'rate-limited', { timeout: TURN_MS });
      await closeChat(window);

      // Thinking, then a subagent: the call opens to the subagent's own conversation.
      await spawnAgent(window, 'monorepo', 'Think, then send a subagent', { name: 'explorer' });
      chat = await openChat(window, 'explorer');
      await expect(chat.getByTestId('chat-assistant').last()).toHaveText('The explorer found where sessions are created.', { timeout: TURN_MS });
      await expect(chat.getByTestId('chat-thinking')).toHaveCount(1);
      await expect(chat.getByTestId('chat-live')).toHaveAttribute('data-live', 'done');
      const call = chat.getByTestId('chat-tool').filter({ hasText: 'Explore' });
      await expect(call).toHaveAttribute('data-status', 'done');
      await call.getByTestId('chat-tool-line').click();
      await expect(chat.getByTestId('chat-subagent')).toContainText('Sessions are created in src/daemon/sessions.ts.');
      // Its thinking keeps its text, folded under it.
      const thinking = chat.getByTestId('chat-thinking');
      await thinking.getByRole('button').click();
      await expect(thinking).toContainText('an explorer can find where');
      await closeChat(window);

      // The look picked outlasts a relaunch.
      await app.close();
      ({ app, window } = await launch(dataDir, { ...env, ...own }));
      const settings = await openSettings(window, 'agents.chat');
      await expect(settingsSection(settings, 'Chat').getByRole('radiogroup', { name: 'Chat look' }).getByRole('radio', { name: new RegExp(`^${look}`) })).toBeChecked();
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
