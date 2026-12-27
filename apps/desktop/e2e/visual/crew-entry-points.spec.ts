// Where a crew starts from: New agent's Crew, the board's right-click menu and ⌘K's Crews group.
import { expect, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { launch, windowKey, zoneNamed } from '../agent-helpers.ts';
import { test, browseForZone, pickFolderNext, removeDataDir, tempDataDir } from '../launch.ts';
import { RENDER_ARGS, RENDER_ENV, VIEWPORT, pinFonts, pinRandomText, settle } from '../render.ts';
import { scratch } from '../scratch.ts';
import { SHOT, needsBaselines, THEMES, shootAtRest } from './shared.ts';

test.use({ viewport: null });

const saveBigCrew = (page: Page) =>
  page.evaluate(() =>
    window.agentBoard.orchestrators.savePrefab({
      name: 'Five crew checks',
      icon: 'crew',
      purpose: 'One builds, and five check it',
      roundLimit: 3,
      onBoard: 'card',
      members: ['impl', 'code', 'design', 'tests', 'docs', 'security'].map((id, index) => ({
        id,
        role: index === 0 ? 'implementer' : 'reviewer',
        name: null,
        harness: 'claude' as const,
        model: null,
        effort: null,
        template: null,
        starts: index === 0 ? ('prompt' as const) : ('handoff' as const),
        subagents: [],
      })),
    }),
  );

for (const { theme, suffix } of THEMES) {
  const named = (shot: string) => `${shot}${suffix}`;
  test(`where a crew starts from: New agent's Crew, right-click and ⌘K, ${theme}`, async () => {
    needsBaselines(named('crew-sheet'), named('crew-right-click'), named('crew-spotlight'), named('new-agent-menu'));
    const { dir, repo, env } = scratch('waiting');
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await pinRandomText(window);

      await zoneNamed(window, 'monorepo').getByRole('button', { name: 'New agent' }).click();
      const sheet = window.getByRole('dialog', { name: 'New agent' });
      await sheet.getByRole('group', { name: 'Start' }).getByRole('button', { name: 'Crew' }).click();
      await expect(sheet.getByRole('button', { name: /Implementer \+ reviewer/ })).toBeVisible();
      await shootAtRest(window, sheet, `${named('crew-sheet')}.png`);
      await sheet.getByRole('button', { name: 'Cancel' }).click();

      await window.locator('.react-flow__pane').click({ button: 'right', position: { x: 20, y: 200 } });
      await window.getByRole('menuitem', { name: 'More', exact: true }).press('ArrowRight');
      await window.getByRole('menuitem', { name: 'New crew' }).press('ArrowRight');
      await expect(window.getByRole('menuitem', { name: 'Crew library…' })).toBeVisible();
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(`${named('crew-right-click')}.png`, SHOT);
      await window.keyboard.press('Escape');
      await window.keyboard.press('Escape');
      await window.keyboard.press('Escape');

      // A crew of more than three, for its +N.
      await saveBigCrew(window);
      await window.keyboard.press(windowKey('k'));
      const spotlight = window.getByRole('dialog', { name: 'Jump to a session, zone or setting' });
      await spotlight.getByRole('combobox', { name: 'Jump to a session, zone or setting' }).fill('crew');
      await expect(spotlight.getByTestId('spotlight-row').filter({ hasText: 'Every crew prefab' })).toBeVisible();
      await expect(spotlight.getByTestId('spotlight-row').filter({ hasText: 'Five crew checks' })).toBeVisible();
      await settle(window);
      await expect.soft(spotlight).toHaveScreenshot(`${named('crew-spotlight')}.png`, SHOT);
      await window.keyboard.press('Escape');
      await expect(spotlight).toBeHidden();

      // New agent's menu: New agent first, then your prefabs and the built-ins. It is beside a zone's
      // + agent.
      await zoneNamed(window, 'monorepo').getByRole('button', { name: 'More ways to start' }).click();
      await expect(window.getByRole('menuitem', { name: /^Five crew checks/ })).toBeVisible();
      await settle(window);
      await expect.soft(window.locator('body')).toHaveScreenshot(`${named('new-agent-menu')}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
