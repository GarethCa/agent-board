import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SheetToDraw } from '../shared/whiteboard-export';
import { createSheetDrawer, DIAGRAM_MS, DRAW_MS } from './export-window';

const sheet = (...kinds: string[]) => ({ view: { items: kinds.map((kind) => ({ kind })) }, agents: [], scope: { kind: 'whole' }, paged: false }) as unknown as SheetToDraw;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setUp() {
  let end = () => {};
  const close = vi.fn();
  return { drawer: createSheetDrawer(() => ({ id: 7, onGone: (gone) => (end = gone), close })), close, gone: () => end() };
}

it('hands the window its sheet, gives its answer, and closes it', async () => {
  const { drawer, close } = setUp();
  const asked = sheet('sticky');
  const drawn = drawer.draw(asked);
  expect(drawer.sheetOf(7)).toBe(asked);
  expect(close).not.toHaveBeenCalled();
  drawer.answer(7, { pages: [] });
  expect(await drawn).toEqual({ pages: [] });
  expect(close).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('answers no other window, nor one that has drawn', async () => {
  const { drawer } = setUp();
  const drawn = drawer.draw(sheet());
  expect(() => drawer.sheetOf(8)).toThrow('draws no export');
  drawer.answer(7, 1);
  await drawn;
  expect(() => drawer.answer(7, 2)).toThrow('draws no export');
});

it('gives up on one that never answers, later for each diagram, and closes it', async () => {
  const { drawer, close } = setUp();
  const drawn = expect(drawer.draw(sheet('mermaid', 'sticky', 'mermaid'))).rejects.toThrow('It took too long to draw. Try one section, or a selection.');
  await vi.advanceTimersByTimeAsync(DRAW_MS + 2 * DIAGRAM_MS - 1);
  expect(close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await drawn;
  expect(close).toHaveBeenCalledTimes(1);
});

it('says so when its page dies, and closes it', async () => {
  const { drawer, close, gone } = setUp();
  const drawn = expect(drawer.draw(sheet())).rejects.toThrow('It is too big to draw.');
  gone();
  await drawn;
  expect(close).toHaveBeenCalledTimes(1);
});

it('stops when it is no longer wanted, and closes it', async () => {
  const { drawer, close } = setUp();
  const wanted = new AbortController();
  const drawn = expect(drawer.draw(sheet(), wanted.signal)).rejects.toThrow('dropped');
  wanted.abort(new Error('dropped'));
  await drawn;
  expect(close).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
