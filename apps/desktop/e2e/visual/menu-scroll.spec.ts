// Menus too tall for the window: their rows fade at the edge with more past it, and the New agent menu's last rows stay.
import { expect } from '@playwright/test';
import { rmSync } from 'node:fs';
import { launch, zoneNamed } from '../agent-helpers.ts';
import { test, browseForZone, pickFolderNext, removeDataDir, tempDataDir } from '../launch.ts';
import { savePrefabs } from '../menu-helpers.ts';
import { RENDER_ARGS, RENDER_ENV, VIEWPORT, pinFonts, pinRandomText } from '../render.ts';
import { scratch } from '../scratch.ts';
import { needsBaselines, shootAtRest, THEMES } from './shared.ts';

test.use({ viewport: null });

for (const { theme, suffix } of THEMES) {
  const newAgent = `new-agent-menu-scrolls${suffix}`;
  const zoneMenu = `zone-menu-short${suffix}`;
  test(`menus too tall for the window show that they scroll, ${theme}`, async () => {
    needsBaselines(newAgent, zoneMenu);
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
      await savePrefabs(window, 1, 3);
      const zone = zoneNamed(window, 'monorepo');

      await zone.getByRole('button', { name: 'More ways to start' }).click();
      const menu = window.getByRole('menu');
      await expect(menu.getByRole('menuitem', { name: /^Saved crew 3/ })).toBeVisible();
      await shootAtRest(window, menu, `${newAgent}.png`);
      await window.keyboard.press('Escape');
      await expect(menu).toBeHidden();

      await window.setViewportSize({ width: VIEWPORT.width, height: 480 });
      await zone.getByRole('button', { name: /^(Zone|Project) options$/ }).click();
      await expect(menu).toBeVisible();
      await shootAtRest(window, menu, `${zoneMenu}.png`);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
