import { describe, expect, it } from 'vitest';
import { PICKS_KEPT, picksOf, withPick } from './spotlight-picks';

describe('the rows picked in ⌘K', () => {
  it('counts each pick and keeps when it was last', () => {
    const once = withPick(new Map(), 'agent:s1', 1_000);
    expect([...withPick(once, 'agent:s1', 5_000)]).toEqual([['agent:s1', { count: 2, last: 5_000 }]]);
    expect(once.get('agent:s1')).toEqual({ count: 1, last: 1_000 });
  });

  it('keeps only the most recently picked, so the list never grows without end', () => {
    let picks = new Map<string, { count: number; last: number }>();
    for (let at = 0; at <= PICKS_KEPT; at += 1) picks = withPick(picks, `action:${at}`, at);
    expect(picks.size).toBe(PICKS_KEPT);
    expect(picks.has('action:0')).toBe(false);
    expect(picks.has(`action:${PICKS_KEPT}`)).toBe(true);
  });

  it('reads them back, and nothing from what isn’t a list of picks', () => {
    const picks = withPick(new Map(), 'setting:theme', 7);
    expect(picksOf(JSON.stringify([...picks]))).toEqual(picks);
    expect(picksOf(undefined).size).toBe(0);
    expect(picksOf('not json').size).toBe(0);
    expect(picksOf(JSON.stringify([['agent:s1', { count: 'two', last: 1 }], ['agent:s2', { count: 2, last: 3 }], 'odd'])).size).toBe(1);
  });
});
