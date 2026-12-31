import { describe, expect, it } from 'vitest';
import type { Subagent } from '../src/protocol.ts';
import { markSender } from '../src/sender-marker.ts';
import { MAX_DOING_DETAIL } from '../src/subagent-doing.ts';
import {
  isWorkflows,
  recentSubagents,
  SUBAGENT_RETAIN_MS,
  subagentsAfterEnd,
  subagentsAfterExit,
  subagentsAfterHook,
  subagentsWithDetails,
  type SubagentsCut,
} from '../src/subagents.ts';

const hook = (hook_event_name: string, fields: Record<string, unknown> = {}) => ({ hook_event_name, ...fields });

const T0 = new Date('2026-10-09T10:00:00.000Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

const explorer: Subagent = {
  id: 'a1',
  type: 'Explore',
  state: 'running',
  startedAt: T0.toISOString(),
  endedAt: null,
  result: null,
};

/** Plays `events` from no subagents, one millisecond apart. */
function play(...events: Record<string, unknown>[]): readonly Subagent[] {
  return events.reduce<readonly Subagent[]>((subagents, payload, index) => subagentsAfterHook(subagents, payload, at(index)), []);
}

describe('subagents from Claude hooks (ADR-0004)', () => {
  it('adds a running subagent on SubagentStart', () => {
    expect(play(hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }))).toEqual([explorer]);
  });

  it('marks it done with its final message on SubagentStop, and keeps it so its tile can show it leave', () => {
    const subagents = play(
      hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }),
      hook('SubagentStop', { agent_id: 'a1', agent_type: 'Explore', last_assistant_message: 'Found it.' }),
    );
    expect(subagents).toEqual([{ ...explorer, state: 'done', endedAt: at(1).toISOString(), result: 'Found it.' }]);
  });

  it('moves a subagent with the hooks fired inside it, which carry its agent_id', () => {
    const start = hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' });
    const inside = (event: string, fields: Record<string, unknown> = {}) =>
      hook(event, { agent_id: 'a1', agent_type: 'Explore', ...fields });
    expect(play(start, inside('PostToolUse', { tool_name: 'Read' }))[0]!.state).toBe('thinking');
    expect(play(start, inside('PermissionRequest', { tool_name: 'Bash' }))[0]!.state).toBe('needs-permission');
    expect(play(start, inside('PermissionRequest'), inside('PreToolUse'))[0]!.state).toBe('running');
  });

  it("leaves subagents alone on the parent's own tool calls", () => {
    const start = play(hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }));
    expect(subagentsAfterHook(start, hook('PostToolUse', { tool_name: 'Read' }), at(5))).toBe(start);
    expect(subagentsAfterHook(start, hook('PostToolUse', { agent_id: 'other' }), at(5))).toBe(start);
  });

  it('tracks several at once, each by its own id', () => {
    const subagents = play(
      hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }),
      hook('SubagentStart', { agent_id: 'a2', agent_type: 'Plan' }),
      hook('PostToolUse', { agent_id: 'a2' }),
      hook('SubagentStop', { agent_id: 'a1' }),
    );
    expect(subagents.map(({ id, type, state, result }) => ({ id, type, state, result }))).toEqual([
      { id: 'a1', type: 'Explore', state: 'done', result: null },
      { id: 'a2', type: 'Plan', state: 'thinking', result: null },
    ]);
  });

  it('ignores a SubagentStart it already has, a SubagentStop for one it never saw, and a start without an id', () => {
    const start = play(hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }));
    expect(subagentsAfterHook(start, hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }), at(1))).toBe(start);
    expect(subagentsAfterHook(start, hook('SubagentStop', { agent_id: 'zz' }), at(1))).toBe(start);
    expect(play(hook('SubagentStart', { agent_type: 'Explore' }))).toEqual([]);
  });

  it('starts one that ended again on its SubagentStart, with what is known of it kept', () => {
    const known = { description: 'Map it', toolUseId: 't1', background: true };
    const live = subagentsWithDetails(play(hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' })), 'a1', known);
    const stop = hook('SubagentStop', { agent_id: 'a1', last_assistant_message: 'Found it.' });
    for (const ended of [subagentsAfterHook(live, stop, at(2)), subagentsAfterExit(live, 'done', at(2), { stopped: true }), subagentsAfterExit(live, 'failed', at(2))]) {
      const again = subagentsAfterHook(ended, hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }), at(5));
      expect(again).toEqual([{ ...explorer, ...known, startedAt: at(5).toISOString() }]);
      expect(subagentsAfterHook(again, stop, at(6))[0]).toMatchObject({ state: 'done', result: 'Found it.' });
    }
  });

  it('is moved by no hook of its work once it has ended, but still gets its final message', () => {
    const cut = subagentsAfterExit(play(hook('SubagentStart', { agent_id: 'a1' })), 'idle', at(2), { stopped: true, goesOn: ({ background }) => background === true });
    expect(subagentsAfterHook(cut, hook('PreToolUse', { agent_id: 'a1', tool_name: 'Bash' }), at(3))).toBe(cut);
    expect(subagentsAfterHook(cut, hook('SubagentStop', { agent_id: 'a1', last_assistant_message: 'Half' }), at(3))).toEqual([{ ...cut[0], result: 'Half' }]);
  });

  it('calls a subagent with no agent_type "agent"', () => {
    expect(play(hook('SubagentStart', { agent_id: 'a1' }))[0]!.type).toBe('agent');
  });

  it("leaves live subagents running when the parent's turn ends: background agents outlive it", () => {
    const subagents = play(
      hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }),
      hook('SubagentStart', { agent_id: 'a2', agent_type: 'Plan' }),
      hook('SubagentStop', { agent_id: 'a2' }),
      hook('Stop'),
    );
    expect(subagents.map((s) => s.state)).toEqual(['running', 'done']);
  });

  it("leaves them running when the parent's turn fails, but not when their own does", () => {
    const start = hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' });
    expect(play(start, hook('StopFailure', { error: 'rate_limit' }))[0]!.state).toBe('running');
    expect(play(start, hook('StopFailure', { error: 'rate_limit', agent_id: 'a1' }))[0]!.state).toBe('rate-limited');
  });

  describe('what one is doing', () => {
    const start = hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' });
    const calls = (event: string, toolUseId: string, tool: string, input: unknown = {}) =>
      hook(event, { agent_id: 'a1', tool_name: tool, tool_use_id: toolUseId, tool_input: input });
    const doing = (...events: Record<string, unknown>[]) => play(start, ...events)[0]!.doing;

    it.each([
      ['Read', { file_path: '/Users/dev/app/src/board.ts' }, 'board.ts'],
      ['NotebookEdit', { notebook_path: '/Users/dev/app/plot.ipynb' }, 'plot.ipynb'],
      ['Grep', { pattern: 'retain', path: '/Users/dev/app' }, 'retain'],
      ['WebSearch', { query: 'sqlite wal' }, 'sqlite wal'],
      ['WebFetch', { url: 'https://dev:pass@example.com/a?key=secret' }, 'example.com'],
      ['Bash', { command: 'cd app &&\n  pnpm \u001b[1mtest\u001b[0m' }, 'cd app && pnpm test'],
      ['Agent', { description: 'Map it', prompt: 'a long prompt' }, 'Map it'],
    ])('is the call its own PreToolUse tells of: %s', (tool, input, detail) => {
      expect(doing(calls('PreToolUse', 't1', tool, input))).toEqual({ tool, detail, toolUseId: 't1' });
    });

    it('has no detail when the input has none known, and is unknown without a tool', () => {
      expect(doing(calls('PreToolUse', 't1', 'mcp__notes__find', { text: 'private' }))).toEqual({ tool: 'mcp__notes__find', toolUseId: 't1' });
      expect(doing(calls('PreToolUse', 't1', 'Read', { file_path: 7 }))).toEqual({ tool: 'Read', toolUseId: 't1' });
      expect(doing(calls('PreToolUse', 't1', 'WebFetch', { url: 'not a page' }))).toEqual({ tool: 'WebFetch', toolUseId: 't1' });
      expect(doing(hook('PreToolUse', { agent_id: 'a1' }))).toBeUndefined();
    });

    it(`cuts a long detail to ${MAX_DOING_DETAIL} characters`, () => {
      const cut = doing(calls('PreToolUse', 't1', 'Bash', { command: 'x'.repeat(100_000) }))!.detail!;
      expect(cut).toHaveLength(MAX_DOING_DETAIL);
      expect(cut.endsWith('x…')).toBe(true);
      expect(doing(calls('PreToolUse', 't1', 'Bash', { command: 'x'.repeat(MAX_DOING_DETAIL) }))!.detail).toBe('x'.repeat(MAX_DOING_DETAIL));
    });

    it.each(['PostToolUse', 'PostToolUseFailure'])('is nothing after its %s, but goes on while another call ends', (ended) => {
      const [read, bash] = [calls('PreToolUse', 't1', 'Read'), calls('PreToolUse', 't2', 'Bash')];
      expect(doing(read, calls(ended, 't1', 'Read'))).toBeUndefined();
      expect(doing(read, bash, calls(ended, 't1', 'Read'))).toMatchObject({ tool: 'Bash' });
    });

    it('stays while its call asks for permission', () => {
      expect(doing(calls('PreToolUse', 't1', 'Bash'), calls('PermissionRequest', 't1', 'Bash'))).toMatchObject({ tool: 'Bash' });
    });

    it('is gone once it ends, however it does', () => {
      const busy = play(start, calls('PreToolUse', 't1', 'Bash'));
      expect(subagentsAfterHook(busy, hook('SubagentStop', { agent_id: 'a1' }), at(2))[0]).not.toHaveProperty('doing');
      expect(subagentsAfterExit(busy, 'done', at(2))[0]).not.toHaveProperty('doing');
      expect(subagentsAfterEnd(busy, () => true, 'failed', at(2))[0]).not.toHaveProperty('doing');
      expect(doing(calls('PreToolUse', 't1', 'Bash'), hook('StopFailure', { agent_id: 'a1', error: 'rate_limit' }))).toBeUndefined();
    });

    it("is never the parent's own call", () => {
      expect(doing(hook('PreToolUse', { tool_name: 'Read', tool_use_id: 't1' }))).toBeUndefined();
    });
  });

  describe('a failed one', () => {
    const live = play(
      hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }),
      hook('SubagentStart', { agent_id: 'a2', agent_type: 'Plan' }),
      hook('SubagentStart', { agent_id: 'a3', agent_type: 'Plan' }),
      hook('SubagentStart', { agent_id: 'a4', agent_type: 'Plan' }),
    );
    const ended = (id: string) => (subagent: Subagent) => subagent.id === id;
    const failed = subagentsAfterEnd(subagentsAfterEnd(subagentsAfterEnd(live, ended('a1'), 'failed', at(5)), ended('a2'), 'stopped', at(5)), ended('a3'), 'finished', at(5));
    const later = at(100 * SUBAGENT_RETAIN_MS);
    const after = (payload: Record<string, unknown>) => subagentsAfterHook(failed, payload, later).map((subagent) => subagent.id);

    describe('by its own StopFailure', () => {
      const start = hook('SubagentStart', { agent_id: 'a1' });
      const failure = hook('StopFailure', { agent_id: 'a1', error: 'server_error' });
      const stop = hook('SubagentStop', { agent_id: 'a1', last_assistant_message: 'x' });
      const says = hook('UserPromptSubmit', { prompt: 'Try again' });

      it('stays failed however it is then said to end', () => {
        const live = play(start, failure);
        expect(live[0]).toMatchObject({ state: 'failed', endedAt: null });
        const ends = [
          subagentsAfterHook(live, stop, at(3)),
          subagentsAfterEnd(live, ended('a1'), 'finished', at(3)),
          subagentsAfterEnd(live, ended('a1'), 'stopped', at(3)),
          subagentsAfterExit(live, 'done', at(3), { stopped: true }),
        ];
        for (const [one] of ends) {
          expect(one).toMatchObject({ state: 'failed', endedAt: at(3).toISOString() });
          expect(one).not.toHaveProperty('stopped');
        }
      });

      it("goes at the user's next message, its SubagentStop come or not", () => {
        expect(play(start, failure, says)).toEqual([]);
        expect(play(start, failure, stop, says)).toEqual([]);
        expect(play(start, failure, says, stop)).toEqual([]);
      });

      it('stays live at a rate limit', () => {
        const limited = play(start, hook('StopFailure', { agent_id: 'a1', error: 'rate_limit' }), says);
        expect(limited[0]).toMatchObject({ state: 'rate-limited', endedAt: null });
        expect(subagentsAfterHook(limited, stop, at(4))[0]).toMatchObject({ state: 'done' });
      });
    });

    it('outstays the finished and the stopped', () => {
      expect(recentSubagents(failed, later).map((subagent) => subagent.id)).toEqual(['a1', 'a4']);
      expect(after(hook('Stop'))).toEqual(['a1', 'a4']);
    });

    it("goes at the user's next message, which leaves the live and the just finished", () => {
      expect(after(hook('UserPromptSubmit', { prompt: 'Try again' }))).toEqual(['a4']);
      expect(subagentsAfterHook(failed, hook('UserPromptSubmit', { prompt: 'Try again' }), at(6)).map((subagent) => subagent.id)).toEqual(['a2', 'a3', 'a4']);
    });

    it.each([
      ["Claude's notice of a task's end", '<task-notification>\n<task-id>a1</task-id>\n</task-notification>'],
      ["the board's own words", '[agent-board] The pull request was merged.'],
      ["another agent's message", markSender('send', 'Reviewer', 'agent:1a2b', 'Done with it.')],
    ])('stays at %s', (_, prompt) => {
      expect(after(hook('UserPromptSubmit', { prompt }))).toEqual(['a1', 'a4']);
    });
  });

  it(`forgets a finished subagent ${SUBAGENT_RETAIN_MS} ms after it ended`, () => {
    const subagents = play(
      hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }),
      hook('SubagentStop', { agent_id: 'a1' }),
    );
    const late = hook('SubagentStart', { agent_id: 'a2', agent_type: 'Plan' });
    expect(subagentsAfterHook(subagents, late, at(SUBAGENT_RETAIN_MS)).map((s) => s.id)).toEqual(['a1', 'a2']);
    expect(subagentsAfterHook(subagents, late, at(1 + SUBAGENT_RETAIN_MS)).map((s) => s.id)).toEqual(['a2']);
  });
});

