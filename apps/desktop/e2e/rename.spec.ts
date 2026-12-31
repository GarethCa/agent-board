import { expect, type Locator, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { agents, clickPopOut, launch, minimiseWindow, sessionWindow, SHELL_ENV, spawnAgent, tile, tileAction, windowKey, zoneNamed, zones } from './agent-helpers.ts';
import { test, addEmptyZone, browseForZone, pickFolderNext, removeDataDir, tempDataDir, newShellInZone } from './launch.ts';
import { scratch } from './scratch.ts';
import { serveWebPages } from './web-server.ts';
import { clickClosing } from './windows.ts';

const shells = (page: Page) => page.evaluate(() => window.agentBoard.shells.list());
/**
 * Clicks empty zone floor, so the board (not a terminal or a field) has the keyboard: in its left margin, three quarters
 * down, clear of its resize handles and of the chrome over the window's bottom corner.
 */
async function focusBoard(page: Page): Promise<void> {
  const zone = page.getByTestId('zone').first();
  const box = (await zone.boundingBox())!;
  await page.mouse.click(box.x + 12, box.y + box.height * 0.75);
}

const field = (page: Page) => page.getByTestId('rename-field');

/**
 * Clicks the name; the field opens after the rename's own pause. A tile not selected yet is selected by the first click, which
 * renames nothing: it waits, then clicks again.
 */
async function slowClickRename(page: Page, name: Locator, selected = false): Promise<void> {
  if (!selected) {
    await name.click();
    await page.waitForTimeout(800);
    await expect(field(page)).toHaveCount(0);
  }
  await name.click();
  await expect(field(page)).toBeFocused();
}

test('renames an agent by a slow click on its name and the pencil, a shell with F2 and its panes by double-click, and undoes it', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Rename me');
    await expect(tile(window)).toHaveCount(1);
    const [original] = await agents(window);

    // A click on the name of the selected tile edits it in place, after a pause; it doesn't open the session window.
    await slowClickRename(window, tile(window).locator('.hybrid-tile-name'));
    await expect(field(window)).toBeFocused();
    await field(window).fill('Fix the login');
    await field(window).press('Enter');
    await expect(tile(window).locator('.hybrid-tile-name')).toHaveText('Fix the login');
    await expect(sessionWindow(window)).toBeHidden();
    const [renamed] = await agents(window);
    expect(renamed).toMatchObject({ name: 'Fix the login', sessionId: original!.sessionId, branch: original!.branch, worktree: original!.worktree });

    // Escape cancels, and a blank name reverts.
    await tileAction(tile(window), 'Rename');
    await field(window).fill('Never saved');
    await field(window).press('Escape');
    await expect(tile(window).locator('.hybrid-tile-name')).toHaveText('Fix the login');
    await slowClickRename(window, tile(window).locator('.hybrid-tile-name'), true);
    await field(window).fill('   ');
    await field(window).press('Enter');
    await expect(tile(window).locator('.hybrid-tile-name')).toHaveText('Fix the login');

    // Undo and redo, from the board.
    await focusBoard(window);
    await window.keyboard.press('ControlOrMeta+z');
    await expect(tile(window).locator('.hybrid-tile-name')).toHaveText(original!.name);
    await window.keyboard.press('ControlOrMeta+Shift+z');
    await expect(tile(window).locator('.hybrid-tile-name')).toHaveText('Fix the login');

    // A shell: F2 with its tile selected.
    await window.getByTestId('zone').getByRole('button', { name: 'New shell in zone' }).click();
    await expect(sessionWindow(window)).toBeVisible();
    await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();
    const shellTile = window.getByTestId('shell-tile');
    await shellTile.locator('.hybrid-tile-name').click();
    await window.keyboard.press('F2');
    await expect(field(window)).toBeFocused();
    await field(window).fill('Build box');
    await field(window).press('Enter');
    await expect.poll(async () => (await shells(window))[0]!.name).toBe('Build box');
    await expect(shellTile.locator('.hybrid-tile-name')).toHaveText('Build box');
    await shellTile.hover();
    await shellTile.getByRole('button', { name: 'Expand' }).click();
    await expect(window.getByTestId('expanded-tile')).toHaveAccessibleName('Build box, expanded');

    // Its panes: split in two, then label the first one.
    await window.getByTestId('expanded-tile').getByRole('button', { name: 'Split horizontally' }).click();
    await expect(window.getByTestId('shell-pane-head')).toHaveCount(2);
    await expect(window.getByTestId('shell-pane-head').nth(0)).toHaveText('Build box');
    await window.getByTestId('shell-pane-head').nth(0).locator('.shell-pane-name').dblclick();
    await field(window).fill('logs');
    await field(window).press('Enter');
    await expect(window.getByTestId('shell-pane-head').nth(0)).toHaveText('logs');
    await expect(window.getByTestId('shell-pane-head').nth(1)).toHaveText('Build box');

    // Undo takes the label off again (from the board, not the terminal, which would take Ctrl-Z itself).
    await focusBoard(window);
    await window.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => JSON.stringify((await shells(window))[0]!.layout)).not.toContain('logs');
    expect((await shells(window))[0]!.name).toBe('Build box');
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('renames from the session window header, the menus and a popped-out window, with the dock and OS window title following', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Window rename');
    const name = tile(window).locator('.hybrid-tile-name');
    const head = sessionWindow(window).locator('.session-window-name');

    // The session window's header: a double-click on the name, then its pencil.
    await tile(window).dblclick({ position: { x: 40, y: 70 } });
    await expect(sessionWindow(window)).toBeVisible();
    await head.dblclick();
    await field(window).fill('From window');
    await field(window).press('Enter');
    await expect(head).toHaveText('From window');
    await expect(name).toHaveText('From window');
    // The pencil shows as the pointer arrives, and what stands after it stays where it was.
    const pencil = sessionWindow(window).getByRole('button', { name: 'Rename', exact: true });
    /** How far after the name's start the part after the pencil starts: the state's own words may change meanwhile. */
    const afterPencil = () =>
      head.evaluate((element) => {
        const next = element.nextElementSibling!.nextElementSibling!.firstElementChild!;
        return next.getBoundingClientRect().left - element.getBoundingClientRect().left;
      });
    const middle = (await sessionWindow(window).boundingBox())!;
    await window.mouse.move(middle.x + middle.width / 2, middle.y + middle.height / 2);
    await expect(pencil).toHaveCSS('opacity', '0');
    const atRest = await afterPencil();
    await sessionWindow(window).locator('.session-window-head').hover();
    await expect(pencil).toHaveCSS('opacity', '1');
    expect(await afterPencil()).toBe(atRest);
    await pencil.click();
    await field(window).fill('By pencil');
    await field(window).press('Enter');
    await expect(head).toHaveText('By pencil');

    // The dock follows the name.
    await minimiseWindow(window);
    await expect(window.getByTestId('dock-item')).toContainText('By pencil');
    await window.getByTestId('dock-item').locator('.session-dock-open').click();

    // Popped out, the pencil renames (its double-click is in a drag region, which the stylesheet test covers), and
    // the OS window's title follows.
    const [popped] = await Promise.all([app.waitForEvent('window'), clickPopOut(sessionWindow(window))]);
    await expect.poll(() => popped.title()).toBe('By pencil');
    await popped.locator('.session-window-head').hover();
    await popped.getByRole('button', { name: 'Rename', exact: true }).click();
    await field(popped).fill('From pop-out');
    await field(popped).press('Enter');
    await expect(popped.locator('.session-window-name')).toHaveText('From pop-out');
    await expect.poll(() => popped.title()).toBe('From pop-out');
    await expect(name).toHaveText('From pop-out');
    await clickClosing(popped, popped.getByRole('button', { name: 'Back to board' }));
    await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();

    // The tile's context menu, then its More menu, the same menu (Escape leaves the name alone).
    await name.click({ button: 'right' });
    await window.getByRole('menuitem', { name: /^Rename/ }).click();
    await expect(field(window)).toBeFocused();
    await field(window).fill('From context menu');
    await field(window).press('Enter');
    await expect(name).toHaveText('From context menu');
    await tile(window).hover();
    await tile(window).getByRole('button', { name: 'More', exact: true }).click();
    await window.getByRole('menuitem', { name: /^Rename/ }).click();
    await expect(field(window)).toBeFocused();
    await field(window).press('Escape');
    await expect(name).toHaveText('From context menu');
    expect((await agents(window))[0]!.name).toBe('From context menu');
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('redoes a shell rename, labels a pane with its pencil, clears the label with a blank name, and undoes and redoes both', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await window.getByTestId('zone').getByRole('button', { name: 'New shell in zone' }).click();
    await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();
    const shellTile = window.getByTestId('shell-tile');
    const shellName = async () => (await shells(window))[0]!.name;
    const layout = async () => JSON.stringify((await shells(window))[0]!.layout);

    await shellTile.locator('.hybrid-tile-name').click();
    await window.keyboard.press('F2');
    await field(window).fill('Box');
    await field(window).press('Enter');
    await expect.poll(shellName).toBe('Box');
    await window.keyboard.press('ControlOrMeta+z');
    await expect.poll(shellName).toBe('Shell 1');
    await window.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(shellName).toBe('Box');

    // Two panes: the second's pencil labels it, and a blank name takes the label off, back to the shell's name.
    await shellTile.hover();
    await shellTile.getByRole('button', { name: 'Expand' }).click();
    const expanded = window.getByTestId('expanded-tile');
    await expanded.getByRole('button', { name: 'Split horizontally' }).click();
    const heads = window.getByTestId('shell-pane-head');
    await expect(heads).toHaveCount(2);
    await heads.nth(1).hover();
    await heads.nth(1).getByRole('button', { name: 'Rename pane' }).click();
    await field(window).fill('logs');
    await field(window).press('Enter');
    await expect(heads.nth(1)).toHaveText('logs');
    await heads.nth(1).locator('.shell-pane-name').dblclick();
    await expect(field(window)).toHaveValue('logs');
    await field(window).fill('');
    await field(window).press('Enter');
    await expect(heads.nth(1)).toHaveText('Box');
    expect(await layout()).not.toContain('logs');

    // From the board: undo brings the label back, redo clears it again.
    await focusBoard(window);
    await window.keyboard.press('ControlOrMeta+z');
    await expect.poll(layout).toContain('logs');
    await window.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(layout).not.toContain('logs');
    expect(await shellName()).toBe('Box');
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('renames a group from its menu, and undoes and redoes it', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await addEmptyZone(window, 'G1');
    const name = async () => (await zones(window))[0]!.name;
    await zoneNamed(window, 'G1').getByRole('button', { name: 'Zone options' }).click();
    await window.getByRole('menuitem', { name: 'Rename' }).click();
    await field(window).fill('Renamed');
    await field(window).press('Enter');
    await expect.poll(name).toBe('Renamed');
    await focusBoard(window);
    await window.keyboard.press('ControlOrMeta+z');
    await expect.poll(name).toBe('G1');
    await expect(zoneNamed(window, 'G1')).toBeVisible();
    await window.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(name).toBe('Renamed');
    await expect(zoneNamed(window, 'Renamed')).toBeVisible();
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
  }
});

test('keys typed straight after F2 go to the name, not to the board: no sticky note appears', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await addEmptyZone(window, 'G1');
    await zoneNamed(window, 'G1').getByRole('button', { name: 'New shell in zone' }).click();
    await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();
    const shellTile = window.getByTestId('shell-tile');
    await shellTile.locator('.hybrid-tile-name').click();
    // No wait for the field: N is the board's sticky-note key, and it must not land there.
    await window.keyboard.press('F2');
    await window.keyboard.type('nnn');
    await expect(field(window)).toBeVisible();
    await window.waitForTimeout(300);
    await expect(window.getByTestId('sticky')).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

/** Right-clicks a tab and picks Rename, which leads the menu of any tab but an agent's (`ofAgent`): the name field opens in the tab with its name selected. */
async function renameTab(page: Page, tab: Locator, ofAgent = false): Promise<void> {
  await tab.click({ button: 'right' });
  const rename = page.getByRole('menu').getByRole('menuitem', { name: /^Rename/ });
  if (!ofAgent) await expect(page.getByRole('menu').getByRole('menuitem').first()).toHaveText(/^Rename/);
  await rename.click();
  await expect(tab.getByTestId('rename-field')).toBeFocused();
}

test("a right-click renames a shell's tab and a web page's in a session window, kept across a restart; blank goes back to the automatic name", async () => {
  const server = await serveWebPages();
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const appEnv = { ...env, ...SHELL_ENV };
  let { app, window } = await launch(dataDir, appEnv);
  const tabs = () => sessionWindow(window).getByTestId('session-tab');
  const label = (name: string) => tabs().getByRole('tab', { name, exact: true });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await newShellInZone(window);
    await expect(tabs()).toHaveCount(1);

    // A shell tab: Enter saves, and the keyboard goes back to its tab.
    await window.keyboard.press(windowKey('t'));
    await expect(label('sh')).toBeVisible();
    await renameTab(window, tabs().nth(1));
    await field(window).fill('logs');
    await field(window).press('Enter');
    await expect(label('logs')).toBeFocused();
    // Escape leaves the name.
    await renameTab(window, tabs().nth(1));
    await field(window).fill('Never saved');
    await field(window).press('Escape');
    await expect(label('logs')).toBeFocused();

    // A web page: clicking away saves, and the name stays as the page moves on.
    await sessionWindow(window).getByRole('button', { name: 'New tab' }).click();
    await window.getByRole('menuitem', { name: /^Web page…/ }).click();
    const address = sessionWindow(window).getByTestId('web-address');
    await address.fill(server.url);
    await address.press('Enter');
    await expect.poll(() => server.hits()).toContain('/');
    await renameTab(window, tabs().nth(2));
    await field(window).fill('Docs');
    await tabs().nth(1).click();
    await expect(label('Docs')).toBeVisible();
    await label('Docs').click();
    await address.fill(new URL('/next', server.url).href);
    await address.press('Enter');
    await expect.poll(() => server.hits()).toContain('/next');
    await expect(label('Docs')).toBeVisible();

    await app.close();
    ({ app, window } = await launch(dataDir, appEnv));
    // The window open when it quit opens again.
    await expect(label('logs')).toBeVisible();
    await expect(label('Docs')).toBeVisible();

    // Blank: the shell's own name again, and the page's address.
    await renameTab(window, tabs().nth(1));
    await field(window).fill('');
    await field(window).press('Enter');
    await expect(label('sh')).toBeVisible();
    await renameTab(window, tabs().nth(2));
    await field(window).fill('');
    await field(window).press('Enter');
    await expect(label('Docs')).toHaveCount(0);
    await expect(tabs()).toHaveCount(3);
  } finally {
    await app.close();
    await server.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

const LONG_NAME = 'Watch settings for a zone, second try';

test("a right-click renames a helper's tab and a whiteboard's in a huddle's pop-up, everywhere they show", async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_TILE_DESIGN: '', AGENT_BOARD_CLICK_OPENS: 'popup' });
  try {
    const { chat, helper, whiteboard } = await window.evaluate(async (path) => {
      const { agentBoard } = globalThis.window;
      const added = await agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 1600, height: 900, color: '#4c6ef5' });
      if (added.status !== 'added') throw new Error(added.message);
      const start = async (params: { prompt: string; huddleChat?: boolean; huddle?: string }) => {
        const result = await agentBoard.agents.spawn({ zoneId: added.zone.id, cols: 100, rows: 30, ...params });
        if (result.status !== 'started') throw new Error(result.message);
        return result.agent.sessionId;
      };
      const chat = await start({ prompt: 'Plan the checkout', huddleChat: true });
      const helper = await start({ prompt: 'Build the basket', huddle: chat });
      return { chat, helper, whiteboard: (await agentBoard.whiteboards.create({ title: 'Plan', huddle: chat })).id };
    }, repo);
    const card = window.locator(`[data-huddle][data-session-id="${chat}"]`);
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.getByTestId('tile-whiteboard').click();
    const row = window.getByTestId('agent-popup').getByTestId('agent-popup-tabs');

    await renameTab(window, row.locator(`[data-testid="session-tab"][data-tab="${helper}"]`), true);
    await field(window).fill(LONG_NAME);
    await field(window).press('Enter');
    await expect(row.getByRole('tab', { name: LONG_NAME })).toBeFocused();
    await expect.poll(async () => (await agents(window)).find((agent) => agent.sessionId === helper)?.name).toBe(LONG_NAME);

    // A long name's field is about as wide as its label was, so the name can be read while it is changed and the tab keeps its width.
    const helperTab = row.locator(`[data-testid="session-tab"][data-tab="${helper}"]`);
    const before = (await helperTab.boundingBox())!.width;
    await renameTab(window, helperTab, true);
    expect((await field(window).boundingBox())!.width).toBeGreaterThan(200);
    expect(Math.abs((await helperTab.boundingBox())!.width - before)).toBeLessThan(30);

    // A field left as it opened saves nothing, though the agent was given another name meanwhile.
    await window.evaluate((id) => globalThis.window.agentBoard.agents.setName(id, 'Trolley'), helper);
    await expect(row.getByRole('tab', { name: /Trolley/ })).toHaveCount(0);
    await field(window).press('Enter');
    await expect(row.getByRole('tab', { name: /Trolley/ })).toBeVisible();
    expect((await agents(window)).find((agent) => agent.sessionId === helper)?.name).toBe('Trolley');

    await renameTab(window, row.locator(`[data-testid="session-tab"][data-tab="whiteboard:${whiteboard}"]`));
    await field(window).fill('Checkout sketch');
    await field(window).press('Enter');
    await expect(row.getByRole('tab', { name: /Checkout sketch/ })).toBeVisible();
    await expect.poll(() => window.evaluate(async (id) => (await globalThis.window.agentBoard.whiteboards.list()).find((each) => each.id === id)?.title, whiteboard)).toBe('Checkout sketch');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a right-click renames a shell's tab in its window, popped out and in its expanded tile", async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  const second = (scope: Locator) => scope.getByTestId('session-tab').nth(1);
  const rename = async (page: Page, scope: Locator, name: string) => {
    await renameTab(page, second(scope));
    await field(page).fill(name);
    await field(page).press('Enter');
    await expect(second(scope).getByRole('tab', { name, exact: true })).toBeFocused();
  };
  try {
    await window.evaluate(async (path) => {
      const { agentBoard } = globalThis.window;
      const added = await agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 1600, height: 900, color: '#4c6ef5' });
      if (added.status !== 'added') throw new Error(added.message);
      await agentBoard.shells.create({ zoneId: added.zone.id, position: { x: 80, y: 120 } });
    }, repo);
    const shellTile = window.getByTestId('shell-tile');
    await shellTile.dblclick({ position: { x: 40, y: 70 } });
    await expect(sessionWindow(window)).toBeVisible();
    await window.keyboard.press(windowKey('t'));
    await expect(sessionWindow(window).getByTestId('session-tab')).toHaveCount(2);
    await rename(window, sessionWindow(window), 'logs');

    const [popped] = await Promise.all([app.waitForEvent('window'), clickPopOut(sessionWindow(window))]);
    await expect(second(sessionWindow(popped))).toContainText('logs');
    await rename(popped, sessionWindow(popped), 'server');
    await clickClosing(popped, popped.getByRole('button', { name: 'Back to board' }));
    await expect(second(sessionWindow(window))).toContainText('server');
    await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();

    await shellTile.hover();
    await shellTile.getByRole('button', { name: 'Expand', exact: true }).click();
    const expanded = window.getByTestId('expanded-tile');
    await expect(second(expanded)).toContainText('server');
    await rename(window, expanded, 'api');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
