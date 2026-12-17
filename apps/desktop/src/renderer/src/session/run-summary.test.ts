import { describe, expect, test } from 'vitest';
import type { SubagentMessage, ToolCall } from './chat';
import { doing, runParts, runSummary } from './run-summary';

let ids = 0;
function call(name: string, input: unknown = {}, result: ToolCall['result'] | null = { output: 'ok', isError: false }): ToolCall {
  return { kind: 'call', id: `c${ids++}`, name, input, ...(result === null ? {} : { result }) };
}

describe('a run of tool calls as one line', () => {
  test('says what was done, kind by kind in the order each first came', () => {
    const run = [call('Read', { file_path: '/a' }), call('Grep'), call('Read', { file_path: '/b' }), call('Bash')];
    expect(runSummary(run)).toMatchObject({ sentence: 'Read 2 files, searched once, ran 1 command', short: '4 calls: 2 read, 1 search, 1 run' });
  });

  test('counts a file once however often it was read or edited', () => {
    const run = [call('Edit', { file_path: '/a' }), call('Edit', { file_path: '/a' }), call('MultiEdit', { file_path: '/b' })];
    expect(runSummary(run).sentence).toBe('Edited 2 files');
    expect(runSummary(run).short).toBe('3 calls: 3 edit');
  });

  test('names one call in the singular', () => {
    expect(runSummary([call('Bash')])).toMatchObject({ sentence: 'Ran 1 command', short: '1 call: 1 run' });
  });

  test('has words for every kind of call', () => {
    const run = [call('Write', { file_path: '/a' }), call('WebFetch'), call('WebSearch'), call('Task'), call('mcp__linear__get_issue'), call('Skill'), call('ExitPlanMode'), call('AskUserQuestion')];
    expect(runSummary(run).sentence).toBe('Wrote 1 file, looked on the web twice, started 1 agent, used 2 tools, wrote 1 plan, asked 1 question');
  });

  test('took from its first call starting to its last result', () => {
    const at = (second: number): string => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
    const run: ToolCall[] = [
      { ...call('Read'), at: at(0), result: { output: '', isError: false, at: at(9) } },
      { ...call('Bash'), at: at(1), result: { output: '', isError: false, at: at(4) } },
    ];
    expect(runSummary(run).ms).toBe(9000);
    expect(runSummary([call('Read')]).ms).toBeUndefined();
  });
});

describe('what of a run is drawn by itself', () => {
  const message: SubagentMessage = { kind: 'subagent-message', key: 'm1', from: 'main', to: 'helper', text: 'hi' };

  test('calls fold together, with the messages between agents among them', () => {
    const run = [call('Read'), message, call('Bash')];
    expect(runParts(run)).toEqual([{ kind: 'fold', key: `run ${(run[0] as ToolCall).id}`, rows: run }]);
  });

  test('one call is drawn as itself', () => {
    const only = call('Read');
    expect(runParts([only])).toEqual([{ kind: 'alone', key: only.id, row: only }]);
    expect(runParts([])).toEqual([]);
  });

  test('a plan and a question are never folded away', () => {
    const run = [call('Read'), call('Grep'), call('ExitPlanMode'), call('Bash'), call('AskUserQuestion'), call('Read'), call('Read')];
    expect(runParts(run).map((part) => (part.kind === 'fold' ? part.rows.length : (part.row as ToolCall).name))).toEqual([2, 'ExitPlanMode', 'Bash', 'AskUserQuestion', 2]);
  });
});

describe('a call still going', () => {
  test('says what it is doing and to what', () => {
    expect(doing(call('Bash', { command: 'pnpm test' }, null))).toEqual({ verb: 'Running', target: 'pnpm test' });
    expect(doing(call('mcp__linear__get_issue', { id: 'ACME-12' }, null))).toEqual({ verb: 'Using', target: 'linear get_issue ACME-12' });
  });

  test('names the tool when there is nothing else to say', () => {
    expect(doing(call('Bash', {}, null))).toEqual({ verb: 'Using', target: 'Bash' });
    expect(doing(call('Skill', {}, null))).toEqual({ verb: 'Using', target: 'Skill' });
  });
});
