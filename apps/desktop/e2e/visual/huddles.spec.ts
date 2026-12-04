import { expect, type Page } from '@playwright/test';
import { test, removeDataDir, tempDataDir } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery, gallerySection } from './shared.ts';

test.use({ viewport: null });

// A huddle's tile, its pop-up's row and its own board, in each design and theme.
const DESIGNS = [
  { design: 'classic', zoomed: 'huddle-board' },
  { design: 'simplified', zoomed: 'simplified-huddle-board' },
] as const;

// A huddle's tile at rest, needing the user, ready to merge and merged, in each design and theme, the glance designs
// (which Settings picks over either look) too: one shot of the four.
const TILE_SHOTS = [
  { design: 'classic', prefix: 'huddles', tileDesign: undefined },
  { design: 'simplified', prefix: 'simplified-huddles', tileDesign: undefined },
  { design: 'classic', prefix: 'porthole-huddles', tileDesign: 'porthole' },
  { design: 'classic', prefix: 'shelf-huddles', tileDesign: 'shelf' },
] as const;

const crewOf = (window: Page, name: string) => window.getByTestId(`huddle-${name}`).getByTestId('huddle-crew');

for (const { design, prefix, tileDesign } of TILE_SHOTS) {
  for (const { theme, suffix } of THEMES) {
    test(`a huddle's tile: its chat's agent tile with its issue in its about line and one ask, at rest, needing you, ready to merge and merged, and its crew row of none, three and six helpers, ${tileDesign ?? design}, ${theme}`, async () => {
      needsBaselines(`${prefix}${suffix}`);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('huddle-gallery'));
      try {
        if (tileDesign !== undefined) {
          await window.evaluate((picked) => {
            localStorage.setItem('agent-board.tile-design', picked);
            location.reload();
          }, tileDesign);
          await expect(window.getByTestId('huddle-merged').locator(`[data-tile-design="${tileDesign}"]`).first()).toBeVisible();
        }
        const gallery = window.getByTestId('huddle-gallery');
        // Each design draws a huddle as its chat's agent tile, a helper's ask rolled up on it: who asks and what, in a line
        // that keeps its room, and a button that answers that helper.
        await expect(gallery.locator('[data-huddle]')).toHaveCount(6);
        // Its helpers as robots before its button: needing you, the one that asks and a "+2" beside Answer; none with no
        // helpers; six, two robots and a "+4".
        await expect(crewOf(window, 'needs-you').getByTestId('huddle-crew-robot')).toHaveCount(1);
        await expect(crewOf(window, 'needs-you').getByTestId('huddle-crew-robot')).toHaveAttribute('data-state', 'you');
        await expect(window.getByTestId('huddle-no-helpers').getByTestId('huddle-crew')).toHaveCount(0);
        await expect(crewOf(window, 'six-helpers').getByTestId('huddle-crew-robot')).toHaveCount(2);
        await expect(crewOf(window, 'six-helpers').locator('[data-crew-more="full"]')).toHaveText('+4');
        const needsYou = window.getByTestId('huddle-needs-you');
        // Classic's own tile, not a glance design drawn over it.
        const classic = design === 'classic' && tileDesign === undefined;
        if (classic) {
          await expect(needsYou.getByTestId('tile-act')).toHaveText('Answer');
          // Needing you, its title keeps at least half its head beside the buttons, on one line.
          const head = await needsYou.locator('.hybrid-tile-head').boundingBox();
          const title = await needsYou.locator('.hybrid-tile-head .hybrid-tile-name').boundingBox();
          expect(title!.width).toBeGreaterThanOrEqual(head!.width / 2);
          // Ready to merge stands up; only the merged one lies flat.
          await expect(window.getByTestId('huddle-ready-to-merge').getByTestId('tile-act')).toHaveText('Merge');
          await expect(window.getByTestId('huddle-ready-to-merge').getByTestId('agent-tile')).not.toHaveAttribute('data-flat');
          await expect(window.getByTestId('huddle-merged').getByTestId('agent-tile')).toHaveAttribute('data-flat', 'true');
        }
        // Every design rolls up the huddle's own ask in Classic's words and button: Ready to merge with Merge, and a
        // merged Done; neither reads as needing the user.
        const merge = window.getByTestId('huddle-ready-to-merge');
        await expect(merge).toContainText('Ready to merge');
        await expect(merge.getByTestId('tile-act')).toHaveText('Merge');
        await expect(merge).not.toContainText('Needs you');
        const merged = window.getByTestId('huddle-merged');
        await expect(merged).toContainText('Done');
        await expect(merged).toContainText('Merged as #645.');
        await expect(merged).not.toContainText('Needs you');
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        // As shot: the line naming who asks shows whole above its footer, which keeps its button on the state's row.
        const asks = needsYou.getByText(/Its builder asks: /);
        await expect(asks).toBeVisible();
        if (classic) {
          const line = (await asks.boundingBox())!;
          const mark = (await needsYou.getByTestId('tile-mark').boundingBox())!;
          const act = (await needsYou.getByTestId('tile-act').boundingBox())!;
          expect(line.y + line.height).toBeLessThanOrEqual(mark.y);
          expect(Math.abs(act.y + act.height / 2 - (mark.y + mark.height / 2))).toBeLessThan(mark.height / 2);
          // Squeezed, its time gives way before its state word: the word is cut only once its time has gone.
          const squeeze = await needsYou.getByTestId('tile-mark').evaluate((mark) => {
            const word = mark.querySelector('.hybrid-tile-word')!;
            return { word: word.clientWidth, wordText: word.scrollWidth, when: mark.querySelector('.hybrid-tile-when')?.clientWidth ?? 0 };
          });
          expect.soft(squeeze.wordText <= squeeze.word || squeeze.when === 0, JSON.stringify(squeeze)).toBe(true);
        }
        await expect.soft(gallery).toHaveScreenshot(`${prefix}${suffix}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

for (const { design, zoomed } of DESIGNS) {
  for (const { theme, suffix } of THEMES) {
    test(`a huddle's own board, zoomed into: its chat with a box to message it and its one button, its helpers as tiles, a note, the breadcrumb and its watches' news, ${design}, ${theme}`, async () => {
      needsBaselines(`${zoomed}${suffix}`);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('huddle-board-gallery'));
      try {
        const gallery = window.getByTestId('huddle-board-gallery');
        await gallery.scrollIntoViewIfNeeded();
        await expect(gallery.getByTestId('huddle-board-crumb')).toContainText('ACME-726');
        await expect(gallery.getByTestId('huddle-board-back')).toHaveText('My board');
        await expect(gallery.getByTestId('huddle-board-watches').getByTestId('huddle-watch-icon')).toHaveCount(2);
        await expect(gallery.getByTestId('huddle-board-chat').getByTestId('huddle-board-open')).toHaveText('Open');
        await expect(gallery.getByTestId('huddle-board-chat').getByRole('textbox', { name: 'Message to the agent' })).toHaveAttribute('placeholder', 'Message the huddle…');
        await expect(gallery.getByTestId('huddle-board-helper')).toHaveCount(3);
        await expect(gallery.getByText('sam: make the dot 8 px on dark.')).toBeVisible();
        // The minimap is always on a still board: shot once it draws the chat, the three helpers and the note.
        await expect(gallery.locator('.board-minimap .react-flow__minimap-node')).toHaveCount(5);
        await pinFonts(window);
        await ignorePointer(window);
        await settle(window);
        await expect.soft(gallery).toHaveScreenshot(`${zoomed}${suffix}.png`, SHOT);
      } finally {
        await app.close();
        await removeDataDir(dataDir);
      }
    });
  }
}

for (const { theme, suffix } of THEMES) {
  test(`a huddle pop-up's one row of tabs: its Board, its chat underlined as the tab it came from, a tab for each helper with the ended one last, the one that asks amber, the reviewer on with its ⋯ and no ×; and the row folded into "+n", ${theme}`, async () => {
    needsBaselines(`huddle-popup-row${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, gallerySection('huddle-popup-row-gallery'));
    try {
      const gallery = window.getByTestId('huddle-popup-row-gallery');
      await gallery.scrollIntoViewIfNeeded();
      const wide = gallery.getByTestId('huddle-popup-row-wide');
      const narrow = gallery.getByTestId('huddle-popup-row-narrow');
      const tab = (row: typeof wide, key: string) => row.locator(`[data-testid="session-tab"][data-tab="${key}"]`);
      await expect(wide.getByTestId('session-tab')).toHaveCount(5);
      expect(await wide.getByTestId('session-tab').evaluateAll((tabs) => tabs.map((each) => each.getAttribute('data-tab')))).toEqual(['board', 'huddle-you', 'huddle-you-build', 'huddle-you-review', 'huddle-you-design']);
      await expect(wide.getByRole('button', { name: /^Close / })).toHaveCount(0);
      await expect(tab(wide, 'huddle-you-review')).toHaveAttribute('data-active', 'true');
      await expect(tab(wide, 'huddle-you-review').getByTestId('agent-popup-tab-more')).toBeVisible();
      await expect(tab(wide, 'huddle-you')).toHaveAttribute('data-from', 'true');
      await expect(tab(wide, 'huddle-you-build')).toHaveAttribute('data-ask', 'true');
      await expect(wide.getByTestId('agent-popup-more')).toHaveCount(0);
      // Folded from the right: the Board, the tab that's on and the amber one stay, and none is clipped.
      await expect(narrow.getByTestId('agent-popup-more')).toHaveText(/^\+\d/);
      await expect(tab(narrow, 'board')).toBeVisible();
      await expect(tab(narrow, 'huddle-you-review')).toBeVisible();
      await expect(tab(narrow, 'huddle-you-build')).toBeVisible();
      expect(await narrow.locator('.session-tabs-list').evaluate((list) => list.scrollWidth <= list.clientWidth)).toBe(true);
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      await expect.soft(gallery).toHaveScreenshot(`huddle-popup-row${suffix}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}
