import { describe, expect, it } from 'vitest';
import { paneOfSurface, singlePane, windowPanes, type Surface, type WindowLayout } from '@agent-board/daemon/window-layout';
import { placeBeside, placeBesideOf, placeWhereRoom, sideOf, splitBeside, splitSurfaces } from './open-beside';

const own: Surface = { kind: 'own' };
const pr: Surface = { kind: 'pr', repo: 'acme/app', number: 7 };
const web: Surface = { kind: 'web', id: 'w', url: 'https://example.com' };
const review: Surface = { kind: 'review', sessionId: 'a' };

const ids = () => {
  let next = 0;
  return () => `id${++next}`;
};

describe('opening a tab beside the focused pane', () => {
  it('splits the pane, the tab in a new pane on its right, the divider where the sides want it', () => {
    const layout: WindowLayout = { ...singlePane([own]), id: 'p' };
    const sides: string[] = [];
    const next = placeBeside(layout, pr, 'p', ids(), (first, second) => {
      sides.push(`${sideOf(first)} ${sideOf(second)}`);
      return 0.37;
    });
    expect(next).toMatchObject({ type: 'split', direction: 'horizontal', ratio: 0.37, first: { id: 'p' }, second: { tabs: [pr], active: 'pr:acme/app#7' } });
    expect(sides).toEqual(['terminal page']);
    expect(sideOf({ kind: 'own-view', view: 'chat' })).toBe('terminal');
  });

  it('moves a tab out of the focused pane into its own beside it', () => {
    const layout: WindowLayout = { ...singlePane([own, pr]), id: 'p' };
    const next = placeBeside(layout, pr, 'p', ids(), () => 0.5);
    expect(windowPanes(next).map((pane) => pane.tabs)).toEqual([[own], [pr]]);
  });

  it('only shows a tab already in another pane', () => {
    const layout: WindowLayout = { type: 'split', id: 's', direction: 'horizontal', ratio: 0.5, first: { type: 'pane', id: 'a', tabs: [own], active: 'own' }, second: { type: 'pane', id: 'b', tabs: [web, pr], active: 'web:w' } };
    const next = placeBeside(layout, pr, 'a', ids(), () => 0.2);
    expect(next).toMatchObject({ ratio: 0.5, second: { active: 'pr:acme/app#7' } });
  });

  it("leaves a pane's only tab in it, shown", () => {
    const layout: WindowLayout = { ...singlePane([pr]), id: 'p' };
    expect(placeBeside(layout, pr, 'p', ids(), () => 0.2)).toEqual(layout);
  });
});

describe('opening a tab beside another', () => {
  it('shows the other in the focused pane first, then the tab in a pane of its own right of it', () => {
    const layout: WindowLayout = { ...singlePane([own]), id: 'p' };
    const sides: string[] = [];
    const next = placeBesideOf(layout, review, pr, 'p', ids(), (first, second) => {
      sides.push(`${sideOf(first)} ${sideOf(second)}`);
      return 0.5;
    });
    expect(windowPanes(next).map((pane) => [pane.tabs, pane.active])).toEqual([
      [[own, review], 'review:a'],
      [[pr], 'pr:acme/app#7'],
    ]);
    expect(sides).toEqual(['page page']);
  });

  it('puts the tab beside the other where it already is', () => {
    const layout = placeBeside({ ...singlePane([own]), id: 'p' }, review, 'p', ids(), () => 0.5);
    const next = placeBesideOf(layout, review, pr, 'p', ids(), () => 0.5);
    expect(windowPanes(next).map((pane) => pane.tabs)).toEqual([[own], [review], [pr]]);
    expect(paneOfSurface(next, 'pr:acme/app#7')?.active).toBe('pr:acme/app#7');
  });
});

describe('opening a tab beside another in a narrow window', () => {
  it('stacks the tab below the other', () => {
    const layout: WindowLayout = { ...singlePane([own]), id: 'p' };
    const next = placeBesideOf(layout, review, pr, 'p', ids(), () => 0.5, 'bottom');
    expect(next).toMatchObject({ type: 'split', direction: 'vertical', ratio: 0.5, first: { tabs: [own, review], active: 'review:a' }, second: { tabs: [pr] } });
  });

  it("keeps the two panes there are when the pull request's holds the focus: the review joins the other", () => {
    const layout: WindowLayout = { type: 'split', id: 's', direction: 'horizontal', ratio: 0.5, first: { type: 'pane', id: 'a', tabs: [own], active: 'own' }, second: { type: 'pane', id: 'b', tabs: [pr], active: 'pr:acme/app#7' } };
    const next = placeBesideOf(layout, review, pr, 'b', ids(), () => 0.5);
    expect(windowPanes(next).map((pane) => [pane.tabs, pane.active])).toEqual([
      [[own, review], 'review:a'],
      [[pr], 'pr:acme/app#7'],
    ]);
  });
});

