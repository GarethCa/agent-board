import { pageFor } from './agent-page.ts';
import { reviewFor, reviewPullRequest } from './review-page.ts';
import { pinRefParams, recordFor, recordParams, unpinFor } from './agent-records.ts';
import type { AgentHost } from './agent-types.ts';
import type { BoardConnection } from './orchestrator-types.ts';
export type { BoardConnection };
import { checkPayloadPath } from './flow-payloads.ts';
import type { FlowEdgeHost } from './flow-edges.ts';
import { paneIds } from './pane-layout.ts';
import { invalidParams, optionalBooleanParam, optionalCharacterParam, optionalWorkCategoryParam, optionalStringParam, paramsObject, stringParam } from './params.ts';
import {
  BOARD_CALLER_METHODS,
  BOARD_ERROR,
  ORCHESTRATOR_METHODS,
  type Agent,
  type BoardCaller,
  type DaemonMethod,
  type DaemonMethods,
  type HandoffOutcome,
  type OrchestratorAction,
  isOrchestratorRole,
  startedByHand,
  type ReviewPage,
  type ReviewPress,
  BOARD_EVENT_KINDS,
  type BoardEventKind,
} from './protocol.ts';
import type { EventSubscriptions } from './event-subscriptions.ts';
import { RpcMethodError, type RpcHandlers } from './rpc.ts';
import type { SessionHost } from './sessions.ts';
import type { ShellHost } from './shells.ts';
import { flagLeadOf } from './huddles.ts';

/** The queues' methods, `queues.ts`'s. */
type WhiteboardBoardMethod = Extract<keyof DaemonMethods, `board.${string}Whiteboard${string}` | 'board.whiteboardHistory'>;
type QueueMethod = `board.${'new' | 'list' | 'read' | 'change'}${'Queue' | 'Queues'}` | 'board.queueHistory' | 'board.drainQueue';

/**
 * The `board.*` methods here; a question and a plan wait on the user, so `asks.ts` has them, `gate-actions.ts` opening a
 * pull request, `steps.ts` the steps cards, `queues.ts` the queues, `whiteboards.ts` the whiteboards, and `prefab-drafts.ts` a prefab's draft.
 */
type BoardMethods = Pick<
  DaemonMethods,
  Exclude<Extract<keyof DaemonMethods, `board.${string}`>, 'board.ask' | 'board.presentPlan' | 'board.showDoc' | 'board.openPullRequest' | 'board.newSteps' | 'board.readSteps' | 'board.updateSteps' | QueueMethod | 'board.remind' | 'board.readTodos' | 'board.changeTodo' | 'board.draftPrefab' | 'board.draftIntake' | 'board.setIntake' | WhiteboardBoardMethod>
>;

/**
 * `handlers` for connections that may have presented a board token (ADR-0010): once one has, every method outside
 * `BOARD_CALLER_METHODS` refuses it with `BOARD_ERROR.notAllowed`, however it reached the socket (the CLI, its `rpc`,
 * the MCP server), but for `ORCHESTRATOR_METHODS` while `mayOrchestrate` says its session may (ADR-0011): every
 * agent's live session, and the user's side, which each of those methods checks again for the token it is given. No
 * board token changes a setting. A connection that
 * never presents one is the user's, and keeps the whole API.
 */
