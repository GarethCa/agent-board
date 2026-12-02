import type { Agent } from '@agent-board/daemon/protocol';
import type { HumanStatus } from '@agent-board/daemon/human-status';
import { wakeAct } from '../paused';

/** A button the header of an open agent shows for what it is doing now. */
export type NowActionKind = 'stop' | 'wake' | 'merge';

/** What the header needs of an agent to say what it offers, and to wake it. */
type NowAgent = Pick<Agent, 'endedAt' | 'state' | 'reviewOf' | 'shellHarness' | 'schedule'>;

/**
 * What the header of an open agent offers for what it is doing now, in order: Stop while it works (never once it has
 * ended), Wake whenever its tile's Wake would wake it (paused, stopped by a restart, done or exited: `wakeAct`), then a
 * huddle's Merge once its pull request is ready (`merge`).
 */
export function nowActions(agent: NowAgent, { status, merge }: { status: HumanStatus; merge: boolean }): NowActionKind[] {
  const working = agent.endedAt === null && status === 'working';
  const state: NowActionKind[] = working ? ['stop'] : wakeAct(agent) !== undefined ? ['wake'] : [];
  return merge ? [...state, 'merge'] : state;
}

/**
 * The header's Wake. On the board it is the tile's own (`boardWake`). In the agent's own window it wakes it there as the
 * bar over its chat does (`windowWake`, which asks the board only when its shell is busy), except a run of its clock
 * now, which only the board does.
 */
export function wakeFromHeader<A extends NowAgent & Pick<Agent, 'sessionId'>>(
  agent: A,
  placement: 'board' | 'own-window',
  { boardWake, windowWake }: { boardWake(agent: A): Promise<unknown>; windowWake(sessionId: string): Promise<unknown> },
): Promise<unknown> {
  if (placement === 'board' || wakeAct(agent) === 'run-now') return boardWake(agent);
  return windowWake(agent.sessionId);
}
