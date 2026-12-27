import { expect, type Locator, type Page } from '@playwright/test';
import { TODO_PILL_SIZE } from '@agent-board/daemon/protocol';
import { createFakeGitHub, FAKE_GITHUB_STATE } from '@agent-board/tracker/testing';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { centreOf, drag, isSelected, scaleOf, settledBox, storedZone } from './board-helpers.ts';
import { launch, openSubmenu, sessionWindow, setClickOpens, SHELL_ENV, zoneNamed } from './agent-helpers.ts';
import { test, addEmptyZone, browseForZone, openAddZone, pickFolderNext, removeDataDir, stopDaemon, tempDataDir } from './launch.ts';
import { scratch } from './scratch.ts';

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };

/** The desk's dot spacing, which a zone's corner lands on with Snap to grid on (`--desk-dot-gap`). */
const GRID = 24;

/** Sets the size of the zone named `name`, as the daemon stores it. */
const resizeZone = (page: Page, name: string, width: number) =>
  page.evaluate(
    async ({ name, width }) => {
      const zone = (await window.agentBoard.zones.list()).find((one) => one.name === name)!;
      await window.agentBoard.zones.update(zone.id, { x: zone.x, y: zone.y, width, height: 200 });
    },
    { name, width },
  );

/** The first shell's place as the daemon stores it. */
const firstShellPlace = (page: Page) => page.evaluate(async () => (await window.agentBoard.shells.list())[0]!.position);

/** The first board item as the daemon stores it. */
const firstItem = (page: Page) => page.evaluate(async () => (await window.agentBoard.items.list())[0]!);

/** The zone's place on the board as drawn. */
const drawnAt = async (zone: Locator): Promise<Point> => ({
  x: Number(await zone.getAttribute('data-x')),
  y: Number(await zone.getAttribute('data-y')),
});

/** Where `inner` sits relative to `outer` on screen, in board pixels at `scale`. */
const offsetIn = (outer: Box, inner: Box, scale: number): Point => ({
  x: Math.round((inner.x - outer.x) / scale),
  y: Math.round((inner.y - outer.y) / scale),
});

/** A point on the zone's bare body, near its bottom left: checked, so a press there lands on the zone itself. */
async function bareZonePoint(page: Page, zone: Locator): Promise<Point> {
  const box = await settledBox(zone);
  const point = { x: box.x + 40, y: box.y + box.height - 30 };
  const onZone = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.classList.contains('zone') ?? false, point);
  expect(onZone, 'the point is bare zone').toBe(true);
  return point;
}

/** Drags from the middle of `what` by `by` board pixels at `scale`. */
async function dragFrom(page: Page, what: Locator, by: Point, scale: number): Promise<void> {
  const from = centreOf(await settledBox(what));
  // Pressed there, it is what the press lands on, with nothing drawn over it.
  await expect.poll(() => what.evaluate((element, at) => element.contains(document.elementFromPoint(at.x, at.y)), from)).toBe(true);
  await drag(page, from, { x: from.x + by.x * scale, y: from.y + by.y * scale });
}

/** Adds the group `name` holding a shell (made from its tab, its window closed) and a sticky note clear of it. */
async function zoneWithShellAndNote(page: Page, name: string): Promise<Locator> {
  await addEmptyZone(page, name);
  const zone = page.getByTestId('zone');
  await zone.getByRole('button', { name: 'New shell in zone' }).click();
  await expect(sessionWindow(page)).toHaveAttribute('data-state', 'attached');
  await page.getByTestId('session-window').getByRole('button', { name: 'Back to its tile' }).click();
  await expect(page.getByTestId('shell-tile')).toHaveCount(1);
  await page.evaluate(async () => {
    const [zone] = await window.agentBoard.zones.list();
    await window.agentBoard.items.create({
      kind: 'sticky',
      zoneId: zone!.id,
      x: zone!.width - 160,
      y: 60,
      width: 120,
      height: 120,
      data: { text: 'moves with it', color: '#fff3a3' },
    });
  });
  await expect(page.getByTestId('sticky')).toHaveCount(1);
  await page.getByRole('button', { name: 'Fit View' }).click();
  await page.getByRole('button', { name: 'Zoom Out' }).click();
  await settledBox(zone);
  return zone;
}