export function guardBoardCallers<Context extends BoardConnection>(
  handlers: RpcHandlers<DaemonMethods, Context>,
  orchestrators: {
    mayOrchestrate(sessionId: string): boolean;
    /** Why the session may not orchestrate, for the refusal. */
    notOrchestrating(sessionId: string): string;
    /** Hears an orchestrator method refused here, to log the attempt. */
    refused(sessionId: string, method: DaemonMethod, params: unknown, reason: string): void;
  },
): RpcHandlers<DaemonMethods, Context> {
  const guarded: Record<string, (params: unknown, context: Context) => unknown> = {};
  for (const [method, handler] of Object.entries(handlers) as [DaemonMethod, (params: unknown, context: Context) => unknown][]) {
    const orchestrating = ORCHESTRATOR_METHODS.has(method);
    guarded[method] = BOARD_CALLER_METHODS.has(method)
      ? handler
      : (params, context) => {
          const session = context.boardSession;
          if (session === undefined) return handler(params, context);
          if (!(orchestrating && orchestrators.mayOrchestrate(session))) {
            const reason = orchestrating
              ? `${method} is only for an orchestrator. ${orchestrators.notOrchestrating(session)}`
              : `${method} is not open to a session's board token: an agent may read the board, set its own status, ` +
                'hand off, ask the user a question or present a plan, and use the orchestrator commands; nothing more';
            if (orchestrating) orchestrators.refused(session, method, params, reason);
            throw new RpcMethodError(BOARD_ERROR.notAllowed, reason);
          }
          return handler(params, context);
        };
  }
  return guarded as RpcHandlers<DaemonMethods, Context>;
}

/** What `boardCaller` needs to know. */
export interface BoardCallerSources {
  sessions: Pick<SessionHost, 'sessionForBoardToken'>;
  agents: Pick<AgentHost, 'get' | 'fallbackOwner'>;
  shells: Pick<ShellHost, 'list'>;
}

/**
 * Who holds `token`, a session's board token; the connection is that session's from then on. Throws
 * `BOARD_ERROR.unknownToken` for a token no live session holds.
 */
export function boardCaller(sources: BoardCallerSources, token: string, connection: BoardConnection): BoardCaller {
  const sessionId = sources.sessions.sessionForBoardToken(token);
  if (sessionId === undefined) {
    throw new RpcMethodError(BOARD_ERROR.unknownToken, 'unknown board token: no live session holds it');
  }
  connection.boardSession = sessionId;
  const caller = sessionCaller(sources, sessionId);
  if (caller === undefined) throw new RpcMethodError(BOARD_ERROR.unknownToken, 'unknown board token: its session has no tile');
  return caller;
}

/**
 * Whether `sessionId` is the agent's own live session, which speaks as the agent (`BoardCaller.side`); any other session
 * that speaks for its tile (its ended pane's shell, a tab in its window) is on the user's side.
 */
export function isOwnLiveSession(agent: Pick<Agent, 'sessionId' | 'endedAt'>, sessionId: string): boolean {
  return agent.sessionId === sessionId && agent.endedAt === null;
}

/**
 * Whether `agent` leads a crew, and so is told how to run one (`BoardCaller.leads`): an orchestrator, the Captain or a
 * huddle's chat; an agent the user started by hand in no role; or one that has started agents already. It says only
 * what the agent is told: every live agent may still orchestrate (ADR-0011).
 */
export function leadsCrew(agent: Agent, agents: Pick<AgentHost, 'hasCrew'>): boolean {
  if (isOrchestratorRole(agent.roleName) || agent.master || agent.huddleChat) return true;
  if (agent.role === null && startedByHand(agent)) return true;
  return agents.hasCrew(agent.sessionId);
}

/** `caller` with whether it leads a crew (`BoardCaller.leads`), which only `board.identify` answers. */
function withLeads(caller: BoardCaller, agents: Pick<AgentHost, 'get' | 'hasCrew'>): BoardCaller {
  if (caller.side === 'user') return { ...caller, leads: true };
  const agent = caller.orchestrates ? agents.get(caller.tileId) : undefined;
  return { ...caller, leads: agent !== undefined && leadsCrew(agent, agents) };
}

/**
 * The tile the live session `sessionId` speaks for, as `boardCaller` says; undefined for a session with none. Only an
 * agent's own live session acts as the agent; every other acts for the user, reaching every agent.
 */
