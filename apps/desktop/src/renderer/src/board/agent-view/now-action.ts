import { pauseRefusal, type Agent } from '@agent-board/daemon/protocol';
import { WORKING_STATES, type HumanStatus } from '@agent-board/daemon/human-status';
import { wakeAct } from '../paused';

/** A button the header of an open agent shows for what it is doing now. */
export type NowActionKind = 'stop' | 'pause' | 'wake' | 'merge';

/** What the header needs of an agent to say what it offers, and to wake it. */
type NowAgent = Pick<Agent, 'endedAt' | 'state' | 'reviewOf' | 'shellHarness' | 'schedule' | 'ask' | 'removeAsk' | 'plan' | 'permissions' | 'commands' | 'workflows'>;

/**
 * What the header of an open agent offers for what it is doing now, in order: Stop while a turn is under way (its state
 * a working one, and its status Working: never once it has ended, nor at its prompt, where a crew member reads as
 * Working with its orchestrator), Wake whenever its tile's Wake would wake it (paused, stopped by a restart, done or
 * exited: `wakeAct`), else Pause once its turn has ended and it waits at its prompt asking you nothing
 * (`pauseRefusal`), then a huddle's Merge once its pull request is ready (`merge`).
 */
export function nowActions(agent: NowAgent, { status, merge }: { status: HumanStatus; merge: boolean }): NowActionKind[] {
  const turnGoing = agent.endedAt === null && WORKING_STATES.has(agent.state) && status === 'working';
  const state: NowActionKind[] = turnGoing ? ['stop'] : wakeAct(agent) !== undefined ? ['wake'] : pauseRefusal(agent) === undefined ? ['pause'] : [];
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

/**
 * The header's Pause. On the board it is the tile's own (`boardPause`), as its menu's Pause is; in the agent's own window
 * it asks the daemon itself (`windowPause`).
 */
export function pauseFromHeader(
  sessionId: string,
  placement: 'board' | 'own-window',
  { boardPause, windowPause }: { boardPause(sessionId: string): Promise<unknown>; windowPause(sessionId: string): Promise<unknown> },
): Promise<unknown> {
  return placement === 'board' ? boardPause(sessionId) : windowPause(sessionId);
}
