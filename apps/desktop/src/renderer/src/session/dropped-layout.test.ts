import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { placeSurface, reconcileWindow, removeSurface, selectSurface, singlePane, surfaceKey, windowPanes, type Surface, type WindowLayout } from '@agent-board/daemon/window-layout';
import { setSplitRatio } from '@agent-board/daemon/pane-layout';
import { agentOfSurface, agentSurface, drawnLayout, droppedLayout, dropWords, keptUndrawn, noteShown, opensBeside, rowTabOf, rowTabSurface, settleRow, surfaceOfDrag, surfaceWords, tidyRow, underCover, wholePlacement } from './dropped-layout';
import { ownHalf } from './own-halves';
import { windowSurfaces } from './tabs';

const own: Surface = { kind: 'own' };
const shell: Surface = { kind: 'shell', shellId: 's1' };
const moss = agentSurface('moss');
const alone = singlePane([own]);
const pane = windowPanes(alone)[0]!.id;
const ids = () => {
  let made = 0;
  return () => `new-${(made += 1)}`;
};
/** What each pane has, its first the leftmost or topmost: its tabs, the one it shows in brackets. */
const drawn = (layout: WindowLayout) =>
  windowPanes(layout).map((each) =>
    each.tabs
      .map((tab) => {
        const name = agentOfSurface(tab) ?? tab.kind;
        return each.active === (tab.kind === 'own' ? 'own' : tab.kind === 'shell' ? `shell:${tab.shellId}` : `session:agent:${name}`) ? `[${name}]` : name;
      })
      .join(' '),
  );
const words = (surface: Surface, tabs: readonly Surface[] = [surface]) => surfaceWords(surface, { ownId: 'fern', view: 'chat', tabs, nameOf: (id) => ({ fern: 'Fern', moss: 'Moss' })[id] });

describe('a tab dropped on the panes', () => {
  it('shows in a new pane at the edge, the side it left keeping its own tab', () => {
    expect(drawn(droppedLayout(alone, moss, { pane, edge: 'right' }, undefined, ids()))).toEqual(['[own]', '[moss]']);
    expect(drawn(droppedLayout(alone, moss, { pane, edge: 'top' }, undefined, ids()))).toEqual(['[moss]', '[own]']);
  });

  it('leaves its side to the agent that fills it, when it was the only tab', () => {
    expect(drawn(droppedLayout(alone, own, { pane, edge: 'left' }, moss, ids()))).toEqual(['[own]', '[moss]']);
  });

  it('changes nothing when it is the only tab and nothing fills its side', () => {
    expect(drawn(droppedLayout(alone, own, { pane, edge: 'left' }, undefined, ids()))).toEqual(['[own]']);
  });

  it('takes nothing to fill a side that still has a tab', () => {
    expect(drawn(droppedLayout(singlePane([own, shell]), shell, { pane, edge: 'right' }, moss, ids()))).toEqual(['[own]', '[shell]']);
  });

  it('joins the tabs of a pane it is dropped in the middle of, showing', () => {
    expect(drawn(droppedLayout(alone, moss, { pane }, undefined, ids()))).toEqual(['own [moss]']);
  });
});

