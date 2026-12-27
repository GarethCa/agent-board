import { expect } from '@playwright/test';
import { test, removeDataDir, tempDataDir } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery, gallerySection } from './shared.ts';

test.use({ viewport: null });

for (const { theme, suffix } of THEMES) {
  test(`every pose in every style, every face and prop an agent may give, and the setting that picks one: ${theme}`, async () => {
    const shots = [`character-styles${suffix}`, `character-setting${suffix}`, `character-looks${suffix}`];
    needsBaselines(...shots);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, '#gallery-characters');
    try {
      await expect(window.getByTestId('character-styles')).toBeVisible();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(window.getByTestId('character-styles')).toHaveScreenshot(`${shots[0]}.png`, SHOT);
      await expect.soft(window.getByRole('group', { name: 'Characters' })).toHaveScreenshot(`${shots[1]}.png`, SHOT);
      await expect.soft(window.getByTestId('character-looks')).toHaveScreenshot(`${shots[2]}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });

  test(`an agent's tile with its character in each style and off: ${theme}`, async () => {
    const styles = ['pebble', 'pixel', 'off'];
    needsBaselines(...styles.map((style) => `character-tile-${style}${suffix}`));
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, gallerySection('tile-gallery'));
    try {
      const gallery = window.getByTestId('tile-gallery');
      for (const style of styles) {
        await window.evaluate((picked) => localStorage.setItem('agent-board.character-style', picked), style);
        await window.reload();
        await expect(gallery).toBeVisible();
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`character-tile-${style}${suffix}.png`, SHOT);
      }
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}
