import { expect } from '@playwright/test';
import { agents, launch, MASTER_KEY, minimiseWindow, sessionWindow, SHELL_ENV, tile, TURN_MS, windowKey } from './agent-helpers.ts';
import { scratch } from './scratch.ts';
import { removeDataDir, tempDataDir, test } from './launch.ts';
import { openSettings, settingsSection } from './settings-helpers.ts';

// Which parts of the board show: Settings › Board › What shows and the View popover's levels, one saved choice.

test('Settings and the View popover turn the same parts off; the eye stays, a mix comes back, and a restart keeps it', async () => {
  const dataDir = tempDataDir();
  let { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    const help = () => window.getByRole('group', { name: 'Zones' }).getByRole('button', { name: /Keyboard shortcuts|Help/ });
    const sticky = () => window.getByRole('toolbar', { name: 'Create' }).getByRole('button', { name: 'Sticky note' });
    const minimap = () => window.locator('.board-minimap');
    const level = (name: string) => window.getByRole('dialog', { name: 'View', exact: true }).getByRole('button', { name });
    await expect(minimap()).toHaveCount(1);

    const settings = await openSettings(window, 'board.shows');
    const shows = settingsSection(settings, 'What shows');
    await shows.getByRole('switch', { name: 'Minimap' }).uncheck();
    await expect(minimap()).toHaveCount(0);

    // Calm puts the rest away but the eye, New agent and Shell, and Settings follows.
    await window.getByRole('button', { name: 'View', exact: true }).click();
    await level('Calm').click();
    await expect(level('Calm')).toHaveAttribute('aria-pressed', 'true');
    await expect(sticky()).toHaveCount(0);
    await expect(window.getByRole('button', { name: 'Zoom In' })).toHaveCount(0);
    await expect(window.getByRole('button', { name: 'New agent' }).first()).toBeVisible();
    await expect(shows.getByRole('switch', { name: 'Drawing tools' })).not.toBeChecked();

    // S still opens the shape picker, with no Shape button to open it under.
    await window.keyboard.press('Escape');
    await window.keyboard.press('s');
    await expect(window.getByRole('dialog', { name: 'Shapes' })).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(window.getByRole('dialog', { name: 'Shapes' })).toHaveCount(0);

    // A part changed at a level leaves the mix alone: it comes back as it was, the minimap off, the rest on.
    await shows.getByRole('switch', { name: 'Help button' }).check();
    await window.getByRole('button', { name: 'View', exact: true }).click();
    await expect(level('Your mix')).toHaveAttribute('aria-pressed', 'false');
    await level('Your mix').click();
    await expect(sticky()).toBeVisible();
    await expect(help()).toBeVisible();
    await expect(minimap()).toHaveCount(0);
    await settings.close();

    await app.close();
    ({ app, window } = await launch(dataDir, SHELL_ENV));
    await expect(sticky()).toBeVisible();
    await expect(minimap()).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('⌘. leaves the board and one button, changes no switch, and brings back what was there', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    const hide = process.platform === 'darwin' ? 'Meta+.' : 'Control+Shift+Period';
    const create = window.getByRole('toolbar', { name: 'Create' });
    const back = window.getByRole('button', { name: 'Bring the controls back' });
    const eye = window.getByRole('button', { name: 'View', exact: true });
    await expect(create).toBeVisible();

    await window.keyboard.press(hide);
    await expect(back).toBeVisible();
    await expect(create).toBeHidden();
    await expect(eye).toBeHidden();
    await expect(window.locator('.board-minimap')).toBeHidden();
    await expect(window.getByTestId('master-button')).toHaveCount(0);
    await expect(window.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);

    await window.keyboard.press(hide);
    await expect(create).toBeVisible();
    await expect(back).toHaveCount(0);

    // The eye menu's third level is the same, and the button left brings the rest back.
    await eye.click();
    const view = window.getByRole('dialog', { name: 'View', exact: true });
    await view.getByRole('button', { name: 'Hidden' }).click();
    await expect(view).toBeHidden();
    await expect(create).toBeHidden();
    await back.click();
    await expect(create).toBeVisible();
    await eye.click();
    await expect(view.getByRole('button', { name: 'Your mix' })).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('a right-click on a part hides it, and Undo puts it back', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    const minimap = window.locator('.board-minimap');
    await minimap.click({ button: 'right' });
    await window.getByRole('menuitem', { name: 'Hide minimap' }).click();
    await expect(minimap).toHaveCount(0);
    await expect(window.getByText('Minimap hidden. The eye menu brings it back.')).toBeVisible();
    await window.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(minimap).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('the Captain turned off keeps running as an ordinary agent’s tile, and ⌘⇧M only offers to turn it on', async () => {
  test.setTimeout(4 * TURN_MS);
  const { env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  // Without the repeat, the fake flags only on its first prompt, which is the Captain's own.
  const { app, window } = await launch(dataDir, { ...env, FAKE_HARNESS_REPEAT: '1' });
  try {
    const button = window.getByTestId('master-button');
    const panel = window.getByTestId('master-panel');
    const badge = window.getByTestId('master-badge');
    const captain = async () => (await agents(window)).find((agent) => agent.master);
    await button.click();
    await panel.getByTestId('master-start').click();
    await expect(badge).toHaveCount(1);
    const before = await captain();

    // The panel's chat has a View button of its own.
    await window.getByRole('group', { name: 'Zoom' }).getByRole('button', { name: 'View', exact: true }).click();
    const view = window.getByRole('dialog', { name: 'View', exact: true });
    await view.getByRole('switch', { name: 'Captain' }).uncheck();
    await expect(button).toHaveCount(0);
    await expect(panel).toHaveCount(0);
    await expect(badge).toHaveCount(0);
    await expect(tile(window)).toHaveCount(1);
    // A level leaves it off.
    await view.getByRole('button', { name: 'Everything' }).click();
    await expect(button).toHaveCount(0);
    await window.keyboard.press('Escape');
    await expect(view).toBeHidden();
    // The same session, never stopped.
    expect(await captain()).toMatchObject({ sessionId: before!.sessionId, endedAt: null });

    // ⌘K finds it, and what it asks for is in Needs you, whose row opens its session, as any agent's.
    await expect.poll(async () => (await captain())!.state, { timeout: TURN_MS }).toMatch(/idle|waiting/);
    await window.evaluate((id) => globalThis.window.agentBoard.sessions.write(id, 'Flag: Which PR goes first?\r'), before!.sessionId);
    await expect(window.getByTestId('inbox-count')).toHaveAttribute('data-count', '1', { timeout: TURN_MS });
    await window.keyboard.press(windowKey('k'));
    const spotlight = window.getByTestId('spotlight');
    await spotlight.getByRole('combobox').fill(before!.name);
    await expect(spotlight.getByTestId('spotlight-row').first()).toContainText(before!.name);
    await window.keyboard.press('Escape');
    await expect(spotlight).toBeHidden();
    await window.getByTestId('inbox-count').click();
    const row = window.getByTestId('inbox-item').and(window.locator(`[data-session-id="${before!.sessionId}"]`));
    await expect(row).toContainText('Which PR goes first?');
    await row.getByRole('button', { name: `Open ${before!.name}` }).click();
    await expect(sessionWindow(window)).toHaveAttribute('data-session-id', before!.sessionId);
    await minimiseWindow(window);
    await expect(sessionWindow(window)).toBeHidden();

    await window.keyboard.press(MASTER_KEY);
    await expect(window.getByText('The Captain is off')).toBeVisible();
    await expect(panel).toHaveCount(0);
    await window.getByRole('button', { name: 'Turn on', exact: true }).click();
    await expect(badge).toHaveCount(1);
    await expect(button).toBeVisible();
    await expect(panel.getByTestId('chat-user').first()).toContainText('You are the Captain');
    expect((await captain())!.sessionId).toBe(before!.sessionId);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
