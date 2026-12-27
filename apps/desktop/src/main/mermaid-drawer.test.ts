import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MAX_MERMAID_SOURCE } from '../shared/mermaid';
import { createMermaidDrawer, DRAW_MS, IDLE_MS, type MermaidPage } from './mermaid-drawer';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const svg = (label: string) => ({ svg: `<svg xmlns="http://www.w3.org/2000/svg">${label}</svg>`, width: 120, height: 80 });

/** A drawer whose pages answer with `answer`, and the pages it opened. */
function drawerWith(answer: (source: string) => Promise<unknown>) {
  const pages: { asked: string[]; closed: boolean }[] = [];
  /** Ends the newest page's process, whatever it is doing. */
  let endPage = () => {};
  const drawer = createMermaidDrawer({
    openPage: async (): Promise<MermaidPage> => {
      const page = { asked: [] as string[], closed: false };
      pages.push(page);
      const gone = new Promise<void>((resolve) => (endPage = resolve));
      return {
        gone,
        draw: (source) => {
          page.asked.push(source);
          return Promise.race([answer(source), gone.then(() => Promise.reject(new Error('gone')))]);
        },
        close: () => void (page.closed = true),
      };
    },
  });
  return { drawer, pages, endPage: () => endPage() };
}

const never = () => new Promise<never>(() => {});

it('gives the picture of a source, and serves it by the address it gave', async () => {
  const { drawer } = drawerWith(async (source) => svg(source));
  const drawing = await drawer.draw('graph TD', 'light');
  expect(drawing).toEqual({ url: expect.stringMatching(/^agent-board-image:\/\/mermaid-[0-9a-f]{64}\.svg$/), width: 120, height: 80 });
  expect(drawer.picture((drawing as { url: string }).url)).toBe(svg('graph TD').svg);
  expect(drawer.picture('agent-board-image://mermaid-nothing.svg')).toBeUndefined();
});

it('gives no picture for a drawing with more in it than a picture may have', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { drawer } = drawerWith(async () => svg('<script>alert(1)</script>'));
  expect(await drawer.draw('graph TD', 'light')).toEqual({ error: "This couldn't be drawn." });
  expect(warned.mock.calls).toEqual([['agent-board: refused a drawn Mermaid picture: an element']]);
  warned.mockRestore();
});

it('keeps the picture as main wrote it again, and not as the page gave it', async () => {
  const { drawer } = drawerWith(async () => svg("<g class = 'a>b' />"));
  const drawing = await drawer.draw('graph TD', 'light');
  expect(drawer.picture((drawing as { url: string }).url)).toBe(svg('<g class="a&gt;b"/>').svg);
});

it('draws a source once for each look', async () => {
  const { drawer, pages } = drawerWith(async (source) => svg(source));
  const [one, same] = await Promise.all([drawer.draw('graph TD', 'light'), drawer.draw('graph TD', 'light')]);
  expect(await drawer.draw('graph TD', 'light')).toEqual(one);
  expect(same).toEqual(one);
  expect(await drawer.draw('graph TD', 'dark')).not.toEqual(one);
  expect(pages.map((page) => page.asked)).toEqual([['graph TD', 'graph TD']]);
});

it('refuses a source that is too long, without a page seeing it', async () => {
  const { drawer, pages } = drawerWith(async (source) => svg(source));
  expect(await drawer.draw('x'.repeat(MAX_MERMAID_SOURCE + 1), 'light')).toEqual({ error: 'This source is too long to draw: the most is 50,000 characters.' });
  expect(pages).toEqual([]);
});

it('stops a drawing that never finishes, draws the next on a new page, and never tries that source again by itself', async () => {
  const { drawer, pages } = drawerWith((source) => (source === 'endless' ? never() : Promise.resolve(svg(source))));
  const stopped = { error: 'This took too long to draw, so it was stopped.', stopped: true };
  const endless = drawer.draw('endless', 'light');
  const next = drawer.draw('graph TD', 'light');
  await vi.advanceTimersByTimeAsync(DRAW_MS);
  expect(await endless).toEqual(stopped);
  expect(await next).toMatchObject({ width: 120 });
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(await drawer.draw('endless', 'light')).toEqual(stopped);
  expect(pages.map((page) => page.asked)).toEqual([['endless'], ['graph TD']]);
});

