import { expect } from '@playwright/test';
import { test, removeDataDir, tempDataDir } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery, gallerySection } from './shared.ts';

test.use({ viewport: null });

// An intake flow's tile running, holding items, with a source down, paused and as a draft, its corner shown, and (in
// Classic) its ⋯ menu: one shot of them in each design and theme.
const DESIGNS = [
  { design: 'classic', prefix: 'flow-tiles', section: 'flow-tile-gallery', tiles: 'flow-tile' },
  { design: 'simplified', prefix: 'simplified-flow-tiles', section: 'calm-flow-tile-gallery', tiles: 'calm-flow-tile' },
] as const;

for (const { design, prefix, section, tiles } of DESIGNS) {
  for (const { theme, suffix } of THEMES) {
    test(`a flow's tile: running, held with Review, a source down with Fix, paused with Resume and a draft with Keep, ${design}, ${theme}`, async () => {
      needsBaselines(`${prefix}${suffix}`);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection(section));
      try {
        const gallery = window.getByTestId(section);
        await gallery.scrollIntoViewIfNeeded();
        const tile = (state: string) => gallery.getByTestId(`${tiles}-${state}`);
        // Only a held flow asks the user for anything: Review N, beside its amber count in Classic.
        await expect(tile('held').getByTestId('flow-tile-action')).toHaveText('Review 4');
        await expect(tile('running').getByTestId('flow-tile-action')).toHaveCount(0);
        await expect(tile('down').getByTestId('flow-tile-word')).toHaveText('1 source down');
        await expect(tile('down').getByTestId('flow-tile-action')).toHaveText('Fix…');
        await expect(tile('paused').getByTestId('flow-tile-action')).toHaveText('Resume');
        await expect(tile('draft').getByTestId('flow-tile-action')).toHaveText('Keep');
        await expect(tile('draft').getByTestId('flow-tile')).toHaveAttribute('data-flow-state', 'draft');
        // Shown, Classic's corner has the whole flow waiting greyed until its flow can show on the board; Simplified's is
        // the same as on every tile there, one button and ⋯.
        const corner = gallery.getByTestId(`${tiles}-corner`);
        await expect(corner.getByRole('button', { name: 'Show the whole flow' })).toHaveCount(design === 'classic' ? 1 : 0);
        if (design === 'classic') await expect(corner.getByRole('button', { name: 'Show the whole flow' })).toBeDisabled();
        await expect(corner.getByRole('button', { name: 'Open the pop-up' })).toBeEnabled();
        if (design === 'classic') {
          await expect(tile('held').getByTestId('flow-tile-counts')).toContainText('41in today');
          await expect(tile('down').locator('.flow-tile-source[data-down]')).toHaveCount(1);
          await expect(tile('draft').getByTestId('flow-tile-draft-line')).toContainText("Test-fire it on yesterday's 38 items");
          const menu = gallery.getByTestId('flow-tile-menu');
          await expect(menu).toContainText('Show the whole flow');
          await expect(menu).toContainText('Delete flow…');
        } else {
          await expect(tile('down').getByTestId('flow-tile-line')).toContainText('incident.io stopped answering.');
          await expect(tile('held').getByRole('progressbar')).toHaveAttribute('aria-valuenow', '66');
        }
        // Every line fits its tile: none runs past the tile's foot.
        for (const state of ['running', 'held', 'down', 'paused', 'draft']) {
          const box = (await tile(state).boundingBox())!;
          const foot = (await tile(state).getByTestId('flow-tile-word').boundingBox())!;
          expect(foot.y + foot.height).toBeLessThanOrEqual(box.y + box.height);
        }
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`${prefix}${suffix}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}
