// Which stalls are news to the user: an agent the stuck watch flags, and a flow step that can't send its items on. Each
// is told of once while it lasts. A flow step's outlives the daemon, so which were told of is kept.
import type { Agent, IntakeFlow, StuckKind } from '../protocol.ts';
import type { Seen } from './seen.ts';
import type { NoticeContent, ToldNotice } from './store.ts';

/** A stall of an agent's, as the stuck watch flagged it: the flag's id, and when. */
export interface AgentStall {
  id: number;
  kind: StuckKind;
  at: string;
}

/** What is read of the intake flows. */
export interface StuckFlows {
  list(): IntakeFlow[];
  flow(id: string): IntakeFlow | undefined;
  /** The flow's steps with stuck items, each since when (ms). */
  stuckOutcomes(flowId: string): { nodeId: string; since: number }[];
}

interface StuckOptions {
  seen: Seen;
  /** The agent's stall now, if it is in one. */
  stall(sessionId: string): AgentStall | undefined;
  agents(): Agent[];
  alerting(agent: Agent): boolean;
  /** What the agent asks of the user now (`Decider.standing`). */
  standing(sessionId: string): ReadonlySet<string>;
  flows: StuckFlows;
  /** Whether the board may tell the user anything. */
  boardAlerting(boardId: string): boolean;
  onBoard<T extends { title: string }>(notification: T, boardId: string | null): T;
  /** Whether requests of the user go to the channel. */
  hearsRequests(channelId: string): boolean;
  /** Writes it down for each channel the event goes to and `skip` doesn't leave out. */
  tell(key: string, notice: ToldNotice, skip?: (channelId: string) => boolean): void;
}

/** What each stall is in words that say no command, file or address: they may leave this Mac. */
const STALL_WORDS: Record<StuckKind, string> = {
  notMoving: 'It stopped moving in the middle of its turn.',
  promptWaiting: 'A permission prompt has been left waiting.',
  runEnded: 'Its background run ended and it has not gone on.',
};

const aboutStall = (stall: AgentStall) => `stuck:${stall.id}:${stall.at}`;
const stepKey = (flowId: string, nodeId: string) => `${flowId}/${nodeId}`;

export function createStuck({ seen, stall, agents, alerting, standing, flows, boardAlerting, onBoard, hearsRequests, tell }: StuckOptions) {
  /** The stall each agent was last heard in. */
  const known = new Map<string, string>();
  for (const { sessionId } of agents()) {
    const now = stall(sessionId);
    if (now !== undefined) known.set(sessionId, aboutStall(now));
  }

  const stuckSteps = (flowId: string) => new Map(flows.stuckOutcomes(flowId).map((step) => [stepKey(flowId, step.nodeId), step]));
  // A step stuck before this was kept, or while nothing heard it, is on the board as the app opens.
  const stuckAtStart = new Set<string>();
  for (const { id } of flows.list()) for (const key of stuckSteps(id).keys()) stuckAtStart.add(key);
  for (const key of seen.keys()) if (!stuckAtStart.has(key)) seen.forget(key);
  for (const key of stuckAtStart) if (seen.get(key) === undefined) seen.set(key, 'stuck');

  return {
    /** Hears the agent as it is now, after the decider has. True if a stall of its that was heard of is over. */
    agentHeard(agent: Agent): boolean {
      const { sessionId, name } = agent;
      const was = known.get(sessionId);
      const now = stall(sessionId);
      const about = now && aboutStall(now);
      if (was === about) return false;
      if (now === undefined || about === undefined) return known.delete(sessionId);
      known.set(sessionId, about);
      if (alerting(agent)) {
        // Flagged to the user, it is a request too: a channel that requests go to is told of it as one.
        const asked = standing(sessionId).has(`flagged:${now.id}`);
        const notification = onBoard({ sessionId, kind: 'stuck' as const, name, title: `${name} is stuck`, body: STALL_WORDS[now.kind] }, agent.boardId);
        tell(`${sessionId}:${about}`, { event: 'stuck', about, at: now.at, notification }, (channelId) => asked && hearsRequests(channelId));
      }
      return was !== undefined;
    },
    agentGone: (sessionId: string) => void known.delete(sessionId),
    /** Reads the flow's steps again, as an item of its or the flow itself changed. True if a step that was stuck no longer is. */
    flowHeard(flowId: string): boolean {
      const flow = flows.flow(flowId);
      const steps = flow === undefined ? new Map<string, { nodeId: string; since: number }>() : stuckSteps(flowId);
      let over = false;
      for (const key of seen.keys()) {
        if (!key.startsWith(stepKey(flowId, '')) || steps.has(key)) continue;
        seen.forget(key);
        over = true;
      }
      for (const [key, { nodeId, since }] of steps) {
        if (flow === undefined || seen.get(key) !== undefined) continue;
        if (boardAlerting(flow.boardId)) {
          const step = flow.graph.nodes.find((node) => node.id === nodeId)?.name;
          const body = step === undefined ? 'One of its steps can’t send its items on.' : `The step “${step}” can’t send its items on.`;
          const notification = onBoard({ flowId, boardId: flow.boardId, title: `${flow.name} is stuck`, body }, flow.boardId);
          tell(`stuck:${key}:${since}`, { event: 'stuck', about: key, at: new Date(since).toISOString(), notification });
        }
        seen.set(key, 'stuck');
      }
      return over;
    },
    /** Whether what a waiting notification tells of still is so. */
    stands({ about, notification }: NoticeContent): boolean {
      if ('sessionId' in notification) {
        const now = stall(notification.sessionId);
        return now !== undefined && aboutStall(now) === about;
      }
      if (!('flowId' in notification)) return false;
      const flow = flows.flow(notification.flowId);
      return flow !== undefined && boardAlerting(flow.boardId) && stuckSteps(flow.id).has(about);
    },
  };
}
