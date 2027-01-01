import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { ENVELOPE, launch, restartApp, transcriptIn, windowKey } from './agent-helpers.ts';
import { addRepoZone, huddlesOpenAs, startAgent } from './huddle-helpers.ts';
import { removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

const popUp = (window: Page) => window.getByTestId('agent-popup');
/** The pop-up's sides, when it shows `count` of them. */
const sides = (window: Page, count: number) => popUp(window).locator(`[data-testid="window-panes"][data-panes="${count}"]`);

/** Takes `from` by the mouse and holds it over the point `x`, `y` of the panes `over`, each a share of their size. */
async function holdOver(window: Page, from: Locator, over: Locator, { x, y }: { x: number; y: number }): Promise<void> {
  const [start, panes] = [(await from.boundingBox())!, (await over.boundingBox())!];
  await window.mouse.move(start.x + Math.min(20, start.width / 2), start.y + start.height / 2);
  await window.mouse.down();
  await window.mouse.move(panes.x + panes.width * x, panes.y + panes.height * y, { steps: 16 });
}

/** One of the steps a long conversation is made of, each long enough to wrap in half a pop-up. */
const step = (n: number) => ({
  ...ENVELOPE,
  type: 'assistant',
  timestamp: new Date(Date.now() + n * 1000).toISOString(),
  message: {
    id: `msg_step_${n}`,
    type: 'message',
    role: 'assistant',
    model: 'fake',
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: `Step ${n}. The watch settings are read from the zone, checked, and saved again, and what they were before is kept until the zone is closed.` }],
  },
});

/** A point of the pop-up's Board tab with no tile near it, once its tiles are drawn. */
async function bareSpot(window: Page, members = 2): Promise<{ x: number; y: number }> {
  await expect(popUp(window).locator('.react-flow__node-member')).toHaveCount(members);
  return popUp(window)
    .getByTestId('huddle-board')
    .evaluate((board) => {
      const { left, top, right, bottom } = board.getBoundingClientRect();
      const bare = (x: number, y: number) => document.elementFromPoint(x, y)?.classList.contains('react-flow__pane') === true;
      for (let y = bottom - 60; y > top + 60; y -= 20)
        for (let x = left + 60; x < right - 60; x += 20) if ([-40, 0, 40].every((by) => bare(x + by, y) && bare(x, y + by))) return { x, y };
      throw new Error('no bare board in the Board tab');
    });
}