export function sessionCaller(sources: Omit<BoardCallerSources, 'sessions'>, sessionId: string): BoardCaller | undefined {
  const { agents, shells } = sources;
  const user = { side: 'user', orchestrates: true } as const;
  // An ended agent's pane drops into a shell: that shell speaks for its agent's tile, on the user's side. The agent's
  // own session is the agent's, ended or not: a connection it identified on never turns into the user's.
  const agent = agents.get(agents.fallbackOwner(sessionId) ?? sessionId);
  if (agent !== undefined) {
    const own = sessionId === agent.sessionId;
    const side = own ? ({ side: 'agent' as const, orchestrates: isOwnLiveSession(agent, sessionId) }) : user;
    return { sessionId, kind: 'agent', tileId: agent.sessionId, name: agent.name, zoneId: agent.zoneId, boardId: agent.boardId, ...side };
  }
  const all = shells.list();
  const holder = all.find((candidate) => paneIds(candidate.layout).includes(sessionId));
  // A pane in a tab speaks for the tab's owner: a shell tile's tile, or an agent's.
  const owner = holder?.owner;
  if (owner?.kind === 'agent') {
    const tabOf = agents.get(owner.id);
    return tabOf === undefined ? undefined : { sessionId, kind: 'agent', tileId: tabOf.sessionId, name: tabOf.name, zoneId: tabOf.zoneId, boardId: tabOf.boardId, ...user };
  }
  const shell = owner?.kind === 'shell' ? all.find((candidate) => candidate.id === owner.id) : holder;
  if (shell !== undefined) return { sessionId, kind: 'shell', tileId: shell.id, name: shell.name, zoneId: shell.zoneId, boardId: shell.boardId, ...user };
  return undefined;
}

/**
 * The agent `connection` speaks as: the one whose own session's board token it presented. Undefined for the app's
 * connection, and for a session that acts for the user (`sessionCaller`): each reads the whole board. Null for a
 * connection whose session the board no longer knows (its agent deleted while its socket stayed open): no one to read
 * as, so nothing kept to a scope is its to read.
 */
export function connectionAgent(sources: Omit<BoardCallerSources, 'sessions'>, connection: BoardConnection): Agent | null | undefined {
  if (connection.boardSession === undefined) return undefined;
  const who = sessionCaller(sources, connection.boardSession);
  if (who === undefined) return null;
  return who.side === 'agent' ? (sources.agents.get(who.tileId) ?? null) : undefined;
}

/** An agent as what a line of the activity log acted on. */
export const agentTarget = (agent: Pick<Agent, 'sessionId' | 'name'> | undefined): { id: string; name: string } | undefined =>
  agent === undefined ? undefined : { id: agent.sessionId, name: agent.name };

/** Writes a line of the activity log (`orchestrator.activity`): who did, or tried (`refused` why), what to whom. */
export type ActivityLogger = (
  actor: Pick<Agent, 'sessionId' | 'name'>,
  action: OrchestratorAction,
  entry: { on?: { id: string; name: string }; detail: string },
  refused?: string,
) => void;

/**
 * The `board.*` RPC handlers (ADR-0010): what the agent-facing CLI and MCP add to the methods the app uses. Each takes
 * the caller's board token and acts as the session holding it, so an agent can set only its own status, and hand off
 * only along its own edges, or to an agent it may act on, named, over a one-off edge, each hand-off
 * logged.
 */
