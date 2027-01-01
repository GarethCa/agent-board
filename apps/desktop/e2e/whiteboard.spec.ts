import { expect, type Locator, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { launch } from './agent-helpers.ts';
import { centreOf, drag, nodeRect, onTop, overlap, settledBox, tokenOf, withDaemon, wordsBox } from './board-helpers.ts';
import { addRepoZone, startAgent } from './huddle-helpers.ts';
import { removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

const GRADIENT = fileURLToPath(new URL('./images/gradient.png', import.meta.url));

/** A place on the sheet, as a share of its width and height. */
const placeOn = async (sheet: Locator, across: number, down: number) => {
  const box = await settledBox(sheet);
  return { x: box.x + box.width * across, y: box.y + box.height * down };
};

/** What the whiteboard `id` has saved, by kind. */
const saved = (window: Page, id: string) => window.evaluate(async (asked) => (await globalThis.window.agentBoard.whiteboards.read(asked)).items.map(({ kind }) => kind).sort(), id);

/** A huddle whose chat is given `prompt`, in a zone `x` along the board. */
const startChat = (window: Page, repo: string, prompt: string, x = 0) =>
  window.evaluate(
    async ({ path, prompt, x }) => {
      const { agentBoard } = globalThis.window;
      const added = await agentBoard.zones.addFolder(path, { x, y: 0, width: 1600, height: 900, color: '#4c6ef5' });
      if (added.status !== 'added') throw new Error(added.message);
      const result = await agentBoard.agents.spawn({ zoneId: added.zone.id, prompt: prompt, huddleChat: true, cols: 100, rows: 30 });
      if (result.status !== 'started') throw new Error(result.message);
      return result.agent;
    },
    { path: repo, prompt, x },
  );

test("a whiteboard made in a huddle opens from its tile's chip, is drawn on by hand with undo, and is all there after a reload", async () => {
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  // The chip is on the tile people get; the other specs open in an older one.
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_TILE_DESIGN: '', AGENT_BOARD_CLICK_OPENS: 'popup' });
  try {
    const chat = await startChat(window, repo, 'Plan the checkout');
    const card = window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    const popup = window.getByTestId('agent-popup');
    const sheet = popup.getByTestId('whiteboard-sheet');
    await expect(card).toBeVisible({ timeout: 30_000 });

    await card.dblclick();
    await popup.getByTestId('agent-popup-plus').click();
    await window.getByRole('menuitem', { name: /^Open a view/ }).click();
    await window.getByRole('menuitem', { name: /^New whiteboard/ }).click();
    await expect(sheet).toHaveAttribute('data-state', 'open');
    // The keys are the sheet's, and stay so once the menu's timer to give the focus back to its button has run.
    await window.evaluate(() => new Promise((done) => setTimeout(done, 0)));
    await expect(sheet).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(popup).toBeHidden();
    await card.getByTestId('tile-whiteboard').click();
    await expect(sheet).toBeFocused();
    await expect(sheet.getByTestId('whiteboard-section')).toHaveCount(1);
    const id = await window.evaluate(async () => (await globalThis.window.agentBoard.whiteboards.list())[0]!.id);
    const tools = sheet.getByTestId('whiteboard-toolbar');
    const toolNamed = (name: string) => tools.getByRole('button', { name, exact: true });

    // A note, typed in as it is put down.
    await toolNamed('Sticky note').click();
    const noteAt = await placeOn(sheet, 0.3, 0.4);
    await window.mouse.click(noteAt.x, noteAt.y);
    await window.keyboard.type('Pay once');
    await window.keyboard.press('Escape');
    const note = sheet.getByTestId('sticky');
    await expect(note).toContainText('Pay once');
    // A shape, dragged out, and back to Select.
    const picker = window.getByRole('dialog', { name: 'Shapes' });
    const pickShape = async () => {
      await toolNamed('Shape').click();
      await expect(picker.getByRole('searchbox', { name: 'Search shapes' })).toBeFocused();
      await window.keyboard.type('db');
      await window.keyboard.press('Enter');
      await expect(picker).toHaveCount(0);
      await expect(sheet.getByTestId('whiteboard-tool')).toHaveAttribute('data-tool', 'shape');
    };
    // Esc with one picked puts the tool down, and no more.
    await pickShape();
    await window.keyboard.press('Escape');
    await expect(toolNamed('Select')).toHaveAttribute('aria-pressed', 'true');
    await expect(popup).toBeVisible();
    await pickShape();
    await drag(window, await placeOn(sheet, 0.55, 0.35), await placeOn(sheet, 0.7, 0.5));
    const shape = sheet.getByTestId('shape');
    await expect(shape).toHaveCount(1);
    await expect(toolNamed('Select')).toHaveAttribute('aria-pressed', 'true');
    // A line from one to the other.
    await toolNamed('Connector').click();
    await drag(window, centreOf(await settledBox(note)), centreOf(await settledBox(shape)));
    await expect(sheet.locator('.react-flow__edge')).toHaveCount(1);
    // The pen stays for another stroke, until Esc, which leaves the pop-up open.
    await toolNamed('Pen').click();
    await drag(window, await placeOn(sheet, 0.3, 0.65), await placeOn(sheet, 0.45, 0.7));
    await drag(window, await placeOn(sheet, 0.5, 0.65), await placeOn(sheet, 0.65, 0.7));
    await expect(sheet.getByTestId('whiteboard-pen')).toHaveCount(2);
    await window.keyboard.press('Escape');
    await expect(toolNamed('Select')).toHaveAttribute('aria-pressed', 'true');
    await expect(popup).toBeVisible();
    await expect.poll(() => saved(window, id)).toEqual(['connector', 'pen', 'pen', 'section', 'shape', 'sticky']);

    // ⌘Z takes back the last stroke, and ⌘Z again the other; ⇧⌘Z draws one again.
    const command = process.platform === 'darwin' ? 'Meta' : 'Control';
    await window.keyboard.press(`${command}+z`);
    await window.keyboard.press(`${command}+z`);
    await expect(sheet.getByTestId('whiteboard-pen')).toHaveCount(0);
    await window.keyboard.press(`${command}+Shift+z`);
    await expect(sheet.getByTestId('whiteboard-pen')).toHaveCount(1);

    // Moved by a drag; then with Shift, both are picked and go together, the line with them.
    const before = await settledBox(shape);
    await drag(window, centreOf(before), { x: centreOf(before).x + 60, y: centreOf(before).y + 40 });
    await expect.poll(async () => Math.round((await settledBox(shape)).x - before.x)).toBeGreaterThan(40);
    // Near any edge of the sheet all of its bar shows, and leaves the shape free to be dragged.
    const there = centreOf(await settledBox(shape));
    const paper = await settledBox(sheet);
    const [left, top, right, bottom] = [paper.x + 80, paper.y + 60, paper.x + paper.width - 80, paper.y + paper.height - 130];
    for (const to of [{ x: right, y: top }, { x: left, y: top }, { x: left, y: bottom }, { x: right, y: bottom }]) {
      // In small steps, as a hand moves: the first one past the threshold only starts the drag.
      await drag(window, centreOf(await settledBox(shape)), to, { steps: 100 });
      const [bar, box] = await Promise.all([settledBox(sheet.getByRole('toolbar', { name: 'Shape style' })), settledBox(shape)]);
      expect(Math.abs(centreOf(box).x - to.x)).toBeLessThan(20);
      expect(bar.x).toBeGreaterThanOrEqual(paper.x);
      expect(bar.y).toBeGreaterThanOrEqual(paper.y);
      expect(bar.x + bar.width).toBeLessThanOrEqual(paper.x + paper.width);
      expect(bar.y + bar.height).toBeLessThanOrEqual((await settledBox(tools)).y);
      expect(bar.y + bar.height <= box.y || bar.y >= box.y + box.height).toBe(true);
    }
    await drag(window, centreOf(await settledBox(shape)), there, { steps: 100 });
    // At its foot: the shape's bar may be over the top of it.
    await note.click({ modifiers: ['Shift'], position: { x: 20, y: (await settledBox(note)).height - 12 } });
    await expect(sheet.locator('.react-flow__node.selected')).toHaveCount(2);
    await expect(sheet.getByTestId('selection-label')).toHaveText(/^2 selected · 1 (note, 1 shape|shape, 1 note)$/);
    await window.keyboard.press('Backspace');
    await expect(sheet.locator('.react-flow__edge')).toHaveCount(0);
    await expect(shape).toHaveCount(0);
    await window.keyboard.press(`${command}+z`);
    await expect(sheet.locator('.react-flow__edge')).toHaveCount(1);
    await expect.poll(() => saved(window, id)).toEqual(['connector', 'pen', 'section', 'shape', 'sticky']);

    await window.reload();
    await card.getByTestId('tile-whiteboard').click();
    await expect(note).toContainText('Pay once');
    await expect(shape).toHaveCount(1);
    await expect(sheet.getByTestId('whiteboard-pen')).toHaveCount(1);
    await expect(sheet.locator('.react-flow__edge')).toHaveCount(1);

    // A section as tall as the sheet, with no room for its bar over it or under it: the bar leaves its title to be renamed.
    await toolNamed('Section').click();
    await drag(window, await placeOn(sheet, 0.03, 0.04), await placeOn(sheet, 0.24, 0.85));
    await window.keyboard.type('Where the payments go');
    await window.keyboard.press('Enter');
    const section = sheet.getByRole('region', { name: 'Where the payments go' });
    const title = section.locator('.whiteboard-section-title');
    await title.click({ position: { x: 12, y: 12 } });
    const bar = await settledBox(sheet.locator('.sticky-toolbar'));
    expect(overlap(bar, await wordsBox(title))).toBe(false);
    await title.dblclick({ position: { x: 12, y: 12 } });
    await expect(section.getByRole('textbox', { name: 'Section title' })).toBeFocused();
    await window.keyboard.type('Refunds');
    await window.keyboard.press('Enter');
    await expect(sheet.getByRole('region', { name: 'Refunds' })).toBeVisible();

    // An arrow after a colour, the focus on the bar, moves the note picked and not the huddle's tile behind the pop-up.
    const tilePlace = () => window.evaluate(async (chatId) => (await globalThis.window.agentBoard.agents.list()).find((agent) => agent.sessionId === chatId)!.position, chat.sessionId);
    const noteLeft = () => window.evaluate(async (asked) => (await globalThis.window.agentBoard.whiteboards.read(asked)).items.find(({ kind }) => kind === 'sticky')!.x!, id);
    const [place, noteX] = [await tilePlace(), await noteLeft()];
    await note.click({ position: { x: 20, y: 20 } });
    await sheet.getByRole('button', { name: 'Blue', exact: true }).click();
    await window.keyboard.press('ArrowRight');
    await expect.poll(noteLeft).toBe(noteX + 1);
    // Longer than the pause before a nudged tile's place is saved.
    await window.waitForTimeout(600);
    expect(await tilePlace()).toEqual(place);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("an image is added to a whiteboard, and words an agent changed meanwhile are kept until the user picks their own", async () => {
  const { repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_TILE_DESIGN: '', AGENT_BOARD_CLICK_OPENS: 'popup' });
  try {
    const chat = await startChat(window, repo, 'Print your board identity');
    const token = await withDaemon(dataDir, (client) => tokenOf(client, chat.sessionId));
    const { id, note: noteId } = await window.evaluate(async (huddle) => {
      const { whiteboards } = globalThis.window.agentBoard;
      const made = await whiteboards.create({ title: 'Plan', huddle });
      const { items } = await whiteboards.change(made.id, [{ op: 'add', kind: 'sticky', x: 0, y: 0, data: { text: 'Pay' } }]);
      return { id: made.id, note: items[0]!.id };
    }, chat.sessionId);
    const words = () => window.evaluate(async (ids) => (await globalThis.window.agentBoard.whiteboards.read(ids.id)).items.find((item) => item.id === ids.noteId)?.data.text, { id, noteId });
    await window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`).getByTestId('tile-whiteboard').click();
    const sheet = window.getByTestId('agent-popup').getByTestId('whiteboard-sheet');
    const note = sheet.getByTestId('sticky');

    await note.dblclick();
    await window.keyboard.press('End');
    await window.keyboard.type(' once');
    await expect.poll(words).toBe('Pay once');
    // The agent writes over it while the note is still being typed in.
    await withDaemon(dataDir, async (client) => {
      const { whiteboard } = await client.call('board.readWhiteboard', { token, id });
      await client.call('board.changeWhiteboard', { token, id, seen: whiteboard.change, ops: [{ op: 'edit', id: noteId, data: { text: 'Pay later' } }] });
    });
    await window.keyboard.type(' a');
    const useMine = window.getByRole('button', { name: 'Use mine' });
    await expect(useMine).toHaveCount(1);
    await window.keyboard.type(' day');
    await window.keyboard.press('Escape');
    expect(await words()).toBe('Pay later');
    // One message, however many saves were refused, and it saves the last of them.
    await expect(useMine).toHaveCount(1);
    await useMine.click();
    await expect.poll(words).toBe('Pay once a day');
    await expect(note).toContainText('Pay once a day');
    await expect(useMine).toHaveCount(0);
    // The message has gone with the button pressed, and the keys are the sheet's again.
    await expect(sheet).toBeFocused();

    await sheet.getByTestId('whiteboard-image-file').setInputFiles(GRADIENT);
    await expect.poll(() => saved(window, id)).toContain('image');
    const image = sheet.locator('.react-flow__node img');
    await expect(image).toHaveCount(1);
    await expect.poll(() => image.evaluate((shown: HTMLImageElement) => shown.naturalWidth)).toBeGreaterThan(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('a Markdown and a code card are written on a whiteboard by hand, and look as one an agent adds', async () => {
  const { repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_TILE_DESIGN: '', AGENT_BOARD_CLICK_OPENS: 'popup' });
  try {
    const chat = await startChat(window, repo, 'Print your board identity');
    const token = await withDaemon(dataDir, (client) => tokenOf(client, chat.sessionId));
    const id = await window.evaluate(async (huddle) => (await globalThis.window.agentBoard.whiteboards.create({ title: 'Plan', huddle })).id, chat.sessionId);
    await withDaemon(dataDir, async (client) => {
      const { whiteboard } = await client.call('board.readWhiteboard', { token, id });
      await client.call('board.changeWhiteboard', { token, id, seen: whiteboard.change, ops: [{ op: 'add', kind: 'code', x: 0, y: 0, data: { source: 'const agent = 1;', path: 'src/agent.ts' } }] });
    });
    await window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`).getByTestId('tile-whiteboard').click();
    const sheet = window.getByTestId('agent-popup').getByTestId('whiteboard-sheet');
    const card = (kind: string) => sheet.locator(`[data-testid="whiteboard-block"][data-kind="${kind}"]`);
    const put = async (tool: string, across: number, down: number) => {
      await sheet.getByRole('button', { name: tool, exact: true }).click();
      const at = await placeOn(sheet, across, down);
      await window.mouse.click(at.x, at.y);
    };
    await expect(card('code')).toHaveCount(1);

    await put('Markdown', 0.25, 0.3);
    await window.keyboard.type('# Why\n\n- one');
    await window.keyboard.press('Escape');
    await expect(card('markdown').getByRole('heading', { name: 'Why' })).toBeVisible();
    await expect(card('markdown').getByRole('listitem')).toHaveText('one');

    // A code card's file and first line are typed beside its code, without the card closing in between.
    await put('Code', 0.75, 0.75);
    await window.keyboard.type('const user = 2;');
    const field = (name: string) => sheet.getByRole('textbox', { name });
    await field('File path').fill('src/user.ts');
    await field('First line').fill('41');
    await window.keyboard.press('Enter');
    await expect(field('File path')).toHaveCount(0);
    const byHand = card('code').filter({ hasText: 'src/user.ts' });
    await expect(byHand.locator('[data-line="41"]')).toHaveText('const user = 2;');
    for (const each of [byHand, card('code').filter({ hasText: 'src/agent.ts' })]) await expect(each.locator('.hljs-keyword')).toHaveText('const');

    // An agent renames the file while its code is typed in: both are kept, and one undo takes back only the typing.
    const agents = card('code').filter({ hasText: 'const agent' });
    await agents.dblclick();
    await field('Code').fill('const agent = 3;');
    await withDaemon(dataDir, async (client) => {
      const { whiteboard, items } = await client.call('board.readWhiteboard', { token, id });
      const item = items.find(({ data }) => (data as { path?: string }).path === 'src/agent.ts')!;
      await client.call('board.changeWhiteboard', { token, id, seen: whiteboard.change, ops: [{ op: 'edit', id: item.id, data: { path: 'src/renamed.ts' } }] });
    });
    await window.keyboard.press('Escape');
    const renamed = card('code').filter({ hasText: 'src/renamed.ts' });
    await expect(renamed.locator('[data-line="1"]')).toHaveText('const agent = 3;');
    await window.keyboard.press('ControlOrMeta+z');
    await expect(renamed.locator('[data-line="1"]')).toHaveText('const agent = 1;');

    // One left with nothing in it goes.
    await put('Markdown', 0.25, 0.75);
    await expect(card('markdown')).toHaveCount(2);
    await window.keyboard.press('Escape');
    await expect(card('markdown')).toHaveCount(1);
    await expect.poll(() => saved(window, id)).toEqual(['code', 'code', 'markdown']);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('a Mermaid block is drawn as it is written, keeps its last good drawing over a mistake, and an agent’s can load nothing nor hold up the app', async () => {
  const { repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  // Anything a diagram loads would come here.
  const asked: string[] = [];
  const outside = createServer((request, response) => {
    asked.push(request.url ?? '');
    response.end();
  });
  await new Promise<void>((listening) => outside.listen(0, '127.0.0.1', listening));
  const { port } = outside.address() as AddressInfo;
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_TILE_DESIGN: '', AGENT_BOARD_CLICK_OPENS: 'popup' });
  try {
    const chat = await startChat(window, repo, 'Print your board identity');
    const token = await withDaemon(dataDir, (client) => tokenOf(client, chat.sessionId));
    const id = await window.evaluate(async (huddle) => (await globalThis.window.agentBoard.whiteboards.create({ title: 'Plan', huddle })).id, chat.sessionId);
    const agentAdds = (source: string, y: number) =>
      withDaemon(dataDir, async (client) => {
        const { whiteboard } = await client.call('board.readWhiteboard', { token, id });
        await client.call('board.changeWhiteboard', { token, id, seen: whiteboard.change, ops: [{ op: 'add', kind: 'mermaid', x: 0, y, width: 480, height: 240, data: { source } }] });
      });
    const url = `http://127.0.0.1:${port}`;
    await agentAdds(`%%{init: {"securityLevel": "loose", "themeCSS": "@import url(${url}/css);"}}%%\nflowchart LR\n  agent["<img src='${url}/label'>"] --> B\n  click B "${url}/click"`, 0);
    await window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`).getByTestId('tile-whiteboard').click();
    const sheet = window.getByTestId('agent-popup').getByTestId('whiteboard-sheet');
    const blocks = sheet.locator('[data-testid="whiteboard-block"][data-kind="mermaid"]');
    const isDrawn = (image: HTMLImageElement) => image.complete && image.naturalWidth > 0;
    const picture = (block: Locator) => block.getByRole('img', { name: 'Mermaid diagram' });
    await expect(picture(blocks)).toBeVisible();
    await expect.poll(() => picture(blocks).evaluate(isDrawn)).toBe(true);
    const served = await app.evaluate(async ({ net }, src) => (await net.fetch(src)).text(), (await picture(blocks).getAttribute('src'))!);
    expect(served).toContain('<svg');
    // Its label says `<img src=…>` as words, so what could load is looked for in the tags; a style is looked for anywhere.
    const tags = served.match(/<[^>]*>/g)!.join('');
    expect(tags).not.toMatch(/<(script|link|foreignObject|image|img|a)[\s/>]|(href|src)="(?!#)/i);
    expect(served).not.toMatch(/@import|url\((?!["']?#)/i);
    // Its name may show the address as words, but nothing is asked of it.
    expect(served).not.toContain(`${url}/c`);

    // Written by hand: drawn as it is typed, beside its source.
    await sheet.getByRole('button', { name: 'Mermaid', exact: true }).click();
    const at = await placeOn(sheet, 0.7, 0.75);
    await window.mouse.click(at.x, at.y);
    await expect(blocks).toHaveCount(2);
    const mine = blocks.nth(1);
    const source = mine.getByRole('textbox', { name: 'Mermaid source' });
    await source.fill('sequenceDiagram\n  A->>B: hi');
    await expect.poll(() => picture(mine).evaluate(isDrawn)).toBe(true);
    const good = await picture(mine).getAttribute('src');
    await source.fill('sequenceDiagram\n  A->>');
    await expect(mine.getByRole('status')).toContainText('Parse error');
    await expect(picture(mine)).toHaveAttribute('src', good!);
    await source.fill('sequenceDiagram\n  A->>B: hello');
    await expect(mine.getByRole('status')).toHaveCount(0);
    await expect(picture(mine)).not.toHaveAttribute('src', good!);
    await window.keyboard.press('Escape');
    await expect(source).toHaveCount(0);
    await expect(picture(mine)).toBeVisible();
    // Added here, it takes its first drawing's size once it is no longer typed in, and keeps it.
    const size = () => mine.evaluate((block: HTMLElement) => [block.offsetWidth, block.offsetHeight]);
    await expect.poll(size).not.toEqual([640, 360]);
    const fitted = await size();
    await mine.dblclick();
    await source.fill('sequenceDiagram\n  A->>B: hello\n  B->>C: and on\n  C->>D: and further');
    await window.keyboard.press('Escape');
    await expect(source).toHaveCount(0);
    expect(await size()).toEqual(fitted);

    // A key pressed on its Source button is not the sheet's, which would delete the block.
    await mine.dblclick();
    await mine.getByRole('button', { name: 'Source', exact: true }).click();
    await mine.getByRole('button', { name: 'Source', exact: true }).focus();
    await window.keyboard.press('Backspace');
    await expect(blocks).toHaveCount(2);
    await source.click();
    await window.keyboard.press('Escape');
    await expect(source).toHaveCount(0);

    // An empty one left by its Diagram button leaves nothing behind.
    await sheet.getByRole('button', { name: 'Mermaid', exact: true }).click();
    const spare = await placeOn(sheet, 0.3, 0.75);
    await window.mouse.click(spare.x, spare.y);
    await expect(blocks).toHaveCount(3);
    await blocks.nth(2).getByRole('button', { name: 'Diagram', exact: true }).click();
    await expect(blocks).toHaveCount(2);

    // One that never finishes is stopped, with the window answering all the while.
    await agentAdds(`mindmap\n root\n${Array.from({ length: 4500 }, (_, n) => `${' '.repeat(2 + (n % 3))}n${n}`).join('\n')}`, 300);
    await expect(blocks).toHaveCount(3);
    await expect(blocks.getByRole('status')).toContainText('Waiting to be drawn');
    const slowest = await window.evaluate(async () => {
      let worst = 0;
      let last = performance.now();
      for (const end = last + 4_000; last < end; ) {
        await new Promise((frame) => setTimeout(frame, 50));
        const now = performance.now();
        worst = Math.max(worst, now - last);
        last = now;
      }
      return worst;
    });
    expect(slowest).toBeLessThan(1_500);
    await expect(blocks.getByRole('status')).toContainText('too long', { timeout: 15_000 });
    // Tried again by hand, it waits, and is stopped again. The button goes, and the keys are still the sheet's.
    await blocks.getByRole('button', { name: 'Try again' }).click();
    await expect(blocks.getByRole('status')).toContainText('Waiting to be drawn');
    await expect(sheet).toBeFocused();
    await expect(blocks.getByRole('status')).toContainText('too long', { timeout: 15_000 });
    // Tried again beside its source, it is still typed in.
    await blocks.getByText('too long').dblclick();
    const slow = blocks.getByRole('textbox', { name: 'Mermaid source' });
    await expect(slow).toBeFocused();
    await blocks.getByRole('button', { name: 'Try again' }).click();
    await expect(blocks.getByRole('status')).toContainText('Waiting to be drawn');
    await expect(slow).toBeFocused();
    expect(asked).toEqual([]);
  } finally {
    outside.close();
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('a Mermaid block is turned into shapes that move, and back after a warning, and one of a kind that can’t be stays a block', async () => {
  const { repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_TILE_DESIGN: '', AGENT_BOARD_CLICK_OPENS: 'popup' });
  try {
    const chat = await startChat(window, repo, 'Print your board identity');
    const token = await withDaemon(dataDir, (client) => tokenOf(client, chat.sessionId));
    const id = await window.evaluate(async (huddle) => (await globalThis.window.agentBoard.whiteboards.create({ title: 'Plan', huddle })).id, chat.sessionId);
    const items = () => withDaemon(dataDir, async (client) => (await client.call('board.readWhiteboard', { token, id })).items);
    const source = 'flowchart LR\n  A[Start] -->|go| B{Ready}';
    await withDaemon(dataDir, (client) =>
      client.call('board.changeWhiteboard', {
        token, id, seen: 0,
        ops: [
          { op: 'add', kind: 'mermaid', x: 0, y: 0, width: 480, height: 240, data: { source } },
          { op: 'add', kind: 'mermaid', x: 0, y: 400, width: 480, height: 240, data: { source: 'sequenceDiagram\n  A->>B: hi' } },
        ],
      }),
    );
    await window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`).getByTestId('tile-whiteboard').click();
    const sheet = window.getByTestId('agent-popup').getByTestId('whiteboard-sheet');
    const blocks = sheet.locator('[data-testid="whiteboard-block"][data-kind="mermaid"]');
    const shapes = sheet.getByTestId('shape');
    const bar = sheet.getByRole('group', { name: 'Shapes made from Mermaid' });
    await expect(blocks).toHaveCount(2);

    // A kind that can't be turned into shapes says so before it is pressed, and stays.
    await blocks.nth(1).click();
    const convert = sheet.getByRole('button', { name: 'Convert to shapes' });
    await expect(convert).toHaveAttribute('aria-disabled', 'true');
    await convert.hover();
    await expect(window.getByRole('tooltip')).toContainText('Only flowcharts and class diagrams can be turned into shapes');
    // Playwright won't press a disabled button unless told to.
    await convert.click({ force: true });
    await expect(blocks).toHaveCount(2);

    // A flowchart becomes shapes in its place, all of them picked, with its source kept.
    await blocks.nth(0).click();
    await sheet.getByRole('button', { name: 'Convert to shapes' }).click();
    await expect(shapes).toHaveCount(2);
    await expect(blocks).toHaveCount(1);
    await expect(sheet.locator('.react-flow__node.selected').getByTestId('shape')).toHaveCount(2);
    await expect.poll(async () => (await items()).filter(({ parent }) => parent !== null).map(({ kind }) => kind).sort()).toEqual(['connector', 'shape', 'shape']);
    expect((await items()).filter(({ kind }) => kind === 'mermaid').map(({ data }) => data.source)).toContain(source);

    // They are moved as any shape is.
    const placed = async () => (await items()).filter(({ kind }) => kind === 'shape').map(({ x }) => x);
    const before = await placed();
    await window.keyboard.press('ArrowRight');
    await expect.poll(placed).not.toEqual(before);

    // Back to the block only once the warning is answered, and one undo brings the shapes back.
    await bar.getByRole('button', { name: 'Back to Mermaid…' }).click();
    await expect(bar.getByRole('alert')).toContainText('will be lost');
    // The safe answer has the focus, so Enter pressed twice loses nothing.
    await expect(bar.getByRole('button', { name: 'Keep the shapes' })).toBeFocused();
    await bar.getByRole('button', { name: 'Keep the shapes' }).click();
    await expect(shapes).toHaveCount(2);
    // The button pressed has gone, and the keys are still the sheet's.
    await expect(sheet).toBeFocused();
    await bar.getByRole('button', { name: 'Back to Mermaid…' }).click();
    await bar.getByRole('button', { name: 'Back to Mermaid', exact: true }).click();
    await expect(shapes).toHaveCount(0);
    await expect(blocks).toHaveCount(2);
    await window.keyboard.press('ControlOrMeta+z');
    await expect(shapes).toHaveCount(2);
    await expect(blocks).toHaveCount(1);

    // Deleted, the shapes leave the block, picked: a second press takes it too.
    await shapes.first().click();
    await bar.getByRole('button', { name: 'Select all' }).click();
    await window.keyboard.press('Backspace');
    await expect(shapes).toHaveCount(0);
    await expect(blocks).toHaveCount(2);
    await expect(window.getByText('The Mermaid diagram is back in place of its shapes.')).toBeVisible();
    await window.keyboard.press('Backspace');
    await expect(blocks).toHaveCount(1);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a whiteboard's sections are stepped and presented, and one change of an agent's is undone from its history", async () => {
  const { repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_TILE_DESIGN: '', AGENT_BOARD_CLICK_OPENS: 'popup' });
  try {
    const chat = await startChat(window, repo, 'Print your board identity');
    const token = await withDaemon(dataDir, (client) => tokenOf(client, chat.sessionId));
    const id = await window.evaluate(async (huddle) => {
      const { whiteboards } = globalThis.window.agentBoard;
      const made = await whiteboards.create({ title: 'Plan', huddle });
      await whiteboards.change(made.id, [
        { op: 'add', kind: 'section', x: 0, y: 0, width: 600, height: 400, data: { title: 'Now' } },
        { op: 'add', kind: 'section', x: 3000, y: 0, width: 600, height: 400, data: { title: 'Next' } },
        { op: 'add', kind: 'sticky', x: 100, y: 120, data: { text: 'Pay once' } },
      ]);
      return made.id;
    }, chat.sessionId);
    const popup = window.getByTestId('agent-popup');
    await window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`).getByTestId('tile-whiteboard').click();
    const sheet = popup.getByTestId('whiteboard-sheet');
    const signature = sheet.getByTestId('whiteboard-signature');
    const tab = (name: string) => sheet.getByTestId('whiteboard-sections').getByRole('button', { name, exact: true });
    // The sections it is in aren't counted.
    await expect(signature).toContainText('you · 1 item');
    // Come to from the agent's own tab, which ⌘[ goes back to wherever a sheet has no use for it.
    const popupTabs = popup.getByTestId('agent-popup-tabs');
    await popupTabs.locator(`[data-testid="session-tab"][data-tab="${chat.sessionId}"]`).getByRole('tab').click();
    await expect(sheet).toHaveCount(0);
    await popupTabs.getByTestId('session-tab').filter({ hasText: 'Plan' }).getByRole('tab').click();

    // What an agent draws shows while the sheet is open, signed for and in the history.
    await withDaemon(dataDir, async (client) => {
      const { whiteboard } = await client.call('board.readWhiteboard', { token, id });
      await client.call('board.changeWhiteboard', { token, id, seen: whiteboard.change, ops: [{ op: 'add', kind: 'sticky', x: 3100, y: 120, data: { text: 'Refunds' } }] });
    });
    const refunds = sheet.getByTestId('sticky').filter({ hasText: 'Refunds' });
    await expect(refunds).toHaveCount(1);
    await expect(signature).toContainText(`${chat.name} · 1 item`);
    const says = sheet.getByTestId('whiteboard-history-says');
    await expect(says).toContainText('added Refunds');
    // Only shown as the latest, not picked: there is no undo to press.
    const undo = sheet.getByRole('button', { name: 'Undo this change' });
    await expect(undo).toHaveCount(0);
    const ticks = sheet.getByTestId('whiteboard-history').getByRole('tab');
    const before = await ticks.count();

    // Too narrow for every name, the sheet cuts the agent's short, and "you" is whole.
    const widest = (width: string) => sheet.evaluate((paper, to) => void (paper.style.maxWidth = to), width);
    await widest('160px');
    const agentsNamed = sheet.locator('.whiteboard-signature-agents');
    await expect.poll(() => agentsNamed.evaluate((names) => names.scrollWidth - names.clientWidth)).toBeGreaterThan(0);
    const [paper, names, you] = await Promise.all([settledBox(sheet), settledBox(agentsNamed), settledBox(sheet.locator('.whiteboard-signature-you'))]);
    expect(you.x).toBeGreaterThanOrEqual(paper.x);
    expect(you.x + you.width).toBeLessThanOrEqual(paper.x + paper.width);
    expect(overlap(you, names)).toBe(false);
    await widest('');
    await expect(signature).toBeVisible();

    // Stepped from section to section, and no tab of the pop-up's with it.
    const command = process.platform === 'darwin' ? 'Meta' : 'Control+Shift';
    await sheet.focus();
    await window.keyboard.press(`${command}+BracketRight`);
    await window.keyboard.press(`${command}+BracketRight`);
    await expect(tab('Next')).toHaveAttribute('aria-pressed', 'true');
    await expect(signature).toContainText('Drawn in Next by');
    await window.keyboard.press(`${command}+BracketLeft`);
    await expect(tab('Now')).toHaveAttribute('aria-pressed', 'true');
    // Presented, one section is all there is; Esc leaves that and not the pop-up.
    await tab('Present').click();
    const bar = sheet.getByTestId('whiteboard-present-bar');
    await expect(bar).toContainText('Now 1 of 2');
    await expect(sheet.getByTestId('sticky')).toHaveText(/Pay once/);
    await window.keyboard.press('ArrowRight');
    await expect(bar).toContainText('Next 2 of 2');
    await expect(sheet.getByTestId('sticky')).toHaveText(/Refunds/);
    await window.keyboard.press(`${command}+BracketLeft`);
    await expect(bar).toContainText('Now 1 of 2');
    await window.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);
    await expect(popup).toBeVisible();

    // The agent's change is undone alone, though the user has drawn since; a second press can't undo the undo.
    await tab('Section').click();
    await window.keyboard.type('Later');
    await window.keyboard.press('Enter');
    await expect(tab('Later')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => ticks.count()).toBeGreaterThan(before);
    await ticks.nth(before - 1).click();
    await expect(says).toContainText('added Refunds');
    await undo.click();
    await expect(refunds).toHaveCount(0);
    await expect(undo).toBeDisabled();
    await expect(sheet.getByTestId('whiteboard-section')).toHaveCount(3);
    await expect.poll(() => saved(window, id)).toEqual(['section', 'section', 'section', 'sticky']);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a note picked on the board has its handles round it, and several their box, while a tile beside them is expanded on its whiteboard", async () => {
  const { repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_TILE_DESIGN: '', AGENT_BOARD_CLICK_OPENS: 'expand' });
  try {
    const chat = await startChat(window, repo, 'Print your board identity');
    await window.evaluate((huddle) => globalThis.window.agentBoard.whiteboards.create({ title: 'Plan', huddle }), chat.sessionId);
    const card = window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    await expect(card.getByTestId('tile-whiteboard')).toBeVisible({ timeout: 30_000 });
    await card.dblclick();
    const expanded = window.getByTestId('expanded-tile');
    await expanded.getByRole('tab', { name: /^Plan/ }).click();
    await expect(expanded.getByTestId('whiteboard-sheet')).toHaveAttribute('data-state', 'open');

    // Two notes to the right of the tile, and a view that takes them in.
    const ids = await expanded.evaluate(async (tile) => {
      const node = tile.closest<HTMLElement>('.react-flow__node')!;
      const [x, y] = node.style.transform.match(/-?[\d.]+/g)!.map(Number);
      const add = (down: number) =>
        globalThis.window.agentBoard.items.create({ kind: 'sticky', zoneId: null, x: x! + node.offsetWidth + 80, y: y! + down, width: 180, height: 140, data: { text: 'Beside', color: '#fff3a3' } });
      return [(await add(0)).id, (await add(240)).id];
    });
    const [first, second] = ids.map((id) => window.locator(`.react-flow__node[data-id="item:${id}"]`)) as [Locator, Locator];
    // What is out of view isn't drawn.
    await expect(async () => {
      await window.getByRole('button', { name: 'Zoom out' }).click();
      for (const note of [first, second]) await expect(note).toBeInViewport({ ratio: 0.99, timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    await settledBox(second);

    await first.click({ position: { x: 30, y: 30 } });
    const corner = window.locator(`.item-handles[data-node="item:${ids[0]}"] .react-flow__resize-control.handle.bottom.right`);
    const at = centreOf(await settledBox(corner));
    const note = await settledBox(first);
    expect(Math.hypot(at.x - (note.x + note.width), at.y - (note.y + note.height))).toBeLessThan(6);
    expect(await onTop(corner)).toBe(true);
    await drag(window, at, { x: at.x + 30, y: at.y + 20 }, { hold: 'ControlOrMeta' });
    await expect.poll(async () => (await first.boundingBox())!.width).toBeGreaterThan(note.width + 15);

    await second.click({ position: { x: 30, y: 30 }, modifiers: ['Shift'] });
    const round = await settledBox(window.getByTestId('selection-box'));
    expect(overlap(round, await settledBox(first)) && overlap(round, await settledBox(second))).toBe(true);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('a whiteboard put on the board with its tool opens in a pop-up to draw on, shows what was drawn, and comes back with undo', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, {});
  try {
    const frame = window.getByTestId('whiteboard-frame');
    const popup = window.getByTestId('whiteboard-full');
    const sheet = popup.getByTestId('whiteboard-sheet');
    const pane = await settledBox(window.locator('.react-flow__pane').first());
    await window.keyboard.press('w');
    await expect(window.getByTestId('board-tool')).toHaveAttribute('data-tool', 'whiteboard');
    // Clear of the empty board's welcome, which is over its middle.
    await window.mouse.click(pane.x + pane.width / 4, pane.y + pane.height / 2);
    await expect(frame).toHaveCount(1);
    const node = window.locator('.react-flow__node', { has: frame });
    expect(await node.evaluate((element: HTMLElement) => [element.offsetWidth, element.offsetHeight])).toEqual([640, 400]);
    const id = await window.evaluate(async () => (await globalThis.window.agentBoard.whiteboards.list())[0]!.id);

    // Over the picture, where the double-click is still the object's.
    const at = await settledBox(frame);
    await window.mouse.dblclick(at.x + at.width / 2, at.y + at.height * 0.7);
    await expect(sheet).toHaveAttribute('data-state', 'open');
    await expect(sheet).toBeFocused();
    // Headed by the board it is on, then its name.
    await expect(popup.locator('.full-screen-crumb')).toHaveText('My boardWhiteboard');
    await sheet.getByTestId('whiteboard-toolbar').getByRole('button', { name: 'Sticky note', exact: true }).click();
    const note = await placeOn(sheet, 0.5, 0.5);
    await window.mouse.click(note.x, note.y);
    await window.keyboard.type('Pay once');
    // Esc leaves the note's text, with the note still picked.
    const picked = sheet.locator('[data-own-escape]');
    await window.keyboard.press('Escape');
    await expect(picked).toHaveCount(1);
    await expect.poll(() => saved(window, id)).toContain('sticky');
    // An arrow key moves the note picked, with the focus on its bar too, never the object under the pop-up.
    const before = await node.evaluate((element: HTMLElement) => element.style.transform);
    const noteLeft = () => window.evaluate(async (asked) => (await globalThis.window.agentBoard.whiteboards.read(asked)).items.find(({ kind }) => kind === 'sticky')!.x, id);
    const left = (await noteLeft())!;
    await window.keyboard.press('ArrowRight');
    await expect.poll(noteLeft).toBe(left + 1);
    await sheet.getByRole('button', { name: 'Blue', exact: true }).click();
    await window.keyboard.press('ArrowRight');
    await expect.poll(noteLeft).toBe(left + 2);
    // The next Esc leaves the note, and the pop-up stays open.
    await window.keyboard.press('Escape');
    await expect(picked).toHaveCount(0);
    await expect(popup).toBeVisible();
    // With nothing picked, on the sheet or on the pop-up's header, the delete key takes nothing: not the object behind, still selected.
    await window.keyboard.press('Backspace');
    await popup.getByRole('button', { name: 'Close', exact: true }).focus();
    await window.keyboard.press('Backspace');
    // Nor does a paste add to the board behind.
    await app.evaluate(({ clipboard }) => clipboard.writeText('https://example.test/plan'));
    await window.keyboard.press('Meta+v');
    // Long enough for a paste to have reached the daemon, had it added anything.
    await window.waitForTimeout(500);
    expect(await window.evaluate(async () => (await globalThis.window.agentBoard.items.list()).map(({ kind }) => kind))).toEqual(['whiteboard']);
    await sheet.focus();
    await window.keyboard.press('Escape');
    await expect(popup).toBeHidden();
    await expect(frame).toHaveCount(1);
    expect(await node.evaluate((element: HTMLElement) => element.style.transform)).toBe(before);
    await expect(frame.getByTestId('sticky')).toContainText('Pay once');

    // Off the board with its key and back with undo: nothing of the sheet is lost.
    await node.click({ position: { x: 60, y: 14 } });
    await window.keyboard.press('Backspace');
    await expect(frame).toHaveCount(0);
    await window.keyboard.press('Meta+z');
    await expect(frame.getByTestId('sticky')).toContainText('Pay once');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a key pressed right after the Esc that ends a note's typing is the whiteboard's: an arrow moves the note, and Esc leaves it with the pop-up open", async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, {});
  try {
    const popup = window.getByTestId('whiteboard-full');
    const sheet = popup.getByTestId('whiteboard-sheet');
    const pane = await settledBox(window.locator('.react-flow__pane').first());
    await window.keyboard.press('w');
    await window.mouse.click(pane.x + pane.width / 4, pane.y + pane.height / 2);
    const at = await settledBox(window.getByTestId('whiteboard-frame'));
    await window.mouse.dblclick(at.x + at.width / 2, at.y + at.height * 0.7);
    await expect(sheet).toBeFocused();
    await sheet.getByTestId('whiteboard-toolbar').getByRole('button', { name: 'Sticky note', exact: true }).click();
    const note = await placeOn(sheet, 0.5, 0.5);
    await window.mouse.click(note.x, note.y);
    const typed = sheet.getByRole('textbox', { name: 'Note text', exact: true });
    await expect(typed).toBeFocused();
    await window.keyboard.type('Pay once');
    const id = await window.evaluate(async () => (await globalThis.window.agentBoard.whiteboards.list())[0]!.id);
    await expect.poll(() => saved(window, id)).toContain('sticky');
    const noteLeft = () => window.evaluate(async (asked) => (await globalThis.window.agentBoard.whiteboards.read(asked)).items.find(({ kind }) => kind === 'sticky')!.x, id);
    const left = await noteLeft();

    /** Presses Esc, then `key` while the window is still busy with it, so that nothing the app put off comes between them. */
    const escThen = async (key: string) => {
      await window.evaluate(() => {
        const busy = (event: KeyboardEvent) => {
          if (event.key !== 'Escape') return;
          globalThis.window.removeEventListener('keydown', busy, true);
          const until = performance.now() + 300;
          while (performance.now() < until);
        };
        globalThis.window.addEventListener('keydown', busy, true);
      });
      await Promise.all([window.keyboard.press('Escape'), window.keyboard.press(key)]);
    };
    // Softly, so that a run without the one still says how the other does.
    const softly = expect.configure({ soft: true });
    await escThen('ArrowRight');
    await expect(typed).toHaveCount(0);
    await softly.poll(noteLeft).toBe(left + 1);

    await expect(sheet).toBeFocused();
    await window.keyboard.press('Enter');
    await expect(typed).toBeFocused();
    await escThen('Escape');
    await expect(typed).toHaveCount(0);
    await softly(sheet.locator('[data-own-escape]')).toHaveCount(0);
    await softly(popup).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('a blank whiteboard is started from its frame, with a card to type in or by asking an agent on its board', async () => {
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    // Close up, where a frame says how to start it, with the agent's zone well out of its way.
    const pane = await settledBox(window.locator('.react-flow__pane').first());
    await window.keyboard.press('w');
    await window.mouse.click(pane.x + pane.width / 4, pane.y + pane.height / 2);
    const frame = window.getByTestId('whiteboard-frame');
    const popup = window.getByTestId('whiteboard-full');
    const starts = frame.getByTestId('whiteboard-empty');
    await expect(starts).toBeVisible();
    const id = await window.evaluate(async () => (await globalThis.window.agentBoard.whiteboards.list())[0]!.id);
    const chat = await startChat(window, repo, 'Plan the checkout', 6000);
    await settledBox(frame);

    // An agent is asked without opening it, and none is picked for one in no huddle.
    await starts.getByRole('button', { name: 'Ask an agent' }).click();
    const box = window.getByRole('dialog', { name: 'Ask an agent to draw' });
    const send = box.getByRole('button', { name: 'Send' });
    await box.getByLabel('What to draw').fill('How an order is paid');
    await expect(send).toBeDisabled();
    await box.getByLabel('Agent').selectOption(chat.sessionId);
    await send.click();
    await expect(box).toBeHidden();
    await expect(popup).toBeHidden();
    const heard = () =>
      window.evaluate(async (sessionId) => {
        const { entries } = await globalThis.window.agentBoard.agents.transcript(sessionId, 0);
        return entries.flatMap((entry) => (entry.kind === 'user' ? [entry.text] : []));
      }, chat.sessionId);
    await expect.poll(heard, { timeout: 30_000 }).toContain(`Draw into whiteboard:${id.slice(0, 8)}: How an order is paid`);

    // Markdown opens it with one card, already typed in; one undo takes it away, and the ways to start are back.
    await starts.getByRole('button', { name: 'Markdown' }).click();
    const sheet = popup.getByTestId('whiteboard-sheet');
    await expect(sheet.getByTestId('whiteboard-block')).toHaveCount(1);
    await expect(sheet.getByTestId('whiteboard-block').locator('textarea')).toBeFocused();
    await expect.poll(() => saved(window, id)).toEqual(['markdown', 'section']);
    await expect(sheet.getByTestId('whiteboard-empty')).toHaveCount(0);
    await window.keyboard.press('Escape');
    await sheet.focus();
    await window.keyboard.press('ControlOrMeta+z');
    await expect(sheet.getByTestId('whiteboard-empty')).toBeVisible();
    await expect.poll(() => saved(window, id)).toEqual(['section']);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
  }
});

test("a whiteboard moves between a huddle's tab and the board both ways, and closing or deleting the huddle asks about one that is only its tab", async () => {
  test.setTimeout(90_000);
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_TILE_DESIGN: '', AGENT_BOARD_CLICK_OPENS: 'popup' });
  try {
    const chat = await startChat(window, repo, 'Plan the checkout');
    const id = await window.evaluate(async (huddle) => {
      const { whiteboards } = globalThis.window.agentBoard;
      const made = await whiteboards.create({ title: 'Plan', huddle });
      await whiteboards.change(made.id, [{ op: 'add', kind: 'section', x: 0, y: 0, width: 1200, height: 760, data: { title: 'Sketch', color: null } }]);
      return made.id;
    }, chat.sessionId);
    const placed = () =>
      window.evaluate(async (asked) => {
        const { huddle, itemId } = (await globalThis.window.agentBoard.whiteboards.list()).find((each) => each.id === asked)!;
        return { huddle, onBoard: itemId !== null };
      }, id);
    const card = window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    const popup = window.getByTestId('agent-popup');
    await expect(card).toBeVisible({ timeout: 30_000 });

    // Moved to the board from the tab's menu, it is no tab.
    await card.getByTestId('tile-whiteboard').click();
    const more = popup.getByTestId('whiteboard-tab-more');
    await more.click();
    await window.getByRole('menuitem', { name: /^Move to the board/ }).click();
    await expect.poll(placed).toEqual({ huddle: null, onBoard: true });
    await expect(more).toHaveCount(0);
    // The chat has the keys again, as when any view over it goes, so Esc would be the agent's.
    await expect(popup.locator('.session-window-main :is(.xterm-helper-textarea, textarea)').first()).toBeFocused();
    await popup.getByRole('button', { name: 'Back to its tile', exact: true }).click();
    await expect(popup).toBeHidden();

    // Made the huddle's tab again from its frame, whose chip and a double-click then open it there, and off the board from the tab.
    await window.getByRole('button', { name: 'Fit View' }).click();
    const frame = window.getByTestId('whiteboard-frame');
    await settledBox(frame);
    await frame.click();
    await window.getByRole('button', { name: "Make it a huddle's tab" }).click();
    await window.getByRole('menuitem', { name: chat.name }).click();
    await expect.poll(placed).toEqual({ huddle: chat.sessionId, onBoard: true });
    await frame.getByTestId('whiteboard-frame-huddle').click();
    await expect(more).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(popup).toBeHidden();
    const at = await settledBox(frame);
    await window.mouse.dblclick(at.x + at.width / 2, at.y + at.height * 0.7);
    await expect(popup.getByTestId('huddle-on-board')).toHaveText('Also on the board');
    await more.click();
    await window.getByRole('menuitem', { name: /^Take off the board/ }).click();
    await expect.poll(placed).toEqual({ huddle: chat.sessionId, onBoard: false });
    await expect(popup.getByTestId('huddle-on-board')).toHaveCount(0);
    // By its button: the menu gave the focus back to its ⋯, whose tooltip takes the first Esc.
    await popup.getByRole('button', { name: 'Back to its tile', exact: true }).click();
    await expect(popup).toBeHidden();

    // Closing, which only its tile's ⋯ offers, asks, with the board as the default.
    const close = window.getByRole('menuitem', { name: 'Close huddle…' });
    await expect(async () => {
      if (await close.isVisible()) return;
      await window.keyboard.press('Escape');
      // The tile's buttons take no click until the pointer is over it.
      await card.hover({ timeout: 2_000 });
      await card.getByRole('button', { name: 'More', exact: true }).click({ timeout: 2_000 });
      await expect(close).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await close.click();
    const ask = window.getByRole('alertdialog', { name: 'Close huddle?' });
    await expect(ask).toContainText('“Plan” is only in this huddle. Where should it go?');
    await expect(ask.getByRole('button', { name: 'Put on the board' })).toHaveAttribute('aria-pressed', 'true');
    await ask.getByRole('button', { name: 'Close huddle' }).click();
    await expect.poll(placed, { timeout: 20_000 }).toEqual({ huddle: chat.sessionId, onBoard: true });
    await expect(frame).toHaveCount(1);

    // Off the board, it is only the ended huddle's tab: deleting the chat asks too, and Delete leaves it in no place.
    await window.evaluate((asked) => globalThis.window.agentBoard.whiteboards.place({ id: asked, place: null }), id);
    await expect(frame).toHaveCount(0);
    await card.click({ button: 'right' });
    await window.getByRole('menuitem', { name: /^Delete agent/ }).click();
    const askDelete = window.getByRole('alertdialog', { name: 'Delete agent?' });
    await askDelete.getByRole('button', { name: 'Delete', exact: true }).click();
    await askDelete.getByRole('button', { name: 'Delete agent' }).click();
    await expect(card).toHaveCount(0, { timeout: 20_000 });
    await expect.poll(placed).toEqual({ huddle: null, onBoard: false });
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
  }
});

test("a whiteboard's tab is dragged onto the board and its frame onto another huddle, each one undo, and Esc in a drag changes nothing", async () => {
  test.setTimeout(90_000);
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_TILE_DESIGN: '', AGENT_BOARD_CLICK_OPENS: 'popup' });
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    const zone = await addRepoZone(window, repo);
    const chat = await startAgent(window, { zoneId: zone.id, prompt: 'Plan the checkout', huddleChat: true });
    const other = await startAgent(window, { zoneId: zone.id, prompt: 'Plan the refunds', huddleChat: true });
    const id = await window.evaluate(async (huddle) => (await globalThis.window.agentBoard.whiteboards.create({ title: 'Plan', huddle })).id, chat.sessionId);
    const placed = () =>
      window.evaluate(async (asked) => {
        const { huddle, itemId } = (await globalThis.window.agentBoard.whiteboards.list()).find((each) => each.id === asked)!;
        return { huddle, onBoard: itemId !== null };
      }, id);
    const card = (sessionId: string) => window.locator(`[data-huddle][data-session-id="${sessionId}"]`);
    const popup = window.getByTestId('agent-popup');
    const scrim = window.getByTestId('agent-popup-scrim');
    const frame = window.getByTestId('whiteboard-frame');
    const tab = popup.locator(`.session-tab[data-tab="whiteboard:${id}"]`);
    await expect(card(other.sessionId)).toBeVisible({ timeout: 30_000 });
    await window.getByRole('button', { name: 'Fit View' }).click();
    await settledBox(card(chat.sessionId));
    await card(chat.sessionId).getByTestId('tile-whiteboard').click();
    await expect(tab).toBeVisible();

    // Over the pop-up's body it would split it; over the dimmed board it would go there, and only then does the pop-up give way.
    const side = popup.locator('[data-testid="window-pane-drop"][data-words]');
    const takeTab = async () => {
      const from = centreOf(await settledBox(tab));
      await window.mouse.move(from.x, from.y);
      await window.mouse.down();
      const body = await settledBox(popup);
      await window.mouse.move(body.x + body.width * 0.96, body.y + body.height * 0.6, { steps: 12 });
      await expect(side).toHaveAttribute('data-zone', 'right');
      await expect(scrim).not.toHaveAttribute('data-gives-way', 'true');
      // Just past its foot, where the strip that resizes it is. A step more there: the first over a new element is only its dragenter.
      const out = { x: body.x + body.width / 2, y: body.y + body.height + 4 };
      await window.mouse.move(out.x - 4, out.y, { steps: 6 });
      await window.mouse.move(out.x, out.y);
      await expect(scrim).toHaveAttribute('data-gives-way', 'true');
      await expect(side).toHaveCount(0);
      return out;
    };
    await takeTab();
    await window.keyboard.press('Escape');
    await window.mouse.up();
    // The pointer moving with no button down tells the app the drag is over, if its end was not heard.
    await window.mouse.move(400, 300);
    await expect(scrim).not.toHaveAttribute('data-gives-way', 'true');
    await expect(popup).toBeVisible();
    expect(await placed()).toEqual({ huddle: chat.sessionId, onBoard: false });

    // Let go there, its frame is centred under the pointer, and the tab stays.
    const letGo = await takeTab();
    await window.mouse.up();
    await expect(frame).toHaveCount(1);
    await expect.poll(placed).toEqual({ huddle: chat.sessionId, onBoard: true });
    await expect(tab).toBeVisible();
    await popup.getByRole('button', { name: 'Back to its tile', exact: true }).click();
    await expect(popup).toBeHidden();
    const middle = centreOf(await settledBox(frame));
    expect(Math.abs(middle.x - letGo.x)).toBeLessThan(6);
    expect(Math.abs(middle.y - letGo.y)).toBeLessThan(6);
    await window.keyboard.press('Meta+z');
    await expect(frame).toHaveCount(0);
    await expect.poll(placed).toEqual({ huddle: chat.sessionId, onBoard: false });
    await window.keyboard.press('Meta+Shift+z');
    await expect(frame).toHaveCount(1);

    // Its frame over the other huddle's tile lights it; Esc puts the frame back, and letting go then does nothing.
    await window.getByRole('button', { name: 'Fit View' }).click();
    await settledBox(frame);
    // Its place on the board, not on the screen: a drag held near the window's edge pans the view.
    const place = () => nodeRect(window.locator('.react-flow__node', { has: frame }));
    const before = await place();
    const taker = card(other.sessionId);
    const overOther = async () => {
      const from = await settledBox(frame);
      await window.mouse.move(from.x + from.width * 0.3, from.y + 8);
      await window.mouse.down();
      const to = centreOf(await settledBox(card(other.sessionId)));
      await window.mouse.move(to.x, to.y, { steps: 12 });
      await expect(taker).toHaveAttribute('data-drop-over', 'true');
    };
    await overOther();
    await window.keyboard.press('Escape');
    await expect(taker).not.toHaveAttribute('data-drop-over', 'true');
    await expect.poll(place).toEqual(before);
    const back = await settledBox(frame);
    await window.mouse.move(back.x + back.width, back.y + back.height, { steps: 4 });
    await window.mouse.up();
    expect(await place()).toEqual(before);
    expect(await placed()).toEqual({ huddle: chat.sessionId, onBoard: true });

    // Let go on it, it is that huddle's tab and no other's, its frame back where it was; one undo gives it back.
    await overOther();
    await window.mouse.up();
    await expect.poll(placed).toEqual({ huddle: other.sessionId, onBoard: true });
    await expect.poll(place).toEqual(before);
    await window.keyboard.press('Meta+z');
    await expect.poll(placed).toEqual({ huddle: chat.sessionId, onBoard: true });
    await expect.poll(place).toEqual(before);

    // In no huddle since, its frame stays as the drop that made it is undone: it would be in no place.
    const moveTo = (to: { huddle?: string | null; place?: null }) => window.evaluate((asked) => globalThis.window.agentBoard.whiteboards.place(asked), { id, ...to });
    await moveTo({ huddle: null });
    await expect.poll(placed).toEqual({ huddle: null, onBoard: true });
    await window.keyboard.press('Meta+z');
    await expect(window.getByText('“Plan” stays on the board, as it is in no huddle now')).toBeVisible();
    await expect(frame).toHaveCount(1);
    expect(await placed()).toEqual({ huddle: null, onBoard: true });

    // Taken off the board as it is dragged, it leaves nothing lit, and Esc to what is next: here, the armed tool.
    await overOther();
    await moveTo({ huddle: chat.sessionId, place: null });
    await expect(frame).toHaveCount(0);
    await expect(taker).not.toHaveAttribute('data-drop-over', 'true');
    await window.mouse.move(400, 300, { steps: 2 });
    await window.mouse.up();
    await window.keyboard.press('w');
    await expect(window.getByTestId('board-tool')).toHaveAttribute('data-tool', 'whiteboard');
    await window.keyboard.press('Escape');
    await expect(window.getByTestId('board-tool')).toHaveCount(0);

    // With its frame on another board, its tab let go here leaves that where it is, and says so.
    const sideId = await window.evaluate(async (asked) => {
      const { boards, whiteboards } = globalThis.window.agentBoard;
      const side = await boards.create({ name: 'Side' });
      await whiteboards.place({ id: asked, place: { zoneId: null, x: 40, y: 60, boardId: side.id } });
      return side.id;
    }, id);
    const frames = () =>
      window.evaluate(async () => (await globalThis.window.agentBoard.items.list()).filter(({ kind }) => kind === 'whiteboard').map(({ boardId, zoneId, x, y }) => ({ boardId, zoneId, x, y })));
    const onSide = [{ boardId: sideId, zoneId: null, x: 40, y: 60 }];
    expect(await frames()).toEqual(onSide);
    await card(chat.sessionId).getByTestId('tile-whiteboard').click();
    await expect(tab).toBeVisible();
    await takeTab();
    await window.mouse.up();
    await expect(window.getByText('“Plan” is on another board.')).toBeVisible();
    await expect(frame).toHaveCount(0);
    expect(await frames()).toEqual(onSide);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
  }
});
