import { describe, expect, it, vi } from 'vitest';
import { AGENT_STATES } from '@agent-board/daemon/protocol';
import { askInTerminal, commandInTerminal, composerBlock, wakesAtText } from './composer-block';

const live = { endedAt: null, state: 'idle', reviewOf: null } as const;

describe('composerBlock', () => {
  it('takes messages in every state of a live agent, working or waiting included', () => {
    // Every state but the two that block, so a new state has to be decided here.
    const sending = AGENT_STATES.filter((state) => state !== 'needs-permission' && state !== 'stopped-by-restart');
    expect(sending).toContain('handing-off');
    for (const state of sending) expect(composerBlock({ ...live, state })).toBeUndefined();
  });

  it('points at the terminal while a permission prompt waits', () => {
    expect(composerBlock({ ...live, state: 'needs-permission' })).toEqual({ reason: 'Waiting on a permission prompt', action: 'show-prompt' });
  });

  it('says a prompt held until it is answered waits in Needs you, as its terminal shows none, and offers to answer there', () => {
    const held = { id: 'p', toolName: 'Bash', toolInput: {}, subagent: null, requestedAt: '2026-10-11T10:00:00Z', heldUntil: '2026-10-12T10:00:00Z', asksInTerminal: false, untilAnswered: true as const, sessionGrant: null, dialog: null, plan: null, questions: null };
    const blockOf = (...permissions: (typeof held | (Omit<typeof held, 'heldUntil'> & { heldUntil: null }))[]) => composerBlock({ ...live, state: 'needs-permission', permissions });
    expect(blockOf(held)).toEqual({ reason: 'Waiting for your answer in Needs you', action: 'answer-in-terminal' });
    // Let go, it is asking in the terminal now.
    expect(blockOf({ ...held, heldUntil: null })).toEqual({ reason: 'Waiting on a permission prompt', action: 'show-prompt' });
    // A rate limit or a failure shows over the prompt as the agent's state, and the prompt waits all the same.
    for (const state of ['rate-limited', 'failed'] as const) expect(composerBlock({ ...live, state, permissions: [held] })?.action).toBe('answer-in-terminal');
  });

  it("points at the terminal while Claude's question dialog is up, so nothing typed lands in it", () => {
    const AT = '2026-10-11T10:00:00Z';
    const permissions = [{ id: 'q', toolName: 'AskUserQuestion', toolInput: {}, subagent: null, requestedAt: AT, heldUntil: null, asksInTerminal: true, sessionGrant: null, dialog: null, plan: null, questions: [{ question: 'Which cache?', header: 'Cache', options: [{ label: 'Redis', description: '' }, { label: 'In memory', description: '' }], multiSelect: false }] }];
    expect(composerBlock({ ...live, state: 'waiting', permissions })).toEqual({ reason: 'Its questions wait in its terminal', action: 'show-prompt' });
  });

  it('offers to wake an agent a restart stopped', () => {
    expect(composerBlock({ ...live, endedAt: '2026-10-11T10:00:00Z', state: 'stopped-by-restart' })).toEqual({
      reason: 'Stopped by a restart',
      action: 'wake',
    });
  });

  it('takes a message for a paused agent, which wakes with it', () => {
    expect(composerBlock({ ...live, endedAt: '2026-10-11T10:00:00Z', state: 'hibernated' })).toBeUndefined();
  });

  it('wakes an agent that is done or exited, by a message or by Wake', () => {
    expect(composerBlock({ ...live, endedAt: '2026-10-11T10:00:00Z', state: 'done' })).toEqual({ reason: 'Done. Wake carries on this conversation.', action: 'restart' });
    expect(composerBlock({ ...live, endedAt: '2026-10-11T10:00:00Z', state: 'failed' })).toEqual({ reason: 'Stopped on an error. A message, or Wake, starts it again here.', action: 'restart' });
  });

  it('offers a reviewer, whose round ended with it, and a harness running in its shell, no way to wake', () => {
    expect(composerBlock({ ...live, endedAt: '2026-10-11T10:00:00Z', state: 'done', reviewOf: 'impl-1' })).toEqual({ reason: 'The agent has ended' });
    expect(composerBlock({ ...live, endedAt: '2026-10-11T10:00:00Z', state: 'done', shellHarness: 'claude' })).toEqual({ reason: 'The agent has ended' });
  });
});

