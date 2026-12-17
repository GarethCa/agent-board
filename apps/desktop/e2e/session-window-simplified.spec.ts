import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { agents, launch, screen, sessionWindow, setClickOpens, spawnAgent, tile } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { openSettings, settingsSection } from './settings-helpers.ts';
import { scratch } from './scratch.ts';

// An agent's window under the Simplified design: its view's one header, holding its zone, name and status, the Chat |
// Timeline | Terminal switch, ⋯, and the window's icon buttons (Minimise, Maximise and Close).

/** ⌥⌘T, or Ctrl+Shift+Alt+T off macOS. */
const terminalKey = process.platform === 'darwin' ? 'Meta+Alt+t' : 'Control+Shift+Alt+t';

const header = (window: Page) => sessionWindow(window).locator('.session-window-head');
const view = (window: Page) => header(window).getByRole('group', { name: 'View' });
/** Picks View › Show Technical Details in the menu bar. */
const toggleTechnicalDetails = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) => {
    const view = Menu.getApplicationMenu()!.items.find((item) => item.label === 'View')!;
    view.submenu!.items.find((entry) => entry.label === 'Show Technical Details')!.click();
  });
const picked = (window: Page, name: 'Chat' | 'Timeline' | 'Terminal') => expect(view(window).getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');

test("an agent's window opens on its chat, and the header's switch and ⌥⌘T reach its live terminal and back", async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env, [], { design: 'simplified' });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await tile(window).dblclick();
    const chat = sessionWindow(window).getByTestId('chat-view');

    // One header: the zone, the name and its status, the switch, ⋯ and the window's icon buttons; Pop out and Delete
    // are in ⋯.
    await expect(header(window).getByTestId('session-window-zone')).toHaveText('monorepo');
    await expect(header(window).getByTestId('status-mark')).toBeVisible();
    await expect(header(window).getByRole('button', { name: 'More', exact: true })).toBeVisible();
    for (const shown of ['Minimise session window', 'Restore session window', 'Close session window']) {
      await expect(header(window).getByRole('button', { name: shown })).toBeVisible();
    }
    for (const gone of ['Pop out session window', /^Delete/]) {
      await expect(header(window).getByRole('button', { name: gone })).toHaveCount(0);
    }
    // The switch is the header's alone: the pane's strip has none.
    await expect(sessionWindow(window).getByRole('group', { name: 'View' })).toHaveCount(1);

    // It opens on the chat, read from its transcript.
    await picked(window, 'Chat');
    await expect(chat.getByTestId('chat-assistant')).toHaveText(['Which database should I use, Postgres or SQLite?']);
    await expect(chat).toHaveAttribute('data-style', 'column');

    // Terminal: the harness's own screen, live, in the chat's place, with the keyboard.
    await view(window).getByRole('button', { name: 'Terminal' }).click();
    await picked(window, 'Terminal');
    await expect(chat).toBeHidden();
    await expect(screen(window)).toContainText('Which database should I use');
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    await expect(sessionWindow(window).locator('.xterm-helper-textarea')).toBeFocused();

    // ⌥⌘T from the terminal goes back to the chat, and again to the terminal.
    await window.keyboard.press(terminalKey);
    await picked(window, 'Chat');
    await expect(chat).toBeVisible();
    await window.keyboard.press(terminalKey);
    await picked(window, 'Terminal');
    await expect(screen(window)).toBeVisible();

    // Timeline: the same conversation drawn as its rail, the reply on it; ⌥⌘T goes to the terminal and back to it.
    await view(window).getByRole('button', { name: 'Timeline' }).click();
    await picked(window, 'Timeline');
    await expect(chat).toHaveAttribute('data-style', 'rail');
    await expect(chat.getByTestId('timeline-turn').getByTestId('chat-assistant')).toHaveText(['Which database should I use, Postgres or SQLite?']);
    await expect(chat.getByTestId('timeline-turn').getByTestId('timeline-time').first()).toBeVisible();
    await window.keyboard.press(terminalKey);
    await picked(window, 'Terminal');
    await window.keyboard.press(terminalKey);
    await picked(window, 'Timeline');

    // ⋯ is the agent's menu, with Pop out, and Stop session above Delete; Close closes the window and the agent keeps running.
    await header(window).getByRole('button', { name: 'More', exact: true }).click();
    const menu = window.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: 'Pop out', exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: /^Stop session/ })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: /^Delete agent/ })).toBeVisible();
    await window.keyboard.press('Escape');
    await header(window).getByRole('button', { name: 'Close session window' }).click();
    await expect(sessionWindow(window)).toBeHidden();

    // Opened again, it shows the view it was left on.
    await tile(window).dblclick();
    await picked(window, 'Timeline');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with Agent windows open on Terminal, a window with no view picked opens on the terminal', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env, [], { design: 'simplified' });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');

    const settings = await openSettings(window, 'agents.chat');
    // Its fieldset and its switch share the name: the switch's Terminal is the section's only one.
    const terminal = settingsSection(settings, 'Chat').getByRole('button', { name: 'Terminal', exact: true });
    await terminal.click();
    await expect(terminal).toHaveAttribute('aria-pressed', 'true');
    await settings.close();

    await tile(window).dblclick();
    await picked(window, 'Terminal');
    await expect(screen(window)).toContainText('Which database should I use');
    await expect(sessionWindow(window).getByTestId('chat-view')).toBeHidden();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with the conversation shown in Terminal style, a window opens on its Timeline, and ⌥⌘T comes back to it from the terminal', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env, [], { design: 'simplified' });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');

    const settings = await openSettings(window, 'agents.chat');
    const terminalStyle = settingsSection(settings, 'Chat').getByRole('group', { name: 'Show the conversation as' }).getByRole('button', { name: 'Terminal style' });
    await terminalStyle.click();
    await expect(terminalStyle).toHaveAttribute('aria-pressed', 'true');
    await settings.close();

    await tile(window).dblclick();
    await picked(window, 'Timeline');
    const chat = sessionWindow(window).getByTestId('chat-view');
    await expect(chat).toHaveAttribute('data-style', 'rail');
    await expect(chat.getByTestId('chat-assistant')).toHaveText(['Which database should I use, Postgres or SQLite?']);

    // To the terminal and back, to the Timeline it opened on.
    await window.keyboard.press(terminalKey);
    await picked(window, 'Terminal');
    await window.keyboard.press(terminalKey);
    await picked(window, 'Timeline');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the header's one action stops a step with ⌘. and wakes a paused agent, and ⋯'s Stop session ends it, keeping its tile, with Wake in ⋯", async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  // Slow turns, so there is time to stop one; and no idle_prompt, which would move an idle agent on to waiting.
  const { app, window } = await launch(dataDir, { ...env, FAKE_HARNESS_STEP_DELAY_MS: '800', FAKE_HARNESS_IDLE_NOTIFY_MS: '600000' }, [], { design: 'simplified' });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Run the tests');
    await tile(window).dblclick();
    await view(window).getByRole('button', { name: 'Terminal' }).click();
    const more = header(window).getByRole('button', { name: 'More', exact: true });
    const menu = window.getByRole('menu');

    // Working: Stop, and ⌘. pressed in the window (Playwright's press, which macOS's own cancel never sees) stops the step;
    // the agent waits at its prompt.
    // The fake echoes the prompt once its turn is under way; a stop before that would reach it at its prompt and be lost.
    await expect(screen(window)).toContainText('> Run the tests');
    // Under way, not still starting, whose stop would be lost too.
    await expect.poll(async () => (await agents(window))[0]!.state).toMatch(/^(running|thinking)$/);
    await expect(header(window).getByRole('button', { name: 'Stop' })).toBeVisible();
    await window.keyboard.press(process.platform === 'darwin' ? 'Meta+Period' : 'Control+Shift+Period');
    await expect(screen(window)).toContainText('Interrupted');
    await expect(tile(window)).toHaveAttribute('data-state', 'idle');
    await expect(header(window).getByRole('button', { name: 'Stop' })).toHaveCount(0);
    await expect(screen(window)).not.toContainText('All tests pass.');

    // At its prompt, its turn over, the header's action is Pause; paused, it is Wake, which wakes it.
    await header(window).getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(tile(window)).toHaveAttribute('data-state', 'hibernated');
    const wake = header(window).getByRole('button', { name: 'Wake' });
    await wake.click();
    await expect(wake).toHaveCount(0);
    // Back at its prompt, live again.
    await expect(tile(window)).toHaveAttribute('data-state', 'idle');

    // Stop session asks first, then ends it: its tile stays, ended, and ⋯ offers Wake in Stop session's place.
    await more.click();
    await menu.getByRole('menuitem', { name: /^Stop session/ }).click();
    await expect(menu).toBeHidden();
    const confirm = window.getByRole('alertdialog', { name: 'Stop agent?' });
    await confirm.getByRole('button', { name: 'Stop agent' }).click();
    await expect(confirm).toBeHidden();
    await expect(tile(window)).toHaveAttribute('data-state', 'done');
    await expect(tile(window)).toHaveCount(1);
    // Its SessionEnd hook shows it done before its process has exited; Wake is offered once it has (`endedAt`).
    // The window's exit banner is the sign this window has heard so, which the daemon's own list can be ahead of.
    await expect(sessionWindow(window).getByTestId('agent-exit-banner')).toBeVisible();
    await more.click();
    await expect(menu.getByRole('menuitem', { name: /^Wake/ }).first()).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: /^Stop session/ })).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the header's thin rule shows only with work to set apart: none while the agent asks, a merge gate hidden as a technical detail not counting", async () => {
  const { dir, repo, env } = scratch('permission');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env, [], { design: 'simplified' });
  const rule = header(window).locator('.ui-island-separator');
  const runGate = header(window).getByTestId('header-run-gate');
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Clean up');
    await tile(window).dblclick();
    await view(window).getByRole('button', { name: 'Terminal' }).click();

    // Asking, it has no Stop, Pause or Wake, and its zone no gate: nothing to set apart.
    await expect(tile(window)).toHaveAttribute('data-state', 'needs-permission');
    await expect(header(window).getByRole('button', { name: /^(Stop|Pause|Wake)$/ })).toHaveCount(0);
    await expect(rule).toHaveCount(1);
    await expect(rule).toBeHidden();

    // A gate is drawn but hidden here, so still no rule; with technical details shown, it and the rule show.
    const [agent] = await agents(window);
    await window.evaluate((id) => globalThis.window.agentBoard.zones.configure(id, { gateCommand: 'true' }), agent!.zoneId!);
    // A window reads its zone's gate as it opens.
    await header(window).getByRole('button', { name: 'Close session window' }).click();
    await expect(sessionWindow(window)).toHaveCount(0);
    await tile(window).dblclick();
    await expect(runGate).toHaveCount(1);
    await expect(runGate).toBeHidden();
    await expect(rule).toBeHidden();
    await toggleTechnicalDetails(app);
    await expect(runGate).toBeVisible();
    await expect(rule).toBeVisible();

    // Run, and the window narrow, its result folds to an icon: still named, still the way to its tab, and still work.
    await runGate.click();
    const badge = header(window).getByTestId('header-gate');
    await expect(badge).toHaveAttribute('data-status', 'passed');
    const wide = window.viewportSize() ?? (await window.evaluate(() => ({ width: innerWidth, height: innerHeight })));
    await window.setViewportSize({ width: 660, height: wide.height });
    await expect(badge).toBeVisible();
    await expect(badge.locator('svg')).toBeVisible();
    await expect(badge).toHaveAccessibleName(/gate/);
    await expect(rule).toBeVisible();
    const gateTab = sessionWindow(window).getByRole('tab', { name: 'Gate' });
    await sessionWindow(window).getByRole('button', { name: 'Close Gate' }).click();
    await expect(gateTab).toHaveCount(0);
    await badge.click();
    await expect(gateTab).toHaveAttribute('aria-selected', 'true');
    await sessionWindow(window).getByRole('button', { name: 'Close Gate' }).click();
    await window.setViewportSize(wide);

    await toggleTechnicalDetails(app);
    await expect(runGate).toBeHidden();
    await expect(rule).toBeHidden();

    // Answered and at its prompt, its Pause is work: the rule shows.
    await sessionWindow(window).getByRole('button', { name: 'Show prompt' }).click();
    await expect(sessionWindow(window).locator('.xterm-helper-textarea')).toBeFocused();
    await window.keyboard.type('y');
    await window.keyboard.press('Enter');
    const pause = header(window).getByRole('button', { name: 'Pause', exact: true });
    await expect(pause).toBeVisible();
    await expect(rule).toBeVisible();

    // At 1,000 px a gate that shows folds the words to icons; one that is hidden leaves them.
    await window.setViewportSize({ width: 1048, height: wide.height });
    const word = () => pause.locator('.agent-popup-work-word').evaluate((el) => el.getBoundingClientRect().width);
    await expect.poll(word).toBeGreaterThan(10);
    await toggleTechnicalDetails(app);
    await expect.poll(word).toBeLessThanOrEqual(1);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the header shows a long name, keeps its buttons in view, and Tab reaches each, ⌘. stopping the step", async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, FAKE_HARNESS_STEP_DELAY_MS: '800', FAKE_HARNESS_IDLE_NOTIFY_MS: '600000' }, [], { design: 'simplified' });
  const longName = 'Migrate the billing service to the new payments provider and retire the old webhook handlers';
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Run the tests', { name: longName });
    await tile(window).dblclick();
    await view(window).getByRole('button', { name: 'Terminal' }).click();

    // The name, and every button with the pointer away: none of them waits on a hover.
    await window.mouse.move(2, 2);
    await expect(sessionWindow(window).getByRole('heading')).toHaveText(longName);
    for (const name of ['More', 'Minimise session window', 'Close session window']) {
      await expect(header(window).getByRole('button', { name, exact: true })).toBeVisible();
    }

    // ⌘. stops the step.
    await expect(header(window).getByRole('button', { name: 'Stop' })).toHaveCount(1);
    await expect.poll(async () => (await agents(window))[0]!.state).toMatch(/^(running|thinking)$/);
    await window.keyboard.press(process.platform === 'darwin' ? 'Meta+Period' : 'Control+Shift+Period');
    await expect(screen(window)).toContainText('Interrupted');

    // From the zone, Tab reaches the switch, ⋯ and the window's buttons.
    await header(window).getByTestId('session-window-zone').focus();
    const reached = new Set<string>();
    for (let step = 0; step < 20 && !reached.has('Close session window'); step++) {
      await window.keyboard.press('Tab');
      reached.add((await header(window).locator(':focus').getAttribute('aria-label')) ?? (await header(window).locator(':focus').innerText()));
    }
    expect([...reached]).toEqual(expect.arrayContaining(['Chat', 'Timeline', 'Terminal', 'More', 'Minimise session window', 'Close session window']));
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("under Maximised session window a window opens filling the board, its frame's button restores and maximises it, and a restored one stays restored while it is open", async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env, [], { design: 'simplified' });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await tile(window).dblclick();
    const press = (name: 'Restore' | 'Maximise') => header(window).getByRole('button', { name: `${name} session window` }).click();
    const close = () => header(window).getByRole('button', { name: 'Close session window' }).click();

    // The default: a window opens at the size it was left. Restore it, and close it.
    await expect(sessionWindow(window)).toHaveAttribute('data-maximised', 'true');
    await press('Restore');
    await expect(sessionWindow(window)).toHaveAttribute('data-maximised', 'false');
    await close();
    await expect(sessionWindow(window)).toBeHidden();
    await tile(window).dblclick();
    await expect(sessionWindow(window)).toHaveAttribute('data-maximised', 'false');
    await close();

    // Maximised: it opens full again, and Restore sticks while it stays open.
    await setClickOpens(window, 'Maximised session window');
    await tile(window).dblclick();
    await expect(sessionWindow(window)).toHaveAttribute('data-maximised', 'true');
    await press('Restore');
    await expect(sessionWindow(window)).toHaveAttribute('data-maximised', 'false');
    await press('Maximise');
    await expect(sessionWindow(window)).toHaveAttribute('data-maximised', 'true');
    await press('Restore');
    await window.waitForTimeout(500);
    await expect(sessionWindow(window)).toHaveAttribute('data-maximised', 'false');
    await close();
    await tile(window).dblclick();
    await expect(sessionWindow(window)).toHaveAttribute('data-maximised', 'true');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
