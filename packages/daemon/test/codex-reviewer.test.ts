import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reviewsItself } from '../src/codex-reviewer.ts';
import { tempDataDir } from './helpers.ts';

const line = (type: string, payload: Record<string, unknown>) => `${JSON.stringify({ timestamp: '2026-01-01T00:00:00Z', type, payload })}\n`;
const turn = (reviewer?: string) => line('turn_context', { turn_id: 't', approval_policy: 'on-request', ...(reviewer === undefined ? {} : { approvals_reviewer: reviewer }) });
const output = (text: string) => line('response_item', { type: 'custom_tool_call_output', output: text });

function rollout(...lines: string[]): string {
  const path = join(tempDataDir(), 'rollout.jsonl');
  writeFileSync(path, lines.join(''));
  return path;
}

describe('whether Codex has its own reviewer answer its prompts', () => {
  it('goes by the latest turn in the rollout, under either name of the reviewer', () => {
    expect(reviewsItself(rollout(turn('user'), turn('auto_review')))).toBe(true);
    expect(reviewsItself(rollout(turn('user'), turn('guardian_subagent'), output('ok')))).toBe(true);
    expect(reviewsItself(rollout(turn('auto_review'), turn('user')))).toBe(false);
  });

  it('finds that turn however much the turn has written since, characters of several bytes included', () => {
    const path = rollout(turn('user'), turn('auto_review'));
    for (let i = 0; i < 40; i++) appendFileSync(path, output('é—'.repeat(10_000)));
    expect(reviewsItself(path)).toBe(true);
  });

  it('reads a line that runs over many chunks, whether it is the turn itself or comes after it', () => {
    const long = 'é—'.repeat(300_000);
    expect(reviewsItself(rollout(turn('user'), turn('auto_review'), output(long)))).toBe(true);
    const longTurn = line('turn_context', { approvals_reviewer: 'auto_review', user_instructions: long });
    expect(reviewsItself(rollout(turn('user'), longTurn, output(long), output('ok')))).toBe(true);
    expect(reviewsItself(rollout(longTurn))).toBe(true);
  });

  it('is not taken in by a turn quoted in what a tool printed', () => {
    expect(reviewsItself(rollout(turn('user'), output(turn('auto_review'))))).toBe(false);
  });

  it('is undefined where nothing says: no turn, a turn that names no reviewer, a broken line, no file, no regular file', () => {
    expect(reviewsItself(rollout(output('ok')))).toBeUndefined();
    expect(reviewsItself(rollout(turn()))).toBeUndefined();
    expect(reviewsItself(rollout('{"type":"turn_context","payl\n'))).toBeUndefined();
    expect(reviewsItself(rollout())).toBeUndefined();
    expect(reviewsItself(join(tempDataDir(), 'none.jsonl'))).toBeUndefined();
    expect(reviewsItself(tempDataDir())).toBeUndefined();
  });
});
