import { describe, expect, it } from 'vitest';
import type { Agent } from './protocol.ts';
import { NO_PROCESS_LIST, unfinishedWhy, type PromptNow } from './remove-unasked.ts';

const agent = (patch: Partial<Agent> = {}): Agent =>
  ({
    name: 'impl',
    harness: 'claude',
    state: 'idle',
    endedAt: null,
    permissions: [],
    ask: null,
    removeAsk: null,
    plan: null,
    hibernated: null,
    master: false,
    schedule: null,
    commands: [],
    shells: [],
    workflows: [],
    ...patch,
  }) as Agent;

/** At its prompt, its turn over, the user typing nothing. */
const resting: PromptNow = { userTyping: false, waitsAtPrompt: true, commandsUnknown: false };
/** `waiting` with something up over its prompt: a dialog, a question, a failed turn. */
const overPrompt: PromptNow = { userTyping: false, waitsAtPrompt: false, commandsUnknown: false };

const ask = { id: 'q1', question: 'Which cache?', options: [], freeText: true } as unknown as Agent['ask'];
const permission = { id: 'p', tool: 'Bash', input: {}, at: '' } as unknown as Agent['permissions'][number];
const schedule = { enabled: true } as unknown as Agent['schedule'];
const ended = '2026-11-29T10:00:00Z';

describe('whether an agent is finished, for a remove that asks no one', () => {
  it('counts a live agent at rest at its prompt as finished: idle, done, or waiting there with its turn over', () => {
    for (const state of ['idle', 'waiting', 'done'] as const) expect(unfinishedWhy(agent({ state }), resting)).toBeUndefined();
    expect(unfinishedWhy(agent({ state: 'idle' }), overPrompt)).toBeUndefined();
  });

  it('holds back one waiting with something up over its prompt: a dialog, a question of its own, a failed turn', () => {
    expect(unfinishedWhy(agent({ state: 'waiting' }), overPrompt)).toBe('it is waiting on the user');
  });

  it('counts an ended agent as finished, but not one ended to carry on later', () => {
    expect(unfinishedWhy(agent({ endedAt: ended, state: 'done' }), resting)).toBeUndefined();
    expect(unfinishedWhy(agent({ endedAt: ended, state: 'hibernated' }), resting)).toBe('it is paused, to carry on once woken');
    expect(unfinishedWhy(agent({ endedAt: ended, state: 'stopped-by-restart' }), resting)).toBe('it was stopped by a restart, to carry on once started again');
  });

  it('holds back one a restart cut off mid-turn, though it is back at its prompt', () => {
    expect(unfinishedWhy(agent({ cutOffMidTurn: true }), resting)).toBe('a restart cut off its turn, which waits for the user to carry on');
  });

  it('holds back one with a schedule, whatever state it shows', () => {
    expect(unfinishedWhy(agent({ schedule }), resting)).toBe('it has a schedule to run again');
    expect(unfinishedWhy(agent({ schedule, endedAt: ended, state: 'stopped-by-restart' }), resting)).toBe('it has a schedule to run again');
    expect(unfinishedWhy(agent({ schedule: { enabled: false } as unknown as Agent['schedule'] }), resting)).toBeUndefined();
  });

  it('says why a live agent is not finished', () => {
    expect(unfinishedWhy(agent({ state: 'running' }), resting)).toBe('it is running a turn');
    expect(unfinishedWhy(agent({ state: 'thinking' }), resting)).toBe('it is running a turn');
    expect(unfinishedWhy(agent({ state: 'starting' }), resting)).toBe('it is running a turn');
    expect(unfinishedWhy(agent({ state: 'handing-off' }), resting)).toBe('it is running a turn');
    expect(unfinishedWhy(agent({ state: 'on-command' }), resting)).toBe('a command it left running still runs');
    const commands = [{ command: 'pnpm dev', startedAt: ended }];
    expect(unfinishedWhy(agent({ state: 'idle', commands }), resting)).toBe('a command it left running still runs');
    const workflows = [{ toolUseId: 't1', name: 'review', startedAt: ended }];
    expect(unfinishedWhy(agent({ state: 'on-command', workflows }), resting)).toBe('a workflow it launched still runs');
    expect(unfinishedWhy(agent({ state: 'failed', workflows }), resting)).toBe('a workflow it launched still runs');
    expect(unfinishedWhy(agent({ state: 'running', workflows }), resting)).toBe('a workflow it launched still runs');
    expect(unfinishedWhy(agent({ state: 'rate-limited' }), resting)).toBe('it is waiting out its usage limit');
    expect(unfinishedWhy(agent({ state: 'needs-permission' }), resting)).toBe('it is waiting on the user');
    expect(unfinishedWhy(agent({ permissions: [permission] }), resting)).toBe('it is waiting on the user');
    expect(unfinishedWhy(agent({ state: 'waiting', ask }), resting)).toBe('it is waiting on the user');
    expect(unfinishedWhy(agent({ state: 'failed' }), resting)).toBe('it stopped on a problem');
    expect(unfinishedWhy(agent({ state: 'scheduled' }), resting)).toBe('it has a schedule to run again');
  });

  it('holds back an idle agent the user is typing to', () => {
    expect(unfinishedWhy(agent(), { ...resting, userTyping: true })).toBe('the user is typing at its prompt');
  });

  it('holds back an agent at its prompt whose commands could not be looked for, but not one that has ended', () => {
    expect(unfinishedWhy(agent(), { ...resting, commandsUnknown: 'unread' })).toContain("the list of running processes couldn't be read");
    const unlisted = unfinishedWhy(agent(), { ...resting, commandsUnknown: 'no-list' });
    expect(unlisted).toBe(NO_PROCESS_LIST);
    expect(unlisted).not.toContain('try again');
    expect(unfinishedWhy(agent({ endedAt: ended, state: 'done' }), { ...resting, commandsUnknown: 'no-list' })).toBeUndefined();
  });

  it('never counts the Captain as finished', () => {
    expect(unfinishedWhy(agent({ master: true }), resting)).toBe('it is the Captain');
  });
});
