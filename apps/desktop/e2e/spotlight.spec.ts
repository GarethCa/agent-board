import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { agents, launch, listFinishedTurns, sessionWindow, setClickOpens, SHELL_ENV, spawnAgent, tile, TURN_MS, windowKey, zones, clickPopOut } from './agent-helpers.ts';
import { viewport } from './board-helpers.ts';
import { test, addEmptyZone, browseForZone, pickFolderNext, removeDataDir, tempDataDir } from './launch.ts';
import { scratch } from './scratch.ts';
import { isSettingsWindow } from './settings-helpers.ts';
import { serveWebPages } from './web-server.ts';

const spotlight = (page: Page) => page.getByRole('dialog', { name: 'Jump to a session, zone or setting' });
const field = (page: Page) => spotlight(page).getByRole('combobox', { name: 'Jump to a session, zone or setting' });
/** The button that closes a session window. */
const closeWindow = (page: Page) => page.getByTestId('session-window').getByRole('button', { name: 'Back to its tile' });
const agentTile = (page: Page, name: string) => tile(page).filter({ hasText: name });
const shellTile = (page: Page, name: string) => page.getByTestId('shell-tile').filter({ hasText: name });

/** Makes a shell tile named `name` in the zone at `position`, with the daemon's API, and returns its id. */
async function shellAt(page: Page, name: string, zoneId: string, position: { x: number; y: number }): Promise<string> {
  const id = await page.evaluate(
    async ({ name, zoneId, position }) => {
      const shell = await window.agentBoard.shells.create({ zoneId, position });
      await window.agentBoard.shells.setName(shell.id, name);
      return shell.id;
    },
    { name, zoneId, position },
  );
  await expect(shellTile(page, name)).toBeVisible();
  return id;
}

/** Whether the focus is in a terminal inside `scope` (a CSS selector), as typing there would reach it. */
const terminalFocusedIn = (page: Page, scope: string) =>
  page.evaluate((scope) => {
    const active = document.activeElement;
    return active?.classList.contains('xterm-helper-textarea') === true && active.closest(scope) !== null;
  }, scope);

/**
 * Records, from now on, each tile pulsed (its text) and each place the board's view moved to: read back with `watched`.
 * Recorded as they happen, so a check never races the pulse's short life.
 */
