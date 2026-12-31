import { expect, type Locator, type Page } from '@playwright/test';
import { connectDaemon, type DaemonClient } from '@agent-board/daemon/client';
import { daemonPaths } from '@agent-board/daemon/paths';
import { openSettings, settingsSection } from './settings-helpers.ts';

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };

/** Runs `use` with a client of the daemon serving `dataDir`, closed after: to read what the daemon has stored. */
export async function withDaemon<T>(dataDir: string, use: (client: DaemonClient) => Promise<T>): Promise<T> {
  const client = await connectDaemon(daemonPaths(dataDir).socket);
  try {
    return await use(client);
  } finally {
    client.close();
  }
}

/**
 * The board token of the agent `sessionId`, which the fake harness prints when asked for its identity, or as it starts
 * with `FAKE_HARNESS_PRINT_IDENTITY=1`: with neither, this fails after 20 seconds, saying so. Only a token's
 * own characters are read: attached late, the snapshot ends the screen with cursor moves, not a new line, so the shell
 * call's line (`identity:$AGENT_BOARD_IDENTITY:end`) runs on into the printed token.
 */
export async function tokenOf(client: DaemonClient, sessionId: string): Promise<string> {
  let text = '';
  let timer: NodeJS.Timeout | undefined;
  const printed = new Promise<string>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${sessionId} never printed its board token: prompt it with "Print your board identity", or launch with FAKE_HARNESS_PRINT_IDENTITY=1`)), 20_000);
    client.onEvent((event) => {
      if ((event.type === 'session.snapshot' || event.type === 'session.output') && event.sessionId === sessionId) text += event.data;
      const token = /identity:([\w-]+):end/.exec(text)?.[1];
      if (token !== undefined) resolve(token);
    });
  });
  try {
    await client.call('session.attach', { sessionId });
    return await printed;
  } finally {
    clearTimeout(timer);
  }
}

export type Rect = { x: number; y: number; width: number; height: number };

/** A node's rect on the board, unscaled by the zoom: where React Flow draws it. */
export const nodeRect = (node: Locator): Promise<Rect> =>
  node.evaluate((element) => {
    const { transform, left, top } = (element as HTMLElement).style;
    // A zone is placed by `left` and `top`, the rest by a transform.
    const [x, y] = (transform === 'none' ? [left, top] : transform.match(/-?[\d.]+/g)!).map(parseFloat);
    return { x: x!, y: y!, width: (element as HTMLElement).offsetWidth, height: (element as HTMLElement).offsetHeight };
  });

/** The element's box once it has stopped moving, e.g. after a viewport animation. */
export async function settledBox(locator: Locator): Promise<Box> {
  let last = '';
  await expect
    .poll(async () => {
      const box = JSON.stringify(await locator.boundingBox());
      const settled = box === last;
      last = box;
      return settled;
    })
    .toBe(true);
  return JSON.parse(last);
}

/** How many screen pixels a board pixel is, read from the zone `zone`. */
export const scaleOf = async (zone: Locator): Promise<number> => (await settledBox(zone)).width / Number(await zone.getAttribute('data-width'));

/** A zone's layout as the daemon stores it: the one zone, or the one named `name`. */
export const storedZone = (page: Page, name?: string) =>
  page.evaluate(async (name) => {
    const zones = await window.agentBoard.zones.list();
    const zone = (name === undefined ? zones[0] : zones.find((one) => one.name === name))!;
    return { id: zone.id, x: zone.x, y: zone.y, width: zone.width, height: zone.height, lanes: zone.lanes, spacing: zone.spacing };
  }, name);

/** Whether `node` (a React Flow node or edge, or something in one) is selected. */
export const isSelected = (node: Locator) =>
  node.evaluate((element) => element.closest('.react-flow__node, .react-flow__edge')!.classList.contains('selected'));

/** A point of the zone's well checked first to be the zone itself, nothing in it. */
export async function bareWellPoint(page: Page, zone: Locator): Promise<Point> {
  const box = await settledBox(zone);
  const candidates = [0.1, 0.5, 0.9].flatMap((across) => [box.height - 30, box.height / 2].map((down) => ({ x: box.x + box.width * across, y: box.y + down })));
  const at = await page.evaluate((points) =>
    points.find(({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return hit?.closest('.react-flow__node-zone') !== null && hit?.closest('.react-flow__node-tile, .shelf-card, .shelf-row, .shelf-chip, .cluster, .zone-lanes-handle, button') === null;
    }),
  candidates);
  expect(at, 'a point of bare zone').toBeDefined();
  return at!;
}

/** Whether the element is what a press on its middle lands on: nothing beside it is drawn over it there. */
export const onTop = (locator: Locator): Promise<boolean> =>
  locator.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });

export const centreOf = (box: Box): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/** Drags with the mouse from `from` to `to` in `steps` moves, holding the `hold` key (such as Shift) throughout if given. */
export async function drag(window: Page, from: Point, to: Point, { steps = 12, hold }: { steps?: number; hold?: string } = {}): Promise<void> {
  if (hold !== undefined) await window.keyboard.down(hold);
  await window.mouse.move(from.x, from.y);
  await window.mouse.down();
  await window.mouse.move(to.x, to.y, { steps });
  await window.mouse.up();
  if (hold !== undefined) await window.keyboard.up(hold);
}

/** Drags the middle of `handle` by `dx`, `dy`. */
export async function dragBy(window: Page, handle: Locator, dx: number, dy: number, steps = 8): Promise<void> {
  const from = centreOf((await handle.boundingBox())!);
  await drag(window, from, { x: from.x + dx, y: from.y + dy }, { steps });
}

/** Types a line into whatever has the keyboard, a terminal usually, and presses Enter. */
export async function run(page: Page, line: string): Promise<void> {
  await page.keyboard.type(line);
  await page.keyboard.press('Enter');
}

/**
 * Waits until `read` gives the same answer twice running, `every` ms apart: until what it reads (the view, the board's
 * layout) has stopped moving.
 */
export async function untilStill(read: () => Promise<string>, { every = 400, timeout }: { every?: number; timeout?: number } = {}): Promise<void> {
  let last: string | undefined;
  await expect
    .poll(
      async () => {
        const now = await read();
        const still = now === last;
        last = now;
        return still;
      },
      { intervals: [every], ...(timeout === undefined ? {} : { timeout }) },
    )
    .toBe(true);
}

/** The board's view, as React Flow transforms it: a pan or zoom changes it. */
export const viewTransform = (page: Page): Promise<string> =>
  page.locator('.react-flow__viewport').evaluate((viewport) => (viewport as HTMLElement).style.transform);

/** The board's view: where it is panned to, in screen pixels, and its zoom. */
export async function viewport(page: Page): Promise<{ x: number; y: number; zoom: number }> {
  const style = (await page.locator('.react-flow__viewport').getAttribute('style')) ?? '';
  // A number as CSS writes it, exponent too: a pan that eases to a stop can leave `-1.3635e-06px`.
  const number = String.raw`(-?[\d.]+(?:e[-+]?\d+)?)`;
  const match = new RegExp(String.raw`translate\(${number}px,\s*${number}px\)\s*scale\(${number}\)`).exec(style);
  if (!match) throw new Error(`unexpected viewport transform: ${style}`);
  return { x: Number(match[1]), y: Number(match[2]), zoom: Number(match[3]) };
}

/**
 * Waits for the view to stop moving once tiles have expanded: it follows a tile that opened past the edge when its
 * opening time is over, so a click or a measure before then can land where the view is about to leave.
 */
export async function viewSettled(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="expanded-tile"][data-opening]')).toHaveCount(0);
  await untilStill(() => viewTransform(page));
}

/** How the WebGL canvas in `terminal` lands on the screen's device pixels now. */
export const canvasOnScreen = (terminal: Locator) =>
  terminal.evaluate((pane) => {
    const canvas = pane.querySelector<HTMLCanvasElement>('.xterm-screen > canvas:not([class*="-layer"])')!;
    const box = pane.querySelector('.xterm-screen')!.getBoundingClientRect();
    const dpr = globalThis.devicePixelRatio;
    return { dpr, pixels: { width: canvas.width, height: canvas.height }, onScreen: { width: box.width * dpr, height: box.height * dpr }, corner: { x: box.left * dpr, y: box.top * dpr } };
  });

/**
 * `terminal` draws for the zoom on the screen it is on, its corner on a whole device pixel: each canvas pixel covers one
 * device pixel, or within an eighth of one where the zoomed cell is not a whole number of them (half a device pixel on a
 * cell of four or more). A terminal gets there a moment after the board comes to rest, so a shot of one waits for this
 * first.
 */
export async function expectSharp(terminal: Locator, { soft = false } = {}): Promise<void> {
  await expect
    .configure({ soft })
    .poll(async () => {
      const { pixels, onScreen, corner } = await canvasOnScreen(terminal);
      const stretch = Math.max(Math.abs(onScreen.width / pixels.width - 1), Math.abs(onScreen.height / pixels.height - 1));
      const offCorner = Math.max(Math.abs(corner.x - Math.round(corner.x)), Math.abs(corner.y - Math.round(corner.y)));
      return stretch <= 0.125 && offCorner < 0.05 ? 'sharp' : `canvas ${pixels.width}×${pixels.height}, on screen ${onScreen.width}×${onScreen.height} at ${corner.x}, ${corner.y}`;
    }, { timeout: 5_000 })
    .toBe('sharp');
}

/** The board's zoom, from its viewport's transform. */
export const boardZoom = (page: Page) => page.locator('.react-flow__viewport').evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).a);

/** Zooms the board with its button until `done`, each click waiting for `tile` to stop moving. */
export async function zoomUntil(page: Page, tile: Locator, button: 'Zoom In' | 'Zoom Out', done: (zoom: number) => boolean): Promise<void> {
  for (let i = 0; i < 16 && !done(await boardZoom(page)); i++) {
    await page.getByRole('button', { name: button }).click();
    await settledBox(tile);
  }
  expect(done(await boardZoom(page))).toBe(true);
}

/** Turns on the board's tethers in Settings › Board › What shows, as a user does: they are off by default. */
export async function showTethers(page: Page): Promise<void> {
  const settings = await openSettings(page, 'board.shows');
  const tethers = settingsSection(settings, 'What shows').getByRole('switch', { name: 'Tethers' });
  await tethers.check();
  await expect(tethers).toBeChecked();
  await settings.close();
}

/**
 * The room a note's body has that its text leaves empty, as it is drawn: none, if the note is as tall as the text it
 * shows. Read with a line budget's cap lifted, as a body stops at that cap however much room it has.
 */
export const emptyFoot = (body: Locator) => (): Promise<number> =>
  body.evaluate((element: HTMLElement) => {
    element.style.maxHeight = 'none';
    const room = element.offsetHeight;
    element.style.maxHeight = '';
    element.style.flex = '0 0 auto';
    const own = element.offsetHeight;
    element.style.flex = '';
    return room - own;
  });

/** Whether two boxes cover any of the same place. */
export const overlap = (one: Box, other: Box): boolean =>
  one.x < other.x + other.width && one.x + one.width > other.x && one.y < other.y + other.height && one.y + one.height > other.y;

/** Where an element's words are, which may be less than all of it. */
export const wordsBox = (element: Locator): Promise<Box> =>
  element.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const { x, y, width, height } = range.getBoundingClientRect();
    return { x, y, width, height };
  });
