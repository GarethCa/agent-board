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

const crewOf = (window: Page, name: string) => window.getByTestId(`huddle-${name}`).getByTestId('subagent-perch').getByTestId('huddle-crew');

for (const { design, prefix, tileDesign } of TILE_SHOTS) {
  for (const { theme, suffix } of THEMES) {
    test(`a huddle's tile: its chat's agent tile with its issue in its about line and one ask, at rest, needing you, ready to merge and merged, and its helpers perched on its top edge: none, one, two, three, six, and two beside subagents, ${tileDesign ?? design}, ${theme}`, async () => {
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
        await expect(gallery.locator('[data-huddle]')).toHaveCount(9);
        // Its helpers as robots perched on its top edge, the one that asks first; none with no helpers; six, four robots
        // and a "+2"; two helpers, then three subagents and a "+1" for the fourth.
        await expect(crewOf(window, 'needs-you').getByTestId('huddle-crew-robot')).toHaveCount(3);
        await expect(crewOf(window, 'needs-you').getByTestId('huddle-crew-robot').first()).toHaveAttribute('data-state', 'you');
        await expect(window.getByTestId('huddle-no-helpers').getByTestId('huddle-crew')).toHaveCount(0);
        await expect(crewOf(window, 'one-helper').getByTestId('huddle-crew-robot')).toHaveCount(1);
        await expect(crewOf(window, 'two-helpers').getByTestId('huddle-crew-robot')).toHaveCount(2);
        await expect(crewOf(window, 'six-helpers').getByTestId('huddle-crew-robot')).toHaveCount(4);
        await expect(crewOf(window, 'six-helpers').getByTestId('huddle-crew-more')).toHaveText('+2');
        const subagents = window.getByTestId('huddle-helpers-and-subagents').getByTestId('subagent-perch');
        await expect(subagents.getByTestId('huddle-crew-robot')).toHaveCount(2);
        await expect(subagents.locator(':scope > .subagent')).toHaveCount(3);
        await expect(subagents.getByTestId('subagent-overflow')).toHaveText('+1');
        // The footer draws no robots now: they are all on the top edge.
        await expect(gallery.locator('[data-huddle] .huddle-crew:not([data-testid="subagent-perch"] *)')).toHaveCount(0);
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
        // As shot: its word names who asks, and the line of what it asks shows whole above its footer, which keeps its
        // button on the state's row.
        await expect(needsYou).toContainText('Builder needs you');
        const asks = needsYou.getByText(/Retry the flaky check for two minutes or five\?/);
        await expect(asks).toBeVisible();
        if (classic) {
          // The word saying who needs you is whole: its age gives way first.
          expect(await needsYou.locator('.hybrid-tile-word').evaluate((word) => word.scrollWidth <= word.clientWidth)).toBe(true);
          const line = (await asks.boundingBox())!;
          const mark = (await needsYou.getByTestId('tile-mark').boundingBox())!;
          const act = (await needsYou.getByTestId('tile-act').boundingBox())!;
          expect(line.y + line.height).toBeLessThanOrEqual(mark.y);
          expect(Math.abs(act.y + act.height / 2 - (mark.y + mark.height / 2))).toBeLessThan(mark.height / 2);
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
  test(`a huddle's own board with its Builder expanded in place: the agent's expanded tile, grown where it stood, its chat, the other helpers and the note pushed aside, ${theme}`, async () => {
    needsBaselines(`huddle-board-expanded${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, gallerySection('huddle-board-expanded-gallery'));
    try {
      const gallery = window.getByTestId('huddle-board-expanded-gallery');
      await gallery.scrollIntoViewIfNeeded();
      const expanded = gallery.getByTestId('expanded-tile');
      await expect(expanded).toBeVisible();
      await expect(expanded).toHaveAttribute('data-on-huddle-board', 'true');
      await expect(expanded.getByRole('button', { name: 'Collapse', exact: true })).toBeVisible();
      // No Pin, Maximise or Pop out button, nor resize handles: on a huddle's board it is always the one size.
      await expect(expanded.getByRole('button', { name: /^(Pin|Maximise|Open the pop-up|Pop out)/ })).toHaveCount(0);
      await expect(gallery.locator('.react-flow__resize-control')).toHaveCount(0);
      await expect(gallery.getByTestId('huddle-board-chat')).toBeVisible();
      await expect(gallery.getByTestId('huddle-board-helper')).toHaveCount(2);
      await expect(gallery.getByText('sam: make the dot 8 px on dark.')).toBeVisible();
      await pinFonts(window);
      const restorePointer = await ignorePointer(window);
      await settle(window);
      // Its terminal, and the status line above it, have no session behind them here: what is round it is the point.
      const live = [expanded.getByTestId('session-terminal'), expanded.getByTestId('session-window-status')];
      await expect.soft(gallery).toHaveScreenshot(`huddle-board-expanded${suffix}.png`, { ...SHOT, mask: live });
      await restorePointer();
      // Esc collapses it, the keys left on its tile; Enter there expands it again. Each tile's corner has Expand and ⋯ alone.
      const builder = gallery.locator('.react-flow__node[data-id="member:huddle-board-build"]');
      await builder.focus();
      await window.keyboard.press('Escape');
      await expect(expanded).toHaveCount(0);
      await expect(gallery.getByTestId('huddle-board-helper')).toHaveCount(3);
      await expect(builder).toBeFocused();
      const corners = gallery.getByTestId('huddle-board-tile-corner');
      await expect(corners).toHaveCount(4);
      await expect(corners.first().getByRole('button')).toHaveCount(2);
      await expect(corners.first().getByRole('button', { name: 'Expand' })).toHaveCount(1);
      await window.keyboard.press('Enter');
      await expect(expanded).toBeVisible();
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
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
      // Every label on one line, the Board's with no character beside it too.
      const middles = await wide.locator('.session-tab-label').evaluateAll((labels) => labels.map((label) => label.getBoundingClientRect()).map(({ top, height }) => top + height / 2));
      expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(0.75);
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

// A huddle's card by what its whole crew does, in Classic, Simplified and Porthole: the word says who, the line is the
// member it speaks for, and it frosts only when its whole crew is paused.
const CREW_SHOTS = [
  { design: 'classic', prefix: 'huddle-crew-states', tileDesign: undefined },
  { design: 'simplified', prefix: 'simplified-huddle-crew-states', tileDesign: undefined },
  { design: 'classic', prefix: 'porthole-huddle-crew-states', tileDesign: 'porthole' },
] as const;

for (const { design, prefix, tileDesign } of CREW_SHOTS) {
  for (const { theme, suffix } of THEMES) {
    test(`a huddle's card by its crew: its reviewer working while its chat rests, both working, all paused and its reviewer asking, ${tileDesign ?? design}, ${theme}`, async () => {
      needsBaselines(`${prefix}${suffix}`);
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('huddle-crew-gallery'));
      try {
        if (tileDesign !== undefined) {
          await window.evaluate((picked) => {
            localStorage.setItem('agent-board.tile-design', picked);
            location.reload();
          }, tileDesign);
          await expect(window.getByTestId('crew-all-paused').locator(`[data-tile-design="${tileDesign}"]`).first()).toBeVisible();
        }
        const gallery = window.getByTestId('huddle-crew-gallery');
        const card = (name: string) => window.getByTestId(`crew-${name}`).getByTestId('agent-tile');
        // Its chat paused while its reviewer works: it says so, with the reviewer's line, and doesn't frost.
        await expect(card('builder-rests')).toContainText('Reviewer working');
        await expect(card('builder-rests')).toContainText('Reading the diff: 4 of 9 files');
        await expect(card('builder-rests')).not.toHaveClass(/tile-frosted/);
        await expect(card('both-work')).toContainText('2 working');
        await expect(card('both-work')).toContainText('Reviewer: Re-checking the retry logic');
        // Paused, and frosted, only with its whole crew paused.
        await expect(card('all-paused')).toContainText('Paused');
        await expect(card('all-paused')).toHaveClass(/tile-frosted/);
        await expect(card('reviewer-asks')).toContainText('Reviewer needs you');
        await expect(card('reviewer-asks')).toContainText('Retry the flaky check for two minutes or five?');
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

// A huddle's simulator in its pop-up: its tab alone, the phone at its largest; split beside the chat; on the board, its tab dimmed, and its huddle's Porthole and Shelf tiles; and, in light, split and in use, view only, and on the board with its device off.
for (const { theme, suffix } of THEMES) {
  test(`a huddle's simulator as a tab of its pop-up, ${theme}`, async () => {
    // In use, view only and off are drawn in light only, where a colour meant for a light page would show.
    const shots = ['alone', 'split', 'away', 'chip', ...(theme === 'light' ? ['using', 'view-only', 'away-off'] : [])];
    needsBaselines(...shots.map((shown) => `huddle-simulator-${shown}${suffix}`));
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, {}, gallerySection('huddle-simulator-gallery'));
    try {
      const gallery = window.getByTestId('huddle-simulator-gallery');
      await expect.poll(() => gallery.locator('.simulator-screen').evaluateAll((images) => images.length === 4 && images.every((image) => (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      for (const shown of shots) await expect.soft(gallery.getByTestId(`huddle-simulator-${shown}`)).toHaveScreenshot(`huddle-simulator-${shown}${suffix}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}