async function watch(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen = { pulsed: [] as string[], views: [] as string[] };
    (globalThis as { watched?: typeof seen }).watched = seen;
    const viewport = document.querySelector<HTMLElement>('.react-flow__viewport')!;
    new MutationObserver((records) => {
      for (const { target } of records) {
        if (target === viewport) seen.views.push(viewport.style.transform);
        else if (target instanceof Element && target.hasAttribute('data-pulse')) seen.pulsed.push(target.textContent ?? '');
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-pulse', 'style'] });
  });
}
const watched = (page: Page) => page.evaluate(() => (globalThis as { watched?: { pulsed: string[]; views: string[] } }).watched!);

/** How far the tile's centre is from the board's, in screen pixels. */
async function offCentre(page: Page, name: string): Promise<number> {
  const board = (await page.locator('.react-flow').boundingBox())!;
  const box = await agentTile(page, name).boundingBox();
  if (box === null) return Infinity;
  return Math.hypot(box.x + box.width / 2 - (board.x + board.width / 2), box.y + box.height / 2 - (board.y + board.height / 2));
}

async function twoAgents(app: ElectronApplication, window: Page, repo: string): Promise<void> {
  await pickFolderNext(app, repo);
  await browseForZone(window);
  await spawnAgent(window, 'monorepo', 'Pick a database');
  await spawnAgent(window, 'monorepo', 'Tidy the docs');
  await expect(tile(window)).toHaveCount(2);
}

// What ↵ and ⇧↵ do on a session's row, as the pill says it: ↵ stays on the side ⌘K was pressed on, the board or a view,
// and ⇧↵ goes to the other. An expanded tile can't switch to another session, so there ↵ opens it.
const ON_BOARD = '↵ show · ⇧↵ open';
const IN_WINDOW = '↵ switch · ⇧↵ show';
const IN_TILE = '↵ open · ⇧↵ show';

test('⌘K, ↵, flies to a tile clear of the Captain’s pane where it covers the board, not under it', async () => {
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  await listFinishedTurns(window);
  try {
    await twoAgents(app, window, repo);
    // Away from the tile, so flying there has somewhere to go.
    await window.getByRole('button', { name: 'Zoom Out' }).click();
    await window.mouse.wheel(0, 600);
    // A narrow window, where the pane lies over the board's right side (and its zoom bar) instead of pushing it in.
    await window.setViewportSize({ width: 860, height: 760 });
    await window.locator('.react-flow__pane').click({ position: { x: 40, y: 200 } });
    await window.keyboard.press('ControlOrMeta+Shift+M');
    const pane = window.getByTestId('master-panel');
    await expect(pane).toHaveAttribute('data-mode', 'cover');

    await window.locator('.react-flow__pane').click({ position: { x: 40, y: 200 } });
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('databa');
    await expect(spotlight(window).getByTestId('spotlight-row')).toHaveCount(1);
    await window.keyboard.press('Enter');
    await expect(window.locator('.react-flow__node.selected').getByTestId('agent-tile')).toContainText('Pick a database');

    // It lands wholly on the board, left of the pane.
    const paneLeft = (await pane.boundingBox())!.x;
    const board = (await window.locator('.react-flow').boundingBox())!;
    const landed = async () => {
      const box = await agentTile(window, 'Pick a database').boundingBox();
      return box !== null && box.x >= board.x && box.y >= board.y && box.x + box.width <= paneLeft && box.y + box.height <= board.y + board.height;
    };
    await expect.poll(landed).toBe(true);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('⌘K on the board finds an agent by part of its name: ↵ flies to its tile, leaving it selected, and ⇧↵ or ⌘↵ opens it; Esc puts the focus back', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  await listFinishedTurns(window);
  try {
    await twoAgents(app, window, repo);
    // Away from the tile, so flying there has somewhere to go.
    await window.getByRole('button', { name: 'Zoom Out' }).click();
    await window.mouse.wheel(0, 600);

    // Before anything is typed it lists the sessions and the zone, and says ↵ shows the session's tile and ⇧↵ opens it.
    const fit = window.getByRole('button', { name: 'Fit View' });
    await fit.focus();
    await window.keyboard.press(windowKey('k'));
    await expect(field(window)).toBeFocused();
    await expect(spotlight(window).getByTestId('spotlight-where')).toHaveText(ON_BOARD);
    await expect(spotlight(window).getByTestId('spotlight-row')).toHaveCount(3);
    await window.keyboard.press('Escape');
    await expect(spotlight(window)).toHaveCount(0);
    await expect(fit).toBeFocused();

    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('databa');
    const rows = spotlight(window).getByTestId('spotlight-row');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Pick a database');
    await watch(window);
    await window.keyboard.press('Enter');
    await expect(spotlight(window)).toHaveCount(0);
    await expect(window.locator('.react-flow__node.selected').getByTestId('agent-tile')).toContainText('Pick a database');
    await expect.poll(async () => (await watched(window)).pulsed.join()).toContain('Pick a database');
    await expect.poll(() => offCentre(window, 'Pick a database')).toBeLessThan(4);
    // It flew there, through the frames between.
    expect(new Set((await watched(window)).views).size).toBeGreaterThan(1);
    // Shown, not opened.
    await expect(sessionWindow(window)).toHaveCount(0);
    await expect(window.getByTestId('expanded-tile')).toHaveCount(0);
    // The pick is counted under the agent's session, to lift it among matches as good next time.
    const picks = await window.evaluate(() => JSON.parse(localStorage.getItem('spotlight-picks') ?? '[]') as [string, { count: number }][]);
    expect(picks.map(([key, { count }]) => [key.split(':')[0], count])).toEqual([['agent', 1]]);

    // With reduced motion it jumps there instead, in one step.
    await window.emulateMedia({ reducedMotion: 'reduce' });
    await window.getByRole('button', { name: 'Zoom Out' }).click();
    await window.mouse.wheel(0, 600);
    await expect.poll(() => offCentre(window, 'Tidy the docs')).toBeGreaterThan(100);
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('tidy');
    await watch(window);
    await window.keyboard.press('Enter');
    await expect.poll(() => offCentre(window, 'Tidy the docs')).toBeLessThan(4);
    await expect.poll(async () => (await watched(window)).pulsed.join()).toContain('Tidy the docs');
    expect(new Set((await watched(window)).views).size).toBe(1);

    // ⇧↵ opens it, as Enter on the selected tile does: its session window. So does ⌘↵.
    for (const key of ['Shift+Enter', 'ControlOrMeta+Enter']) {
      await window.keyboard.press(windowKey('k'));
      await window.keyboard.type('tidy');
      await window.keyboard.press(key);
      await expect(sessionWindow(window).getByRole('heading')).toHaveText('Tidy the docs');
      await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();
      await expect(sessionWindow(window)).toHaveCount(0);
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('⌘K finds agents by what was said in their chats: ⇥ steps through an agent’s messages, and ⇧↵ opens its chat at the one shown', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  await listFinishedTurns(window);
  try {
    await twoAgents(app, window, repo);
    const rows = spotlight(window).getByTestId('spotlight-row');
    // Each said it would run the test suite, then ran it: two messages each, found once their turns end and are read.
    await expect(async () => {
      if ((await spotlight(window).count()) === 0) await window.keyboard.press(windowKey('k'));
      await field(window).fill('');
      await field(window).fill('suite');
      await expect(rows).toHaveCount(2, { timeout: 1_000 });
    }).toPass({ timeout: TURN_MS });
    // Neither name says it: each row is its chat, with the words around the latest message and how long ago it was said.
    const first = rows.first();
    const label = first.getByTestId('spotlight-snippet').locator('[data-field="chat"]');
    await expect(label).toHaveText(/^chat · /);
    await expect(rows.nth(1).getByTestId('spotlight-snippet').locator('[data-field="chat"]')).toHaveCount(1);
    const count = first.getByTestId('spotlight-hit-count');
    await expect(count).toHaveText('1/2 ⇥');
    await expect(spotlight(window)).toContainText('next hit');

    // ⇥ shows the next message found, ⇧⇥ the one before.
    const said = first.getByTestId('spotlight-snippet');
    const latest = await said.textContent();
    await window.keyboard.press('Tab');
    await expect(count).toHaveText('2/2 ⇥');
    await expect(said).not.toHaveText(latest!);
    await window.keyboard.press('Shift+Tab');
    await expect(count).toHaveText('1/2 ⇥');
    await window.keyboard.press('Tab');
    await expect(count).toHaveText('2/2 ⇥');
    await expect(field(window)).toBeFocused();
    // The older of the two: what it said before it ran the tests, not the call that ran them.
    await expect(said).toContainText('test suite first');

    // ⇧↵ opens that agent's window on its chat, at the message shown, flashed.
    const name = (await first.locator('.spotlight-name').textContent())!;
    await window.keyboard.press('Shift+Enter');
    await expect(spotlight(window)).toHaveCount(0);
    await expect(sessionWindow(window).getByRole('heading')).toHaveText(name);
    const chat = sessionWindow(window).getByTestId('chat-view');
    await expect(chat).toBeVisible();
    await expect(chat.locator('[data-chat-jumped]')).toHaveCount(1);
    // That message itself, though the later call holds the word too.
    await expect(chat.locator('[data-chat-jumped]')).toContainText('run the test suite first');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('⌘K from a session window’s terminal switches the window to the agent picked, focus in its terminal; ⇧↵ goes to its tile, the window in the dock; Esc goes back to the terminal', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  await listFinishedTurns(window);
  try {
    await twoAgents(app, window, repo);
    await agentTile(window, 'Tidy the docs').dblclick();
    await expect(sessionWindow(window).getByRole('heading')).toHaveText('Tidy the docs');
    await sessionWindow(window).getByTestId('session-terminal').click();
    await expect.poll(() => terminalFocusedIn(window, '[data-testid="session-window"]')).toBe(true);

    // The terminal doesn't keep ⌘K: the switcher opens, and Esc gives the terminal its focus back.
    await window.keyboard.press(windowKey('k'));
    await expect(field(window)).toBeFocused();
    await expect(spotlight(window).getByTestId('spotlight-where')).toHaveText(IN_WINDOW);
    await window.keyboard.press('Escape');
    await expect(spotlight(window)).toHaveCount(0);
    await expect.poll(() => terminalFocusedIn(window, '[data-testid="session-window"]')).toBe(true);
    await expect(sessionWindow(window).getByRole('heading')).toHaveText('Tidy the docs');

    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('databa');
    await window.keyboard.press('Enter');
    await expect(sessionWindow(window).getByRole('heading')).toHaveText('Pick a database');
    await expect(sessionWindow(window)).toHaveCount(1);
    // The window keeps its terminal, and the board behind it goes to the agent's tile, which its closing leaves you at.
    await expect.poll(() => terminalFocusedIn(window, '[data-testid="session-window"]')).toBe(true);
    await expect(window.locator('.react-flow__node.selected').getByTestId('agent-tile')).toContainText('Pick a database');
    await expect.poll(() => offCentre(window, 'Pick a database')).toBeLessThan(4);
    await expect(sessionWindow(window)).toHaveCount(1);

    // ⇧↵ goes to the tile of the agent picked, the window out of its way in the dock, and ↵ there brings it back.
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('tidy');
    await window.keyboard.press('Shift+Enter');
    await expect(spotlight(window)).toHaveCount(0);
    await expect(sessionWindow(window)).toHaveCount(0);
    await expect(window.locator('.react-flow__node.selected').getByTestId('agent-tile')).toContainText('Tidy the docs');
    await expect.poll(() => offCentre(window, 'Tidy the docs')).toBeLessThan(4);
    await expect(window.getByTestId('dock-item')).toHaveCount(1);
    await window.getByTestId('dock-item').locator('.session-dock-open').click();
    await expect(sessionWindow(window).getByRole('heading')).toHaveText('Pick a database');

    // The agent the window is on has a tile to go to as well.
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('databa');
    await window.keyboard.press('Shift+Enter');
    await expect(sessionWindow(window)).toHaveCount(0);
    await expect(window.locator('.react-flow__node.selected').getByTestId('agent-tile')).toContainText('Pick a database');
    await window.getByTestId('dock-item').locator('.session-dock-open').click();
    await expect(sessionWindow(window).getByRole('heading')).toHaveText('Pick a database');

    // A zone picked leaves the window for the board, the zone in view.
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('monorepo');
    await expect(spotlight(window).getByTestId('spotlight-row').first()).toHaveAttribute('data-kind', 'zone');
    await window.keyboard.press('Enter');
    await expect(sessionWindow(window)).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('⌘K, ⇧↵, from an expanded tile’s terminal flies to the agent picked and selects it; the tile stays expanded through Esc and a zone, and maximised, ↵ switches the window', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  await listFinishedTurns(window);
  try {
    await twoAgents(app, window, repo);
    await setClickOpens(window, 'Expand in place');
    const listed = await agents(window);
    const tidy = listed.find((agent) => agent.name === 'Tidy the docs')!.sessionId;
    await agentTile(window, 'Tidy the docs').dblclick();
    const expanded = window.getByTestId('expanded-tile');
    await expect(expanded).toHaveAttribute('data-session-id', tidy!);
    await expanded.getByTestId('session-terminal').click();
    await expect.poll(() => terminalFocusedIn(window, '.expanded-tile')).toBe(true);

    await window.keyboard.press(windowKey('k'));
    await expect(spotlight(window).getByTestId('spotlight-where')).toHaveText(IN_TILE);
    // Esc closes the switcher only: the tile stays expanded, its terminal focused.
    await window.keyboard.press('Escape');
    await expect(spotlight(window)).toHaveCount(0);
    await expect(expanded).toHaveAttribute('data-session-id', tidy!);
    await expect.poll(() => terminalFocusedIn(window, `.expanded-tile[data-session-id="${tidy}"]`)).toBe(true);

    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('databa');
    await window.keyboard.press('Shift+Enter');
    await expect(spotlight(window)).toHaveCount(0);
    await expect(window.locator('.react-flow__node.selected').getByTestId('agent-tile')).toContainText('Pick a database');
    await expect(window.locator('.react-flow__node.selected')).toBeFocused();
    await expect(expanded).toHaveCount(1);
    await expect(expanded).toHaveAttribute('data-session-id', tidy!);
    // Esc after the pick leaves the tile expanded: the board has flown away from it, so it would close out of sight.
    await window.keyboard.press('Escape');
    await expect(expanded).toHaveCount(1);
    await expect(expanded).toHaveAttribute('data-session-id', tidy!);

    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('monorepo');
    await window.keyboard.press('Enter');
    await expect(spotlight(window)).toHaveCount(0);
    await expect(expanded).toHaveAttribute('data-session-id', tidy!);

    // Maximised into its session window, ↵ switches that window to the session picked, and the tile under it is
    // expanded again, as it was before; the zone picked from the window closes it onto the tile.
    await expanded.getByRole('button', { name: 'Maximise' }).click();
    await expect(sessionWindow(window).getByRole('heading')).toHaveText('Tidy the docs');
    await window.keyboard.press(windowKey('k'));
    await expect(spotlight(window).getByTestId('spotlight-where')).toHaveText(IN_WINDOW);
    await window.keyboard.type('databa');
    await window.keyboard.press('Enter');
    await expect(sessionWindow(window).getByRole('heading')).toHaveText('Pick a database');
    await expect(sessionWindow(window)).toHaveCount(1);
    await expect(expanded).toHaveCount(1);
    await expect(expanded).toHaveAttribute('data-session-id', tidy!);
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('monorepo');
    await window.keyboard.press('Enter');
    await expect(sessionWindow(window)).toHaveCount(0);
    await expect(expanded).toHaveAttribute('data-session-id', tidy!);

    // ↵ from the tile opens the agent picked, expanded here, and the board goes to it: zoomed out, it comes back to 100%.
    await window.getByRole('button', { name: 'Zoom out' }).click();
    await expect.poll(async () => (await viewport(window)).zoom).toBeLessThan(1);
    await expanded.getByTestId('session-terminal').click();
    await expect.poll(() => terminalFocusedIn(window, '.expanded-tile')).toBe(true);
    await window.keyboard.press(windowKey('k'));
    await expect(spotlight(window).getByTestId('spotlight-where')).toHaveText(IN_TILE);
    await window.keyboard.type('databa');
    await window.keyboard.press('Enter');
    const database = listed.find((agent) => agent.name === 'Pick a database')!.sessionId;
    await expect(window.locator(`.react-flow__node.selected [data-testid="expanded-tile"][data-session-id="${database}"]`)).toBeInViewport();
    await expect.poll(async () => (await viewport(window)).zoom).toBeGreaterThanOrEqual(1);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('⌘K with no match offers a new agent by that name, in the zone', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  await listFinishedTurns(window);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    // A name a setting holds too: New agent is still offered, first and picked, and the setting is listed under it.
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('web');
    await expect(spotlight(window).getByTestId('spotlight-new-agent')).toHaveAttribute('aria-selected', 'true');
    await expect(spotlight(window).getByTestId('spotlight-row').filter({ hasText: 'Web tabs' })).toHaveAttribute('aria-selected', 'false');
    await window.keyboard.press('Escape');
    await expect(spotlight(window)).toHaveCount(0);

    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('Write the changelog');
    await expect(spotlight(window).getByTestId('spotlight-row')).toHaveCount(0);
    await expect(spotlight(window).getByTestId('spotlight-new-agent')).toHaveText('New agent named ‘Write the changelog’');
    await window.keyboard.press('Enter');
    const form = window.getByRole('dialog', { name: 'New agent' });
    await expect(form.getByLabel('Name')).toHaveValue('Write the changelog');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the switcher follows the board while it is open: an agent that starts asking moves into Needs you, and the row picked stays picked', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  await listFinishedTurns(window);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
    // Seen, so it is Recent rather than Needs you.
    await tile(window).dblclick();
    await closeWindow(window).click();

    await window.keyboard.press(windowKey('k'));
    const groups = spotlight(window).locator('.spotlight-group');
    await expect(groups).toHaveText(['Recent', 'Zones']);
    await window.keyboard.press('ArrowDown');
    const picked = spotlight(window).getByRole('option', { selected: true });
    await expect(picked).toContainText('monorepo');

    // Another agent starts and asks, the switcher still open.
    const [zone] = await zones(window);
    await window.evaluate(
      async (params) => {
        const result = await globalThis.window.agentBoard.agents.spawn(params);
        if (result.status !== 'started') throw new Error(result.message);
      },
      { zoneId: zone!.id, prompt: 'Name the tables', position: { x: 320, y: 40 }, cols: 100, rows: 30 },
    );
    await expect(groups).toHaveText(['Needs you · 1', 'Recent', 'Zones'], { timeout: TURN_MS });
    await expect(spotlight(window).getByTestId('spotlight-row').first()).toContainText('Name the tables');
    // The row picked is the same row, not the same place in the list.
    await expect(picked).toContainText('monorepo');
    await expect(spotlight(window)).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('before anything is typed, Needs you sits beside Recent, and ← → cross between them', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  await listFinishedTurns(window);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
    // Seen, so it is Recent; the next one to ask needs you.
    await tile(window).dblclick();
    await closeWindow(window).click();
    await spawnAgent(window, 'monorepo', 'Name the tables');
    await expect(tile(window).filter({ hasText: 'Name the tables' })).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });

    await window.keyboard.press(windowKey('k'));
    const columns = spotlight(window).getByTestId('spotlight-columns');
    const needsYou = columns.locator('[data-column="needs-you"]');
    const recent = columns.locator('[data-column="recent"]');
    await expect(needsYou.locator('.spotlight-group')).toHaveText('Needs you · 1');
    await expect(recent.locator('.spotlight-group')).toHaveText('Recent');
    await expect(spotlight(window).locator('.spotlight-foot')).toContainText('column');
    const picked = spotlight(window).getByRole('option', { selected: true });
    await expect(needsYou.getByRole('option', { selected: true })).toContainText('Name the tables');

    await window.keyboard.press('ArrowRight');
    await expect(recent.getByRole('option', { selected: true })).toContainText('Pick a database');
    await window.keyboard.press('ArrowLeft');
    await expect(needsYou.getByRole('option', { selected: true })).toContainText('Name the tables');
    // Down from the foot of a column goes on to the zones below them.
    await window.keyboard.press('ArrowDown');
    await expect(picked).toHaveAttribute('data-kind', 'zone');
    await window.keyboard.press('Escape');

    // From a session window the foot has the most keys to name: they keep to one line.
    await tile(window).filter({ hasText: 'Pick a database' }).dblclick();
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    await window.keyboard.press(windowKey('k'));
    await expect(columns).toBeVisible();
    const foot = spotlight(window).locator('.spotlight-foot');
    await expect(foot).toContainText('beside');
    expect(await foot.locator(':scope > span').evaluateAll((keys) => new Set(keys.map((key) => Math.round(key.getBoundingClientRect().top))).size)).toBe(1);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('⌘K pressed in a web tab’s page opens the switcher, which takes the keyboard; Esc gives it back to the page', async () => {
  const server = await serveWebPages();
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  await listFinishedTurns(window);
  /**
   * The web contents given the keyboard from now on, by URL, as the main process asks it to: an e2e window in the
   * background never holds the OS's focus, so who has it can't be read back.
   */
  const watchFocus = () =>
    app.evaluate(({ webContents }) => {
      const asked: string[] = [];
      (globalThis as { focusAsked?: string[] }).focusAsked = asked;
      for (const contents of webContents.getAllWebContents()) {
        const focus = contents.focus.bind(contents);
        contents.focus = () => {
          asked.push(contents.getURL());
          focus();
        };
      }
    });
  const focusAsked = () => app.evaluate(() => (globalThis as { focusAsked?: string[] }).focusAsked ?? []);
  try {
    await addEmptyZone(window, 'Frontend');
    await window.getByTestId('zone').getByRole('button', { name: 'New shell in zone' }).click();
    await sessionWindow(window).getByRole('button', { name: 'New tab' }).click();
    await window.getByRole('menuitem', { name: /^Web page…/ }).click();
    // A new tab has no page and its address bar is focused: the URL typed there loads.
    const address = window.getByTestId('web-address');
    await expect(address).toBeFocused();
    await address.fill(server.url);
    await address.press('Enter');
    await expect.poll(() => app.windows().some((page) => page.url().startsWith(server.url))).toBe(true);
    const page = app.windows().find((each) => each.url().startsWith(server.url))!;
    await expect(page.locator('h1')).toHaveText('Dev home');
    await page.locator('h1').click();
    await watchFocus();

    // Pressed in the page, it reaches the window, which takes the keyboard for the switcher's field. Sent as the OS
    // sends it, through the page's input: Playwright's own keys reach the page past the hook main reads them from.
    await app.evaluate(({ webContents }, { url, mac }) => {
      const contents = webContents.getAllWebContents().find((each) => each.getURL().startsWith(url))!;
      const modifiers: ('meta' | 'control' | 'shift')[] = mac ? ['meta'] : ['control', 'shift'];
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'K', modifiers });
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'K', modifiers });
    }, { url: server.url, mac: process.platform === 'darwin' });
    await expect(field(window)).toBeFocused();
    await expect.poll(async () => (await focusAsked()).some((url) => !url.startsWith(server.url))).toBe(true);
    await expect(sessionWindow(window).getByTestId('web-page')).not.toHaveAttribute('data-drawn');
    await window.keyboard.press('Escape');
    await expect(spotlight(window)).toHaveCount(0);
    await expect.poll(async () => (await focusAsked()).at(-1)).toMatch(new RegExp(`^${server.url}`));
    await expect(sessionWindow(window).getByTestId('web-page')).toHaveAttribute('data-drawn', 'true');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    await server.close();
  }
});

test('a popped-out window has the switcher too: ↵ shows the session picked in it, ⇧↵ its tile on the board, and a zone shows there too; from an expanded tile, a popped-out session comes forward and the tile stays, and popped out of it, ↵ switches that window', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  await listFinishedTurns(window);
  try {
    await addEmptyZone(window, 'Frontend');
    const zone = (await zones(window))[0]!;
    await shellAt(window, 'alpha', zone.id, { x: 20, y: 40 });
    const bravo = await shellAt(window, 'bravo', zone.id, { x: 380, y: 40 });
    const charlie = await shellAt(window, 'charlie', zone.id, { x: 20, y: 240 });

    await shellTile(window, 'alpha').dblclick();
    const [popped] = await Promise.all([app.waitForEvent('window'), clickPopOut(sessionWindow(window))]);
    const poppedWindow = popped.getByTestId('session-window');
    await expect(poppedWindow.getByRole('heading')).toHaveText('alpha');
    await popped.getByTestId('shell-pane').first().click();
    await expect.poll(() => terminalFocusedIn(popped, '[data-testid="session-window"]')).toBe(true);

    // Opened from its terminal, Esc gives the terminal its focus back.
    await popped.keyboard.press(windowKey('k'));
    await expect(field(popped)).toBeFocused();
    await expect(spotlight(popped).getByTestId('spotlight-where')).toHaveText(IN_WINDOW);
    await popped.keyboard.press('Escape');
    await expect(spotlight(popped)).toHaveCount(0);
    await expect.poll(() => terminalFocusedIn(popped, '[data-testid="session-window"]')).toBe(true);

    // ↵ shows the session picked in the same OS window, its terminal focused, and the board's dock follows.
    await popped.keyboard.press(windowKey('k'));
    await popped.keyboard.type('brav');
    await popped.keyboard.press('Enter');
    await expect(poppedWindow.getByRole('heading')).toHaveText('bravo');
    await expect.poll(() => terminalFocusedIn(popped, '[data-testid="session-window"]')).toBe(true);
    await expect(window.getByTestId('dock-item')).toHaveCount(1);
    await expect(window.getByTestId('dock-item')).toHaveAttribute('data-shell-id', bravo);
    await expect(window.getByTestId('dock-item')).toHaveAttribute('data-placement', 'popped');
    // The board goes to its tile behind this window.
    await expect(window.locator('.react-flow__node.selected').getByTestId('shell-tile')).toContainText('bravo');

    // ⇧↵ shows the tile on the board, this window staying as it is.
    await popped.keyboard.press(windowKey('k'));
    await popped.keyboard.type('alph');
    await popped.keyboard.press('Shift+Enter');
    await expect(spotlight(popped)).toHaveCount(0);
    await expect(window.locator('.react-flow__node.selected').getByTestId('shell-tile')).toContainText('alpha');
    await expect(poppedWindow.getByRole('heading')).toHaveText('bravo');
    await expect(sessionWindow(window)).toHaveCount(0);

    // A zone picked there is the board's to show: its window brings the whole zone into view.
    const board = (await window.locator('.react-flow').boundingBox())!;
    const zoneWhollyInView = async () => {
      const box = await window.getByTestId('zone').boundingBox();
      return box !== null && box.x >= board.x && box.y >= board.y && box.x + box.width <= board.x + board.width && box.y + box.height <= board.y + board.height;
    };
    await window.getByRole('button', { name: 'Zoom In' }).click();
    await window.getByRole('button', { name: 'Zoom In' }).click();
    await window.mouse.move(board.x + board.width / 2, board.y + board.height / 2);
    await window.mouse.wheel(0, 600);
    await expect.poll(zoneWhollyInView).toBe(false);
    await popped.keyboard.press(windowKey('k'));
    await popped.keyboard.type('Frontend');
    await expect(spotlight(popped).getByTestId('spotlight-row').first()).toHaveAttribute('data-kind', 'zone');
    await popped.keyboard.press('Enter');
    await expect.poll(zoneWhollyInView).toBe(true);
    await expect(poppedWindow.getByRole('heading')).toHaveText('bravo');

    // In an expanded tile, picking the popped-out session leaves the tile as it is.
    await setClickOpens(window, 'Expand in place');
    await shellTile(window, 'charlie').dblclick();
    const expanded = window.getByTestId('expanded-tile');
    await expect(expanded).toHaveAttribute('data-shell-id', charlie);
    await expanded.getByTestId('shell-pane').first().click();
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('brav');
    await window.keyboard.press('Enter');
    await expect(spotlight(window)).toHaveCount(0);
    await expect(expanded).toHaveCount(1);
    await expect(expanded).toHaveAttribute('data-shell-id', charlie);

    // Popped out of the expanded tile, ↵ shows the session picked in that OS window, and the tile on the board is
    // expanded again, as it was before.
    const [charlieOut] = await Promise.all([app.waitForEvent('window'), expanded.getByRole('button', { name: 'Pop out' }).click()]);
    const charlieWindow = charlieOut.getByTestId('session-window');
    await expect(charlieWindow.getByRole('heading')).toHaveText('charlie');
    await expect(expanded).toHaveCount(0);
    await charlieOut.getByTestId('shell-pane').first().click();
    await charlieOut.keyboard.press(windowKey('k'));
    await charlieOut.keyboard.type('alph');
    await charlieOut.keyboard.press('Enter');
    await expect(charlieWindow.getByRole('heading')).toHaveText('alpha');
    await expect(expanded).toHaveCount(1);
    await expect(expanded).toHaveAttribute('data-shell-id', charlie);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a pick in a popped-out window opens no closed board window, and the board is at its tile once it is opened", async () => {
  test.skip(process.platform !== 'darwin', 'only macOS opens the board again with a click on the Dock icon');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await addEmptyZone(window, 'Frontend');
    const zoneId = (await zones(window))[0]!.id;
    await shellAt(window, 'alpha', zoneId, { x: 40, y: 60 });
    await shellAt(window, 'bravo', zoneId, { x: 40, y: 260 });
    await shellTile(window, 'alpha').dblclick();
    const [popped] = await Promise.all([app.waitForEvent('window'), clickPopOut(sessionWindow(window))]);
    const heading = popped.getByTestId('session-window').getByRole('heading');
    await expect(heading).toHaveText('alpha');
    await window.close();
    await popped.keyboard.press(windowKey('k'));
    await popped.keyboard.type('brav');
    await popped.keyboard.press('Enter');
    await expect(heading).toHaveText('bravo');
    expect(app.windows()).toHaveLength(1);

    const [board] = await Promise.all([app.waitForEvent('window'), app.evaluate(({ app: electronApp }) => void electronApp.emit('activate'))]);
    await expect(board.locator('.react-flow__node.selected').getByTestId('shell-tile')).toContainText('bravo');
    await expect(heading).toHaveText('bravo');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('⌘K opens a setting at its section', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await addEmptyZone(window, 'Docs');
    // A setting found opens the Settings window at its section.
    await window.keyboard.press(windowKey('k'));
    await field(window).fill('appearance');
    const setting = spotlight(window).locator('[data-testid="spotlight-row"][data-kind="setting"]').first();
    await expect(setting).toBeVisible();
    const opened = window.context().waitForEvent('page');
    await setting.click();
    const settings = await opened;
    expect(isSettingsWindow(settings)).toBe(true);
    await expect(settings.getByRole('main', { name: 'General' })).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
