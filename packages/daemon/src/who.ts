// Who did something: the user, or an agent by its session and its name then.
import { isObject } from './json.ts';
import type { Agent, Who } from './protocol.ts';

export const USER = { kind: 'user' } as const;

export const agentWho = (agent: Pick<Agent, 'sessionId' | 'name'>): Who => ({ kind: 'agent', sessionId: agent.sessionId, name: agent.name });

export const sameWho = (a: Who | null, b: Who): boolean => a !== null && a.kind === b.kind && (a.kind === 'user' || (b.kind === 'agent' && a.sessionId === b.sessionId));

/** Who in words, for a message: "the user", or the agent's name. */
export const whoName = (who: { kind: 'user' } | { kind: 'agent'; name: string }): string => (who.kind === 'user' ? 'the user' : who.name);

/** Whether `who` is a `Who` (with its name, when `named`). */
export const isWho = (who: unknown, named = true): boolean =>
  isObject(who) && (who.kind === 'user' || (who.kind === 'agent' && typeof who.sessionId === 'string' && (!named || typeof who.name === 'string')));
