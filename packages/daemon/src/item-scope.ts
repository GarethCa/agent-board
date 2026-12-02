// Who reads a board item agents read and write through its own methods (a steps card): where it sits. On a huddle's
// own board it is that huddle's agents' (its chat and its helpers); in a zone, that zone's agents'; loose, every agent's;
// and always the agents it is about. It is the item's audience, as its card's chip says, not a limit on which agents an
// agent may act on.
import type { Agent, BoardItem } from './protocol.ts';

/** Whether `agent` is one of the huddle's agents: the chat whose session is `huddle`, or a helper in it. */
function onHuddle(agent: Pick<Agent, 'sessionId' | 'huddle'>, huddle: string): boolean {
  return agent.sessionId === huddle || agent.huddle === huddle;
}

/** Whether `agent` reads `item`: on a huddle's board it is on, loose, in its zone, or one it is part of (`involved`). */
export function readsItem(agent: Agent, item: Pick<BoardItem, 'zoneId' | 'huddle'>, involved: boolean): boolean {
  if (involved) return true;
  if (typeof item.huddle === 'string') return onHuddle(agent, item.huddle);
  return item.zoneId === null || item.zoneId === agent.zoneId;
}

/** Why an agent doesn't read `item`, `what` naming it ("that queue"), when `readsItem` says it doesn't. */
export function notReadBecause(what: string, item: Pick<BoardItem, 'huddle'>): string {
  return typeof item.huddle === 'string' ? `${what} is on a huddle's board you are not on` : `${what} is in a zone you are not in`;
}
