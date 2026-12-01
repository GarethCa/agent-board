import { describe, expect, it } from 'vitest';
import { BoardError } from '../src/board-ops.ts';
import { checkOwnSchedule, checkSchedule, checkTemplate } from '../src/clock-ops.ts';
import { checkPlace, noteLinesOf, noteSizeOf, pointOf, sizeOf } from '../src/layout-ops.ts';

/** What the check throws, as a CLI caller and as an MCP tool's caller read it. */
function wording(run: () => unknown): { cli: string; mcp: string } {
  try {
    run();
  } catch (error) {
    if (error instanceof BoardError) return { cli: BoardError.text(error, 'cli'), mcp: BoardError.text(error, 'mcp') };
    throw error;
  }
  throw new Error('did not throw');
}

describe('errors that name a flag on the CLI name the argument over MCP', () => {
  it('words BoardError.flagged for each face', () => {
    expect(wording(() => { throw BoardError.flagged('--result handoff goes with --handoff-to <agent>'); })).toEqual({
      cli: '--result handoff goes with --handoff-to <agent>',
      mcp: '`result` handoff goes with `handoff_to` <agent>',
    });
  });

  it('names size, lines, at, near and side', () => {
    expect(wording(() => noteSizeOf('1x1')).mcp).toMatch(/^`size` is at least/);
    expect(wording(() => noteSizeOf('1x1')).cli).toMatch(/^--size is at least/);
    expect(wording(() => sizeOf('big')).mcp).toBe('`size` is width,height, such as 720,480');
    expect(wording(() => noteLinesOf('x', false)).mcp).toMatch(/^`lines` is a whole number/);
    expect(wording(() => pointOf('here', '--at')).mcp).toBe('`at` is x,y, such as 40,120');
    expect(wording(() => checkPlace({ at: '1,1', near: 'a' })).mcp).toBe('give `at` or `near`, not both');
    expect(wording(() => checkPlace({ side: 'left' })).mcp).toBe('`side` is only with `near`');
  });

  it('names arrange\'s placements, and leaves refs that hold -- alone', () => {
    expect(BoardError.flagged('--once is for --place: x').mcp).toBe('`once` is for `placements`: x');
    expect(BoardError.flagged('item:ab--cd is a note, not --size').mcp).toBe('item:ab--cd is a note, not `size`');
  });

  it('names the clock arguments, and clock_add / clock_set where the CLI names a command', () => {
    const base = { cron: '0 9 * * *', prompt: 'hi' };
    expect(wording(() => checkSchedule({ ...base, to: 'a', fresh: true })).mcp).toBe('give `to` (an agent) to message one, or `fresh` to start one each run: a clock of your own is `clock_add`');
    expect(wording(() => checkSchedule({ ...base })).mcp).toContain('`clock_add`');
    expect(wording(() => checkSchedule({ ...base, to: 'a', after: 'idle' })).mcp).toContain('`clock_set`');
    expect(wording(() => checkSchedule({ ...base, fresh: true, result: 'handoff' })).mcp).toBe('`result` handoff goes with `handoff_to` <agent>');
    expect(wording(() => checkTemplate({ name: 'n', ...base, harness: 'claude' })).mcp).toBe('`harness` is only for `after` close: a fresh agent each run');
    expect(wording(() => checkOwnSchedule({ why: '' })).mcp).toBe('say why with `why`: the user sees it on the clock');
    expect(wording(() => checkSchedule({ ...base, to: 'a', zone: 'z' })).mcp).toBe('`zone` is only for `fresh`');
    expect(wording(() => checkSchedule({ ...base, fresh: true, harness: 'gpt' })).mcp).toMatch(/^`harness` must be /);
    expect(wording(() => checkTemplate({ name: 'n', from: 'c', ...base })).mcp).toMatch(/^give `from` /);
  });
});
