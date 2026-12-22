import { describe, expect, it } from 'vitest';
import type { IntakeDeciderNode, IntakeLimitConfig, IntakeSource } from '@agent-board/daemon/protocol';
import { answersOf, functionLine, limitLines, quickAgentChips, ruleLines, sourceLine } from './flow-board-words';

const decider = (kind: IntakeDeciderNode['kind'], config: Record<string, unknown>, next: Record<string, string> = {}): IntakeDeciderNode => ({ id: 'd', kind, name: 'Step', config, next });
const source = (kind: IntakeSource['kind'], config: Record<string, unknown> = {}): IntakeSource => ({ id: 's', kind, name: 'In', next: 'd', config });

describe('ruleLines', () => {
  it('says each answer and the test that gives it, then where everything else goes', () => {
    const rule = decider('rule', {
      answers: [
        { answer: 'bug', when: { field: 'labels', test: 'has', value: 'bug' } },
        { answer: 'loud', when: { all: [{ field: 'title', test: 'hasAnyOf', value: ['down', 'outage'] }, { field: 'from', test: 'is', value: 'pager', not: true }] } },
        { answer: 'any', when: { any: [{ field: 'link', test: 'exists' }, { field: 'body', test: 'endsWith', value: '!' }] } },
      ],
      otherwise: 'skip',
    });
    expect(ruleLines(rule)).toEqual([
      { answer: 'bug', text: 'labels has bug' },
      { answer: 'loud', text: 'title has any of down, outage and from not is pager' },
      { answer: 'any', text: 'link is given or body ends with !' },
      { answer: 'skip', text: 'otherwise' },
    ]);
  });

  it('has nothing to say of a rule whose config it cannot read', () => {
    expect(ruleLines(decider('rule', { answers: 'nope' }))).toEqual([]);
    expect(ruleLines(decider('rule', { answers: [{ answer: 'x', when: 'nope' }] }))).toEqual([{ answer: 'x', text: '?' }]);
  });
});

describe('quickAgentChips', () => {
  it('names the model, its cost cap and its time limit, the defaults filling what the step leaves out', () => {
    expect(quickAgentChips(decider('quickAgent', { question: 'Is it urgent?' }))).toEqual(['haiku', '≤ 2¢', '1 min']);
    expect(quickAgentChips(decider('quickAgent', { question: 'Q', model: 'sonnet', maxCost: 0.5, timeoutSeconds: 30 }))).toEqual(['sonnet', '≤ 50¢', '30 s']);
    expect(quickAgentChips(decider('quickAgent', { question: 'Q', maxCost: 1 }))).toEqual(['haiku', '≤ $1', '1 min']);
  });
});

describe('functionLine', () => {
  it('says what a built-in function does, and calls one it does not know a function', () => {
    expect(functionLine(decider('function', { builtin: 'dedupe' }))).toBe('Drops repeats');
    expect(functionLine(decider('function', { builtin: 'looksLikeInstructions' }))).toBe('Looks for instructions to an agent');
    expect(functionLine(decider('function', {}))).toBe('Function');
  });
});

describe('answersOf', () => {
  it("lists a rule's rows then its otherwise, then any other line it has", () => {
    const rule = decider('rule', { answers: [{ answer: 'bug', when: { field: 'labels', test: 'has', value: 'bug' } }], otherwise: 'other' }, { other: 'a', old: 'b' });
    expect(answersOf(rule)).toEqual(['bug', 'other', 'old']);
  });

  it("lists a quick agent's answers, joined or not", () => {
    expect(answersOf(decider('quickAgent', { answers: ['yes', 'no', 'maybe'] }, { no: 'a' }))).toEqual(['yes', 'no', 'maybe']);
  });

  it("keeps a built-in function's answers when its lines are gone", () => {
    expect(answersOf(decider('function', { builtin: 'looksLikeInstructions' }, { yes: 'drop' }))).toEqual(['yes', 'no']);
    expect(answersOf(decider('function', { builtin: 'dedupe' }))).toEqual(['new', 'seen']);
    expect(answersOf(decider('function', { builtin: 'rateWindow' }))).toEqual(['under', 'over']);
    expect(answersOf(decider('function', { builtin: 'jsonPathMatch' }))).toEqual(['yes', 'no']);
    expect(answersOf(decider('function', { builtin: 'textMatch' }))).toEqual(['yes', 'no']);
  });

  it("takes a lookup table's answers from its rows and its otherwise", () => {
    const table = decider('function', { builtin: 'lookupTable', rows: [{ answer: 'web', match: ['ui'] }, { answer: 'ops', match: ['infra'] }, { answer: 'web', match: ['css'] }], otherwise: 'rest' });
    expect(answersOf(table)).toEqual(['web', 'ops', 'rest']);
  });

  it("lists only the lines of a function it can't read", () => {
    expect(answersOf(decider('function', { code: 'x' }, { a: 'p', b: 'q' }))).toEqual(['a', 'b']);
  });
});

describe('sourceLine', () => {
  it('says where a source takes its items from', () => {
    expect(sourceLine(source('github', { repos: ['acme/web', 'acme/api'] }))).toBe('GitHub · acme/web, acme/api · every min');
    expect(sourceLine(source('linear', { teams: ['ENG'] }))).toBe('Linear · ENG · every min');
    expect(sourceLine(source('webhook'))).toBe('Webhook');
    expect(sourceLine(source('incidentio'))).toBe('incident.io');
  });

  it('says which pull requests a pull request source watches: its repos, else every one the agents have', () => {
    expect(sourceLine(source('prChangesRequested'))).toBe('Changes requested · your agents’ pull requests · every min');
    expect(sourceLine(source('prChangesRequested', { repos: ['acme/web'] }))).toBe('Changes requested · acme/web · every min');
    expect(sourceLine(source('prNewPush'))).toBe('New push · pull requests your agents reviewed · every min');
  });
});

describe('limitLines', () => {
  it('says how many it lets through, at a time, an hour and a day, and what frees a slot', () => {
    expect(limitLines({ atATime: 6, perHour: 3, freesWhen: 'finished' })).toEqual({ counts: '6 at a time · 3 an hour', frees: 'Frees as its agent finishes' });
    expect(limitLines({ perDay: 1, freesWhen: 'huddleClosed' })).toEqual({ counts: '1 a day', frees: 'Frees as its huddle closes' });
    expect(limitLines({ atATime: 2, freesWhen: 'turnEnded' })).toEqual({ counts: '2 at a time', frees: 'Frees as its agent’s turn ends' });
  });

  it('reads a config it can’t make sense of as saying less, the default for what frees a slot', () => {
    expect(limitLines({ atATime: 'six', freesWhen: 'never' } as unknown as IntakeLimitConfig)).toEqual({ counts: 'No limit set', frees: 'Frees as its agent finishes' });
  });
});
