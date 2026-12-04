import { expect, type Locator, type Page } from '@playwright/test';
import { zoneGrid } from '@agent-board/daemon/board-layout';
import { boardZoom, settledBox, viewSettled } from './board-helpers.ts';
import { launch, sessionWindow, setClickOpens, SHELL_ENV } from './agent-helpers.ts';
import { test, addEmptyZone, removeDataDir, tempDataDir } from './launch.ts';

type Point = { x: number; y: number };

/** The zone's size as the daemon stores it. */
const storedZone = (page: Page) =>
  page.evaluate(async () => {
    const [zone] = await window.agentBoard.zones.list();
    return { width: zone!.width, height: zone!.height, spacing: zone!.spacing };
  });

/** Adds the group `name` and `count` shells in it, each made through its tab and its session window closed. */
async function zoneWithShells(page: Page, name: string, count: number): Promise<Locator> {
  await addEmptyZone(page, name);
  const zone = page.getByTestId('zone');
  for (let made = 1; made <= count; made++) {
    await zone.getByRole('button', { name: 'New shell in zone' }).click();
    await expect(sessionWindow(page)).toHaveAttribute('data-state', 'attached');
    await page.getByRole('button', { name: 'Close session window' }).click();
    await expect(page.getByTestId('shell-tile')).toHaveCount(made);
  }
  return zone;
}

/** Two frames: what the board draws for the pointer's last move. */
const painted = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

type Side = 'right' | 'left';

/** The zone's bottom-right (or bottom-left) corner as drawn on screen, and how many animations are running on its node. */
async function corner(zone: Locator, side: Side = 'right') {
  const box = (await zone.boundingBox())!;
  const animations = await zone.evaluate((element) => element.closest('.react-flow__node')!.getAnimations().length);
  return { x: side === 'right' ? box.x + box.width : box.x, y: box.y + box.height, animations };
}

/**
 * Drags the zone's bottom-right (or bottom-left) corner through `steps` (each relative to where it was grabbed, in screen pixels), holding
 * the button, and gives where it was drawn after each, beside where the pointer would put it.
 */
async function dragCorner(page: Page, zone: Locator, steps: readonly Point[], side: Side = 'right') {
  // Done growing round anything expanded in it: the same corner twice running.
  let start = await corner(zone, side);
  await expect
    .poll(async () => {
      const was = start;
      start = await corner(zone, side);
      return was.x === start.x && was.y === start.y && start.animations === 0;
    })
    .toBe(true);
  const control = zone.locator(`.react-flow__resize-control.handle.bottom.${side}`);
  const handle = await settledBox(control);
  const at = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  // Nothing over it, such as the minimap, takes the press.
  expect(await control.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), at)).toBe(true);
  const seen: { pointer: Point; drawn: Awaited<ReturnType<typeof corner>> }[] = [];
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  for (const step of steps) {
    await page.mouse.move(at.x + step.x, at.y + step.y, { steps: 4 });
    await painted(page);
    seen.push({ pointer: { x: start.x + step.x, y: start.y + step.y }, drawn: await corner(zone, side) });
  }
  await page.mouse.up();
  return { start, seen };
}

/** Whether anything, such as the minimap or the zoom controls, is over the zone's bottom-right (or bottom-left) handle, or near it. */
async function covered(zone: Locator, side: Side = 'right') {
  const handle = zone.locator(`.react-flow__resize-control.handle.bottom.${side}`);
  const box = await settledBox(handle);
  // A press on its middle should reach it, and just past it there should be no panel (the minimap, the controls).
  return handle.evaluate((element, { x, y, side }) => {
    const beyond = document.elementFromPoint(x + (side === 'right' ? 24 : -24), y + 24);
    return !element.contains(document.elementFromPoint(x, y)) || beyond?.closest('.react-flow__panel, .react-flow__minimap') != null;
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2, side });
}