// At 13px, a pane under 624 px has no room for two sides of 40 columns.
describe('how a pane is split for a tab beside it', () => {
  const simulator: Surface = { kind: 'simulator', udid: 'phone' };

  it('puts a simulator to its right however narrow the pane, where another tab goes below', () => {
    expect(splitBeside(simulator, 560, 13).edge).toBe('right');
    expect(splitBeside(pr, 560, 13).edge).toBe('bottom');
    expect(splitBeside(pr, 900, 13).edge).toBe('right');
  });

  it('rests the divider at 120 columns of terminal on a wide screen, and halfway below or in a pane not drawn', () => {
    const wide = splitBeside(pr, 2400, 13).ratioOf(own, pr);
    expect(wide).toBeGreaterThan(0.3);
    expect(wide).toBeLessThan(0.5);
    expect(splitBeside(pr, 560, 13).ratioOf(own, pr)).toBe(0.5);
    expect(splitBeside(pr, 0, 13)).toMatchObject({ edge: 'right' });
    expect(splitBeside(pr, 0, 13).ratioOf(own, pr)).toBe(0.5);
  });
});

describe('what side a surface is', () => {
  it('counts sessions as terminals, and the rest as pages', () => {
    expect([own, { kind: 'shell', shellId: 's' }, { kind: 'session', target: { kind: 'agent', id: 'a' } }].map((each) => sideOf(each as Surface))).toEqual(['terminal', 'terminal', 'terminal']);
    expect([pr, web].map(sideOf)).toEqual(['page', 'page']);
  });
});

it('names the new pane with the first new id', () => {
  const layout: WindowLayout = { ...singlePane([own]), id: 'p' };
  expect(paneOfSurface(placeBeside(layout, web, 'p', ids(), () => 0.5), 'web:w')?.id).toBe('id1');
});

describe('what shows either side of a divider', () => {
  const layout: WindowLayout = {
    type: 'split',
    id: 'outer',
    direction: 'horizontal',
    ratio: 0.5,
    first: { type: 'split', id: 'inner', direction: 'vertical', ratio: 0.5, first: { type: 'pane', id: 'a', tabs: [own], active: 'own' }, second: { type: 'pane', id: 'b', tabs: [web, pr], active: 'pr:acme/app#7' } },
    second: { type: 'pane', id: 'c', tabs: [web], active: 'web:w' },
  };

  it('gives the surfaces the panes nearest the divider show', () => {
    expect(splitSurfaces(layout, 'outer')).toEqual({ first: pr, second: web });
    expect(splitSurfaces(layout, 'inner')).toEqual({ first: own, second: pr });
  });

  it('has none for a split gone', () => {
    expect(splitSurfaces(layout, 'gone')).toBeUndefined();
  });
});

describe('opening a tab beside another where a side needs room', () => {
  const layout: WindowLayout = { ...singlePane([own]), id: 'p' };
  const place = () => ({ paneId: 'p', newId: ids(), ratioOf: () => 0.4, edge: 'right' as const, waiting: false, opening: false });
  const splits = (next: WindowLayout) => (next.type === 'split' ? next.direction : 'none');

  it('goes where it was asked to while there is room', () => {
    expect(placeWhereRoom(layout, { surface: pr, beside: true }, place(), () => true)).toMatchObject({ layout: { direction: 'horizontal', ratio: 0.4 } });
  });

  it('goes on the other edge where only that has room, half and half', () => {
    const below = placeWhereRoom(layout, { surface: pr, beside: true }, place(), (after) => splits(after) === 'vertical');
    expect(below.layout).toMatchObject({ direction: 'vertical', ratio: 0.5, second: { tabs: [pr] } });
    const right = placeWhereRoom(layout, { surface: pr, beside: true }, { ...place(), edge: 'bottom' }, (after) => splits(after) === 'horizontal');
    expect(right.layout).toMatchObject({ direction: 'horizontal', ratio: 0.5 });
  });

  it('is still opened with room on neither, as a tab that shows', () => {
    const none = (after: WindowLayout) => splits(after) === 'none';
    expect(placeWhereRoom(layout, { surface: pr, beside: true }, place(), none)).toEqual({ layout: { type: 'pane', id: 'p', tabs: [own, pr], active: 'pr:acme/app#7' }, focused: 'p' });
    expect(windowPanes(placeWhereRoom(layout, { surface: pr, beside: true, besideOf: review }, place(), none).layout)).toMatchObject([{ tabs: [own, review, pr], active: 'pr:acme/app#7' }]);
  });

  it('stays behind what an agent that waits shows, when the app opened it', () => {
    const none = (after: WindowLayout) => splits(after) === 'none';
    const placed = placeWhereRoom(layout, { surface: pr, beside: true, besideOf: review, unasked: true, besideUnasked: true }, { ...place(), waiting: true }, none);
    expect(placed).toEqual({ layout: { type: 'pane', id: 'p', tabs: [own, review, pr], active: 'own' }, focused: undefined });
  });

  it('never puts a simulator below', () => {
    const phone: Surface = { kind: 'simulator', udid: 'x' };
    expect(windowPanes(placeWhereRoom(layout, { surface: phone, beside: true }, place(), (after) => splits(after) !== 'horizontal').layout)).toHaveLength(1);
  });
});
