import { expect } from '@playwright/test';
import { removeDataDir, tempDataDir, test } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery } from './shared.ts';

test.use({ viewport: null });

/**
 * A review page's blocks from their gallery (review/blocks/ReviewBlocksGallery.tsx): the verdicts, findings, markdown,
 * code, files, quote, draft, rounds, a page block, and every state of a button's press. Light and dark.
 */
for (const { theme, suffix } of THEMES) {
  const shot = `review-blocks${suffix}`;
  test(`a review page's blocks and its buttons' states, ${theme}`, async () => {
    needsBaselines(shot);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, '#gallery-review-blocks');
    try {
      const gallery = window.getByTestId('review-blocks-gallery');
      await expect(gallery).toBeVisible();
      await expect(gallery.locator('.review-block')).toHaveCount(8);
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}
