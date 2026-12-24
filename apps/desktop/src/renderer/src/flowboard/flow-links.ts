// What links the user's boards back to their flow boards: which flow started an agent or added a job, and which flows
// land in a zone. Only what a flow started is linked: an agent it messaged was started by someone else.
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { Agent, Board, IntakeFlow, IntakeOrigin } from '@agent-board/daemon/protocol';
import type { TakenJobs } from '../board/items/taken-jobs';
import { RECOUNT_MS } from './flow-board-data';

/** The flow that started an agent or added a job, and the item that did. */
export interface FlowOrigin {
  flowId: string;
  name: string;
  /** The flow board it is on. */
  boardId: string;
  itemId: string;
  /** The flow's version the item ran on; null when that isn't known. */
  version: number | null;
}

/** A flow that lands in a zone. */
export interface FlowLanding {
  flowId: string;
  name: string;
  boardId: string;
  /** Its first step that lands there. */
  stepId: string;
  /** How many live agents there it started, or are on a job it added. */
  running: number;
}

/**
 * What to show once a flow board is open: a step picked, or an item's trail, with the view moved to its way or, with
 * `whole`, left on the whole board.
 */
export type FlowAsk = { boardId: string; flowId: string } & ({ stepId: string } | { itemId: string; whole?: boolean });

export interface FlowLinks {
  /** By an agent's session id, or a job's id. */
  origins: ReadonlyMap<string, FlowOrigin>;
  /** By zone id. */
  landings: ReadonlyMap<string, readonly FlowLanding[]>;
  /** Opens a flow board on what is asked for. */
  show(ask: FlowAsk): void;
}

/** The flows whose board is listed: one just deleted is not, while its delete can still be undone, though its flows are. */
export function flowsListed(flows: readonly IntakeFlow[], boards: readonly Pick<Board, 'id'>[]): readonly IntakeFlow[] {
  const listed = new Set(boards.map((board) => board.id));
  return flows.filter((flow) => listed.has(flow.boardId));
}

/** What each flow still there started, by its ref. */
export function originsByRef(flows: readonly IntakeFlow[], origins: readonly IntakeOrigin[]): ReadonlyMap<string, FlowOrigin> {
  const byId = new Map(flows.map((flow) => [flow.id, flow]));
  return new Map(
    origins.flatMap(({ ref, flowId, itemId, version }) => {
      const flow = byId.get(flowId);
      return flow === undefined ? [] : [[ref, { flowId, name: flow.name, boardId: flow.boardId, itemId, version }] as const];
    }),
  );
}

/** The flows whose huddles or jobs land in each zone, oldest first; a draft lands nowhere yet. */
export function landingsByZone(
  flows: readonly IntakeFlow[],
  origins: ReadonlyMap<string, FlowOrigin>,
  agents: readonly Agent[],
  taken: TakenJobs,
): ReadonlyMap<string, readonly FlowLanding[]> {
  const landings = new Map<string, FlowLanding[]>();
  const live = agents.filter((agent) => agent.endedAt === null);
  for (const flow of flows) {
    if (flow.draft !== null) continue;
    const runs = (agent: Agent) => [agent.sessionId, ...(taken.get(agent.sessionId) ?? []).map(({ job }) => job.id)].some((ref) => origins.get(ref)?.flowId === flow.id);
    for (const node of flow.graph.nodes) {
      if (node.kind !== 'outcome' || (node.outcome !== 'huddle' && node.outcome !== 'queue')) continue;
      const { zoneId } = node.config;
      if (typeof zoneId !== 'string' || zoneId === '') continue;
      const there = landings.get(zoneId) ?? [];
      if (there.some((each) => each.flowId === flow.id)) continue;
      const running = live.filter((agent) => agent.zoneId === zoneId && runs(agent)).length;
      landings.set(zoneId, [...there, { flowId: flow.id, name: flow.name, boardId: flow.boardId, stepId: node.id, running }]);
    }
  }
  return landings;
}

/** A flow by its name, with "flow" after one that doesn't end so. */
export const flowWords = (name: string): string => (/\bflow$/i.test(name.trim()) ? name.trim() : `${name.trim()} flow`);

/** What a zone's chip says of the flows that land there: which they are, and how many of their agents run there, if any. */
export function landingsParts(landings: readonly FlowLanding[]): { who: string; running?: string } {
  const [only] = landings;
  const running = landings.reduce((sum, each) => sum + each.running, 0);
  const who = landings.length === 1 && only !== undefined ? `${flowWords(only.name)} lands here` : `${landings.length} flows land here`;
  return running === 0 ? { who } : { who, running: `· ${running} running` };
}

/** The same, as one line. */
export function landingsLine(landings: readonly FlowLanding[]): string {
  const { who, running } = landingsParts(landings);
  return running === undefined ? who : `${who} ${running}`;
}

const NONE: FlowLinks = { origins: new Map(), landings: new Map(), show: () => {} };
export const FlowLinksContext = createContext<FlowLinks>(NONE);

/** The flow that started the agent, or added the job, `ref` names; undefined for one started or added by hand. */
export const useFlowOrigin = (ref: string | undefined): FlowOrigin | undefined => {
  const { origins } = useContext(FlowLinksContext);
  return ref === undefined ? undefined : origins.get(ref);
};

/**
 * The links as the daemon has them, read again a moment after a flow or an item changes. A read that fails keeps the
 * last. Only to a flow board among `boards`: a deleted one's go at once, and are back if the delete is undone.
 */
export function useFlowLinks(boards: readonly Board[], agents: readonly Agent[], taken: TakenJobs, show: (ask: FlowAsk) => void): FlowLinks {
  const [read, setRead] = useState<{ flows: readonly IntakeFlow[]; origins: readonly IntakeOrigin[] }>({ flows: [], origins: [] });
  useEffect(() => {
    let live = true;
    let asked = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { intake } = window.agentBoard;
    const reread = () => {
      // A slow read that comes back after a later one is dropped: only the last asked is shown.
      const ask = ++asked;
      Promise.all([intake.list(), intake.origins()]).then(
        ([{ flows }, { origins }]) => live && ask === asked && setRead({ flows, origins }),
        () => undefined,
      );
    };
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(reread, RECOUNT_MS);
    };
    const offs = [intake.onChanged((change) => change.live === undefined && soon()), intake.onItem(soon), intake.onReset(soon)];
    reread();
    return () => {
      live = false;
      clearTimeout(timer);
      for (const off of offs) off();
    };
  }, []);
  // The boards change as one is opened or renamed: the same flows stay the same list, so nothing they made draws again.
  const listed = flowsListed(read.flows, boards);
  const flows = useMemo(() => listed, [read.flows, listed.map((flow) => flow.id).join()]);
  const origins = useMemo(() => originsByRef(flows, read.origins), [flows, read.origins]);
  // Agents change often and where flows land seldom does: the same landings stay the same map, so no zone draws again.
  const found = [...landingsByZone(flows, origins, agents, taken)];
  const key = JSON.stringify(found);
  const landings = useMemo(() => new Map(found), [key]);
  return useMemo(() => ({ origins, landings, show }), [origins, landings, show]);
}
