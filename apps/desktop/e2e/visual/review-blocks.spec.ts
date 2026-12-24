import { expect } from '@playwright/test';
import { removeDataDir, tempDataDir, test } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery } from './shared.ts';

test.use({ viewport: null });

/**
 * A review page's blocks from their gallery (review/blocks/ReviewBlocksGallery.tsx): the verdicts, findings, markdown,
 * code, files, quote, draft, rounds, a page block, and every state of a button's press. In both designs, light and dark.
 */
for (const design of ['classic', 'simplified'] as const) {
  for (const { theme, suffix } of THEMES) {
    const shot = `${design === 'simplified' ? 'simplified-' : ''}review-blocks${suffix}`;
    test(`a review page's blocks and its buttons' states, ${design}, ${theme}`, async () => {
      needsBaselines(shot);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, { design });
      try {
        await window.evaluate(() => {
          location.hash = '#gallery-review-blocks';
          location.reload();
        });
        const gallery = window.getByTestId('review-blocks-gallery');
        await expect(gallery).toBeVisible();
        await expect(gallery.locator('.review-block')).toHaveCount(8);
        if (design === 'classic') await pinFonts(window);
        else await window.evaluate(() => document.fonts.ready);
        await ignorePointer(window);
        await settle(window);
        await expect(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}
