// Codex's plan usage, read from the `token_count` lines of a rollout.
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createCodexUsageWatch, readCodexRollout, type CodexRolloutReading } from '../src/codex-usage.ts';
import { createFakeClock } from './fake-clock.ts';
import { tempDataDir } from './helpers.ts';

const NOW = Date.parse('2026-10-28T10:00:00Z');
const RESETS = Date.parse('2026-10-28T12:00:00Z') / 1000;
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

const event = (seconds: number, payload: unknown) => JSON.stringify({ timestamp: ago(seconds), type: 'event_msg', payload });
const item = (seconds: number, payload: unknown) => JSON.stringify({ timestamp: ago(seconds), type: 'response_item', payload });
const window = (used: number, minutes = 300, resetsAt: number | null = RESETS) => ({ used_percent: used, window_minutes: minutes, resets_at: resetsAt });
const limits = (used: number, more: object = {}) => ({ limit_id: 'codex', primary: window(used), secondary: null, rate_limit_reached_type: null, ...more });
const count = (seconds: number, rateLimits: unknown) => event(seconds, { type: 'token_count', info: null, rate_limits: rateLimits });

const PROMPT = { type: 'message', role: 'user', content: [] };
const REPLY = { type: 'message', role: 'assistant', content: [] };
const CALL = { type: 'custom_tool_call', call_id: 'c', name: 'exec' };
const RESULT = { type: 'custom_tool_call_output', call_id: 'c', output: [] };
const REACHED = { rate_limit_reached_type: 'rate_limit_reached' };

const usage = (lines: string[]) => readCodexRollout(lines, { now: NOW }).usage;
const limit = (lines: string[], since?: number) => readCodexRollout(lines, { now: NOW, since }).limit;

describe("a Codex rollout's plan usage", () => {
  it('is the newest line that has any, as old as that line says', () => {
    expect(usage([count(90, limits(10)), count(30, limits(12, { secondary: window(40, 10080) })), item(20, REPLY)])).toEqual({
      windows: [
        { minutes: 300, used: 12, resetsAt: RESETS },
        { minutes: 10080, used: 40, resetsAt: RESETS },
      ],
      readAt: NOW - 30_000,
    });
  });

  it('keeps the one 30-day window a plan with no other has', () => {
    expect(usage([count(1, limits(0, { primary: window(1, 43200) }))])?.windows).toEqual([{ minutes: 43200, used: 1, resetsAt: RESETS }]);
  });

  it('takes a reset further ahead than its window is long, from when the line was written, as not given', () => {
    const resets = (ahead: number) => usage([count(600, limits(100, { primary: window(100, 300, NOW / 1000 - 600 + ahead) }))])?.windows[0]?.resetsAt;
    expect(resets(6 * 3600)).toBe(NOW / 1000 - 600 + 6 * 3600);
    expect(resets(6 * 3600 + 1)).toBeNull();
  });

  it('falls back to the last good line, at its own age, when newer ones are malformed or say nothing', () => {
    const good = count(600, limits(33));
    const bad = [
      '{"timestamp":"2026-10-28T09:59:00Z","type":"event_msg","payload":{"type":"token_cou',
      'null',
      '[]',
      count(5, null),
      count(5, 'full'),
      count(5, limits(0, { primary: null })),
      count(5, limits(0, { primary: { used_percent: 'lots', window_minutes: 300 } })),
      count(5, limits(0, { primary: { window_minutes: 300, resets_at: RESETS } })),
      count(5, limits(0, { primary: { used_percent: -1, window_minutes: 300 } })),
      count(5, limits(0, { primary: { used_percent: 4, window_minutes: null } })),
      JSON.stringify({ timestamp: 'yesterday', type: 'event_msg', payload: { type: 'token_count', rate_limits: limits(0) } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: limits(0) } }),
      event(5, { type: 'token_count', info: null }),
    ];
    for (const line of bad) expect(usage([good, line]), line).toMatchObject({ windows: [{ used: 33 }], readAt: NOW - 600_000 });
    expect(usage(bad)).toBeUndefined();
    expect(usage([])).toBeUndefined();
  });

  it('is none written before the clock was set back: not one still to come, nor any above it', () => {
    const before = [count(600, limits(33)), count(-3600, limits(40, REACHED))];
    expect(readCodexRollout(before, { now: NOW })).toEqual({});
    expect(usage([...before, count(5, limits(41))])).toMatchObject({ windows: [{ used: 41 }], readAt: NOW - 5000 });
    // A clock a little behind the one that wrote the line is not one set back.
    expect(usage([count(600, limits(33)), count(-60, limits(40))])).toMatchObject({ windows: [{ used: 40 }], readAt: NOW });
  });

  it("leaves out another model's own limit, which is not the plan's", () => {
    expect(usage([count(60, limits(20)), count(5, limits(90, { limit_id: 'codex_other' }))])?.windows).toMatchObject([{ used: 20 }]);
  });
});

