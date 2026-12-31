import { expect, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { createTempKeychain } from '@agent-board/tracker/testing';
import { launch, spawnAgent, windowKey } from './agent-helpers.ts';
import { fakeNtfy, TO_THIS_MAC } from './fake-ntfy.ts';
import { browseForZone, connectedDaemonPid, pickFolderNext, test, tempDataDir, removeDataDir } from './launch.ts';
import { scratch } from './scratch.ts';
import { isSettingsWindow, openSettings, settingsSection } from './settings-helpers.ts';
import { SETTINGS_CONTROLS, SETTINGS_GROUPS, sectionOf, type SettingsControl } from '../src/renderer/src/chrome/settings-ia.ts';

// The Settings window: its own OS window beside the board, with a sidebar of eight groups, opened by the board menu's
// Settings… row, the gear, and on macOS the app menu's Settings… (⌘,). It reopens on the pane it last showed.

test('Settings… opens the Settings window on General, and it reopens on the pane it last showed', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, {});
  try {
    // The board menu's Settings… row, which closes the menu.
    await window.getByRole('button', { name: 'Board menu' }).click();
    const menu = window.getByRole('dialog', { name: 'Board menu' });
    const [settings] = await Promise.all([window.context().waitForEvent('page'), menu.getByRole('button', { name: /^Settings…/ }).click()]);
    await expect(menu).toBeHidden();
    const sidebar = settings.getByRole('navigation', { name: 'Settings' });
    await expect(sidebar).toBeVisible();
    await expect(settings).toHaveTitle('Settings');
    await expect(settings.getByRole('main', { name: 'General' })).toBeVisible();
    // Eight groups, General open on its sections and the rest closed.
    const groups = sidebar.locator('.settings-group-head');
    await expect(groups).toHaveText(SETTINGS_GROUPS.map((group, index) => (index === 0 ? group.name : `${group.name}${group.sections.length}`)));
    await expect(sidebar.getByRole('button', { name: 'General' })).toHaveAttribute('aria-expanded', 'true');

    // A closed group opens to its sections and shows its page; a section in it shows that page at the section.
    await sidebar.getByRole('button', { name: /^Usage/ }).click();
    await expect(settings.getByRole('main', { name: 'Usage' })).toBeVisible();
    await sidebar.getByRole('list', { name: 'Usage' }).getByRole('button', { name: 'Plan usage' }).click();
    await expect(sidebar.getByRole('button', { name: 'Plan usage' })).toHaveAttribute('aria-current', 'page');
    await expect(settingsSection(settings, 'Plan usage')).toBeInViewport();
    // An open group closes again, keeping its page.
    await sidebar.getByRole('button', { name: 'General' }).click();
    await expect(sidebar.getByRole('button', { name: /^General/ })).toHaveAttribute('aria-expanded', 'false');
    await expect(sidebar.getByRole('list', { name: 'General' })).toBeHidden();

    // Closed, and opened again: on Usage › Plan usage, where it was.
    await settings.close();
    await expect.poll(() => window.context().pages().filter(isSettingsWindow).length).toBe(0);
    const [again] = await Promise.all([
      window.context().waitForEvent('page'),
      process.platform === 'darwin'
        ? // The click is what the menu bar does when ⌘, is pressed: a synthetic key event doesn't reach the native menu.
          app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items[0]!.submenu!.items.find((item) => item.label === 'Settings…')!.click())
        : window.getByRole('button', { name: 'Settings', exact: true }).click(),
    ]);
    await expect(again.getByRole('main', { name: 'Usage' })).toBeVisible();
    await expect(again.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Plan usage' })).toHaveAttribute('aria-current', 'page');

    // Asked again while open, it comes forward on the pane asked for, and no second window opens.
    await openSettings(window, 'advanced.webTabs');
    await expect(settingsSection(again, 'Web tabs')).toBeInViewport();
    expect(window.context().pages().filter(isSettingsWindow)).toHaveLength(1);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('every control is in the section its home names, and a change in the window reaches the board at once', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, {});
  try {
    const settings = await openSettings(window);
    // In the section's box, never its heading, which can read the same as a control's label.
    // A list has no label of its own there: it is known by a row or a button of its, or what it says with nothing in it, as
    // the flow boards of a new data folder.
    const listed: Record<string, string> = { flowBoards: 'No flow board yet', tellMeWhen: 'Finished work', channels: 'Add a channel', prefabs: 'New prefab' };
    const words = (control: SettingsControl) => listed[control.id] ?? control.label;
    const drawn = (control: SettingsControl) => settingsSection(settings, sectionOf(control.home)!.name).locator('.settings-box').getByText(words(control)).first();
    /** The banners' own switch shows once their set-up is open. */
    const reveal = async (control: SettingsControl) => {
      if (control.id === 'notifyInFront') await settings.getByRole('button', { name: 'Set up macOS banners' }).click();
    };
    for (const group of SETTINGS_GROUPS) {
      await openSettings(window, group.id);
      for (const control of SETTINGS_CONTROLS.filter((each) => each.home.startsWith(`${group.id}.`))) {
        await reveal(control);
        await expect(drawn(control), `${control.id} in ${control.home}`).toBeVisible();
      }
    }

    // Each name the alert switches went by lands on what does it now.
    const search = settings.getByRole('searchbox', { name: 'Search settings' });
    for (const old of ['OS notifications', 'Banners when an agent is done']) {
      await search.fill(old);
      await expect(settingsSection(settings, 'Alerts › Tell me when').getByRole('button', { name: /^Finished work/ })).toBeVisible();
    }
    // The switch in the banners' set-up shows without its button, and the focus stays.
    await search.fill('in front');
    await expect(settings.getByRole('switch', { name: 'Also while agent-board is in front' })).toBeVisible();
    await expect(search).toBeFocused();
    await search.fill('');

    // Show connections None in the window: the board's View popover, which sets the same, says None at once.
    await openSettings(window, 'board.connections');
    await settingsSection(settings, 'Connections').getByRole('button', { name: 'None' }).click();
    await window.getByRole('button', { name: 'View', exact: true }).click();
    const view = window.getByRole('dialog', { name: 'View' });
    await expect(view.getByRole('group', { name: 'Connections' }).getByRole('button', { name: 'None' })).toHaveAttribute('aria-pressed', 'true');
    await window.keyboard.press('Escape');
    await expect(view).toBeHidden();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('Characters is Classic unless picked, and keeps a pick and its Motion in Settings', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, {});
  try {
    const settings = await openSettings(window, 'general.design');
    const section = settingsSection(settings, 'Design');
    await expect(section.getByRole('radio', { name: 'Classic' })).toBeChecked();
    await section.getByRole('radio', { name: 'Pebble' }).check();
    await expect(section.getByRole('radio', { name: 'Pebble' })).toBeChecked();
    await section.getByRole('radio', { name: 'Little lamp' }).check();
    await expect(section.getByRole('radio', { name: 'Little lamp' })).toBeChecked();
    await section.getByRole('radio', { name: 'Off' }).check();
    await expect(section.getByRole('radio', { name: 'Off' })).toBeChecked();
    await section.getByRole('group', { name: 'Motion' }).getByRole('button', { name: 'Still' }).click();
    await expect(section.getByRole('group', { name: 'Motion' }).getByRole('button', { name: 'Still' })).toHaveAttribute('aria-pressed', 'true');

    await settings.close();
    const reopened = settingsSection(await openSettings(window, 'general.design'), 'Design');
    await expect(reopened.getByRole('radio', { name: 'Off' })).toBeChecked();
    await expect(reopened.getByRole('group', { name: 'Motion' }).getByRole('button', { name: 'Still' })).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('searching settings filters the sidebar across groups, and ⌘K opens the window at a setting it finds', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, {});
  try {
    const settings = await openSettings(window, 'usage');
    const sidebar = settings.getByRole('navigation', { name: 'Settings' });
    const search = sidebar.getByRole('searchbox', { name: 'Search settings' });

    // A section's name finds it, in its group, and the page shows it whole under its place.
    await search.fill('appearance');
    await expect(settings.getByRole('heading', { level: 1 })).toHaveText('Search');
    await expect(sidebar.locator('.settings-group-head')).toHaveText(['General']);
    await expect(sidebar.getByRole('list', { name: 'General' }).getByRole('button')).toHaveText(['Appearance6']);
    const page = settings.getByRole('main', { name: 'Search' });
    await expect(page.getByRole('heading', { level: 2 })).toHaveText('6 results for “appearance”');
    await expect(page.getByRole('region', { name: 'General › Appearance' }).getByRole('group', { name: 'Mode' }).last()).toBeVisible();

    // Case and accents aside, the matches in the page are painted.
    await search.fill('PÀTH');
    await expect(sidebar.getByRole('list', { name: 'Advanced' }).getByRole('button')).toHaveText(['Programs2']);
    await expect.poll(() => settings.evaluate(() => CSS.highlights.get('settings-search')?.size ?? 0)).toBeGreaterThanOrEqual(4);

    // A control's other words find it across groups; nothing matching says so; Esc ends the search.
    await search.fill('spacing');
    await expect(sidebar.getByRole('list', { name: 'Board' }).getByRole('button')).toHaveText(['Tidying1']);
    await search.fill('zzzz');
    await expect(sidebar.getByText('No settings match.')).toBeVisible();
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await expect(settings.getByRole('main', { name: 'Usage' })).toBeVisible();

    // A section picked from the search opens in its group, and the search ends.
    await search.fill('appear');
    await sidebar.getByRole('button', { name: /^Appearance/ }).click();
    await expect(search).toHaveValue('');
    await expect(settings.getByRole('main', { name: 'General' })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: 'Appearance' })).toHaveAttribute('aria-current', 'page');
    await expect(settingsSection(settings, 'Appearance')).toBeInViewport();

    // ⌘K on the board lists settings too: Appearance, picked, brings the window forward at that section.
    await openSettings(window, 'advanced');
    await window.bringToFront();
    await window.keyboard.press(windowKey('k'));
    const switcher = window.getByRole('dialog', { name: 'Jump to a session, zone or setting' });
    await window.keyboard.type('appearance');
    const row = switcher.getByRole('option', { name: /Appearance/ });
    await expect(row).toContainText('Settings · General');
    await expect(row).toHaveAttribute('aria-selected', 'true');
    await window.keyboard.press('Enter');
    await expect(switcher).toHaveCount(0);
    await expect(settings.getByRole('main', { name: 'General' })).toBeVisible();
    await expect(settingsSection(settings, 'Appearance')).toBeInViewport();
    expect(window.context().pages().filter(isSettingsWindow)).toHaveLength(1);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('Esc closes the Settings window at once, but only leaves a text field being edited', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, {});
  // The key can close the window before Playwright hears back, which rejects it; that's only a failure if it stays open.
  const press = (page: Page) =>
    page.keyboard.press('Escape').catch((error: unknown) => {
      if (!page.isClosed()) throw error;
    });
  const closed = () => expect.poll(() => window.context().pages().filter(isSettingsWindow).length).toBe(0);
  try {
    // Opened and untouched: one Esc.
    let settings = await openSettings(window, 'usage');
    await press(settings);
    await closed();

    // After a click on a button in the page: still one Esc.
    settings = await openSettings(window, 'usage');
    await settings.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: /^General/ }).click();
    await press(settings);
    await closed();

    // After a click on a switch (an input that isn't text) or into the empty search field: still one Esc.
    settings = await openSettings(window, 'agents.links');
    const toggle = settings.getByRole('switch', { name: 'Clickable links from Claude' });
    await toggle.focus();
    await expect(toggle).toBeFocused();
    await press(settings);
    await closed();
    settings = await openSettings(window, 'agents.links');
    const search = settings.getByRole('searchbox', { name: 'Search settings' });
    await search.focus();
    await expect(search).toBeFocused();
    await press(settings);
    await closed();

    // In a path field with a half-typed path: the first Esc leaves the field and saves it, the second closes.
    settings = await openSettings(window, 'advanced.programs');
    const path = settings.getByLabel('Claude path');
    await path.fill('/usr/local/bin/claude-fake');
    await press(settings);
    expect(settings.isClosed()).toBe(false);
    await expect(path).not.toBeFocused();
    await expect(path).toHaveValue('/usr/local/bin/claude-fake');
    await press(settings);
    await closed();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('Restart in Advanced › Background service brings the daemon back, and its row and the board show the new one', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, {});
  try {
    const oldPid = await connectedDaemonPid(window);
    // Opened on another pane, then moved to this one while open: the reload must come back here, not to the first.
    await openSettings(window, 'alerts.events');
    const settings = await openSettings(window, 'advanced.service');
    const service = settingsSection(settings, 'Background service');
    const details = service.getByTestId('daemon-details');
    await expect(details).toContainText(`pid ${oldPid}`);

    // No session is live, so it restarts without asking.
    await service.getByRole('button', { name: 'Restart' }).click();

    // Settings reloads on the pane it showed, with the new daemon's pid; the board reloads onto it too.
    await expect(settingsSection(settings, 'Background service').getByTestId('daemon-details')).toContainText(/pid \d+/);
    await expect(settingsSection(settings, 'Background service').getByTestId('daemon-details')).not.toContainText(`pid ${oldPid}`);
    await expect(settings.getByRole('main', { name: 'Advanced' })).toBeVisible();
    await expect(window.getByTestId('daemon-status')).not.toHaveAttribute('data-pid', String(oldPid));
    expect(await connectedDaemonPid(window)).not.toBe(oldPid);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('Alerts adds an ntfy channel, says when it stops, opens it from the banner to be fixed, and removes it, all by keyboard', async () => {
  test.skip(process.platform !== 'darwin', 'A channel keeps its topic and token in a macOS keychain');
  const { dir, repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const keychain = createTempKeychain();
  const ntfy = await fakeNtfy();
  const { app, window } = await launch(dataDir, { ...env, ...TO_THIS_MAC, AGENT_BOARD_KEYCHAIN: keychain.path });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    const settings = await openSettings(window, 'alerts.channels');
    const channels = settingsSection(settings, 'Channels');
    const events = settingsSection(settings, 'Tell me when');
    const add = channels.getByRole('button', { name: 'Add a channel' });
    const form = settings.getByRole('form', { name: 'New ntfy channel' });
    const { keyboard } = settings;
    /** Presses Tab until `target` has the focus, so a control the keyboard can't reach fails. */
    const tabTo = async (target: ReturnType<Page['locator']>, key: 'Tab' | 'Shift+Tab' = 'Tab') => {
      for (let presses = 0; presses < 40; presses += 1) {
        if (await target.evaluate((element) => element === document.activeElement)) return;
        await keyboard.press(key);
      }
      await expect(target).toBeFocused();
    };
    const openForm = async () => {
      await tabTo(add);
      await keyboard.press('Enter');
      await expect(settings.getByRole('menuitem', { name: /^ntfy/ })).toBeFocused();
      await keyboard.press('Enter');
      await expect(form.getByLabel('Topic')).toBeFocused();
    };

    // The banners' set-up keeps their test, and Done leaves the page where it is.
    await channels.getByRole('button', { name: 'Set up macOS banners' }).focus();
    await keyboard.press('Enter');
    const banners = channels.getByRole('group', { name: 'Set up macOS banners' });
    await expect(banners.getByRole('button', { name: 'Done' })).toBeFocused();
    await channels.getByRole('button', { name: 'Test macOS banners' }).press('Enter');
    await expect(channels.getByRole('group', { name: 'macOS banners', exact: true })).toContainText('Test sent');
    await tabTo(banners.getByRole('button', { name: 'Done' }));
    const place = () => settings.getByRole('main').evaluate((page) => ({ top: page.scrollTop, most: page.scrollHeight - page.clientHeight }));
    const { top } = await place();
    await keyboard.press('Enter');
    await expect(channels.getByRole('button', { name: 'Set up macOS banners' })).toBeFocused();
    const after = await place();
    expect(after.top).toBe(Math.min(top, after.most));

    // Cancel gives the focus back and forgets what was typed.
    await openForm();
    await keyboard.type('my-topic');
    await tabTo(form.getByLabel(/^Access token/));
    await keyboard.type('tk_first');
    await tabTo(form.getByRole('button', { name: 'Cancel' }));
    await keyboard.press('Enter');
    await expect(add).toBeFocused();
    await openForm();
    await expect(form.getByLabel('Topic')).toHaveValue('');
    await expect(form.getByLabel(/^Access token/)).toHaveValue('');

    // Typed in, with the tick a plain address on the user's own network needs and the warning beside it; tested, then added.
    await keyboard.type('my-topic');
    await tabTo(form.getByLabel('Server'), 'Shift+Tab');
    await keyboard.press('ControlOrMeta+a');
    await keyboard.type(ntfy.url);
    await tabTo(form.getByLabel('This is on my own network'));
    await keyboard.press('Space');
    await expect(form.getByTestId('plain-http-warning')).toBeVisible();
    await tabTo(form.getByLabel(/^Access token/));
    await keyboard.type('tk_first');
    await tabTo(form.getByRole('button', { name: 'Send a test' }));
    await keyboard.press('Enter');
    await expect(form.getByRole('status')).toContainText('ntfy took the test');
    expect(ntfy.received).toEqual([{ path: '/', title: 'agent-board', authorization: 'Bearer tk_first' }]);
    await expect(form.getByLabel('Needs you')).toBeChecked();
    await expect(form.getByLabel('Finished work')).toBeChecked();
    await tabTo(form.getByRole('button', { name: 'Add ntfy' }));
    await keyboard.press('Enter');
    const row = channels.getByRole('group', { name: 'ntfy', exact: true });
    await expect(row).toContainText('Added. Test sent');
    await expect(add).toBeFocused();
    const needsYou = events.getByRole('button', { name: /^Needs you/ });
    await expect(needsYou).toBeInViewport();
    await expect(needsYou).toContainText('Bannersntfy');

    // What was typed went with the form.
    await openForm();
    await expect(form.getByLabel('Topic')).toHaveValue('');
    await expect(form.getByLabel(/^Access token/)).toHaveValue('');
    await tabTo(form.getByRole('button', { name: 'Cancel' }));
    await keyboard.press('Enter');
    await expect(add).toBeFocused();

    // An event opens on where it goes; quiet hours give it a choice of its own.
    const finished = events.getByRole('button', { name: /^Finished work/ });
    await tabTo(finished, 'Shift+Tab');
    await keyboard.press('Enter');
    await tabTo(events.getByRole('checkbox', { name: 'ntfy' }));
    await keyboard.press('Space');
    await expect(finished).not.toContainText('ntfy');
    const quiet = settingsSection(settings, 'Quiet hours');
    await tabTo(quiet.getByRole('switch', { name: 'Quiet hours' }));
    await keyboard.press('Space');
    await expect(quiet.getByLabel('From')).toBeVisible();
    await expect(quiet.getByLabel('Until')).toBeVisible();
    await expect(events.getByText('Send anyway')).toBeVisible();
    await tabTo(quiet.getByRole('switch', { name: 'Quiet hours' }));
    await keyboard.press('Space');
    await expect(quiet.getByLabel('From')).toBeHidden();

    // A test's result gives way to news of the channel. Its server refuses the token: the row, the event's chip and the sidebar say so, and a banner does.
    await channels.getByRole('button', { name: 'Test ntfy' }).press('Enter');
    await expect(row).toContainText('Test sent. Check your phone.');
    ntfy.answer(403);
    await spawnAgent(window, 'monorepo', 'Flag: PR #12 is ready for review.');
    await expect(row).toContainText('Not sending');
    await expect(row).toContainText('Refused the access token. 1 waiting');
    await expect(row).not.toContainText('Test sent');
    await expect(needsYou.getByRole('img', { name: 'Not sending:' })).toBeVisible();
    await expect(settings.getByRole('img', { name: 'A channel is not sending' })).toBeVisible();
    const titles = () => app.evaluate(() => (globalThis.agentBoardNotifications ?? []).map(({ title }) => title));
    await expect.poll(titles).toContain('ntfy is not sending');

    // Its banner opens Settings on its form, closed or on another pane before. A new token sends what waited.
    await settings.close();
    const [again] = await Promise.all([
      window.context().waitForEvent('page'),
      app.evaluate(() => globalThis.agentBoardNotifications!.find(({ title }) => title === 'ntfy is not sending')!.click()),
    ]);
    const fix = again.getByRole('form', { name: 'Set up ntfy' });
    await expect(fix.getByRole('button', { name: 'Replace' })).toBeFocused();
    ntfy.answer(200);
    await again.keyboard.press('Enter');
    await expect(fix.getByLabel(/^Access token/)).toBeFocused();
    await again.keyboard.type('tk_second');
    await again.keyboard.press('Enter');
    await expect(fix).toBeHidden();
    const fixed = settingsSection(again, 'Channels').getByRole('group', { name: 'ntfy', exact: true });
    await expect(fixed.getByRole('button', { name: 'Set up ntfy' })).toBeFocused();
    await expect(fixed).toContainText('Last sent');
    await expect.poll(() => ntfy.received.at(-1)).toMatchObject({ authorization: 'Bearer tk_second' });
    await expect(again.getByRole('img', { name: 'A channel is not sending' })).toBeHidden();

    // Changed from elsewhere under its open form, it says so and shows the change when asked.
    await fixed.getByRole('button', { name: 'Set up ntfy' }).focus();
    await again.keyboard.press('Enter');
    await expect(fix.getByLabel('Topic')).toHaveValue('my-topic');
    await window.evaluate(async () => {
      const { notices } = globalThis.window.agentBoard;
      const { channels } = await notices.get();
      await notices.updateChannel({ channelId: channels.find(({ kind }) => kind === 'ntfy')!.id, topic: 'moved-topic' });
    });
    await expect(fix.getByRole('alert')).toContainText('This channel was changed after you opened it');
    await expect(fix.getByLabel('Topic')).toHaveValue('my-topic');
    await fix.getByRole('button', { name: 'Show it as it is now' }).press('Enter');
    await expect(fix.getByLabel('Topic')).toHaveValue('moved-topic');
    await expect(fix.getByRole('alert')).toBeHidden();

    // Removed, after it says what then goes nowhere: nothing does, as banners still have both.
    await fix.getByRole('button', { name: 'Remove channel' }).focus();
    await again.keyboard.press('Enter');
    const confirm = again.getByRole('alertdialog', { name: 'Remove ntfy?' });
    await confirm.getByRole('button', { name: 'Remove' }).focus();
    await again.keyboard.press('Enter');
    await expect(fixed).toBeHidden();
    await expect(again.getByRole('button', { name: 'Add a channel' })).toBeFocused();
    await expect(settingsSection(again, 'Tell me when').getByRole('button', { name: /^Needs you/ })).not.toContainText('ntfy');
  } finally {
    await app.close();
    ntfy.close();
    keychain.remove();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Alerts adds a webhook, whose address is in no part of the page once typed, says when it is gone, and takes a new one', async () => {
  test.skip(process.platform !== 'darwin', 'A channel keeps its address in a macOS keychain');
  const dataDir = tempDataDir();
  const keychain = createTempKeychain();
  const server = await fakeNtfy();
  const { app, window } = await launch(dataDir, { ...TO_THIS_MAC, AGENT_BOARD_KEYCHAIN: keychain.path });
  try {
    const settings = await openSettings(window, 'alerts.channels');
    const channels = settingsSection(settings, 'Channels');
    await channels.getByRole('button', { name: 'Add a channel' }).click();
    await settings.getByRole('menuitem', { name: /^Webhook/ }).click();
    const adding = settings.getByRole('form', { name: 'New webhook channel' });
    const sends = (label: string) => adding.getByRole('group', { name: 'What it sends' }).getByRole('button', { name: label });

    // The address says by itself what it takes, and is in no attribute or text of the page.
    await adding.getByLabel('Address').fill('https://discord.com/api/webhooks/1/MARK');
    await expect(sends('Discord')).toHaveAttribute('aria-pressed', 'true');
    await adding.getByLabel('Address').fill(`${server.url}/MARK-one`);
    await expect(sends('Plain JSON')).toHaveAttribute('aria-pressed', 'true');
    // One pressed by hand stays.
    await sends('Slack').click();
    await adding.getByLabel('Address').fill('https://discord.com/api/webhooks/1/MARK');
    await expect(sends('Slack')).toHaveAttribute('aria-pressed', 'true');
    await sends('Plain JSON').click();
    await adding.getByLabel('Address').fill(`${server.url}/MARK-one`);
    expect(await settings.content()).not.toContain('MARK');

    await adding.getByLabel('Name').fill('Builds');
    await adding.getByLabel('This is on my own network').check();
    await expect(adding.getByTestId('plain-http-warning')).toBeVisible();
    await adding.getByRole('button', { name: 'Send a test' }).click();
    await expect(adding.getByRole('status')).toContainText('The server took it in');
    await adding.getByRole('button', { name: 'Add webhook' }).click();
    await expect(adding).toBeHidden();
    expect(server.received.map(({ path }) => path)).toEqual(['/MARK-one']);

    // Gone, as the saved one's test says without naming where; then replaced.
    server.answer(410);
    const setUp = channels.getByRole('button', { name: 'Set up Builds', exact: true });
    await channels.getByRole('button', { name: 'Test Builds' }).click();
    await expect(channels.getByRole('group', { name: 'Builds', exact: true })).toContainText('The server says it is gone');
    server.answer(200);
    await setUp.click();
    const form = settings.getByRole('form', { name: 'Set up Builds' });
    await expect(form.getByText('Saved in your keychain')).toBeVisible();
    await form.getByRole('button', { name: 'Replace' }).click();
    await expect(form.getByLabel('Address')).toBeFocused();
    await form.getByLabel('Address').fill(`${server.url}/MARK-two`);
    await form.getByLabel('This is on my own network').check();
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form).toBeHidden();
    await channels.getByRole('button', { name: 'Test Builds' }).click();
    await expect.poll(() => server.received.at(-1)?.path).toBe('/MARK-two');
    expect(await settings.content()).not.toContain('MARK');
  } finally {
    await app.close();
    server.close();
    keychain.remove();
    await removeDataDir(dataDir);
  }
});

test('Alerts numbers a second ntfy channel', async () => {
  test.skip(process.platform !== 'darwin', 'A channel keeps its topic and token in a macOS keychain');
  const dataDir = tempDataDir();
  const keychain = createTempKeychain();
  const ntfy = await fakeNtfy();
  const { app, window } = await launch(dataDir, { ...TO_THIS_MAC, AGENT_BOARD_KEYCHAIN: keychain.path });
  try {
    await window.evaluate((server) => globalThis.window.agentBoard.notices.addChannel({ channel: { kind: 'ntfy', server, topic: 'my-topic', ownNetwork: true }, events: ['needs-you'] }), ntfy.url);
    const settings = await openSettings(window, 'alerts.channels');
    await expect(settingsSection(settings, 'Channels').getByRole('button', { name: 'Set up ntfy', exact: true })).toBeVisible();

    await settings.getByRole('button', { name: 'Add a channel' }).click();
    await settings.getByRole('menuitem', { name: /^ntfy/ }).click();
    const adding = settings.getByRole('form', { name: 'New ntfy channel' });
    await adding.getByLabel('Topic').fill('other-topic');
    await adding.getByRole('button', { name: 'Add ntfy' }).click();
    await expect(settingsSection(settings, 'Channels').getByRole('button', { name: 'Set up ntfy 2' })).toBeVisible();
  } finally {
    await app.close();
    ntfy.close();
    keychain.remove();
    await removeDataDir(dataDir);
  }
});