describe('subagents when their parent exits', () => {
  const live = play(
    hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }),
    hook('SubagentStart', { agent_id: 'a2', agent_type: 'Plan' }),
    hook('SubagentStop', { agent_id: 'a2', last_assistant_message: 'Plan ready.' }),
  );

  it('ends the live ones with the agent: done after a clean exit', () => {
    expect(subagentsAfterExit(live, 'done', at(10))).toEqual([
      { ...live[0], state: 'done', endedAt: at(10).toISOString() },
      live[1],
    ]);
  });

  it('topples the live ones when the agent failed', () => {
    expect(subagentsAfterExit(live, 'failed', at(10)).map((s) => s.state)).toEqual(['failed', 'done']);
  });

  it('says they were stopped when that is known, but not of one that failed or had finished', () => {
    expect(subagentsAfterExit(live, 'done', at(10), { stopped: true }).map((s) => s.stopped)).toEqual([true, undefined]);
    expect(subagentsAfterExit(live, 'failed', at(10), { stopped: true })[0]).not.toHaveProperty('stopped');
  });

  it("leaves those in the background running when only the agent's turn was cut", () => {
    const background = subagentsWithDetails(live, 'a1', { background: true });
    expect(subagentsAfterExit(background, 'idle', at(10), { stopped: true, goesOn: ({ background }) => background === true })).toBe(background);
    expect(subagentsAfterExit(live, 'idle', at(10), { stopped: true, goesOn: ({ background }) => background === true })[0]).toMatchObject({ state: 'done', stopped: true });
  });

  it('leaves those said to go on past the turn, not past the process', () => {
    const flow = play(hook('SubagentStart', { agent_id: 'a1', agent_type: 'workflow-subagent' }), hook('SubagentStart', { agent_id: 'a2', agent_type: 'Explore' }));
    const states = (cut: SubagentsCut) => subagentsAfterExit(flow, 'idle', at(10), { stopped: true, ...cut }).map(({ state }) => state);
    expect(states({ goesOn: isWorkflows })).toEqual(['running', 'done']);
    expect(states({})).toEqual(['done', 'done']);
  });

  it("is over at the agent's Stop when the agent is known to have waited for it", () => {
    const waitedFor = subagentsWithDetails(play(hook('SubagentStart', { agent_id: 'a1' })), 'a1', { background: false });
    expect(subagentsAfterHook(waitedFor, hook('Stop'), at(3))[0]).toMatchObject({ state: 'done', endedAt: at(3).toISOString() });
  });

  it('changes nothing with no subagents', () => {
    const none: Subagent[] = [];
    expect(subagentsAfterExit(none, 'done', at(10))).toBe(none);
  });
});