describe('the side a dragged tab leaves', () => {
  const web: Surface = { kind: 'shell', shellId: 's2' };
  const three = singlePane([own, shell, web]);
  const id = windowPanes(three)[0]!.id;
  // The chat, then the second shell.
  const seen = [selectSurface(three, 'own'), selectSurface(three, 'shell:s2')].reduce(noteShown, {});
  const on = selectSurface(three, 'shell:s2');
  const left = (layout: WindowLayout) => windowPanes(layout).find((each) => each.id === id)?.active;

  it('shows the tab it showed before, not the one next to it', () => {
    expect(left(droppedLayout(on, web, { pane: id, edge: 'right' }, undefined, ids(), seen))).toBe('own');
    expect(left(droppedLayout(on, web, { pane: id, edge: 'right' }, undefined, ids()))).toBe('shell:s1');
    expect(dropWords(on, web, { pane: id, edge: 'right' }, undefined, words, seen)).toEqual({ dropped: 'the shell', stays: 'Fern’s chat' });
  });

  it('does as its tab goes to another side too, the dragged tab showing there', () => {
    const split = droppedLayout(on, moss, { pane: id, edge: 'right' }, undefined, ids(), seen);
    const to = windowPanes(split).find((each) => each.id !== id)!.id;
    const moved = droppedLayout(split, web, { pane: to }, undefined, ids(), noteShown(seen, split));
    expect(windowPanes(moved).map((each) => each.active)).toEqual(['own', 'shell:s2']);
  });

  it('keeps showing its tab when the one dragged was behind it', () => {
    expect(left(droppedLayout(on, shell, { pane: id, edge: 'right' }, undefined, ids(), seen))).toBe('shell:s2');
  });

  it('passes over a tab closed since, and forgets a pane that has gone', () => {
    const closed = singlePane([own, shell, web]);
    const pane = windowPanes(closed)[0]!.id;
    expect(windowPanes(droppedLayout(selectSurface(closed, 'shell:s2'), web, { pane, edge: 'right' }, undefined, ids(), { [pane]: ['own', 'shell:gone', 'shell:s2'] }))[0]!.active).toBe('own');
    expect(Object.keys(noteShown({ gone: ['own'] }, alone))).toEqual([pane]);
  });
});

describe('the words in the halves', () => {
  it('say what is dropped and what the other side will show', () => {
    expect(dropWords(alone, moss, { pane, edge: 'right' }, undefined, words)).toEqual({ dropped: 'Moss’s chat', stays: 'Fern’s chat' });
    expect(dropWords(alone, own, { pane, edge: 'right' }, moss, words)).toEqual({ dropped: 'Fern’s chat', stays: 'Moss’s chat' });
  });

  it('say only what is dropped in the middle', () => {
    expect(dropWords(alone, shell, { pane }, undefined, words)).toEqual({ dropped: 'the shell', stays: undefined });
  });

  it('are none for a drop that changes nothing', () => {
    expect(dropWords(alone, own, { pane, edge: 'right' }, undefined, words)).toBeUndefined();
    expect(dropWords(alone, own, { pane }, undefined, words)).toBeUndefined();
  });

  it('name a tab by its kind, a web page by its name, and an agent not known by its view', () => {
    expect(words(shell)).toBe('the shell');
    expect(words(agentSurface('gone'))).toBe('the chat');
    expect(words({ kind: 'session', target: { kind: 'shell', id: 's2' } })).toBe('the shell');
  });

  it('name a view of the row', () => {
    expect(['board', 'activity', 'whiteboard:w1'].map((id) => words(rowTabSurface(id)))).toEqual(['the board', 'the activity', 'the whiteboard']);
    expect(dropWords(alone, rowTabSurface('board'), { pane, edge: 'right' }, undefined, words)).toEqual({ dropped: 'the board', stays: 'Fern’s chat' });
  });

  it('take a shell dragged from anywhere as its tab', () => {
    expect(surfaceOfDrag({ kind: 'surface', surface: moss, from: { kind: 'agent', id: 'fern' } })).toEqual(moss);
    expect(surfaceOfDrag({ kind: 'tab', shellId: 's1', from: { kind: 'agent', id: 'fern' } })).toEqual(shell);
  });
});

describe("an agent's chat beside its terminal", () => {
  const half = ownHalf('terminal');
  const edge = { pane, edge: 'right' } as const;
  const split = droppedLayout(alone, own, edge, half, ids());

  it('is its only tab dropped at an edge, the chat it showed going there and the terminal staying', () => {
    expect(windowPanes(split).map((each) => each.active)).toEqual(['own-view', 'own']);
    expect(dropWords(alone, own, edge, half, words)).toEqual({ dropped: 'Fern’s chat', stays: 'Fern’s terminal' });
  });

  it('is a word of the header dropped there too, the tab staying with the other view', () => {
    const dropped = droppedLayout(alone, half, edge, undefined, ids());
    expect(windowPanes(dropped).map((each) => each.active)).toEqual(['own', 'own-view']);
    expect(dropWords(alone, half, edge, undefined, words)).toEqual({ dropped: 'Fern’s terminal', stays: 'Fern’s chat' });
    // The chat's own word leaves the terminal, whatever was showing.
    expect(dropWords(alone, ownHalf('chat'), edge, undefined, words)).toEqual({ dropped: 'Fern’s chat', stays: 'Fern’s terminal' });
  });

  it('does not split again at an edge of its own side, and goes back in the middle of the other', () => {
    const [left, right] = windowPanes(split).map((each) => each.id);
    expect(dropWords(split, own, { pane: right!, edge: 'top' }, undefined, words)).toBeUndefined();
    expect(dropWords(split, half, { pane: left!, edge: 'top' }, undefined, words)).toBeUndefined();
    expect(dropWords(split, own, { pane: left! }, undefined, words)).toMatchObject({ stays: undefined });
  });
});

