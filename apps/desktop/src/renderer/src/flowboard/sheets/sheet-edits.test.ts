import { describe, expect, it } from 'vitest';
import type { IntakeGraph } from '@agent-board/daemon/protocol';
import {
  addRouterRow,
  addRuleTest,
  centsWords,
  changeStep,
  durationWords,
  goesToChoices,
  goTo,
  mayWaitForYourOk,
  inSheet,
  removeRouterRow,
  removeRuleTest,
  routerEnds,
  routerOf,
  ruleGroups,
  setCap,
  setRouteOn,
  setRouterValues,
  setRuleJoin,
  setRuleTest,
  setStepLine,
  stepCap,
  testChoice,
  testOfChoice,
  withQuickAgent,
} from './sheet-edits';

/** Tickets go by team through a router, severe ones by a rule to a limit, the rest to Your approval. */
const GRAPH: IntakeGraph = {
  sources: [{ id: 'in', kind: 'linear', name: 'Tickets', next: 'team', config: {} }],
  nodes: [
    {
      id: 'team',
      kind: 'router',
      name: 'By team',
      config: { answers: [{ answer: 'web', when: { field: 'team', test: 'is', value: 'WEB' } }, { answer: 'ops', when: { field: 'team', test: 'isAnyOf', value: ['OPS', 'SRE'] } }], otherwise: 'rest' },
      next: { web: 'sev', ops: 'ok', rest: 'ok' },
    },
    { id: 'sev', kind: 'rule', name: 'Severe?', config: { answers: [{ answer: 'yes', when: { all: [{ field: 'labels', test: 'has', value: 'bug' }, { field: 'title', test: 'exists', not: true }] } }], otherwise: 'no' }, next: { yes: 'cap', no: 'ok' } },
    { id: 'ask', kind: 'quickAgent', name: 'Small?', config: { question: 'Is it small?' }, next: { yes: 'ok', no: 'ok', unsure: 'ok' } },
    { id: 'cap', kind: 'limit', name: 'Two', config: { atATime: 2, freesWhen: 'huddleClosed' }, next: 'ok' },
    { id: 'ok', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
    { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
  ],
};
const step = (graph: IntakeGraph | null, id: string) => graph?.nodes.find((node) => node.id === id);

describe('changeStep', () => {
  it("changes one step's config, and gives null for a step the flow hasn't or a change that changes nothing", () => {
    expect(step(changeStep(GRAPH, 'cap', (config) => ({ ...config, perDay: 6 })), 'cap')).toMatchObject({ config: { atATime: 2, perDay: 6 } });
    expect(changeStep(GRAPH, 'gone', (config) => ({ ...config, perDay: 6 }))).toBeNull();
    expect(changeStep(GRAPH, 'cap', (config) => config)).toBeNull();
    expect(changeStep(GRAPH, 'ok', (config) => ({ ...config, a: 1 }))).toBeNull();
  });
});

describe('a limit', () => {
  it('steps a cap up from off to one, and down to off while another cap is set', () => {
    expect(stepCap({ atATime: 2 }, 'perHour', 1)).toEqual({ atATime: 2, perHour: 1 });
    expect(stepCap({ atATime: 2, perHour: 1 }, 'perHour', -1)).toEqual({ atATime: 2 });
    expect(stepCap({ atATime: 2 }, 'atATime', 1)).toEqual({ atATime: 3 });
    expect(stepCap({ atATime: 2 }, 'atATime', -1)).toEqual({ atATime: 1 });
  });

  it('keeps its last cap: a limit with none lets everything through', () => {
    expect(stepCap({ atATime: 1 }, 'atATime', -1)).toBeNull();
    expect(stepCap({ atATime: 2 }, 'perDay', -1)).toBeNull();
  });

  it("sets a cap or what frees a slot on the limit's step", () => {
    expect(step(setCap(GRAPH, 'cap', 'perDay', 1), 'cap')).toMatchObject({ config: { atATime: 2, perDay: 1, freesWhen: 'huddleClosed' } });
    expect(setCap(GRAPH, 'cap', 'atATime', -1)).not.toBeNull();
    expect(step(changeStep(GRAPH, 'cap', (config) => ({ ...config, freesWhen: 'finished' })), 'cap')).toMatchObject({ config: { freesWhen: 'finished' } });
  });
});

describe('a rule', () => {
  it('reads each answer as its tests joined by all or any, a lone test as all of one', () => {
    expect(ruleGroups(step(GRAPH, 'sev')!.config)).toEqual([
      {
        answer: 'yes',
        join: 'all',
        tests: [
          { field: 'labels', test: 'has', value: 'bug' },
          { field: 'title', test: 'exists', not: true },
        ],
      },
    ]);
    expect(ruleGroups({ answers: [{ answer: 'web', when: { field: 'team', test: 'is', value: 'WEB' } }] })).toEqual([{ answer: 'web', join: 'all', tests: [{ field: 'team', test: 'is', value: 'WEB' }] }]);
    expect(ruleGroups({ answers: [] })).toEqual([]);
  });

  it('reads nothing it cannot show as rows: tests nested in tests', () => {
    expect(ruleGroups({ answers: [{ answer: 'yes', when: { all: [{ any: [{ field: 'a', test: 'exists' }] }] } }] })).toBeNull();
    expect(ruleGroups({})).toBeNull();
  });

  it('changes, adds and takes out a test, and keeps one test an answer', () => {
    const changed = setRuleTest(GRAPH, 'sev', 0, 1, { field: 'title', test: 'has', value: 'crash' });
    expect(ruleGroups(step(changed, 'sev')!.config)![0]!.tests[1]).toEqual({ field: 'title', test: 'has', value: 'crash' });
    const added = addRuleTest(GRAPH, 'sev', 0);
    expect(ruleGroups(step(added, 'sev')!.config)![0]!.tests).toHaveLength(3);
    const removed = removeRuleTest(GRAPH, 'sev', 0, 0);
    expect(step(removed, 'sev')!.config).toMatchObject({ answers: [{ answer: 'yes', when: { field: 'title', test: 'exists', not: true } }], otherwise: 'no' });
    expect(removeRuleTest(removed!, 'sev', 0, 0)).toBeNull();
  });

  it('joins an answer’s tests by any in place of all', () => {
    expect(step(setRuleJoin(GRAPH, 'sev', 0, 'any'), 'sev')!.config).toMatchObject({ answers: [{ when: { any: [{ field: 'labels' }, { field: 'title' }] } }] });
  });

  it('names each test and its not as one choice', () => {
    expect(testChoice({ field: 'a', test: 'has' })).toBe('has');
    expect(testChoice({ field: 'a', test: 'endsWith', not: true })).toBe('not endsWith');
    expect(testOfChoice({ field: 'a', test: 'has', value: 'x' }, 'not endsWith')).toEqual({ field: 'a', test: 'endsWith', value: 'x', not: true });
    expect(testOfChoice({ field: 'a', test: 'has', value: 'x', not: true }, 'exists')).toEqual({ field: 'a', test: 'exists' });
  });
});

describe('a router', () => {
  it('reads the field it routes on and each row’s values', () => {
    expect(routerOf(step(GRAPH, 'team')!.config)).toEqual({
      field: 'team',
      rows: [
        { answer: 'web', values: ['WEB'] },
        { answer: 'ops', values: ['OPS', 'SRE'] },
      ],
      otherwise: 'rest',
    });
    expect(routerOf({ answers: [], otherwise: 'otherwise' })).toEqual({ field: '', rows: [], otherwise: 'otherwise' });
  });

  it('reads nothing it cannot show as rows: rows on different fields, or tests other than is', () => {
    expect(routerOf({ answers: [{ answer: 'a', when: { field: 'x', test: 'is', value: 'a' } }, { answer: 'b', when: { field: 'y', test: 'is', value: 'b' } }] })).toBeNull();
    expect(routerOf({ answers: [{ answer: 'a', when: { field: 'x', test: 'has', value: 'a' } }] })).toBeNull();
  });

  it('routes every row on a new field', () => {
    expect(routerOf(step(setRouteOn(GRAPH, 'team', 'project'), 'team')!.config)!.field).toBe('project');
  });

  it("sets a row's values, one as is and several as is any of", () => {
    const one = setRouterValues(GRAPH, 'team', 'ops', ['OPS']);
    expect(step(one, 'team')!.config).toMatchObject({ answers: [{}, { answer: 'ops', when: { field: 'team', test: 'is', value: 'OPS' } }] });
    const two = setRouterValues(GRAPH, 'team', 'web', ['WEB', 'APP']);
    expect(step(two, 'team')!.config).toMatchObject({ answers: [{ answer: 'web', when: { test: 'isAnyOf', value: ['WEB', 'APP'] } }, { answer: 'ops' }] });
    expect(setRouterValues(GRAPH, 'team', 'web', [])).toBeNull();
  });

  it('adds a row going where otherwise goes, and takes one out with its line', () => {
    const added = addRouterRow(GRAPH, 'team', 'team', 'DATA');
    expect(step(added, 'team')).toMatchObject({
      config: { answers: [{ answer: 'web' }, { answer: 'ops' }, { answer: 'data', when: { field: 'team', test: 'is', value: 'DATA' } }] },
      next: { data: 'ok' },
    });
    const removed = removeRouterRow(added!, 'team', 'web');
    expect(routerOf(step(removed, 'team')!.config)!.rows.map((row) => row.answer)).toEqual(['ops', 'data']);
    expect(step(removed, 'team')).toMatchObject({ next: { ops: 'ok', data: 'ok', rest: 'ok' } });
    expect(Object.keys((step(removed, 'team') as { next: object }).next)).not.toContain('web');
  });

  it('names a new row for its value, apart from the answers it has', () => {
    const graph = addRouterRow(GRAPH, 'team', 'team', 'Web');
    expect(routerOf(step(graph, 'team')!.config)!.rows.at(-1)!.answer).toBe('web-2');
    expect(addRouterRow(GRAPH, 'team', 'team', ' ')).toBeNull();
  });
});

describe('setStepLine', () => {
  it("sends one of a decider's answers to another step of the flow", () => {
    expect(step(setStepLine(GRAPH, 'team', 'rest', 'drop'), 'team')).toMatchObject({ next: { rest: 'drop' } });
    expect(setStepLine(GRAPH, 'team', 'rest', 'gone')).toBeNull();
    expect(setStepLine(GRAPH, 'team', 'rest', 'ok')).toBeNull();
  });
});

describe('a quick agent', () => {
  it('sets its question, model and caps, dropping one set back to its default', () => {
    expect(withQuickAgent({ question: 'Is it small?' }, { question: 'Is it tiny?' })).toEqual({ question: 'Is it tiny?' });
    expect(withQuickAgent({ question: 'q' }, { model: 'sonnet', maxCost: 0.05, timeoutSeconds: 30 })).toEqual({ question: 'q', model: 'sonnet', maxCost: 0.05, timeoutSeconds: 30 });
    expect(withQuickAgent({ question: 'q', model: 'sonnet', maxCost: 0.05 }, { model: 'haiku', maxCost: 0.02 })).toEqual({ question: 'q' });
  });
});

describe('words', () => {
  it('says how long ago in minutes, then hours, then days', () => {
    const now = Date.parse('2026-12-14T12:00:00Z');
    expect(durationWords('2026-12-14T11:59:40Z', now)).toBe('under a minute');
    expect(durationWords('2026-12-14T11:22:00Z', now)).toBe('38 min');
    expect(durationWords('2026-12-14T09:00:00Z', now)).toBe('3 h');
    expect(durationWords('2026-12-11T12:00:00Z', now)).toBe('3 days');
    expect(durationWords('2026-12-13T12:00:00Z', now)).toBe('1 day');
  });

  it('says a cost in cents, or dollars from one', () => {
    expect(centsWords(0.004)).toBe('0.4¢');
    expect(centsWords(0.02)).toBe('2¢');
    expect(centsWords(0.125)).toBe('12.5¢');
    expect(centsWords(1)).toBe('$1');
    expect(centsWords(0)).toBe('0¢');
  });
});

describe('routerEnds', () => {
  it('lists outcomes and the limits that lead to one, never the router itself or another decider', () => {
    expect(routerEnds(GRAPH, 'team').map((node) => node.id)).toEqual(['cap', 'ok', 'drop']);
  });

  it('leaves out a limit with no way on to an outcome, and one in a loop of limits', () => {
    const nodes = [
      ...GRAPH.nodes,
      { id: 'stuck', kind: 'limit' as const, name: 'Stuck', config: { atATime: 1 }, next: 'sev' },
      { id: 'a', kind: 'limit' as const, name: 'A', config: { atATime: 1 }, next: 'b' },
      { id: 'b', kind: 'limit' as const, name: 'B', config: { atATime: 1 }, next: 'a' },
      { id: 'chain', kind: 'limit' as const, name: 'Chain', config: { atATime: 1 }, next: 'cap' },
    ];
    expect(routerEnds({ ...GRAPH, nodes }, 'team').map((node) => node.id)).toEqual(['cap', 'ok', 'drop', 'chain']);
  });
});

describe('inSheet', () => {
  const at = (inside: string) => ({ closest: (selector: string) => (selector.split(', ').includes(inside) ? {} : null) }) as unknown as EventTarget;
  it('is true only for a target inside a step sheet or a trail', () => {
    expect(inSheet(at('.flow-sheet'))).toBe(true);
    expect(inSheet(at('.flow-trail'))).toBe(true);
    expect(inSheet(at('.react-flow'))).toBe(false);
    expect(inSheet(null)).toBe(false);
    expect(inSheet({} as EventTarget)).toBe(false);
  });
});

describe('a step\'s goes-to menu', () => {
  const ids = (nodes: { id: string }[]) => nodes.map((node) => node.id);

  it('lists every other step, never the step itself', () => {
    expect(ids(goesToChoices(GRAPH, 'sev'))).toEqual(GRAPH.nodes.map((node) => node.id).filter((id) => id !== 'sev'));
  });

  it('lists a router only the destinations it may pick', () => {
    expect(ids(goesToChoices(GRAPH, 'team'))).toEqual(ids(routerEnds(GRAPH, 'team')));
  });

  it('joins an answer to the step picked, as drawing its line does', () => {
    const next = goTo(GRAPH, 'sev', 'no', 'cap');
    expect(next?.nodes.find((node) => node.id === 'sev')).toMatchObject({ next: { yes: 'cap', no: 'cap' } });
  });

  it('joins a limit\'s one line to the step picked', () => {
    expect(goTo(GRAPH, 'cap', null, 'sev')?.nodes.find((node) => node.id === 'cap')).toMatchObject({ next: 'sev' });
  });

  it('leaves an answer going to no step, to wait for your approval, but never a limit\'s line', () => {
    const next = goTo(GRAPH, 'sev', 'no', null);
    expect(next?.nodes.find((node) => node.id === 'sev')).toMatchObject({ next: { yes: 'cap' } });
    expect(goTo(GRAPH, 'cap', null, null)).toBeNull();
  });

  it('never leaves a router\'s answer going to no step: every row of one needs a line out', () => {
    expect(mayWaitForYourOk(GRAPH, 'sev', 'no')).toBe(true);
    expect(mayWaitForYourOk(GRAPH, 'team', 'web')).toBe(false);
    expect(mayWaitForYourOk(GRAPH, 'cap', null)).toBe(false);
    expect(goTo(GRAPH, 'team', 'web', null)).toBeNull();
  });

  it('never takes a step\'s only line away, as a step needs one; an answer with no line yet already waits for your approval', () => {
    const rule = (next: Record<string, string>): IntakeGraph => ({
      sources: [],
      nodes: [
        { id: 'rule', kind: 'rule', name: 'Rule', config: { answers: [], otherwise: 'otherwise' }, next },
        { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
      ],
    });
    const one = rule({ otherwise: 'drop' });
    expect(mayWaitForYourOk(one, 'rule', 'otherwise')).toBe(false);
    expect(goTo(one, 'rule', 'otherwise', null)).toBeNull();
    expect(mayWaitForYourOk(one, 'rule', 'bug')).toBe(true);
    expect(mayWaitForYourOk(rule({ otherwise: 'drop', bug: 'drop' }), 'rule', 'otherwise')).toBe(true);
  });
});
