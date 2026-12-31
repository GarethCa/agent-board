import { expect, type Locator, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { clickPopOut, launch, minimiseWindow, runRow, screen, sessionItems, sessionWindow, SHELL_ENV, spawnAgent, tile, tileAction, windowKey } from './agent-helpers.ts';
import { test, pickFolderNext, removeDataDir, tempDataDir, browseForZone, newShell, placeWithTool } from './launch.ts';
import { viewSettled } from './board-helpers.ts';
import { addRepoZone, startAgent } from './huddle-helpers.ts';
import { clickClosing } from './windows.ts';
import { scratch } from './scratch.ts';

const dockItem = (page: Page) => page.getByTestId('dock-item');

/** Types a command into the shown session window's terminal. */
async function run(page: Page, command: string): Promise<void> {
  await page.getByTestId('session-terminal').click();
  await page.keyboard.type(command);
  await page.keyboard.press('Enter');
}

test('a session window minimises to the dock and restores, pops out into its own OS window and back, with its terminal intact', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    await run(window, 'echo before-$((40 + 2))');
    await expect(screen(window)).toContainText('before-42');

    // Minimise: the window goes to the dock, the session keeps running, and restoring shows what it had.
    await minimiseWindow(window);
    await expect(sessionWindow(window)).toBeHidden();
    await expect(dockItem(window)).toHaveCount(1);
    await expect(dockItem(window)).toHaveAttribute('data-placement', 'docked');
    await dockItem(window).getByRole('button', { name: /^Shell/ }).click();
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    await expect(screen(window)).toContainText('before-42');
    await expect(dockItem(window)).toHaveCount(0);

    // Pop out: its own OS window shows the same terminal and takes input; the board keeps it in the dock as out.
    const [popped] = await Promise.all([
      app.waitForEvent('window'),
      clickPopOut(sessionWindow(window)),
    ]);
    await expect(sessionWindow(popped)).toHaveAttribute('data-state', 'attached');
    await expect(screen(popped)).toContainText('before-42');
    await expect(sessionWindow(window)).toBeHidden();
    await expect(dockItem(window)).toHaveAttribute('data-placement', 'popped');
    expect(await popped.title()).toMatch(/^Shell/);
    await run(popped, 'echo outside-$((6 * 7))');
    await expect(screen(popped)).toContainText('outside-42');

    // Pop back in: the OS window closes and the board shows the session again, with what was typed outside.
    await clickClosing(popped, popped.getByRole('button', { name: 'Back to board' }));
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    await expect(screen(window)).toContainText('outside-42');
    await expect(dockItem(window)).toHaveCount(0);

    // Closing a popped-out OS window closes the session window; the session keeps running.
    const [again] = await Promise.all([
      app.waitForEvent('window'),
      clickPopOut(sessionWindow(window)),
    ]);
    await expect(sessionWindow(again)).toHaveAttribute('data-state', 'attached');
    await again.getByRole('button', { name: 'More', exact: true }).click();
    await clickClosing(again, again.getByRole('menuitem', { name: 'Close window' }));
    await expect(dockItem(window)).toHaveCount(0);
    await expect(sessionWindow(window)).toBeHidden();
    await expect(await sessionItems(window)).toHaveCount(1);

    // With the board closed, popping back in opens the board with the session shown on it.
    await (await sessionItems(window)).getByRole('button', { name: 'Open' }).click();
    const [last] = await Promise.all([
      app.waitForEvent('window'),
      clickPopOut(sessionWindow(window)),
    ]);
    await expect(sessionWindow(last)).toHaveAttribute('data-state', 'attached');
    await window.close();
    const [board] = await Promise.all([
      app.waitForEvent('window'),
      clickClosing(last, last.getByRole('button', { name: 'Back to board' })),
    ]);
    await expect(sessionWindow(board)).toHaveAttribute('data-state', 'attached');
    await expect(screen(board)).toContainText('outside-42');
    await expect(await sessionItems(board)).toHaveCount(1);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("several session windows wait in the dock, reachable over the shown one, and a shell's Interrupt stops its command", async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    const first = (await sessionWindow(window).getAttribute('data-shell-id'))!;
    // Interrupt sends Ctrl-C: the sleep ends at once and the next command runs.
    await run(window, 'sleep 30');
    await sessionWindow(window).getByRole('navigation', { name: 'Session controls' }).getByRole('button', { name: 'Interrupt' }).click();
    await run(window, 'echo back-$((1 + 1))');
    await expect(screen(window)).toContainText('back-2', { timeout: 5_000 });

    await minimiseWindow(window);
    await newShell(window);
    await expect(sessionWindow(window)).not.toHaveAttribute('data-shell-id', first);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    const second = (await sessionWindow(window).getAttribute('data-shell-id'))!;
    await expect(dockItem(window)).toHaveCount(1);

    // The dock stays reachable over the shown window: restoring the first docks the second.
    await dockItem(window).getByRole('button', { name: /^Shell/ }).click();
    await expect(sessionWindow(window)).toHaveAttribute('data-shell-id', first);
    await expect(screen(window)).toContainText('back-2');
    await expect(dockItem(window)).toHaveCount(1);
    await expect(dockItem(window)).toHaveAttribute('data-shell-id', second);
    await minimiseWindow(window);
    await expect(dockItem(window)).toHaveCount(2);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

for (const harness of ['Claude', 'Codex'] as const) {
  test(`a ${harness} agent's session window interrupts it, sends it messages from the composer, stops it, and closes with it`, async () => {
    const { dir, repo, env } = scratch('output');
    const dataDir = tempDataDir();
    // Slow turns, so there is time to interrupt one; and no idle_prompt, which would move an idle agent on to waiting.
    const { app, window } = await launch(dataDir, { ...env, FAKE_HARNESS_STEP_DELAY_MS: '800', FAKE_HARNESS_IDLE_NOTIFY_MS: '600000' });
    try {
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await spawnAgent(window, 'monorepo', 'Run the tests', { harness });
      await expect(tile(window)).toHaveCount(1);
      await tile(window).dblclick();
      // Its header has the one button for what it is doing now, Stop while it works; the rest is under its ⋯.
      const head = sessionWindow(window).locator('.session-window-head');
      const stop = head.getByRole('button', { name: 'Stop', exact: true });
      const more = async (name: string) => {
        await head.getByRole('button', { name: 'More', exact: true }).click();
        return runRow(window, name);
      };

      // Stop mid-turn: the turn stops short and the agent is idle at its prompt. The fake echoes the prompt once its
      // turn is under way; a Ctrl-C before that reaches it at its prompt and is lost, however enabled Stop looks.
      await expect(screen(window)).toContainText('> Run the tests');
      await expect(stop).toBeEnabled();
      await stop.click();
      await expect(screen(window)).toContainText('Interrupted');
      await expect(tile(window)).toHaveAttribute('data-state', 'idle');
      await expect(screen(window)).not.toContainText('All tests pass.');
      // Between turns the header has no Stop, and its ⋯ has Pause.
      await expect(stop).toHaveCount(0);
      await expect(await more('Pause')).toBeEnabled();
      await window.keyboard.press('Escape');

      // The composer sends the next message, and another while the agent works on that one, which it takes next.
      const view = sessionWindow(window).getByRole('group', { name: 'View' });
      await view.getByRole('button', { name: 'Chat' }).click();
      const composer = sessionWindow(window).getByLabel('Message to the agent');
      await composer.fill('carry on');
      await composer.press('Enter');
      await expect(composer).toHaveValue('');
      await expect(tile(window)).toHaveAttribute('data-state', 'thinking');
      await composer.fill('and then this');
      await composer.press('Enter');
      await expect(composer).toHaveValue('');
      // The fake's cooked PTY echoes the second message into the first reply's output, so match its end only.
      // Both turns run at the slow step delay (a word at a time), so give them room beyond the default 5 s.
      await view.getByRole('button', { name: 'Terminal' }).click();
      await expect(screen(window)).toContainText('carry on.', { timeout: 30_000 });
      await expect(screen(window)).toContainText('Done: and then this.', { timeout: 30_000 });

      // End session asks first, then ends it as done; its worktree stays, and the exit banner says how to carry on.
      await (await more('End session')).click();
      const ask = window.getByRole('alertdialog', { name: 'End session?' });
      await ask.getByRole('button', { name: 'End session' }).click();
      await expect(ask).toHaveCount(0);
      await expect(tile(window)).toHaveAttribute('data-state', 'done');
      await expect(sessionWindow(window).getByTestId('agent-exit-banner')).toContainText('Done. Wake carries on this conversation.');
      // The terminal view has no composer; the exit banner offers Wake, and the chat's composer says a message wakes it too.
      await expect(composer).toHaveCount(0);
      await expect(sessionWindow(window).getByTestId('restart-agent')).toBeEnabled();
      await view.getByRole('button', { name: 'Chat' }).click();
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveAttribute('placeholder', 'Done. Wake carries on this conversation.');
      await view.getByRole('button', { name: 'Terminal' }).click();
      await expect(await more('End session')).toHaveCount(0);
      await window.keyboard.press('Escape');

      // Deleting the agent closes its window, popped out or not.
      const [popped] = await Promise.all([
        app.waitForEvent('window'),
        clickPopOut(sessionWindow(window)),
      ]);
      await expect(sessionWindow(popped)).toBeVisible();
      await tileAction(tile(window), 'Delete agent');
      await Promise.all([popped.waitForEvent('close'), window.getByRole('alertdialog').getByRole('button', { name: 'Delete agent' }).click()]);
      await expect(tile(window)).toHaveCount(0);
      await expect(dockItem(window)).toHaveCount(0);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('⌘\\ belongs to the text while typing, in a terminal leaving the board menu shut, but ⌘K opens the switcher there', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    const menu = window.getByRole('dialog', { name: 'Board menu' });
    const switcher = window.getByRole('dialog', { name: 'Jump to a session, zone or setting' });
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    await window.getByTestId('session-terminal').click();
    await window.keyboard.press('ControlOrMeta+Backslash');
    await expect(menu).toHaveCount(0);
    await window.keyboard.press(windowKey('k'));
    await expect(switcher).toBeVisible();
    await expect(menu).toHaveCount(0);
    await window.keyboard.press('Escape');
    await expect(switcher).toHaveCount(0);

    await window.getByTestId('session-window').getByRole('button', { name: 'Back to its tile' }).click();
    await window.keyboard.press('ControlOrMeta+Backslash');
    await expect(menu).toBeVisible();
    // It opens on its search field.
    await expect(menu.getByRole('searchbox', { name: 'Search boards, zones, agents' })).toBeFocused();
    // Typed into the search field, ⌘\ is the field's too.
    await window.keyboard.press('ControlOrMeta+Backslash');
    await expect(menu).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await window.keyboard.press('ControlOrMeta+Backslash');
    await expect(menu).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a permission prompt shows a Show prompt banner over the terminal, and answering it in the terminal puts it away", async () => {
  const { dir, repo, env } = scratch('permission');
  const dataDir = tempDataDir();
  // Claude asks in its terminal while the inbox holds the request.
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Clean up');
    await tile(window).dblclick();
    const composer = sessionWindow(window).getByLabel('Message to the agent');
    const banner = sessionWindow(window).getByTestId('agent-blocked-banner');
    await expect(tile(window)).toHaveAttribute('data-state', 'needs-permission');
    await expect(banner).toContainText('Waiting on a permission prompt');
    await expect(composer).toHaveCount(0);
    await expect(screen(window)).toContainText('(y/n)');

    // The chat draws the prompt itself, in sight, so the banner has nothing to add to it there.
    const view = sessionWindow(window).getByRole('group', { name: 'View' });
    await view.getByRole('button', { name: 'Chat' }).click();
    await expect(sessionWindow(window).getByTestId('chat-live')).toHaveAttribute('data-live', 'permission');
    await expect(banner).toHaveCount(0);
    await view.getByRole('button', { name: 'Terminal' }).click();
    await expect(banner).toContainText('Waiting on a permission prompt');

    // Show prompt gives the keyboard to the terminal, where the prompt is answered.
    await sessionWindow(window).getByRole('button', { name: 'Show prompt' }).click();
    // Typed before the terminal has the keyboard, the answer goes nowhere.
    await expect(sessionWindow(window).locator('.xterm-helper-textarea')).toBeFocused();
    await window.keyboard.type('y');
    await window.keyboard.press('Enter');
    await expect(screen(window)).toContainText('Removed dist.');
    await expect(tile(window)).toHaveAttribute('data-state', 'idle');
    await expect(banner).toHaveCount(0);
    await sessionWindow(window).getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
    await expect(composer).toBeEnabled();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('splitting stops when a pane would be left too small to use, and says why', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    const panes = sessionWindow(window).getByTestId('window-pane');
    // The strip's split icon opens a new shell in a pane beside this one, as ⌘D does.
    await sessionWindow(window).locator('.session-tab-split').first().click();
    await window.getByRole('menuitem', { name: /^New shell beside/ }).click();
    await expect(panes).toHaveCount(2);
    // Split until it refuses: each press adds a pane, or says why it can't.
    const status = sessionWindow(window).getByTestId('session-window-status');
    // The row is drawn only once there is something to say: don't wait for it.
    const said = async () => (await status.allTextContents()).join(' ');
    for (let i = 0; i < 10 && !/no room to split/.test(await said()); i++) {
      const before = await panes.count();
      await window.keyboard.press(windowKey('d'));
      await expect.poll(async () => (await panes.count()) > before || /no room to split/.test(await said())).toBe(true);
    }
    await expect(status).toContainText('no room to split');
    expect(await panes.count()).toBeGreaterThan(1);
    // Every pane kept room for a usable terminal.
    for (const box of await panes.evaluateAll((all) => all.map((pane) => pane.getBoundingClientRect().width))) expect(box).toBeGreaterThan(100);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

/** Attaches a picture of the screen, as it is now, to the test's report. */
async function picture(of: Locator, name: string): Promise<void> {
  const path = test.info().outputPath(`${name}.png`);
  await of.screenshot({ path });
  await test.info().attach(name, { path });
}

/** The screen's two sides: their strips, and what each shows. */
const sidesOf = (of: Locator) => ({ strips: of.getByTestId('window-pane'), views: of.getByTestId('session-tab-view').filter({ visible: true }) });

/** Ends the shell of the second side by hand, which says so at its foot, whichever side has the keyboard. */
async function endSecondShell(of: Locator): Promise<void> {
  const { strips, views } = sidesOf(of);
  await expect(strips).toHaveCount(2);
  await views.nth(1).getByTestId('session-terminal').click();
  await of.page().keyboard.type('exit');
  await of.page().keyboard.press('Enter');
  await expect(views.nth(1).getByText('exited (0)')).toBeVisible();
  await strips.first().getByRole('tab').first().click();
  await expect(views.nth(1).getByText('exited (0)')).toBeVisible();
}

/** Closes the second side by its ×, the keyboard being in the first, in one press: nothing moves between down and up. */
async function closesInOnePress(of: Locator): Promise<void> {
  const { strips, views } = sidesOf(of);
  const { mouse } = of.page();
  await expect(views.first()).toHaveAttribute('data-focused', 'true');
  const close = strips.nth(1).getByRole('button', { name: /^Close / });
  await close.hover();
  const before = await close.boundingBox();
  await mouse.down();
  await expect(views.nth(1)).toHaveAttribute('data-focused', 'true');
  expect(await close.boundingBox()).toEqual(before);
  await mouse.up();
  await expect(views).toHaveCount(1);
}

test("one press of × closes a side of a shell's window whose shell exited, or whose agent is paused or can't be opened, the keyboard being in the other side", async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    const win = sessionWindow(window);
    const { views } = sidesOf(win);
    await newShell(window);
    await expect(win).toHaveAttribute('data-state', 'attached');
    await window.keyboard.press(windowKey('d'));
    await endSecondShell(win);
    await closesInOnePress(win);

    const zone = await addRepoZone(window, repo);
    const fern = await startAgent(window, { zoneId: zone.id, prompt: 'Find the TODOs', name: 'Fern' });
    const shellId = await window.evaluate(async () => (await globalThis.window.agentBoard.shells.list())[0]!.id);
    /** Opens the shell's window with the agent beside its own pane, the keyboard in its own. */
    const openBesideFern = async () => {
      await win.getByRole('button', { name: 'Back to its tile', exact: true }).click();
      await expect(win).toHaveCount(0);
      await window.evaluate(
        ([shell, agent]) =>
          globalThis.window.agentBoard.shells.setWindowLayout(
            { kind: 'shell', id: shell },
            {
              type: 'split',
              id: 'split',
              direction: 'horizontal',
              ratio: 0.5,
              first: { type: 'pane', id: 'main', tabs: [{ kind: 'own' }], active: 'own' },
              second: { type: 'pane', id: 'beside', tabs: [{ kind: 'session', target: { kind: 'agent', id: agent } }], active: `session:agent:${agent}` },
            },
          ),
        [shellId, fern.sessionId] as const,
      );
      await window.getByTestId('shell-tile').dblclick();
      await expect(views).toHaveCount(2);
      await sidesOf(win).strips.first().getByRole('tab').first().click();
    };

    // Its agent can't be opened: its side says why.
    await app.evaluate(({ ipcMain }, refused) => {
      const channel = 'session:attach';
      type Handler = (event: unknown, sessionId: string, ...rest: unknown[]) => unknown;
      const attach = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers.get(channel)!;
      const once = { refused: false };
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, sessionId: string, ...rest) => {
        if (sessionId !== refused || once.refused) return attach(event, sessionId, ...rest);
        once.refused = true;
        throw new Error('refused for the test');
      });
    }, fern.sessionId);
    await openBesideFern();
    await expect(views.nth(1).getByText('could not open the session: refused for the test')).toBeVisible();
    await picture(win, 'not-opened');
    await closesInOnePress(win);

    // Its agent is paused.
    await expect
      .poll(() => window.evaluate((id) => globalThis.window.agentBoard.agents.pause(id).then((agent) => agent.state, String), fern.sessionId), { timeout: 30_000 })
      .toBe('hibernated');
    await openBesideFern();
    await expect(views.nth(1).getByText('paused', { exact: true })).toBeVisible();
    await picture(win, 'paused-agent');
    await closesInOnePress(win);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one press of × closes an exited shell's side of an agent's screen, the keyboard being in the agent's, one from another folder too", async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV, AGENT_BOARD_CLICK_OPENS: '' });
  try {
    const popUp = window.getByTestId('agent-popup');
    const zone = await addRepoZone(window, repo);
    const fern = await startAgent(window, { zoneId: zone.id, prompt: 'Find the TODOs', name: 'Fern' });
    await window.locator(`.react-flow__node[data-id="agent:${fern.sessionId}"]`).getByTestId('agent-tile').dblclick({ timeout: 30_000 });
    await expect(popUp.getByTestId('window-panes')).toHaveCount(1);
    await window.keyboard.press(windowKey('d'));
    await endSecondShell(popUp);
    await picture(popUp, 'exited-shell');
    await closesInOnePress(popUp);

    // The row that says a shell runs in another folder is there whichever side has the keyboard, and stays as × is pressed.
    await popUp.getByRole('button', { name: 'New tab' }).first().click();
    await window.getByRole('combobox', { name: 'Script, session, page or folder' }).fill(dir);
    await expect(window.getByRole('menuitem', { name: 'New shell in this folder' })).toBeVisible();
    await window.keyboard.press('Shift+Enter');
    const astray = popUp.getByTestId('session-window-astray');
    await expect(astray).toBeVisible();
    await endSecondShell(popUp);
    await expect(astray).toBeVisible();
    await closesInOnePress(popUp);
    await expect(astray).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fifteen docked sessions and ten zones share the bottom bar: both scroll sideways and fade at their edges, the dock keeps its row and its room down to 640px, and neither reaches the other or the zoom bar', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await window.setViewportSize({ width: 900, height: 700 });
    for (let count = 0; count < 15; count++) {
      await newShell(window);
      await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
      await minimiseWindow(window);
      await expect(dockItem(window)).toHaveCount(count + 1);
    }
    const dock = window.getByTestId('session-dock');
    const track = window.getByTestId('session-dock-track');
    const box = async (locator: Locator) => (await locator.boundingBox())!;
    // Inside the window and never over the zones pill (bottom left), the zoom bar (bottom right) or the minimap, in a narrow
    // window, as it widens, and when the zones pill mounts late and then grows wide; one pill tall however many there are.
    const overlaps = async () => {
      const dockNow = await box(dock);
      const { width } = window.viewportSize()!;
      const problems: string[] = [];
      if (dockNow.x < 0 || dockNow.x + dockNow.width > width) problems.push(`the dock leaves the window: ${JSON.stringify(dockNow)}`);
      if (width >= 640 && dockNow.width < 199) problems.push(`the dock is only ${dockNow.width}px wide`);
      if ((await dock.getAttribute('data-compact')) !== null || (await dock.getAttribute('data-lifted')) !== null) problems.push('the dock collapsed or lifted');
      for (const [name, selector] of [['the zones pill', '.island-bottom-left'], ['the zoom bar', '.island-bottom-right'], ['the minimap', '.board-minimap']] as const) {
        const other = window.locator(selector);
        if ((await other.count()) === 0 || !(await other.first().isVisible())) continue;
        const near = (await other.first().boundingBox())!;
        const apart = near.x + near.width <= dockNow.x + 0.5 || dockNow.x + dockNow.width <= near.x + 0.5 || near.y + near.height <= dockNow.y + 0.5 || dockNow.y + dockNow.height <= near.y + 0.5;
        if (!apart) problems.push(`the dock overlaps ${name}: dock ${JSON.stringify(dockNow)}, ${name} ${JSON.stringify(near)}`);
      }
      return problems.join('; ') || 'apart';
    };
    await expect.poll(overlaps).toBe('apart');
    const dockBox = await box(dock);
    const heights = await dockItem(window).evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().height)));
    expect(new Set(heights).size).toBe(1);

    // It overflows and scrolls, and the newest pill, docked last, is in view.
    const scrolls = () => track.evaluate((element) => ({ left: element.scrollLeft, max: element.scrollWidth - element.clientWidth }));
    expect((await scrolls()).max).toBeGreaterThan(0);
    const inView = async (item: Locator) => {
      const [i, t] = [await box(item), await box(track)];
      return i.x >= t.x - 1 && i.x + i.width <= t.x + t.width + 1;
    };
    await expect.poll(() => inView(dockItem(window).last())).toBe(true);
    await expect(dock).toHaveAttribute('data-more', 'start');
    expect(await inView(dockItem(window).first())).toBe(false);

    // Wheel (vertical, as a mouse's), trackpad (horizontal) and shift-wheel all scroll it, and the dock itself stays put.
    await window.mouse.move(dockBox.x + dockBox.width / 2, dockBox.y + dockBox.height / 2);
    await window.mouse.wheel(0, -300);
    await expect.poll(async () => (await scrolls()).left).toBeLessThan((await scrolls()).max);
    const afterWheel = (await scrolls()).left;
    await window.mouse.wheel(-200, 0);
    await expect.poll(async () => (await scrolls()).left).toBeLessThan(afterWheel);
    const afterTrackpad = (await scrolls()).left;
    await window.keyboard.down('Shift');
    await window.mouse.wheel(0, -200);
    await window.keyboard.up('Shift');
    await expect.poll(async () => (await scrolls()).left).toBeLessThan(afterTrackpad);
    await expect(dock).toHaveAttribute('data-more', /^(end|both)$/);
    expect(await box(dock)).toEqual(dockBox);

    // Hovered, an item shows its name whole in a tooltip.
    const first = dockItem(window).first().getByRole('button', { name: /^Shell/ });
    await first.hover();
    await expect(window.getByRole('tooltip')).toContainText('Shell');

    // With no zones it is just the help button, not an empty pill.
    const emptyPill = await box(window.locator('.island-bottom-left'));
    expect(emptyPill.width).toBeLessThan(60);
    await expect(window.getByTestId('zone-jump-track')).toHaveCount(0);

    // The board window cannot be narrowed past the width the bottom bar fits in.
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getMinimumSize())).toEqual([640, 480]);

    // The zones pill mounts with the first zone, and grows wide with each one after it.
    await window.evaluate(async () => {
      const { zones } = globalThis.window.agentBoard;
      for (let index = 0; index < 10; index++) {
        await zones.addUnbound({ name: `A zone with a rather long name ${index + 1}`, x: (index % 4) * 320, y: Math.floor(index / 4) * 220, width: 300, height: 200 });
      }
    });
    await expect(window.locator('.island-bottom-left')).toBeVisible();
    // At every width down to the narrowest window (640px) the dock stays on its row, at least 200px wide, clear of the zones pill and
    // the zoom bar; the zones pill takes at most a third of the bar and 340px, gives way to the dock's 200px, and both scroll.
    const zones = window.locator('.island-bottom-left');
    const zoneTrack = window.getByTestId('zone-jump-track');
    const row = (await box(dock)).y;
    for (const width of [1400, 900, 640, 1400]) {
      await window.setViewportSize({ width, height: 700 });
      await expect.poll(overlaps, { message: `${width}px wide` }).toBe('apart');
      expect((await box(dock)).y, `${width}px wide: the dock stays on its row`).toBe(row);
      expect((await box(zones)).width, `${width}px wide: the zones pill is capped`).toBeLessThanOrEqual(Math.min(width * 0.32, 340) + 1);
      expect((await box(zones)).width, `${width}px wide: the zones pill keeps its room`).toBeGreaterThanOrEqual(117);
      await expect(dockItem(window)).toHaveCount(15);
    }
    await window.setViewportSize({ width: 900, height: 700 });
    await expect.poll(overlaps).toBe('apart');

    // The zones pill scrolls on its own, with the same wheel and fade, and the zone jumped to scrolls into view.
    const zoneScrolls = () => zoneTrack.evaluate((element) => ({ left: element.scrollLeft, max: element.scrollWidth - element.clientWidth }));
    expect((await zoneScrolls()).max).toBeGreaterThan(0);
    await expect(zones).toHaveAttribute('data-more', 'end');
    const zoneBox = await box(zones);
    await window.mouse.move(zoneBox.x + 40, zoneBox.y + zoneBox.height / 2);
    await window.mouse.wheel(0, 200);
    await expect.poll(async () => (await zoneScrolls()).left).toBeGreaterThan(0);
    await expect(zones).toHaveAttribute('data-more', /^(start|both)$/);
    await window.mouse.wheel(0, 5000);
    await expect(zones).toHaveAttribute('data-more', 'start');

    // The current zone (the one last jumped to) is kept in view without Playwright scrolling: jump to the last in the pill (the oldest zone: they run newest first) at 1400px, scroll the
    // pills back to the start, then narrow the window, and it comes back into view.
    const current = zones.locator('[aria-current="true"]');
    const inTrack = async (zone: Locator) => {
      const [z, t] = [await box(zone), await box(zoneTrack)];
      // In view: as much of it shows as the track can hold (a long name is wider than the narrowest pill).
      const shown = Math.min(z.x + z.width, t.x + t.width) - Math.max(z.x, t.x);
      return shown >= Math.min(z.width, t.width) - 2;
    };
    await window.setViewportSize({ width: 1400, height: 700 });
    const lastZone = zones.getByRole('button', { name: /rather long name 1$/ });
    await lastZone.scrollIntoViewIfNeeded();
    await lastZone.click();
    await expect(current).toHaveText(/name 1$/);
    await zoneTrack.evaluate((element) => void (element.scrollLeft = 0));
    await expect.poll(() => inTrack(current)).toBe(false);
    await window.setViewportSize({ width: 640, height: 700 });
    await expect.poll(() => inTrack(current), { message: 'the current zone scrolls back into view as the pill narrows' }).toBe(true);
    await expect.poll(overlaps).toBe('apart');

    // A change on the board (a note made, which rebuilds the zones) leaves the pill where it was scrolled to.
    await zoneTrack.evaluate((element) => void (element.scrollLeft = 0));
    await window.evaluate(() => globalThis.window.agentBoard.items.create({ kind: 'sticky', zoneId: null, x: 40, y: 40, width: 160, height: 120, data: { text: 'note', color: '#fff3a3' } }));
    await expect(window.getByTestId('sticky')).toHaveCount(1);
    expect((await zoneScrolls()).left).toBe(0);

    // Zooming leaves the pill where it was scrolled to, though the zoom island beside it changes width from 100% to two digits.
    const zoomLevel = window.getByRole('button', { name: /^Fit view/ });
    // One step of zoom from about 100% crosses between three digits and two.
    const threeDigits = /^\d{3}%$/.test((await zoomLevel.textContent()) ?? '');
    await window.getByRole('button', { name: threeDigits ? 'Zoom out' : 'Zoom in' }).click();
    await expect(zoomLevel).toHaveText(threeDigits ? /^\d\d%$/ : /^\d{3}%$/);
    await viewSettled(window);
    expect((await zoneScrolls()).left).toBe(0);

    // A ⌘K jump makes its zone current too, and scrolls it into view.
    await zoneTrack.evaluate((element) => void (element.scrollLeft = 0));
    await expect.poll(() => inTrack(zones.getByRole('button', { name: /rather long name 7$/ }))).toBe(false);
    await window.keyboard.press(windowKey('k'));
    await window.keyboard.type('name 7');
    await window.keyboard.press('Enter');
    await expect(current).toHaveText(/name 7$/);
    await expect.poll(() => inTrack(current)).toBe(true);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('× is the session window header last button and takes it back to its tile, selected and focused; Minimise and Pop out are in ⋯', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    const head = sessionWindow(window).locator('.session-window-head');
    const back = head.getByTestId('back-to-tile');
    await expect(back).toHaveAccessibleName('Back to its tile');
    await expect(back.locator('svg')).toHaveClass(/lucide-x/);
    // Last in the header, and the only way out drawn there: Minimise and Pop out are rows of ⋯.
    await expect(head.locator('button').last()).toHaveAttribute('data-testid', 'back-to-tile');
    for (const name of [/^Minimise/, /^Pop out/]) await expect(head.getByRole('button', { name })).toHaveCount(0);

    // Opened from its tile, × closes it back to that tile.
    await back.click();
    await expect(sessionWindow(window)).toHaveCount(0);
    const first = (await window.locator('.react-flow__node.selected').getByTestId('shell-tile').getAttribute('data-shell-id'))!;

    // A window shown from the dock while another tile is selected: × leaves its own tile the one selected, focused.
    const board = await window.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await placeWithTool(window, 'New shell', { x: board.width - 160, y: board.height - 200 });
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    const second = (await sessionWindow(window).getAttribute('data-shell-id'))!;
    await minimiseWindow(window);
    await window.locator(`[data-testid="shell-tile"][data-shell-id="${first}"]`).click();
    const selected = window.locator('.react-flow__node.selected');
    await expect(selected.getByTestId('shell-tile')).toHaveAttribute('data-shell-id', first);
    await window.getByTestId('dock-item').and(window.locator(`[data-shell-id="${second}"]`)).locator('.session-dock-open').click();
    await expect(sessionWindow(window)).toBeVisible();
    await sessionWindow(window).getByTestId('back-to-tile').click();
    await expect(sessionWindow(window)).toHaveCount(0);
    await expect(selected).toHaveCount(1);
    await expect(selected.getByTestId('shell-tile')).toHaveAttribute('data-shell-id', second);
    await expect(selected).toBeFocused();
    // No tile has the way out.
    await expect(window.getByTestId('back-to-tile')).toHaveCount(0);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
  }
});
