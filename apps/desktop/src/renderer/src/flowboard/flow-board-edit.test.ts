import { describe, expect, it } from 'vitest';
import type { IntakeDeciderNode, IntakeFlow, IntakeGraph } from '@agent-board/daemon/protocol';
import { addAfter, addLoose, addStep, forgetFlow, freshId, historyMoved, historyStep, joinLoose, joinSteps, likelyNext, newFlowName, NO_HISTORY, recorded, removeLine, removeStep, takeLoose } from './flow-board-edit';
import { answersOf } from './flow-board-words';

/** Issues go through a rule: bugs to a queue, the rest dropped. */
const ISSUES: IntakeGraph = {
  sources: [{ id: 'issues', kind: 'github', name: 'Issues', next: 'kind', config: {} }],
  nodes: [
    { id: 'kind', kind: 'rule', name: 'What is it?', config: { answers: [{ answer: 'bug', when: { field: 'labels', test: 'has', value: 'bug' } }], otherwise: 'other' }, next: { bug: 'bugs', other: 'drop' } },
    { id: 'cap', kind: 'limit', name: 'Two at a time', config: { atATime: 2 }, next: 'bugs' },
    { id: 'bugs', kind: 'outcome', name: 'Bugs', outcome: 'queue', config: {} },
    { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
  ],
};
const EMPTY: IntakeGraph = { sources: [], nodes: [] };
const step = (graph: IntakeGraph, id: string) => graph.nodes.find((node) => node.id === id);

describe('freshId', () => {
  it('takes the base when it is free, else the next number after it', () => {
    expect(freshId(ISSUES, 'rule')).toBe('rule');
    expect(freshId(ISSUES, 'drop')).toBe('drop-2');
    expect(freshId({ ...ISSUES, nodes: [...ISSUES.nodes, { id: 'drop-2', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} }] }, 'drop')).toBe('drop-3');
    expect(freshId(ISSUES, 'issues')).toBe('issues-2');
  });
});

describe('addStep', () => {
  it('adds an end on its own, with no lines', () => {
    const { graph, id } = addStep(ISSUES, 'hold');
    expect(id).toBe('your-ok');
    expect(step(graph, id)).toEqual({ id: 'your-ok', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} });
    expect(graph.nodes).toHaveLength(ISSUES.nodes.length + 1);
  });

  it("sends a new step's lines to the flow's Your approval, made when it has none", () => {
    const rule = addStep(ISSUES, 'rule');
    expect(step(rule.graph, 'your-ok')).toEqual({ id: 'your-ok', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} });
    expect(step(rule.graph, rule.id)).toMatchObject({ kind: 'rule', name: 'Rule', config: { answers: [], otherwise: 'otherwise' }, next: { otherwise: 'your-ok' } });
    const limit = addStep(rule.graph, 'limit');
    expect(step(limit.graph, limit.id)).toMatchObject({ kind: 'limit', config: { atATime: 1 }, next: 'your-ok' });
    expect(limit.graph.nodes.filter((node) => node.kind === 'outcome' && node.outcome === 'hold')).toHaveLength(1);
    const source = addStep(ISSUES, 'source');
    expect(source.graph.sources.find((each) => each.id === source.id)).toMatchObject({ kind: 'webhook', next: 'your-ok' });
  });

  it("uses the flow's own Your approval, whatever it is called", () => {
    const held = { ...ISSUES, nodes: [...ISSUES.nodes, { id: 'wait', kind: 'outcome' as const, name: 'Wait for me', outcome: 'hold' as const, config: {} }] };
    const { graph, id } = addStep(held, 'router');
    expect(graph.nodes).toHaveLength(held.nodes.length + 1);
    expect(step(graph, id)).toMatchObject({ next: { otherwise: 'wait' } });
  });

  it('gives a quick agent a line for each of its answers', () => {
    const { graph, id } = addStep(ISSUES, 'quickAgent');
    const added = step(graph, id) as IntakeDeciderNode;
    expect(added.name).toBe('Quick agent');
    expect(Object.keys(added.next)).toEqual(answersOf(added));
    expect(Object.values(added.next).every((to) => to === 'your-ok')).toBe(true);
  });

  it('makes a Your approval for an empty flow, so a router saves with its otherwise line', () => {
    const { graph, id } = addStep(EMPTY, 'router');
    expect(graph.nodes.map((node) => node.id)).toEqual(['your-ok', 'router']);
    expect(step(graph, id)).toMatchObject({ next: { otherwise: 'your-ok' } });
  });

  it('never reuses an id', () => {
    const once = addStep(ISSUES, 'drop');
    expect(once.id).toBe('drop-2');
    expect(addStep(once.graph, 'drop').id).toBe('drop-3');
  });
});

describe('likelyNext', () => {
  it('is a queue after a rule or a quick agent, and an agent after a limit', () => {
    expect(likelyNext('rule')).toBe('queue');
    expect(likelyNext('quickAgent')).toBe('queue');
    expect(likelyNext('limit')).toBe('agent');
  });

  it('is a rule after a source, and a queue after anything else that has lines', () => {
    expect(likelyNext('webhook')).toBe('rule');
    expect(likelyNext('github')).toBe('rule');
    expect(likelyNext('router')).toBe('queue');
    expect(likelyNext('function')).toBe('queue');
  });
});

