import { CARRYING_ON_STATES } from './human-status.ts';
import { MAX_STATUS_LENGTH, isMidTurn, type Agent, type AgentStatus } from './protocol.ts';
import { promptLine } from './terminal-input.ts';

/**
 * Whether the live agent is part-way through a turn, a call that waits on the user (`ask`, `plan`) included, or at work
 * otherwise (`CARRYING_ON_STATES`: starting, handing off, a command it left running, its usage limit): its progress is
 * of work under way.
 */
export function isWorking(agent: Pick<Agent, 'state' | 'ask' | 'removeAsk' | 'plan' | 'endedAt'>): boolean {
  return agent.endedAt === null && (isMidTurn(agent) || CARRYING_ON_STATES.has(agent.state));
}

/** The states a `STATUS:` marker line may give. */
export const MARKER_STATES = ['done', 'blocked', 'needs-input', 'failed'] as const;
export type MarkerState = (typeof MARKER_STATES)[number];

/**
 * A message's last `STATUS: <state> | <summary>` marker line: the agent's own statement of where it stands. `state` is
 * null when the word before the bar is none of `MARKER_STATES`. Null without a marker, or with an empty summary.
 */
export function markerOfMessage(message: string | null | undefined): { state: MarkerState | null; summary: string } | null {
  if (message === null || message === undefined) return null;
  const marker = message.split('\n').map((line) => line.trim()).findLast((line) => /^STATUS:/i.test(line))?.replace(/^STATUS:\s*/i, '');
  if (marker === undefined || !marker.includes('|')) return null;
  const line = promptLine(marker.slice(marker.indexOf('|') + 1).trim());
  if (line === '') return null;
  const word = marker.slice(0, marker.indexOf('|')).trim().toLowerCase();
  const state = MARKER_STATES.find((each) => each === word) ?? null;
  return { state, summary: line.length > MAX_STATUS_LENGTH ? `${line.slice(0, MAX_STATUS_LENGTH - 1)}…` : line };
}

/**
 * The summary of a message's `STATUS: <state> | <summary>` marker line. Null without one: the message itself is not a
 * status (a tile shows the agent's task, and the message on its hover card).
 */
export function summaryOfMessage(message: string | null | undefined): string | null {
  return markerOfMessage(message)?.summary ?? null;
}

/**
 * The status a tile shows. Mid-turn it is what the agent set. Once its turn has ended, or the agent has, a
 * percentage is of work that is over (one waiting on a question mid-turn keeps its own), so it goes: the agent's own summary stays; one that set none shows the summary of its last message's STATUS marker, or nothing.
 */
export function statusAfterTurn(
  status: AgentStatus | null,
  working: boolean,
  finalMessage: string | null | undefined,
  finishedAt: string | null,
): AgentStatus | null {
  if (working) return status;
  if (status !== null) return status.progress === null ? status : { ...status, progress: null };
  const summary = summaryOfMessage(finalMessage);
  return summary === null || finishedAt === null ? null : { summary, progress: null, updatedAt: finishedAt, setBy: null };
}
