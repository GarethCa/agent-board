import { describe, expect, it } from 'vitest';
import type { IntakeGraph } from '@agent-board/daemon/protocol';
import { asideLine, joinLines, joinYourOk, pickLabel, problemLine, saveProblem } from './flow-board-problems';

/** Issues go through a rule, then a limit, to a queue; a router stands beside them. Ids are nothing like their names. */
const GRAPH: IntakeGraph = {
  sources: [{ id: 'src-1', kind: 'linear', name: 'New issues', next: 'n-rule', config: {} }],
  nodes: [
    { id: 'n-rule', kind: 'rule', name: 'What is it?', config: { answers: [{ answer: 'bug', when: { field: 'labels', test: 'has', value: 'bug' } }], otherwise: 'other' }, next: { bug: 'n-cap', other: 'n-drop' } },
    { id: 'n-cap', kind: 'limit', name: 'Two at a time', config: { atATime: 2 }, next: 'n-end' },
    { id: 'n-end', kind: 'outcome', name: 'Bugs', outcome: 'queue', config: {} },
    { id: 'n-drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
  ],
};
const withNext = (id: string, next: unknown): IntakeGraph => ({
  sources: GRAPH.sources.map((source) => (source.id === id ? { ...source, next: next as string } : source)),
  nodes: GRAPH.nodes.map((node) => (node.id === id ? ({ ...node, next } as typeof node) : node)),
});

const NOWHERE = 'have nowhere to go from here';

/** Each refusal the daemon gives, the step it is about, and how its plain words start. */
const REFUSALS: readonly [message: string, stepId: string | null, title: string][] = [
  ['step n-cap needs a name', 'n-cap', 'This needs a name'],
  ["source src-1's name must not hold ⟨ or ⟩: those mark the board's own lines", 'src-1', 'This name can’t be used'],
  ["step n-cap's name is at most 80 characters", 'n-cap', 'This name is too long'],
  ['step n-cap needs an id of letters, digits, - and _, at most 40', 'n-cap', 'This step can’t be saved as it is'],
  ["step n-cap's kind must be one of rule, limit, outcome", 'n-cap', 'This has a setting the app doesn’t know'],
  ["step n-end's outcome must be one of queue, agent", 'n-end', 'This has a setting the app doesn’t know'],
  ['step n-end is an outcome: it has no lines out', 'n-end', 'Nothing can come after this'],
  ["step n-cap's config must be an object", 'n-cap', 'This step’s settings can’t be read'],
  ["step n-rule's answers[0].when.value looks like it holds a GitHub token: a flow keeps every version of its settings, so no secret may be in them. Take it out.", 'n-rule', 'This looks like it holds a secret'],
  ["step n-rule's apiKey is named as a secret is: a flow keeps every version of its settings, so no secret may be in them. Take it out.", 'n-rule', 'This looks like it holds a secret'],
  ["step n-rule's config is at most 16 KB", 'n-rule', 'This step holds too much'],
  ['step n-cap is a limit: its config needs atATime, perHour or perDay', 'n-cap', 'This limit has no limit yet'],
  ['step n-cap\'s config has "every": a limit takes atATime, perHour, perDay, freesWhen and stuckMinutes', 'n-cap', 'This limit has a setting it doesn’t use'],
  ["step n-cap's freesWhen must be one of done, merged", 'n-cap', 'This has a setting the app doesn’t know'],
  ["step n-cap's atATime must be a whole number from 1 to 100", 'n-cap', 'This limit’s number won’t work'],
  ["step n-cap's perHour must be a whole number from 1 to 1000", 'n-cap', 'This limit’s number won’t work'],
  ["step n-cap's perDay must be a whole number from 1 to 1000", 'n-cap', 'This limit’s number won’t work'],
  ["step n-cap's stuckMinutes must be a whole number from 1 to 10080", 'n-cap', 'This limit’s wait won’t work'],
  ['step n-cap is a limit: it has one line out, the step it goes to', 'n-cap', `Issues ${NOWHERE}`],
  ['source src-1 must name the step its items go to first', 'src-1', `Issues ${NOWHERE}`],
  ["step n-rule's answers are one line each, at most 60 characters", 'n-rule', 'One of its answers is too long'],
  ["step n-rule can't have an answer named __proto__", 'n-rule', 'One of its answers can’t be used'],
  ['step n-rule is a router: its line "old" is no row\'s, so nothing goes down it', 'n-rule', 'Nothing goes to “old”'],
  ['step n-rule is a router: its line "bug" must go to an outcome, the destination its row picks, or to limits in front of one', 'n-rule', '“bug” can’t go to that step'],
  ['Bugs (step n-end) lands in a zone that is gone: pick another, by its id, its ref (zone:…) or a name only it has', 'n-end', 'Its zone is gone'],
  ['Bugs (step n-end) names the zone App, which 2 zones are called: name one by its ref, zone:1 or zone:2', 'n-end', 'More than one zone has this name'],
  ['Bugs (step n-end) names the queue q-77 but no zone: give the zone it is in too (zoneId)', 'n-end', 'It doesn’t say which zone its queue is in'],
  ['Bugs (step n-end) names the queue q-77, which its zone has none of: pick another, or make it in that zone first', 'n-end', 'Its queue is gone'],
  ["Bugs (step n-end) names the queue q-77, which 2 of its zone's queues are called: name it by its id", 'n-end', 'More than one queue has this name'],
  ['Bugs (step n-end) sends to an agent that is gone: pick another, by its ref (agent:…) or a name only it has', 'n-end', 'Its agent is gone'],
  ['a flow has at most 40 steps', null, 'A flow holds 40 steps at most'],
  ['a flow has at most 10 sources', null, 'A flow holds 10 sources at most'],
  ['a flow board holds at most 20 intake flows: delete one first, or make another flow board', null, 'A flow board holds 20 flows at most'],
  ["two of the flow's sources and steps share the id n-cap", null, 'Two of its steps are mixed up'],
  ['there is no intake flow flow-9: it was deleted', null, 'This flow was deleted'],
  ["step n-rule's answer looks like it holds an npm token: a flow keeps every version of its steps, and what is said of them, so no secret may be there. Take it out.", 'n-rule', 'This looks like it holds a secret'],
  ["the flow's name looks like it holds a GitHub token: a flow keeps every version of its steps, and what is said of them, so no secret may be there.", null, 'This name looks like it holds a secret'],
  // Not known, or not about a step the graph has: plain all the same.
  ['step 3 must be an object', null, 'This change can’t be saved'],
  ['graph needs a list of sources and a list of nodes', null, 'This change can’t be saved'],
  ['step n-cap broke in a new way: config.x "n-end"', 'n-cap', 'This change can’t be saved'],
  ['step gone needs a name', null, 'This change can’t be saved'],
];

describe('saveProblem', () => {
  it.each(REFUSALS)('says %j in plain words', (message, stepId, title) => {
    const problem = saveProblem(message, GRAPH);
    expect(problem).toMatchObject({ stepId, title, conflict: false });
    expect(problem.text).not.toBe('');
    expect(problemLine(problem)).not.toMatch(/n-(?:rule|cap|end|drop)|src-1|q-77|flow-9|"|\((?:step|source) |config|atATime|perHour|perDay|stuckMinutes|zoneId/);
  });

  it('says a conflict is no step’s', () => {
    expect(saveProblem('intake flow x is at version 3, not 2: read it again and make the change there', GRAPH)).toMatchObject({ conflict: true, stepId: null, fix: null });
  });

  it('is not led to another step by a name that looks like one', () => {
    const named = (name: string, refusal: string) => saveProblem(`${name} (step n-end) ${refusal}`, { ...GRAPH, nodes: GRAPH.nodes.map((node) => (node.id === 'n-end' ? { ...node, name } : node)) });
    for (const name of ['Like step n-cap', 'step n-cap', 'step 9', 'source control', 'source src-1', 'Old (step n-cap) lands here', 'Wait is at version 3, not 2', 'the flow loops: x']) {
      expect(named(name, 'lands in a zone that is gone: pick another'), name).toMatchObject({ stepId: 'n-end', title: 'Its zone is gone', conflict: false });
    }
  });

  it('calls what comes in by the flow’s sources', () => {
    const from = (...kinds: string[]): IntakeGraph => ({ ...GRAPH, sources: kinds.map((kind, index) => ({ ...GRAPH.sources[0]!, id: `s${index}`, kind }) as IntakeGraph['sources'][number]) });
    const title = (graph: IntakeGraph) => saveProblem('step n-cap goes to "x", which is no step of the flow', graph).title;
    expect(title(from('linear'))).toBe(`Issues ${NOWHERE}`);
    expect(title(from('prNewPush', 'prChangesRequested'))).toBe(`Pull requests ${NOWHERE}`);
    expect(title(from('linear', 'github'))).toBe(`Issues ${NOWHERE}`);
    expect(title({ ...GRAPH, sources: [{ id: 's', kind: 'github', name: 'GitHub', next: 'n-rule', config: { pulls: true } }] })).toBe(`Items ${NOWHERE}`);
    expect(title(from('linear', 'webhook'))).toBe(`Items ${NOWHERE}`);
  });
});

describe('asideLine', () => {
  it('is in plain words, whatever was refused', () => {
    expect(asideLine('a flow has at most 40 steps')).toBe('A flow holds 40 steps at most. Take one out first, or start another flow.');
    expect(asideLine("step n-cap's token is named as a secret is: a flow keeps every version of its settings")).toMatch(/^This looks like it holds a secret\. /);
    expect(asideLine("places: n-cap's place needs a number x and y")).toBe('Try it again.');
  });
});

describe('the one-press fix', () => {
  const yourOkOf = (graph: IntakeGraph | null) => graph?.nodes.find((node) => node.kind === 'outcome' && node.outcome === 'hold')?.id;
  const next = (graph: IntakeGraph | null, id: string) => (graph?.nodes.find((node) => node.id === id) as { next?: unknown } | undefined)?.next;

  it('joins a line that goes to no step', () => {
    const graph = withNext('n-cap', 'gone');
    const { stepId, fix } = saveProblem('step n-cap goes to "gone", which is no step of the flow', graph);
    expect([stepId, fix]).toEqual(['n-cap', { from: 'n-cap', answers: [null] }]);
    const fixed = joinYourOk(graph, fix!);
    expect(yourOkOf(fixed)).toBeDefined();
    expect(next(fixed, 'n-cap')).toBe(yourOkOf(fixed));
  });

  it('joins a source that goes to no step', () => {
    const graph = withNext('src-1', 'gone');
    const { fix } = saveProblem('source src-1 goes to "gone", which is no step of the flow', graph);
    const fixed = joinYourOk(graph, fix!);
    expect(fixed?.sources[0]!.next).toBe(yourOkOf(fixed));
  });

  it('joins every answer that goes to no step, and leaves the rest', () => {
    const graph = withNext('n-rule', { bug: 'gone', other: 'n-drop' });
    const one = saveProblem('step n-rule\'s line "bug" goes to "gone", which is no step of the flow', graph);
    expect(one).toMatchObject({ title: '“bug” has nowhere to go from here', fix: { answers: ['bug'] } });
    expect(next(joinLines(graph, one.fix!, 'n-end'), 'n-rule')).toEqual({ bug: 'n-end', other: 'n-drop' });
    const both = saveProblem('step n-rule\'s line "bug" goes to "gone", which is no step of the flow', withNext('n-rule', { bug: 'gone', other: 'gone' }));
    expect(both).toMatchObject({ title: '“bug” and 1 more have nowhere to go from here', fix: { answers: ['bug', 'other'] } });
  });

  it('joins a step that needs a line out', () => {
    const graph = withNext('n-rule', {});
    const { fix } = saveProblem('step n-rule needs at least one line out: an answer and the step it goes to', graph);
    const fixed = joinYourOk(graph, fix!);
    expect(next(fixed, 'n-rule')).toEqual({ bug: yourOkOf(fixed), other: yourOkOf(fixed) });
  });

  it.each<[refusal: string, next: Record<string, unknown>, answers: string[]]>([
    ['step n-rule is a router: it needs an otherwise row, one of its lines out', { bug: 'n-end' }, ['other']],
    ['step n-rule is a router: its row "bug" needs a line out, to the destination it picks', { other: 'n-drop' }, ['bug']],
    ['step n-rule\'s line "bug" must name the step it goes to', { bug: 7, other: 'n-drop' }, ['bug']],
  ])('joins the line of %j', (refusal, lines, answers) => {
    const graph = withNext('n-rule', lines);
    const { stepId, title, fix } = saveProblem(refusal, graph);
    expect([stepId, title, fix?.answers]).toEqual(['n-rule', `“${answers[0]}” has nowhere to go from here`, answers]);
    const fixed = joinYourOk(graph, fix!);
    expect(next(fixed, 'n-rule')).toMatchObject({ [answers[0]!]: yourOkOf(fixed) });
  });

  it('says which line another step is picked for, when there are more', () => {
    expect(pickLabel({ from: 'n-cap', answers: [null] })).toBe('Pick another step');
    expect(pickLabel({ from: 'n-rule', answers: ['bug'] })).toBe('Pick another step');
    expect(pickLabel({ from: 'n-rule', answers: ['bug', 'other'] })).toBe('Pick a step for “bug”');
  });

  it('opens a loop at the line that closes it', () => {
    const graph = withNext('n-cap', 'n-rule');
    const { stepId, title, text, fix } = saveProblem('the flow loops: n-rule → n-cap → n-rule; every item must end', graph);
    expect([stepId, title, text]).toEqual(['n-cap', 'Issues would go round and round', 'This step leads back to “What is it?”, so they never reach an end.']);
    expect(next(joinYourOk(graph, fix!), 'n-cap')).not.toBe('n-rule');
    const self = withNext('n-rule', { bug: 'n-rule', other: 'n-drop' });
    expect(saveProblem('the flow loops: n-rule → n-rule; every item must end', self)).toMatchObject({ stepId: 'n-rule', text: '“bug” leads back to this step, so they never reach an end.', fix: { answers: ['bug'] } });
  });

  it('uses the Your approval the flow has', () => {
    const graph = withNext('n-cap', 'gone');
    graph.nodes.push({ id: 'mine', kind: 'outcome', name: 'Wait for me', outcome: 'hold', config: {} });
    const fixed = joinYourOk(graph, { from: 'n-cap', answers: [null] });
    expect(next(fixed, 'n-cap')).toBe('mine');
    expect(fixed?.nodes).toHaveLength(graph.nodes.length);
  });
});
