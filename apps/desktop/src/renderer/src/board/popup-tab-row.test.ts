import { describe, expect, it } from 'vitest';
import { afterClose, closedView, foldRow, keptOrders, movedTab, openedView, popUpRowKey, rowOrder, loneShell, rowPaneTabs, rowDropPlacement, rowShellIndex, shellDragOf, soloRow, steppedTab, viewRow, withKeptOrder, rowBesideShelves, keptBeside } from './popup-tab-row';

const tab = (key: string, kind: 'view' | 'agent' | 'shell' = 'agent') => ({ key, kind });
const keys = (tabs: readonly { key: string }[]) => tabs.map(({ key }) => key);

describe('rowOrder', () => {
  const row = [tab('board', 'view'), tab('chat'), tab('builder'), tab('reviewer'), tab('zsh', 'shell')];

  it('puts the view first, then the agents, then the shells, when nothing was dragged', () => {
    const mixed = [tab('zsh', 'shell'), tab('chat'), tab('board', 'view'), tab('builder')];
    expect(keys(rowOrder(mixed, undefined))).toEqual(['board', 'chat', 'builder', 'zsh']);
  });

  it("puts a huddle's whiteboards after its agents and before its shells, one just made too", () => {
    const board = [tab('board', 'view'), tab('whiteboard:1', 'view'), tab('chat'), tab('zsh', 'shell')];
    expect(keys(rowOrder(board, undefined))).toEqual(['board', 'chat', 'whiteboard:1', 'zsh']);
    expect(keys(rowOrder(board, ['chat', 'board', 'zsh']))).toEqual(['chat', 'whiteboard:1', 'board', 'zsh']);
  });

  it('keeps the order the tabs were dragged into', () => {
    expect(keys(rowOrder(row, ['reviewer', 'board', 'zsh', 'chat', 'builder']))).toEqual(['reviewer', 'board', 'zsh', 'chat', 'builder']);
  });

  it('drops a kept tab that has gone and puts a new one where it would go with nothing dragged', () => {
    // The reviewer is new: it goes after the builder, the tab before it in the plain order.
    expect(keys(rowOrder(row, ['builder', 'gone', 'board', 'chat', 'zsh']))).toEqual(['builder', 'reviewer', 'board', 'chat', 'zsh']);
  });

  it('puts a new tab first when nothing before it in the plain order is kept', () => {
    expect(keys(rowOrder(row, ['chat', 'builder', 'reviewer', 'zsh']))).toEqual(['board', 'chat', 'builder', 'reviewer', 'zsh']);
  });
});

describe('shellDragOf', () => {
  const dragOf = (key: string) => `drag of ${key}`;

  it('lets only the shells drag out of the row, the pop-up\'s too', () => {
    const of = shellDragOf(['zsh'], dragOf)!;
    expect(of('zsh')).toBe('drag of zsh');
    expect(of('builder')).toBeUndefined();
    expect(of('board')).toBeUndefined();
  });

  it('lets nothing drag out of a row with nothing to drag', () => {
    expect(shellDragOf(['zsh'], undefined)).toBeUndefined();
  });
});