describe('the panes under a row of agents', () => {
  const split = droppedLayout(alone, moss, { pane, edge: 'right' }, undefined, ids());

  it('keep an agent of the row beside another', () => {
    expect(tidyRow(split, { tabs: ['moss'], popped: [] })).toEqual({ layout: split, left: [], pick: undefined });
  });

  it('keep the side of one popped out, undrawn until it is back', () => {
    const tidied = tidyRow(split, { tabs: [], popped: ['moss'] });
    expect(tidied).toEqual({ layout: split, left: [], pick: undefined });
    expect(tidied.layout).toBe(split);
    expect(drawn(drawnLayout(split, ['moss']))).toEqual(['[own]']);
    expect(drawnLayout(split, [])).toBe(split);
  });

  it('put one popped out behind the tab drawn in its pane, in its place, once', () => {
    const joined = selectSurface(singlePane([own, moss, shell]), surfaceKey(moss));
    const id = windowPanes(joined)[0]!.id;
    const row = { tabs: [], popped: ['moss'] };
    const seen = { [id]: ['shell:s1', surfaceKey(moss)] };
    expect(windowPanes(drawnLayout(joined, row.popped, seen))[0]!.active).toBe('shell:s1');
    const { layout } = tidyRow(joined, row, seen);
    expect(windowPanes(layout)[0]).toMatchObject({ tabs: [own, moss, shell], active: 'shell:s1' });
    expect(tidyRow(layout, row, seen).layout).toBe(layout);
  });

  it('leave an agent to the row once its pane is the last drawn, one popped out keeping its side', () => {
    const three = droppedLayout(split, agentSurface('ivy'), { pane }, undefined, ids());
    const { layout, pick } = tidyRow(three, { tabs: ['ivy'], popped: ['moss'] });
    expect(pick).toBe('ivy');
    expect(windowPanes(layout).map((each) => each.tabs)).toEqual([[own], [moss]]);
  });

  it('take a drop as drawn, a side not drawn out of its reckoning', () => {
    const drop = (fill?: Surface) => droppedLayout(split, own, { pane, edge: 'right' }, fill, ids(), {}, ['moss']);
    expect(drop()).toBe(split);
    expect(windowPanes(drawnLayout(drop(agentSurface('ivy')), ['moss'])).map((each) => each.active)).toEqual([surfaceKey(agentSurface('ivy')), 'own']);
    expect(dropWords(split, own, { pane, edge: 'right' }, undefined, words, {}, ['moss'])).toBeUndefined();
  });

  it('put a tab where it is dropped in the strip as drawn', () => {
    const web: Surface = { kind: 'web', id: 'w', url: '' };
    const joined = singlePane([own, moss, shell, web]);
    const { id } = windowPanes(joined)[0]!;
    const dropped = droppedLayout(joined, web, { pane: id, index: 1 }, undefined, ids(), {}, ['moss']);
    expect(windowPanes(drawnLayout(dropped, ['moss']))[0]!.tabs).toEqual([own, web, shell]);
    expect(windowPanes(dropped)[0]!.tabs).toEqual([own, moss, web, shell]);
    expect(wholePlacement(joined, { pane: id, index: 3 }, ['moss'])).toEqual({ pane: id, index: 4 });
    expect(wholePlacement(joined, { pane: id, edge: 'left' }, ['moss'])).toEqual({ pane: id, edge: 'left' });
  });

  it('put a shell arriving from another window where it was dropped in the strip as drawn', () => {
    const web: Surface = { kind: 'web', id: 'w', url: '' };
    const joined = singlePane([own, moss, web]);
    const { id } = windowPanes(joined)[0]!;
    // Dropped after the web tab, the last of the two drawn.
    const placement = () => wholePlacement(joined, { pane: id, index: 2 }, ['moss']);
    const arrived = reconcileWindow(joined, [own, moss, web, shell], { newId: ids(), placement });
    expect(windowPanes(drawnLayout(arrived, ['moss']))[0]!.tabs).toEqual([own, web, shell]);
  });

  it("take no agent asked for that they wouldn't draw", () => {
    const row = { ownAgentOnly: false, popped: ['moss'] };
    expect(keptUndrawn(moss, row)).toBe(true);
    expect(keptUndrawn(agentSurface('ivy'), row)).toBe(false);
    expect(keptUndrawn(agentSurface('ivy'), { ownAgentOnly: true, popped: [] })).toBe(true);
    expect(keptUndrawn(shell, { ownAgentOnly: true, popped: ['moss'] })).toBe(false);
  });

  it('open beside another agent only where one is drawn in a side', () => {
    expect(opensBeside(split, [])).toBe(true);
    expect(opensBeside(split, ['moss'])).toBe(false);
    expect(opensBeside(droppedLayout(alone, shell, { pane, edge: 'right' }, undefined, ids()), [])).toBe(false);
    expect(opensBeside(undefined, [])).toBe(false);
  });

  it('leave its tab to the row with one pane left, which shows it if the pane did', () => {
    const joined = droppedLayout(split, moss, { pane }, undefined, ids());
    const tidied = tidyRow(joined, { tabs: ['moss'], popped: [] });
    expect(drawn(tidied.layout)).toEqual(['[own]']);
    expect(tidied.pick).toBe('moss');
  });

  it('lose the side of an agent removed since, with no empty side left', () => {
    const agents = [{ sessionId: 'fern', name: 'Fern' }] as Agent[];
    const owner = { kind: 'agent', agent: agents[0]! } as const;
    const there = windowSurfaces(owner, [], windowPanes(split).flatMap((each) => each.tabs), { agents, tiles: [] });
    expect(reconcileWindow(split, there.map((each) => each.surface), { newId: ids() })).toEqual(alone);
  });

  it('are kept tidied before the row shows the agent the last pane had, and leave the row be otherwise', () => {
    const calls: string[] = [];
    const row = { tabs: ['moss'], popped: [], pick: (id: string) => void calls.push(`pick ${id}`) };
    const keep = vi.fn((layout: WindowLayout) => void calls.push(`keep ${drawn(layout).join(' | ')}`));
    const joined = droppedLayout(split, moss, { pane }, undefined, ids());
    expect(settleRow(joined, row, keep)).toBe(keep.mock.calls[0]![0]);
    expect(settleRow(split, row, keep)).toBe(split);
    expect(calls).toEqual(['keep [own]', 'pick moss', 'keep [own] | [moss]']);
  });

  it("keep a tab of an agent that isn't in the row", () => {
    const joined = droppedLayout(alone, moss, { pane }, undefined, ids());
    expect(tidyRow(joined, { tabs: ['ivy'], popped: [] })).toEqual({ layout: joined, left: [], pick: undefined });
  });
});

