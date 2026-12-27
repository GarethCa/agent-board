import { expect, type Locator, type Page } from '@playwright/test';
import { agents, launch, listFinishedTurns, minimiseWindow, sessionWindow, SHELL_ENV, spawnAgent, tile, TURN_MS } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';
import { crowdedPanel, intersecting, LONG, PATH, topRowMeets } from './master-helpers.ts';
import { dragBy } from './board-helpers.ts';

const panelOf = (window: Page) => window.getByTestId('master-panel');
const widthOf = async (window: Page) => Math.round((await panelOf(window).boundingBox())!.width);

/** The Captain's panel with a waiting agent and everything long in it. */
async function longPanel(window: Page, app: Parameters<typeof pickFolderNext>[0], repo: string): Promise<void> {
  await listFinishedTurns(window);
  await pickFolderNext(app, repo);
  await browseForZone(window);
  await spawnAgent(window, 'monorepo', 'Pick a database', { name: LONG });
  await expect(tile(window).first()).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
  await crowdedPanel(window);
  await expect(window.getByTestId('master-digest')).toBeVisible();
  await expect(window.getByTestId('master-for-you-item')).toHaveCount(1);
}

test('the Captain’s panel never scrolls sideways, whatever its zones, agents and digest hold', async () => {
  const { repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await longPanel(window, app, repo);
    const panel = panelOf(window);
    const overflows = () =>
      panel.evaluate((root) => {
        const right = root.getBoundingClientRect().right;
        const named = (el: Element) => `${el.tagName.toLowerCase()}.${(el as HTMLElement).className}`;
        // Clipped counts as much as scrollable: a box with `overflow: hidden` still scrolls sideways when something in it takes
        // focus. Only a single line cut with an ellipsis, which has nothing to scroll to, is let off.
        const ellipsed = (el: Element) => getComputedStyle(el).textOverflow === 'ellipsis';
        const scrolls = [root, ...root.querySelectorAll('*')].filter((el) => el.scrollWidth > el.clientWidth + 1 && !ellipsed(el)).map(named);
        const beyond = [...root.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > right + 1).map(named);
        return { scrolls, beyond };
      });
    await expect.poll(overflows).toEqual({ scrolls: [], beyond: [] });
    // Narrower, where it is likelier still.
    await dragBy(window, window.getByTestId('master-panel-handle'), 80, 0);
    await expect.poll(() => widthOf(window)).toBe(280);
    await expect.poll(overflows).toEqual({ scrolls: [], beyond: [] });
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('the Captain’s panel resizes on its edge and the line under For you, folds its sections, and keeps all three across a restart', async () => {
  const { repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  let current = await launch(dataDir, env);
  try {
    let { window } = current;
    await longPanel(window, current.app, repo);
    const handle = window.getByTestId('master-panel-handle');
    await expect(handle).toHaveAttribute('role', 'separator');
    await expect.poll(() => widthOf(window)).toBe(360);

    // Dragging the left edge in widens the panel (up to 400 px on a 1280 px window), out narrows it; the arrow keys step it and a double-click resets it.
    await dragBy(window, handle, -30, 0);
    await expect.poll(() => widthOf(window)).toBe(390);
    await expect(handle).toHaveAttribute('aria-valuenow', '390');
    await handle.focus();
    await window.keyboard.press('ArrowRight');
    await expect.poll(() => widthOf(window)).toBe(374);
    await handle.dblclick();
    await expect.poll(() => widthOf(window)).toBe(360);
    await dragBy(window, handle, -30, 0);
    await expect.poll(() => widthOf(window)).toBe(390);

    // The For you list is as tall as its line is dragged to (the window is made taller to give it room).
    const shorter = (await panelOf(window).boundingBox())!.height;
    await window.setViewportSize({ width: 1280, height: 1000 });
    await expect.poll(async () => (await panelOf(window).boundingBox())!.height).toBeGreaterThan(shorter);
    const forYou = window.getByRole('region', { name: 'For you' });
    // A drag starts from the height the handle reports (aria-valuenow), which follows the list a frame after the resize: wait for the two to agree.
    const forYouHandle = window.getByTestId('master-for-you-handle');
    const settled = async () => ({ list: Math.round((await forYou.boundingBox())!.height), handle: Number(await forYouHandle.getAttribute('aria-valuenow')) });
    await expect.poll(async () => {
      const { list, handle } = await settled();
      return list - handle;
    }).toBe(0);
    const before = (await settled()).list;
    await dragBy(window, forYouHandle, 0, 60);
    await expect.poll(async () => Math.round((await forYou.boundingBox())!.height)).toBe(before + 60);
    const taller = before + 60;

    // A folded section keeps its heading only.
    await window.getByTestId('master-fold-watching').click();
    await expect(window.getByTestId('master-watch-row')).toHaveCount(0);

    // The renderer writes its storage to disk a moment later: have it written before the app closes.
    await current.app.evaluate(({ session }) => session.defaultSession.flushStorageData());
    await current.app.close();
    current = await launch(dataDir, env);
    window = current.window;
    await window.setViewportSize({ width: 1280, height: 1000 });
    await window.getByTestId('master-button').click();
    await expect.poll(() => widthOf(window)).toBe(390);
    await expect.poll(async () => Math.round((await window.getByRole('region', { name: 'For you' }).boundingBox())!.height)).toBe(taller);
    await expect(window.getByTestId('master-watch-row')).toHaveCount(0);
    await window.getByTestId('master-fold-watching').click();
    await expect(window.getByTestId('master-watch-row')).not.toHaveCount(0);
  } finally {
    await current.app.close();
    await removeDataDir(dataDir);
  }
});

test('the Captain’s panel pushes the board in: flush and full height, no tile moves, the controls and the dock end left of it, and ⌘⇧M in it closes it', async () => {
  const { repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await longPanel(window, app, repo);
    const panel = panelOf(window);
    const tileBox = async () => (await tile(window).first().boundingBox())!;
    const right = (box: { x: number; width: number } | null) => (box === null ? 0 : box.x + box.width);
    // Closed with the button, then opened with ⌘⇧M from the board: the tile is where it was, both times.
    await window.getByTestId('master-button').click();
    await expect(panel).toHaveCount(0);
    const still = await tileBox();
    await window.locator('.react-flow__pane').click({ position: { x: 40, y: 200 } });
    await window.keyboard.press('ControlOrMeta+Shift+M');
    await expect(panel).toHaveAttribute('data-mode', 'push');
    await expect.poll(() => window.evaluate(() => document.activeElement?.closest('[data-testid="master-panel"]') !== null)).toBe(true);
    expect(await tileBox()).toEqual(still);
    // Flush to the window's right edge, top and bottom.
    const size = await window.evaluate(() => ({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }));
    const box = (await panel.boundingBox())!;
    expect([Math.round(box.x + box.width), Math.round(box.y), Math.round(box.y + box.height)]).toEqual([size.width, 0, size.height]);
    // The zoom bar, the minimap and the top-right island end left of it; so does the dock, with a window in it.
    for (const selector of ['.island-bottom-right', '.board-minimap', '.island-top-right']) {
      expect(right(await window.locator(selector).first().boundingBox()), selector).toBeLessThanOrEqual(box.x);
    }
    // The top row fits the narrower board: no island meets another, or the pane.
    await expect.poll(() => topRowMeets(window)).toEqual([]);
    await tile(window).first().dblclick();
    await minimiseWindow(window);
    await expect(window.getByTestId('dock-item')).toHaveCount(1);
    await expect.poll(async () => right(await window.locator('.session-dock').boundingBox())).toBeLessThanOrEqual(box.x);
    expect((await panel.boundingBox())!).toEqual(box);
    // ⌘⇧M with the focus in it closes it, and the tile still hasn't moved.
    await panel.getByRole('button').first().focus();
    await window.keyboard.press('ControlOrMeta+Shift+M');
    await expect(panel).toHaveCount(0);
    expect(await tileBox()).toEqual(still);
    // On the narrowest board it pushes, at its least width, the top row still fits.
    await window.setViewportSize({ width: 1160, height: 800 });
    await window.getByTestId('master-button').click();
    await expect(panel).toHaveAttribute('data-mode', 'push');
    await expect.poll(() => widthOf(window)).toBe(280);
    await expect.poll(() => topRowMeets(window)).toEqual([]);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('every agent’s shelves, which share nothing with the Captain’s panel, never scrolls sideways either', async () => {
  const { repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await listFinishedTurns(window);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', `Pick a database in ${PATH}`, { name: LONG });
    await expect(tile(window).first()).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
    await tile(window).first().dblclick();
    const strip = sessionWindow(window).getByTestId('agent-shelves');
    await expect(strip).toBeVisible();
    const overflows = () =>
      strip.evaluate((root) => {
        const right = root.getBoundingClientRect().right;
        const named = (el: Element) => `${el.tagName.toLowerCase()}.${(el as HTMLElement).className}`;
        const scrollers = [root, ...root.querySelectorAll('*')].filter((el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 1);
        const beyond = [...root.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > right + 1).map(named);
        return { scrolls: scrollers.map(named), beyond };
      });
    await expect.poll(overflows).toEqual({ scrolls: [], beyond: [] });
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('dragged as wide as it goes, the Captain’s panel leaves the zones pill, the dock, the zoom bar and Edge rules their room, on the board', async () => {
  const { repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await longPanel(window, app, repo);
    const row = async (label: string) => {
      const box = async (selector: string) => ((await window.locator(selector).count()) === 0 ? null : window.locator(selector).first().boundingBox());
      const boxes = { pill: await box('.island-bottom-left'), zoom: await box('.island-bottom-right'), panel: await box('[data-testid="master-panel"]'), dock: await box('.session-dock'), rules: await box('.edge-rules') };
      expect(intersecting(boxes), `${label}: ${JSON.stringify(boxes)}`).toEqual([]);
      const board = (await window.locator('.board').boundingBox())!;
      expect(boxes.zoom!.x, label).toBeGreaterThanOrEqual(board.x);
      expect(boxes.zoom!.x + boxes.zoom!.width, label).toBeLessThanOrEqual(board.x + board.width);
    };
    // Past its widest the panel stops where the zones pill and a dock still fit beside the zoom bar.
    await tile(window).first().dblclick();
    await minimiseWindow(window);
    await expect(window.getByTestId('dock-item')).toHaveCount(1);
    await window.setViewportSize({ width: 1280, height: 760 });
    await dragBy(window, window.getByTestId('master-panel-handle'), -2000, 0);
    await expect.poll(() => widthOf(window)).toBeGreaterThan(360);
    await row('the widest panel, with a docked window');

    // With Edge rules open too, the widest is narrower still (in a window the least panel fits in beside them).
    await window.setViewportSize({ width: 1400, height: 800 });
    await spawnAgent(window, 'monorepo', 'Tidy the tokens');
    const [first, second] = (await agents(window)).filter((agent) => !agent.master).map((agent) => agent.sessionId);
    await window.evaluate(([from, to]) => globalThis.window.agentBoard.flowEdges.create({ from: from!, to: to! }), [first, second] as const);
    await window.getByTestId('flow-edge').first().click({ force: true });
    await expect(window.getByRole('complementary', { name: 'Edge rules' })).toBeVisible();
    await dragBy(window, window.getByTestId('master-panel-handle'), -2000, 0);
    await expect.poll(() => widthOf(window)).toBeGreaterThanOrEqual(280);
    await row('the widest panel, with Edge rules open');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('with the Captain’s panel over the board, opening Edge rules pans both tiles of the edge left of the rules', async () => {
  test.setTimeout(150_000);
  const { repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await listFinishedTurns(window);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await spawnAgent(window, 'monorepo', 'Tidy the tokens');
    // Open the pane and zoom out while the window is wide: narrowed to 1000 px the pane lies over the board and over the zoom bar.
    if ((await panelOf(window).count()) === 0) await window.getByTestId('master-button').click();
    await expect(panelOf(window)).toBeVisible();
    const [first, second] = (await agents(window)).filter((agent) => !agent.master).map((agent) => agent.sessionId);
    const tilesOf = () => Promise.all([first, second].map((id) => window.locator(`.react-flow__node[data-id="agent:${id}"]`).boundingBox()));
    const spanOf = async () => {
      const boxes = (await tilesOf()).filter((box) => box !== null);
      return Math.max(...boxes.map((box) => box.x + box.width)) - Math.min(...boxes.map((box) => box.x));
    };
    // Both tiles must fit left of the rules, which sit left of the pane. The rules are about 400 px across with their gap; the
    // rest is the pan's margin each side and the board's offset. The pane keeps its width when the window narrows.
    const NARROW = 1000;
    const room = NARROW - (await widthOf(window)) - 400 - 80;
    const viewport = window.locator('.react-flow__viewport');
    for (let step = 0; step < 8 && (await spanOf()) > room; step += 1) {
      const before = await viewport.getAttribute('style');
      await window.getByRole('button', { name: 'Zoom out' }).click();
      await expect(viewport).not.toHaveAttribute('style', before!);
    }
    expect(await spanOf()).toBeLessThanOrEqual(room);
    await window.setViewportSize({ width: NARROW, height: 800 });
    await expect(panelOf(window)).toHaveAttribute('data-mode', 'cover');
    await window.evaluate(([from, to]) => globalThis.window.agentBoard.flowEdges.create({ from: from!, to: to! }), [first, second] as const);
    await window.getByTestId('flow-edge').first().click({ force: true });
    const rules = window.getByRole('complementary', { name: 'Edge rules' });
    await expect(rules).toBeVisible();
    // The pan is animated: once it settles, neither end of the edge reaches the rules' left side (the pane lies further right).
    const rulesLeft = (await rules.boundingBox())!.x;
    await expect
      .poll(async () => {
        const boxes = await tilesOf();
        return boxes.every((box) => box !== null && box.x + box.width <= rulesLeft);
      })
      .toBe(true);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('the Needs-you pill opens its popover, and the Captain its panel', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await window.getByTestId('inbox-count').click();
    await expect(window.getByTestId('needs-you-inbox')).toBeVisible();
    await expect(window.getByTestId('master-panel')).toHaveCount(0);
    await window.keyboard.press('Escape');
    await window.getByTestId('master-button').click();
    await expect(window.getByTestId('master-panel')).toBeVisible();
    await window.getByTestId('master-button').click();
    await expect(window.getByTestId('master-panel')).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

const controlsOf = async (window: Page) => {
  const box = async (locator: Locator) => ((await locator.count()) === 0 ? null : locator.first().boundingBox());
  return { zoom: await box(window.locator('.island-bottom-right')), minimap: await box(window.locator('.board-minimap')) };
};

for (const minimap of [true, false]) {
  test(`minimap ${minimap ? 'on' : 'off'}: the Captain’s panel pushes the zoom bar and the minimap left of it, and in a narrow window covers them, drags up to end a gap above them, and leaves them where they were`, async () => {
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, SHELL_ENV);
    try {
      // The window opens before its board draws: wait for the minimap it opens with, then put it away if it isn't wanted.
      await expect(window.locator('.board-minimap')).toHaveCount(1);
      if (!minimap) await window.getByRole('button', { name: 'Minimap' }).click();
      await expect(window.locator('.board-minimap')).toHaveCount(minimap ? 1 : 0);
      const gap = await window.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--size-dock-gap')));
      const panel = window.getByTestId('master-panel');
      const bottomHandle = window.getByTestId('master-panel-bottom-handle');
      const boxOf = async () => (await panel.boundingBox())!;
      const bottomOf = async () => {
        const box = await boxOf();
        return box.y + box.height;
      };
      const button = window.getByTestId('master-button');

      // In a wide window it is flush and full height, and the board's edge comes in by its width: the controls ride it, a panel's width to the left, and come back when it closes.
      const wide = await controlsOf(window);
      expect(wide.zoom).not.toBeNull();
      const shifted = (box: { x: number; y: number; width: number; height: number } | null, by: number) => (box ? { ...box, x: box.x - by } : null);
      await button.click();
      await expect(panel).toHaveAttribute('data-mode', 'push');
      const size = await window.evaluate(() => ({ width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }));
      const box = await boxOf();
      expect([box.x + box.width, box.y, box.y + box.height]).toEqual([size.width, 0, size.height]);
      await expect(bottomHandle).toHaveCount(0);
      await expect.poll(() => controlsOf(window)).toEqual({ zoom: shifted(wide.zoom, box.width), minimap: shifted(wide.minimap, box.width) });
      await expect.poll(() => topRowMeets(window)).toEqual([]);
      await button.click();
      await expect(panel).toHaveCount(0);
      await expect.poll(() => controlsOf(window)).toEqual(wide);

      // In a narrow window it covers them instead, flush and full height, and its bottom edge drags up to end above them. It lies
      // over the top-right island too, so ⌘⇧M opens it and its own Close shuts it.
      await window.setViewportSize({ width: 860, height: 760 });
      await expect.poll(async () => (await controlsOf(window)).zoom?.x).not.toBe(wide.zoom!.x);
      const before = await controlsOf(window);
      const top = Math.min(...[before.zoom, before.minimap].flatMap((box) => (box ? [box.y] : [])));
      const open = async () => {
        await window.keyboard.press('ControlOrMeta+Shift+M');
        await expect(panel).toHaveAttribute('data-mode', 'cover');
      };
      const close = async () => {
        await panel.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(panel).toHaveCount(0);
      };
      await open();
      const windowBottom = await window.evaluate(() => document.documentElement.clientHeight);
      expect(Math.abs((await bottomOf()) - windowBottom)).toBeLessThanOrEqual(1);
      expect(await bottomOf()).toBeGreaterThan(before.zoom!.y);
      expect(await controlsOf(window)).toEqual(before);
      await expect(bottomHandle).toHaveAttribute('role', 'separator');
      // Its bottom edge drags up to end above the controls.
      await dragBy(window, bottomHandle, 0, -(windowBottom - top + 40));
      await expect.poll(async () => top - (await bottomOf())).toBeGreaterThanOrEqual(gap - 1);
      expect(await controlsOf(window)).toEqual(before);
      // Closed and reopened, it is where it was left; a double-click goes back to full height, and again to just above the controls.
      const left = await bottomOf();
      await close();
      await open();
      expect(await bottomOf()).toBe(left);
      await bottomHandle.dblclick();
      await expect.poll(async () => Math.abs((await bottomOf()) - windowBottom)).toBeLessThanOrEqual(1);
      await bottomHandle.dblclick();
      await expect.poll(async () => top - (await bottomOf())).toBeGreaterThanOrEqual(gap - 1);
      // The arrow keys resize it: Down gives the height back.
      const before2 = await bottomOf();
      await bottomHandle.focus();
      await window.keyboard.press('ArrowDown');
      await expect.poll(bottomOf).toBeGreaterThan(before2);
      // Closing moves nothing.
      await close();
      expect(await controlsOf(window)).toEqual(before);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}
