import { beforeEach, describe, expect, it, vi } from 'vitest';
import { closedTabs, forgetClosedTabs, hasClosedTab, KEPT_CLOSED_TABS, noteClosedTab, onClosedTabs, takeClosedTab, type ClosedTab } from './closed-tabs';

const WINDOW = 'agent:one';
const at = { pane: 'pane-1', index: 1 };
const web = (id: string, more: { private?: true } = {}): Omit<ClosedTab, 'id'> => ({ owner: WINDOW, at, tab: { kind: 'surface', surface: { kind: 'web', id, url: `https://example.com/${id}`, ...more } } });
const webIds = (tabs: readonly ClosedTab[]) => tabs.map(({ tab }) => (tab.kind === 'surface' && tab.surface.kind === 'web' ? tab.surface.id : tab.kind));
const any = () => true;

describe('the tabs closed in a window', () => {
  beforeEach(() => forgetClosedTabs());

  it('gives back the last one closed first, once each', () => {
    noteClosedTab(WINDOW, web('a'));
    noteClosedTab(WINDOW, web('b'));
    expect(webIds([takeClosedTab(WINDOW, any)!])).toEqual(['b']);
    expect(webIds([takeClosedTab(WINDOW, any)!])).toEqual(['a']);
    expect(takeClosedTab(WINDOW, any)).toBeUndefined();
  });

  it('keeps the last ten', () => {
    for (let at = 1; at <= 12; at += 1) noteClosedTab(WINDOW, web(String(at)));
    expect(KEPT_CLOSED_TABS).toBe(10);
    expect(webIds(closedTabs(WINDOW))).toEqual(['12', '11', '10', '9', '8', '7', '6', '5', '4', '3']);
  });

  it("keeps each window's own", () => {
    noteClosedTab(WINDOW, web('a'));
    expect(hasClosedTab('agent:two', any)).toBe(false);
    expect(takeClosedTab('agent:two', any)).toBeUndefined();
    expect(hasClosedTab(WINDOW, any)).toBe(true);
  });

  it('never keeps a private web tab', () => {
    expect(noteClosedTab(WINDOW, web('secret', { private: true }))).toBeUndefined();
    expect(closedTabs(WINDOW)).toEqual([]);
  });

  it('passes over one that cannot be reopened, and leaves it where it is', () => {
    noteClosedTab(WINDOW, web('a'));
    noteClosedTab(WINDOW, web('gone'));
    const still = (tab: ClosedTab) => webIds([tab])[0] !== 'gone';
    expect(hasClosedTab(WINDOW, still)).toBe(true);
    expect(webIds([takeClosedTab(WINDOW, still)!])).toEqual(['a']);
    expect(webIds(closedTabs(WINDOW))).toEqual(['gone']);
  });

  it('keeps those that cannot be reopened for now, when none can', () => {
    noteClosedTab(WINDOW, web('off'));
    expect(hasClosedTab(WINDOW, () => false)).toBe(false);
    expect(takeClosedTab(WINDOW, () => false)).toBeUndefined();
    expect(webIds(closedTabs(WINDOW))).toEqual(['off']);
  });

  it("gives back the one a message's Undo names, whatever was closed since", () => {
    const shell = noteClosedTab(WINDOW, { owner: WINDOW, at, tab: { kind: 'shell', folder: '/repo', name: 'api' } })!;
    noteClosedTab(WINDOW, web('later'));
    expect(takeClosedTab(WINDOW, any, shell.id)).toEqual(shell);
    expect(takeClosedTab(WINDOW, any, shell.id)).toBeUndefined();
    expect(webIds(closedTabs(WINDOW))).toEqual(['later']);
  });

  it('tells who listens as it changes', () => {
    const heard = vi.fn();
    const stop = onClosedTabs(heard);
    noteClosedTab(WINDOW, web('a'));
    takeClosedTab(WINDOW, any);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    noteClosedTab(WINDOW, web('b'));
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
