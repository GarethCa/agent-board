import { expect } from '@playwright/test';
import { removeDataDir, tempDataDir, test } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery } from './shared.ts';

test.use({ viewport: null });

/**
 * A review page's chip on its agent's tile, beside its pull request's, from board/ReviewChipGallery.tsx: each verdict,
 * a press sent, done and failed, and an answer cut short. On every tile of both designs, light and dark. Classic's last two
 * have the round of the agent's own review beside it, on a wide tile and a narrow one; each Simplified tile has a wide one, and one that waits on you.
 */
for (const design of ['classic', 'simplified'] as const) {
  for (const { theme, suffix } of THEMES) {
    const shot = `${design === 'simplified' ? 'simplified-' : ''}review-chip${suffix}`;
    test(`a review's chip on its agent's tile, ${design}, ${theme}`, async () => {
      needsBaselines(shot);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, { design });
      try {
        await window.evaluate(() => {
          location.hash = '#gallery-review-chip';
          location.reload();
        });
        const gallery = window.getByTestId('review-chip-gallery');
        await expect(gallery.getByTestId('tile-verdict')).toHaveCount(design === 'simplified' ? 27 : 9);
        if (design === 'classic') await pinFonts(window);
        else await window.evaluate(() => document.fonts.ready);
        await ignorePointer(window);
        await settle(window);
        // Nothing at a tile's foot passes the tile's edge.
        const past = await gallery.getByTestId('agent-tile').evaluateAll((tiles) =>
          tiles.flatMap((tile) => [...tile.querySelectorAll('button')].filter((button) => button.getBoundingClientRect().right > tile.getBoundingClientRect().right).map((button) => button.textContent)),
        );
        expect(past).toEqual([]);
        // On Simplified the tile's state is never cut or covered, and neither is the verdict's word on a tile of the usual width.
        if (design === 'simplified') {
          const wrong = await gallery.getByTestId('tile-verdict').evaluateAll((chips) =>
            chips.flatMap((chip) => {
              const tile = chip.closest('[data-testid="agent-tile"]')!;
              const text = chip.querySelector('.hybrid-tile-badge-text')!;
              const word = tile.querySelector('.status-mark-word, .porthole-word, .shelf-tile-word')!;
              const [state, verdict] = [word.getBoundingClientRect(), chip.getBoundingClientRect()];
              const over = state.right > verdict.left && state.left < verdict.right && state.bottom > verdict.top && state.top < verdict.bottom;
              const cut = word.scrollWidth > word.clientWidth || state.width === 0 || state.bottom > tile.getBoundingClientRect().bottom;
              return over || cut || (text.scrollWidth > text.clientWidth && !chip.closest('.calm-tile-verdict')) ? [chip.textContent] : [];
            }),
          );
          expect(wrong).toEqual([]);
        }
        await expect(gallery).toHaveScreenshot(`${shot}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}
