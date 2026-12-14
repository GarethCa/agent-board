// What a project's heading says about its agents under the Simplified design: how many need the user, and a short count
// of the rest by status, a huddle counted once, by its crew. Pure, so it is unit-tested; Board hands it to every project
// through the context.

import { createContext } from 'react';
import type { Agent, NeedsYouShows } from '@agent-board/daemon/protocol';
import { HUMAN_STATUS_LABELS, HUMAN_STATUSES, humanStatus, type HumanStatus } from '@agent-board/daemon/human-status';
import { heldByHuddle } from '@agent-board/daemon/huddles';
import { helperLive } from './huddle';

/** How many of a project's agents need the user, and the rest counted by status ("1 working · 2 done"), or "" for none. */
export interface ProjectSummary {
  needsYou: number;
  line: string;
}

/**
 * A huddle's status, as its tile reads: needs you if any of its crew does, else working if any works, else its chat's
 * own, save that a paused chat with a live helper reads as the live helper that came to its state last (Paused only when
 * its whole crew is).
 */
function crewStatus(chat: Agent, helpers: readonly Agent[], statusOf: (agent: Agent) => HumanStatus, shows: NeedsYouShows): HumanStatus {
  const own = statusOf(chat);
  const theirs = helpers.map(statusOf);
  if (own === 'needs-you' || theirs.includes('needs-you')) return 'needs-you';
  if (theirs.includes('working')) return 'working';
  if (own !== 'paused') return own;
  const live = helpers.filter((helper) => helperLive(helper, chat, shows)).sort((a, b) => Date.parse(b.stateSince) - Date.parse(a.stateSince));
  return live[0] === undefined ? own : statusOf(live[0]);
}

/**
 * Each project's summary, by its zone's id; a project with no agents has none. A helper its huddle holds (its chat in
 * the same zone) is counted in its huddle, one tile; a helper away from its chat counts as any agent.
 */
export function projectSummaries(agents: readonly Agent[], shows: NeedsYouShows): ReadonlyMap<string, ProjectSummary> {
  const byId = new Map(agents.map((agent) => [agent.sessionId, agent]));
  const statusOf = (agent: Agent) => humanStatus(agent, shows, agent.reviewOf === null ? null : (byId.get(agent.reviewOf) ?? null)).status;
  const held = agents.filter((agent) => heldByHuddle(agent, agents));
  const counts = new Map<string, Map<string, number>>();
  for (const agent of agents) {
    if (agent.zoneId === null || held.includes(agent)) continue;
    const status = crewStatus(
      agent,
      held.filter((helper) => helper.huddle === agent.sessionId),
      statusOf,
      shows,
    );
    const zone = counts.get(agent.zoneId) ?? new Map<string, number>();
    zone.set(status, (zone.get(status) ?? 0) + 1);
    counts.set(agent.zoneId, zone);
  }
  return new Map(
    [...counts].map(([zoneId, zone]) => [
      zoneId,
      {
        needsYou: zone.get('needs-you') ?? 0,
        line: HUMAN_STATUSES.filter((status) => status !== 'needs-you' && zone.has(status))
          .map((status) => `${zone.get(status)} ${HUMAN_STATUS_LABELS[status].toLowerCase()}`)
          .join(' · '),
      },
    ]),
  );
}

export const ProjectSummaryContext = createContext<ReadonlyMap<string, ProjectSummary>>(new Map());
