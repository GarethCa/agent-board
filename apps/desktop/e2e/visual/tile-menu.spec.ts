import { expect, type Locator } from '@playwright/test';
import { openSubmenu } from '../agent-helpers.ts';
import { test, removeDataDir, tempDataDir } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery, gallerySection } from './shared.ts';

/** The box round a menu and its open group, 8px out on each side. */
async function clipAround(menu: Locator, group: Locator) {
  const [main, sub] = [(await menu.boundingBox())!, (await group.boundingBox())!];
  const left = Math.min(main.x, sub.x) - 8;
  const top = Math.min(main.y, sub.y) - 8;
  return { x: left, y: top, width: Math.max(main.x + main.width, sub.x + sub.width) + 8 - left, height: Math.max(main.y + main.height, sub.y + sub.height) + 8 - top };
}

// An agent tile's own menu, from its ⋯: its next step first, the groups after, and Run open to show
// its stopping rows, mildest first, with End session kept apart.
for (const { theme, suffix } of THEMES) {
  const shot = `agent-tile-menu${suffix}`;
  test(`an agent tile's menu, its next step first and Run open: ${theme}`, async () => {
    needsBaselines(shot);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, gallerySection('tile-gallery'));
    try {
      // An agent asking for permission, so the menu leads with Go to its question.
      const tile: Locator = window.getByTestId('tile-gallery').locator('[data-testid="agent-tile"][data-session-id="gallery-needs-permission"]');
      await tile.scrollIntoViewIfNeeded();
      await tile.hover();
      await tile.getByRole('button', { name: 'More', exact: true }).click();
      // The gallery draws menus of its own; this is the tile's, the one ending in Delete agent.
      const menu = window.getByRole('menu').filter({ has: window.getByRole('menuitem', { name: 'Delete agent' }) });
      await expect(menu.getByRole('menuitem').first()).toContainText('Go to its question');
      await openSubmenu(window, 'Run');
      // Its row says what it does; the gallery's own End session row has no hint.
      await expect(window.getByRole('menuitem', { name: 'End session Ends it now' })).toBeVisible();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      // The tile's menu and its Run group, drawn over the gallery wherever it scrolled to.
      const run = window.getByRole('menu').filter({ has: window.getByRole('menuitem', { name: 'End session Ends it now' }) });
      const clip = await clipAround(menu, run);
      await expect.soft(window).toHaveScreenshot(`${shot}.png`, { ...SHOT, clip });
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// The same tile's Agent group open, its Settings rows first.
for (const { theme, suffix } of THEMES) {
  const shot = `agent-tile-menu-settings${suffix}`;
  test(`an agent tile's menu with its Settings open: ${theme}`, async () => {
    needsBaselines(shot);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, gallerySection('tile-gallery'));
    try {
      const tile = window.getByTestId('tile-gallery').locator('[data-testid="agent-tile"][data-session-id="gallery-needs-permission"]');
      await tile.scrollIntoViewIfNeeded();
      await tile.hover();
      await tile.getByRole('button', { name: 'More' }).click();
      const menu = window.getByRole('menu').filter({ has: window.getByRole('menuitem', { name: 'Delete agent' }) });
      await expect(menu).toBeVisible();
      const settings = await openSubmenu(window, 'Agent');
      await expect(settings.getByRole('menuitem', { name: /^Role/ })).toBeInViewport();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      const clip = await clipAround(menu, settings);
      await expect.soft(window).toHaveScreenshot(`${shot}.png`, { ...SHOT, clip });
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}
