import { expect } from '@playwright/test';
import { appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CHAT_LOOKS, ENVELOPE, launch, openChat, pickChatLook, sessionWindow, spawnAgent, transcriptIn, TURN_MS } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';
import { STICK_DISTANCE } from '../src/renderer/src/session/chat-follow.ts';

// What Thread and Hover do with a run of actions, and what the chat does with a long message and with a prompt
// scrolled out of sight. `chat-states.spec.ts` plays the live states.

const WIDE = { width: 1280, height: 800 };

/** Looks whose calls open in the stream itself, a run of them folded to a line in Column. */
const OPENING = ['Thread', 'Hover', 'Column'] as const;

test('Thread and Hover set each run of actions on a rule, and Hover shows a run in full while it is pointed at or in focus', async () => {
  const { dir, repo, env } = scratch('markdown');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await window.setViewportSize(WIDE);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Find the TODOs');
    await openChat(window);
    const chat = sessionWindow(window).getByTestId('chat-frame');
    const answer = chat.getByTestId('chat-assistant').last();
    await expect(answer).toContainText('Found one TODO', { timeout: TURN_MS });

    // Thread: a thin rule with no fill, each line with its result and time.
    await pickChatLook(sessionWindow(window), 'Thread');
    await expect(chat).toHaveAttribute('data-style', 'thread');
    const run = chat.getByTestId('chat-ruled').filter({ hasText: 'pnpm test' });
    await expect(run).toHaveCount(1);
    await expect(run.getByTestId('chat-tool')).toHaveCount(4);
    await expect(run).toHaveCSS('border-left-width', '2px');
    await expect(run).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const time = run.getByTestId('chat-tool').filter({ hasText: 'pnpm test' }).locator('.chat-call-time');
    await expect(time).toHaveCSS('opacity', '1');
    const read = run.getByTestId('chat-tool').filter({ hasText: 'Read' }).first();
    // Its path is short enough to show whole already, so it has no longer one beside it to swap in.
    await expect(read.locator('.chat-call-whole')).toHaveCount(0);
    const outcome = read.locator('.chat-tool-outcome');
    await expect(outcome).toHaveCSS('opacity', '1');

    // Hover: quiet until the run is pointed at, then lit, with each action's whole path, result and time.
    await pickChatLook(sessionWindow(window), 'Hover');
    await expect(chat).toHaveAttribute('data-style', 'hover');
    await window.mouse.move(1, 1);
    await expect(time).toHaveCSS('opacity', '0');
    const quiet = await run.evaluate((each) => getComputedStyle(each).backgroundColor);
    await run.hover();
    await expect(time).toHaveCSS('opacity', '1');
    await expect(outcome).toHaveCSS('opacity', '1');
    await expect(read.locator('.chat-call-target')).toHaveText('src/cli.ts');
    await expect(run).not.toHaveCSS('background-color', quiet);
    await window.mouse.move(1, 1);
    await expect(time).toHaveCSS('opacity', '0');
    await expect(outcome).toHaveCSS('opacity', '0');
    // A line clicked open and shut keeps its focus, but the run goes quiet once the pointer leaves.
    const line = read.getByTestId('chat-tool-line');
    await line.click();
    await line.click();
    await expect(line).toBeFocused();
    await window.mouse.move(1, 1);
    await expect(time).toHaveCSS('opacity', '0');
    await expect(outcome).toHaveCSS('opacity', '0');
    // The keyboard reaches the same, and leaving takes it away again.
    await window.keyboard.press('Shift+Tab');
    await window.keyboard.press('Tab');
    await expect(line).toBeFocused();
    await expect(time).toHaveCSS('opacity', '1');
    await expect(outcome).toHaveCSS('opacity', '1');
    await line.blur();
    await expect(time).toHaveCSS('opacity', '0');

    const message = (id: string, content: object) => ({ ...ENVELOPE, type: 'assistant', message: { id, type: 'message', role: 'assistant', model: 'fake', content: [content], stop_reason: 'end_turn' } });

    // Where calls open in the stream, opening and closing a run of them and a call at the chat's end keeps the pressed line where it was.
    const output = Array.from({ length: 40 }, (_, line) => `checked ${line + 1}`).join('\n');
    const last = ['lint', 'build'].flatMap((name) => [
      message(`msg_${name}`, { type: 'tool_use', id: `toolu_${name}`, name: 'Bash', input: { command: `pnpm ${name}` } }),
      { ...ENVELOPE, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${name}`, content: output }] } },
    ]);
    appendFileSync(transcriptIn(join(dir, 'home'), 'Claude'), last.map((line) => `${JSON.stringify(line)}\n`).join(''));
    const log = chat.getByTestId('chat-view');
    const toEnd = () => log.evaluate((each) => each.scrollHeight - each.scrollTop - each.clientHeight);
    // Past the frame that puts a pressed line back, and any that would scroll it on.
    const frames = () =>
      log.evaluate(async () => {
        for (let frame = 0; frame < 4; frame++) await new Promise((done) => requestAnimationFrame(done));
      });
    const press = async (control: typeof run) => {
      await control.scrollIntoViewIfNeeded();
      const before = (await control.boundingBox())!.y;
      await control.click();
      await frames();
      return Math.abs((await control.boundingBox())!.y - before);
    };
    for (const look of OPENING) {
      await pickChatLook(sessionWindow(window), look);
      await expect.poll(toEnd, look).toBeLessThanOrEqual(2);
      const fold = look === 'Column' ? chat.getByTestId('chat-tool-run').last().locator('.chat-fold') : null;
      if (fold) {
        expect(await press(fold), `${look}: a fold, opened`).toBeLessThanOrEqual(2);
        await expect(fold).toHaveAttribute('aria-expanded', 'true');
      }
      const line = chat.getByTestId('chat-tool').filter({ hasText: 'pnpm build' }).getByTestId('chat-tool-line');
      expect(await press(line), `${look}: a call, opened`).toBeLessThanOrEqual(2);
      await expect(chat.getByText('checked 1', { exact: false }).first()).toBeAttached();
      // A message that arrives then leaves the reader with what they opened.
      const away = await toEnd();
      expect(away, `${look}: the end, out of reach`).toBeGreaterThanOrEqual(STICK_DISTANCE);
      const lineTop = (await line.boundingBox())!.y;
      const next = { ...ENVELOPE, type: 'user', message: { role: 'user', content: `Next after ${look}` } };
      appendFileSync(transcriptIn(join(dir, 'home'), 'Claude'), `${JSON.stringify(next)}\n`);
      await expect(chat.getByTestId('chat-user').last()).toContainText(`Next after ${look}`);
      await frames();
      expect(Math.abs((await line.boundingBox())!.y - lineTop), `${look}: a call, as a message arrives`).toBeLessThanOrEqual(2);
      expect(await press(line), `${look}: a call, closed`).toBeLessThanOrEqual(2);
      await expect(line).toHaveAttribute('aria-expanded', 'false');
      if (fold) await fold.click();
      await log.evaluate((each) => void (each.scrollTop = each.scrollHeight));
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a long message of yours folds until Show all, and a prompt scrolled out of sight has a bar that scrolls back to it', async () => {
  const { dir, repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  // Each later message plays the scenario again by its words.
  const { app, window } = await launch(dataDir, { ...env, FAKE_HARNESS_REPEAT: '1' });
  try {
    await window.setViewportSize(WIDE);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Get ready');
    await openChat(window);
    const chat = sessionWindow(window).getByTestId('chat-frame');
    const live = chat.getByTestId('chat-live');
    await expect(live).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
    await expect(chat.getByTestId('chat-user-more')).toHaveCount(0);

    const box = sessionWindow(window).getByRole('textbox', { name: 'Message to the agent' });
    // The fake agent's input stops short of a kilobyte.
    await box.fill(Array.from({ length: 40 }, (_, line) => `Line ${line + 1} of it`).join('\n'));
    await box.press('Enter');
    const mine = chat.getByTestId('chat-user').last();
    await expect(mine).toContainText('Line 40 of it');
    const more = mine.getByTestId('chat-user-more');
    await expect(more).toHaveText('Show all');
    const folded = (await mine.boundingBox())!.height;
    await more.click();
    await expect(more).toHaveText('Show less');
    // Forty lines open against the sixteen it folds to: well over twice its height.
    expect((await mine.boundingBox())!.height).toBeGreaterThan(folded * 2);
    await more.click();
    await expect(more).toHaveText('Show all');

    // At the chat's end, in every look, opening it leaves its first lines where they were, and closing it the button.
    await expect(live).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
    const log = chat.getByTestId('chat-view');
    const top = async (part: typeof more) => (await part.boundingBox())!.y;
    const toEnd = () => log.evaluate((each) => each.scrollHeight - each.scrollTop - each.clientHeight);
    const text = mine.locator('.chat-user-text');
    // Short enough that the chat scrolls with the message folded too, so it has somewhere to go back to.
    const short = await window.addStyleTag({ content: '.session-chat-view .chat-view { max-height: 300px; }' });
    for (const look of ['Thread', 'Hover', 'Folded', 'Column'] as const) {
      await pickChatLook(sessionWindow(window), look);
      await expect(more).toHaveText('Show all');
      await expect.poll(toEnd, look).toBeLessThanOrEqual(2);
      const [textTop, buttonTop] = [await top(text), await top(more)];
      await more.click();
      await expect(more).toHaveText('Show less');
      await expect.poll(toEnd, look).toBeGreaterThan(100);
      expect(Math.abs((await top(text)) - textTop), `${look}: the text, opened`).toBeLessThanOrEqual(2);
      // Read to its last lines, the button where it was first pressed.
      const down = (await top(more)) - buttonTop;
      await log.evaluate((each, by) => void (each.scrollTop += by), down);
      await expect.poll(async () => Math.abs((await top(more)) - buttonTop), look).toBeLessThanOrEqual(2);
      await more.click();
      await expect(more).toHaveText('Show all');
      expect(Math.abs((await top(more)) - buttonTop), `${look}: the button, closed`).toBeLessThanOrEqual(2);
    }
    await short.evaluate((style) => (style as unknown as HTMLElement).remove());
    await pickChatLook(sessionWindow(window), 'Column');

    // The prompt in sight at the end of the chat needs no bar; scrolled away from, it has one, and back, none.
    await expect(live).toHaveAttribute('data-live', 'done', { timeout: TURN_MS });
    await box.fill('Ask permission');
    await box.press('Enter');
    await expect(live).toHaveAttribute('data-live', 'permission', { timeout: TURN_MS });
    const allow = live.getByRole('button', { name: 'Allow Bash' });
    await expect(allow).toBeInViewport();
    const bar = sessionWindow(window).getByTestId('agent-blocked-banner');
    await expect(bar).toHaveCount(0);
    await chat.getByTestId('chat-view').evaluate((log) => log.scrollTo({ top: 0 }));
    await expect(bar).toContainText('Waiting on a permission prompt');
    await expect(allow).not.toBeInViewport();
    await bar.getByRole('button', { name: 'Show prompt' }).click();
    await expect(allow).toBeInViewport();
    await expect(bar).toHaveCount(0);
    // The keyboard goes with it, to the prompt's box and not to Allow.
    await expect(live).toBeFocused();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an action's line is quieter than the prose, and the message box spans the pane, in every look", async () => {
  const { dir, repo, env } = scratch('markdown');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await window.setViewportSize(WIDE);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Find the TODOs');
    await openChat(window);
    const chat = sessionWindow(window).getByTestId('chat-frame');
    await expect(chat.getByTestId('chat-assistant').last()).toContainText('Found one TODO', { timeout: TURN_MS });

    // In every look an action's word and what it acted on read lighter than the prose.
    const ink = (part: string) => chat.locator(part).first().evaluate((each) => getComputedStyle(each).color);
    for (const look of CHAT_LOOKS) {
      await pickChatLook(sessionWindow(window), look);
      // A chip is the action and what it acted on in one, its label, and always shows: nothing to open.
      const word = look === 'Cards' ? '.chat-card-head b' : look === 'Chips' ? '.chat-chip-label' : '.chat-call-line b';
      const target = look === 'Cards' ? '.chat-tool-detail' : look === 'Chips' ? '.chat-chip-label' : '.chat-call-target';
      // Open what folds the calls away, a run or a turn's work, until one shows.
      for (let folds = 0; folds < 3 && (await chat.locator(word).count()) === 0; folds++) await chat.locator('.chat-fold[aria-expanded="false"]').first().click();
      const prose = await ink('[data-testid="chat-assistant"] p');
      expect(await ink(word), `${look}: the action's word`).not.toBe(prose);
      expect(await ink(target), `${look}: what it acted on`).not.toBe(prose);
      // The message box spans the pane, the same inset each side, not the width of the words.
      const pane = (await sessionWindow(window).locator('.composer').boundingBox())!;
      const field = (await sessionWindow(window).locator('.composer-field').boundingBox())!;
      expect(field.width, `${look}: the message box`).toBeGreaterThanOrEqual(pane.width - 2 * 14 - 1);
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Chips opens one chip of a row at a time, by click and by key, and Folded opens and shuts its steps the same ways', async () => {
  const { dir, repo, env } = scratch('markdown');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Find the TODOs');
    await openChat(window);
    const chat = sessionWindow(window).getByTestId('chat-frame');
    await expect(chat.getByTestId('chat-assistant').last()).toContainText('Found one TODO', { timeout: TURN_MS });

    await pickChatLook(sessionWindow(window), 'Chips');
    await expect(chat).toHaveAttribute('data-style', 'chips');
    const chips = chat.getByTestId('chat-chip');
    await expect(chips).toHaveCount(4);
    // Read, Read, the tests, Grep.
    const tests = chips.nth(2);
    const read = chips.first();
    const opened = chat.locator('.chat-chip-detail');
    await expect(opened).toHaveCount(0);
    // Opening a second chip of the row shuts the first: one detail under a row, as in the mockup.
    await read.click();
    await expect(read).toHaveAttribute('aria-expanded', 'true');
    await expect(opened).toHaveCount(1);
    await tests.click();
    await expect(read).toHaveAttribute('aria-expanded', 'false');
    await expect(tests).toHaveAttribute('aria-expanded', 'true');
    await expect(opened).toHaveCount(1);
    await expect(opened).toContainText('12 passed');
    await tests.click();
    await expect(opened).toHaveCount(0);
    // From the keyboard: Enter opens the focused chip, Space shuts it.
    await read.focus();
    await window.keyboard.press('Enter');
    await expect(read).toHaveAttribute('aria-expanded', 'true');
    await window.keyboard.press('Space');
    await expect(read).toHaveAttribute('aria-expanded', 'false');

    await pickChatLook(sessionWindow(window), 'Folded');
    await expect(chat).toHaveAttribute('data-style', 'folded');
    const fold = chat.getByTestId('chat-work').locator('.chat-fold').first();
    const steps = chat.locator('.chat-folded-steps');
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(fold).toContainText('4 steps');
    await expect(steps).toHaveCount(0);
    await fold.click();
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await expect(steps).toContainText('pnpm test');
    await fold.click();
    await expect(steps).toHaveCount(0);
    await fold.focus();
    await window.keyboard.press('Enter');
    await expect(steps).toBeVisible();
    await window.keyboard.press('Space');
    await expect(steps).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the message box has its Send label, with a hint in the Column look and a prompt in Cards', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await openChat(window);
    const composer = sessionWindow(window).locator('.composer');
    await expect(composer.getByRole('button', { name: /^Send/ })).toBeVisible();
    await expect(composer.getByLabel('Message to the agent')).toHaveAttribute('placeholder', /^Message /);

    // The same box in Column, what a chat starts as, and in Cards: the + at its left, one size with Send.
    const add = composer.getByRole('button', { name: 'Add images or files' });
    await expect(add).toBeVisible();
    await pickChatLook(sessionWindow(window), 'Cards');
    await expect(add).toBeVisible();
    await expect(composer.getByRole('button', { name: /^Send/ })).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
