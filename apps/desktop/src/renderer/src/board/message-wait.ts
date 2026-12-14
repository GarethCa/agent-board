import { MESSAGE_WAIT_NEXT_SESSION, MESSAGE_WAIT_SHOWN_MS, type Agent } from '@agent-board/daemon/protocol';

/**
 * What the tile's waiting chip adds once the agent's oldest kept message has waited longer than expected: how long
 * (`6 min`) for its label, and why for its tooltip. Nothing while none waits, or not yet that long.
 */
export function messageWaitShown(wait: Agent['messageWait'], now: number): { label: string; why: string } | undefined {
  if (wait === undefined) return undefined;
  const waited = now - Date.parse(wait.since);
  if (!(waited >= MESSAGE_WAIT_SHOWN_MS)) return undefined;
  const minutes = Math.floor(waited / 60_000);
  const label = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
  return { label, why: wait.why === null ? 'Waiting longer than expected' : `Waiting longer than expected: ${wait.why}` };
}

/**
 * The tile's waiting chip for what is kept for the agent: how many, and its tooltip. One whose session ended, not
 * paused, waits for the session the user starts next, said at once as the daemon says so, as nothing starts it again
 * for a message (a run its clock wakes it for says why it can't be woken yet instead). Otherwise how long and why once
 * it has waited longer than expected (`messageWaitShown`). Nothing while none waits.
 */
export function messagesWaitingChip(
  agent: Pick<Agent, 'endedAt' | 'state' | 'messagesWaiting' | 'messageWait'>,
  now: number,
): { label: string; title: string } | undefined {
  if (agent.messagesWaiting <= 0) return undefined;
  const count = `${agent.messagesWaiting} message${agent.messagesWaiting === 1 ? '' : 's'} waiting`;
  if (agent.endedAt !== null && agent.state !== 'hibernated' && agent.messageWait?.why === MESSAGE_WAIT_NEXT_SESSION) {
    return { label: `${count} for its next session`, title: 'Kept for its next session: nothing starts it again for a message. Each is typed once it is, as a turn of its own' };
  }
  const late = messageWaitShown(agent.messageWait, now);
  return late === undefined
    ? { label: count, title: 'Kept for it: each is typed once it is ready, as a turn of its own' }
    : { label: `${count} ${late.label}`, title: `${late.why}. Each is typed once it is ready, as a turn of its own` };
}