test("an agent beside another leaves its side while it is in a window of its own and is back as that closes; deleted while a note is typed in on the Board, its side goes and the note keeps the keyboard; then the Board and a whiteboard have sides of their own, with what is typed in them, after a restart too", async () => {
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const appEnv = { ...env, AGENT_BOARD_CLICK_OPENS: '' };
  let { app, window } = await launch(dataDir, appEnv);
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    const zone = await addRepoZone(window, repo);
    await huddlesOpenAs(window, 'Card');
    const chat = await startAgent(window, { zoneId: zone.id, prompt: 'Watch settings for a zone', huddleChat: true });
    const helper = await startAgent(window, { zoneId: zone.id, prompt: 'Build the watch settings', huddle: chat.sessionId, role: 'implementer' });
    await window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`).dblclick({ timeout: 30_000 });
    const tab = (key: string) => popUp(window).getByTestId('agent-popup-tabs').locator(`[data-testid="session-tab"][data-tab="${key}"]`);
    await tab(helper.sessionId).getByRole('tab').click({ button: 'right' });
    await window.getByRole('menuitem', { name: /^Open beside(?!…)/ }).click();
    await expect(sides(window, 2)).toHaveCount(1);

    await tab(helper.sessionId).getByRole('tab').click({ button: 'right' });
    const [out] = await Promise.all([
      app.waitForEvent('window'),
      window.getByRole('menuitem', { name: 'Pop out', exact: true }).click(),
    ]);
    await expect(sides(window, 1)).toHaveCount(1);
    await out.close();
    await expect(sides(window, 2)).toHaveCount(1);

    await tab('board').getByRole('tab').click();
    // A double-click on bare board: a new note, ready to type into.
    const spot = await bareSpot(window);
    await window.mouse.dblclick(spot.x, spot.y);
    const editor = popUp(window).getByRole('textbox', { name: 'Note text' });
    await expect(editor).toBeFocused();
    await window.evaluate((id) => globalThis.window.agentBoard.agents.delete(id, true), helper.sessionId);
    await expect(tab(helper.sessionId)).toHaveCount(0);
    await expect(tab('board')).toHaveAttribute('data-active', 'true');
    await expect(editor).toBeFocused();
    await window.keyboard.type(' still typed here');
    await expect(editor).toHaveValue(' still typed here');
    await tab(chat.sessionId).getByRole('tab').click();
    await expect(sides(window, 1)).toHaveCount(1);

    const panes = () => popUp(window).getByTestId('window-panes');
    /** What a tab is dragged over: the panes, or the view that hides them. */
    const body = () => popUp(window).locator('[data-testid="window-panes"]:visible, [data-testid="session-window-cover"]');
    const drop = () => popUp(window).locator('[data-testid="window-pane-drop"][data-words]');
    const inSide = (name: string) => panes().getByTestId('session-tab').filter({ hasText: name });
    const board = () => popUp(window).getByTestId('huddle-board');
    await holdOver(window, tab('board'), body(), { x: 0.97, y: 0.5 });
    await expect(drop()).toHaveAttribute('data-zone', 'right');
    await expect(drop().locator('.window-pane-drop-dropped')).toHaveText('the board');
    await expect(sides(window, 1)).toHaveCount(1);
    await window.mouse.up();
    // It is in its side alone: not in the row too, nor drawn twice.
    await expect(sides(window, 2)).toHaveCount(1);
    await expect(tab('board')).toHaveCount(0);
    await expect(board()).toHaveCount(1);
    await expect(board()).toContainText('still typed here');

    // The × puts it back in the row, where a click opens it as before.
    await inSide('Board').getByRole('button', { name: 'Close Board' }).click();
    await expect(sides(window, 1)).toHaveCount(1);
    await expect(board()).toHaveCount(0);
    await tab('board').getByRole('tab').click();
    await expect(board()).toHaveCount(1);
    // Dragged while a note is typed in, it takes every word along.
    const another = await bareSpot(window, 1);
    await window.mouse.dblclick(another.x, another.y);
    await expect(editor).toBeFocused();
    await window.keyboard.type('typed as it moves');
    await holdOver(window, tab('board'), body(), { x: 0.03, y: 0.5 });
    await expect(drop()).toHaveAttribute('data-zone', 'left');
    await window.mouse.up();
    await expect(sides(window, 2)).toHaveCount(1);
    await expect(board()).toHaveCount(1);
    await expect(board()).toContainText('typed as it moves');
    await inSide('Board').getByRole('button', { name: 'Close Board' }).click();
    await expect(sides(window, 1)).toHaveCount(1);

    // A whiteboard being typed on keeps its words as it goes to a side, and has the keyboard there.
    const { id } = await window.evaluate((huddle) => globalThis.window.agentBoard.whiteboards.create({ title: 'Plan', huddle }), chat.sessionId);
    const sheet = () => popUp(window).getByTestId('whiteboard-sheet');
    const plan = () => tab(`whiteboard:${id}`);
    await plan().getByRole('tab').click();
    await sheet().getByTestId('whiteboard-toolbar').getByRole('button', { name: 'Sticky note', exact: true }).click();
    const paper = (await sheet().boundingBox())!;
    await window.mouse.click(paper.x + paper.width * 0.5, paper.y + paper.height * 0.45);
    await window.keyboard.type('Pay once');
    await expect(sheet().getByTestId('sticky').getByRole('textbox')).toBeFocused();
    await holdOver(window, plan(), body(), { x: 0.97, y: 0.5 });
    await expect(drop()).toHaveAttribute('data-zone', 'right');
    await window.mouse.up();
    await expect(sides(window, 2)).toHaveCount(1);
    await expect(plan()).toHaveCount(0);
    await expect(sheet()).toHaveCount(1);
    await expect(sheet().getByTestId('sticky')).toContainText('Pay once');
    await expect(sheet()).toBeFocused();

    // The app quit with it there, the split is back, and what was typed.
    ({ app, window } = await restartApp(app, window, dataDir, appEnv));
    await window.emulateMedia({ reducedMotion: 'reduce' });
    await window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`).dblclick({ timeout: 30_000 });
    await expect(sides(window, 2)).toHaveCount(1);
    await expect(sheet().getByTestId('sticky')).toContainText('Pay once');

    // Back in the row by the mouse, it is the view that is on, and nothing is left beside the agent.
    const row = (await popUp(window).getByTestId('agent-popup-tabs').boundingBox())!;
    const from = (await inSide('Plan').boundingBox())!;
    const last = (await tab(chat.sessionId).boundingBox())!;
    await window.mouse.move(from.x + 20, from.y + from.height / 2);
    await window.mouse.down();
    await window.mouse.move(last.x + last.width - 4, row.y + row.height / 2, { steps: 16 });
    await window.mouse.up();
    await expect(sides(window, 1)).toHaveCount(1);
    await expect(plan()).toHaveAttribute('data-active', 'true');
    await expect(sheet()).toHaveCount(1);

    // Taken from the huddle while it has a side, its side goes; given back, it is a tab of the row.
    await holdOver(window, plan(), body(), { x: 0.97, y: 0.5 });
    await expect(drop()).toHaveAttribute('data-zone', 'right');
    await window.mouse.up();
    await expect(sides(window, 2)).toHaveCount(1);
    const giveTo = (huddle: string | null) => window.evaluate((to) => globalThis.window.agentBoard.whiteboards.place(to), { id, huddle });
    await giveTo(null);
    await expect(sides(window, 1)).toHaveCount(1);
    await expect(sheet()).toHaveCount(0);
    await giveTo(chat.sessionId);
    await expect(plan()).toHaveCount(1);
    await expect(sides(window, 1)).toHaveCount(1);
    await expect(sheet()).toHaveCount(0);

    // Dropped in the middle of the Board, over the only side, it shows in the Board's place.
    await tab('board').getByRole('tab').click();
    await expect(board()).toHaveCount(1);
    await holdOver(window, plan(), body(), { x: 0.5, y: 0.5 });
    await expect(drop()).toHaveAttribute('data-zone', 'center');
    await window.mouse.up();
    await expect(plan()).toHaveAttribute('data-active', 'true');
    await expect(sheet()).toHaveCount(1);
    await expect(board()).toHaveCount(0);
    await expect(sides(window, 1)).toHaveCount(1);

    // A side with the Board behind the whiteboard is back whole, with the same one on, though each is read after the split.
    await tab(chat.sessionId).getByRole('tab').click();
    await holdOver(window, tab('board'), body(), { x: 0.97, y: 0.5 });
    await expect(drop()).toHaveAttribute('data-zone', 'right');
    await window.mouse.up();
    await expect(sides(window, 2)).toHaveCount(1);
    await holdOver(window, plan(), body(), { x: 0.75, y: 0.5 });
    await expect(drop()).toHaveAttribute('data-zone', 'center');
    await window.mouse.up();
    const bothInSide = async () => {
      await expect(sides(window, 2)).toHaveCount(1);
      await expect(sheet().getByTestId('sticky')).toContainText('Pay once');
      await expect(inSide('Plan')).toHaveAttribute('data-active', 'true');
      await expect(inSide('Board')).toHaveCount(1);
      await expect(inSide('Board')).not.toHaveAttribute('data-active');
      await expect(board()).toHaveCount(0);
      await expect(tab('board')).toHaveCount(0);
      await expect(plan()).toHaveCount(0);
    };
    await bothInSide();
    ({ app, window } = await restartApp(app, window, dataDir, appEnv));
    await window.emulateMedia({ reducedMotion: 'reduce' });
    await window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`).dblclick({ timeout: 30_000 });
    await bothInSide();

    // Taken from the huddle while the pop-up is closed, it has left the split as that opens, the Board keeping the side.
    await window.keyboard.press('ControlOrMeta+Escape');
    await expect(popUp(window)).toHaveCount(0);
    await giveTo(null);
    await window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`).dblclick({ timeout: 30_000 });
    await expect(sides(window, 2)).toHaveCount(1);
    await expect(inSide('Board')).toHaveAttribute('data-active', 'true');
    await expect(inSide('Plan')).toHaveCount(0);
    await expect(board()).toHaveCount(1);
    await expect(sheet()).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("⇧↵ on another agent in ⌘K, in an agent's expanded tile, saves no side that its pop-up would then show", async () => {
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_CLICK_OPENS: '' });
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    const zone = await addRepoZone(window, repo);
    const fern = await startAgent(window, { zoneId: zone.id, prompt: 'Find the TODOs', name: 'Fern' });
    const moss = await startAgent(window, { zoneId: zone.id, prompt: 'Find the TODOs', name: 'Moss' });
    const tileOf = (sessionId: string) => window.locator(`.react-flow__node[data-id="agent:${sessionId}"]`);
    await expect(tileOf(moss.sessionId)).toBeVisible({ timeout: 30_000 });
    await tileOf(fern.sessionId).getByTestId('agent-tile').dblclick();
    await popUp(window).getByRole('button', { name: 'Expand', exact: true }).click();
    const expanded = window.getByTestId('expanded-tile');
    await expanded.getByTestId('session-terminal').click();
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('Moss');
    const row = window.getByTestId('spotlight-row').filter({ hasText: 'Moss' }).first();
    await expect(row).toHaveAttribute('aria-selected', 'true');
    await window.keyboard.press('Shift+Enter');
    await expect(row).toHaveCount(0);
    await expect(window.locator(`.react-flow__node.selected[data-id="agent:${moss.sessionId}"]`)).toHaveCount(1);

    await expanded.getByRole('button', { name: 'Back to its tile' }).click();
    await expect(expanded).toHaveCount(0);
    // The view is on Moss now, Fern's tile maybe out of it.
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('Fern');
    await expect(window.getByTestId('spotlight-row').filter({ hasText: 'Fern' }).first()).toHaveAttribute('aria-selected', 'true');
    await window.keyboard.press('Shift+Enter');
    await expect(popUp(window)).toHaveAttribute('data-session-id', fern.sessionId);
    await expect(sides(window, 1)).toHaveCount(1);
    await expect(popUp(window)).not.toHaveAttribute('data-split', 'true');
    // The pop-up shows one side until the layout is read, so the layout itself is what tells.
    const saved = await window.evaluate((id) => globalThis.window.agentBoard.shells.windowLayout({ kind: 'agent', id }), fern.sessionId);
    expect(JSON.stringify(saved)).not.toContain('"session"');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("an agent's chat goes beside its terminal by its word in the header, stays so as the pop-up closes, and is one tab again when closed or dropped back, with what was typed to it and the place in it kept", async () => {
  const { dir, repo, env } = scratch('busy');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_CLICK_OPENS: '', FAKE_HARNESS_BACKLOG_LINES: '200' });
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    const zone = await addRepoZone(window, repo);
    const fern = await startAgent(window, { zoneId: zone.id, prompt: 'Find the TODOs', name: 'Fern' });
    const tile = window.locator(`.react-flow__node[data-id="agent:${fern.sessionId}"]`).getByTestId('agent-tile');
    await tile.dblclick({ timeout: 30_000 });
    const panes = popUp(window).getByTestId('window-panes');
    const view = popUp(window).getByTestId('agent-popup-switch');
    const word = (name: 'Chat' | 'Terminal') => view.getByRole('button', { name, exact: true });
    const half = (name: 'Chat' | 'Terminal') => panes.getByTestId('session-tab').filter({ hasText: name });
    const drop = popUp(window).getByTestId('window-pane-drop');
    const message = popUp(window).getByLabel('Message to the agent');
    const terminalInput = popUp(window).locator('.session-terminal-view .xterm-helper-textarea');
    await expect(word('Terminal')).toHaveAttribute('aria-pressed', 'true');

    // Let go over the terminal's scrollbar, at its right edge.
    const edge = { x: 0.98, y: 0.5 };
    const box = (await panes.boundingBox())!;
    const point = { x: box.x + box.width * edge.x, y: box.y + box.height * edge.y };
    await expect.poll(() => window.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.xterm .scrollbar') != null, point)).toBe(true);
    await holdOver(window, word('Chat'), panes, edge);
    await expect(drop).toHaveAttribute('data-zone', 'right');
    await expect(drop.locator('.window-pane-drop-dropped')).toHaveText('Fern’s chat');
    await expect(drop.locator('.window-pane-drop-stays')).toHaveText('Fern’s terminal');
    await expect(sides(window, 1)).toHaveCount(1);
    await window.mouse.up();
    await expect(sides(window, 2)).toHaveCount(1);
    await expect(half('Terminal')).toHaveCount(1);
    await expect(half('Chat')).toHaveCount(1);
    await expect(popUp(window).locator('.session-terminal-view:visible')).toHaveCount(1);
    await expect(popUp(window).locator('.session-chat-view:visible')).toHaveCount(1);
    // The strip over the chat is the chat's, the terminal's the window's dark one.
    await expect(panes.locator('.window-pane[data-page-theme="match"]')).toHaveCount(1);
    await expect(panes.locator('.window-pane[data-page-theme="match"]').getByTestId('session-tab')).toHaveText(['Chat']);
    // Both are shown, so there is nothing to switch; the half dropped has the keyboard.
    await expect(view).toHaveCount(0);
    await expect(popUp(window).locator('[data-testid="session-tab-view"][data-focused="true"] .session-chat-view:visible')).toHaveCount(1);
    await expect(message).toBeFocused();
    await window.keyboard.type('Half');

    await popUp(window).getByRole('button', { name: 'Back to its tile', exact: true }).click();
    await expect(popUp(window)).toHaveCount(0);
    await tile.dblclick();
    await expect(sides(window, 2)).toHaveCount(1);
    await expect(message).toHaveValue('Half');

    // The chat's side closed: the terminal is the whole tab again, and the header's switch is back on it.
    await half('Chat').getByRole('button', { name: 'Close Chat' }).click();
    await expect(sides(window, 1)).toHaveCount(1);
    await expect(word('Terminal')).toHaveAttribute('aria-pressed', 'true');
    await expect(terminalInput).toBeFocused();

    // Reading further up a long conversation, the reader keeps their place each time the chat is drawn afresh.
    const home = join(dir, 'home');
    await expect.poll(() => existsSync(join(home, '.claude', 'projects'))).toBe(true);
    appendFileSync(transcriptIn(home, 'Claude'), Array.from({ length: 60 }, (_, n) => `${JSON.stringify(step(n + 1))}\n`).join(''));
    const read = popUp(window).getByTestId('chat-assistant').filter({ hasText: 'Step 30.' });
    /** How far the step being read is from the top of the chat. */
    const off = () =>
      read.evaluate((row) => Math.round(Math.abs(row.getBoundingClientRect().top - row.closest('[role="log"]')!.getBoundingClientRect().top)));

    // Dropped back in the terminal's side, the chat is what the one tab shows.
    await holdOver(window, word('Chat'), panes, { x: 0.97, y: 0.5 });
    await expect(drop).toHaveAttribute('data-zone', 'right');
    await window.mouse.up();
    await expect(sides(window, 2)).toHaveCount(1);
    await expect(popUp(window).getByTestId('chat-assistant').filter({ hasText: 'Step 60.' })).toBeInViewport();
    await read.evaluate((row) => row.scrollIntoView({ block: 'start' }));
    await expect.poll(off).toBeLessThan(3);
    await holdOver(window, half('Chat'), panes, { x: 0.25, y: 0.5 });
    // Each side has a drop area; the one held over says what it takes.
    await expect(drop.and(window.locator('[data-words]'))).toHaveAttribute('data-zone', 'center');
    await window.mouse.up();
    await expect(sides(window, 1)).toHaveCount(1);
    await expect(word('Chat')).toHaveAttribute('aria-pressed', 'true');
    await expect(message).toBeFocused();
    await window.keyboard.type(' typed');
    await expect(message).toHaveValue('Half typed');
    await expect.poll(off).toBeLessThan(3);

    // Dragged out of the chat itself, then the terminal's side closed: the chat is drawn afresh each time.
    await holdOver(window, word('Chat'), panes, { x: 0.97, y: 0.5 });
    await expect(drop).toHaveAttribute('data-zone', 'right');
    await window.mouse.up();
    await expect(sides(window, 2)).toHaveCount(1);
    await expect(message).toBeFocused();
    await expect(message).toHaveValue('Half typed');
    await expect.poll(off).toBeLessThan(3);
    await half('Terminal').getByRole('button', { name: 'Close Terminal' }).click();
    await expect(sides(window, 1)).toHaveCount(1);
    await expect(word('Chat')).toHaveAttribute('aria-pressed', 'true');
    await expect(message).toBeFocused();
    await expect(message).toHaveValue('Half typed');
    await expect.poll(off).toBeLessThan(3);
    const saved = await window.evaluate((id) => globalThis.window.agentBoard.shells.windowLayout({ kind: 'agent', id }), fern.sessionId);
    expect(JSON.stringify(saved)).not.toContain('"own-view"');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a helper's tab dropped at an edge of its huddle's expanded tile splits nothing; beside the chat in the pop-up, it is there at its full size from the first opening after a restart", async () => {
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const appEnv = { ...env, AGENT_BOARD_CLICK_OPENS: '' };
  let { app, window } = await launch(dataDir, appEnv);
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    const zone = await addRepoZone(window, repo);
    await huddlesOpenAs(window, 'Card');
    const chat = await startAgent(window, { zoneId: zone.id, prompt: 'Watch settings for a zone', huddleChat: true });
    const helper = await startAgent(window, { zoneId: zone.id, prompt: 'Build the watch settings', huddle: chat.sessionId, role: 'implementer' });
    const card = () => window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    const tabIn = (scope: Locator) => scope.getByTestId('agent-popup-tabs').locator(`[data-testid="session-tab"][data-tab="${helper.sessionId}"]`);
    await card().dblclick({ timeout: 30_000 });
    await expect(tabIn(popUp(window))).toBeVisible();
    await popUp(window).getByRole('button', { name: 'Expand', exact: true }).click();

    const expanded = window.locator(`[data-testid="expanded-tile"][data-session-id="${chat.sessionId}"]`);
    await expect(expanded).toBeVisible();
    await expect(window.locator('[data-testid="expanded-tile"][data-opening]')).toHaveCount(0);
    await holdOver(window, tabIn(expanded), expanded.getByTestId('window-panes'), { x: 0.97, y: 0.5 });
    await expect(expanded.locator('[data-testid="window-pane-drop"][data-words]')).toHaveCount(0);
    await window.mouse.up();
    await expect(expanded.locator('[data-testid="window-panes"][data-panes="1"]')).toHaveCount(1);
    await expect(tabIn(expanded)).toBeVisible();
    await expanded.getByRole('button', { name: 'Back to its tile' }).click();
    await expect(expanded).toHaveCount(0);

    await card().dblclick();
    await tabIn(popUp(window)).getByRole('tab').click({ button: 'right' });
    await window.getByRole('menuitem', { name: /^Open beside(?!…)/ }).click();
    await expect(sides(window, 2)).toHaveCount(1);

    ({ app, window } = await restartApp(app, window, dataDir, appEnv));
    await window.emulateMedia({ reducedMotion: 'reduce' });
    await expect(card()).toBeVisible({ timeout: 30_000 });
    // Every frame of its opening: how wide it is, and whether it still waits for its layout, unseen.
    await window.evaluate(() => {
      const frames: { width: number; unsized: boolean; opacity: string }[] = [];
      (globalThis as unknown as { e2eFrames: typeof frames }).e2eFrames = frames;
      const look = () => {
        const frame = document.querySelector<HTMLElement>('.agent-popup-frame');
        if (frame !== null) frames.push({ width: frame.offsetWidth, unsized: frame.dataset.unsized !== undefined, opacity: getComputedStyle(frame).opacity });
        requestAnimationFrame(look);
      };
      look();
    });
    await card().dblclick();
    await expect(sides(window, 2)).toHaveCount(1);
    await expect(popUp(window)).toHaveAttribute('data-split', 'true');
    const frames = await window.evaluate(() => (globalThis as unknown as { e2eFrames: { width: number; unsized: boolean; opacity: string }[] }).e2eFrames);
    const seen = frames.filter((frame) => !frame.unsized).map((frame) => frame.width);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen).size).toBe(1);
    // Where the read took a frame, that first one wasn't seen.
    if (frames[0]!.unsized) expect(frames[0]!.opacity).toBe('0');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a tab's menu splits an agent's screen while each side has room to read, and makes a side bigger; the smallest pop-up says why it can't, and a shell gone since is told on coming back", async () => {
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_CLICK_OPENS: '' });
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    // The app's window as it first opens: a pop-up two sides of 40 columns wide, and not four.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 800));
    const zone = await addRepoZone(window, repo);
    const fern = await startAgent(window, { zoneId: zone.id, prompt: 'Find the TODOs', name: 'Fern' });
    const tile = window.locator(`.react-flow__node[data-id="agent:${fern.sessionId}"]`).getByTestId('agent-tile');
    await tile.dblclick({ timeout: 30_000 });
    const panes = popUp(window).getByTestId('window-panes');
    const chatWord = popUp(window).getByTestId('agent-popup-switch').getByRole('button', { name: 'Chat', exact: true });
    const tab = (name: string) => panes.getByTestId('session-tab').filter({ hasText: name });
    const sideOf = (name: string) => panes.getByTestId('window-pane').filter({ has: window.getByTestId('session-tab').filter({ hasText: name }) });
    const drop = popUp(window).getByTestId('window-pane-drop');
    const shown = panes.getByTestId('window-pane').filter({ visible: true });
    const row = (name: string) => window.getByRole('menuitem', { name });
    const said = (words: string) => window.getByRole('list', { name: 'Notifications' }).getByText(words, { exact: true });
    const picture = async (name: string) => {
      const path = test.info().outputPath(`${name}.png`);
      await popUp(window).screenshot({ path });
      await test.info().attach(name, { path });
    };
    const back = async () => {
      await popUp(window).getByRole('button', { name: 'Back to its tile', exact: true }).click();
      await expect(popUp(window)).toHaveCount(0);
    };

    await holdOver(window, chatWord, panes, { x: 0.97, y: 0.5 });
    await window.mouse.up();
    await expect(sides(window, 2)).toHaveCount(1);

    await picture('two-sides');

    // A side's only tab has nowhere to go; a second one does, below it and not beside.
    await tab('Terminal').click({ button: 'right' });
    await expect(row('Split right')).toContainText('Only tab');
    await window.keyboard.press('Escape');
    await tab('Terminal').click();
    await window.keyboard.press(windowKey('t'));
    await expect(panes.getByTestId('session-tab')).toHaveCount(3);
    const shell = sideOf('Terminal').getByTestId('session-tab').nth(1);
    await shell.click({ button: 'right' });
    await expect(row('Split right')).toHaveAttribute('aria-disabled', 'true');
    await expect(row('Split right')).toContainText('Needs 40 columns');
    await picture('menu');
    await window.keyboard.press('Escape');

    // Held at an edge with no room, the half says why; let go, the tab goes back and it is said again.
    await holdOver(window, shell, panes, { x: 0.03, y: 0.5 });
    await expect(drop.and(window.locator('[data-no-room]'))).toHaveText('No room: a side needs 40 columns.');
    await picture('no-room');
    await window.mouse.up();
    await expect(said('No room: a side needs 40 columns.')).toBeVisible();
    await expect(sides(window, 2)).toHaveCount(1);
    await expect(panes.getByTestId('session-tab')).toHaveCount(3);

    await shell.click({ button: 'right' });
    await row('Split down').click();
    await expect(sides(window, 3)).toHaveCount(1);
    await expect(shown).toHaveCount(3);
    // The menu took the typing, and the new side has it as the menu goes.
    await expect(panes.locator('[data-testid="session-tab-view"][data-focused] .xterm-helper-textarea')).toBeFocused();

    // Its keys: to the side that way, back, and split off again where there is none.
    const mac = process.platform === 'darwin';
    const moveTab = (arrow: string) => window.keyboard.press(`${mac ? 'Control+Meta' : 'Shift+Alt'}+Arrow${arrow}`);
    const chatSide = sideOf('Chat').getByTestId('session-tab');
    await moveTab('Right');
    await expect(sides(window, 2)).toHaveCount(1);
    await expect(chatSide).toHaveCount(2);
    await moveTab('Left');
    await expect(chatSide).toHaveCount(1);
    await moveTab('Down');
    await expect(sides(window, 3)).toHaveCount(1);
    for (const count of [1, 3]) {
      await window.keyboard.press(mac ? 'Meta+Shift+Enter' : 'Control+Shift+Enter');
      await expect(shown).toHaveCount(count);
    }

    // Four fit, two by two. Of two splits pressed before either has its shell, the second is a tab in the side.
    await chatSide.click();
    await window.evaluate((isMac) => {
      const keys = isMac ? { metaKey: true, shiftKey: true } : { ctrlKey: true, shiftKey: true, altKey: true };
      for (let times = 0; times < 2; times++) document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', key: 'D', bubbles: true, cancelable: true, ...keys }));
    }, mac);
    await expect(said('Four sides is the most.')).toBeVisible();
    await expect(sides(window, 4)).toHaveCount(1);
    await expect(chatSide).toHaveCount(2);
    const closeShell = async () => {
      await window.keyboard.press(windowKey('w'));
      await window.getByRole('alertdialog', { name: 'Close tab?' }).getByRole('button', { name: 'Close tab' }).click();
    };
    await closeShell();
    await expect(chatSide).toHaveCount(1);
    await picture('four-sides');

    // A key with nowhere to go, or no room, says why and does nothing else.
    await chatSide.click();
    await moveTab('Up');
    await expect(said('No split: this is the only tab here.')).toBeVisible();
    await window.keyboard.press(windowKey('d'));
    await expect(said('Four sides is the most.')).toBeVisible();
    await expect(sides(window, 4)).toHaveCount(1);
    await expect(panes.getByTestId('session-tab')).toHaveCount(4);

    await window.keyboard.press(`${mac ? 'Meta+Alt' : 'Control+Shift+Alt'}+ArrowDown`);
    await expect(panes.locator('[data-testid="session-tab-view"][data-focused] .xterm-helper-textarea')).toBeFocused();
    await closeShell();
    await expect(sides(window, 3)).toHaveCount(1);

    // One side bigger: the others keep their size behind it, and are back on a second double-click.
    const terminal = panes.locator('.session-terminal-view .xterm-screen').first();
    const width = () => terminal.evaluate((screen) => (screen as HTMLElement).style.width);
    const before = await width();
    const strip = sideOf('Chat').getByTestId('session-tabs');
    const empty = async () => {
      const button = (await strip.locator('.session-side-bigger').boundingBox())!;
      await window.mouse.dblclick(button.x - 10, button.y + button.height / 2);
    };
    const makeBigger = strip.getByRole('button', { name: 'Make this side bigger' });
    await makeBigger.click();
    await expect(shown).toHaveCount(1);
    await strip.getByRole('button', { name: 'Show all 3' }).click();
    await expect(shown).toHaveCount(3);
    await empty();
    await expect(shown).toHaveCount(1);
    // A double-click there selects no word of the chat below it.
    expect(await window.evaluate(() => getSelection()?.toString())).toBe('');
    await expect(popUp(window).locator('.session-chat-view:visible')).toHaveCount(1);
    expect(await width()).toBe(before);
    await picture('bigger');
    await tab('Chat').click({ button: 'right' });
    await row('Show all sides').click();
    await expect(shown).toHaveCount(3);
    await expect(sides(window, 3)).toHaveCount(1);

    // Its shell gone while the screen was away.
    const layout = () => window.evaluate((id) => globalThis.window.agentBoard.shells.windowLayout({ kind: 'agent', id }), fern.sessionId);
    await expect.poll(async () => JSON.stringify(await layout())).toContain('"shellId"');
    const shellId = /"shellId":"([^"]+)"/.exec(JSON.stringify(await layout()))![1]!;
    await back();
    await window.evaluate((id) => globalThis.window.agentBoard.shells.delete(id), shellId);
    await tile.dblclick();
    await expect(sides(window, 2)).toHaveCount(1);
    const missing = popUp(window).getByTestId('session-window-missing');
    await expect(missing).toContainText('A shell ended, so its side closed.');
    await picture('coming-back');
    await missing.getByRole('button', { name: 'OK' }).click();
    await expect(missing).toHaveCount(0);

    // The chat's side at 40 columns, to look at.
    const divider = (await panes.getByTestId('window-divider').boundingBox())!;
    const all = (await panes.boundingBox())!;
    await window.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2);
    await window.mouse.down();
    await window.mouse.move(all.x + all.width - 350, divider.y + divider.height / 2, { steps: 8 });
    await window.mouse.up();
    // Its tab and the button both have room in its strip.
    const [ofTab, ofButton, ofStrip] = await Promise.all([tab('Chat'), makeBigger, strip].map(async (part) => (await part.boundingBox())!));
    expect(ofStrip!.width).toBeLessThan(360);
    expect(ofTab!.x + ofTab!.width).toBeLessThan(ofButton!.x);
    expect(ofButton!.x + ofButton!.width).toBeLessThanOrEqual(ofStrip!.x + ofStrip!.width);
    await picture('chat-40-columns');

    // The smallest pop-up has no room for a second side, and says so where one is asked for.
    await tab('Chat').getByRole('button', { name: 'Close Chat' }).click();
    await expect(sides(window, 1)).toHaveCount(1);
    await back();
    await window.evaluate(() => localStorage.setItem('agent-board.popup-size', JSON.stringify({ width: 560, height: 360 })));
    await window.reload();
    await tile.dblclick({ timeout: 30_000 });
    await expect.poll(async () => Math.round((await popUp(window).boundingBox())?.width ?? 0)).toBeLessThan(600);
    await holdOver(window, chatWord, panes, { x: 0.97, y: 0.5 });
    await expect(drop.and(window.locator('[data-no-room]'))).toHaveText('No room: a side needs 40 columns.');
    await picture('smallest');
    await window.mouse.up();
    await expect(sides(window, 1)).toHaveCount(1);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
