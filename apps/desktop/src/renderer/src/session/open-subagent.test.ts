import { describe, expect, test } from 'vitest';
import type { Agent, PermissionPrompt } from '@agent-board/daemon/protocol';
import { liveState, type LiveFacts } from './chat-live';
import { askOf, openSubagent, subagentOpen, withoutAsksOf } from './open-subagent';

const prompt = (id: string, subagent: string | null) => ({ id, toolName: 'Bash', toolInput: { command: 'ls' }, subagent: subagent === null ? null : { id: subagent, type: 'Explore' }, questions: null, plan: null }) as unknown as PermissionPrompt;
const asking = (...permissions: PermissionPrompt[]) => ({ state: 'needs-permission', endedAt: null, permissions, ask: null, plan: null, compactingSince: null, notice: null }) as unknown as LiveFacts & Agent;

describe('which subagent has its box open', () => {
  test('is kept until it is shut, for its own agent alone', () => {
    const shut = subagentOpen('a', 'scout');
    expect([openSubagent('a'), openSubagent('b')]).toEqual(['scout', undefined]);
    shut();
    expect(openSubagent('a')).toBeUndefined();
  });

  test('is the last opened, which an earlier one shutting leaves', () => {
    const first = subagentOpen('a', 'scout');
    const second = subagentOpen('a', 'scout');
    first();
    expect(openSubagent('a')).toBe('scout');
    second();
    expect(openSubagent('a')).toBeUndefined();
  });
});

describe('what a subagent asks', () => {
  const agent = asking(prompt('1', 'scout'), prompt('2', 'cleaner'), prompt('3', 'scout'), prompt('4', null));

  test('is the first of its own prompts', () => {
    expect(askOf(agent, 'cleaner')?.id).toBe('2');
    expect(askOf(agent, 'scout')?.id).toBe('1');
    expect(askOf(agent, 'writer')).toBeUndefined();
  });

  test('is not at the end of the chat while its box is open, where what others ask still is', () => {
    const asked = (id: string | undefined) => {
      const live = liveState(withoutAsksOf(agent, id), [], []);
      return live?.kind === 'permission' ? live.prompt.id : live?.kind;
    };
    expect([asked(undefined), asked('writer'), asked('cleaner'), asked('scout')]).toEqual(['1', '1', '1', '2']);
    expect(liveState(withoutAsksOf(asking(prompt('1', 'scout')), 'scout'), [], [])?.kind).toBe('thinking');
  });

  test('leaves the agent itself when there is nothing to take out', () => {
    expect(withoutAsksOf(agent, 'writer')).toBe(agent);
    expect(withoutAsksOf(agent, undefined)).toBe(agent);
  });
});