for (const expanded of [false, true]) {
  test(`a zone's corner stays under the pointer as it is resized, and it saves the size it is drawn at${expanded ? ', with a tile expanded in it' : ''}`, async () => {
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, SHELL_ENV);
    try {
      await setClickOpens(window, 'Expand in place');
      // Two, so the one beside the expanded tile is pushed aside of it.
      const zone = await zoneWithShells(window, 'Ideas', 2);
      if (expanded) {
        await window.getByTestId('shell-tile').first().dblclick();
        await expect(window.getByTestId('expanded-tile')).toHaveCount(1);
      }
      // Selected while it is in view: fitted, its tab can sit under the board menu. On the tab's kind label, as its
      // middle is one of its buttons.
      await zone.getByTestId('zone-tab').click({ position: { x: 12, y: 12 } });
      await window.getByRole('button', { name: 'Fit View' }).click();
      // Zoomed out till its bottom-right corner clears the minimap, which sits in the window's bottom-right corner.
      for (let zoomedOut = 0; zoomedOut < 4 && (await covered(zone)); zoomedOut++) {
        await window.getByRole('button', { name: 'Zoom Out' }).click();
        await viewSettled(window);
      }
      // Out, further out, back, in, and out again. Round an expanded tile, and the tile pushed aside of it, it may be
      // as small as it can go already, along either side: in, that side stops where it is.
      const { start, seen } = await dragCorner(window, zone, [
        { x: 120, y: 80 },
        { x: 240, y: 160 },
        { x: 120, y: 80 },
        { x: -40, y: -30 },
        { x: 60, y: 40 },
      ]);
      for (const [index, { pointer, drawn }] of seen.entries()) {
        const message = `step ${index + 1}: drawn at ${JSON.stringify(drawn)}, from ${JSON.stringify(start)} for ${JSON.stringify(pointer)}`;
        // Each side follows the pointer, or, held by an expanded tile, stops where it started.
        const stops = expanded && index === 3;
        expect(Math.abs(drawn.x - pointer.x) < 3 || (stops && Math.abs(drawn.x - start.x) < 3), message).toBe(true);
        expect(Math.abs(drawn.y - pointer.y) < 3 || (stops && Math.abs(drawn.y - start.y) < 3), message).toBe(true);
        // Nothing eases it after the pointer.
        expect(drawn.animations, `step ${index + 1}`).toBe(0);
      }
      // Give or take the rounding of a size the zoom scales.
      await expect
        .poll(async () => {
          const stored = await storedZone(window);
          const drawn = { width: Number(await zone.getAttribute('data-width')), height: Number(await zone.getAttribute('data-height')) };
          return Math.abs(stored.width - drawn.width) < 1 && Math.abs(stored.height - drawn.height) < 1;
        })
        .toBe(true);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

/** Where every node is drawn, by its id: for a failure's message. */
const drawnNodes = (page: Page) =>
  page.locator('.react-flow__node').evaluateAll((elements) =>
    JSON.stringify(elements.map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { id: element.getAttribute('data-id'), x, y, width, height };
    })),
  );

for (const shells of [1, 2]) {
  test(`a zone's left edge stops at the leftmost tile in it, as its bottom-left corner is dragged in, holding ${shells} shell${shells === 1 ? '' : 's'}, one expanded`, async () => {
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, SHELL_ENV);
    try {
      await setClickOpens(window, 'Expand in place');
      // With two, the one beside the expanded tile is pushed aside of it.
      const zone = await zoneWithShells(window, 'Ideas', shells);
      await window.getByTestId('shell-tile').first().dblclick();
      const expanded = window.getByTestId('expanded-tile');
      await expect(expanded).toHaveCount(1);
      await zone.getByTestId('zone-tab').click({ position: { x: 12, y: 12 } });
      await window.getByRole('button', { name: 'Fit View' }).click();
      // Zoomed out till its bottom-left corner clears the zoom controls, which sit in the window's bottom-left corner,
      // with room to grow it to the left.
      const clear = async () => {
        for (let zoomedOut = 0; zoomedOut < 4 && (await covered(zone, 'left')); zoomedOut++) {
          await window.getByRole('button', { name: 'Zoom Out' }).click();
          await viewSettled(window);
        }
      };
      await window.getByRole('button', { name: 'Zoom Out' }).click();
      await viewSettled(window);
      await clear();
      // Grown to the left first, so the expanded tile sits well in from its left edge.
      await dragCorner(window, zone, [{ x: -120, y: 0 }], 'left');
      await clear();
      const tile = await settledBox(expanded);
      const zoneLeft = (await settledBox(zone)).x;
      // The padding its spacing keeps round its tiles, on screen.
      const padding = zoneGrid((await storedZone(window)).spacing).gaps.padding * (await boardZoom(window));
      expect(tile.x - zoneLeft, 'grown to the left of the tile').toBeGreaterThan(padding + 40);
      // The leftmost tile of any kind: the expanded one, or one beside it.
      const lefts = [tile.x, ...(await Promise.all((await window.getByTestId('shell-tile').all()).map(async (each) => (await settledBox(each)).x)))];
      const leftmost = Math.min(...lefts);
      const before = await drawnNodes(window);
      // In past the leftmost tile's left edge, then further in.
      const inset = leftmost - zoneLeft;
      const { start, seen } = await dragCorner(window, zone, [{ x: inset + 40, y: 0 }, { x: inset + 120, y: 0 }], 'left');
      const after = await drawnNodes(window);
      for (const [index, { drawn }] of seen.entries()) {
        const message = `step ${index + 1}: drawn at ${JSON.stringify(drawn)}, from ${JSON.stringify(start)}, the tiles' left edges at ${JSON.stringify(lefts)}; the nodes before ${before}, after ${after}`;
        // Its left edge stops at the leftmost tile's padding: neither over it nor short of it.
        expect(Math.abs(leftmost - drawn.x - padding), message).toBeLessThan(3);
        expect(drawn.animations, message).toBe(0);
      }
      const moved = await settledBox(expanded);
      expect(Math.abs(moved.x - tile.x) < 1 && Math.abs(moved.y - tile.y) < 1, `the expanded tile moved to ${JSON.stringify(moved)}`).toBe(true);
      // It saves the size it is drawn at.
      await expect
        .poll(async () => {
          const stored = await storedZone(window);
          const drawn = { width: Number(await zone.getAttribute('data-width')), height: Number(await zone.getAttribute('data-height')) };
          return Math.abs(stored.width - drawn.width) < 1 && Math.abs(stored.height - drawn.height) < 1;
        })
        .toBe(true);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}