test('a zone drags by its header and by its empty body, snapped, its tile and note with it, kept across a restart; a click only selects it, a drag on what is in it moves only that, Shift drags a marquee inside it, and undo puts it back', async () => {
  const dataDir = tempDataDir();
  let { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    const zone = await zoneWithShellAndNote(window, 'Moves');
    const shell = window.getByTestId('shell-tile');
    const note = window.getByTestId('sticky');
    const tab = zone.getByTestId('zone-tab');
    const pane = window.locator('.react-flow__pane');
    const scale = await scaleOf(zone);

    // It shows it can be grabbed, its name too.
    const cursor = (one: Locator) => one.evaluate((element) => getComputedStyle(element).cursor);
    expect(await cursor(zone)).toBe('grab');
    expect(await cursor(tab.locator('.zone-tab-name'))).toBe('grab');

    // A click on its body, with nothing selected, selects it and moves nothing.
    const placed = await storedZone(window);
    await pane.click({ position: { x: 20, y: 300 } });
    await expect.poll(() => isSelected(zone)).toBe(false);
    const body = await bareZonePoint(window, zone);
    await window.mouse.click(body.x, body.y);
    await expect.poll(() => isSelected(zone)).toBe(true);
    expect(await storedZone(window)).toEqual(placed);
    expect(await drawnAt(zone)).toEqual({ x: placed.x, y: placed.y });

    // A drag that starts on what is in it moves only that: its shell, its note, a chip on its tab. Its right edge
    // resizes it, from where it is.
    const storedShell = () => firstShellPlace(window);
    const shellWas = await storedShell();
    await dragFrom(window, shell, { x: 30, y: 20 }, scale);
    await expect.poll(storedShell).not.toEqual(shellWas);
    expect(await storedZone(window)).toEqual(placed);
    const storedNote = () => firstItem(window);
    const noteWas = await storedNote();
    await dragFrom(window, note, { x: -20, y: 30 }, scale);
    await expect.poll(async () => (await storedNote()).y).not.toBe(noteWas.y);
    expect(await storedZone(window)).toEqual(placed);
    await dragFrom(window, tab.getByRole('button', { name: 'Zone tracker' }), { x: 60, y: 60 }, scale);
    expect(await storedZone(window)).toEqual(placed);
    expect(await drawnAt(zone)).toEqual({ x: placed.x, y: placed.y });
    await window.mouse.click(body.x, body.y);
    await dragFrom(window, zone.locator('.react-flow__resize-control.line.right'), { x: 48, y: 0 }, scale);
    await expect.poll(async () => (await storedZone(window)).width).toBeGreaterThan(placed.width);
    expect(await storedZone(window)).toMatchObject({ x: placed.x, y: placed.y });

    // Shift and a drag from its body draws a marquee instead, round the shell: the zone stays put.
    await pane.click({ position: { x: 20, y: 300 } });
    const start = await storedZone(window);
    const tileBox = await settledBox(shell);
    const from = { x: tileBox.x - 10, y: tileBox.y + tileBox.height + 10 };
    expect(await window.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.classList.contains('zone') ?? false, from)).toBe(true);
    await drag(window, from, { x: tileBox.x + tileBox.width + 10, y: tileBox.y - 10 }, { hold: 'Shift' });
    await expect(window.locator('.react-flow__node.selected').getByTestId('shell-tile')).toHaveCount(1);
    expect(await isSelected(zone)).toBe(false);
    expect(await storedZone(window)).toEqual(start);

    // By its header, pressed on the name, with Snap to grid on: its corner lands on the desk's dots.
    await pane.click({ position: { x: 20, y: 300 } });
    await window.getByRole('button', { name: 'Snap to grid' }).click();
    let zoneBox = await settledBox(zone);
    const tileOffset = offsetIn(zoneBox, await settledBox(shell), scale);
    const noteOffset = offsetIn(zoneBox, await settledBox(note), scale);
    await dragFrom(window, tab.locator('.zone-tab-name'), { x: 130, y: 85 }, scale);
    await expect.poll(async () => (await storedZone(window)).x).toBeGreaterThan(start.x + 80);
    const byHeader = await storedZone(window);
    expect(byHeader.y).toBeGreaterThan(start.y + 40);
    expect([byHeader.x % GRID, byHeader.y % GRID]).toEqual([0, 0]);
    expect({ width: byHeader.width, height: byHeader.height }).toEqual({ width: start.width, height: start.height });
    zoneBox = await settledBox(zone);
    expect(offsetIn(zoneBox, await settledBox(shell), scale)).toEqual(tileOffset);
    expect(offsetIn(zoneBox, await settledBox(note), scale)).toEqual(noteOffset);

    // By its empty body.
    const bare = await bareZonePoint(window, zone);
    await drag(window, bare, { x: bare.x - 100 * scale, y: bare.y + 60 * scale });
    await expect.poll(async () => (await storedZone(window)).x).toBeLessThan(byHeader.x - 60);
    const byBody = await storedZone(window);
    expect(byBody.y).toBeGreaterThan(byHeader.y + 20);
    expect([byBody.x % GRID, byBody.y % GRID]).toEqual([0, 0]);
    zoneBox = await settledBox(zone);
    expect(offsetIn(zoneBox, await settledBox(shell), scale)).toEqual(tileOffset);
    expect(offsetIn(zoneBox, await settledBox(note), scale)).toEqual(noteOffset);

    // Undo takes the body drag back, then the header drag; redo does the header drag again.
    await pane.click({ position: { x: 20, y: 300 } });
    await window.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => storedZone(window)).toEqual(byHeader);
    await window.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => storedZone(window)).toEqual(start);
    await window.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(() => storedZone(window)).toEqual(byHeader);

    // A full restart: the zone, its tile and its note come back where they were left.
    await app.close();
    await stopDaemon(dataDir);
    ({ app, window } = await launch(dataDir, SHELL_ENV));
    const restored = window.getByTestId('zone');
    await expect(restored).toHaveAttribute('data-x', String(byHeader.x));
    await expect(restored).toHaveAttribute('data-y', String(byHeader.y));
    const restoredScale = await scaleOf(restored);
    const restoredBox = await settledBox(restored);
    expect(offsetIn(restoredBox, await settledBox(window.getByTestId('shell-tile')), restoredScale)).toEqual(tileOffset);
    expect(offsetIn(restoredBox, await settledBox(window.getByTestId('sticky')), restoredScale)).toEqual(noteOffset);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('a repo zone drags by its header with an expanded tile in it, which moves with it and stays expanded', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await setClickOpens(window, 'Expand in place');
    await pickFolderNext(app, repo);
    await browseForZone(window);
    const zone = zoneNamed(window, 'monorepo');
    await expect(zone).toHaveAttribute('data-kind', 'repo');
    await zone.getByRole('button', { name: 'New shell in zone' }).click();
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    await window.getByTestId('session-window').getByRole('button', { name: 'Back to its tile' }).click();
    await window.getByTestId('shell-tile').dblclick();
    const expanded = window.getByTestId('expanded-tile');
    await expect(expanded).toBeVisible();
    await window.getByRole('button', { name: 'Fit View' }).click();
    const scale = await scaleOf(zone);

    const before = await storedZone(window, 'monorepo');
    const offset = offsetIn(await settledBox(zone), await settledBox(expanded), scale);
    await dragFrom(window, zone.getByTestId('zone-tab').locator('.zone-tab-name'), { x: 0, y: 120 }, scale);
    await expect.poll(async () => (await storedZone(window, 'monorepo')).y).toBeGreaterThan(before.y + 60);
    expect(offsetIn(await settledBox(zone), await settledBox(expanded), scale)).toEqual(offset);
    await expect(expanded).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a zone's tab shows only New agent at rest, and its tools, ⋯ last, on hover, keyboard focus, selection and while its menu is open, with nothing on it moving", async () => {
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, SHELL_ENV);
  try {
    await addEmptyZone(page, 'Quiet');
    const zone = zoneNamed(page, 'Quiet');
    await page.getByRole('button', { name: 'Fit View' }).click();
    await page.getByRole('button', { name: 'Zoom Out' }).click();
    await settledBox(zone);
    const tab = zone.getByTestId('zone-tab');
    const tools = tab.locator('.zone-tab-tools');
    const options = tab.getByRole('button', { name: 'Zone options' });
    const rest = async () => {
      await page.locator('.react-flow__pane').click({ position: { x: 20, y: 300 } });
      await expect.poll(() => isSelected(zone)).toBe(false);
      await expect(tools).toHaveCSS('opacity', '0');
    };

    await rest();
    await expect(tab.locator('[data-fold]:not(.zone-tab-tools *)')).toHaveCount(1);
    await expect(tools.getByRole('button', { name: 'New shell in zone' })).toHaveCount(1);
    await expect(tools.getByRole('button').last()).toHaveAccessibleName('Zone options');
    // Where the tab starts, and where New agent, a tool and ⋯ sit: the tab itself only widens, round the tools.
    const shell = tools.getByRole('button', { name: 'New shell in zone' });
    const newAgent = tab.locator('[data-fold="agent"]');
    const places = async () => {
      const { x, y, height } = await settledBox(tab);
      return [{ x, y, height }, await settledBox(newAgent), await settledBox(options), await settledBox(shell)];
    };
    const atRest = await places();
    const shows = async () => {
      await expect(tools).toHaveCSS('opacity', '1');
      expect(await places()).toEqual(atRest);
      const [tabBox, toolsBox] = [await settledBox(tab), await settledBox(tools)];
      expect(tabBox.x + tabBox.width, 'the tab reaches round its tools').toBeGreaterThan(toolsBox.x + toolsBox.width);
    };

    await tab.locator('.zone-tab-name').hover();
    await shows();

    await rest();
    await tab.locator('[data-fold]:not(.zone-tab-tools *)').getByRole('button').last().focus();
    await page.keyboard.press('Tab');
    await expect(tools.getByRole('button', { name: 'New shell in zone' })).toBeFocused();
    await shows();

    await rest();
    await tab.locator('.zone-tab-name').click();
    await expect.poll(() => isSelected(zone)).toBe(true);
    await page.mouse.move(20, 300);
    await shows();

    // ⋯ opened, and the pointer taken away: the tools stay while its menu is open.
    const menu = page.getByRole('menu');
    const rows = async () => {
      await expect(menu).toBeVisible();
      return menu.getByRole('menuitem').allInnerTexts();
    };
    const closeMenu = async () => {
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
    };
    await rest();
    await tab.locator('.zone-tab-name').hover();
    await options.click();
    const byPointer = await rows();
    expect(byPointer.length).toBeGreaterThan(5);
    await page.mouse.move(20, 300);
    await shows();
    await closeMenu();

    // With no mouse: Tab goes on from New agent through the tools to ⋯, the last of them, and Enter opens the same menu.
    await rest();
    await newAgent.getByRole('button').last().focus();
    for (let presses = await tools.getByRole('button').count(); presses > 0; presses--) await page.keyboard.press('Tab');
    await expect(options).toBeFocused();
    await shows();
    await page.keyboard.press('Enter');
    expect(await rows()).toEqual(byPointer);
    await closeMenu();

    // A right-click on the tab at rest opens the selection's own menu, for the zone.
    await rest();
    await tab.locator('.zone-tab-name').click({ button: 'right' });
    await expect(page.getByRole('menu', { name: 'Selection' }).getByRole('menuitem', { name: /^Duplicate/ })).toBeVisible();
    expect(await isSelected(zone)).toBe(true);
    await closeMenu();

    // From rest, the pointer comes to where a tool sits, which shows it, and a press there works.
    await rest();
    const at = centreOf(await settledBox(shell));
    await page.mouse.move(at.x, at.y);
    await shows();
    await page.mouse.click(at.x, at.y);
    await expect(sessionWindow(page)).toHaveAttribute('data-state', 'attached');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a tile dragged to the top left of its zone leaves the tab's buttons free, and keeps the presses on its own header", async () => {
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, SHELL_ENV);
  try {
    await setClickOpens(page, 'Expand in place');
    const zone = await zoneWithShellAndNote(page, 'Corner');
    const shell = page.getByTestId('shell-tile');
    const tab = zone.getByTestId('zone-tab');
    const newAgent = tab.locator('[data-fold]:not(.zone-tab-tools *)').getByRole('button').first();
    const moreAgents = tab.getByRole('button', { name: 'More ways to start' });
    const newShell = tab.getByRole('button', { name: 'New shell in zone' });
    const scale = await scaleOf(zone);

    const from = (await firstShellPlace(page))!;
    await dragFrom(page, shell, { x: -from.x, y: -from.y }, scale);
    await expect.poll(async () => (await firstShellPlace(page))!.y).toBeLessThan(10);
    const [zoneBox, tile, moreBox, toolBox] = [await settledBox(zone), await settledBox(shell), await settledBox(moreAgents), await settledBox(newShell)];
    expect(tile.y, 'the tile lies under the lower half of the tab').toBeLessThan(moreBox.y + moreBox.height);
    expect(tile.x + tile.width, 'and reaches past New agent and the middle of the first tool').toBeGreaterThan(centreOf(toolBox).x);

    /** Whether a press on the lower part of `what`, the part inside the zone, lands on it. */
    const lowerPartFree = (what: Locator) =>
      what.evaluate((element) => {
        const { x, width, bottom } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(x + width / 2, bottom - 2));
      });

    /** Points at New agent where it lies over the tile. */
    const pointAtNewAgent = async () => {
      const { x, y, width, height } = await settledBox(newAgent);
      await page.mouse.move(x + width / 2, y + height - 2);
    };

    // Just dropped, then selected, then with nothing selected: the buttons are over the tile each time, the first tool
    // once New agent is pointed at.
    const buttonsFree = async () => {
      await expect.poll(() => lowerPartFree(newAgent)).toBe(true);
      await pointAtNewAgent();
      await expect.poll(() => lowerPartFree(newShell)).toBe(true);
      await page.mouse.move(20, 300);
    };
    await buttonsFree();
    await page.mouse.click(tile.x + tile.width / 2, tile.y + tile.height - 8);
    await expect.poll(() => isSelected(shell)).toBe(true);
    await buttonsFree();
    await page.locator('.react-flow__pane').click({ position: { x: 20, y: 300 } });
    await expect.poll(() => isSelected(shell)).toBe(false);
    await buttonsFree();

    // The tab's tools, unseen at rest, take no press on the tile under them.
    const tool = centreOf(toolBox);
    expect(await shell.evaluate((element, at) => element.closest('.react-flow__node')!.contains(document.elementFromPoint(at.x, at.y)), { x: tool.x, y: zoneBox.y + 8 * scale })).toBe(true);

    // A real press on the part over the tile, with New agent pointed at, opens the button's menu.
    await pointAtNewAgent();
    await expect(tab.locator('.zone-tab-tools')).toHaveCSS('opacity', '1');
    await page.mouse.click(moreBox.x + moreBox.width / 2, moreBox.y + moreBox.height - 2);
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);

    // Expanded, the tile is over the tab, so its own header has every press on it.
    await page.mouse.dblclick(tile.x + tile.width / 2, tile.y + tile.height - 8);
    const head = page.getByTestId('expanded-tile').locator('.expanded-tile-head');
    await settledBox(head);
    const covered = await head.evaluate((element) => {
      const { x, y, width } = element.getBoundingClientRect();
      return [0.05, 0.2, 0.4, 0.6].filter((part) => !element.contains(document.elementFromPoint(x + width * part, y + 4)));
    });
    expect(covered).toEqual([]);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a selected tile's resize edge leaves the zone's buttons their presses where it crosses them, and resizes the tile everywhere else, over the zone's name too", async () => {
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, SHELL_ENV);
  try {
    const zone = await zoneWithShellAndNote(page, 'Edge');
    const shell = page.getByTestId('shell-tile');
    const tab = zone.getByTestId('zone-tab');
    const newAgent = tab.getByRole('button', { name: 'New agent' });
    const moreAgents = tab.getByRole('button', { name: 'More ways to start' });
    const scale = await scaleOf(zone);
    const from = (await firstShellPlace(page))!;
    await dragFrom(page, shell, { x: -from.x, y: -from.y }, scale);
    await expect.poll(async () => (await firstShellPlace(page))!.y).toBeLessThan(10);

    const before = await settledBox(shell);
    /** Selects the tile, as a press on a button of the tab selects its zone instead. */
    const selectTile = async () => {
      await page.mouse.click(before.x + before.width / 2, before.y + before.height - 8);
      await expect.poll(() => isSelected(shell)).toBe(true);
    };
    await selectTile();
    const topEdge = page.locator('.item-handles .tile-resize.line.top');
    const edge = await settledBox(topEdge);

    /** Where the edge crosses `button`, and the button's middle. */
    const pressesOn = async (button: Locator) => {
      const box = await settledBox(button);
      const crossing = { x: centreOf(box).x, y: centreOf(edge).y };
      expect(crossing.y, 'the edge crosses the button').toBeGreaterThan(box.y);
      expect(crossing.y, 'the edge crosses the button').toBeLessThan(box.y + box.height);
      // It is still drawn there, over the button: only the press goes through.
      await expect(topEdge).toBeVisible();
      return [crossing, centreOf(box)];
    };

    for (const at of await pressesOn(moreAgents)) {
      await page.mouse.click(at.x, at.y);
      await expect(page.getByRole('menu')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await selectTile();
    }
    for (const at of await pressesOn(newAgent)) {
      await page.mouse.click(at.x, at.y);
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await selectTile();
    }

    const clear = { x: edge.x + edge.width - 16, y: centreOf(edge).y };
    const tabBox = await settledBox(tab);
    expect(clear.x, 'the edge runs on past the tab').toBeGreaterThan(tabBox.x + tabBox.width);

    const name = await settledBox(tab.locator('.zone-tab-name'));
    const onName = { x: centreOf(name).x, y: centreOf(edge).y };
    expect(onName.x, 'the edge crosses the name').toBeGreaterThan(edge.x);

    // The edge has its presses back as the board moves the buttons from under a pointer that is still.
    const buttonAt = { x: centreOf(await settledBox(newAgent)).x, y: centreOf(edge).y };
    const pressLandsOnEdge = () => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.item-handles') != null, buttonAt);
    await page.mouse.move(buttonAt.x, buttonAt.y);
    await expect.poll(pressLandsOnEdge).toBe(false);
    // The board pans half as far as the wheel turns.
    const wheel = 2 * (onName.x - buttonAt.x);
    await page.mouse.wheel(wheel, 0);
    await expect.poll(pressLandsOnEdge).toBe(true);
    await page.mouse.wheel(-wheel, 0);
    await expect.poll(async () => (await shell.boundingBox())!.x).toBeCloseTo(before.x, 0);

    // Off the tab, then on the edge clear of it and over the name: each resizes the tile, whose bottom stays put.
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await expect(tab.locator('.zone-tab-tools')).toHaveCSS('opacity', '0');
    for (const at of [clear, onName]) {
      await drag(page, at, { x: at.x, y: at.y + 40 });
      const after = await settledBox(shell);
      expect(after.height).toBeLessThan(before.height - 4);
      expect(after.y + after.height).toBeCloseTo(before.y + before.height, 0);
      await page.keyboard.press('Meta+z');
      await expect.poll(async () => (await shell.boundingBox())!.height).toBeCloseTo(before.height, 0);
      await selectTile();
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a selected shape's resize edge leaves its zone's buttons their presses too", async () => {
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, SHELL_ENV);
  try {
    await addEmptyZone(page, 'Edge');
    await page.evaluate(async () => {
      const [zone] = await window.agentBoard.zones.list();
      const data = { shape: 'rounded', fill: '#d0ebff', stroke: '#3b5bdb', strokeWidth: 2.5, dashed: false, text: '', textSize: 'body', bold: false, textColor: '#2b2a27' };
      await window.agentBoard.items.create({ kind: 'shape', zoneId: zone!.id, x: 2, y: 2, width: 320, height: 120, data });
    });
    const shape = page.getByTestId('shape');
    const box = await settledBox(shape);
    await page.mouse.click(centreOf(box).x, box.y + box.height * 0.75);
    await expect.poll(() => isSelected(shape)).toBe(true);
    const edge = await settledBox(page.locator('.item-handles .item-resize-line.top'));
    const button = await settledBox(page.getByTestId('zone-tab').getByRole('button', { name: 'New agent' }));
    const at = { x: centreOf(button).x, y: centreOf(edge).y };
    expect(at.x, 'the edge runs under the button').toBeLessThan(edge.x + edge.width);
    expect(at.y, 'the edge crosses the button').toBeGreaterThan(button.y);
    expect(at.y, 'the edge crosses the button').toBeLessThan(button.y + button.height);
    await page.mouse.click(at.x, at.y);
    await expect(page.getByRole('dialog')).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a selection's Ask Claude… button is over a zone's tab where they meet", async () => {
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, SHELL_ENV);
  try {
    const zone = await zoneWithShellAndNote(page, 'A crew with a name long enough to reach Ask Claude');
    const shell = page.getByTestId('shell-tile');
    const scale = await scaleOf(zone);
    const from = (await firstShellPlace(page))!;
    await dragFrom(page, shell, { x: 0, y: 20 - from.y }, scale);
    await settledBox(shell);

    await shell.click({ position: { x: 20, y: (await settledBox(shell)).height - 8 } });
    await page.getByTestId('sticky').click({ modifiers: ['Shift'] });
    const ask = page.getByTestId('selection-box').getByRole('button', { name: /Ask Claude…/ });
    const at = centreOf(await settledBox(ask));
    const tabUnder = await page.evaluate(({ x, y }) => document.elementsFromPoint(x, y).some((one) => one.closest('[data-testid="zone-tab"]') !== null), at);
    expect(tabUnder, 'the tab lies where the button is').toBe(true);
    expect(await ask.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), at)).toBe(true);

    await page.mouse.click(at.x, at.y);
    await expect(page.getByRole('dialog', { name: 'Ask Claude' })).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

/** The right edge of everything on the zone's tab, the tab's own box too, on screen. */
const tabRight = (zone: Locator) =>
  zone.getByTestId('zone-tab').evaluate((tab) => Math.max(...[tab, ...tab.querySelectorAll('*')].map((one) => one.getBoundingClientRect().right)));

test("a zone's tab whose tools just fit folds some when a to-do badge or the rename field comes onto it, and shows them again after", async () => {
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, SHELL_ENV);
  try {
    await addEmptyZone(page, 'Quiet');
    // The board's only zone, not found by its name: that is a field's value while it is renamed.
    const zone = page.getByTestId('zone');
    const tab = zone.getByTestId('zone-tab');
    await resizeZone(page, 'Quiet', 900);
    await expect(zone).toHaveAttribute('data-width', '900');
    await tab.locator('.zone-tab-name').click();
    await expect.poll(() => isSelected(zone)).toBe(true);
    await expect(tab.locator('.zone-tab-tools')).toHaveCSS('opacity', '1');
    const chips = tab.locator('[data-fold]');
    const all = await chips.count();

    // As narrow as still holds every tool, with the few pixels a chip needs to spare to come back.
    const width = await tab.evaluate((tab) => {
      const strip = tab.parentElement!;
      return (tab as HTMLElement).offsetWidth + (900 - strip.clientWidth) + 6;
    });
    await resizeZone(page, 'Quiet', width);
    await expect(zone).toHaveAttribute('data-width', String(width));
    await page.getByRole('button', { name: 'Fit View' }).click();
    const fits = async () => {
      const box = await settledBox(zone);
      await expect.poll(() => tabRight(zone)).toBeLessThanOrEqual(box.x + box.width + 0.5);
    };
    await expect(chips).toHaveCount(all);
    await fits();

    await tab.locator('.zone-tab-name').dblclick();
    await expect(tab.getByTestId('rename-field')).toBeVisible();
    await expect.poll(() => chips.count()).toBeLessThan(all);
    await fits();
    await page.keyboard.press('Escape');
    await expect(chips).toHaveCount(all);

    const todo = await page.evaluate(async (size) => {
      const zoneId = (await window.agentBoard.zones.list())[0]!.id;
      const by = { kind: 'user' as const };
      const line = { id: 't1', text: 'A line', by, at: new Date().toISOString(), done: null };
      return (await window.agentBoard.items.create({ kind: 'todo', zoneId, x: 24, y: 60, ...size, data: { owner: by, folded: true, lines: [line] } } as never)).id;
    }, TODO_PILL_SIZE);
    await expect(tab.getByTestId('zone-todo-badge')).toBeVisible();
    await expect.poll(() => chips.count()).toBeLessThan(all);
    await expect(zone).toHaveAttribute('data-width', String(width));
    await expect.poll(() => isSelected(zone)).toBe(true);
    await fits();

    await page.evaluate((id) => window.agentBoard.items.delete(id), todo);
    await expect(tab.getByTestId('zone-todo-badge')).toBeHidden();
    await expect(chips).toHaveCount(all);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

/** Checks the zone's tab ends inside it at this zoom, then one step in and two out, measured after each. */
async function expectTabFits(page: Page, zone: Locator): Promise<void> {
  for (const zoom of [undefined, 'Zoom In', 'Zoom Out', 'Zoom Out']) {
    if (zoom !== undefined) await page.getByRole('button', { name: zoom }).click();
    const zoneBox = await settledBox(zone);
    await expect.poll(() => tabRight(zone), `the tab fits after ${zoom ?? 'no zoom'}`).toBeLessThanOrEqual(zoneBox.x + zoneBox.width + 0.5);
  }
}

/** What ⋯ offers in each folded chip's place: the start of its name, which goes on with its hint if it has one. */
const FOLDED_ENTRY: Record<string, RegExp> = {
  tidy: /^Tidy this zone/,
  issue: /^Add issue…/,
  tracker: /^Issues from acme\//,
  bind: /^Open as repo…/,
  'default-repo': /^Change the default repo…/,
  shell: /^New shell/,
  agent: /^New agent/,
  'cancel-clone': /^Cancel clone/,
};

/**
 * Opens the zone's ⋯ and checks it offers each of `chips` that is no longer on the tab; resolves with the menu, open,
 * and the chips that folded.
 */
async function expectFoldedInMenu(page: Page, zone: Locator, chips: readonly string[]): Promise<{ menu: Locator; folded: string[] }> {
  const tab = zone.getByTestId('zone-tab');
  const shown = await tab.locator('[data-fold]').evaluateAll((slots) => slots.map((slot) => (slot as HTMLElement).dataset.fold));
  const folded = chips.filter((chip) => !shown.includes(chip));
  await tab.getByRole('button', { name: 'Zone options' }).click();
  const menu = page.getByRole('menu').first();
  // What links the zone is under Linked to, but for a cloning zone, whose menu is these rows alone.
  const linked = ['issue', 'tracker', 'bind', 'default-repo'];
  const linkedTo = menu.getByRole('menuitem', { name: /^Linked to/ });
  await expect(menu).toBeVisible();
  const links = (await linkedTo.count()) > 0 ? await openSubmenu(page, 'Linked to') : menu;
  for (const chip of folded) {
    await expect((linked.includes(chip) ? links : menu).getByRole('menuitem', { name: FOLDED_ENTRY[chip] }), `${chip} is in ⋯`).toBeVisible();
  }
  return { menu, folded };
}

test("a narrow zone's tab fits inside it at any zoom, its lower chips folded into ⋯, where they still work; a cloning one's too", async () => {
  const { dir, repo, env } = scratch('waiting');
  const github = createFakeGitHub({
    ...FAKE_GITHUB_STATE,
    repos: [
      { nameWithOwner: 'acme/app', description: 'The app', cloneFrom: repo },
      { nameWithOwner: 'acme/web', description: 'The site', cloneFrom: repo },
    ],
    cloneDelayMs: 120_000,
  });
  const dataDir = tempDataDir();
  const { app, window: page } = await launch(dataDir, { ...env, AGENT_BOARD_GH: github.gh, AGENT_BOARD_REPOS_DIR: join(dir, 'repos') });
  try {
    // A zone that will be cloning throughout, slowly, made first, on an empty board.
    const popover = await openAddZone(page, 'GitHub');
    await popover.getByRole('option').filter({ hasText: 'The site' }).click();
    await popover.getByRole('button', { name: /^Clone and add/ }).click();
    await expect(popover).toBeHidden();
    const cloning = zoneNamed(page, 'web');
    await expect(cloning.getByTestId('zone-clone')).toBeVisible();

    // A group with every chip a group can show: a default repo, a tracker and its Add issue, Bind….
    const name = 'A group with a rather long name';
    await addEmptyZone(page, name);
    const zone = zoneNamed(page, name);
    await page.evaluate(
      async ({ name, repo }) => {
        const zone = (await window.agentBoard.zones.list()).find((one) => one.name === name)!;
        await window.agentBoard.zones.setDefaultRepo(zone.id, repo);
        await window.agentBoard.zones.setTracker(zone.id, { provider: 'github', scope: 'acme/app' });
      },
      { name, repo },
    );
    await expect.poll(() => zone.getByTestId('zone-tab').locator('[data-fold]').count()).toBeGreaterThan(0);
    await resizeZone(page, name, 240);
    await expect(zone).toHaveAttribute('data-width', '240');
    await page.getByRole('button', { name: 'Fit View' }).click();
    await expectTabFits(page, zone);

    // With every tool folded ⋯ is still on the tab, there at rest and free to press.
    const options = zone.getByTestId('zone-tab').getByRole('button', { name: 'Zone options' });
    await page.mouse.move(20, 300);
    await expect(zone.getByTestId('zone-tab').locator('.zone-tab-tools')).toHaveCount(0);
    await expect.poll(() => options.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    })).toBe(true);

    // Each folded chip is in ⋯, and works from there.
    const { menu, folded } = await expectFoldedInMenu(page, zone, ['tidy', 'issue', 'tracker', 'bind', 'default-repo', 'shell', 'agent']);
    expect(folded).toEqual(expect.arrayContaining(['tidy', 'issue', 'tracker', 'shell']));
    await menu.getByRole('menuitem', { name: 'New shell', exact: true }).click();
    await expect(sessionWindow(page)).toHaveAttribute('data-state', 'attached');
    await page.getByTestId('session-window').getByRole('button', { name: 'Back to its tile' }).click();

    // Widened, its chips come back out of ⋯.
    await resizeZone(page, name, 1400);
    await expect(zone.getByRole('button', { name: 'New shell in zone' })).toBeVisible();
    await expect(zone.getByRole('button', { name: 'Tidy this zone' })).toBeVisible();

    // The zone still cloning, as narrow: its tab fits too, and what folded, Tidy first, is in a ⋯ of its own.
    await resizeZone(page, 'web', 240);
    await expect(cloning).toHaveAttribute('data-width', '240');
    await page.getByRole('button', { name: 'Fit View' }).click();
    await expectTabFits(page, cloning);
    const clone = await expectFoldedInMenu(page, cloning, ['tidy', 'issue', 'tracker', 'shell', 'agent', 'cancel-clone']);
    expect(clone.folded).toContain('tidy');
    await clone.menu.getByRole('menuitem', { name: FOLDED_ENTRY.tidy }).click();
    await expect(clone.menu).toBeHidden();
    await expect(cloning.getByTestId('zone-clone')).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