describe('rowShellIndex', () => {
  const order = ['view', 'agent:a', 'agent:b', 'shell:1', 'shell:2'];

  it('counts out the view and agents before the shells', () => {
    expect(rowShellIndex(order, order, 2, 3)).toBe(0);
    expect(rowShellIndex(order, order, 2, 4)).toBe(1);
    expect(rowShellIndex(order, order, 2, 5)).toBe(2);
  });

  it('puts a drop among the agents or the view before the first shell', () => {
    expect(rowShellIndex(order, order, 2, 0)).toBe(0);
    expect(rowShellIndex(order, order, 2, 2)).toBe(0);
  });

  it('counts a folded tab in the whole row though it is not showing', () => {
    const showing = ['view', 'agent:a', 'shell:1', 'shell:2'];
    expect(rowShellIndex(order, showing, 2, 2)).toBe(0);
    expect(rowShellIndex(order, showing, 2, 3)).toBe(1);
    expect(rowShellIndex(order, showing, 2, 4)).toBe(2);
  });

  it('puts a drop after the last tab showing after it, a folded shell after that one too', () => {
    expect(rowShellIndex(order, ['view', 'agent:a', 'agent:b', 'shell:1'], 2, 4)).toBe(1);
  });

  it('lands a shell moved past its neighbour along the row after it, in the body', () => {
    // shell:1 dragged to the end: the strip counts it still in place, and the panes' placing makes up for it.
    const index = rowShellIndex(order, order, 2, 5);
    expect(rowDropPlacement([{ id: 'p', surfaces: [{ key: 'own' }, { key: 'shell:1' }, { key: 'shell:2' }] }], ['shell:1', 'shell:2'], index, 'own')).toEqual({ pane: 'p', index: 3 });
  });
});

describe('rowDropPlacement', () => {
  const surfaces = (...keys: string[]) => keys.map((key) => ({ key }));
  const one = [{ id: 'main', surfaces: surfaces('own', 'shell:a', 'shell:b') }];

  it('lands a tab dropped before a pane tab of the row before it in the pane', () => {
    expect(rowDropPlacement(one, ['shell:a', 'shell:b'], 0, 'own')).toEqual({ pane: 'main', index: 1 });
    expect(rowDropPlacement(one, ['shell:a', 'shell:b'], 1, 'own')).toEqual({ pane: 'main', index: 2 });
  });

  it('lands one dropped after the last pane tab at the end of the pane', () => {
    expect(rowDropPlacement(one, ['shell:a', 'shell:b'], 2, 'own')).toEqual({ pane: 'main', index: 3 });
    expect(rowDropPlacement([{ id: 'main', surfaces: surfaces('own') }], [], 0, 'own')).toEqual({ pane: 'main', index: 1 });
  });

  it("lands one dropped on a split body's row in the agent's own pane", () => {
    const split = [
      { id: 'left', surfaces: surfaces('shell:a') },
      { id: 'right', surfaces: surfaces('own', 'shell:b') },
    ];
    expect(rowDropPlacement(split, [], 0, 'own')).toEqual({ pane: 'right' });
  });
});

describe('movedTab', () => {
  const order = ['board', 'chat', 'builder', 'reviewer'];

  it('moves a tab right, to the slot before the tab it was let go on', () => {
    // Let go over the reviewer's left half: slot 3, before the reviewer.
    expect(movedTab(order, 'chat', 3)).toEqual(['board', 'builder', 'chat', 'reviewer']);
  });

  it('moves a tab left, and to the end', () => {
    expect(movedTab(order, 'reviewer', 0)).toEqual(['reviewer', 'board', 'chat', 'builder']);
    expect(movedTab(order, 'board', 4)).toEqual(['chat', 'builder', 'reviewer', 'board']);
  });

  it('leaves the row as it was when let go beside itself, or for a tab it does not have', () => {
    expect(movedTab(order, 'chat', 1)).toEqual(order);
    expect(movedTab(order, 'chat', 2)).toEqual(order);
    expect(movedTab(order, 'gone', 0)).toEqual(order);
  });
});

