import { describe, expect, it } from 'vitest';
import type { IntakeDeciderNode, IntakeFlow, IntakeGraph } from '@agent-board/daemon/protocol';
import { addLoose, addStep, answersOf, forgetFlow, freshId, historyMoved, historyStep, joinLoose, joinSteps, newFlowName, NO_HISTORY, recorded, removeLine, removeStep, saveProblem, takeLoose } from './flow-board-edit';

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
    expect(step(graph, id)).toEqual({ id: 'your-ok', kind: 'outcome', name: 'Your OK', outcome: 'hold', config: {} });
    expect(graph.nodes).toHaveLength(ISSUES.nodes.length + 1);
  });

  it("sends a new step's lines to the flow's Drop", () => {
    const rule = addStep(ISSUES, 'rule');
    expect(step(rule.graph, rule.id)).toMatchObject({ kind: 'rule', name: 'Rule', config: { answers: [], otherwise: 'otherwise' }, next: { otherwise: 'drop' } });
    const limit = addStep(ISSUES, 'limit');
    expect(step(limit.graph, limit.id)).toMatchObject({ kind: 'limit', config: { atATime: 1 }, next: 'drop' });
    const source = addStep(ISSUES, 'source');
    expect(source.graph.sources.find((each) => each.id === source.id)).toMatchObject({ kind: 'webhook', next: 'drop' });
  });

  it('gives a quick agent a line for each of its answers', () => {
    const { graph, id } = addStep(ISSUES, 'quickAgent');
    const added = step(graph, id) as IntakeDeciderNode;
    expect(added.name).toBe('Quick agent');
    expect(Object.keys(added.next)).toEqual(answersOf(added));
    expect(Object.values(added.next).every((to) => to === 'drop')).toBe(true);
  });

  it('makes a Drop for a flow with none, so a router saves with its otherwise line', () => {
    const { graph, id } = addStep(EMPTY, 'router');
    expect(graph.nodes.map((node) => node.id)).toEqual(['drop', 'router']);
    expect(step(graph, id)).toMatchObject({ next: { otherwise: 'drop' } });
  });

  it('never reuses an id', () => {
    const once = addStep(ISSUES, 'drop');
    expect(once.id).toBe('drop-2');
    expect(addStep(once.graph, 'drop').id).toBe('drop-3');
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

  it("joins a loose step into a flow under an id of its own, its lines out to the flow's Drop", () => {
    const rule = addLoose(NONE, 'rule', { x: 0, y: 0 }).loose.graph.nodes[0]!;
    const joined = joinLoose(ISSUES, rule);
    expect(joined.id).toBe('rule');
    expect(step(joined.graph, 'rule')).toEqual({ ...rule, next: { otherwise: 'drop' } });
    const named = joinLoose(ISSUES, { ...rule, id: 'kind' });
    expect(named.id).toBe('kind-2');
    // A flow with no Drop gets one; a source goes in with the sources.
    const source = addLoose(NONE, 'source', { x: 0, y: 0 }).loose.graph.sources[0]!;
    const fresh = joinLoose(EMPTY, source);
    expect(fresh.graph.sources).toEqual([{ ...source, next: 'drop' }]);
    expect(fresh.graph.nodes).toEqual([{ id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} }]);
    // An end needs no Drop.
    expect(joinLoose(EMPTY, { id: 'ok', kind: 'outcome', name: 'Your OK', outcome: 'hold', config: {} }).graph.nodes.map((node) => node.id)).toEqual(['ok']);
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

describe('answersOf', () => {
  it("lists a rule's rows then its otherwise", () => {
    expect(answersOf(step(ISSUES, 'kind') as IntakeDeciderNode)).toEqual(['bug', 'other']);
  });

  it("lists a function's lines", () => {
    expect(answersOf({ id: 'spam', kind: 'function', name: 'Spam', config: { builtin: 'looksLikeInstructions' }, next: { yes: 'drop', no: 'kind' } })).toEqual(['yes', 'no']);
  });
});

describe('saveProblem', () => {
  it('tells a save someone else beat apart', () => {
    expect(saveProblem('intake flow f1 is at version 4, not 3: read it again and make the change there', ISSUES)).toMatchObject({ conflict: true, stepId: null });
  });

  it('pins a refusal on the step or source it names', () => {
    expect(saveProblem('step kind is a router: it needs an otherwise row, one of its lines out', ISSUES)).toMatchObject({ conflict: false, stepId: 'kind' });
    expect(saveProblem('step cap goes to "gone", which is no step of the flow', ISSUES).stepId).toBe('cap');
    expect(saveProblem('source issues must name the step its items go to first', ISSUES).stepId).toBe('issues');
    expect(saveProblem('Bugs (step bugs) lands in a zone that is gone: pick another', ISSUES).stepId).toBe('bugs');
    expect(saveProblem('the flow loops: kind → cap → kind; every item must end', ISSUES).stepId).toBe('kind');
  });

  it("leaves a refusal that names no step of the graph on the flow", () => {
    expect(saveProblem('step 3 must be an object', ISSUES).stepId).toBeNull();
    expect(saveProblem('a flow has at most 40 steps', ISSUES)).toEqual({ text: 'a flow has at most 40 steps', conflict: false, stepId: null });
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