it('tries a stopped source again only when asked to, once, behind what waits, and stops it again', async () => {
  const { drawer, pages } = drawerWith((source) => (source === 'endless' ? never() : new Promise((resolve) => setTimeout(resolve, 100, svg(source)))));
  const drawn = () => pages.flatMap((page) => page.asked);
  void drawer.draw('endless', 'light', 'a');
  await vi.advanceTimersByTimeAsync(DRAW_MS);
  for (const by of ['a', 'b']) expect(await drawer.draw('endless', 'light', by)).toMatchObject({ stopped: true });
  expect(drawn()).toEqual(['endless']);
  void drawer.draw('one', 'light', 'c');
  void drawer.draw('two', 'light', 'd');
  const again = [drawer.draw('endless', 'light', 'a', true), drawer.draw('endless', 'light', 'b', true)];
  await vi.advanceTimersByTimeAsync(DRAW_MS + 200);
  expect(await Promise.all(again)).toEqual([expect.objectContaining({ stopped: true }), expect.objectContaining({ stopped: true })]);
  expect(await drawer.draw('endless', 'light', 'a')).toMatchObject({ stopped: true });
  expect(drawn()).toEqual(['endless', 'one', 'two', 'endless']);
});

it('draws a source it stopped once there is time for it, and leaves its other look stopped', async () => {
  let slow = true;
  const { drawer, pages } = drawerWith((source) => (slow ? never() : Promise.resolve(svg(source))));
  for (const look of ['light', 'dark'] as const) void drawer.draw('graph TD', look);
  await vi.advanceTimersByTimeAsync(2 * DRAW_MS);
  slow = false;
  expect(await drawer.draw('graph TD', 'light', 'a', true)).toMatchObject({ width: 120 });
  expect(await drawer.draw('graph TD', 'light', 'a')).toMatchObject({ width: 120 });
  expect(await drawer.draw('graph TD', 'dark', 'a')).toMatchObject({ stopped: true });
  expect(pages.flatMap((page) => page.asked)).toHaveLength(3);
});

it('draws nothing again but what it stopped: not a picture, a mistake, nor what a page only calls stopped', async () => {
  const { drawer, pages } = drawerWith((source) => Promise.resolve(source === 'good' ? svg('a') : { error: 'Parse error', stopped: true }));
  for (const source of ['good', 'bad']) {
    const was = await drawer.draw(source, 'light');
    expect(was).not.toHaveProperty('stopped');
    expect(await drawer.draw(source, 'light', 'a', true)).toEqual(was);
  }
  expect(pages.map((page) => page.asked)).toEqual([['good', 'bad']]);
});

it('draws in the order asked', async () => {
  const { drawer, pages } = drawerWith((source) => new Promise((resolve) => setTimeout(resolve, source.startsWith('slow') ? 3_000 : 100, svg(source))));
  const sources = ['slow a', 'good a', 'slow b', 'good b'];
  for (const source of sources) void drawer.draw(source, 'light');
  await vi.advanceTimersByTimeAsync(6_200);
  expect(pages.map((page) => page.asked)).toEqual([sources]);
});

it('leaves out what nothing waits for any more', async () => {
  const { drawer, pages } = drawerWith((source) => new Promise((resolve) => setTimeout(resolve, 100, svg(source))));
  void drawer.draw('first', 'light', 'one');
  const typedOver = drawer.draw('typed over', 'light', 'two');
  const typed = drawer.draw('typed', 'light', 'two');
  const closed = drawer.draw('closed', 'light', 'three');
  const shared = drawer.draw('shared', 'light', 'four');
  void drawer.draw('shared', 'light', 'five');
  drawer.withdraw('three');
  drawer.withdraw('four');
  // They are answered, so nothing hangs.
  for (const each of [typedOver, closed]) expect(await each).toHaveProperty('error');
  await vi.advanceTimersByTimeAsync(400);
  expect(await typed).toHaveProperty('url');
  expect(await shared).toHaveProperty('url');
  expect(pages[0]?.asked).toEqual(['first', 'typed', 'shared']);
  // What was left out is drawn when it is asked for again.
  const again = drawer.draw('closed', 'light', 'three');
  await vi.advanceTimersByTimeAsync(100);
  expect(await again).toHaveProperty('url');
});