describe('foldRow', () => {
  const row = (...widths: number[]) => widths.map((width, index) => ({ key: `t${index}`, width }));
  const none = new Set<string>();

  it('folds nothing when the row fits', () => {
    expect(foldRow(row(100, 100, 100), { room: 300, more: 40, on: 't0', asks: none })).toEqual({ shown: ['t0', 't1', 't2'], folded: [], asking: false });
  });

  it('folds the last tabs first, leaving room for its "+n"', () => {
    // 400 of tabs in 300: fold t3 (300 left, no room for the 40 of "+1"), then t2 (200 + 40 fits).
    expect(foldRow(row(100, 100, 100, 100), { room: 300, more: 40, on: 't0', asks: none })).toEqual({ shown: ['t0', 't1'], folded: ['t2', 't3'], asking: false });
  });

  it('never folds the tab that is on, folding the ones before it instead', () => {
    expect(foldRow(row(100, 100, 100, 100), { room: 300, more: 40, on: 't3', asks: none })).toEqual({ shown: ['t0', 't3'], folded: ['t1', 't2'], asking: false });
  });

  it('folds the tabs that ask only once the others have folded', () => {
    expect(foldRow(row(100, 100, 100, 100), { room: 300, more: 40, on: 't0', asks: new Set(['t2', 't3']) })).toEqual({ shown: ['t0', 't2'], folded: ['t1', 't3'], asking: true });
  });

  it('folds tabs that ask too when nothing else is left to fold, and says one of the folded asks', () => {
    // Every helper asks, in a narrow pop-up: only the tab that is on and "+n" are left.
    expect(foldRow(row(100, 250, 250, 250), { room: 300, more: 40, on: 't0', asks: new Set(['t1', 't2', 't3']) })).toEqual({ shown: ['t0'], folded: ['t1', 't2', 't3'], asking: true });
  });

  it('shows the tab that is on even when it alone overflows', () => {
    expect(foldRow(row(400, 100), { room: 300, more: 40, on: 't0', asks: new Set(['t1']) })).toEqual({ shown: ['t0'], folded: ['t1'], asking: true });
  });
});

describe('the row\'s keys', () => {
  const order = ['board', 'chat', 'builder'];

  it('⌃Tab steps to the next tab, round from the last to the first, and ⌃⇧Tab back', () => {
    expect(steppedTab(order, 'chat', 1)).toBe('builder');
    expect(steppedTab(order, 'builder', 1)).toBe('board');
    expect(steppedTab(order, 'board', -1)).toBe('builder');
  });

  it('steps past a tab it is told to skip, a helper in a window of its own, both ways', () => {
    const row = ['board', 'chat', 'builder', 'reviewer'];
    const popped = new Set(['builder']);
    expect(steppedTab(row, 'chat', 1, popped)).toBe('reviewer');
    expect(steppedTab(row, 'reviewer', -1, popped)).toBe('chat');
    expect(steppedTab(['chat', 'builder'], 'chat', 1, popped)).toBe('chat');
  });

  const press = (code: string, held: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>> = {}) => ({
    key: code === 'Tab' ? 'Tab' : code === 'BracketLeft' ? '[' : code.slice(-1),
    code,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...held,
  });
  const on = { isMac: true, extended: true };

  it('reads ⌃Tab and ⌃⇧Tab as a step along the row, ⌘[ as back to the tab before, and ⌘1–⌘9 as a place in it', () => {
    expect(popUpRowKey(press('Tab', { ctrlKey: true }), on)).toEqual({ kind: 'step', step: 1 });
    expect(popUpRowKey(press('Tab', { ctrlKey: true, shiftKey: true }), on)).toEqual({ kind: 'step', step: -1 });
    expect(popUpRowKey(press('BracketLeft', { metaKey: true }), on)).toEqual({ kind: 'back' });
    expect(popUpRowKey(press('Digit3', { metaKey: true }), on)).toEqual({ kind: 'tab', digit: 3 });
    expect(popUpRowKey(press('Digit3', { ctrlKey: true, shiftKey: true }), { isMac: false, extended: true })).toEqual({ kind: 'tab', digit: 3 });
  });

  it('leaves every other key to the session under it', () => {
    expect(popUpRowKey(press('Tab'), on)).toBeUndefined();
    expect(popUpRowKey(press('KeyT', { metaKey: true }), on)).toBeUndefined();
    expect(popUpRowKey(press('Digit0', { metaKey: true }), on)).toBeUndefined();
  });
});