// One rule for both: an agent popped out into its own window, and any other agent in an expanded tile.
describe("a hidden agent's side", () => {
  const hidden = ['moss'];
  /** Fern's own tab on the left, Moss on the right. */
  const split = droppedLayout(alone, moss, { pane, edge: 'right' }, undefined, ids());
  const side = windowPanes(split)[1]!.id;
  let made = 0;
  const newId = () => `made-${(made += 1)}`;
  /** The same with a shell under Fern's own tab. */
  const three = placeSurface(split, shell, { pane, edge: 'bottom' }, newId);
  const shown = (layout: WindowLayout) => drawn(drawnLayout(layout, hidden));

  it('stays in its place as a tab drawn is split off beside it', () => {
    const joined = placeSurface(split, shell, { pane }, ids());
    const next = droppedLayout(joined, shell, { pane, edge: 'bottom' }, undefined, ids(), {}, hidden);
    expect(shown(next)).toEqual(['[own]', '[shell]']);
    expect(drawn(next)).toEqual(['[own]', '[shell]', '[moss]']);
    expect(next).toMatchObject({ type: 'split', direction: 'horizontal', second: { id: side, tabs: [moss] } });
  });

  it('stays in its place as a side drawn closes', () => {
    expect(shown(three)).toEqual(['[own]', '[shell]']);
    expect(removeSurface(three, 'shell:s1')).toEqual(split);
  });

  it('stays, and keeps its size, as the sides drawn are resized', () => {
    const inner = drawnLayout(three, hidden);
    if (inner.type !== 'split' || three.type !== 'split') throw new Error('not split');
    const next = setSplitRatio(three, inner.id, 0.7);
    expect(drawnLayout(next, hidden)).toMatchObject({ id: inner.id, ratio: 0.7 });
    expect(next).toEqual({ ...three, first: { ...three.first, ratio: 0.7 } });
  });

  it('takes the place of the one it was split from when that closes', () => {
    const underShell = placeSurface(three, moss, { pane: windowPanes(three)[1]!.id, edge: 'right' }, newId);
    expect(drawn(removeSurface(underShell, 'shell:s1')!)).toEqual(['[own]', '[moss]']);
  });

  it("shows the shell sharing it, and has the agent's tab again after", () => {
    const shared = selectSurface(placeSurface(split, shell, { pane: side }, ids()), surfaceKey(moss));
    expect(drawn(shared)).toEqual(['[own]', '[moss] shell']);
    expect(shown(shared)).toEqual(['[own]', '[shell]']);
    expect(drawn(tidyRow(shared, { tabs: [], popped: hidden }).layout)).toEqual(['[own]', 'moss [shell]']);
    expect(drawn(drawnLayout(shared, []))).toEqual(['[own]', '[moss] shell']);
  });

  it('leaves the one side left the whole screen, and the saved split as it was', () => {
    expect(drawnLayout(split, hidden)).toEqual(alone);
    expect(tidyRow(split, { tabs: ['ivy'], popped: hidden }).layout).toBe(split);
    const tabs = windowPanes(split).flatMap((each) => each.tabs);
    expect(reconcileWindow(split, tabs, { newId: ids() })).toBe(split);
  });

  it('goes from the saved layout once its agent is removed', () => {
    expect(reconcileWindow(split, [own], { newId: ids() })).toEqual(alone);
    expect(drawn(reconcileWindow(three, [own, shell], { newId: ids() }))).toEqual(['[own]', '[shell]']);
  });
});

