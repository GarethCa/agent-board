// Where a flow's queue, huddle and agent ends land, read live from the rest of the app: the zone and board, a queue's
// depth, a huddle zone's agents, how an agent stands. Found as the daemon finds them as an item lands (a queue by its
// id, else its title; an agent by its session, or the one behind each pull request).
import { needsYouKind, type Agent, type Board, type BoardItem, type IntakeMessageTo, type IntakeOutcomeNode, type NeedsYouShows, type QueueData, type Zone } from '@agent-board/daemon/protocol';

/** What the flow board reads its destinations from: every board's zones, items and agents. */
export interface FlowWorld {
  /** The flow board shown. */
  boardId: string;
  boards: readonly Board[];
  zones: readonly Zone[];
  items: readonly BoardItem[];
  agents: readonly Agent[];
  shows: NeedsYouShows;
}

export interface Destination {
  /** The queue's title, the huddle zone's name, or the agent's. */
  name: string;
  /** Where it is: the zone (for a queue or an agent) and the board. */
  where: string;
  /** The board its Go ↗ opens; null when there is none to go to. */
  boardId: string | null;
  /** How it stands now: a queue's open jobs, a huddle zone's agents, whether an agent needs you. */
  line: string;
  /** Why it can't be found, if it can't. */
  problem: string | null;
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** Whom a message end messages, by its `config.to`. */
const MESSAGED: Record<IntakeMessageTo, string> = { prAuthorAgent: 'Each pull request’s author', prReviewerAgent: 'Each pull request’s reviewer' };

/** A queue, huddle, agent or message end's destination as it stands; undefined for an end that lands nowhere (Your OK, Drop). */
export function destinationOf(node: IntakeOutcomeNode, world: FlowWorld): Destination | undefined {
  if (node.outcome === 'agent') return agentDestination(node, world);
  // Whoever each item's pull request is behind, so there is no one agent to show or go to.
  if (node.outcome === 'message') return { name: node.name || 'The pull request’s agent', where: '', boardId: null, line: MESSAGED[node.config.to as IntakeMessageTo], problem: null };
  if (node.outcome !== 'queue' && node.outcome !== 'huddle') return undefined;
  const named = typeof node.config.queue === 'string' ? node.config.queue.trim() : '';
  const fallback = node.outcome === 'queue' ? named || node.name : node.name;
  const zoneId = typeof node.config.zoneId === 'string' && node.config.zoneId !== '' ? node.config.zoneId : null;
  const zone = zoneId === null ? undefined : world.zones.find((each) => each.id === zoneId);
  if (zone === undefined) return { name: fallback, where: '', boardId: null, line: '', problem: zoneId === null ? 'Names no zone' : 'Its zone was deleted' };
  const board = world.boards.find((each) => each.id === zone.boardId);
  const boardName = board?.name ?? '';
  if (node.outcome === 'huddle') {
    const live = world.agents.filter((agent) => agent.zoneId === zone.id && agent.endedAt === null);
    const needs = live.filter((agent) => needsYouKind(agent, world.shows) !== null).length;
    const line = live.length === 0 ? 'No agents yet' : [plural(live.length, 'agent'), ...(needs > 0 ? [`${needs} need${needs === 1 ? 's' : ''} you`] : [])].join(' · ');
    return { name: zone.name, where: boardName, boardId: zone.boardId, line, problem: null };
  }
  const queues = world.items.filter((item) => item.kind === 'queue' && item.zoneId === zone.id);
  const title = (item: BoardItem) => (item.data as unknown as QueueData).title ?? '';
  const want = named.toLowerCase();
  const titled = queues.filter((item) => title(item).trim().toLowerCase() === want);
  const where = [zone.name, boardName].filter(Boolean).join(' · ');
  const queue = queues.find((item) => item.id === named) ?? titled.at(0);
  // The app finds a queue by its title only when one has it, so an item sent to a title two share goes nowhere.
  if (queue !== undefined && queue.id !== named && titled.length > 1) return { name: fallback, where, boardId: zone.boardId, line: '', problem: `${titled.length} queues named ${named} in ${zone.name}` };
  if (queue === undefined) return { name: fallback, where, boardId: zone.boardId, line: '', problem: named === '' ? 'Names no queue' : `No queue ${named} in ${zone.name}` };
  const count = (queue.data as unknown as QueueData).count;
  return { name: title(queue), where, boardId: zone.boardId, line: count === 0 ? 'Empty' : `${count} waiting`, problem: null };
}

/**
 * The agent an agent end sends to: where its tile is and whether it needs you; a problem when it names none or it is gone.
 * An end with `itemAgent` sends each item to the agent its pull request names, so it has no one agent to show.
 */
function agentDestination(node: IntakeOutcomeNode, world: FlowWorld): Destination {
  if (node.config.itemAgent === true) return { name: node.name || 'The item’s agent', where: '', boardId: null, line: 'The agent each pull request names', problem: null };
  const agentId = typeof node.config.agentId === 'string' && node.config.agentId !== '' ? node.config.agentId : null;
  const agent = agentId === null ? undefined : world.agents.find((each) => each.sessionId === agentId);
  const stuck = (problem: string): Destination => ({ name: agent?.name || node.name, where: '', boardId: null, line: '', problem });
  if (agent === undefined) return stuck(agentId === null ? 'Names no agent' : 'Its agent is gone');
  if (agent.endedAt !== null) return stuck('Its agent has ended');
  const zone = agent.zoneId === null ? undefined : world.zones.find((each) => each.id === agent.zoneId);
  const boardId = zone?.boardId ?? agent.boardId;
  const where = [zone?.name, world.boards.find((each) => each.id === boardId)?.name].filter(Boolean).join(' · ');
  return { name: agent.name || node.name, where, boardId, line: needsYouKind(agent, world.shows) === null ? 'Working' : 'Needs you', problem: null };
}
