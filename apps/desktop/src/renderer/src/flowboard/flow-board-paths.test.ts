import { describe, expect, it } from 'vitest';
import type { IntakeFlow, IntakeGraph } from '@agent-board/daemon/protocol';
import { flowBoardLayout } from './flow-board-layout';
import { keyAt, lanePaths, lineKey, litRule, stepKey } from './flow-board-paths';

/** Issues come in, a rule asks whether each is a bug, and both answers go on to the same queue. */
const graph: IntakeGraph = {
  sources: [{ id: 'issues', kind: 'github', name: 'Issues', next: 'bug', config: {} }],
  nodes: [
    { id: 'bug', kind: 'rule', name: 'Is it a bug?', config: {}, next: { yes: 'fix', 'no way': 'fix' } },
    { id: 'fix', kind: 'outcome', name: 'Fix queue', outcome: 'queue', config: { zoneId: 'zone_web', queue: 'Fixes' } },
  ],
};
const flow = { id: 'a b', boardId: 'brd', name: 'Flow', color: null, places: {}, version: 1, paused: false, graph, draft: null } as unknown as IntakeFlow;
const lane = flowBoardLayout([flow], '#3b5bdb').lanes[0]!;
const tokens = (path: string | undefined) => new Set(path?.split(' '));

describe('lanePaths', () => {
  it('lights a line with the steps at its ends, and no other line', () => {
    const { lines } = lanePaths(lane);
    const yes = lane.lines.find((line) => line.answer === 'yes')!;
    expect(tokens(lines.get(yes.id))).toEqual(new Set([lineKey('a b', 'bug', 'yes'), stepKey('a b', 'bug'), stepKey('a b', 'fix')]));
  });

  it('lights a step with every line in and out of it and the steps they join', () => {
    const { steps } = lanePaths(lane);
    expect(tokens(steps.get('bug'))).toEqual(
      new Set([stepKey('a b', 'bug'), stepKey('a b', 'issues'), stepKey('a b', 'fix'), lineKey('a b', 'issues', null), lineKey('a b', 'bug', 'yes'), lineKey('a b', 'bug', 'no way')]),
    );
    // Pointing at the yes line lights the queue it ends on, never the source two steps back.
    const yes = lineKey('a b', 'bug', 'yes');
    expect(tokens(steps.get('fix')).has(yes)).toBe(true);
    expect(tokens(steps.get('issues')).has(yes)).toBe(false);
  });

  it('keeps each token one word, whatever the names hold', () => {
    for (const key of [stepKey('a b', 'x"y'), lineKey('a b', 'bug', 'no way')]) expect(key).toMatch(/^[^\s"\\]+$/);
    expect(litRule(lineKey('a b', 'bug', 'no way'))).toContain('[data-path~="l:a%20b:bug:no%20way"]');
  });
});

describe('keyAt', () => {
  /** An element with `key` on it (or none), round it, or inside it. */
  const element = (on: { self?: string; round?: string; inside?: string }) =>
    ({
      closest: () => ((on.self ?? on.round) === undefined ? null : { getAttribute: () => on.self ?? on.round }),
      querySelector: () => (on.inside === undefined ? null : { getAttribute: () => on.inside }),
    }) as unknown as Pick<Element, 'closest'>;

  it('finds the token on what is pointed at or round it, never one inside it, as the board round them all', () => {
    expect(keyAt(element({ self: 's:a:b', inside: 'l:x' }))).toBe('s:a:b');
    expect(keyAt(element({ round: 'l:a:b:' }))).toBe('l:a:b:');
    expect(keyAt(element({ inside: 's:a:c' }))).toBeNull();
    expect(keyAt(element({}))).toBeNull();
    expect(keyAt(null)).toBeNull();
  });
});
