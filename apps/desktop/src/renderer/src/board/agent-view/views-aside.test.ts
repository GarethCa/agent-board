import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { ACTIVITY_TAB, BOARD_TAB, leaveView, viewUnread, whiteboardTab, type PopUpView } from '../agent-popup';
import { viewTabInSide } from './AgentViewTabs';
import { usePopUpRow } from './use-agent-view-row';

type Row = ReturnType<typeof usePopUpRow>;

const fern = { sessionId: 'fern', name: 'Fern', zoneId: 'z1', endedAt: null } as Agent;
const plan = whiteboardTab('w1');
const views = [BOARD_TAB, ACTIVITY_TAB, plan].map((key) => ({ key, label: key })) as PopUpView[];
const select = vi.fn();

beforeEach(() => vi.clearAllMocks());

/** Fern's row after `acts`, one a render, its sides having the views `aside` says once that many are done. */
function rowAfter(acts: readonly ((row: Row) => void)[], aside: (done: number) => readonly string[], of = 'fern') {
  let row!: Row;
  let done = 0;
  const Rows = () => {
    row = usePopUpRow({ own: fern, helpers: [], views, popped: [], on: undefined, openAtFirst: [BOARD_TAB], huddle: true, onPopped: vi.fn(), aside: { of, keys: aside(done), select }, root: { current: null } });
    const act = acts[done];
    if (act !== undefined) {
      done += 1;
      act(row);
    }
    return null;
  };
  renderToStaticMarkup(createElement(Rows));
  return row;
}

describe('a view in a side', () => {
  it('has no tab in the row, where the others keep theirs', () => {
    expect(rowAfter([], () => []).order).toEqual([BOARD_TAB, 'fern', plan]);
    expect(rowAfter([], () => [BOARD_TAB]).order).toEqual(['fern', plan]);
    expect(rowAfter([], () => [plan]).order).toEqual([BOARD_TAB, 'fern']);
  });

  it('keeps its tab while the side is of an agent not shown', () => {
    expect(rowAfter([], () => [BOARD_TAB], 'moss').order).toContain(BOARD_TAB);
  });

  it('is gone to where it is, not opened over every side', () => {
    const row = rowAfter([(at) => at.pick(BOARD_TAB)], () => [BOARD_TAB]);
    expect(select).toHaveBeenCalledExactlyOnceWith(BOARD_TAB);
    expect(row.view).toBeUndefined();
  });

  it('is gone to from under another view, which goes', () => {
    const row = rowAfter([(at) => at.pick(ACTIVITY_TAB), (at) => at.pick(BOARD_TAB)], () => [BOARD_TAB]);
    expect(select).toHaveBeenCalledExactlyOnceWith(BOARD_TAB);
    expect(row.view).toBeUndefined();
  });

  it('counts as open for the sidebar', () => {
    expect(rowAfter([], () => [ACTIVITY_TAB]).open).toContain(ACTIVITY_TAB);
  });

  it('is closed for good by the × there, if it closes at all', () => {
    const openActivity = (at: Row) => at.pick(ACTIVITY_TAB);
    const toFern = (at: Row) => at.pick('fern');
    const nothing = (at: Row) => at.takeBack([]);
    // In a side for a render, then in none.
    const during = (key: string) => (done: number) => (done === 3 ? [key] : []);
    expect(rowAfter([openActivity, toFern, nothing, nothing], during(ACTIVITY_TAB)).order).not.toContain(ACTIVITY_TAB);
    expect(rowAfter([nothing, nothing, nothing, nothing], during(BOARD_TAB)).order).toContain(BOARD_TAB);
    expect(rowAfter([nothing, nothing, nothing, nothing], during(plan)).order).toContain(plan);
  });
});

describe('a view back from a side', () => {
  it('is on where it is dropped in the row', () => {
    const row = rowAfter([(at) => at.move(ACTIVITY_TAB, 1)], (done) => (done === 0 ? [ACTIVITY_TAB] : []));
    expect(row.view).toBe(ACTIVITY_TAB);
    expect(select).not.toHaveBeenCalled();
  });

  it('is on when the last side left was showing it', () => {
    // The body lets go of it, then the row shows it, before the row hears that no side has it.
    const row = rowAfter([(at) => { at.takeBack([ACTIVITY_TAB]); at.pick(ACTIVITY_TAB); }], (done) => (done === 0 ? [ACTIVITY_TAB] : []));
    expect(row.view).toBe(ACTIVITY_TAB);
    expect(select).not.toHaveBeenCalled();
  });
});

describe('a tab dropped under the view that is on', () => {
  it('is what shows, another view or an agent', () => {
    const row = rowAfter([(at) => at.pick(ACTIVITY_TAB), (at) => { at.takeBack([ACTIVITY_TAB, BOARD_TAB]); at.pick(BOARD_TAB); }], () => []);
    expect(row.view).toBe(BOARD_TAB);
    expect(rowAfter([(at) => at.pick(ACTIVITY_TAB), (at) => at.pick('fern')], () => []).view).toBeUndefined();
  });

  it('has the view go when it is no tab of the row', () => {
    const row = rowAfter([(at) => at.pick(ACTIVITY_TAB), (at) => leaveView(at)], () => []);
    expect(row.view).toBeUndefined();
    expect(row.shown.sessionId).toBe('fern');
  });
});

describe('a view a screen does not have', () => {
  it('may only not have been read: Activity, and a whiteboard, until each is', () => {
    const none = { activity: false, whiteboards: false };
    expect([ACTIVITY_TAB, plan, BOARD_TAB].map((key) => viewUnread(key, none))).toEqual([true, true, false]);
    expect(viewUnread(ACTIVITY_TAB, { ...none, activity: true })).toBe(false);
    expect(viewUnread(plan, { ...none, whiteboards: true })).toBe(false);
  });
});

describe("a view's tab in the strip of a side", () => {
  const tab = (id: string, { on = false, renaming = false } = {}) => viewTabInSide(id, 'Plan', { on, renaming, rename: vi.fn() });

  it("has its icon, and a whiteboard's ⋯ only while it is on", () => {
    expect(Object.keys(tab(BOARD_TAB, { on: true }))).toEqual(['icon']);
    expect(tab(plan, { on: true }).mark).toMatchObject({ props: { id: 'w1', title: 'Plan', onRename: expect.any(Function) as unknown } });
    expect(tab(plan).mark).toEqual(expect.objectContaining({ props: { id: 'w1' } }));
  });

  it('has the name field while a whiteboard is renamed', () => {
    expect(tab(plan).editing).toBeUndefined();
    expect(tab(plan, { renaming: true }).editing).toBeDefined();
  });
});
