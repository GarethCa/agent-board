// Which of an agent's subagents has its box open over the message box. What that one asks is in its box, so the end of the
// chat, which can be drawn in a React root of its own (`KeptChatView.tsx`), leaves it out.
import { useSyncExternalStore } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';

const opened = new Map<string, { id: string }>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

/** Says the agent's subagent `id` has its box open, until what it returns is called. The last one opened counts. */
export function subagentOpen(sessionId: string, id: string): () => void {
  const mine = { id };
  opened.set(sessionId, mine);
  tell();
  return () => {
    if (opened.get(sessionId) !== mine) return;
    opened.delete(sessionId);
    tell();
  };
}

export const openSubagent = (sessionId: string): string | undefined => opened.get(sessionId)?.id;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The agent's subagent whose box is open and shows what it asks, if one is. */
export function useOpenSubagent(sessionId: string): string | undefined {
  const get = () => openSubagent(sessionId);
  return useSyncExternalStore(subscribe, get, get);
}

/** What the subagent `id` asks the user: the first of its prompts still up. */
export const askOf = ({ permissions }: Pick<Agent, 'permissions'>, id: string) => permissions.find((prompt) => prompt.subagent?.id === id);

/** `agent` without what its subagent `id` asks: itself when that is nothing. */
export function withoutAsksOf<Facts extends Pick<Agent, 'permissions'>>(agent: Facts, id: string | undefined): Facts {
  if (id === undefined || askOf(agent, id) === undefined) return agent;
  return { ...agent, permissions: agent.permissions.filter((prompt) => prompt.subagent?.id !== id) };
}