describe('kept orders', () => {
  it('reads each owner\'s kept order from the saved view state, passing over anything else', () => {
    expect(keptOrders({ 'huddle:a': ['board', 'chat'], 'crew:b': 'nope', 'flow:c': [1, 'x'] })).toEqual({ 'huddle:a': ['board', 'chat'] });
    expect(keptOrders(undefined)).toEqual({});
    expect(keptOrders(['a'])).toEqual({});
  });

  it('keeps an owner\'s new order beside the others', () => {
    expect(withKeptOrder({ 'huddle:a': ['x'] }, 'huddle:b', ['chat', 'board'])).toEqual({ 'huddle:a': ['x'], 'huddle:b': ['chat', 'board'] });
  });

  it('keeps the owners dragged most lately, the latest last, and lets the oldest go past the most it keeps', () => {
    const orders = { 'huddle:a': ['x'], 'huddle:b': ['y'], 'huddle:c': ['z'] };
    expect(Object.keys(withKeptOrder(orders, 'huddle:a', ['w'], 3))).toEqual(['huddle:b', 'huddle:c', 'huddle:a']);
    expect(withKeptOrder(orders, 'huddle:d', ['v'], 3)).toEqual({ 'huddle:b': ['y'], 'huddle:c': ['z'], 'huddle:d': ['v'] });
  });

  it('keeps a tab the row being saved has not, such as the Board a huddle expanded in place has no tab for, where it was', () => {
    // The Board dragged after the helpers in the pop-up, then a helper dragged in the expanded tile, which has no Board.
    expect(keptBeside(['chat', 'build', 'board', 'review'], ['review', 'chat', 'build'], ['board'])).toEqual(['review', 'chat', 'build', 'board']);
    // First when no tab before it is in the new order.
    expect(keptBeside(['board', 'chat', 'build'], ['build', 'chat'], ['board'])).toEqual(['board', 'build', 'chat']);
    // Only the keys asked for: a helper's tab closed since is let go.
    expect(keptBeside(['chat', 'gone', 'build'], ['build', 'chat'], ['board'])).toEqual(['build', 'chat']);
    // The new order's own place for it wins, and nothing kept before is needed.
    expect(keptBeside(['board', 'chat'], ['chat', 'board'], ['board'])).toEqual(['chat', 'board']);
    expect(keptBeside(undefined, ['chat', 'build'], ['board'])).toEqual(['chat', 'build']);
  });
});

describe('a view opened from the sidebar', () => {
  it('opens as a tab at the end of the views open', () => {
    expect(openedView([], 'activity')).toEqual(['activity']);
    expect(openedView(['board'], 'review')).toEqual(['board', 'review']);
  });

  it('goes to its tab when it is open already, never a second one', () => {
    const open = ['board', 'review'];
    expect(openedView(open, 'board')).toEqual(['board', 'review']);
    expect(openedView(openedView(open, 'review'), 'review')).toEqual(['board', 'review']);
  });

  it('closes by its ×, and the others stay as they were', () => {
    expect(closedView(['board', 'review', 'activity'], 'review')).toEqual(['board', 'activity']);
    expect(closedView(['board'], 'review')).toEqual(['board']);
  });

  it('closing the tab on goes back to the one it came from, else to the agent shown under the views, not the chat', () => {
    const order = ['board', 'activity', 'chat', 'builder'];
    expect(afterClose('activity', { active: 'activity', from: 'board', order, under: 'builder' })).toBe('board');
    // Came from nothing still in the row: back to the builder's terminal, as it was.
    expect(afterClose('board', { active: 'board', from: undefined, order, under: 'builder' })).toBe('builder');
    expect(afterClose('board', { active: 'board', from: 'gone', order, under: 'builder' })).toBe('builder');
    // A tab not on closes with the one on staying.
    expect(afterClose('activity', { active: 'chat', from: 'board', order, under: 'chat' })).toBe('chat');
  });

  it("reads on in the sidebar when its tab is on, open (the dot) when it is a tab not on, else closed", () => {
    expect(viewRow('review', ['board', 'review'], 'review')).toBe('on');
    expect(viewRow('board', ['board', 'review'], 'review')).toBe('open');
    expect(viewRow('activity', ['board', 'review'], 'review')).toBe('closed');
  });
});

