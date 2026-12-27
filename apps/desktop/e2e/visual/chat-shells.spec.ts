import { expect } from '@playwright/test';
import { removeDataDir, tempDataDir, test } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery } from './shared.ts';

test.use({ viewport: null });

/**
 * An agent's background shells in its chat, from the gallery (session/ShellsGallery.tsx): their badges in every look,
 * their chips where the steps are closed, the bar above the message box, and their card over it or in the sidebar's
 * Now. Its workflows in the same places, and on its tile. Light and dark.
 */
const ROWS = ['looks', 'closed', 'bar', 'card', 'sidebar', 'workflows', 'tiles'];

for (const { theme, suffix } of THEMES) {
  const shots = ROWS.map((row) => `chat-shells-${row}${suffix}`);
  test(`an agent's background shells and workflows in its chat: badges, bar and card, ${theme}`, async () => {
    needsBaselines(...shots);
    const dataDir = tempDataDir();
    // Its own page of the gallery, so the other galleries never move it, nor it them.
    const { app, window } = await launchGallery(dataDir, theme, undefined, '#gallery-shells');
    try {
      const gallery = window.getByTestId('shells-gallery');
      await expect(gallery).toBeVisible();
      await expect(gallery.getByTestId('shells-card')).toHaveCount(22);
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      for (const [index, row] of ROWS.entries()) {
        await expect.soft(window.getByTestId(`shells-gallery-${row}`)).toHaveScreenshot(`${shots[index]}.png`, SHOT);
      }
      // Lines that wrap to more rows than a shell of several has show their last ones.
      const wrapped = gallery.getByTestId('shells-sidebar-many').getByTestId('shell-lines').first().locator('.shell-card-rows');
      expect(await wrapped.evaluate((rows) => Math.round((10 * rows.getBoundingClientRect().height) / parseFloat(getComputedStyle(rows).lineHeight)) / 10)).toBe(5);
      // More shells than fit: a badge scrolls the sidebar to its shell, and what is under the card can be reached.
      const many = gallery.getByTestId('shells-sidebar-many');
      const last = many.getByTestId('shell-card-one').last();
      const under = many.locator('.agent-shelves-body').getByText('Test logins');
      await many.scrollIntoViewIfNeeded();
      await expect(many.getByTestId('page-status-line')).toBeInViewport({ ratio: 0.99 });
      await expect(last).not.toBeInViewport();
      await many.getByTestId('shell-badge').last().dispatchEvent('click');
      await expect(last).toBeInViewport({ ratio: 0.99 });
      await expect(many.getByTestId('shells-card')).toBeFocused();
      await under.scrollIntoViewIfNeeded();
      await expect(under).toBeInViewport({ ratio: 0.99 });
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}
