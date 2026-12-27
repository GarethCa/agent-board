import { describe, expect, it } from 'vitest';
import type { IntakeDeciderNode, IntakeGraph, IntakeLimitConfig, IntakeSource } from '@agent-board/daemon/protocol';
import { answersOf, centsWords, functionLine, laneStatus, limitLines, limitNow, quickAgentChips, ruleLines, sourceLine } from './flow-board-words';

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

describe('centsWords', () => {
  it('says a cost in cents, or dollars from one', () => {
    expect(centsWords(0.004)).toBe('0.4¢');
    expect(centsWords(0.02)).toBe('2¢');
    expect(centsWords(0.125)).toBe('12.5¢');
    expect(centsWords(1)).toBe('$1');
    expect(centsWords(1.5)).toBe('$1.50');
    expect(centsWords(0)).toBe('0¢');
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

  it('says when a clock fires, unless its name does, and by which time zone', () => {
    const clock = (config: Record<string, unknown>, name = 'Morning triage') => sourceLine({ ...source('clock', config), name });
    expect(clock({ cron: '0 9 * * 1-5', tz: 'Europe/London' })).toBe('Clock · Weekdays 09:00 · Europe/London');
    expect(clock({ cron: '0 9 * * 1-5', tz: 'Europe/London' }, 'Weekdays 09:00')).toBe('Clock · Europe/London');
    expect(clock({ cron: '0 9 * * 1-5' })).toBe('Clock · Weekdays 09:00');
    expect(clock({})).toBe('Clock · no times set');
    expect(clock({ cron: 'at nine' })).toBe('Clock · at nine');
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

describe('limitNow', () => {
  const slot = { itemId: 'i', title: 'Checkout errors', agent: null, job: null, since: '', cutOff: null };
  const waits = (title: string) => ({ itemId: title, title, since: '' });

  it('says how many are running, and how many wait and which goes next', () => {
    expect(limitNow({ slots: [slot, slot], waiting: [waits('Payments webhook'), waits('Search index')] })).toEqual({ running: 'Running now: 2', waiting: '2 waiting, next is Payments webhook' });
    expect(limitNow({ slots: [], waiting: [waits('Payments webhook')] })).toEqual({ running: 'Running now: 0', waiting: '1 waiting, next is Payments webhook' });
    expect(limitNow({ slots: [slot], waiting: [] })).toEqual({ running: 'Running now: 1', waiting: null });
  });

  it('says nothing while it holds nothing, or before it is read', () => {
    expect(limitNow({ slots: [], waiting: [] })).toBeNull();
    expect(limitNow(undefined)).toBeNull();
  });
});

describe('laneStatus', () => {
  const held = { resumesAt: null };
  const graph = (repos: string[]): IntakeGraph => ({ sources: [source('github', { repos })], nodes: [decider('quickAgent', { question: 'Worth building?' })] });
  const filled = graph(['acme/web']);
  const blank = graph([]);

  it('says one state: draft, then not set up, then paused by the user, then paused for usage, then live', () => {
    expect(laneStatus({ draft: true, paused: true, graph: blank }, held)).toEqual({ state: 'draft', text: 'draft' });
    expect(laneStatus({ draft: false, paused: true, graph: blank }, held)).toEqual({ state: 'unset', text: 'not set up' });
    expect(laneStatus({ draft: false, paused: true, graph: filled }, held)).toEqual({ state: 'paused', text: 'paused' });
    expect(laneStatus({ draft: false, paused: false, graph: filled }, held)).toEqual({ state: 'usage', text: 'Paused for usage' });
    expect(laneStatus({ draft: false, paused: false, graph: filled }, null)).toEqual({ state: 'live', text: 'live' });
  });

  it('says a flow with blanks left is not set up, never live or held for usage', () => {
    for (const pause of [held, null]) expect(laneStatus({ draft: false, paused: false, graph: blank }, pause)).toEqual({ state: 'unset', text: 'not set up' });
  });

  it('says a clock flow is not set up until its zone is picked, its times on its own card either way', () => {
    const clock = source('clock', { cron: '0 9 * * 1-5', tz: 'Europe/London' });
    const into = (zoneId: string): IntakeGraph => ({ sources: [clock], nodes: [{ id: 'd', kind: 'outcome', outcome: 'huddle', name: 'Huddle', config: { zoneId } }] });
    expect(laneStatus({ draft: false, paused: false, graph: into('') }, null).text).toBe('not set up');
    expect(laneStatus({ draft: false, paused: false, graph: into('z') }, null).text).toBe('live');
    expect(sourceLine(clock)).toBe('Clock · Weekdays 09:00 · Europe/London');
  });

  it('says when a flow held for usage resumes', () => {
    expect(laneStatus({ draft: false, paused: false, graph: filled }, { resumesAt: new Date().toISOString() }).text).toMatch(/^Paused for usage, resumes at \d/);
  });
});
