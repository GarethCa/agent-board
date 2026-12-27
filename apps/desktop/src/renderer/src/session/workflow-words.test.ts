import { describe, expect, test } from 'vitest';
import type { WorkflowPhase } from '@agent-board/daemon/protocol';
import type { Workflow } from './shells';
import { callWords, doneCount, phaseNow, phaseWords, workflowTotal } from './workflow-words';

const phase = (title: string, running: number, done: number, unfinished = 0): WorkflowPhase => ({ title, running, done, unfinished });
const said = (phases: WorkflowPhase[], state: Workflow['state']) => phaseWords(phases, state).map(({ title, mark, words }) => [title, mark, words]);
const workflow = (over: Partial<Workflow>): Workflow => ({ kind: 'workflow', id: 'w', toolUseId: 'w', name: 'review-checkout', state: 'finished', inChat: true, recent: true, rerun: false, ...over });

describe('how many agents are done', () => {
  const done = { label: 'a', done: true, startedAt: null, call: null };

  test('is what the phases count, where the list has only the latest', () => {
    expect(doneCount([phase('Find', 0, 600), phase('Check', 2, 100)], [done, { ...done, done: false }])).toBe(700);
  });

  test('is what the list has, for agents in no phase', () => {
    expect(doneCount([], [done, done, { ...done, done: false }])).toBe(2);
  });
});

describe("a workflow's phases", () => {
  const under = [phase('Find', 0, 5), phase('Check', 3, 2), phase('Write up', 0, 0)];

  test('while it runs, say how many agents run and are done, and never how many there will be', () => {
    expect(said(under, 'running')).toEqual([
      ['Find', 'done', '5 done'],
      ['Check', 'now', '3 running, 2 done'],
      ['Write up', undefined, 'planned'],
    ]);
    expect(said([phase('Find', 4, 0)], 'running')).toEqual([['Find', 'now', '4 running']]);
  });

  test('the last one reached is still under way between two agents: only a later one says it is over', () => {
    expect(said([phase('Find', 0, 5), phase('Check', 0, 2), phase('Write up', 0, 0)], 'running')).toEqual([
      ['Find', 'done', '5 done'],
      ['Check', 'now', '2 done'],
      ['Write up', undefined, 'planned'],
    ]);
  });

  test('one the script skipped is still only planned while it runs', () => {
    expect(said([phase('Find', 0, 0), phase('Check', 1, 0)], 'running')[0]).toEqual(['Find', undefined, 'planned']);
  });

  test('once it has ended, count the agents each ran, and say which never ran', () => {
    expect(said([phase('Find', 0, 5), phase('Check', 0, 5), phase('Write up', 0, 1)], 'finished')).toEqual([
      ['Find', 'done', '5'],
      ['Check', 'done', '5'],
      ['Write up', 'done', '1'],
    ]);
    // An agent that gave no result ran all the same: how many failed is in the total.
    expect(said([phase('Find', 0, 4, 1), phase('Write up', 0, 0)], 'failed')).toEqual([
      ['Find', 'done', '5'],
      ['Write up', undefined, 'never ran'],
    ]);
  });

  test('of a stopped one, say how many agents were cut off', () => {
    expect(said(under, 'stopped')).toEqual([
      ['Find', 'done', '5'],
      ['Check', 'cut', '2 done, 3 cut off'],
      ['Write up', undefined, 'never ran'],
    ]);
    expect(said([phase('Find', 0, 0, 3)], 'stopped')).toEqual([['Find', 'cut', '3 cut off']]);
    // Read a moment before the daemon took in the end.
    expect(said([phase('Find', 3, 0)], 'stopped')).toEqual([['Find', 'cut', '3 cut off']]);
  });

  test('the bar has the one under way, the last of several, and none before any agent starts', () => {
    expect(phaseNow({ status: 'ok', phases: under, agents: [] })).toBe('Check');
    expect(phaseNow({ status: 'ok', phases: [phase('Find', 1, 0), phase('Check', 1, 0)], agents: [] })).toBe('Check');
    expect(phaseNow({ status: 'ok', phases: [phase('Find', 0, 0)], agents: [] })).toBeUndefined();
    expect(phaseNow({ status: 'unreadable' })).toBeUndefined();
    expect(phaseNow(undefined)).toBeUndefined();
  });
});

describe("an ended workflow's total", () => {
  test("has the counts Claude's notice gave, and no time where the row says it", () => {
    expect(workflowTotal(workflow({ agents: 11, tokens: 1_240_000, ms: 580_000 }))).toEqual({ agents: '11 agents', rest: ['1.2M tokens'] });
    expect(workflowTotal(workflow({ state: 'failed', agents: 10, failed: 2, tokens: 910_000, ms: 372_000 }))).toEqual({
      agents: '10 agents',
      failed: '2 failed',
      rest: ['6m 12s', '910k tokens'],
    });
  });

  test('says some failed of a finished one too, and nothing of none', () => {
    expect(workflowTotal(workflow({ agents: 1, failed: 1 }))).toEqual({ agents: '1 agent', failed: '1 failed', rest: [] });
    expect(workflowTotal(workflow({ agents: 4, failed: 0 }))).toEqual({ agents: '4 agents', rest: [] });
  });

  test('is nothing while it runs, once stopped, or with no count given', () => {
    expect(workflowTotal(workflow({ state: 'running' }))).toBeUndefined();
    expect(workflowTotal(workflow({ state: 'stopped', agents: 7, tokens: 5 }))).toBeUndefined();
    expect(workflowTotal(workflow({}))).toBeUndefined();
  });

  test('shortens tokens to what can be read at a glance', () => {
    const tokens = (count: number) => workflowTotal(workflow({ tokens: count }))?.rest;
    expect([950, 1_000, 48_600, 999_600, 12_000_000].map((count) => tokens(count)?.[0])).toEqual(['950 tokens', '1k tokens', '49k tokens', '1M tokens', '12M tokens']);
  });
});

test("an agent's latest call reads as the chat's own line of it", () => {
  expect(callWords({ name: 'Grep', input: { pattern: 'applyDiscount' } })).toBe('Grep applyDiscount');
  expect(callWords(null)).toBe('');
});
