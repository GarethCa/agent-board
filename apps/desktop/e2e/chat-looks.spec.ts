import { expect } from '@playwright/test';
import { appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CHAT_LOOKS, ENVELOPE, launch, pickChatLook, sessionWindow, spawnAgent, tile, transcriptIn, TURN_MS } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';
import { STICK_DISTANCE } from '../src/renderer/src/session/chat-follow.ts';

// What Side notes and Document do that the other two looks don't, and what the chat does with a long message and with a
// prompt scrolled out of sight. `chat-states.spec.ts` plays the live states.

/** Wide enough for Side notes to have its margin. */
const WIDE = { width: 1280, height: 800 };

test('Side notes sets the calls in a margin beside the reply, and in the text once the chat is narrow; Document keeps them under the answer', async () => {
  const { dir, repo, env } = scratch('markdown');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await window.setViewportSize(WIDE);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Find the TODOs');
    await tile(window).dblclick();
    await sessionWindow(window).getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
    const chat = sessionWindow(window).getByTestId('chat-frame');
    const answer = chat.getByTestId('chat-assistant').last();
    await expect(answer).toContainText('Found one TODO', { timeout: TURN_MS });

    await pickChatLook(sessionWindow(window), 'Side notes');
    await expect(chat).toHaveAttribute('data-style', 'notes');
    await expect(chat).toHaveAttribute('data-lanes', 'true');
    const run = chat.getByTestId('chat-tool-run');
    const left = async (part: typeof run) => (await part.boundingBox())!.x;
    const right = async (part: typeof run) => (await part.boundingBox())!.x + (await part.boundingBox())!.width;
    expect(await left(run)).toBeGreaterThan(await right(answer));

    // A call opened in the margin shows what it holds over the reply, where there is room for it, and closes from there.
    await run.getByRole('button').first().click();
    const call = chat.getByTestId('chat-tool').filter({ hasText: 'pnpm test' });
    await call.getByTestId('chat-tool-line').click();
    const opened = chat.getByTestId('chat-opened');
    await expect(opened).toContainText('12 passed');
    // The command stands once: in what it holds, not in its heading too.
    expect((await opened.innerText()).split('pnpm test')).toHaveLength(2);
    expect(await right(opened)).toBeLessThanOrEqual(await left(run));
    await opened.getByRole('button', { name: 'Close Bash' }).click();
    await expect(opened).toHaveCount(0);
    await expect(call.getByTestId('chat-tool-line')).toBeFocused();

    // Too narrow for a margin, the calls stand in the text, and one opens in place.
    const narrow = await window.addStyleTag({ content: '.session-chat-view .chat-frame { max-width: 880px; }' });
    await expect(chat).not.toHaveAttribute('data-lanes');
    expect(await left(run)).toBeLessThan(await right(answer));
    await call.getByTestId('chat-tool-line').click();
    await expect(call).toContainText('12 passed');
    await expect(opened).toHaveCount(0);
    await call.getByTestId('chat-tool-line').click();
    await narrow.evaluate((style) => (style as unknown as HTMLElement).remove());
    await expect(chat).toHaveAttribute('data-lanes', 'true');

    // Document: the answer in the serif the app bundles, and one line under it that opens to how it got there.
    await pickChatLook(sessionWindow(window), 'Document');
    await expect(chat).toHaveAttribute('data-style', 'document');
    await expect(answer.locator('p').first()).toHaveCSS('font-family', /Source Serif 4/);
    await expect.poll(() => window.evaluate(() => [...document.fonts].some((face) => face.family.includes('Source Serif 4') && face.status === 'loaded'))).toBe(true);
    const work = chat.getByTestId('chat-work');
    await expect(work).toHaveCount(1);
    await expect(work).toContainText('How it got there: 4 steps');
    expect((await work.boundingBox())!.y).toBeGreaterThan((await answer.boundingBox())!.y);
    await expect(chat.getByTestId('chat-tool')).toHaveCount(0);
    await work.getByRole('button').first().click();
    await expect(work).toContainText('pnpm test');
    // Shut again: what is opened stays open in every look, and each look below opens it afresh.
    await work.locator('.chat-fold').first().click();
    await expect(work.locator('.chat-fold').first()).toHaveAttribute('aria-expanded', 'false');

    // Side notes again: a reply that is all one wide table takes the margin's width too, under the call beside it.
    await pickChatLook(sessionWindow(window), 'Side notes');
    const message = (id: string, content: object) => ({ ...ENVELOPE, type: 'assistant', message: { id, type: 'message', role: 'assistant', model: 'fake', content: [content], stop_reason: 'end_turn' } });
    const row = (cell: string) => `|${` ${cell} |`.repeat(7)}`;
    const lines = [
      message('msg_count', { type: 'tool_use', id: 'toolu_count', name: 'Bash', input: { command: 'pnpm count' } }),
      { ...ENVELOPE, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_count', content: 'counted' }] } },
      message('msg_wide', { type: 'text', text: [row('Runs'), row('---'), row('3')].join('\n') }),
    ];
    appendFileSync(transcriptIn(join(dir, 'home'), 'Claude'), lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
    const wide = chat.getByTestId('chat-table');
    await expect(wide).toHaveAttribute('data-wide', 'true');
    const count = (await chat.getByTestId('chat-tool').filter({ hasText: 'pnpm count' }).boundingBox())!;
    const box = (await wide.boundingBox())!;
    expect(box.x + box.width).toBeGreaterThan(count.x);
    expect(box.y).toBeGreaterThanOrEqual(count.y + count.height);

    // In every look, opening and closing a run of calls and a call at the chat's end keeps the pressed line where it was.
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
    for (const look of CHAT_LOOKS) {
      await pickChatLook(sessionWindow(window), look);
      await expect.poll(toEnd, look).toBeLessThanOrEqual(2);
      // Document tucks the run in its turn's one line of work.
      const folds = [...(look === 'Document' ? [chat.getByTestId('chat-work').last().locator('.chat-fold').first()] : []), chat.getByTestId('chat-tool-run').last().locator('.chat-fold')];
      for (const fold of folds) {
        expect(await press(fold), `${look}: a fold, opened`).toBeLessThanOrEqual(2);
        await expect(fold).toHaveAttribute('aria-expanded', 'true');
      }
      const line = chat.getByTestId('chat-tool').filter({ hasText: 'pnpm build' }).getByTestId('chat-tool-line');
      expect(await press(line), `${look}: a call, opened`).toBeLessThanOrEqual(2);
      await expect(chat.getByText('checked 1', { exact: false }).first()).toBeAttached();
      // A message that arrives then leaves the reader with what they opened. Side notes may open it over the reply, with
      // the chat's end still in reach: there the chat goes on to its end.
      const away = await toEnd();
      if (look !== 'Side notes') expect(away, `${look}: the end, out of reach`).toBeGreaterThanOrEqual(STICK_DISTANCE);
      const lineTop = (await line.boundingBox())!.y;
      const next = { ...ENVELOPE, type: 'user', message: { role: 'user', content: `Next after ${look}` } };
      appendFileSync(transcriptIn(join(dir, 'home'), 'Claude'), `${JSON.stringify(next)}\n`);
      await expect(chat.getByTestId('chat-user').last()).toContainText(`Next after ${look}`);
      await frames();
      if (away >= STICK_DISTANCE) expect(Math.abs((await line.boundingBox())!.y - lineTop), `${look}: a call, as a message arrives`).toBeLessThanOrEqual(2);
      else expect(await toEnd(), `${look}: the end, as a message arrives`).toBeLessThanOrEqual(2);
      if (look === 'Side notes') await opened.getByRole('button', { name: 'Close Bash' }).click();
      else expect(await press(line), `${look}: a call, closed`).toBeLessThanOrEqual(2);
      await expect(line).toHaveAttribute('aria-expanded', 'false');
      for (const fold of folds.reverse()) await fold.click();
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
    await tile(window).dblclick();
    await sessionWindow(window).getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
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
    expect((await mine.boundingBox())!.height).toBeGreaterThan(folded * 3);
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
    for (const look of CHAT_LOOKS) {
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
