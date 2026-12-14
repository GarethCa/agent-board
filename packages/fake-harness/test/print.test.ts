import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeTempDirs, runFake, tempDir } from './run-fake.ts';

afterAll(removeTempDirs);

const PRINT = ['-p', '--output-format', 'json', '--model', 'haiku'];

describe('fake claude -p --output-format json', () => {
  it('reads the whole prompt from stdin and prints its scripted answer and cost as one JSON result', async () => {
    const log = join(tempDir('print-log-'), 'log.json');
    const result = await runFake('claude', {
      scenario: 'output',
      args: [...PRINT, '--tools', '', '--no-session-persistence'],
      input: ['first line', 'second line'],
      env: { FAKE_HARNESS_PRINT_RESULT: 'no\nit is too big', FAKE_HARNESS_PRINT_COST: '0.004', FAKE_HARNESS_PRINT_LOG: log },
    });
    expect(result.code).toBe(0);
    const out = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(out).toMatchObject({ type: 'result', subtype: 'success', is_error: false, result: 'no\nit is too big', total_cost_usd: 0.004 });
    const seen = JSON.parse(readFileSync(log, 'utf8')) as { args: string[]; prompt: string };
    expect(seen.prompt).toBe('first line\nsecond line\n');
    expect(seen.args).toEqual([...PRINT, '--tools', '', '--no-session-persistence']);
  });

  it('ends as an error result, with the cost so far, when the answer costs more than --max-budget-usd', async () => {
    const result = await runFake('claude', {
      scenario: 'output',
      args: [...PRINT, '--max-budget-usd', '0.02', 'is it small?'],
      env: { FAKE_HARNESS_PRINT_COST: '0.05' },
    });
    expect(result.code).toBe(1);
    const out = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(out).toMatchObject({ subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 0.05 });
    expect(out.result).toBeUndefined();
  });

  it('keeps a transcript as Claude does, and none with --no-session-persistence', async () => {
    const projects = (home: string) => join(home, '.claude', 'projects');
    const kept = await runFake('claude', { scenario: 'output', args: [...PRINT, 'is it small?'] });
    expect(readdirSync(projects(kept.home))).toHaveLength(1);
    const none = await runFake('claude', { scenario: 'output', args: [...PRINT, '--no-session-persistence', 'is it small?'] });
    expect(none.code).toBe(0);
    expect(existsSync(projects(none.home))).toBe(false);
  });
});
