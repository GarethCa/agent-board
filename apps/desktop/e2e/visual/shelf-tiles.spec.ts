import { expect } from '@playwright/test';
import { GLANCE_STATES } from '../../src/renderer/src/board/glance-tile.ts';
import { test, removeDataDir, tempDataDir } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, clearOfAction, expectAgeWhole, expectCaptainClear, expectControlsClear, expectPairMark, hoverReviewers, inside, needsBaselines, THEMES, launchGallery, gallerySection, shootAtRest } from './shared.ts';

test.use({ viewport: null });

// The tiles hovered: one that wants the user (its action in its age's place), one at work, and one done.
const HOVERED = ['permission', 'working', 'done'] as const;

// An agent's tile in the Shelf design, in each glance state at rest, a few on hover, and one with characters off.
for (const { theme, suffix } of THEMES) {
  test(`an agent's tile in the Shelf design in each state: its robot peeking over the top, its name, the whole of its line, and its state's band with its tags; Expand, More and its action on hover, ${theme}`, async () => {
    needsBaselines(
      ...GLANCE_STATES.map((state) => `shelf-tile-${state}${suffix}`),
      ...HOVERED.map((state) => `shelf-tile-${state}-hover${suffix}`),
      `shelf-tile-reviewer-working${suffix}`,
      `shelf-tile-reviewer-long${suffix}`,
      `shelf-tile-reviewer-pair${suffix}`,
      `shelf-tile-reviewer-long-hover${suffix}`,
      `shelf-tile-captain${suffix}`,
      `shelf-tile-long${suffix}`,
      `shelf-tile-scheduled-full${suffix}`,
      `shelf-tile-unsent${suffix}`,
      `shelf-tile-needs-icons${suffix}`,
    );
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, gallerySection('shelf-tile-gallery'));
    try {
      const gallery = window.getByTestId('shelf-tile-gallery');
      // One per state, two reviewers at work (one with a long name), a builder beside its reviewer, the Captain, one with a long name, a line at the cap and long tags, a reviewer with the fullest band, and one with a prompt row.
      await expect(gallery.getByTestId('agent-tile')).toHaveCount(GLANCE_STATES.length + 8);
      await pinFonts(window);
      const letPointer = await ignorePointer(window);
      await settle(window);
      for (const state of GLANCE_STATES) {
        const tile = window.getByTestId(`shelf-tile-${state}`);
        await expect(tile.getByTestId('agent-tile')).toHaveAttribute('data-glance', state);
        await expect(tile.getByTestId('tile-controls')).toHaveCSS('opacity', '0');
        await expect.soft(tile).toHaveScreenshot(`shelf-tile-${state}${suffix}.png`, SHOT);
      }
      // A reviewer's mark follows its name in the head, in every state, at work too, where the word says Working; no other agent has one.
      await expect(window.getByTestId('shelf-tile-review').locator('.shelf-tile-head').getByRole('img', { name: 'Reviewer' })).toBeVisible();
      const working = window.getByTestId('shelf-tile-reviewer-working');
      await expect(working.getByTestId('agent-tile')).toHaveAttribute('data-glance', 'working');
      await expect(working.getByRole('img', { name: 'Reviewer' })).toBeVisible();
      await expect(window.getByTestId('shelf-tile-working').getByTestId('tile-reviewer-mark')).toHaveCount(0);
      await expect.soft(working).toHaveScreenshot(`shelf-tile-reviewer-working${suffix}.png`, SHOT);
      // A long name is cut short before it, so it stays in the head, inside the tile.
      const reviewerLong = window.getByTestId('shelf-tile-reviewer-long');
      expect(
        await reviewerLong.getByTestId('agent-tile').evaluate((tile) => {
          const mark = tile.querySelector('.shelf-tile-head [data-testid="tile-reviewer-mark"]')!.getBoundingClientRect();
          return mark.left >= tile.querySelector('.glance-tile-name')!.getBoundingClientRect().right - 0.5 && mark.right <= tile.getBoundingClientRect().right;
        }),
      ).toBe(true);
      await expect.soft(reviewerLong).toHaveScreenshot(`shelf-tile-reviewer-long${suffix}.png`, SHOT);
      // A builder and its reviewer side by side show the same name: only the reviewer has the mark after it.
      const pair = window.getByTestId('shelf-tile-reviewer-pair');
      await expectPairMark(pair);
      await expect.soft(pair).toHaveScreenshot(`shelf-tile-reviewer-pair${suffix}.png`, SHOT);
      const captain = window.getByTestId('shelf-tile-captain');
      await expectCaptainClear(captain);
      await expect.soft(captain).toHaveScreenshot(`shelf-tile-captain${suffix}.png`, SHOT);
      // A long name and a line at the cap: the whole line shows in its box above the band, and its tags ride in the band.
      const long = window.getByTestId('shelf-tile-long');
      const line = long.getByTestId('tile-line');
      const [box, band] = await Promise.all([line.boundingBox(), long.getByTestId('tile-band').boundingBox()]);
      expect(box!.y + box!.height).toBeLessThanOrEqual(band!.y);
      expect(await line.evaluate((each) => ({ length: each.textContent!.length, over: each.hasAttribute('data-over'), spills: each.scrollHeight - each.clientHeight <= 2 }))).toEqual({ length: 120, over: false, spills: true });
      await expect(long.getByTestId('tile-band').getByTestId('tile-pr')).toBeVisible();
      await expect.soft(long).toHaveScreenshot(`shelf-tile-long${suffix}.png`, SHOT);
      await expectAgeWhole(long);
      // The fullest band: a ticket, a PR, a repo and a schedule, its reviewer's mark in the head. Its chips and its next run give way, and its age stays whole.
      const full = window.getByTestId('shelf-tile-scheduled-full');
      await expect(full.getByTestId('tile-times')).toContainText('next run');
      await expectAgeWhole(full);
      // At rest its action, hidden, stands out of the band's way, and all the band shows ends inside it.
      expect(await full.getByTestId('tile-band').evaluate(inside)).toBe(true);
      await expect.soft(full).toHaveScreenshot(`shelf-tile-scheduled-full${suffix}.png`, SHOT);
      // A first prompt typed and not sent takes the line's place, with its own buttons, above the band.
      const unsent = window.getByTestId('shelf-tile-unsent');
      await expect(unsent.getByTestId('send-unsent')).toBeVisible();
      await expect.soft(unsent).toHaveScreenshot(`shelf-tile-unsent${suffix}.png`, SHOT);
      await letPointer();
      for (const state of HOVERED) {
        const tile = window.getByTestId(`shelf-tile-${state}`);
        await tile.scrollIntoViewIfNeeded();
        await tile.getByTestId('tile-band').hover();
        await expect(tile.getByTestId('tile-controls')).toHaveCSS('opacity', '1');
        await expectControlsClear(tile);
        // Its action keeps its own room in the band: nothing shown there runs under it.
        expect(await tile.getByTestId('tile-band').evaluate(clearOfAction, '.shelf-tile-act')).toBe(true);
        await expect.soft(tile).toHaveScreenshot(`shelf-tile-${state}-hover${suffix}.png`, SHOT);
      }
      // A hovered reviewer shows its tray and its mark, the mark clear of the tray, a long name cut short before both.
      await hoverReviewers(window, 'shelf-tile', 'tile-band');
      await expect.soft(window.getByTestId('shelf-tile-reviewer-long')).toHaveScreenshot(`shelf-tile-reviewer-long-hover${suffix}.png`, SHOT);
      // The fullest band on hover: its action still has its own room.
      await full.scrollIntoViewIfNeeded();
      await full.getByTestId('tile-band').hover();
      await expect(full.getByTestId('tile-controls')).toHaveCSS('opacity', '1');
      await expectControlsClear(full);
      expect(await full.getByTestId('tile-band').evaluate(clearOfAction, '.shelf-tile-act')).toBe(true);
      await window.evaluate(() => {
        localStorage.setItem('agent-board.character-style', 'off');
        location.reload();
      });
      await expect(gallery.getByTestId('tile-peek')).toHaveCount(0);
      await pinFonts(window);
      await shootAtRest(window, window.getByTestId('shelf-tile-needs'), `shelf-tile-needs-icons${suffix}.png`);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
  test(`Softer body and Little lamp over a Shelf tile's edge: what each holds shows whole over its head, a paused one's z's too, ${theme}`, async () => {
    const styles = ['soft', 'lamp'];
    needsBaselines(...styles.map((style) => `shelf-tile-paused-${style}${suffix}`));
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, gallerySection('shelf-tile-gallery'));
    try {
      for (const style of styles) {
        await window.evaluate((picked) => localStorage.setItem('agent-board.character-style', picked), style);
        await window.reload();
        const peeks = window.getByTestId('shelf-tile-gallery').locator(`.shelf-tile-peek[data-style="${style}"]`);
        await expect(peeks.first()).toBeVisible();
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        const cut = await peeks.evaluateAll((all) =>
          all.flatMap((peek) => {
            const over = Number(/^inset\((-?[\d.]+)px/.exec(getComputedStyle(peek).clipPath)![1]);
            const prop = peek.querySelector('.figure-prop')!.getBoundingClientRect();
            return prop.top < peek.getBoundingClientRect().top + over ? [peek.querySelector('[data-pose]')!.getAttribute('data-pose')] : [];
          }),
        );
        expect.soft(cut, style).toEqual([]);
        // With the room over its cell, which the z's reach into.
        const paused = window.getByTestId('shelf-tile-paused');
        await paused.scrollIntoViewIfNeeded();
        const box = (await paused.boundingBox())!;
        await expect.soft(window).toHaveScreenshot(`shelf-tile-paused-${style}${suffix}.png`, { ...SHOT, clip: { x: box.x, y: box.y - 10, width: box.width, height: box.height + 10 } });
      }
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}
