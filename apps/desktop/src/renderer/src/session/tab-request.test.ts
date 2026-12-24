import { describe, expect, it } from 'vitest';
import type { Surface } from '@agent-board/daemon/window-layout';
import { askedForTab, pendingTab, requestTab, takeTabRequests } from './tab-request';

const pr = (number: number): Surface => ({ kind: 'pr', repo: 'acme/app', number });
const review = (number: number): Surface => ({ kind: 'review-page', sessionId: 's1', repo: 'acme/app', number });

describe('the tabs asked of an agent whose window is closed', () => {
  it('are all kept until it opens, oldest first, and taken once', () => {
    requestTab('s1', pr(41), { besideOf: review(41) });
    requestTab('s1', pr(42), { besideOf: review(42) });
    requestTab('s1', { kind: 'own' });
    requestTab('s2', pr(7));
    expect(pendingTab('s1')).toEqual({ kind: 'own' });
    expect(takeTabRequests('s1')).toEqual([
      { surface: pr(41), beside: true, besideOf: review(41) },
      { surface: pr(42), beside: true, besideOf: review(42) },
      { surface: { kind: 'own' }, beside: false },
    ]);
    expect(takeTabRequests('s1')).toEqual([]);
    expect(pendingTab('s1')).toBeUndefined();
    expect(takeTabRequests('s2')).toEqual([{ surface: pr(7), beside: false }]);
  });

  it('keep the review a pull request goes beside when its own chip is pressed after', () => {
    requestTab('s1', pr(41), { besideOf: review(41) });
    requestTab('s1', { kind: 'own' });
    requestTab('s1', pr(41));
    expect(takeTabRequests('s1')).toEqual([
      { surface: { kind: 'own' }, beside: false },
      { surface: pr(41), beside: true, besideOf: review(41) },
    ]);
  });

  it('know a tab you asked for from one opened by itself, whichever came first', () => {
    requestTab('s1', pr(41), { besideOf: review(41), unasked: true });
    expect(askedForTab('s1')).toBe(false);
    requestTab('s1', pr(41));
    expect(askedForTab('s1')).toBe(true);
    requestTab('s1', pr(41), { besideOf: review(41), unasked: true });
    expect(askedForTab('s1')).toBe(true);
    takeTabRequests('s1');
    expect(askedForTab('s1')).toBe(false);
  });

  it('know who asked for the review a pull request goes beside', () => {
    const byApp = () => takeTabRequests('s1').at(-1)!.besideUnasked === true;
    requestTab('s1', pr(41), { besideOf: review(41) });
    expect(byApp()).toBe(false);
    requestTab('s1', pr(41), { besideOf: review(41), unasked: true });
    requestTab('s1', pr(41));
    expect(byApp()).toBe(true);
    requestTab('s1', review(41));
    requestTab('s1', pr(41), { besideOf: review(41), unasked: true });
    expect(byApp()).toBe(false);
  });
});