describe('askInTerminal', () => {
  const prompt = (id: string, untilAnswered?: true) => ({ id, toolName: 'Bash', toolInput: {}, subagent: null, requestedAt: '2026-10-11T10:00:00Z', heldUntil: '2026-10-12T10:00:00Z', asksInTerminal: false, untilAnswered, sessionGrant: null, dialog: null, plan: null, questions: null });
  const gone = new Error('That prompt is no longer held');

  it('lets go of every prompt only the board asks, and of no other', async () => {
    const release = vi.fn(() => Promise.resolve());
    await askInTerminal([prompt('a', true), prompt('b'), prompt('c', true)], release);
    expect(release.mock.calls).toEqual([['a'], ['c']]);
  });

  it('carries on past one that was just answered, and fails only when none was let go', async () => {
    const prompts = [prompt('a', true), prompt('b', true)];
    await expect(askInTerminal(prompts, (id) => (id === 'a' ? Promise.reject(gone) : Promise.resolve()))).resolves.toBeUndefined();
    await expect(askInTerminal(prompts, () => Promise.reject(gone))).rejects.toBe(gone);
  });
});

describe('commandInTerminal', () => {
  const agent = { ...live, sessionId: 'one', unsent: null, untypedPrompt: null, trustFolder: null };
  const show = () => {};

  it.each([
    ['typed', () => Promise.resolve({ typed: true }), undefined],
    ['refused', () => Promise.resolve({ typed: false, reason: 'it is not at its prompt' }), "/config wasn't typed: it is not at its prompt."],
    ['failing', () => Promise.reject(new Error("Error invoking remote method 'agent:typeCommand': Error: no such agent")), "/config wasn't typed: no such agent."],
  ])('shows the terminal once the command is typed at the prompt, and else says why not: %s', async (_how, answer, why) => {
    const typeCommand = vi.fn(answer);
    vi.stubGlobal('window', { agentBoard: { agents: { typeCommand } } });
    const shown = vi.fn();
    expect(await commandInTerminal(agent, false, shown)?.('/config')).toBe(why);
    expect(typeCommand.mock.calls).toEqual([['one', '/config']]);
    expect(shown).toHaveBeenCalledTimes(why === undefined ? 1 : 0);
    vi.unstubAllGlobals();
  });

  it('is held back while something is up over the prompt', () => {
    expect(commandInTerminal({ ...agent, state: 'needs-permission' }, false, show)).toBeUndefined();
  });

  it('is held back while files are attached', () => {
    expect(commandInTerminal(agent, true, show)).toBeUndefined();
  });

  it('is held back while it starts, and while a message waits unsent at its prompt', () => {
    expect(commandInTerminal(agent, false, show)).toBeDefined();
    for (const more of [{ state: 'starting' }, { unsent: 'Hand-off from impl' }, { untypedPrompt: 'Fix it' }, { trustFolder: '/work/shop' }] as const) {
      expect(commandInTerminal({ ...agent, ...more }, false, show)).toBeUndefined();
    }
  });

  it('is held back with no prompt to type at, or no terminal to show', () => {
    expect(commandInTerminal({ ...agent, state: 'hibernated' }, false, show)).toBeUndefined();
    expect(commandInTerminal({ ...agent, state: 'done', endedAt: '2026-10-11T10:00:00Z' }, false, show)).toBeUndefined();
    expect(commandInTerminal(agent, false, undefined)).toBeUndefined();
  });
});

describe('wakesAtText', () => {
  const clock = { clockId: 'c', cron: '30 22 * * *', prompt: 'Sweep', enabled: true, nextRunAt: '2026-10-11T22:30:00', lastRun: null, hibernates: false, startsFresh: false };

  it('says when its clock wakes it, and that a message wakes it now', () => {
    expect(wakesAtText({ state: 'scheduled', endedAt: null, schedule: clock })).toBe('Wakes at 22:30. A message wakes it now.');
  });

  it('says so of one its clock pauses between runs, or starts again once it has ended', () => {
    const paused = { ...live, state: 'hibernated' as const, endedAt: '2026-10-11T06:34:00', schedule: { ...clock, hibernates: true } };
    expect(wakesAtText(paused)).toBe('Wakes at 22:30. A message wakes it now.');
    const done = { ...live, state: 'done' as const, endedAt: '2026-10-11T06:34:00', schedule: clock };
    expect(composerBlock(done)).toEqual({ reason: 'Wakes at 22:30. A message wakes it now.', action: 'restart' });
  });

  it('says nothing once its clock is off', () => {
    expect(wakesAtText({ state: 'scheduled', endedAt: null, schedule: { ...clock, enabled: false } })).toBeUndefined();
    expect(wakesAtText({ state: 'idle', endedAt: null, schedule: clock })).toBeUndefined();
  });
});
