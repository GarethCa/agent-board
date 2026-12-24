import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { agents, CHAT_LOOKS, closeChatView, ENVELOPE, launch, listFinishedTurns, openChatView, pickChatLook, sessionWindow, spawnAgent, tile, tileAction, transcriptIn, TURN_MS } from '../agent-helpers.ts';
import { test, pickFolderNext, removeDataDir, tempDataDir, browseForZone } from '../launch.ts';
import { RENDER_ARGS, RENDER_ENV, VIEWPORT, ignorePointer, pinFonts, pinRandomText, settle } from '../render.ts';
import { scratch } from '../scratch.ts';
import { crowdedPanel, LONG } from '../master-helpers.ts';
import { SHOT, needsBaselines, PACK_SHOTS, pinChatTimes, scrolledToEnd } from './shared.ts';
import { showTileParts } from '../settings-helpers.ts';

test.use({ viewport: null });

/** A look's name as its shots' files say it. */
const slugOf = (look: string) => look.toLowerCase().replace(' ', '-');

/** The state pill in the session window's header. */
function headerPill(page: Page) {
  return sessionWindow(page).locator('.session-window-head .session-window-head-status > .ui-pill');
}

/**
 * Waits for the session window's header to show the agent's state as its shot does: the pill's look (`state`, which is
 * `idle` for a turn already seen) and its word. The chat can show a turn's end a beat before the header hears the
 * agent's new state, and a shot taken between the two catches the old one.
 */
async function headerShows(page: Page, state: string, label: string): Promise<void> {
  const pill = headerPill(page);
  await expect(pill).toHaveAttribute('data-state', state, { timeout: TURN_MS });
  await expect(pill.locator('.ui-pill-label')).toHaveText(label);
}

/**
 * Takes the keyboard off the session window's View button, which has it once its menu has closed: its ring, its tooltip
 * and the header's Expand all would be in the shot. The button gets it a moment after the menu has gone, so this waits
 * for that first: a blur before it does nothing.
 */
async function leaveView(page: Page): Promise<void> {
  const view = sessionWindow(page).getByRole('button', { name: 'View', exact: true });
  await expect(view).toBeFocused();
  await view.blur();
  await expect(view).not.toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
}

/** Hides the session window's chat scrollbar, which shows for a moment after a scroll and then fades: a shot could catch it or not. */
async function hideChatScrollbar(page: Page): Promise<void> {
  await page.addStyleTag({ content: '.session-chat-view .chat-view { scrollbar-width: none; }' });
}