describe('the views of the row in the panes', () => {
  const board = rowTabSurface('board');
  const plan = rowTabSurface('whiteboard:w1');
  const beside = (view: Surface) => droppedLayout(alone, view, { pane, edge: 'right' }, undefined, ids());

  it('are named as their tab is, both ways', () => {
    for (const id of ['board', 'activity', 'whiteboard:w1', 'review:fern', 'moss']) expect(rowTabOf(rowTabSurface(id))).toBe(id);
    expect(rowTabOf(own)).toBeUndefined();
    expect(rowTabOf(shell)).toBeUndefined();
  });

  it('have a side as any tab does', () => {
    expect(drawn(beside(board))).toEqual(['[own]', 'board']);
    expect(windowPanes(beside(board))[1]!.active).toBe('board');
  });

  it('go back to the row with one pane left, which shows the one the pane did', () => {
    const behind = selectSurface(placeSurface(alone, board, { pane }, ids()), 'own');
    expect(tidyRow(behind, { tabs: ['board'], popped: [] })).toMatchObject({ left: ['board'], pick: undefined });
    const showing = selectSurface(behind, 'board');
    const row = { tabs: ['board', 'whiteboard:w1'], popped: [], left: vi.fn(), pick: vi.fn() };
    const tidied = settleRow(showing, row, vi.fn());
    expect(windowPanes(tidied).map((each) => each.tabs)).toEqual([[own]]);
    expect(row.left).toHaveBeenCalledExactlyOnceWith(['board']);
    expect(row.pick).toHaveBeenCalledExactlyOnceWith('board');
    expect(row.left.mock.invocationCallOrder[0]).toBeLessThan(row.pick.mock.invocationCallOrder[0]!);
  });

  it('leave no side as a whiteboard goes, and none is made for it as it comes back: it is in the row', () => {
    const split = beside(plan);
    const gone = reconcileWindow(split, [own], { newId: ids() });
    expect(gone).toEqual(alone);
    const row = { tabs: ['whiteboard:w1'], popped: [], left: vi.fn(), pick: vi.fn() };
    expect(settleRow(reconcileWindow(gone, [own], { newId: ids() }), row, vi.fn())).toEqual(alone);
    expect(row.left).not.toHaveBeenCalled();
    expect(row.pick).not.toHaveBeenCalled();
  });

  it('keep their side undrawn while the screen has no such view, and are not asked for there', () => {
    const split = beside(plan);
    expect(drawn(drawnLayout(split, ['whiteboard:w1']))).toEqual(['[own]']);
    expect(windowPanes(tidyRow(split, { tabs: ['board'], popped: ['whiteboard:w1'] }).layout)).toHaveLength(2);
    expect(keptUndrawn(plan, { ownAgentOnly: false, popped: [], views: ['board'] })).toBe(true);
    expect(keptUndrawn(plan, { ownAgentOnly: false, popped: [], views: ['whiteboard:w1'] })).toBe(false);
  });

  describe('read only after the split', () => {
    const activity = rowTabSurface('activity');
    /** What an open of `saved` keeps, the screen having `here` and `unread` not read yet, and what it asks of the row. */
    const opened = (saved: WindowLayout, here: readonly string[], unread: readonly string[] = []) => {
      const rowTabs = windowPanes(saved).flatMap((each) => each.tabs);
      const popped = rowTabs
        .filter((surface) => keptUndrawn(surface, { ownAgentOnly: false, popped: [], views: here, unread: (id) => unread.includes(id) }))
        .flatMap((surface) => rowTabOf(surface) ?? []);
      const row = { tabs: ['moss', ...here], popped, left: vi.fn(), pick: vi.fn() };
      return { kept: settleRow(saved, row, vi.fn()), row, sides: windowPanes(drawnLayout(saved, popped)).length };
    };
    const on = (layout: WindowLayout, first: Surface, second: Surface, shows: Surface) => {
      const split = placeSurface(layout, first, { pane, edge: 'right' }, ids());
      const side = windowPanes(split)[1]!.id;
      return selectSurface(placeSurface(split, second, { pane: side }, ids()), surfaceKey(shows));
    };
    const withOn = (view: Surface) => selectSurface(placeSurface(alone, view, { pane }, ids()), surfaceKey(view));
    const shapes: [string, WindowLayout, string[], string][] = [
      ['a whiteboard on over a helper', on(alone, moss, plan, plan), [], 'whiteboard:w1'],
      ['a whiteboard behind a helper', on(alone, moss, plan, moss), [], 'whiteboard:w1'],
      ['Activity beside the Board', placeSurface(withOn(board), activity, { pane, edge: 'right' }, ids()), ['board'], 'activity'],
      ['Activity beside a helper', placeSurface(withOn(moss), activity, { pane, edge: 'right' }, ids()), [], 'activity'],
    ];

    it.each(shapes)('%s: keeps the split as it was, late and then in', (_, saved, here, late) => {
      for (const { kept, row, sides } of [opened(saved, here, [late]), opened(saved, [...here, late])]) {
        expect(kept).toBe(saved);
        expect(sides).toBe(2);
        expect(row.left).not.toHaveBeenCalled();
        expect(row.pick).not.toHaveBeenCalled();
      }
    });

    it('is tidied as before once the screen is known to have none', () => {
      const { kept, row } = opened(placeSurface(withOn(moss), activity, { pane, edge: 'right' }, ids()), []);
      expect(row.pick).toHaveBeenCalledExactlyOnceWith('moss');
      expect(windowPanes(kept)).toHaveLength(2);
    });

    it('a whiteboard gone while the app was closed keeps its side until the list is in, then leaves it, and the side closes if it was alone', () => {
      const listed = (saved: WindowLayout, ...there: Surface[]) => {
        expect(opened(saved, [], ['whiteboard:w1']).kept).toBe(saved);
        return opened(reconcileWindow(saved, [own, ...there], { newId: ids() }), []);
      };
      const bySelf = listed(beside(plan));
      expect(bySelf.kept).toEqual(alone);
      expect(bySelf.row.pick).not.toHaveBeenCalled();
      for (const shows of [plan, moss]) {
        const shared = listed(on(alone, moss, plan, shows), moss);
        expect(windowPanes(shared.kept).map((each) => [each.tabs, each.active])).toEqual([[[own], 'own'], [[moss], surfaceKey(moss)]]);
        expect(shared.sides).toBe(2);
      }
    });

    it('a review has its side whether its rounds are in or not', () => {
      const saved = placeSurface(withOn(moss), rowTabSurface('review:fern'), { pane, edge: 'right' }, ids());
      expect(opened(saved, []).kept).toBe(saved);
      expect(opened(saved, ['review:fern']).kept).toBe(saved);
    });
  });

  describe('over every pane as a tab is dropped', () => {
    const covers = ['board', 'activity'];
    const nameOf = (surface: Surface, tabs: readonly Surface[]) => surfaceWords(surface, { ownId: 'fern', view: 'chat', tabs, nameOf: (id) => (id === 'moss' ? 'Moss' : 'Fern') });
    /** A drop as `use-window-panes.ts` makes it: the words over it, and what shows once it is let go. */
    const dropped = (layout: WindowLayout, cover: string, surface: Surface, placement: Parameters<typeof droppedLayout>[2]) => {
      const from = underCover(layout, cover, surface, placement.pane, ids());
      const row = { tabs: ['moss', 'board', 'activity', 'whiteboard:w1', 'review:fern'], popped: [], left: vi.fn(), pick: vi.fn(), uncovered: vi.fn() };
      const kept = settleRow(droppedLayout(from, surface, placement, undefined, ids()), row, vi.fn());
      return { words: dropWords(from, surface, placement, undefined, nameOf), kept, row };
    };
    const tabs: [string, Surface][] = [['an agent', moss], ['a view', plan], ['a review', rowTabSurface('review:fern')]];

    it.each(tabs)('%s in the middle of the only side is what shows, as the words say', (_, surface) => {
      for (const cover of covers) {
        const { words, kept, row } = dropped(alone, cover, surface, { pane });
        expect(words).toEqual({ dropped: nameOf(surface, [surface]), stays: undefined });
        expect(row.pick).toHaveBeenCalledExactlyOnceWith(rowTabOf(surface));
        expect(row.uncovered).not.toHaveBeenCalled();
        expect(drawn(kept)).toEqual(['[own]']);
      }
    });

    it('a shell in the middle is the tab on, and the view only goes', () => {
      const { words, kept, row } = dropped(alone, 'board', shell, { pane });
      expect(words?.dropped).toBe(nameOf(shell, [shell]));
      expect(drawn(kept)).toEqual(['own [shell]']);
      expect(row.pick).not.toHaveBeenCalled();
      expect(row.uncovered).toHaveBeenCalledOnce();
    });

    it.each(tabs)('%s at an edge has a side, the view the other', (_, surface) => {
      const { words, kept, row } = dropped(alone, 'board', surface, { pane, edge: 'right' });
      expect(words).toEqual({ dropped: nameOf(surface, [surface]), stays: nameOf(board, [own, board]) });
      expect(windowPanes(kept).map((each) => each.active)).toEqual(['board', surfaceKey(surface)]);
      expect(row.pick).not.toHaveBeenCalled();
      expect(row.uncovered).toHaveBeenCalledOnce();
    });

    it('a tab in the middle of one of two sides shows there', () => {
      const split = placeSurface(alone, shell, { pane, edge: 'right' }, ids());
      const { kept, row } = dropped(split, 'board', moss, { pane });
      expect(windowPanes(kept).map((each) => each.active)).toEqual([surfaceKey(moss), 'shell:s1']);
      expect(row.uncovered).toHaveBeenCalledOnce();
    });
  });

  it('are what the pane under a drop was showing, while one is over every pane', () => {
    const under = underCover(alone, 'board', shell, pane, ids());
    expect(windowPanes(under)[0]!.active).toBe('board');
    expect(windowPanes(droppedLayout(under, shell, { pane, edge: 'right' }, undefined, ids())).map((each) => each.active)).toEqual(['board', 'shell:s1']);
  });

  it('are not put under their own drop, nor in two panes', () => {
    expect(underCover(alone, 'board', board, pane, ids())).toBe(alone);
    expect(underCover(alone, undefined, shell, pane, ids())).toBe(alone);
    const split = beside(board);
    expect(underCover(split, 'board', shell, pane, ids())).toBe(split);
  });
});
