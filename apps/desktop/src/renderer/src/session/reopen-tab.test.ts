// Reopening a window's closed tabs: who does it, and handing one to the session whose panes it was in.
import type { Agent } from '@agent-board/daemon/protocol';
import type { Surface } from '@agent-board/daemon/window-layout';
import { describe, expect, it, vi } from 'vitest';
import type { ClosedTab } from './closed-tabs';
import { canShowAgain, handTab, registerReopener, reopenIn, takeHandedTabs } from './reopen-tab';

const WINDOW = 'agent:one';
const closed: ClosedTab = { id: 'x', owner: WINDOW, at: undefined, tab: { kind: 'row', key: 'files' } };

describe('who reopens a window’s tabs', () => {
  it('is the last to say so, then the one before it once that has gone', () => {
    const left = vi.fn(() => true);
    const right = vi.fn(() => true);
    const leftGoes = registerReopener(WINDOW, left);
    const rightGoes = registerReopener(WINDOW, right);
    expect(reopenIn(WINDOW, 'x')).toBe(true);
    expect(right).toHaveBeenCalledWith('x');
    rightGoes();
    reopenIn(WINDOW, 'x');
    expect(left).toHaveBeenCalledWith('x');
    leftGoes();
    expect(reopenIn(WINDOW, 'x')).toBe(false);
  });
});

describe('a tab handed to its session’s panes', () => {
  it('is taken once, in the order they came', () => {
    const second = { ...closed, id: 'y' };
    handTab(closed);
    handTab(second);
    expect(takeHandedTabs('agent:two')).toEqual([]);
    expect(takeHandedTabs(WINDOW)).toEqual([closed, second]);
    expect(takeHandedTabs(WINDOW)).toEqual([]);
  });
});

describe('whether a closed tab can be shown again', () => {
  const agent = (sessionId: string) => ({ sessionId, name: sessionId, harness: 'claude' }) as Agent;
  const owner = { kind: 'agent', agent: agent('one') } as const;
  const targets = { agents: [agent('one'), agent('two')], tiles: [], simulators: null, onBoard: [] };
  const can = (surface: Surface, pages: Parameters<typeof canShowAgain>[3] = []) => canShowAgain(surface, owner, targets, pages);

  it('is so for a page and for a session still there', () => {
    expect(can({ kind: 'web', id: 'w', url: 'https://example.com' })).toBe(true);
    expect(can({ kind: 'session', target: { kind: 'agent', id: 'two' } })).toBe(true);
  });

  it('is not for a session deleted since, nor a review page cleared since', () => {
    expect(can({ kind: 'session', target: { kind: 'agent', id: 'gone' } })).toBe(false);
    expect(can({ kind: 'review-page', sessionId: 'two', repo: 'a/b', number: 1 })).toBe(false);
  });
});