export function boardHandlers<Context extends BoardConnection>(
  options: BoardCallerSources & {
    agents: Pick<AgentHost, 'setStatus' | 'markFinished' | 'get' | 'flag' | 'clearFlag' | 'alert' | 'rest' | 'records' | 'pages' | 'reviews' | 'announce' | 'hasCrew'>;
    flowEdges: Pick<FlowEdgeHost, 'handOffExplicitly'>;
    logActivity: ActivityLogger;
    /** Throws unless the agent may name `to` in a hand-off with no edge to it (`OrchestratorHost.checkHandoffTarget`). */
    checkHandoffTarget(from: string, to: string): void;
    /**
     * A hand-off from `from` starts; the function it returns is told each agent the hand-off reached: delivered, or
     * queued for the end of its turn, never held, checking or skipped. One still checked is told once it settles.
     */
    handingOff?(from: string): (to: string) => void;
    /** Asks gh for the agent's pull requests now: one it just recorded may be on a branch gh wasn't asked about. */
    refreshPullRequests?(sessionId: string): Promise<void>;
    /** The agents' event subscriptions. */
    events: Pick<EventSubscriptions, 'kinds' | 'subscribe' | 'unsubscribe'>;
    /** The agent answers a press of its review page's button (`ReviewPresses.reply`). */
    reviewReply(sessionId: string, params: Record<string, unknown>): ReviewPress;
    /** An agent wrote this review page: the commit it was written on is read, without the write waiting for it. */
    reviewWritten(page: ReviewPage): void;
  },
): RpcHandlers<BoardMethods, Context> {
  const { agents } = options;
  const caller = (params: Record<string, unknown>, connection: Context): BoardCaller =>
    boardCaller(options, stringParam(params, 'token'), connection);

  /** A handover it handed off with is one of its hand-off docs: recorded, unless it is no file of its worktree's. */
  const recordHandover = (sessionId: string, handover: string) => {
    const me = agents.get(sessionId);
    if (me === undefined) return;
    try {
      const { on, record } = recordFor({ ...me, cwd: me.worktree }, { kind: 'doc', path: checkPayloadPath(handover) }, agents);
      agents.records.put(on, record);
      agents.announce(on);
    } catch {
      // Its hand-off said why the file couldn't be read.
    }
  };

  /** The name of the crew member `via`, whose flag the orchestrator `me` passes on to the user. */
  const viaName = (me: string, via: string): string => {
    const crew = agents.get(via);
    if (crew === undefined || (crew.spawnedBy !== me && flagLeadOf(crew) !== me)) {
      throw invalidParams(`${via} is not an agent you started or a helper of your huddle: via names the crew member whose flag you pass on`);
    }
    return crew.name;
  };

  /** The live agent calling to change its own subscriptions, and the kinds it names, if any. */
  const subscriber = (params: unknown, connection: Context) => {
    const p = paramsObject(params);
    const who = caller(p, connection);
    const me = who.kind === 'agent' ? agents.get(who.tileId) : undefined;
    if (me === undefined || !isOwnLiveSession(me, who.sessionId)) {
      throw invalidParams("only a live agent subscribes to events, from its own session: not a shell, nor an ended agent's shell");
    }
    const { kinds } = p;
    if (kinds !== undefined && !(Array.isArray(kinds) && kinds.every((kind) => (BOARD_EVENT_KINDS as readonly unknown[]).includes(kind)))) {
      throw invalidParams(`kinds must be a list of ${BOARD_EVENT_KINDS.join(', ')}`);
    }
    return { sessionId: me.sessionId, kinds: kinds as BoardEventKind[] | undefined };
  };

  return {
    'board.identify': (params, connection) => withLeads(caller(paramsObject(params), connection), agents),
    'board.setStatus': (params, connection) => {
      const p = paramsObject(params);
      const who = caller(p, connection);
      if (who.kind !== 'agent') throw invalidParams('only an agent has a status; this is a shell tile');
      return agents.setStatus(who.tileId, {
        summary: optionalStringParam(p, 'summary') ?? null,
        progress: p.progress === undefined ? null : (p.progress as number),
        done: optionalBooleanParam(p, 'done') ?? false,
        character: optionalCharacterParam(p),
        category: optionalWorkCategoryParam(p),
        purpose: optionalStringParam(p, 'description'),
      });
    },
    'board.record': (params, connection) => {
      const p = paramsObject(params);
      const who = caller(p, connection);
      const me = who.kind === 'agent' ? agents.get(who.tileId) : undefined;
      if (me === undefined) throw invalidParams('only an agent keeps records; this is a shell tile');
      const { on, record } = recordFor(me, recordParams(p), agents);
      const recorded = agents.records.put(on, record);
      agents.announce(on);
      // A doc for its orchestrator is one of its own too.
      if (record.kind === 'doc' && on !== me.sessionId) {
        agents.records.put(me.sessionId, { ...record, from: null });
        agents.announce(me.sessionId);
      }
      if (record.kind === 'pr') void options.refreshPullRequests?.(on).catch(() => {});
      return recorded;
    },
    'board.unpin': (params, connection) => {
      const p = paramsObject(params);
      const who = caller(p, connection);
      const me = who.kind === 'agent' ? agents.get(who.tileId) : undefined;
      if (me === undefined) throw invalidParams('only an agent keeps records; this is a shell tile');
      const ref = pinRefParams(p);
      const { on, key } = unpinFor(me, ref, agents);
      const removed = agents.records.remove(on, 'pin', key);
      if (removed === undefined) throw invalidParams(`no pin ${ref.label ?? ref.url ?? ref.path} on ${on === me.sessionId ? 'your sidebar' : "your orchestrator's sidebar that you pinned there"}`);
      agents.announce(on);
      return removed;
    },
    'board.setPage': (params, connection) => {
      const p = paramsObject(params);
      const who = caller(p, connection);
      const me = who.kind === 'agent' ? agents.get(who.tileId) : undefined;
      if (me === undefined) throw invalidParams('only an agent has a page; this is a shell tile');
      if (p.page === undefined) throw invalidParams('give a page, or null to clear it');
      if (p.page === null) {
        if (!agents.pages.clear(me.sessionId)) throw invalidParams('you have no page to clear');
        agents.announce(me.sessionId);
        return null;
      }
      const page = agents.pages.put(me.sessionId, pageFor(me.cwd, p.page));
      agents.announce(me.sessionId);
      return page;
    },
    'board.setReview': (params, connection) => {
      const p = paramsObject(params);
      const who = caller(p, connection);
      const me = who.kind === 'agent' ? agents.get(who.tileId) : undefined;
      if (me === undefined) throw invalidParams('only an agent writes a review page; this is a shell tile');
      const { pr, agent, clear, ...rest } = p;
      const review = Object.fromEntries(Object.entries(rest).filter(([key]) => key !== 'token'));
      if (agent !== undefined && !namesSelf(agent, me.sessionId, who.tileId, me.name)) {
        throw invalidParams(`only an agent writes its own review page; ${String(agent)} is not you`);
      }
      const key = reviewPullRequest(pr, agents.records.of(me.sessionId));
      if (clear !== undefined && clear !== false) {
        if (clear !== true) throw invalidParams('clear must be true or false');
        if (Object.keys(review).length > 0) throw invalidParams(`clear takes only pr; leave out ${Object.keys(review).join(', ')}`);
        if (!agents.reviews.clear(me.sessionId, key)) throw invalidParams(`you have no review page of ${key} to clear`);
        return null;
      }
      const written = agents.reviews.put(me.sessionId, key, reviewFor(me.cwd, review));
      options.reviewWritten(written);
      return written;
    },
    'board.reviewReply': (params, connection) => {
      const p = paramsObject(params);
      const who = caller(p, connection);
      const me = who.kind === 'agent' ? agents.get(who.tileId) : undefined;
      if (me === undefined) throw invalidParams('only an agent answers a press of its review page; this is a shell tile');
      return options.reviewReply(me.sessionId, p);
    },
    'board.needsYou': (params, connection) => {
      const p = paramsObject(params);
      const who = caller(p, connection);
      const me = who.kind === 'agent' ? agents.get(who.tileId) : undefined;
      if (me === undefined || !isOwnLiveSession(me, who.sessionId)) {
        throw invalidParams("only a live agent flags for a look, from its own session: not a shell, nor an ended agent's shell");
      }
      const run = optionalStringParam(p, 'run');
      if (optionalBooleanParam(p, 'clear') === true) {
        if (run !== undefined) throw invalidParams('clear takes no run: a command goes with a flag');
        return agents.clearFlag(me.sessionId);
      }
      const via = optionalStringParam(p, 'via');
      return agents.flag(me.sessionId, stringParam(p, 'reason'), via === undefined ? null : viaName(me.sessionId, via), run === undefined ? {} : { run });
    },
    'board.subscribe': (params, connection) => {
      const { sessionId, kinds } = subscriber(params, connection);
      return kinds === undefined ? options.events.kinds(sessionId) : options.events.subscribe(sessionId, kinds);
    },
    'board.unsubscribe': (params, connection) => {
      const { sessionId, kinds } = subscriber(params, connection);
      return options.events.unsubscribe(sessionId, kinds);
    },
    'board.alert': (params, connection) => {
      const p = paramsObject(params);
      const who = caller(p, connection);
      const me = who.kind === 'agent' ? agents.get(who.tileId) : undefined;
      if (me === undefined || !isOwnLiveSession(me, who.sessionId)) {
        throw invalidParams("only a live agent alerts the user, from its own session: not a shell, nor an ended agent's shell");
      }
      return agents.alert(me.sessionId, stringParam(p, 'line'), optionalStringParam(p, 'link') ?? null);
    },
    'board.rest': (params, connection) => {
      const p = paramsObject(params);
      const who = caller(p, connection);
      const me = who.kind === 'agent' ? agents.get(who.tileId) : undefined;
      if (me === undefined || !isOwnLiveSession(me, who.sessionId)) {
        throw invalidParams("only a live agent rests, from its own session: not a shell, nor an ended agent's shell");
      }
      return agents.rest(me.sessionId, stringParam(p, 'line'));
    },
    'board.handoff': async (params, connection) => {
      const p = paramsObject(params);
      const who = caller(p, connection);
      const actor = { sessionId: who.tileId, name: who.name };
      const to = optionalStringParam(p, 'to');
      const target = to === undefined ? undefined : agents.get(to);
      const reached = options.handingOff?.(who.tileId);
      const logOutcome = (outcome: HandoffOutcome) => {
        const reason = outcome.reason === null ? '' : ` (${outcome.reason})`;
        options.logActivity(actor, 'handoff', { on: agentTarget(agents.get(outcome.to)), detail: `${outcome.name}: ${outcome.outcome}${reason}` });
        if (outcome.outcome === 'delivered' || outcome.outcome === 'queued') reached?.(outcome.to);
      };
      let outcomes;
      try {
        const me = who.kind === 'agent' ? agents.get(who.tileId) : undefined;
        // Its own session's alone: never a shell tile's, an ended agent's shell's, or a tab's in its window.
        if (me === undefined || !isOwnLiveSession(me, who.sessionId)) {
          throw invalidParams('only a live agent hands off, from its own session: not a shell, nor an ended agent\'s shell');
        }
        outcomes = await options.flowEdges.handOffExplicitly(
          me.sessionId,
          {
            message: optionalStringParam(p, 'message'),
            handoverPath: optionalStringParam(p, 'handoverPath'),
            json: p.json,
          },
          to,
          // One still being checked as it answered is logged again once it is delivered, held, queued or skipped.
          logOutcome,
          // A named agent it has no edge to gets a one-off edge, if it may act on it.
          (target) => options.checkHandoffTarget(me.sessionId, target),
        );
      } catch (error) {
        options.logActivity(actor, 'handoff', { on: agentTarget(target), detail: '' }, (error as Error).message);
        throw error;
      }
      for (const outcome of outcomes) logOutcome(outcome);
      const handover = optionalStringParam(p, 'handoverPath');
      if (handover !== undefined) recordHandover(who.tileId, handover);
      // Handing off says its work is finished, however each edge took it.
      agents.markFinished(who.tileId);
      return outcomes;
    },
  };
}

/** Whether `ref` names the calling agent: its session id, its tile id, its name, or its `agent:` short ref. */
function namesSelf(ref: unknown, sessionId: string, tileId: string, name: string): boolean {
  if (typeof ref !== 'string') return false;
  const given = ref.trim();
  if (given === sessionId || given === tileId || given === name) return true;
  const short = /^agent:([0-9a-f]{4,})$/i.exec(given);
  return short !== null && sessionId.toLowerCase().startsWith(short[1]!.toLowerCase());
}
