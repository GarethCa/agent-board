import type { IntakeFlow, IntakeGraph } from '@agent-board/daemon/protocol';
import { describe, expect, it } from 'vitest';
import { joinSteps } from './flow-board-edit';
import { flowBoardLayout } from './flow-board-layout';
import { rejoin, takesDrop, takesLineFrom } from './flow-board-rejoin';

/** Issues come in, a rule asks whether each is a bug, and each answer goes to a queue of its own. */
const graph: IntakeGraph = {
  sources: [{ id: 'issues', kind: 'github', name: 'Issues', next: 'bug', config: {} }],
  nodes: [
    { id: 'bug', kind: 'rule', name: 'Is it a bug?', config: {}, next: { yes: 'fix', no: 'later' } },
    { id: 'fix', kind: 'outcome', name: 'Fix queue', outcome: 'queue', config: { zoneId: 'zone_web', queue: 'Fixes' } },
    { id: 'later', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
  ],
};
const flow = (id: string) => ({ id, boardId: 'brd', name: 'Flow', color: null, places: {}, version: 1, paused: false, graph, draft: null }) as unknown as IntakeFlow;
const [lane, other] = flowBoardLayout([flow('a'), flow('b')], '#3b5bdb').lanes;
const yes = lane!.lines.find((line) => line.answer === 'yes')!;

/** A stand-in editor that keeps each change it is asked for. */
function editor() {
  const changes: { flowId: string; made: IntakeGraph | null }[] = [];
  return { changes, change: (flowId: string, make: (graph: IntakeGraph) => IntakeGraph | null) => changes.push({ flowId, made: make(graph) }) };
}

describe('rejoin', () => {
  it('joins the answer to the step dropped on, as one change', () => {
    const edit = editor();
    rejoin(edit, lane!, yes, 'a:later');
    expect(edit.changes).toEqual([{ flowId: 'a', made: joinSteps(graph, 'bug', 'later', 'yes') }]);
  });

  it('leaves the line on a drop on its own step, the step it leaves, a source, or a step of another flow', () => {
    const edit = editor();
    for (const id of ['a:fix', 'a:bug', 'a:issues', 'b:later', `${other!.flowId}:fix`, 'nothing']) rejoin(edit, lane!, yes, id);
    expect(edit.changes).toEqual([]);
  });
});

describe('takesDrop', () => {
  it('marks only the steps a drop would join: not the line’s own two, a source, or another flow’s', () => {
    const nodes = [...lane!.nodes, ...other!.nodes];
    expect(nodes.filter((node) => takesDrop(node, { flowId: 'a', graph, line: yes })).map((node) => `${node.flowId}:${node.id}`)).toEqual(['a:later']);
  });

  it('leaves out every step that leads to the one the line leaves, as the flow would loop', () => {
    const rule = (id: string, next: Record<string, string>) => ({ id, kind: 'rule' as const, name: id, config: {}, next });
    const chain: IntakeGraph = {
      sources: [{ id: 'in', kind: 'webhook', name: 'Hook', next: 'r1', config: {} }],
      nodes: [
        rule('r1', { a: 'cap', b: 'side' }),
        { id: 'cap', kind: 'limit', name: 'Cap', config: { atATime: 1 }, next: 'r2' },
        rule('r2', { a: 'end' }),
        rule('side', { a: 'end' }),
        { id: 'end', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
      ],
    };
    const drawn = flowBoardLayout([{ ...flow('c'), graph: chain }], '#3b5bdb').lanes[0]!;
    const line = drawn.lines.find(({ from }) => from === 'r2')!;
    expect(drawn.nodes.filter((node) => takesDrop(node, { flowId: 'c', graph: chain, line })).map(({ id }) => id)).toEqual(['side']);
    const edit = editor();
    for (const id of ['c:r1', 'c:cap']) rejoin(edit, drawn, line, id);
    expect(edit.changes).toEqual([]);
  });
});

describe('takesLineFrom', () => {
  it('takes a line from any other step but a source, or one it comes after', () => {
    expect(takesLineFrom({ id: 'fix', kind: 'queue' }, 'bug', graph)).toBe(true);
    expect(takesLineFrom({ id: 'bug', kind: 'rule' }, 'bug', graph)).toBe(false);
    expect(takesLineFrom({ id: 'bug', kind: 'rule' }, 'fix', graph)).toBe(false);
    expect(takesLineFrom({ id: 'issues', kind: 'source' }, 'bug', graph)).toBe(false);
  });
});
