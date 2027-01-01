import { expect } from '@playwright/test';
import { onTop, overlap, wordsBox } from '../board-helpers.ts';
import { test, removeDataDir, tempDataDir } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery, gallerySection, shootAtRest } from './shared.ts';

test.use({ viewport: null });

/** One on the board: close to, with Whiteboard marks on, empty, from further and further out, then made narrow and as small as it goes. */
const FRAMES = ['full', 'marks', 'empty', 'empty-least', 'named', 'icon', 'slim', 'least'] as const;

for (const { theme, suffix } of THEMES) {
  test(`a whiteboard: its tab, chip and tile with a dot as an agent writes, its sheet with every kind on it, narrow, and empty, ${theme}`, async () => {
    needsBaselines(`whiteboard-open-section${suffix}`, `whiteboard-narrow-history${suffix}`, `whiteboard-tabs${suffix}`, `whiteboard-chips${suffix}`, `whiteboard-tile${suffix}`, `whiteboard-drawn${suffix}`, `whiteboard-narrow${suffix}`, `whiteboard-blank${suffix}`, `whiteboard-picked${suffix}`, `whiteboard-several${suffix}`, `whiteboard-narrow-picked${suffix}`, `whiteboard-preview${suffix}`, `whiteboard-history${suffix}`, `whiteboard-presented${suffix}`, `whiteboard-left-behind${suffix}`, `whiteboard-asking${suffix}`, ...FRAMES.map((frame) => `whiteboard-frame-${frame}${suffix}`));
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, gallerySection('whiteboard-gallery'));
    try {
      const gallery = window.getByTestId('whiteboard-gallery');
      const [tabs, chips, tile, drawn, narrow, blank] = ['tabs', 'chips', 'tile', 'drawn', 'narrow', 'blank'].map((part) => gallery.getByTestId(`whiteboard-${part}`)) as [typeof gallery, typeof gallery, typeof gallery, typeof gallery, typeof gallery, typeof gallery];
      // The dot is only on the one being written on.
      await expect(tabs.getByTestId('whiteboard-writing')).toHaveCount(1);
      await expect(chips.getByTestId('tile-whiteboard')).toHaveCount(4);
      await expect(chips.getByTestId('whiteboard-writing')).toHaveCount(3);
      // A tile cuts its chip off at the edge, so the dot is inside it.
      const [chip, dot] = await Promise.all([tile.getByTestId('tile-whiteboard').boundingBox(), tile.getByTestId('whiteboard-writing').boundingBox()]);
      expect(dot!.x).toBeGreaterThan(chip!.x);
      expect(dot!.x + dot!.width).toBeLessThan(chip!.x + chip!.width);
      expect(dot!.y).toBeGreaterThan(chip!.y);
      expect(dot!.y + dot!.height).toBeLessThan(chip!.y + chip!.height);
      // Each sheet's dots are its own pattern: a page uses the first of two with one id, whichever canvas it is from.
      for (const sheet of [drawn, narrow, blank]) {
        const own = await sheet.locator('.react-flow__background').evaluate((ground) => {
          const pattern = ground.querySelector('pattern')!;
          return document.querySelector(`pattern[id="${pattern.id}"]`) === pattern && ground.querySelector('rect')!.getAttribute('fill') === `url(#${pattern.id})`;
        });
        expect(own).toBe(true);
      }
      // What an agent wrote is text, never markup; an agent that has gone is named but can't be gone to.
      await expect(drawn.getByTestId('whiteboard-block')).toHaveCount(3);
      await expect(drawn.locator('.whiteboard-card-body b')).toHaveCount(0);
      for (const sheet of [drawn, narrow]) await expect.poll(() => sheet.getByRole('img', { name: 'Mermaid diagram' }).evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
      await expect(drawn.locator('button.whiteboard-agent')).toHaveCount(1);
      await expect(drawn.locator('.react-flow__edge')).toHaveCount(2);
      // A shape too short for its text is drawn tall enough for it, though nothing is saved.
      const label = drawn.locator('.react-flow__node', { hasText: 'Settled at the end' }).locator('.shape-label');
      await expect.poll(() => label.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
      // A section is drawn at its angle, as every kind is.
      await expect(drawn.locator('.item-rotor[data-rotated]', { hasText: 'Later' })).toHaveCSS('rotate', '-4deg');
      await expect(drawn.locator('.sticky-link')).toHaveCSS('pointer-events', 'auto');
      // What was deleted as it was changed says it was kept, and no more than fits over it.
      await expect(drawn.getByTestId('whiteboard-mark')).toHaveText('Kept', { useInnerText: true });
      await expect(drawn.getByTestId('whiteboard-mark')).toHaveAttribute('title', 'Old reviewer deleted this; a later change put it back');
      // It is fitted to a narrow sheet, all of it in sight.
      const [sheet, section] = await Promise.all([narrow.boundingBox(), narrow.getByTestId('whiteboard-section').first().boundingBox()]);
      expect(section!.x).toBeGreaterThanOrEqual(sheet!.x);
      expect(section!.x + section!.width).toBeLessThanOrEqual(sheet!.x + sheet!.width);
      // Who drew it is named over the drawing there, not on it.
      const names = narrow.getByTestId('whiteboard-signature-line');
      await expect(names).toHaveText('Implementer & Reviewer & you');
      // Its history is folded to an icon among its tools, all in one row.
      await expect(narrow.getByTestId('whiteboard-history')).toHaveCount(0);
      const row = narrow.getByTestId('whiteboard-toolbar').getByRole('button');
      expect((await row.first().boundingBox())!.y).toBe((await row.last().boundingBox())!.y);
      expect(overlap((await names.boundingBox())!, section!)).toBe(false);
      await expect(blank.getByTestId('whiteboard-empty')).toContainText('Draw here, or start with');
      await pinFonts(window);
      let heed = await ignorePointer(window);
      await settle(window);
      // In a narrow sheet too it hides nothing beside its thing.
      const kept = (await narrow.getByTestId('whiteboard-mark').boundingBox())!;
      for (const beside of [narrow.locator('.react-flow__node-pen'), narrow.locator('.react-flow__node', { hasText: 'Settled at the end' })]) {
        expect(overlap(kept, (await beside.boundingBox())!)).toBe(false);
      }
      for (const [part, name] of [[tabs, 'tabs'], [chips, 'chips'], [tile, 'tile'], [drawn, 'drawn'], [narrow, 'narrow'], [blank, 'blank']] as const) {
        await part.scrollIntoViewIfNeeded();
        await expect.soft(part).toHaveScreenshot(`whiteboard-${name}${suffix}.png`, SHOT);
      }
      // A tile's picture of it names its sections and who drew it, and has nothing to press over it.
      const preview = gallery.getByTestId('whiteboard-preview');
      await expect(preview.getByTestId('whiteboard-section-names')).toHaveText('SketchLater');
      await expect(preview.getByTestId('whiteboard-signature-line')).toHaveText('Implementer & Reviewer & you');
      await expect(preview.getByRole('toolbar')).toHaveCount(0);
      await preview.scrollIntoViewIfNeeded();
      await expect.soft(preview).toHaveScreenshot(`whiteboard-preview${suffix}.png`, SHOT);
      for (const name of FRAMES) {
        const frame = gallery.getByTestId(`whiteboard-frame-${name}`);
        await expect(frame.getByTestId('whiteboard-sheet')).toHaveCount(name === 'icon' ? 0 : 1);
        await expect(frame.getByTestId('whiteboard-signature-line')).toHaveCount(name === 'marks' ? 1 : 0);
        await frame.scrollIntoViewIfNeeded();
        await expect.soft(frame).toHaveScreenshot(`whiteboard-frame-${name}${suffix}.png`, SHOT);
      }
      // Made smaller, the huddle's name gives way first: the whiteboard's own is whole, and its button is inside it.
      for (const name of ['slim', 'least']) {
        const frame = gallery.getByTestId(`whiteboard-frame-${name}`);
        // Measured exactly: scrollWidth is rounded, and a title short by a fraction of a pixel already ends in an ellipsis.
        const cut = await frame.locator('.whiteboard-frame-title').evaluate((title) => {
          const text = document.createRange();
          text.selectNodeContents(title);
          return text.getBoundingClientRect().width - title.getBoundingClientRect().width;
        });
        expect(cut).toBeLessThan(0.02);
        const [edge, chip, open] = await Promise.all([frame.boundingBox(), frame.getByTestId('whiteboard-frame-huddle').boundingBox(), frame.getByRole('button', { name: 'Open full-size' }).boundingBox()]);
        expect(chip!.width).toBeGreaterThan(0);
        expect(chip!.x + chip!.width).toBeLessThanOrEqual(open!.x);
        expect(open!.x + open!.width).toBeLessThanOrEqual(edge!.x + edge!.width);
      }
      // The ways to start a blank one all fit in the smallest frame.
      const least = gallery.getByTestId('whiteboard-frame-empty-least');
      const body = (await least.locator('.whiteboard-frame-body').boundingBox())!;
      await expect(least.locator('.whiteboard-starts').getByRole('button')).toHaveCount(3);
      for (const part of await least.locator('.whiteboard-starts > *').all()) {
        const box = (await part.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(body.y);
        expect(box.y + box.height).toBeLessThanOrEqual(body.y + body.height);
      }
      const asking = gallery.getByTestId('whiteboard-asking');
      await asking.scrollIntoViewIfNeeded();
      await expect.soft(asking).toHaveScreenshot(`whiteboard-asking${suffix}.png`, SHOT);
      const leftBehind = gallery.getByTestId('whiteboard-left-behind');
      await leftBehind.scrollIntoViewIfNeeded();
      await expect.soft(leftBehind).toHaveScreenshot(`whiteboard-left-behind${suffix}.png`, SHOT);
      // A change picked in the history says what it did and outlines it; a thing hovered says who drew it, and when.
      await heed();
      await drawn.scrollIntoViewIfNeeded();
      const history = drawn.getByTestId('whiteboard-history');
      const undo = history.getByRole('button', { name: 'Undo this change' });
      await expect(history.getByRole('tab')).toHaveCount(8);
      await expect(undo).toHaveCount(0);
      await history.getByRole('tab').nth(3).click();
      await expect(history.getByTestId('whiteboard-history-says')).toHaveText('21:04 · Reviewer added Refunds');
      await expect(undo).toBeDisabled();
      await history.getByRole('tab').nth(1).click();
      await expect(history.getByTestId('whiteboard-history-says')).toHaveText('21:02 · Implementer added Shop, Payments and charge');
      await expect(undo).toBeEnabled();
      // Both shapes boxed, and the line between them ringed along its own way, so its ring crosses neither box.
      await expect(drawn.getByTestId('whiteboard-outline')).toHaveCount(2);
      await expect(drawn.getByTestId('connector-ring')).toHaveCount(1);
      await drawn.getByTestId('sticky').first().hover();
      await expect(drawn.getByTestId('whiteboard-drawn-by')).toHaveText('Reviewer, 21:04');
      // The corner and the tools keep off each other.
      const signed = (await drawn.getByTestId('whiteboard-signature').boundingBox())!;
      expect(overlap(signed, (await drawn.getByTestId('whiteboard-toolbar').boundingBox())!)).toBe(false);
      expect(overlap(signed, (await drawn.getByTestId('whiteboard-section').first().boundingBox())!)).toBe(false);
      await expect.soft(drawn).toHaveScreenshot(`whiteboard-history${suffix}.png`, SHOT);
      await history.getByRole('tab').nth(1).click();
      await expect(drawn.getByTestId('whiteboard-outline')).toHaveCount(0);
      await expect(drawn.getByTestId('connector-ring')).toHaveCount(0);
      // Presented: the section alone, with no tools.
      await drawn.getByRole('button', { name: 'Present' }).click();
      await expect(drawn.getByTestId('whiteboard-present-bar')).toContainText('Sketch 1 of 2');
      await expect(drawn.getByTestId('whiteboard-toolbar')).toHaveCount(0);
      await shootAtRest(window, drawn, `whiteboard-presented${suffix}.png`);
      await drawn.getByRole('button', { name: 'Stop presenting' }).click();
      // The whole of it again, as it opened.
      const sketch = drawn.getByTestId('whiteboard-sections').getByRole('button', { name: 'Sketch' });
      await expect(sketch).toHaveAttribute('aria-pressed', 'true');
      await shootAtRest(window, drawn.getByTestId('whiteboard-sections'), `whiteboard-open-section${suffix}.png`);
      await sketch.click();
      await expect(sketch).toHaveAttribute('aria-pressed', 'false');
      // A section picked by its title: its handles and its bar, with the sheet's tools.
      await heed();
      await drawn.scrollIntoViewIfNeeded();
      await drawn.getByTestId('whiteboard-section').first().locator('.whiteboard-section-title').click({ position: { x: 12, y: 12 } });
      await expect(drawn.locator('.react-flow__node-section.selected')).toHaveCount(1);
      await expect(drawn.getByRole('button', { name: 'Delete' })).toBeVisible();
      heed = await ignorePointer(window);
      await settle(window);
      await expect.soft(drawn).toHaveScreenshot(`whiteboard-picked${suffix}.png`, SHOT);
      // With no room over it its bar is under it, covering nothing in it, and clear of the tools.
      const [under, over, below] = await Promise.all([drawn.locator('.sticky-toolbar').boundingBox(), drawn.getByTestId('whiteboard-section').first().boundingBox(), drawn.getByTestId('whiteboard-toolbar').boundingBox()]);
      expect(under!.y).toBeGreaterThanOrEqual(over!.y + over!.height);
      expect(under!.y + under!.height).toBeLessThanOrEqual(below!.y);
      // So a second click on its title renames it.
      await heed();
      const title = drawn.getByTestId('whiteboard-section').first().locator('.whiteboard-section-title');
      expect(overlap((await drawn.locator('.sticky-toolbar').boundingBox())!, await wordsBox(title))).toBe(false);
      await title.dblclick({ position: { x: 12, y: 12 } });
      await expect(drawn.getByRole('textbox', { name: 'Section title' })).toBeFocused();
      await window.keyboard.press('Escape');
      // Two picked: one box round both, saying what they are.
      await drawn.getByTestId('shape').first().click();
      await drawn.getByTestId('whiteboard-sheet').focus();
      await drawn.getByTestId('shape').nth(2).click({ modifiers: ['Shift'] });
      await expect(drawn.getByTestId('selection-label')).toHaveText('2 selected · 2 shapes');
      heed = await ignorePointer(window);
      await settle(window);
      await expect.soft(drawn).toHaveScreenshot(`whiteboard-several${suffix}.png`, SHOT);
      // Closer in, there is room over it to say who deleted it.
      await heed();
      await drawn.getByTestId('whiteboard-mark').hover();
      await window.keyboard.down('Control');
      await window.mouse.wheel(0, -100);
      await window.keyboard.up('Control');
      await expect(drawn.getByTestId('whiteboard-mark')).toHaveText('Kept · deleted by Old reviewer', { useInnerText: true });
      // A shape picked in a narrow sheet: its bar is one row, and all of it shows, clear of the shape and of the tools.
      await narrow.scrollIntoViewIfNeeded();
      await narrow.getByTestId('shape').first().click();
      const bar = narrow.getByRole('toolbar', { name: 'Shape style' });
      await expect(bar).toBeVisible();
      const picked = narrow.getByTestId('shape').first();
      // A group's choices open away from the shape they change.
      await bar.getByRole('button', { name: 'Fill', exact: true }).click();
      const fills = window.getByRole('dialog', { name: 'Fill' });
      await expect(fills.getByRole('button', { name: 'No fill' })).toBeVisible();
      expect(overlap((await fills.boundingBox())!, (await picked.boundingBox())!)).toBe(false);
      await window.keyboard.press('Escape');
      await expect(fills).toHaveCount(0);
      await narrow.getByTestId('whiteboard-sheet').focus();
      // The handle that turns it shows whole, over the chip under it.
      const turn = narrow.getByTestId('rotate-handle');
      expect(overlap((await turn.boundingBox())!, (await narrow.locator('.react-flow__node-agent').first().boundingBox())!)).toBe(true);
      expect(await onTop(turn)).toBe(true);
      heed = await ignorePointer(window);
      await settle(window);
      const [inside, paper, tools, shape] = await Promise.all([bar.boundingBox(), narrow.boundingBox(), narrow.getByTestId('whiteboard-toolbar').boundingBox(), picked.boundingBox()]);
      expect(overlap(inside!, shape!)).toBe(false);
      expect(inside!.x).toBeGreaterThanOrEqual(paper!.x);
      expect(inside!.x + inside!.width).toBeLessThanOrEqual(paper!.x + paper!.width);
      expect(inside!.y).toBeGreaterThanOrEqual(paper!.y);
      expect(inside!.y + inside!.height).toBeLessThanOrEqual(tools!.y);
      // Who drew it gives its place to the bar.
      await expect(names).toHaveCount(0);
      await expect.soft(narrow).toHaveScreenshot(`whiteboard-narrow-picked${suffix}.png`, SHOT);
      // Its history, unfolded, has the tools' place, until it is folded again.
      await heed();
      // Off the shape's bar first, so the shape isn't still the one hovered once its bar has gone.
      const unfold = narrow.getByRole('button', { name: 'History', exact: true });
      await unfold.hover();
      await narrow.getByTestId('whiteboard-sheet').focus();
      await window.keyboard.press('Escape');
      await expect(names).toBeVisible();
      await unfold.click();
      await expect(narrow.getByTestId('whiteboard-toolbar')).toHaveCount(0);
      const fold = narrow.getByRole('button', { name: 'Hide the history' });
      await expect(fold).toBeFocused();
      await narrow.getByTestId('whiteboard-history').getByRole('tab').nth(1).click();
      await expect(narrow.getByRole('button', { name: 'Undo this change' })).toBeEnabled();
      await shootAtRest(window, narrow, `whiteboard-narrow-history${suffix}.png`);
      await fold.click();
      await expect(narrow.getByTestId('whiteboard-history')).toHaveCount(0);
      await expect(narrow.getByTestId('whiteboard-outline')).toHaveCount(0);
      await expect(unfold).toBeFocused();
      const widen = (width: number) => narrow.evaluate((frame, to) => void ((frame as HTMLElement).style.width = `${to}px`), width);
      // Made narrow with a change picked, it still says which, and unpicking it leaves the focus on its tick.
      const tick = narrow.getByTestId('whiteboard-history').getByRole('tab').nth(1);
      await widen(700);
      await tick.click();
      await widen(482);
      await expect(fold).toBeVisible();
      await tick.click();
      await expect(tick).toHaveAttribute('aria-selected', 'false');
      await expect(tick).toBeFocused();
      // Made narrow with a tool in hand, it shows its tools, and which that is.
      await widen(700);
      const pen = narrow.getByTestId('whiteboard-toolbar').getByRole('button', { name: 'Pen', exact: true });
      await pen.click();
      await widen(482);
      await expect(fold).toHaveCount(0);
      await expect(pen).toHaveAttribute('aria-pressed', 'true');
      await pen.click();
      // Narrower than its tools, as beside another pane: they take two rows, and none is cut off.
      await widen(360);
      const [slim, rows] = await Promise.all([narrow.boundingBox(), narrow.getByTestId('whiteboard-toolbar').boundingBox()]);
      expect(slim!.width).toBeLessThan(400);
      expect(rows!.x).toBeGreaterThanOrEqual(slim!.x);
      expect(rows!.x + rows!.width).toBeLessThanOrEqual(slim!.x + slim!.width);
      for (const tool of await narrow.getByTestId('whiteboard-toolbar').getByRole('button').all()) {
        const box = (await tool.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(rows!.x);
        expect(box.x + box.width).toBeLessThanOrEqual(rows!.x + rows!.width);
      }
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });

  test(`a whiteboard's Mermaid block picked, and mistyped, the shapes one became, and a narrow sheet's More menu, ${theme}`, async () => {
    needsBaselines(...['mermaid-picked', 'mermaid-mistake', 'converted', 'converted-asking', 'more'].map((part) => `whiteboard-${part}${suffix}`));
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, gallerySection('whiteboard-gallery'));
    try {
      // The daemon has none of the gallery's whiteboards, so what is typed is left on its way there.
      await app.evaluate(({ ipcMain }) => {
        // Held here, as Electron fails a call whose promise is garbage collected ("reply was never sent").
        const unanswered: unknown[] = [];
        Object.assign(globalThis, { unanswered });
        ipcMain.removeHandler('whiteboard:change');
        ipcMain.handle('whiteboard:change', () => new Promise((resolve) => unanswered.push(resolve)));
      });
      const gallery = window.getByTestId('whiteboard-gallery');
      const [mermaid, converted, narrow] = ['one-block', 'converted', 'narrow'].map((part) => gallery.getByTestId(`whiteboard-${part}`)) as [typeof gallery, typeof gallery, typeof gallery];
      const shoot = async (part: typeof gallery, name: string) => {
        await shootAtRest(window, part, `whiteboard-${name}${suffix}.png`);
      };
      await pinFonts(window);

      // Picked, its buttons come over the foot of the drawing, which stays as it was.
      const drawing = mermaid.getByRole('img', { name: 'Mermaid diagram' });
      await expect.poll(() => drawing.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
      await mermaid.scrollIntoViewIfNeeded();
      const before = await drawing.boundingBox();
      await drawing.click();
      await expect(mermaid.getByRole('button', { name: 'Convert to shapes' })).toBeEnabled();
      expect(await drawing.boundingBox()).toEqual(before);
      await shoot(mermaid, 'mermaid-picked');

      // A mistake is said once typing rests, over the last drawing that worked.
      await mermaid.getByRole('button', { name: 'Split' }).click();
      const source = mermaid.getByRole('textbox', { name: 'Mermaid source' });
      await expect(source).toBeFocused();
      await source.press('End');
      await window.keyboard.type('\n  ship -->');
      await expect(mermaid.locator('.whiteboard-mermaid-error')).toContainText('There’s a mistake in the source. This is the last drawing that worked.');
      await expect(drawing).toBeVisible();
      await shoot(mermaid, 'mermaid-mistake');
      await window.keyboard.press('Escape');

      // The shapes one became: their bar, and what it asks, all of it on a narrow sheet.
      await converted.scrollIntoViewIfNeeded();
      await converted.getByTestId('shape').first().click();
      const bar = converted.getByRole('group', { name: 'Shapes made from Mermaid' });
      await expect(bar).toBeVisible();
      await shoot(converted, 'converted');
      await bar.getByRole('button', { name: 'Back to Mermaid…' }).click();
      await expect(bar.getByRole('alert')).toContainText('That includes 3 shapes and 2 lines others added or changed.');
      // Grown by the question, it is moved clear of the tools.
      const toolsTop = (await converted.getByRole('toolbar', { name: 'Drawing tools' }).boundingBox())!.y;
      await expect.poll(() => bar.evaluate((box) => box.getBoundingClientRect().bottom)).toBeLessThanOrEqual(toolsTop);
      // The bar has a widest size its words could run past, so each part is measured: the bar is on the sheet, and they are in the bar.
      const [paper, asking] = [(await converted.boundingBox())!, (await bar.boundingBox())!];
      expect(asking.x).toBeGreaterThanOrEqual(paper.x);
      expect(asking.x + asking.width).toBeLessThanOrEqual(paper.x + paper.width);
      for (const part of [bar.getByRole('alert'), ...(await bar.getByRole('button').all())]) {
        const { x, width } = (await part.boundingBox())!;
        expect(x).toBeGreaterThanOrEqual(asking.x);
        expect(x + width).toBeLessThanOrEqual(asking.x + asking.width);
      }
      await shoot(converted, 'converted-asking');

      await narrow.scrollIntoViewIfNeeded();
      await narrow.getByRole('button', { name: 'More tools' }).click();
      const menu = window.getByRole('menu');
      await expect(menu.getByRole('menuitemradio', { name: /^Mermaid/ })).toBeVisible();
      await shoot(menu, 'more');
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

for (const { theme, suffix } of THEMES) {
  test(`a whiteboard's export menu, with what of it to export over what that can be, ${theme}`, async () => {
    needsBaselines(`whiteboard-export-menu${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, gallerySection('whiteboard-gallery'));
    try {
      const gallery = window.getByTestId('whiteboard-gallery');
      await expect(gallery.getByTestId('whiteboard-drawn').getByTestId('whiteboard-block')).toHaveCount(3);
      await gallery.getByTestId('whiteboard-export').getByRole('button', { name: 'Export' }).press('Enter');
      const menu = window.getByRole('menu');
      // The arrow keys and Space pick how much, and it stays open.
      await expect(menu.getByRole('menuitemradio', { name: 'Whole whiteboard' })).toBeFocused();
      await window.keyboard.press('ArrowDown');
      await window.keyboard.press('Space');
      await expect(menu.getByRole('menuitemradio', { name: 'Section: Sketch' })).toHaveAttribute('aria-checked', 'true');
      await shootAtRest(window, menu, `whiteboard-export-menu${suffix}.png`);
    } finally {
      await app.close();
      removeDataDir(dataDir);
    }
  });
}