it('says what is wrong with a source, cut short', async () => {
  const { drawer } = drawerWith(async () => ({ error: `Parse error on line 2:\n${'x'.repeat(5_000)}`, mistake: true }));
  const drawing = (await drawer.draw('graph', 'light')) as { error: string; mistake?: true };
  expect(drawing.mistake).toBe(true);
  expect(drawing.error).toMatch(/^Parse error on line 2:/);
  expect(drawing.error.length).toBeLessThanOrEqual(400);
});

it.each([undefined, 'text', { svg: '<html>', width: 1, height: 1 }, { ...svg('a'), width: Number.NaN }, { ...svg('a'), height: 0 }, { ...svg('a'), width: 1e9 }, svg('x'.repeat(5_000_000))])(
  "doesn't trust what the page answers (%#)",
  async (answer) => {
    const { drawer } = drawerWith(async () => answer);
    expect(await drawer.draw('graph TD', 'light')).toEqual({ error: "This couldn't be drawn." });
  },
);

/** A drawer whose pages do these in turn: never open, die as they are asked, or draw. */
function drawerOf(...turns: ('never opens' | 'dies' | 'draws')[]) {
  let opened = 0;
  const drawer = createMermaidDrawer({
    openPage: async () => {
      const turn = turns[opened++];
      if (turn === 'never opens') throw new Error('no page');
      return { gone: never(), draw: async () => (turn === 'dies' ? Promise.reject(new Error('gone')) : svg('ok')), close: () => {} };
    },
  });
  return { drawer, opened: () => opened };
}

it.each(['never opens', 'dies'] as const)('draws on another page when its page %s', async (turn) => {
  const { drawer, opened } = drawerOf(turn, 'draws');
  expect(await drawer.draw('graph TD', 'light')).toMatchObject({ width: 120 });
  expect(opened()).toBe(2);
});

it('drops a page that dies with nothing to draw, and has a new one for the next', async () => {
  const { drawer, pages, endPage } = drawerWith(async (source) => svg(source));
  await drawer.draw('a', 'light');
  endPage();
  await vi.advanceTimersByTimeAsync(0);
  expect(pages).toEqual([{ asked: ['a'], closed: true }]);
  expect(await drawer.draw('b', 'light')).toMatchObject({ width: 120 });
  expect(pages.map((page) => page.asked)).toEqual([['a'], ['b']]);
});

it('gives up on a source two pages died of, and draws the next', async () => {
  const { drawer, opened } = drawerOf('dies', 'dies', 'draws');
  expect(await drawer.draw('graph TD', 'light')).toEqual({ error: "This couldn't be drawn." });
  expect(await drawer.draw('graph TD', 'light')).toEqual({ error: "This couldn't be drawn." });
  expect(opened()).toBe(2);
  expect(await drawer.draw('graph LR', 'light')).toMatchObject({ width: 120 });
});

it('draws nothing more once closed, and leaves no page open', async () => {
  const { drawer, pages } = drawerWith(never);
  const asked = ['a', 'b', 'c'].map((source) => drawer.draw(source, 'light'));
  await vi.advanceTimersByTimeAsync(10);
  drawer.close();
  await vi.advanceTimersByTimeAsync(2 * DRAW_MS);
  for (const each of await Promise.all([...asked, drawer.draw('d', 'light')])) expect(each).toHaveProperty('error');
  expect(pages).toEqual([{ asked: ['a'], closed: true }]);
});

it('closes a page that opens after it was closed', async () => {
  const close = vi.fn();
  const draw = vi.fn(never);
  const drawer = createMermaidDrawer({ openPage: () => new Promise((resolve) => setTimeout(resolve, 100, { gone: never(), draw, close })) });
  const asked = drawer.draw('a', 'light');
  drawer.close();
  await vi.advanceTimersByTimeAsync(100);
  expect(await asked).toHaveProperty('error');
  expect(close).toHaveBeenCalledOnce();
  expect(draw).not.toHaveBeenCalled();
});

it('closes its page once nothing has been drawn for a while', async () => {
  const { drawer, pages } = drawerWith(async (source) => svg(source));
  await drawer.draw('a', 'light');
  await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
  await drawer.draw('b', 'light');
  await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
  expect(pages).toEqual([{ asked: ['a', 'b'], closed: false }]);
  await vi.advanceTimersByTimeAsync(1);
  expect(pages[0]?.closed).toBe(true);
});