describe('the limit a Codex rollout says was reached', () => {
  const COMPLETE = { type: 'task_complete', turn_id: 't', last_agent_message: null };
  const until = RESETS * 1000;

  it("is reached with the turn still on after a tool's result, where Codex writes the usage of the reply that called it", () => {
    expect(limit([item(9, PROMPT), item(8, CALL), item(7, RESULT), count(5, limits(100, REACHED))])).toEqual({ turnOver: false, onCredits: false, until });
    expect(limit([item(9, PROMPT), item(8, CALL), count(5, limits(100, REACHED))])).toMatchObject({ turnOver: false });
    expect(limit([item(9, PROMPT), count(5, limits(100, REACHED))])).toMatchObject({ turnOver: false });
  });

  it.each(['error', 'turn_aborted'])('ended the turn once the rollout has its %s entry', (type) => {
    expect(limit([item(9, PROMPT), count(5, limits(100, REACHED)), event(4, { type })])).toMatchObject({ turnOver: true });
  });

  it('ended the turn once the rollout says that turn is complete', () => {
    expect(limit([item(9, PROMPT), count(5, limits(100, REACHED)), event(4, COMPLETE)])).toEqual({ turnOver: true, onCredits: false, until });
    expect(limit([item(9, PROMPT), item(8, CALL), item(7, RESULT), count(5, limits(100, REACHED)), event(4, COMPLETE)])).toMatchObject({ turnOver: true });
    expect(limit([event(9, COMPLETE), item(8, PROMPT), count(5, limits(100, REACHED))])).toMatchObject({ turnOver: false });
  });

  it('says when credits pay for what comes after it', () => {
    const credits = (value: object) => limit([count(5, limits(100, { ...REACHED, credits: value }))]);
    expect(credits({ has_credits: true, unlimited: false, balance: '12' })).toMatchObject({ onCredits: true });
    expect(credits({ has_credits: false, unlimited: true, balance: null })).toMatchObject({ onCredits: true });
    expect(credits({ has_credits: false, unlimited: false, balance: null })).toMatchObject({ onCredits: false });
  });

  it('is unknown with no usage line, or once the turn went on, another began or a prompt came', () => {
    const reached = [item(9, PROMPT), count(5, limits(100, REACHED))];
    expect(limit([])).toBeUndefined();
    expect(limit([item(9, PROMPT)])).toBeUndefined();
    expect(limit([...reached, item(3, CALL)])).toBeUndefined();
    expect(limit([...reached, item(3, REPLY), event(2, COMPLETE)])).toBeUndefined();
    expect(limit([...reached, event(3, { type: 'task_started', turn_id: 't' })])).toBeUndefined();
    expect(limit(reached, NOW - 2000)).toBeUndefined();
    expect(limit(reached, NOW - 8000)).toMatchObject({ turnOver: false });
  });

  it('is none when the newest usage names none, the window it filled has reset, or it says no reset', () => {
    const past = NOW / 1000 - 60;
    expect(limit([item(9, PROMPT), count(5, limits(99))])).toBe('none');
    expect(limit([count(5, limits(100, REACHED)), count(3, limits(1))])).toBe('none');
    expect(limit([item(90, PROMPT), count(80, limits(100, { ...REACHED, primary: window(100, 300, past) }))])).toBe('none');
    expect(limit([count(5, limits(100, { ...REACHED, primary: window(100, 300, null) }))])).toBe('none');
  });

  it('lasts until the last of the windows it filled resets', () => {
    const week = window(100, 10080, RESETS + 3600);
    expect(limit([count(5, limits(100, { ...REACHED, secondary: week }))])).toMatchObject({ until: until + 3_600_000 });
    expect(limit([count(5, limits(100, { ...REACHED, secondary: window(40, 10080, RESETS + 3600) }))])).toMatchObject({ until });
  });
});