describe("how Claude's records say a subagent ended", () => {
  const live = play(hook('SubagentStart', { agent_id: 'a1' }), hook('SubagentStart', { agent_id: 'a2' }));
  const a1 = (subagent: Subagent) => subagent.id === 'a1';

  it('ends a live one, telling failed and stopped apart from finished', () => {
    const end = { endedAt: at(9).toISOString() };
    expect(subagentsAfterEnd(live, a1, 'finished', at(9))).toEqual([{ ...live[0], ...end, state: 'done' }, live[1]]);
    expect(subagentsAfterEnd(live, a1, 'failed', at(9))).toEqual([{ ...live[0], ...end, state: 'failed' }, live[1]]);
    expect(subagentsAfterEnd(live, a1, 'stopped', at(9))).toEqual([{ ...live[0], ...end, state: 'done', stopped: true }, live[1]]);
  });

  it('puts right one its SubagentStop called done, when it ended as it was; a failure stands', () => {
    const done = subagentsAfterHook(live, hook('SubagentStop', { agent_id: 'a1', last_assistant_message: 'x' }), at(3));
    expect(subagentsAfterEnd(done, a1, 'finished', at(9))).toBe(done);
    const failed = subagentsAfterEnd(done, a1, 'failed', at(9));
    expect(failed[0]).toEqual({ ...done[0], state: 'failed' });
    expect(subagentsAfterEnd(failed, a1, 'stopped', at(9))).toBe(failed);
  });
});

describe('subagents a client is told about', () => {
  const subagents = play(
    hook('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }),
    hook('SubagentStart', { agent_id: 'a2', agent_type: 'Plan' }),
    hook('SubagentStop', { agent_id: 'a2' }),
  );

  it(`are the live ones, and the ones that finished less than ${SUBAGENT_RETAIN_MS} ms ago, with no hook needed`, () => {
    expect(recentSubagents(subagents, at(1 + SUBAGENT_RETAIN_MS)).map((s) => s.id)).toEqual(['a1', 'a2']);
    expect(recentSubagents(subagents, at(2 + SUBAGENT_RETAIN_MS)).map((s) => s.id)).toEqual(['a1']);
  });

  it('are the same list when none has been forgotten', () => {
    expect(recentSubagents(subagents, at(3))).toBe(subagents);
  });
});
