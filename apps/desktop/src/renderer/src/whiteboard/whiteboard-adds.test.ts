import { describe, expect, it, vi } from 'vitest';
import type { Whiteboard } from '@agent-board/daemon/protocol';
import { chipOpens, makeWhiteboard, nextTitle, othersToOpen } from './whiteboard-adds';

const board = (id: string, over: Partial<Whiteboard> = {}): Whiteboard =>
  ({ id, title: id, huddle: 'chat', updatedAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z', ...over }) as Whiteboard;

describe('adding a whiteboard to a huddle', () => {
  it('names a new one after the last number taken', () => {
    expect(nextTitle([])).toBe('Whiteboard');
    expect(nextTitle([board('a', { title: 'Whiteboard' })])).toBe('Whiteboard 2');
    expect(nextTitle([board('a', { title: 'Whiteboard' }), board('b', { title: 'Whiteboard 2' })])).toBe('Whiteboard 3');
  });

  it('makes it a tab of the huddle, with one section to draw in', async () => {
    const api = { create: vi.fn(async () => board('new')), change: vi.fn(async () => ({}) as never) };
    expect(await makeWhiteboard(api, 'chat', [])).toEqual({ id: 'new' });
    expect(api.create).toHaveBeenCalledWith({ title: 'Whiteboard', huddle: 'chat' });
    expect(api.change).toHaveBeenCalledWith('new', [expect.objectContaining({ op: 'add', kind: 'section', data: { title: 'Sketch', color: null } })]);
  });

  it('makes one in no huddle, for the board', async () => {
    const api = { create: vi.fn(async () => board('new')), change: vi.fn(async () => ({}) as never) };
    expect(await makeWhiteboard(api, undefined, [])).toEqual({ id: 'new' });
    expect(api.create).toHaveBeenCalledWith({ title: 'Whiteboard' });
  });

  it('still answers the one it made when its section could not be added, and says why', async () => {
    const sectionError = new Error('no daemon');
    const api = { create: vi.fn(async () => board('new')), change: vi.fn(() => Promise.reject(sectionError)) };
    expect(await makeWhiteboard(api, 'chat', [])).toEqual({ id: 'new', sectionError });
  });

  it('offers every one the huddle does not have, the latest drawn on first, saying which huddle it would leave', () => {
    const all = [board('mine'), board('loose', { huddle: null }), board('theirs', { huddle: 'other', updatedAt: '2026-02-01T00:00:00.000Z' })];
    const agents = [{ sessionId: 'other', name: 'Planner' }];
    expect(othersToOpen(all, 'chat', agents)).toEqual([
      { id: 'theirs', title: 'theirs', from: 'Planner' },
      { id: 'loose', title: 'loose', from: undefined },
    ]);
  });

  it("opens, from a tile's one chip, the one being written on, else the latest drawn on", () => {
    const list = [board('a'), board('b', { updatedAt: '2026-02-01T00:00:00.000Z' })];
    expect(chipOpens(list, () => false)?.id).toBe('b');
    expect(chipOpens(list, (id) => id === 'a')?.id).toBe('a');
    expect(chipOpens([], () => false)).toBeUndefined();
  });
});