describe('addAfter', () => {
  it("adds a step of a kind on a decider's answer and joins that answer's line to it", () => {
    const { graph, id } = addAfter(ISSUES, 'kind', 'other', 'queue')!;
    expect(id).toBe('queue');
    expect(step(graph, 'queue')).toMatchObject({ kind: 'outcome', outcome: 'queue' });
    expect(step(graph, 'kind')).toMatchObject({ next: { bug: 'bugs', other: 'queue' } });
  });

  it("joins a source's or a limit's one line, and sends the new step's own lines to Your approval", () => {
    const fromSource = addAfter(ISSUES, 'issues', null, 'limit')!;
    expect(fromSource.graph.sources[0]!.next).toBe(fromSource.id);
    expect(step(fromSource.graph, fromSource.id)).toMatchObject({ next: 'your-ok' });
    const fromLimit = addAfter(ISSUES, 'cap', null, 'agent')!;
    expect(step(fromLimit.graph, 'cap')).toMatchObject({ next: fromLimit.id });
  });

  it('refuses a source as the next step, and a step the flow has not', () => {
    expect(addAfter(ISSUES, 'kind', 'other', 'source')).toBeNull();
    expect(addAfter(ISSUES, 'gone', 'other', 'queue')).toBeNull();
    expect(addAfter(ISSUES, 'bugs', null, 'queue')).toBeNull();
  });
});

describe('joinSteps', () => {
  it("moves a source's or a limit's one line", () => {
    expect(joinSteps(ISSUES, 'issues', 'cap', null)!.sources[0]!.next).toBe('cap');
    expect(step(joinSteps(ISSUES, 'cap', 'drop', null)!, 'cap')).toMatchObject({ next: 'drop' });
  });

  it("moves a decider's line for the answer it is drawn from", () => {
    expect(step(joinSteps(ISSUES, 'kind', 'cap', 'bug')!, 'kind')).toMatchObject({ next: { bug: 'cap', other: 'drop' } });
  });

  it("gives a decider's answer with no line yet its line", () => {
    const { graph, id } = addStep(ISSUES, 'quickAgent');
    const answer = answersOf(step(graph, id) as IntakeDeciderNode).at(-1)!;
    const removed = removeLine(graph, id, answer)!;
    expect(step(joinSteps(removed, id, 'bugs', answer)!, id)).toMatchObject({ next: { [answer]: 'bugs' } });
  });

  it('refuses a line from an end, into a source, to itself or to a step the flow has not', () => {
    expect(joinSteps(ISSUES, 'bugs', 'drop', null)).toBeNull();
    expect(joinSteps(ISSUES, 'kind', 'issues', 'bug')).toBeNull();
    expect(joinSteps(ISSUES, 'kind', 'kind', 'bug')).toBeNull();
    expect(joinSteps(ISSUES, 'kind', 'gone', 'bug')).toBeNull();
    expect(joinSteps(ISSUES, 'gone', 'drop', null)).toBeNull();
  });
});

describe('loose steps', () => {
  const NONE = { graph: EMPTY, places: {} };

  it('adds a loose step where it is asked, its lines out going nowhere', () => {
    const { loose, id } = addLoose(NONE, 'rule', { x: 40, y: 80 });
    expect(id).toBe('rule');
    expect(loose.graph.nodes).toEqual([{ id: 'rule', kind: 'rule', name: 'Rule', config: { answers: [], otherwise: 'otherwise' }, next: { otherwise: '' } }]);
    expect(loose.places).toEqual({ rule: { x: 40, y: 80 } });
    const more = addLoose(addLoose(loose, 'source', { x: 0, y: 0 }).loose, 'limit', { x: 0, y: 0 }).loose;
    expect(more.graph.sources).toEqual([{ id: 'source', kind: 'webhook', name: 'Source', next: '', config: {} }]);
    expect(more.graph.nodes[1]).toEqual({ id: 'limit', kind: 'limit', name: 'Limit', config: { atATime: 1 }, next: '' });
    // An end has no lines; a second of a kind gets an id of its own.
    expect(addLoose(addLoose(NONE, 'hold', { x: 0, y: 0 }).loose, 'hold', { x: 9, y: 9 }).id).toBe('your-ok-2');
  });

  it('takes a loose step out, with its place', () => {
    const { loose } = addLoose(addLoose(NONE, 'source', { x: 1, y: 2 }).loose, 'drop', { x: 3, y: 4 });
    const taken = takeLoose(loose, 'source');
    expect(taken.step).toEqual(loose.graph.sources[0]);
    expect(taken.loose).toEqual({ graph: { sources: [], nodes: loose.graph.nodes }, places: { drop: { x: 3, y: 4 } } });
    expect(takeLoose(loose, 'nothing').step).toBeUndefined();
  });

  it("joins a loose step into a flow under an id of its own, its lines out to the flow's Your approval", () => {
    const rule = addLoose(NONE, 'rule', { x: 0, y: 0 }).loose.graph.nodes[0]!;
    const joined = joinLoose(ISSUES, rule);
    expect(joined.id).toBe('rule');
    expect(step(joined.graph, 'rule')).toEqual({ ...rule, next: { otherwise: 'your-ok' } });
    const named = joinLoose(ISSUES, { ...rule, id: 'kind' });
    expect(named.id).toBe('kind-2');
    // A flow with no Your approval gets one; a source goes in with the sources.
    const source = addLoose(NONE, 'source', { x: 0, y: 0 }).loose.graph.sources[0]!;
    const fresh = joinLoose(EMPTY, source);
    expect(fresh.graph.sources).toEqual([{ ...source, next: 'your-ok' }]);
    expect(fresh.graph.nodes).toEqual([{ id: 'your-ok', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} }]);
    // An end needs no Your approval.
    expect(joinLoose(EMPTY, { id: 'ok', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} }).graph.nodes.map((node) => node.id)).toEqual(['ok']);
  });
});

