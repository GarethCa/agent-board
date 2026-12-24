import { expect } from '@playwright/test';
import { onTop, overlap, wordsBox } from '../board-helpers.ts';
import { test, removeDataDir, tempDataDir } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery, gallerySection } from './shared.ts';

test.use({ viewport: null });

/** One on the board: close to, with Show marks on, empty, from further and further out, then made narrow and as small as it goes. */
const FRAMES = ['full', 'marks', 'empty', 'named', 'icon', 'slim', 'least'] as const;

const DESIGNS = [
  { design: 'classic', prefix: 'whiteboard' },
  { design: 'simplified', prefix: 'simplified-whiteboard' },
] as const;

for (const { design, prefix } of DESIGNS) {
  for (const { theme, suffix } of THEMES) {
    test(`a whiteboard: its tab, chip and tile with a dot as an agent writes, its sheet with every kind on it, narrow, and empty, ${design}, ${theme}`, async () => {
      needsBaselines(`${prefix}-open-section${suffix}`, `${prefix}-narrow-history${suffix}`, `${prefix}-tabs${suffix}`, `${prefix}-chips${suffix}`, `${prefix}-tile${suffix}`, `${prefix}-drawn${suffix}`, `${prefix}-narrow${suffix}`, `${prefix}-blank${suffix}`, `${prefix}-picked${suffix}`, `${prefix}-several${suffix}`, `${prefix}-narrow-picked${suffix}`, `${prefix}-preview${suffix}`, `${prefix}-history${suffix}`, `${prefix}-presented${suffix}`, `${prefix}-left-behind${suffix}`, ...FRAMES.map((frame) => `${prefix}-frame-${frame}${suffix}`));
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('whiteboard-gallery'));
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
        await expect(blank.getByTestId('whiteboard-empty')).toContainText('Draw with the tools below, or ask an agent');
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
          await expect.soft(part).toHaveScreenshot(`${prefix}-${name}${suffix}.png`, SHOT);
        }
        // A tile's picture of it names its sections and who drew it, and has nothing to press over it.
        const preview = gallery.getByTestId('whiteboard-preview');
        await expect(preview.getByTestId('whiteboard-section-names')).toHaveText('SketchLater');
        await expect(preview.getByTestId('whiteboard-signature-line')).toHaveText('Implementer & Reviewer & you');
        await expect(preview.getByRole('toolbar')).toHaveCount(0);
        await preview.scrollIntoViewIfNeeded();
        await expect.soft(preview).toHaveScreenshot(`${prefix}-preview${suffix}.png`, SHOT);
        for (const name of FRAMES) {
          const frame = gallery.getByTestId(`whiteboard-frame-${name}`);
          await expect(frame.getByTestId('whiteboard-sheet')).toHaveCount(name === 'icon' ? 0 : 1);
          await expect(frame.getByTestId('whiteboard-signature-line')).toHaveCount(name === 'marks' ? 1 : 0);
          await frame.scrollIntoViewIfNeeded();
          await expect.soft(frame).toHaveScreenshot(`${prefix}-frame-${name}${suffix}.png`, SHOT);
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
        const leftBehind = gallery.getByTestId('whiteboard-left-behind');
        await leftBehind.scrollIntoViewIfNeeded();
        await expect.soft(leftBehind).toHaveScreenshot(`${prefix}-left-behind${suffix}.png`, SHOT);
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
        await expect.soft(drawn).toHaveScreenshot(`${prefix}-history${suffix}.png`, SHOT);
        await history.getByRole('tab').nth(1).click();
        await expect(drawn.getByTestId('whiteboard-outline')).toHaveCount(0);
        await expect(drawn.getByTestId('connector-ring')).toHaveCount(0);
        // Presented: the section alone, with no tools.
        await drawn.getByRole('button', { name: 'Present' }).click();
        await expect(drawn.getByTestId('whiteboard-present-bar')).toContainText('Sketch 1 of 2');
        await expect(drawn.getByTestId('whiteboard-toolbar')).toHaveCount(0);
        heed = await ignorePointer(window);
        await settle(window);
        await expect.soft(drawn).toHaveScreenshot(`${prefix}-presented${suffix}.png`, SHOT);
        await heed();
        await drawn.getByRole('button', { name: 'Stop presenting' }).click();
        // The whole of it again, as it opened.
        const sketch = drawn.getByTestId('whiteboard-sections').getByRole('button', { name: 'Sketch' });
        await expect(sketch).toHaveAttribute('aria-pressed', 'true');
        heed = await ignorePointer(window);
        await settle(window);
        await expect.soft(drawn.getByTestId('whiteboard-sections')).toHaveScreenshot(`${prefix}-open-section${suffix}.png`, SHOT);
        await heed();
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
        await expect.soft(drawn).toHaveScreenshot(`${prefix}-picked${suffix}.png`, SHOT);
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
        await expect.soft(drawn).toHaveScreenshot(`${prefix}-several${suffix}.png`, SHOT);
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
        await expect.soft(narrow).toHaveScreenshot(`${prefix}-narrow-picked${suffix}.png`, SHOT);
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
        heed = await ignorePointer(window);
        await settle(window);
        await expect.soft(narrow).toHaveScreenshot(`${prefix}-narrow-history${suffix}.png`, SHOT);
        await heed();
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

    test(`a whiteboard's Mermaid block picked, and mistyped, the shapes one became, and a narrow sheet's More menu, ${design}, ${theme}`, async () => {
      needsBaselines(...['mermaid-picked', 'mermaid-mistake', 'converted', 'converted-asking', 'more'].map((part) => `${prefix}-${part}${suffix}`));
      const dataDir = tempDataDir();
      const { app, window } = await launchGallery(dataDir, theme, undefined, design === 'simplified' ? { design } : {}, gallerySection('whiteboard-gallery'));
      try {
        // The daemon has none of the gallery's whiteboards, so what is typed is left on its way there.
        await app.evaluate(({ ipcMain }) => {
          ipcMain.removeHandler('whiteboard:change');
          ipcMain.handle('whiteboard:change', () => new Promise(() => {}));
        });
        const gallery = window.getByTestId('whiteboard-gallery');
        const [mermaid, converted, narrow] = ['one-block', 'converted', 'narrow'].map((part) => gallery.getByTestId(`whiteboard-${part}`)) as [typeof gallery, typeof gallery, typeof gallery];
        const shoot = async (part: typeof gallery, name: string) => {
          const heed = await ignorePointer(window);
          await settle(window);
          await expect.soft(part).toHaveScreenshot(`${prefix}-${name}${suffix}.png`, SHOT);
          await heed();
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
}
