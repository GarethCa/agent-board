import { expect } from '@playwright/test';
import { removeDataDir, tempDataDir, test } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery } from './shared.ts';

test.use({ viewport: null });

/**
 * An agent's subagents standing on its message box, from the gallery (session/SubagentsGallery.tsx): one, several, more
 * than fit, one that needs you, under the bar of shells, in every chat look and on a huddle's tile; then the box over
 * one, over one that needs you and over the "+N". Light and dark.
 */
const ROWS = ['row', 'looks', 'tile'];
/** The robot styles whose one that needs you holds no speech bubble: its "!" says it. */
const STYLES = ['soft', 'lamp'];
const BOXES = [
  { shot: 'box', window: 'subagents-several', robot: 0 },
  { shot: 'box-needs', window: 'subagents-needs', robot: 1 },
  { shot: 'box-long', window: 'subagents-long', robot: 0 },
  { shot: 'box-more', window: 'subagents-many', robot: -1 },
];

/** The box a press opens: one's output, one that asks, one that asks at length, and all of them. */
const OPEN = [
  { shot: 'open', window: 'subagents-open', robot: 0 },
  { shot: 'open-needs', window: 'subagents-open-needs', robot: 1 },
  { shot: 'open-long', window: 'subagents-open-long', robot: 1 },
  { shot: 'open-more', window: 'subagents-open-more', robot: -1 },
];

for (const { theme, suffix } of THEMES) {
  const shotOf = (name: string) => `subagents-${name}${suffix}`;
  test(`an agent's subagents on its message box, and the box over one, ${theme}`, async () => {
    needsBaselines(...ROWS.map(shotOf), ...[...BOXES, ...OPEN].map(({ shot }) => shotOf(shot)), ...STYLES.map((style) => shotOf(`needs-${style}`)));
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, '#gallery-subagents');
    try {
      const gallery = window.getByTestId('subagents-gallery');
      await expect(gallery.getByTestId('subagent-row').first()).toBeVisible();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      for (const row of ROWS) await expect.soft(gallery.getByTestId(`subagents-gallery-${row}`)).toHaveScreenshot(`${shotOf(row)}.png`, SHOT);

      // The "!" stays under the words of the bar over the message box.
      for (const id of ['subagents-bar', 'subagents-bar-cards']) {
        const gap = await gallery.getByTestId(id).evaluate((frame) => {
          const words = document.createRange();
          words.selectNodeContents(frame.querySelector('.shell-bar-head')!);
          return frame.querySelector('.subagent-robot-ask')!.getBoundingClientRect().top - words.getBoundingClientRect().bottom;
        });
        expect.soft(gap, id).toBeGreaterThanOrEqual(0);
      }

      for (const { shot, window: id, robot } of BOXES) {
        const frame = gallery.getByTestId(id);
        // In view first: the page scrolling under a box shuts it.
        await frame.scrollIntoViewIfNeeded();
        await settle(window);
        await frame.locator('[data-robot]').nth(robot).focus();
        await expect(window.getByTestId('subagent-box').first()).toBeVisible();
        await settle(window);
        await expect.soft(frame).toHaveScreenshot(`${shotOf(shot)}.png`, SHOT);
      }

      // The call it is at ticks by the clock, and its scrollbar shows for a moment after it scrolls to its end. The time
      // alone is fixed: `pinNow` takes the page's frames over too, and a scroll `settle` no longer waits for shuts a box.
      await window.evaluate((now) => void (Date.now = () => now), Date.parse('2026-01-01T10:12:04.000Z'));
      await window.addStyleTag({ content: '.subagent-open-log, .subagent-open-list, .subagent-open .asked-input { scrollbar-width: none; }' });
      for (const { shot, window: id, robot } of OPEN) {
        const frame = gallery.getByTestId(id);
        await frame.scrollIntoViewIfNeeded();
        await settle(window);
        // By key, as the pointer is ignored here.
        await frame.locator('[data-robot]').nth(robot).focus();
        await window.keyboard.press('Enter');
        await expect(window.getByTestId('subagent-open')).toBeVisible();
        if (shot !== 'open-more') await expect(window.getByTestId('subagent-output')).toContainText('Three files use it.');
        const allow = window.getByTestId('subagent-ask').getByRole('button', { name: 'Allow Bash' });
        if (shot === 'open-needs' || shot === 'open-long') {
          await expect(allow).toBeEnabled();
          await expect.soft(allow).toBeInViewport({ ratio: 1 });
        }
        await settle(window);
        await expect.soft(frame).toHaveScreenshot(`${shotOf(shot)}.png`, SHOT);
        await window.keyboard.press('Escape');
        await expect(window.getByTestId('subagent-open')).toHaveCount(0);
      }

      // With room for all of them the "+N" goes, and the keyboard that was on it goes to the message.
      const narrow = gallery.getByTestId('subagents-narrow');
      await narrow.scrollIntoViewIfNeeded();
      await settle(window);
      await narrow.getByTestId('subagent-row-more').focus();
      await expect(window.getByTestId('subagent-box').first()).toBeVisible();
      await narrow.locator('.shells-gallery-window').evaluate((frame: HTMLElement) => void (frame.style.width = '700px'));
      await expect(narrow.getByTestId('subagent-row-more')).toHaveCount(0);
      await expect(narrow.getByLabel('Message to the agent')).toBeFocused();
      await expect(window.getByTestId('subagent-box')).toHaveCount(0);

      for (const style of STYLES) {
        await window.evaluate((picked) => localStorage.setItem('agent-board.character-style', picked), style);
        await window.reload();
        const needs = gallery.getByTestId('subagents-needs');
        const robot = needs.locator('.subagent-robot[data-needs]');
        await expect(robot.locator(`[data-style="${style}"]`)).toBeVisible();
        await expect(robot.locator('.figure-prop')).toBeHidden();
        await pinFonts(window);
        // The chat's scrollbar shows for a moment as it opens at its end, then fades.
        await window.addStyleTag({ content: '.chat-view { scrollbar-width: none; }' });
        await ignorePointer(window);
        await settle(window);
        await expect.soft(needs).toHaveScreenshot(`${shotOf(`needs-${style}`)}.png`, SHOT);
      }
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}
