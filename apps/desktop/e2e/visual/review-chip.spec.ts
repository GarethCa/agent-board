import { expect } from '@playwright/test';
import { removeDataDir, tempDataDir, test } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery } from './shared.ts';

test.use({ viewport: null });

/**
 * A review page's chip on its agent's tile, beside its pull request's, from board/ReviewChipGallery.tsx: each verdict,
 * a press sent, done and failed, and an answer cut short. Light and dark. The last two
 * have the round of the agent's own review beside it, on a wide tile and a narrow one.
 */
for (const { theme, suffix } of THEMES) {
  const shot = `review-chip${suffix}`;
  test(`a review's chip on its agent's tile, ${theme}`, async () => {
    needsBaselines(shot);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, '#gallery-review-chip');
    try {
      const gallery = window.getByTestId('review-chip-gallery');
      await expect(gallery.getByTestId('tile-verdict')).toHaveCount(9);
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      // Nothing at a tile's foot passes the tile's edge.
      const past = await gallery.getByTestId('agent-tile').evaluateAll((tiles) =>
        tiles.flatMap((tile) => [...tile.querySelectorAll('button')].filter((button) => button.getBoundingClientRect().right > tile.getBoundingClientRect().right).map((button) => button.textContent)),
      );
      expect(past).toEqual([]);
      await expect(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}
