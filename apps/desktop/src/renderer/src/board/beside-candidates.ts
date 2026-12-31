import type { Agent } from '@agent-board/daemon/protocol';

/**
 * What Open beside… lists for the agent shown: the huddle's helpers first, in the row's order, then the other
 * agents still running in its zone (none for an agent outside every zone). Never the agent itself, one in
 * its panes already, nor a helper popped out into a window of its own.
 */
export function besideCandidates({
  shown,
  row,
  agents,
  popped = [],
  inPanes = [],
}: {
  shown: Agent;
  /** The agents of the row, in its order: a huddle's chat and helpers, or the one agent alone. */
  row: readonly Agent[];
  agents: readonly Agent[];
  popped?: readonly string[];
  /** Those with a tab in its panes. */
  inPanes?: readonly string[];
}): Agent[] {
  const skip = new Set([shown.sessionId, ...popped, ...inPanes]);
  const members = new Set(row.map((agent) => agent.sessionId));
  const helpers = row.filter((agent) => !skip.has(agent.sessionId));
  const zone = row[0]?.zoneId ?? shown.zoneId;
  const others = zone === null ? [] : agents.filter((agent) => agent.zoneId === zone && agent.endedAt === null && !members.has(agent.sessionId) && !skip.has(agent.sessionId));
  return [...helpers, ...others];
}