describe('the watch on Codex agents\' rollouts', () => {
  const watching = (lines: string[]) => {
    const path = join(tempDataDir(), 'rollout.jsonl');
    writeFileSync(path, lines.map((line) => `${line}\n`).join(''));
    const clock = createFakeClock(new Date(NOW));
    const read = vi.fn<(sessionId: string, reading: CodexRolloutReading) => void>();
    const watch = createCodexUsageWatch({ clock, rollout: () => path, read });
    onTestFinished(() => watch.close());
    const write = (...more: string[]) => appendFileSync(path, more.map((line) => `${line}\n`).join(''));
    return { clock, write, watch, limits: () => read.mock.calls.map(([, reading]) => reading.limit) };
  };

  it('reads a rollout that says a limit was reached again when that limit resets, though it has not grown', async () => {
    const { clock, watch, limits: seen } = watching([count(5, limits(100, REACHED))]);
    watch.onHook('a', 'Stop');
    await vi.waitFor(() => expect(seen()).toEqual([{ turnOver: false, onCredits: false, until: RESETS * 1000 }]));

    clock.advance(2 * 3_600_000 - 1);
    expect(clock.pending()).toBe(1);
    clock.advance(1);
    await vi.waitFor(() => expect(seen().at(-1)).toBe('none'));
    expect(clock.pending()).toBe(0);
  });

  it('waits out a limit that resets in weeks, longer than a timer can run', async () => {
    const weeks = RESETS + 29 * 86_400;
    const { clock, watch, limits: seen } = watching([count(5, limits(0, { ...REACHED, primary: window(100, 43200, weeks) }))]);
    const setTimer = vi.spyOn(clock, 'setTimer');
    watch.onHook('a', 'Stop');
    await vi.waitFor(() => expect(seen()).toHaveLength(1));
    expect(setTimer.mock.calls[0]![1]).toBeLessThan(2 ** 31);

    clock.advance(86_400_000);
    await vi.waitFor(() => expect(seen()).toHaveLength(2));
    expect(seen()[1]).toMatchObject({ until: weeks * 1000 });
  });

  it("says a limit is over at its reset, though the rollout's later lines no longer say", async () => {
    const daysOff = RESETS + 6 * 86_400;
    const { clock, write, watch, limits: seen } = watching([count(5, limits(0, { ...REACHED, primary: window(100, 10080, daysOff) }))]);
    watch.onHook('a', 'Stop');
    await vi.waitFor(() => expect(seen()).toHaveLength(1));
    write(event(3, { type: 'task_started' }), event(2, { type: 'task_complete' }));
    watch.onHook('a', 'Stop');
    await vi.waitFor(() => expect(seen()).toHaveLength(2));

    // Read again each day of the wait, and still waiting.
    for (let day = 1; day <= 6; day += 1) {
      clock.advance(86_400_000);
      await vi.waitFor(() => expect(seen()).toHaveLength(2 + day));
      expect(seen().at(-1)).toBeUndefined();
    }
    clock.advance(2 * 3_600_000);
    await vi.waitFor(() => expect(seen().at(-1)).toBe('none'));
    expect(clock.pending()).toBe(0);
  });

  it.each(['SessionStart', 'UserPromptSubmit'])("takes a limit from before a %s as an earlier turn's", async (hook) => {
    const { watch, limits: seen } = watching([count(5, limits(100, REACHED)), event(4, { type: 'task_complete' })]);
    watch.onHook('a', hook);
    await vi.waitFor(() => expect(seen()).toEqual([undefined]));
  });

  it('reads nothing more at the reset of an agent that ended', async () => {
    const { clock, watch, limits: seen } = watching([count(5, limits(100, REACHED))]);
    watch.onHook('a', 'Stop');
    await vi.waitFor(() => expect(seen()).toHaveLength(1));
    watch.forget('a');
    expect(clock.pending()).toBe(0);
  });
});