describe('removeLine', () => {
  it("takes out a decider's line", () => {
    expect(step(removeLine(ISSUES, 'kind', 'bug')!, 'kind')).toMatchObject({ next: { other: 'drop' } });
  });

  it("refuses a source's or a limit's only line, and one the step hasn't", () => {
    expect(removeLine(ISSUES, 'issues', null)).toBeNull();
    expect(removeLine(ISSUES, 'cap', null)).toBeNull();
    expect(removeLine(ISSUES, 'kind', 'feature')).toBeNull();
  });
});

describe('removeStep', () => {
  it("takes out a step and the deciders' lines into it", () => {
    const graph = removeStep(ISSUES, 'drop');
    expect(step(graph, 'drop')).toBeUndefined();
    expect(step(graph, 'kind')).toMatchObject({ next: { bug: 'bugs' } });
  });

  it("leaves a source's or a limit's line naming it, for the save to point at", () => {
    const graph = removeStep(ISSUES, 'bugs');
    expect(step(graph, 'cap')).toMatchObject({ next: 'bugs' });
    expect(step(graph, 'kind')).toMatchObject({ next: { other: 'drop' } });
  });

  it('takes out a source', () => {
    expect(removeStep(ISSUES, 'issues').sources).toEqual([]);
  });
});

describe('the edit history', () => {
  const first = { flowId: 'f1', before: EMPTY, after: ISSUES };
  const second = { flowId: 'f2', before: ISSUES, after: EMPTY };

  it('undoes the newest change by saving its before, and redoes it by saving its after', () => {
    const history = recorded(recorded(NO_HISTORY, first), second);
    expect(historyStep(history, 'undo')).toEqual({ flowId: 'f2', graph: ISSUES, aside: null });
    const undone = historyMoved(history, 'undo');
    expect(undone).toEqual({ undo: [first], redo: [second] });
    expect(historyStep(undone, 'redo')).toEqual({ flowId: 'f2', graph: EMPTY, aside: null });
    expect(historyMoved(undone, 'redo')).toEqual(history);
  });

  it('has nothing to move with nothing saved', () => {
    expect(historyStep(NO_HISTORY, 'undo')).toBeUndefined();
    expect(historyStep(NO_HISTORY, 'redo')).toBeUndefined();
    expect(historyMoved(NO_HISTORY, 'redo')).toBe(NO_HISTORY);
  });

  it('drops what there was to redo once a new change is saved', () => {
    const undone = historyMoved(recorded(NO_HISTORY, first), 'undo');
    expect(recorded(undone, second)).toEqual({ undo: [second], redo: [] });
  });

  it('undoes and redoes what a change did besides a graph, after the graph, and a change to no graph on its own', () => {
    const aside = { undo: async () => 'undone', redo: async () => 'redone' };
    const moved = { flowId: null, aside };
    const history = recorded(recorded(NO_HISTORY, { ...first, aside }), moved);
    expect(historyStep(history, 'undo')).toEqual({ flowId: null, graph: null, aside });
    expect(historyStep(historyMoved(history, 'undo'), 'redo')).toEqual({ flowId: null, graph: null, aside });
    expect(historyStep(historyMoved(history, 'undo'), 'undo')).toEqual({ flowId: 'f1', graph: EMPTY, aside });
    // Loose steps are in no flow: forgetting a flow keeps them.
    expect(forgetFlow(history, 'f1')).toEqual({ undo: [moved], redo: [] });
  });

  it("forgets a flow's changes", () => {
    expect(forgetFlow(recorded(recorded(NO_HISTORY, first), second), 'f1')).toEqual({ undo: [second], redo: [] });
  });
});

describe('newFlowName', () => {
  it('names a new flow New flow, else the next number none of the flows has', () => {
    const named = (...names: string[]) => names.map((name) => ({ name }) as IntakeFlow);
    expect(newFlowName([])).toBe('New flow');
    expect(newFlowName(named('Issues', 'New flow'))).toBe('New flow 2');
    expect(newFlowName(named('New flow', 'New flow 2', 'New flow 3'))).toBe('New flow 4');
  });
});