for (const { theme, scheme } of [{ theme: 'light', scheme: 'light' }, { theme: 'dark', scheme: 'dark' }, ...PACK_SHOTS] as const) {
  test(`the chat view in the ${theme} theme: Markdown replies, a folded run of tool calls and the message box`, async () => {
    const shot = theme === 'light' ? 'chat-markdown' : `${theme}-chat-markdown`;
    needsBaselines(shot);
    const { dir, repo, env } = scratch('markdown');
    const dataDir = tempDataDir();
    const { app, window } = await launch(
      dataDir,
      { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' },
      RENDER_ARGS,
    );
    await listFinishedTurns(window);
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: scheme });
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await spawnAgent(window, 'monorepo', 'Find the TODOs');
      await tile(window).dblclick();
      await sessionWindow(window).getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
      const chat = sessionWindow(window).getByTestId('chat-view');
      await expect(chat.getByTestId('chat-assistant').last()).toContainText('Found one TODO', { timeout: TURN_MS });
      const box = sessionWindow(window).getByRole('textbox', { name: 'Message to the agent' });
      await box.fill('Fix the TODO\nAdd a test');
      await box.press('Enter');
      await expect(chat.getByRole('heading', { name: 'The plan' })).toBeVisible({ timeout: TURN_MS });
      // A draft of two lines, so the box shows how it grows.
      await box.fill('Then open the pull request\nand link the issue');
      await expect(sessionWindow(window).getByTestId('chat-live')).toHaveAttribute('data-live', 'done');
      await headerShows(window, 'waiting', 'waiting for you');
      await pinRandomText(window);
      await pinChatTimes(window);
      // Off the header, which shows the chat's Expand all while the pointer is on it.
      await window.mouse.move(2, 2);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(sessionWindow(window)).toHaveScreenshot(`${shot}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const look of CHAT_LOOKS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`the chat's states in the ${look} look in the ${theme} theme, in a session window and in the Captain's panel`, async () => {
      const slug = slugOf(look);
      const prefix = theme === 'light' ? '' : 'dark-';
      // Hover is also shot with the pointer over its latest run of actions, open to their full detail.
      const pointed = `${prefix}chat-states-${slug}-pointed`;
      const shots = [`${prefix}chat-states-${slug}`, `${prefix}chat-states-${slug}-panel`, ...(look === 'Hover' ? [pointed] : [])];
      needsBaselines(...shots);
      const { dir, repo, env } = scratch('orchestrate');
      const dataDir = tempDataDir();
      // Each later prompt plays the scenario again by its words, as the first does.
      const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, FAKE_HARNESS_REPEAT: '1', AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
      try {
        await listFinishedTurns(window);
        await window.setViewportSize(VIEWPORT);
        await window.emulateMedia({ colorScheme: theme });
        await pinFonts(window);
        await hideChatScrollbar(window);
        await pickFolderNext(app, repo);
        await browseForZone(window);
        // Thinking and a subagent, then a held permission prompt: most of the states, done and live.
        await spawnAgent(window, 'monorepo', 'Think, then send a subagent');
        await tile(window).dblclick();
        await sessionWindow(window).getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
        await pickChatLook(sessionWindow(window), look);
        await leaveView(window);
        const chat = sessionWindow(window).getByTestId('chat-frame');
        await expect(chat.getByTestId('chat-live')).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
        const box = sessionWindow(window).getByRole('textbox', { name: 'Message to the agent' });
        await box.fill('Ask permission');
        await box.press('Enter');
        await expect(chat.getByTestId('chat-live')).toHaveAttribute('data-live', 'permission', { timeout: TURN_MS });
        await headerShows(window, 'needs-permission', 'needs permission');
        // The pointer off the View button it pressed, so its tooltip, shown or not by the time of the shot, is not in it.
        await window.mouse.move(VIEWPORT.width - 4, VIEWPORT.height / 2);
        await pinRandomText(window);
        await pinChatTimes(window);
        let restorePointer = await ignorePointer(window);
        await settle(window);
        await expect.soft(sessionWindow(window)).toHaveScreenshot(`${shots[0]}.png`, SHOT);
        await restorePointer();
        if (look === 'Hover') {
          // The pointer is the point here, so it is not ignored: on the run, the shot shows what it opens.
          const run = chat.getByTestId('chat-ruled').last();
          await run.hover();
          await expect(run.locator('.chat-call-time').first()).toHaveCSS('opacity', '1');
          await settle(window);
          await expect.soft(sessionWindow(window)).toHaveScreenshot(`${pointed}.png`, SHOT);
          await window.mouse.move(VIEWPORT.width - 4, VIEWPORT.height / 2);
        }
        // Denied from the chat, so nothing waits in the Captain's For you.
        await chat.getByTestId('chat-live').getByRole('button', { name: 'Deny Bash' }).click();
        await expect(chat.getByTestId('chat-live')).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
        await window.getByRole('button', { name: 'Close session window' }).click();

        // The Captain, its usage limit hit, in its panel.
        await window.getByTestId('master-button').click();
        await window.getByTestId('master-start').click();
        const panel = window.getByTestId('master-panel');
        await expect(panel.getByTestId('chat-live')).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
        const ask = panel.getByRole('textbox', { name: 'Message to the agent' });
        await ask.fill('Hit the rate limit');
        await ask.press('Enter');
        await expect(panel.getByTestId('chat-live')).toHaveAttribute('data-live', 'rate-limited', { timeout: TURN_MS });
        await window.addStyleTag({ content: '.master-panel * { scrollbar-width: none; }' });
        await pinRandomText(window);
        await pinChatTimes(window);
        restorePointer = await ignorePointer(window);
        // Its chat at its end, where it follows the conversation to, the usage limit's row in view.
        const log = panel.getByTestId('chat-view');
        await expect.poll(() => log.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThanOrEqual(1);
        // Then held at its very end, so a row that grew after the follow on a slow frame doesn't shift the shot a pixel.
        await scrolledToEnd(log);
        await settle(window);
        await expect.soft(panel).toHaveScreenshot(`${shots[1]}.png`, SHOT);
        await restorePointer();
      } finally {
        await app.close();
        await removeDataDir(dataDir);
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}

test("a failed call opened in Thread, the bar over a chat scrolled away from its prompt, a plan in Thread and Folded, and Column's words Narrow and Full", async () => {
  const shots = ['chat-failed-thread', 'chat-prompt-bar', 'chat-plan-thread', 'chat-plan-folded', 'chat-width-narrow', 'chat-width-full'];
  needsBaselines(...shots);
  const { dir, repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, FAKE_HARNESS_REPEAT: '1', AGENT_BOARD_APPEARANCE: 'light', SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
  try {
    await listFinishedTurns(window);
    await window.setViewportSize(VIEWPORT);
    await window.emulateMedia({ colorScheme: 'light' });
    await pinFonts(window);
    await hideChatScrollbar(window);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Get ready');
    await tile(window).dblclick();
    const session = sessionWindow(window);
    await session.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
    const chat = session.getByTestId('chat-frame');
    const live = chat.getByTestId('chat-live');
    const box = session.getByRole('textbox', { name: 'Message to the agent' });
    await expect(live).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
    const shoot = async (name: string) => {
      // The pointer off what it pressed last.
      await window.mouse.move(VIEWPORT.width - 4, VIEWPORT.height / 2);
      await pinRandomText(window);
      await pinChatTimes(window);
      const restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(session).toHaveScreenshot(`${name}.png`, SHOT);
      await restorePointer();
    };

    // A turn whose one call failed, written into the transcript: the fake agent's own calls all work.
    const said = (id: string, content: object) => ({ ...ENVELOPE, type: 'assistant', message: { id, type: 'message', role: 'assistant', model: 'fake', content: [content], stop_reason: 'end_turn' } });
    const heard = (content: unknown) => ({ ...ENVELOPE, type: 'user', message: { role: 'user', content } });
    const turn = [
      heard('Run the import again'),
      said('msg_import', { type: 'tool_use', id: 'toolu_import', name: 'Bash', input: { command: 'pnpm import' } }),
      heard([{ type: 'tool_result', tool_use_id: 'toolu_import', is_error: true, content: 'Exit code 1\nerror: the feed closed the connection after 812 rows' }]),
      said('msg_after', { type: 'text', text: 'The import stopped part of the way: **the feed closed the connection** after 812 rows. Nothing was saved, so it is safe to run again.' }),
    ];
    appendFileSync(transcriptIn(join(dir, 'home'), 'Claude'), turn.map((line) => `${JSON.stringify(line)}\n`).join(''));
    await expect(chat.getByTestId('chat-assistant').last()).toContainText('812 rows');
    await pickChatLook(session, 'Thread');
    await leaveView(window);
    const work = chat.getByTestId('chat-ruled').last();
    await work.getByTestId('chat-tool').filter({ hasText: 'pnpm import' }).getByTestId('chat-tool-line').click();
    await expect(work).toContainText('error: the feed closed the connection');
    await scrolledToEnd(chat.getByTestId('chat-view'));
    await shoot('chat-failed-thread');

    // A prompt, and the chat scrolled away from it: the bar says what waits.
    await pickChatLook(session, 'Column');
    await leaveView(window);
    await box.fill(Array.from({ length: 40 }, (_, line) => `Line ${line + 1} of it`).join('\n'));
    await box.press('Enter');
    await chat.getByTestId('chat-user').last().getByTestId('chat-user-more').click();
    await expect(live).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
    await box.fill('Ask permission');
    await box.press('Enter');
    await expect(live).toHaveAttribute('data-live', 'permission', { timeout: TURN_MS });
    await headerShows(window, 'needs-permission', 'needs permission');
    await chat.getByTestId('chat-view').evaluate((log) => log.scrollTo({ top: 0 }));
    const bar = session.getByTestId('agent-blocked-banner');
    await expect(bar).toContainText('Waiting on a permission prompt');
    await shoot('chat-prompt-bar');
    await bar.getByRole('button', { name: 'Show prompt' }).click();
    await live.getByRole('button', { name: 'Deny Bash' }).click();
    await expect(live).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });

    // A plan that waits on the user.
    await box.fill('Plan: Cache the product pages');
    await box.press('Enter');
    await expect(live).toHaveAttribute('data-live', 'plan', { timeout: TURN_MS });
    for (const look of ['Thread', 'Folded'] as const) {
      await pickChatLook(session, look);
      await leaveView(window);
      await scrolledToEnd(chat.getByTestId('chat-view'));
      await shoot(`chat-plan-${slugOf(look)}`);
    }

    // Column's words at the width its slider in the View menu sets: Narrow, then Full, the whole pane.
    await pickChatLook(session, 'Column');
    for (const [value, words, shot] of [['480', 'Narrow', 'chat-width-narrow'], ['1220', 'Full', 'chat-width-full']] as const) {
      const menu = await openChatView(session);
      const width = menu.getByRole('slider', { name: 'Width in full screen' });
      await width.fill(value);
      await expect(width).toHaveAttribute('aria-valuetext', words);
      await closeChatView(menu);
      await leaveView(window);
      await expect(chat.getByTestId('chat-view')).toHaveAttribute('data-width', '');
      await scrolledToEnd(chat.getByTestId('chat-view'));
      await shoot(shot);
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** What an agent's message says in the shots of it: long enough to fold in a narrow chat (the fake agent's input stops short of a kilobyte). */
const HANDED_OFF = [
  'Review is back on the pull request. Two things to fix before merge: the draft-clear path skips the unsent check, and the e2e waits on a fixed timeout.',
  'Everything else looks good. Please rebase on main first, then push and tell me when the gate is green.',
].join(' ');

/** An edge that hands `from`'s final message to `to`, and `from`'s next turn, answered with `text`. */
async function handOff(page: Page, from: string, to: string, text: string): Promise<void> {
  await page.evaluate(([a, b]) => window.agentBoard.flowEdges.create({ from: a!, to: b! }), [from, to]);
  await page.evaluate(([id, typed]) => window.agentBoard.agents.answer(id!, typed!), [from, text]);
}

/** Starts two agents, hands the first's final message to the second, and opens the second's chat. */
async function showAgentMessage(app: ElectronApplication, window: Page, repo: string): Promise<void> {
  await pickFolderNext(app, repo);
  await browseForZone(window);
  await spawnAgent(window, 'monorepo', 'Write the code');
  await spawnAgent(window, 'monorepo', 'Review the code');
  const reviewer = tile(window).filter({ hasText: 'Review the code' });
  for (const each of [tile(window).filter({ hasText: 'Write the code' }), reviewer]) await expect(each).toHaveAttribute('data-state', 'waiting');
  const all = await agents(window);
  const coder = all.find((agent) => agent.name === 'Write the code')!;
  const reviewing = all.find((agent) => agent.name === 'Review the code')!;
  await handOff(window, coder.sessionId, reviewing.sessionId, HANDED_OFF);
  await expect
    .poll(async () => (await agents(window)).find((agent) => agent.sessionId === reviewing.sessionId)?.lastMessage, { timeout: TURN_MS })
    .toContain('⟨hand-off from Write the code');
  await reviewer.dblclick();
  await sessionWindow(window).getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
  const chat = sessionWindow(window).getByTestId('chat-frame');
  await expect(chat.getByTestId('chat-live')).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
  await headerShows(window, 'idle', 'waiting for you');
}

// One scene per theme (the theme is set at launch) shows all of its shots: the two agents and the hand-off are set up once, then the look is switched.
for (const theme of ['light', 'dark'] as const) {
  test(`an agent's message in the chat in each look in the ${theme} theme, and folded in a narrow chat`, async () => {
    const shotOf = (look: string, narrow: boolean) =>
      `${theme === 'light' ? '' : 'dark-'}chat-agent-message-${slugOf(look)}${narrow ? '-folded' : ''}`;
    // Past six lines it folds, shown last, in Column, in a chat narrow enough for the message to wrap that far.
    const shots = [
      ...CHAT_LOOKS.map((look) => ({ look, narrow: false })),
      { look: 'Column' as const, narrow: true },
    ];
    needsBaselines(...shots.map(({ look, narrow }) => shotOf(look, narrow)));
    const { dir, repo, env } = scratch('output');
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
    try {
      await listFinishedTurns(window);
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await pinFonts(window);
      await hideChatScrollbar(window);
      await showAgentMessage(app, window, repo);
      for (const { look, narrow } of shots) {
        await pickChatLook(sessionWindow(window), look);
        await expect(sessionWindow(window).getByTestId('chat-frame').getByTestId('chat-agent-message')).toHaveCount(1);
        await leaveView(window);
        if (narrow) await window.addStyleTag({ content: '.session-chat-view .chat-view { max-width: 300px; }' });
        await pinRandomText(window);
        await pinChatTimes(window);
        // Off the header, which shows the chat's Expand all while the pointer is on it.
        await window.mouse.move(2, 2);
        const restorePointer = await ignorePointer(window);
        await settle(window);
        await expect.soft(sessionWindow(window)).toHaveScreenshot(`${shotOf(look, narrow)}.png`, SHOT);
        await restorePointer();
      }
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// A narrow table keeps the words' width; a wide one grows past them, out to the pane's padding, in a look with a measure.
for (const theme of ['light', 'dark'] as const) {
  test(`a narrow and a wide table in an agent's reply, in Column and Thread, in the ${theme} theme`, async () => {
    const looks = ['Column', 'Thread'] as const;
    const shotOf = (look: string) => `${theme === 'light' ? '' : 'dark-'}chat-tables-${slugOf(look)}`;
    needsBaselines(...looks.map(shotOf));
    const { dir, repo, env } = scratch('output');
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
    try {
      await listFinishedTurns(window);
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await pinFonts(window);
      await hideChatScrollbar(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await spawnAgent(window, 'monorepo', 'Count the runs');
      const runner = tile(window).filter({ hasText: 'Count the runs' });
      await expect(runner).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
      await runner.dblclick();
      await sessionWindow(window).getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
      const chat = sessionWindow(window).getByTestId('chat-frame');
      await expect(chat.getByTestId('chat-live')).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
      const narrow = ['| Tool | Runs |', '| --- | --- |', '| Bash | 12 |', '| Read | 3 |'];
      const heads = ['Package', 'Tests', 'Passed', 'Failed', 'Skipped', 'Retried', 'Coverage', 'Owner', 'Last run'];
      const wide = [
        `| ${heads.join(' | ')} |`,
        `|${' --- |'.repeat(heads.length)}`,
        '| packages/daemon | 1,204 | 1,198 | 4 | 2 | 3 | 91% | runtime | this morning |',
        '| apps/desktop | 3,310 | 3,309 | 0 | 1 | 0 | 84% | interface | this morning |',
      ];
      const text = ['The two runs:', '', ...narrow, '', 'And every package:', '', ...wide].join('\n');
      const reply = { id: 'msg_tables', type: 'message', role: 'assistant', model: 'fake', content: [{ type: 'text', text }], stop_reason: 'end_turn' };
      appendFileSync(transcriptIn(join(dir, 'home'), 'Claude'), `${JSON.stringify({ ...ENVELOPE, type: 'assistant', message: reply })}\n`);
      await expect(chat.getByTestId('chat-table')).toHaveCount(2, { timeout: TURN_MS });
      for (const look of looks) {
        await pickChatLook(sessionWindow(window), look);
        await leaveView(window);
        const [small, big] = [chat.getByTestId('chat-table').first(), chat.getByTestId('chat-table').last()];
        const words = (await chat.getByTestId('chat-assistant').last().locator('.chat-words').boundingBox())!;
        // The narrow one is as wide as the words; the wide one is wider, and centred on them.
        expect((await small.boundingBox())!.width).toBeCloseTo(words.width, 0);
        const grown = (await big.boundingBox())!;
        expect(grown.width).toBeGreaterThan(words.width);
        expect(Math.abs(grown.x + grown.width / 2 - (words.x + words.width / 2))).toBeLessThanOrEqual(1);
        await scrolledToEnd(chat.getByTestId('chat-view'));
        await pinRandomText(window);
        await pinChatTimes(window);
        // Off the header, which shows the chat's Expand all while the pointer is on it.
        await window.mouse.move(2, 2);
        const restorePointer = await ignorePointer(window);
        await settle(window);
        await expect.soft(sessionWindow(window)).toHaveScreenshot(`${shotOf(look)}.png`, SHOT);
        await restorePointer();
      }
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// A clock's run, as its agent's chat shows it: under the clock's icon and name, in the board's grey, apart from the user's own message.
for (const theme of ['light', 'dark'] as const) {
  test(`a clock's run in its agent's chat, apart from the user's message, in the ${theme} theme`, async () => {
    const shot = `${theme === 'light' ? '' : 'dark-'}chat-clock-message`;
    needsBaselines(shot);
    const { dir, repo, env } = scratch('output');
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
    try {
      await listFinishedTurns(window);
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await spawnAgent(window, 'monorepo', 'Run the tests');
      const runner = tile(window).filter({ hasText: 'Run the tests' });
      await expect(runner).toHaveAttribute('data-state', 'waiting');
      const agent = (await agents(window)).find((each) => each.name === 'Run the tests')!;
      const clock = await window.evaluate(
        (sessionId) => globalThis.window.agentBoard.items.addClock({ cron: '0 9 * * *', prompt: 'Master check-in\nLook over the crew and say who is stuck.', hibernate: false }, { beside: sessionId }),
        agent.sessionId,
      );
      await window.evaluate((id) => globalThis.window.agentBoard.items.runClock(id), clock.id);
      await expect
        .poll(async () => (await agents(window)).find((each) => each.sessionId === agent.sessionId)?.lastMessage, { timeout: TURN_MS })
        .toContain('⟨clock from Master check-in');
      await runner.dblclick();
      await sessionWindow(window).getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
      const chat = sessionWindow(window).getByTestId('chat-frame');
      await expect(chat.getByTestId('chat-live')).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
      await expect(chat.getByTestId('chat-agent-message')).toContainText('Clock · Master check-in');
      await expect(sessionWindow(window).getByText(/wakes (tomorrow )?09:00/).first()).toBeVisible();
      await pinRandomText(window);
      await pinChatTimes(window);
      // The header reads "wakes 09:00" before the real 09:00 and "wakes tomorrow 09:00" after it: pinned to the first, whatever the hour.
      // The fake agent's reply repeats the mark it was typed, the clock's id in it this run's own: pinned, as a branch's hex is.
      await window.evaluate(() => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode as Text;
          node.data = node.data.replace(/\bwakes tomorrow (\d\d:\d\d)/, 'wakes $1');
          node.data = node.data.replace(/item:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'item:00000000-0000-0000-0000-000000000000');
        }
      });
      // Off the header, which shows the chat's Expand all while the pointer is on it.
      await window.mouse.move(2, 2);
      const restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(sessionWindow(window)).toHaveScreenshot(`${shot}.png`, SHOT);
      await restorePointer();
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("the dark theme: a review doc in its implementer's session window, then its chat with the chat's controls in the header, wide and narrow", async () => {
  needsBaselines('dark-review-viewer', 'dark-review-tab-row', 'dark-review-tab-row-narrow');
  const { dir, repo, env } = scratch('review');
  const dataDir = tempDataDir();
  const { app, window } = await launch(
    dataDir,
    { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: 'dark', SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' },
    RENDER_ARGS,
  );
  await listFinishedTurns(window);
  try {
    await showTileParts(window, ['chips']);
    await window.setViewportSize(VIEWPORT);
    await window.emulateMedia({ colorScheme: 'dark' });
    await expect(window.locator('html')).toHaveAttribute('data-theme', 'dark');
    await pinFonts(window);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Write the code');
    const coder = tile(window).filter({ hasText: 'Write the code' });
    await expect(coder).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
    await tileAction(coder, 'Review its work', 'Review & gate');
    // The fake reviewer types its doc a word at a time.
    await expect(window.locator('[data-testid="agent-tile"][data-reviewer]')).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
    // The review chip can fold into +N on a crowded tile: open it from there.
    const review = coder.getByTestId('tile-review');
    await expect(review).toHaveCount(1);
    if (await review.isVisible()) await review.click();
    else {
      await coder.getByTestId('tile-folded').click();
      await window.getByTestId('tile-folded-row').filter({ hasText: /review/i }).first().click();
    }
    const viewer = sessionWindow(window).getByTestId('review-viewer');
    await expect(viewer.getByTestId('review-verdict')).toContainText('Changes requested');
    await headerShows(window, 'idle', 'waiting for you');
    await pinRandomText(window);
    let restorePointer = await ignorePointer(window);
    await settle(window);
    // A round's time is the clock's when it ran.
    await expect.soft(window.locator('body')).toHaveScreenshot('dark-review-viewer.png', { ...SHOT, mask: [viewer.locator('.review-round-when')] });
    await restorePointer();

    // The chat's controls are in the header, gone with the chat on the Review tab, and not in the tab row.
    const win = sessionWindow(window);
    const controls = win.locator('.session-window-head .chat-controls');
    await expect(controls).toHaveCount(0);
    await win.getByRole('tab', { name: 'Terminal' }).click();
    await win.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
    await expect(controls.getByRole('button', { name: 'View', exact: true })).toBeVisible();
    await expect(controls.getByRole('button', { name: 'Expand all' })).toBeVisible();
    await expect(win.getByRole('tablist').getByRole('button', { name: 'Expand all' })).toHaveCount(0);
    // Off the header, which shows more of its buttons while the pointer is on it.
    await window.mouse.move(2, 2);
    await headerShows(window, 'idle', 'waiting for you');
    await pinRandomText(window);
    await pinChatTimes(window);
    restorePointer = await ignorePointer(window);
    await settle(window);
    // The tool row's and Done's run times are how long the fake agent took.
    await expect.soft(win).toHaveScreenshot('dark-review-tab-row.png', { ...SHOT, mask: [win.getByTestId('chat-tool-outcome'), win.getByTestId('chat-time')] });
    // Narrow, 612 px wide inside its 24 px gutters: the chat's controls are in ⋯ instead, and the tabs keep their words.
    // Wide, the state pill's word is drawn whole.
    expect(await headerPill(window).locator('.ui-pill-label').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
    await window.setViewportSize({ width: 660, height: VIEWPORT.height });
    await expect(controls).toBeHidden();
    await expect(win.getByRole('tab', { name: /Review · round/ })).toBeVisible();
    // The header still says whose it is: the count goes first, and the name keeps at least its first few letters.
    const nameWidth = await win.locator('.session-window-head .session-window-name').evaluate((el) => el.getBoundingClientRect().width);
    expect(nameWidth).toBeGreaterThanOrEqual(48);
    await settle(window);
    await expect.soft(win).toHaveScreenshot('dark-review-tab-row-narrow.png', SHOT);
    await restorePointer();
    await win.locator('.session-window-head').getByRole('button', { name: 'More', exact: true }).click();
    await expect(window.getByRole('menuitem', { name: 'Chat view' })).toBeVisible();
    await window.keyboard.press('Escape');

    // However long the name and narrow the window, every button of the header is whole inside it, ⋯ and what closes it too.
    const head = win.locator('.session-window-head');
    // As long as a name may be, near enough: the field stops at 60 characters.
    const longName = 'Make the checkout retry wait for the payment provider first';
    await head.locator('.session-window-name').dblclick();
    await window.keyboard.press('ControlOrMeta+a');
    await window.keyboard.type(longName);
    await window.keyboard.press('Enter');
    await expect(head.locator('.session-window-name')).toHaveText(longName);
    const outside = () =>
      head.evaluate((el) => {
        const right = el.getBoundingClientRect().right;
        const shown = [...el.querySelectorAll('button')].filter((button) => button.getBoundingClientRect().width > 0);
        return shown.filter((button) => button.getBoundingClientRect().right > right).map((button) => button.getAttribute('aria-label') ?? button.textContent);
      });
    for (const width of [VIEWPORT.width, 800, 660, 640]) {
      await window.setViewportSize({ width, height: VIEWPORT.height });
      await expect.poll(outside, { message: `${width}px wide` }).toEqual([]);
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

// The digest's `code` and code block take the board's code colours: the panel is shot in both themes.
for (const theme of ['light', 'dark'] as const) {
  test(`the Captain's panel with names, paths and code too long to fit: cut or wrapped${theme === 'light' ? ', and above the dock with a window minimised' : ', in the dark theme'}`, async () => {
    const prefix = theme === 'light' ? '' : 'dark-';
    needsBaselines(`${prefix}master-panel`, ...(theme === 'light' ? ['master-panel-dock'] : []));
    const { dir, repo, env } = scratch('waiting');
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
    try {
      await listFinishedTurns(window);
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await spawnAgent(window, 'monorepo', 'Pick a database', { name: LONG });
      await expect(tile(window).first()).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
      await crowdedPanel(window, '2026-01-01T14:31:00.000Z');
      const panel = window.getByTestId('master-panel');
      await expect(panel.getByTestId('master-digest')).toBeVisible();
      // Watching folded, For you dragged taller and scrolled to its end, so the whole digest (its path, link, code span
      // and block) is in frame.
      await panel.getByTestId('master-fold-watching').click();
      const grab = (await panel.getByTestId('master-for-you-handle').boundingBox())!;
      await window.mouse.move(grab.x + grab.width / 2, grab.y + grab.height / 2);
      await window.mouse.down();
      await window.mouse.move(grab.x + grab.width / 2, grab.y + grab.height / 2 + 250, { steps: 5 });
      await window.mouse.up();
      // The chat's brief is the same every run; its scrollbar shows a while after a scroll. Its turn is shot once done,
      // with its time pinned.
      await window.addStyleTag({ content: '.master-panel * { scrollbar-width: none; }' });
      await expect(panel.getByTestId('chat-assistant')).toHaveText(['Which database should I use, Postgres or SQLite?'], { timeout: TURN_MS });
      await expect.poll(() => tile(window).evaluateAll((tiles) => tiles.map((each) => each.getAttribute('data-state'))), { timeout: TURN_MS }).toEqual(['waiting', 'waiting']);
      await expect(panel.getByTestId('chat-live')).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
      await pinChatTimes(window);
      await pinRandomText(window);
      const forYou = panel.locator('.master-panel-for-you');
      await forYou.evaluate((list) => (list.scrollTop = list.scrollHeight));
      await expect(panel.locator('.master-digest .chat-md-code')).toBeInViewport({ ratio: 1 });
      let restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('.board')).toHaveScreenshot(`${prefix}master-panel.png`, SHOT);
      await restorePointer();
      await forYou.evaluate((list) => (list.scrollTop = 0));
      // The dock is shot once, in the light theme.
      if (theme === 'dark') return;

      // A window minimised to the dock: the panel ends above it, the zoom bar beside it.
      await tile(window).first().dblclick();
      await window.getByRole('button', { name: 'Minimise session window' }).click();
      await expect(window.getByTestId('dock-item')).toHaveCount(1);
      await pinRandomText(window);
      restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('.board')).toHaveScreenshot('master-panel-dock.png', SHOT);
      await restorePointer();
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('first-run onboarding: each step, with nothing installed, and the last in dark too', async () => {
  const shots = ['onboarding-welcome', 'onboarding-connect', 'onboarding-tour', 'onboarding-finish', 'onboarding-finish-dark'];
  needsBaselines(...shots);
  const { dir, env } = scratch('output');
  // A bare PATH with an empty bin dir first: none of the CLIs is found, the same on every machine.
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const dataDir = tempDataDir();
  const { window } = await launch(
    dataDir,
    { ...env, ...RENDER_ENV, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, AGENT_BOARD_GH: join(bin, 'gh'), AGENT_BOARD_ONBOARDING: '1', SHELL: '/bin/sh' },
    RENDER_ARGS,
  );
  try {
    await window.setViewportSize(VIEWPORT);
    await pinFonts(window);
    const step = async (shot: string, ready: () => Promise<void>, next: () => Promise<void>) => {
      await ready();
      await pinRandomText(window);
      const restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(`${shot}.png`, SHOT);
      await restorePointer();
      await next();
    };
    await step('onboarding-welcome', () => expect(window.getByRole('dialog', { name: 'Welcome to agent-board' })).toBeVisible(), () =>
      window.getByRole('button', { name: 'Get started' }).click(),
    );
    await step(
      'onboarding-connect',
      async () => {
        await expect(window.getByTestId('connect-summary')).toContainText('0 of 6 ready');
        await expect(window.getByRole('img', { name: 'Checking' })).toHaveCount(0);
      },
      () => window.getByRole('button', { name: 'Continue' }).click(),
    );
    await step('onboarding-tour', () => expect(window.getByRole('dialog', { name: 'Your zones, agents and settings' })).toBeVisible(), () =>
      window.getByRole('button', { name: 'Skip tour' }).click(),
    );
    const finish = window.getByRole('dialog', { name: 'You’re set up' });
    await step('onboarding-finish', () => expect(finish).toBeVisible(), async () => {
      await window.emulateMedia({ colorScheme: 'dark' });
      await window.evaluate(() => globalThis.window.agentBoard.appearance.set({ mode: 'dark', theme: 'agent-board' }));
    });
    await step(
      'onboarding-finish-dark',
      async () => {
        await expect(window.locator('html')).toHaveAttribute('data-theme', 'dark');
        await expect(finish).toBeVisible();
      },
      async () => {},
    );
  } finally {
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
