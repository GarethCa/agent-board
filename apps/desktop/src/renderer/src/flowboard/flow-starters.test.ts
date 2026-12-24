import { describe, expect, it } from 'vitest';
// The check the daemon makes of a graph before it saves it: daemon code, so only a test reaches for it.
import { parseIntakeGraph } from '../../../../../../packages/daemon/src/intake-flows.ts';
import { withInstructionCheck } from '../../../../../../packages/daemon/src/intake-nodes.ts';
import { INSTRUCTION_TAG } from '@agent-board/daemon/protocol';
import { blanksOf } from './flow-blanks';
import { FLOW_STARTERS, SOURCE_STARTS } from './flow-starters';

const fields = (id: string) => blanksOf([...SOURCE_STARTS, ...FLOW_STARTERS].find((start) => start.id === id)!.graph).map((blank) => blank.field);

describe('what a blank flow board starts from', () => {
  it.each([...SOURCE_STARTS, ...FLOW_STARTERS])('$name passes the daemon’s check of a graph, as written', ({ graph }) => {
    expect(parseIntakeGraph(graph)).toEqual(graph);
  });

  it.each(SOURCE_STARTS)('$name is saved as one source, its instruction check, one Your approval and the tagged hold', ({ graph }) => {
    expect(withInstructionCheck(graph)).toBe(graph);
    expect(graph.sources).toHaveLength(1);
    const [check, ok, held, ...rest] = graph.nodes;
    expect(rest).toEqual([]);
    expect(check).toMatchObject({ id: graph.sources[0]!.next, kind: 'function', next: { yes: held!.id, no: ok!.id } });
    expect(ok).toMatchObject({ kind: 'outcome', outcome: 'hold' });
  });

  it.each([...SOURCE_STARTS, ...FLOW_STARTERS.filter((each) => each.id !== 'empty')])('$name sends instruction-like text to its own tagged hold, and leaves the shared one untagged', ({ graph }) => {
    const check = graph.nodes.find((node) => node.kind === 'function' && node.config.builtin === 'looksLikeInstructions');
    const yes = check !== undefined && check.kind !== 'outcome' && typeof check.next === 'object' ? check.next.yes : undefined;
    const held = graph.nodes.find((node) => node.id === yes);
    expect(held).toMatchObject({ kind: 'outcome', outcome: 'hold', config: { tag: INSTRUCTION_TAG } });
    const others = graph.nodes.filter((node) => node.kind === 'outcome' && node.outcome === 'hold' && node.id !== yes);
    expect(others.length).toBeGreaterThan(0);
    for (const node of others) expect(node.config.tag).toBeUndefined();
  });

  it('keeps each whole flow as written: its own instruction check, and a limit before each huddle', () => {
    for (const { id, graph } of FLOW_STARTERS.filter((each) => each.id !== 'empty')) {
      expect(withInstructionCheck(graph), id).toBe(graph);
      const huddles = graph.nodes.filter((node) => node.kind === 'outcome' && node.outcome === 'huddle').map((node) => node.id);
      for (const node of graph.nodes) if (node.kind !== 'outcome' && node.kind !== 'limit') expect(Object.values(node.next).some((to) => huddles.includes(to)), id).toBe(false);
    }
  });

  it('leaves the user the settings only they know', () => {
    expect(fields('github')).toEqual(['repos']);
    expect(fields('linear')).toEqual(['teams']);
    expect(fields('changes')).toEqual([]);
    expect(fields('webhook')).toEqual([]);
    expect(fields('issues-to-agents')).toEqual(['repos', 'question', 'zoneId']);
    expect(fields('fix-changes')).toEqual([]);
    expect(fields('incidents')).toEqual(['zoneId', 'queue']);
    expect(fields('empty')).toEqual([]);
  });
});
