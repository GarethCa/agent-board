import { describe, expect, it } from 'vitest';
import { placeSurface, selectSurface, singlePane, windowPanes, type Surface, type WindowLayout } from '@agent-board/daemon/window-layout';
import { closeHalf, fillFor, halfLabel, isOwn, isOwnKey, joinHalves, layoutTabs, otherView, ownHalf, ownShows } from './own-halves';

const own: Surface = { kind: 'own' };
const shell: Surface = { kind: 'shell', shellId: 's1' };
const moss: Surface = { kind: 'session', target: { kind: 'agent', id: 'moss' } };
/** Two sides, `a` on the left with `left` and `b` with `right`, each on its first tab. */
const sides = (left: Surface[], right: Surface[]): WindowLayout => ({
  type: 'split',
  id: 's',
  direction: 'horizontal',
  ratio: 0.5,
  first: { ...singlePane(left), id: 'a' },
  second: { ...singlePane(right), id: 'b' },
});
const halved = sides([own], [ownHalf('terminal')]);
const tabsOf = (layout: WindowLayout) => windowPanes(layout).map(({ tabs, active }) => ({ kinds: tabs.map((tab) => tab.kind), active }));

describe("an agent's chat and terminal", () => {
  it('are one tab on the view picked, and each on its own while in two sides', () => {
    expect(ownShows([own, shell], 'terminal')).toBe('terminal');
    // Whatever is picked, it shows the one its other half doesn't.
    expect(ownShows(layoutTabs(halved), 'terminal')).toBe('chat');
    expect(ownShows([own, ownHalf('chat')], 'chat')).toBe('terminal');
    expect(otherView('chat')).toBe('terminal');
  });

  it('are both the agent itself, and no other tab is', () => {
    expect([own, ownHalf('chat'), shell, moss].map(isOwn)).toEqual([true, true, false, false]);
    expect(['own', 'own-view', 'shell:s1'].map(isOwnKey)).toEqual([true, true, false]);
  });

  it("are called by their view, with the agent's name while another agent is in the screen", () => {
    expect([halfLabel('chat', 'Fern', false), halfLabel('terminal', 'Fern', true)]).toEqual(['Chat', 'Fern terminal']);
  });
});

describe('the two in one side again', () => {
  it('are one tab, on the view that was showing', () => {
    const joined = joinHalves(sides([shell], [own, ownHalf('terminal')]));
    expect(tabsOf(joined.layout)).toEqual([{ kinds: ['shell'], active: 'shell:s1' }, { kinds: ['own'], active: 'own' }]);
    expect(joined.view).toBe('chat');
    const onHalf = joinHalves(selectSurface(singlePane([own, ownHalf('terminal')]), 'own-view'));
    expect(onHalf).toMatchObject({ view: 'terminal', layout: { active: 'own' } });
  });

  it('leave the tab that covers both showing', () => {
    const joined = joinHalves(selectSurface(singlePane([own, ownHalf('terminal'), shell]), 'shell:s1'));
    expect(tabsOf(joined.layout)).toEqual([{ kinds: ['own', 'shell'], active: 'shell:s1' }]);
  });

  it('are left as they are in two sides, as is a whole tab', () => {
    expect(joinHalves(halved)).toEqual({ layout: halved, view: undefined });
    const whole = singlePane([own, shell]);
    expect(joinHalves(whole)).toEqual({ layout: whole, view: undefined });
  });
});

describe('closing one of the two', () => {
  it('leaves the other as the whole tab, in its own side and on its view', () => {
    const half = closeHalf(halved, 'own-view');
    expect(windowPanes(half.layout)).toMatchObject([{ id: 'a', tabs: [own] }]);
    expect(half.view).toBe('chat');
    const first = closeHalf(halved, 'own');
    expect(windowPanes(first.layout)).toMatchObject([{ id: 'b', tabs: [own], active: 'own' }]);
    expect(first.view).toBe('terminal');
  });

  it("keeps the other's place in its strip, and a tab showing over it", () => {
    const beside = sides([own, shell], [moss, ownHalf('terminal'), { kind: 'pr', repo: 'acme/app', number: 1 }]);
    const { layout } = closeHalf(beside, 'own');
    expect(tabsOf(layout)).toEqual([{ kinds: ['shell'], active: 'shell:s1' }, { kinds: ['session', 'own', 'pr'], active: 'session:agent:moss' }]);
  });

  it('closes nothing else', () => {
    expect(closeHalf(halved, 'shell:s1')).toEqual({ layout: halved, view: undefined });
    const whole = singlePane([own]);
    expect(closeHalf(whole, 'own')).toEqual({ layout: whole, view: undefined });
  });
});

describe('what takes the side a tab leaves', () => {
  const alone: WindowLayout = { ...singlePane([own]), id: 'a' };
  const edge = { pane: 'a', edge: 'right' } as const;

  it("is the row's agent, and with none the agent's other view", () => {
    expect(fillFor(alone, own, edge, { tab: moss, view: 'chat' })).toEqual(moss);
    expect(fillFor(alone, own, edge, { tab: undefined, view: 'chat' })).toEqual(ownHalf('terminal'));
    expect(fillFor(alone, own, edge, { tab: undefined, view: 'terminal' })).toEqual(ownHalf('chat'));
  });

  it('is the other view alone with more sides, once', () => {
    expect(fillFor(sides([own], [shell]), own, edge, { tab: moss, view: 'chat' })).toEqual(ownHalf('terminal'));
    expect(fillFor(halved, own, edge, { tab: moss, view: 'chat' })).toBeUndefined();
  });

  it("is nothing for another tab, in the middle, or in a window that isn't an agent's", () => {
    expect(fillFor(alone, shell, edge, { tab: undefined, view: 'chat' })).toBeUndefined();
    expect(fillFor(alone, own, { pane: 'a' }, { tab: undefined, view: 'chat' })).toBeUndefined();
    expect(fillFor(alone, own, edge, { tab: undefined, view: undefined })).toBeUndefined();
  });

  it('is there with the tab in its new side', () => {
    const filled = placeSurface(alone, ownHalf('terminal'), { pane: 'a' }, () => 'x');
    expect(tabsOf(placeSurface(filled, own, edge, () => 'x2'))).toEqual([{ kinds: ['own-view'], active: 'own-view' }, { kinds: ['own'], active: 'own' }]);
  });
});
