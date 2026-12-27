import { expect } from '@playwright/test';
import { rmSync } from 'node:fs';
import { createTempKeychain } from '@agent-board/tracker/testing';
import { launch, spawnAgent } from '../agent-helpers.ts';
import { fakeNtfy, TO_THIS_MAC } from '../fake-ntfy.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from '../launch.ts';
import { pinFonts, RENDER_ARGS, RENDER_ENV } from '../render.ts';
import { scratch } from '../scratch.ts';
import { settingsSection } from '../settings-helpers.ts';
import { needsBaselines, openSettingsForShot, THEMES, shootAtRest } from './shared.ts';

test.use({ viewport: null });

// Settings › Alerts in Classic: at rest with a phone's channel added, then with that channel refused, an event open and
// quiet hours on.
for (const { theme, suffix } of THEMES) {
  test(`Settings › Alerts: each event and channel at rest, then one that is not sending, ${theme}`, async () => {
    test.skip(process.platform !== 'darwin', 'A channel keeps its topic and token in a macOS keychain');
    needsBaselines(`settings-alerts${suffix}`, `settings-alerts-refused${suffix}`);
    const { dir, repo, env } = scratch('orchestrate');
    const dataDir = tempDataDir();
    const keychain = createTempKeychain();
    const ntfy = await fakeNtfy();
    const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, ...TO_THIS_MAC, AGENT_BOARD_KEYCHAIN: keychain.path }, RENDER_ARGS);
    try {
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await window.evaluate((server) => globalThis.window.agentBoard.notices.addChannel({ channel: { kind: 'ntfy', server, topic: 'my-topic', token: 'tk_first', ownNetwork: true }, events: ['needs-you', 'finished'] }), ntfy.url);
      // At the group, not a section: a page that scrolled there shows its scrollbar for a moment.
      const settings = await openSettingsForShot(window, 'alerts');
      await settings.emulateMedia({ colorScheme: theme });
      await expect.poll(() => settings.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      const row = settingsSection(settings, 'Channels').getByRole('group', { name: 'ntfy', exact: true });
      await expect(row).toContainText('Nothing sent yet');
      await pinFonts(settings);
      await shootAtRest(settings, settings.locator('body'), `settings-alerts${suffix}.png`);

      ntfy.answer(403);
      await spawnAgent(window, 'monorepo', 'Flag: PR #12 is ready for review.');
      await expect(row).toContainText('Not sending');
      await settings.evaluate(() => globalThis.window.agentBoard.notices.setQuietHours({ on: true }));
      await settingsSection(settings, 'Tell me when').getByRole('button', { name: /^Finished work/ }).click();
      await expect(settings.getByText('Send anyway')).toBeVisible();
      // The times it was sent and refused at, which no two runs share.
      await settings.evaluate(() => {
        for (const note of document.querySelectorAll('.alerts-row-note')) note.textContent = note.textContent!.replace(/\b\d\d:\d\d\b/g, '14:31');
      });
      await shootAtRest(settings, settings.locator('body'), `settings-alerts-refused${suffix}.png`);
    } finally {
      await app.close().catch(() => {});
      ntfy.close();
      keychain.remove();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// A webhook's form in Classic: a saved one, whose address is only said to be kept, then a second being added, before and after its address is typed.
for (const { theme, suffix } of THEMES) {
  test(`Settings › Alerts: a saved webhook's form, then one being added, ${theme}`, async () => {
    test.skip(process.platform !== 'darwin', 'A channel keeps its address in a macOS keychain');
    needsBaselines(`settings-alerts-webhook-saved${suffix}`, `settings-alerts-webhook-empty${suffix}`, `settings-alerts-webhook-new${suffix}`);
    const dataDir = tempDataDir();
    const keychain = createTempKeychain();
    const { app, window } = await launch(dataDir, { ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, AGENT_BOARD_KEYCHAIN: keychain.path }, RENDER_ARGS);
    try {
      // Nothing is sent to it: no event goes there.
      await window.evaluate(() => globalThis.window.agentBoard.notices.addChannel({ channel: { kind: 'webhook', name: 'Builds', url: 'https://hooks.slack.com/services/T0/B0/x', sends: 'slack' }, events: [] }));
      const settings = await openSettingsForShot(window, 'alerts');
      await settings.emulateMedia({ colorScheme: theme });
      await expect.poll(() => settings.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      const channels = settingsSection(settings, 'Channels');
      await channels.getByRole('button', { name: 'Set up Builds', exact: true }).click();
      const saved = settings.getByRole('form', { name: 'Set up Builds' });
      await expect(saved.getByText('Saved in your keychain')).toBeVisible();
      await pinFonts(settings);
      await shootAtRest(settings, saved, `settings-alerts-webhook-saved${suffix}.png`);

      await saved.getByRole('button', { name: 'Cancel' }).click();
      await channels.getByRole('button', { name: 'Add a channel' }).click();
      await settings.getByRole('menuitem', { name: /^Webhook/ }).click();
      const adding = settings.getByRole('form', { name: 'New webhook channel' });
      // The whole form, down to its last buttons, which the window's own height cuts off.
      await (await app.browserWindow(settings)).evaluate((opened) => opened.setContentSize(780, 860));
      await expect.poll(() => settings.evaluate(() => innerHeight)).toBe(860);
      await adding.getByRole('button', { name: 'Add webhook' }).scrollIntoViewIfNeeded();
      await shootAtRest(settings, adding, `settings-alerts-webhook-empty${suffix}.png`);
      await adding.getByLabel('Address').fill('http://192.168.1.20/hook');
      await expect(adding.getByRole('button', { name: 'Plain JSON' })).toHaveAttribute('aria-pressed', 'true');
      await adding.getByRole('button', { name: 'Add webhook' }).scrollIntoViewIfNeeded();
      await shootAtRest(settings, adding, `settings-alerts-webhook-new${suffix}.png`);
    } finally {
      await app.close().catch(() => {});
      keychain.remove();
      await removeDataDir(dataDir);
    }
  });
}