describe("one agent's row", () => {
  it('has no row while its own tab is the only one, its tab named by the header', () => {
    expect(soloRow([tab('a1')])).toEqual({ shows: false, ownLabel: undefined });
  });

  it('shows the row once a second tab opens, a view or a shell, its own tab then named for the view it shows', () => {
    expect(soloRow([tab('a1'), tab('activity', 'view')])).toEqual({ shows: true, ownLabel: 'Terminal' });
    expect(soloRow([tab('a1'), tab('zsh', 'shell')], 'chat')).toEqual({ shows: true, ownLabel: 'Chat' });
  });

  it("names its own tab as an agent, not a view, once another agent's tab is in the row: a huddle's helper", () => {
    expect(soloRow([tab('board', 'view'), tab('chat'), tab('builder')])).toEqual({ shows: true, ownLabel: undefined });
    expect(soloRow([tab('board', 'view'), tab('chat')], 'chat')).toEqual({ shows: true, ownLabel: 'Chat' });
  });

  it('goes back to no row once the last other tab closes', () => {
    const open = closedView(openedView([], 'activity'), 'activity');
    expect(soloRow([tab('a1'), ...open.map((key) => tab(key, 'view'))]).shows).toBe(false);
  });
});

describe("one agent's shell tab", () => {
  it('is named "Shell" when it is its only shell, beside a gate, a pull request or a page', () => {
    expect(loneShell(['shell:s1'])).toBe('shell:s1');
    expect(loneShell(['gate:a1', 'shell:s1', 'pr:acme/app#4'])).toBe('shell:s1');
  });

  it("names none for a gate, a pull request, a page or another agent's session alone, nor for two shells, which keep their names", () => {
    expect(loneShell(['gate:a1'])).toBeUndefined();
    expect(loneShell(['session:agent:a2'])).toBeUndefined();
    expect(loneShell(['session:agent:a2', 'shell:s1'])).toBe('shell:s1');
    expect(loneShell(['pr:acme/app#4', 'web:w1'])).toBeUndefined();
    expect(loneShell(['shell:s1', 'shell:s2'])).toBeUndefined();
  });

  it("never names a file's or a document's tab \"Shell\": a Markdown file keeps its name", () => {
    expect(loneShell(['doc:a1:/repo/docs/plan.md'])).toBeUndefined();
    expect(loneShell(['document:d1'])).toBeUndefined();
    expect(loneShell(['doc:a1:/repo/docs/plan.md', 'shell:s1'])).toBe('shell:s1');
  });
});

describe("the row's pane tabs", () => {
  const panes = ['shell:s1', 'pr:acme/app#4'];

  it("are the one pane's tabs, in its strip's order, while the body has one pane, whose strip the row is", () => {
    expect(rowPaneTabs([panes])).toEqual(panes);
    expect(rowPaneTabs([[...panes].reverse()])).toEqual(['pr:acme/app#4', 'shell:s1']);
  });

  it('are none while the body is split into panes, each with its own strip, so no tab shows twice', () => {
    expect(rowPaneTabs([panes.slice(0, 1), panes.slice(1)])).toEqual([]);
    expect(rowPaneTabs([panes, [], []])).toEqual([]);
  });
});

describe("where the row's tabs are drawn", () => {
  it("over the terminal's column, beside the shelves, so the shelves run the body's full height", () => {
    expect(rowBesideShelves(false, false)).toBe(true);
  });
  it('above the whole body while it is split with another agent, whose tabs are both on, or stands in for one', () => {
    expect(rowBesideShelves(true, false)).toBe(false);
    expect(rowBesideShelves(false, true)).toBe(false);
  });
});
