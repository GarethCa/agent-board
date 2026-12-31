// What the Captain's panel and tile show (ADR-0019): which agent is the master, the zones' leads it watches, the
// rails to them, what needs the user, and its latest digest. Derived from the board's lists, never stored.
import type { Edge } from '@xyflow/react';
import { isOrchestratorRole, permissionPrompt, questionPrompt, REQUEST_WORDS, type Agent, type BoardItem, type NeedsYouKind, type Zone } from '@agent-board/daemon/protocol';
import { tileNodeId } from '../board/tiles';
import { agentNoteData } from '../board/items/agent-note';
import { TETHER_EDGE_TYPE } from '../board/items/agent-note-tethers';
import { composerBlock } from '../session/composer-block';
import { canRestart } from '../session/RestartAgent';

const RAIL_EDGE_PREFIX = 'master-rail:';
/** Under the nodes, as a tether is: it leads to a tile, never across one. */
const RAIL_Z_INDEX = 0;

/** The board's master, live or ended; undefined until the user starts one. */
export const boardMaster = (agents: readonly Agent[]): Agent | undefined => agents.find((agent) => agent.master);

/** How an ended Captain comes back: `wake` after a restart stopped it or when it was paused, `restart` when it exited. */
export type CaptainRevival = 'wake' | 'restart';

/** What the Captain's panel offers a Captain that is not running, or undefined while it runs or cannot be started in place. */
export function captainRevival(master: Agent): CaptainRevival | undefined {
  if (master.endedAt === null) return undefined;
  if (master.state === 'hibernated') return 'wake';
  // The same rules as the composer's block, so Wake and Restart read alike wherever they are offered.
  const action = composerBlock(master)?.action;
  if (action === 'wake') return 'wake';
  return action === 'restart' && canRestart(master) ? 'restart' : undefined;
}

/**
 * The zones' leads the master watches: every live agent in a zone with the orchestrator role, and every live agent in a
 * zone the master started. Not the master itself.
 */
export function watchedOrchestrators(agents: readonly Agent[]): Agent[] {
  const master = boardMaster(agents);
  return agents.filter(
    (agent) =>
      !agent.master &&
      agent.endedAt === null &&
      agent.zoneId !== null &&
      (isOrchestratorRole(agent.roleName) || (master !== undefined && agent.spawnedBy === master.sessionId)),
  );
}

/** A zone in the panel's Watching list: its lead (the first watched there), and how many agents that lead started. */
export interface WatchRow {
  zone: Zone;
  lead: Agent | undefined;
  crew: number;
}

/** Each zone, in the board's order, with the lead the master watches there, if any. */
export function watchRows(zones: readonly Zone[], agents: readonly Agent[]): WatchRow[] {
  const leads = watchedOrchestrators(agents);
  return zones.map((zone) => {
    const lead = leads.find((agent) => agent.zoneId === zone.id);
    const crew = lead === undefined ? 0 : agents.filter((agent) => agent.spawnedBy === lead.sessionId).length;
    return { zone, lead, crew };
  });
}

/**
 * A dashed teal rail from the master's tile to each lead it watches, while both tiles are on the board. Drawn as a
 * tether is (with every connection shown, never counted as one hidden), from tile to tile. None while the Captain is off.
 */
export function masterRails(nodeIds: ReadonlySet<string>, agents: readonly Agent[], captainOn: boolean): Edge[] {
  const master = boardMaster(agents);
  if (!captainOn || master === undefined) return [];
  const source = tileNodeId('agent', master.sessionId);
  if (!nodeIds.has(source)) return [];
  return watchedOrchestrators(agents).flatMap((lead) => {
    const target = tileNodeId('agent', lead.sessionId);
    if (!nodeIds.has(target)) return [];
    return [
      {
        id: `${RAIL_EDGE_PREFIX}${lead.sessionId}`,
        type: TETHER_EDGE_TYPE,
        source,
        sourceHandle: 'right',
        target,
        targetHandle: 'left',
        data: { look: 'master' },
        selectable: false,
        deletable: false,
        focusable: false,
        zIndex: RAIL_Z_INDEX,
      },
    ];
  });
}

/** The master's digest: the agent note it wrote last, if any. */
export interface Digest {
  id: string;
  text: string;
  writtenAt: string;
}

/** The newest agent note the master wrote, by when it last wrote it. */
export function latestDigest(items: readonly BoardItem[], masterId: string): Digest | undefined {
  let latest: Digest | undefined;
  for (const item of items) {
    if (item.kind !== 'agent-note') continue;
    const note = agentNoteData(item.data);
    if (note.agent.sessionId !== masterId) continue;
    if (latest === undefined || note.writtenAt > latest.writtenAt) latest = { id: item.id, text: note.text, writtenAt: note.writtenAt };
  }
  return latest;
}

/** What a row of For you says the agent asks, in a line. */
export function askLine(agent: Agent, kind: NeedsYouKind): string {
  switch (kind) {
    case 'flagged':
      return agent.flag?.reason ?? '';
    case 'asks':
      return agent.ask?.question ?? questionPrompt(agent)?.questions[0]?.question ?? '';
    case 'plan':
      return agent.plan === null ? '' : `${REQUEST_WORDS.plan.tag}: ${agent.plan.title}`;
    case 'steps':
      return agent.stepsWait === null ? '' : `${REQUEST_WORDS.steps.tag}: ${agent.stepsWait.title}`;
    case 'todo':
      return agent.stepsWait === null ? '' : `${REQUEST_WORDS.todo.tag}: ${agent.stepsWait.text}`;
    case 'permission': {
      const tool = permissionPrompt(agent)?.toolName;
      return tool === undefined ? 'Asking for permission in its terminal' : `Asks to use ${tool}`;
    }
    case 'turn':
      return 'Its turn ended';
  }
}
