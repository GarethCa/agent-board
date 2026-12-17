import { expect, type Locator, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { launch } from './agent-helpers.ts';
import { centreOf, drag, onTop, overlap, settledBox, tokenOf, withDaemon, wordsBox } from './board-helpers.ts';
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

/** A huddle whose chat is given `prompt`. */
const startChat = (window: Page, repo: string, prompt: string) =>
  window.evaluate(
    async ({ path, prompt }) => {
      const { agentBoard } = globalThis.window;
      const added = await agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 1600, height: 900, color: '#4c6ef5' });
      if (added.status !== 'added') throw new Error(added.message);
      const result = await agentBoard.agents.spawn({ zoneId: added.zone.id, prompt: prompt, huddleChat: true, cols: 100, rows: 30 });
      if (result.status !== 'started') throw new Error(result.message);
      return result.agent;
    },
    { path: repo, prompt },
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
