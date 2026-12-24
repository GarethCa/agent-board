// The board as the agent-facing CLI and MCP see it (ADR-0010): one module both call, over the daemon methods the app
// uses (plus `board.identify` and `board.setStatus`). Refs, resolving them, and each view as text and as JSON.
import { cronWords } from './cron.ts';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { extname, join, resolve as resolvePath, sep } from 'node:path';
import { BOARD_DATA_DIR_ENV, BOARD_SOCKET_ENV, BOARD_TOKEN_ENV } from './board-env.ts';
import type { AskSpec, PlanSpec } from './asks.ts';
import { oneLine } from './terminal-input.ts';
import { helpersOf } from './huddles.ts';
import { connectResilient, DAEMON_RETRY, DaemonClosedError, DaemonRpcError, DaemonUnreachableError, type DaemonClient, type DaemonRetry } from './client.ts';
import { shortCommit } from './gate-rules.ts';
import { daemonPaths, defaultDataDir } from './paths.ts';
import {
  BOARD_ERROR,
  DEFAULT_ASK_WAIT_MS,
  needsYouKind,
  type BoardSummary as BoardRecord,
  FIRST_PROMPT,
  type Agent,
  type CrewPrefab,
  type Crew,
  type CrewReviewer,
  type CrewStop,
  type LibraryPrefab,
  type PrefabMember,
  type AgentRecord,
  type SentToOrchestrator,
  type PlanFormat,
  type PageParams,
  type ReviewParams,
  type ReviewReplyParams,
  type PinRef,
  type RecordParams,
  type SendDelivery,
  type GivenRole,
  roleLabel,
  type BoardCaller,
  type DaemonMethod,
  type CrewEvent,
  type CrewEventKind,
  type Effort,
  HARNESSES,
  HARNESS_LABELS,
  type Harness,
  type HarnessModelList,
  type HarnessModels,
  type OrchestratorActivity,
  type AgentNoteData,
  type BoardItem,
  type Connector,
  type ConnectorEnd,
  FLOW_CONDITION_KINDS,
  type FlowCondition,
  type FlowEdge,
  FLOW_EDGE_TRIGGERS,
  type FlowEdgePayload,
  type FlowEdgeTrigger,
  type HandoffPayload,
  relationOf,
  SECTIONED_SHAPES,
  SHAPE_SECTIONS,
  type ShapeType,
  type Shell,
  statusLine,
  isStatusProgress,
  MAX_STATUS_LENGTH,
  type UsageReading,
  FIVE_HOUR_MINUTES,
  SEVEN_DAY_MINUTES,
  type HarnessUsage,
  usageWindowLength,
  type WaitState,
  type Zone,
  type WorkCategoryParams,
  type HuddleWatchChange,
  type KeptReview,
  type NewAgentsOn,
  type PrefabAssumption,
  type PrefabDraft,
  prefabDraftLink,
  MAX_PREFAB_FILE_BYTES,
  RPC_ERROR,
  type LaunchSettings,
  launchSettingNames,
  ALERT_INTERVAL_MS,
  BOARD_EVENT_KINDS,
  BOARD_EVENT_WORDS,
  type BoardEventKind,
  restsFinished,
  DOCUMENT_EXTENSIONS,
  MAX_PLAN_LENGTH,
} from './protocol.ts';
import { documentFormat } from './document-names.ts';
import { huddleWatchOf, watchesSummary } from './huddle-watches.ts';
import { cutText, plural, tildify } from './text-words.ts';
import { withPlainFile } from './user-files.ts';
import { characterReading, type CharacterReading, type CharacterSet } from './character.ts';
import { WORK_CATEGORY_LABELS, workCategory } from './work-category.ts';
import { parsePrefab, prefabFile, prefabFileName } from './crew-prefabs.ts';
import { minutes, planDecisionText } from './plan-told.ts';
import { removeAskLeftText, removeAskText } from './remove-ask-told.ts';

/** The flags whose MCP argument is named otherwise: `arrange`'s `--place` is `placements`. */
const FLAG_ARGUMENTS: Readonly<Record<string, string>> = { place: 'placements' };

/** A failure to show the user as it is: a bad ref, no daemon, an unknown token. */
/**
 * A refusal or failure to show the caller. `message` is the CLI's; `mcp` is what an MCP tool answers, the same but
 * for its hints, which name a tool and its argument where the CLI's name a command.
 */
export class BoardError extends Error {
  readonly mcp: string;

  constructor(message: string, mcp: string = message) {
    super(message);
    this.mcp = mcp;
  }

  /** A failure that says `say` around its hint, the command on the CLI and the tool in an MCP answer. */
  static hinted(hint: Hint, say: (hint: string) => string): BoardError {
    return new BoardError(say(hint.cli), say(hint.mcp));
  }

  /**
   * A failure whose text names CLI flags (`--size`): an MCP tool's words name the argument instead, `size`
   * (`--handoff-to` is `handoff_to`). For a flag whose argument is named otherwise, give `mcp` too.
   */
  static flagged(message: string, mcp?: string): BoardError {
    const argument = (name: string) => `\`${FLAG_ARGUMENTS[name] ?? name.replaceAll('-', '_')}\``;
    return new BoardError(message, mcp ?? message.replace(/(?<![\w-])--([a-z]+(?:-[a-z]+)*)/g, (_, name: string) => argument(name)));
  }

  /** What `error` says to a caller on `face`: an MCP tool's words for a `BoardError`, else its message. */
  static text(error: Error, face: ReadFace): string {
    return face === 'mcp' && error instanceof BoardError ? error.mcp : error.message;
  }
}

/** A connection to the daemon, and who is calling: the session holding the env's board token, or null outside one. */
export interface BoardSession {
  client: DaemonClient;
  socketPath: string;
  caller: BoardCaller | null;
  /** The env's board token, which `board.*` calls carry. */
  token: string | undefined;
  /** Where its answers are read: the CLI's when unset. An MCP tool's session is `mcp`, for hints that name tools. */
  face?: ReadFace;
  /**
   * The only folders a draft's file, or a plan's, is read from, when the daemon reads it for an agent (the MCP over HTTP). Unset, the
   * caller's own process reads it, which reads what the caller may.
   */
  fileFolders?: readonly string[];
  close(): void;
}

/** Where `session`'s answers are read. */
export function faceOf(session: BoardSession): ReadFace {
  return session.face ?? 'cli';
}

/**
 * Under a test (`VITEST` set, which every child of a test inherits), throws `BoardError` for the app's own daemon, the
 * live board: a test that reached it would act on the user's own agents. Its socket comes from the
 * real home dir, not `$HOME`, which test helpers swap.
 */
export function refuseLiveDaemon(
  socketPath: string,
  processEnv: NodeJS.ProcessEnv = process.env,
  liveSocket: string = daemonPaths(defaultDataDir({ HOME: userInfo().homedir })).socket,
): void {
  if (processEnv.VITEST && socketPath === liveSocket) {
    throw new BoardError(
      `refusing the app's own daemon at ${socketPath} under a test: point the test at its own daemon with AGENT_BOARD_SOCKET or AGENT_BOARD_DATA_DIR.`,
    );
  }
}

/**
 * The methods a call may be made again after its connection dropped unanswered: they read, and change nothing a
 * second try would change twice. `orchestrator.send` and `orchestrator.wake` are safe too with a `key`, by which the
 * daemon knows a call it has had already (`safeToRepeat`).
 */
const REPEATABLE_METHODS: ReadonlySet<DaemonMethod> = new Set<DaemonMethod>([
  'agent.list',
  'agent.refreshBranches',
  'board.identify',
  'board.listQueues',
  'board.listWhiteboards',
  'board.queueHistory',
  'board.readQueue',
  'board.readSteps',
  'board.readTodos',
  'board.readWhiteboard',
  'board.whiteboardHistory',
  'boards.summary',
  'clock.list',
  'clockTemplate.list',
  'connector.list',
  'flowEdge.list',
  'intake.get',
  'intake.items',
  'intake.list',
  'intake.log',
  'intake.proposals',
  'intake.trail',
  'item.list',
  'orchestrator.activity',
  'orchestrator.crews',
  'harness.models',
  'orchestrator.map',
  'orchestrator.prefabs',
  'orchestrator.read',
  'orchestrator.roles',
  'orchestrator.screenshot',
  'orchestrator.wait',
  'shell.list',
  'usage.get',
  'zone.list',
]);

/** Whether a call dropped unanswered may be made again: a read, or a send or wake that carries its key. */
export function safeToRepeat(method: DaemonMethod, params: unknown): boolean {
  if (method === 'orchestrator.send' || method === 'orchestrator.wake') return typeof (params as { key?: unknown } | undefined)?.key === 'string';
  return REPEATABLE_METHODS.has(method);
}

/** What the CLI or a tool says when no daemon answered for the whole retry budget. */
function unreachable(env: NodeJS.ProcessEnv, error: DaemonUnreachableError): BoardError {
  const waited = `for ${Math.round(error.budgetMs / 1000)} s (${error.reason})`;
  // In a session the daemon ran when it started: it is likely restarting, or was quit.
  return new BoardError(
    env[BOARD_SOCKET_ENV]
      ? `the agent-board daemon did not answer at ${error.socketPath} ${waited}: is the app running? If your shell is sandboxed, use the agent-board MCP tools instead.`
      : `agent-board isn't running: no daemon answered at ${error.socketPath} ${waited}. Open the app first.`,
  );
}

/**
 * Connects to the daemon of the session's env (`AGENT_BOARD_SOCKET`), else of `$AGENT_BOARD_DATA_DIR`, else of the
 * app's own data dir, and finds out who holds the env's board token. Never starts a daemon, but waits out one that is
 * restarting (`retry`): the connection is tried again while its socket is missing or refused, and a read, or a keyed
 * send, whose connection drops is made again over a fresh one. Throws `BoardError` when none answers in that time, or
 * the token is one no live session holds.
 */
export async function openBoardSession(env: NodeJS.ProcessEnv = process.env, retry: DaemonRetry = DAEMON_RETRY): Promise<BoardSession> {
  const socketPath = env[BOARD_SOCKET_ENV] || daemonPaths(env[BOARD_DATA_DIR_ENV] || defaultDataDir(env)).socket;
  refuseLiveDaemon(socketPath);
  let resilient: DaemonClient;
  try {
    resilient = await connectResilient(socketPath, { retry, safeToRepeat });
  } catch (error) {
    if (error instanceof DaemonUnreachableError) throw unreachable(env, error);
    // In a session the daemon certainly runs: what stops the connection is likely the shell's sandbox (Codex's).
    throw new BoardError(
      env[BOARD_SOCKET_ENV]
        ? `can't reach the agent-board daemon at ${socketPath}. If your shell is sandboxed, use the agent-board MCP tools instead.`
        : `agent-board isn't running: no daemon answers at ${socketPath}. Open the app first.`,
    );
  }
  let closing = false;
  const client: DaemonClient = {
    ...resilient,
    close: () => {
      closing = true;
      resilient.close();
    },
    call: (async (method: DaemonMethod, ...params: unknown[]) => {
      try {
        return await (resilient.call as (method: DaemonMethod, params?: unknown) => Promise<unknown>)(method, params[0]);
      } catch (error) {
        if (error instanceof DaemonUnreachableError) throw unreachable(env, error);
        // A change dropped unanswered is never made again, as a second try could make it twice: said plainly.
        if (error instanceof DaemonClosedError && !closing) {
          throw new BoardError(
            `the agent-board daemon closed the connection before it answered ${method}: it may or may not have been done. Check with \`agent-board list\` before trying again.`,
          );
        }
        throw error;
      }
    }) as DaemonClient['call'],
  };
  const token = env[BOARD_TOKEN_ENV] || undefined;
  let caller: BoardCaller | null = null;
  if (token !== undefined) {
    try {
      caller = await client.call('board.identify', { token });
    } catch (error) {
      client.close();
      if (error instanceof DaemonRpcError && error.code === BOARD_ERROR.unknownToken) {
        throw new BoardError(`${BOARD_TOKEN_ENV} is not a live session's board token: ${error.message}`);
      }
      throw error;
    }
  }
  return { client, socketPath, caller, token, close: () => client.close() };
}

/** Everything on the board the CLI shows. */
export interface Board {
  zones: Zone[];
  agents: Agent[];
  shells: Shell[];
  edges: FlowEdge[];
  items: BoardItem[];
  /** The board's connectors: annotation lines, and a diagram's relations. */
  connectors: Connector[];
}

export async function readBoard(client: DaemonClient): Promise<Board> {
  // The board shows where each agent's worktree is now: it may have renamed its branch since a hook last said so.
  await client.call('agent.refreshBranches');
  const [zones, agents, shells, edges, items, connectors] = await Promise.all([
    client.call('zone.list'),
    client.call('agent.list'),
    client.call('shell.list'),
    client.call('flowEdge.list'),
    client.call('item.list'),
    client.call('connector.list'),
  ]);
  // An agent's tabs are its own, not shell tiles on the board.
  return { zones, agents, shells: shells.filter((shell) => shell.owner === null), edges, items, connectors };
}

/**
 * The board, with the items on the caller's huddle's own board as well: what the card commands (queue, steps, to-do)
 * resolve a ref or title on, so a huddle's agents reach a card on their huddle's board as one on the main board.
 */
export async function readCards(session: Pick<BoardSession, 'client' | 'caller'>): Promise<Board> {
  const board = await readBoard(session.client);
  const huddle = callerHuddle(board, session.caller);
  return huddle === null ? board : { ...board, items: [...board.items, ...(await session.client.call('item.list', { huddle }))] };
}

/**
 * The board, with the items on every huddle's own board as well: what the layout commands (move, note, shape) resolve a
 * ref on, so an agent moves or edits a note wherever it is, as it moves any tile.
 */
export async function readEveryBoard(client: DaemonClient): Promise<Board> {
  const board = await readBoard(client);
  const huddles = board.agents.filter((agent) => agent.huddleChat).map((agent) => agent.sessionId);
  const nested = await Promise.all(huddles.map((huddle) => client.call('item.list', { huddle })));
  return { ...board, items: [...board.items, ...nested.flat()] };
}

/** The huddle whose own board the caller is on: its own if it is a huddle's chat, its chat's if it is a helper. */
export function callerHuddle(board: Board, caller: BoardCaller | null): string | null {
  if (caller?.kind !== 'agent') return null;
  const agent = board.agents.find((each) => each.sessionId === caller.sessionId);
  if (agent === undefined) return null;
  return agent.huddleChat ? agent.sessionId : agent.huddle;
}

export const REF_KINDS = ['zone', 'agent', 'shell', 'edge', 'item', 'connector'] as const;
export type RefKind = (typeof REF_KINDS)[number];

/** Something a ref names. */
export type BoardObject =
  | { kind: 'zone'; zone: Zone }
  | { kind: 'agent'; agent: Agent }
  | { kind: 'shell'; shell: Shell }
  | { kind: 'edge'; edge: FlowEdge }
  | { kind: 'item'; item: BoardItem }
  | { kind: 'connector'; connector: Connector };

/** The fewest characters of an id a ref shows, however few would tell it apart. */
const MIN_REF_LENGTH = 4;

/**
 * Refs for everything on the board: `<kind>:<the shortest start of its id, at least four characters, that no other of
 * its kind shares>`, like git's short hashes. They stay the same while the board does, and lengthen only when an id
 * that starts the same way appears.
 */
export class BoardRefs {
  readonly board: Board;
  private readonly refs = new Map<string, string>();

  /** With `shared`, its refs, worked out on every board, so a ref reads the same in a list of one board as of all. */
  constructor(board: Board, shared?: BoardRefs) {
    this.board = board;
    if (shared !== undefined) {
      this.refs = shared.refs;
      return;
    }
    for (const kind of REF_KINDS) {
      const ids = this.objects(kind).map(idOf);
      for (const id of ids) {
        let length = Math.min(MIN_REF_LENGTH, id.length);
        while (length < id.length && ids.some((other) => other !== id && other.startsWith(id.slice(0, length)))) length++;
        this.refs.set(`${kind}:${id}`, `${kind}:${id.slice(0, length)}`);
      }
    }
  }

  /**
   * The same refs over only what is on board `boardId`: its zones, agents, shells and items (a huddle board's too), the
   * edges between its agents, and the connectors with an end on it (a line never joins two boards, ADR-0030).
   */
  on(boardId: string): BoardRefs {
    const { zones, agents, shells, edges, items, connectors } = this.board;
    const onIt = <T extends { boardId: string }>(rows: T[]) => rows.filter((row) => row.boardId === boardId);
    const here = { zones: onIt(zones), agents: onIt(agents), shells: onIt(shells), items: onIt(items) };
    const ids = new Set<string>([
      ...here.zones.map((zone) => zone.id),
      ...here.agents.map((agent) => agent.sessionId),
      ...here.shells.map((shell) => shell.id),
      ...here.items.map((item) => item.id),
    ]);
    return new BoardRefs(
      {
        ...here,
        edges: edges.filter((edge) => ids.has(edge.from) || ids.has(edge.to)),
        connectors: connectors.filter((connector) => ids.has(connector.from.id) || ids.has(connector.to.id)),
      },
      this,
    );
  }

  /** The ref of the object `id` of `kind`, or its id as is for one not on the board. */
  of(kind: RefKind, id: string): string {
    return this.refs.get(`${kind}:${id}`) ?? `${kind}:${id}`;
  }

  /** The objects of `kind`. */
  objects(kind: RefKind): BoardObject[] {
    const { zones, agents, shells, edges, items, connectors } = this.board;
    switch (kind) {
      case 'zone':
        return zones.map((zone) => ({ kind, zone }));
      case 'agent':
        return agents.map((agent) => ({ kind, agent }));
      case 'shell':
        return shells.map((shell) => ({ kind, shell }));
      case 'edge':
        return edges.map((edge) => ({ kind, edge }));
      case 'item':
        return items.map((item) => ({ kind, item }));
      case 'connector':
        return connectors.map((connector) => ({ kind, connector }));
    }
  }

  refOf(object: BoardObject): string {
    return this.of(object.kind, idOf(object));
  }

  /**
   * What `text` names: `<kind>:<start of id>` or `<kind>:<name>`, a whole id, a unique name of a zone, agent or shell,
   * or `me` for the caller's tile. Throws `BoardError` for nothing, or for more than one thing.
   */
  resolve(text: string, caller: BoardCaller | null): BoardObject {
    const wanted = text.trim();
    if (wanted === 'me') {
      if (caller === null) throw new BoardError('`me` means your own tile, and you are not in an agent-board session.');
      return this.resolve(`${caller.kind}:${caller.tileId}`, null);
    }
    const matches = this.matching(wanted);
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) throw this.ambiguous(wanted, matches);
    throw BoardError.hinted(HINTS.board, (hint) => `nothing on the board is called ${JSON.stringify(wanted)}. ${hint} lists what is.`);
  }

  /**
   * What on the board `text` (not `me`) names, as `resolve` reads it: a whole id, else `<kind>:<start of id>`, else a name.
   * Empty for nothing; more than one when it is ambiguous.
   */
  matching(text: string): BoardObject[] {
    const wanted = text.trim();
    const colon = wanted.indexOf(':');
    const kind = colon === -1 ? undefined : (REF_KINDS as readonly string[]).includes(wanted.slice(0, colon)) ? (wanted.slice(0, colon) as RefKind) : undefined;
    const rest = kind === undefined ? wanted : wanted.slice(colon + 1);
    const kinds = kind === undefined ? REF_KINDS : [kind];
    const all = kinds.flatMap((each) => this.objects(each));
    const byId = all.filter((object) => idOf(object) === rest);
    if (byId.length === 1) return byId;
    if (kind !== undefined && rest !== '') {
      const byPrefix = all.filter((object) => idOf(object).startsWith(rest));
      if (byPrefix.length > 0) return byPrefix;
    }
    return all.filter((object) => nameOf(object)?.toLowerCase() === rest.toLowerCase());
  }

  private ambiguous(wanted: string, matches: BoardObject[]): BoardError {
    const listed = matches.map((object) => `  ${this.refOf(object)}  ${describeObject(object)}`).join('\n');
    return new BoardError(`${JSON.stringify(wanted)} could be any of ${matches.length} things; use a ref:\n${listed}`);
  }
}

function idOf(object: BoardObject): string {
  switch (object.kind) {
    case 'zone':
      return object.zone.id;
    case 'agent':
      return object.agent.sessionId;
    case 'shell':
      return object.shell.id;
    case 'edge':
      return object.edge.id;
    case 'item':
      return object.item.id;
    case 'connector':
      return object.connector.id;
  }
}

function nameOf(object: BoardObject): string | undefined {
  if (object.kind === 'zone') return object.zone.name;
  if (object.kind === 'agent') return object.agent.name;
  if (object.kind === 'shell') return object.shell.name;
  return undefined;
}

/** A few words saying what the object is. */
function describeObject(object: BoardObject): string {
  switch (object.kind) {
    case 'zone':
      return `${object.zone.kind === 'unbound' ? 'group' : 'zone'} ${object.zone.name}`;
    case 'agent':
      return `agent ${object.agent.name} (${object.agent.state})`;
    case 'shell':
      return `shell ${object.shell.name}`;
    case 'edge':
      return 'edge';
    case 'item':
      return `${object.item.kind} ${JSON.stringify(cut(itemText(object.item), 40))}`;
    case 'connector':
      return `connector ${relationOf(object.connector) ?? 'with ends of its own'}`;
  }
}

/** A view of the board, as the CLI prints it and as its `--json`. */
export interface BoardView {
  text: string;
  json: unknown;
}

/** `~` for the home directory at the start of a path. */
function tilde(path: string): string {
  return tildify(path, homedir());
}

function cut(text: string, length: number): string {
  return cutText(text.replace(/\s+/g, ' ').trim(), length);
}

function itemText(item: BoardItem): string {
  const data = item.data as Record<string, unknown>;
  if (item.kind === 'link') return String(data.title ?? data.url ?? '');
  if (item.kind === 'issue') return `${String(data.id ?? '')} ${String(data.title ?? '')}`.trim();
  if (item.kind === 'clock') return `${cronWords(String(data.cron ?? ''))}: ${String(data.prompt ?? '')}`;
  if (item.kind === 'crew') return String(data.title ?? '');
  return typeof data.text === 'string' ? data.text : '';
}

/** An item of the board, or of a whiteboard. */
type Drawn = { kind: string; data: BoardItem['data'] };

/** A shape's kind, and its sections (a class's attributes and methods), a line each; none for another item. */
function shapeOf(item: Drawn): { shape: string; sections: { name: string; lines: string[] }[] } | undefined {
  if (item.kind !== 'shape') return undefined;
  const data = item.data as Record<string, unknown>;
  const shape = typeof data.shape === 'string' ? data.shape : 'rectangle';
  const sections = SECTIONED_SHAPES.includes(shape as ShapeType)
    ? SHAPE_SECTIONS.map((name) => ({ name, lines: typeof data[name] === 'string' && data[name] !== '' ? (data[name] as string).split('\n') : [] }))
    : [];
  return { shape, sections };
}

/** A count of a shape's sections' lines, as its one-line summary gives them: `2 attributes, 1 method`. */
function sectionCounts(sections: { name: string; lines: string[] }[]): string {
  return sections.map(({ name, lines }) => plural(lines.length, name.replace(/s$/, ''))).join(', ');
}

/**
 * A class's sections as `show` and `zone map` print them: each under a rule line, a line each; none for another item.
 * With `limit`, each line is cut to `width` characters and each section to its first `lines`, saying how many more.
 */
export function shapeSectionLines(item: Drawn, limit?: { lines: number; width: number }): string[] {
  return (shapeOf(item)?.sections ?? []).flatMap(({ name, lines }) => {
    const shown = limit === undefined ? lines : lines.slice(0, limit.lines).map((line) => cut(line, limit.width));
    const more = lines.length - shown.length;
    return [`── ${name}`, ...(lines.length === 0 ? ['(none)'] : shown), ...(more > 0 ? [`… and ${more} more`] : [])];
  });
}

/** The agent that wrote an agent note, by ref and name; undefined for any other item. */
function writtenBy(refs: BoardRefs, item: BoardItem): string | undefined {
  if (item.kind !== 'agent-note') return undefined;
  const agent = (item.data as Partial<AgentNoteData>).agent;
  return agent === undefined ? undefined : `${refs.of('agent', agent.sessionId)} ${agent.name}`;
}

/** Where a zone points: its repo, its folder in one, or nothing for a group (with its default repo, if any). */
function zoneWhere(zone: Zone): string {
  if (zone.clone !== null) return `group, cloning ${zone.clone.repo}`;
  if (zone.kind === 'unbound') return zone.defaultRepo === null ? 'group' : `group, default repo ${tilde(zone.defaultRepo)}`;
  if (zone.kind === 'folder') return `folder ${zone.folder} of ${tilde(zone.repoRoot!)}`;
  return `repo ${tilde(zone.repoRoot!)}`;
}

/** What an agent's tile says it does: its status if it set one, else its task. */
function agentDoing(agent: Agent): string {
  if (agent.status !== null) {
    return statusLine(agent.status);
  }
  return agent.description === '' ? 'no task yet' : `task: ${cut(agent.description, 80)}`;
}

/** The shell's folder now: its first pane's. */
function shellFolder(shell: Shell): string {
  const first = Object.values(shell.paneFolders)[0];
  return tilde(first ?? shell.cwd);
}

function zoneJson(refs: BoardRefs, zone: Zone) {
  return {
    ref: refs.of('zone', zone.id),
    id: zone.id,
    name: zone.name,
    kind: zone.kind === 'unbound' ? 'group' : zone.kind,
    repoRoot: zone.repoRoot,
    folder: zone.folder,
    defaultRepo: zone.defaultRepo,
    tracker: zone.tracker,
  };
}

function agentJson(refs: BoardRefs, agent: Agent, caller: BoardCaller | null) {
  return {
    ref: refs.of('agent', agent.sessionId),
    id: agent.sessionId,
    kind: 'agent' as const,
    name: agent.name,
    you: isCaller(caller, 'agent', agent.sessionId),
    zone: agent.zoneId === null ? null : refs.of('zone', agent.zoneId),
    harness: agent.harness,
    model: agent.model,
    // Names alone: their values may be secrets.
    launchSettings: agent.launchSettings,
    role: agent.role,
    roleName: agent.roleName,
    reviews: agent.reviews,
    state: agent.state,
    status: agent.status,
    workFinishedAt: agent.workFinishedAt,
    workCategory: agent.workCategory,
    task: agent.description,
    repoRoot: agent.repoRoot,
    branch: agent.branch,
    worktree: agent.worktree,
    issue: agent.issue,
    pullRequests: agent.pullRequests.map(({ number, url, state }) => ({ number, url, state })),
    spawnedBy: agent.spawnedBy === null ? null : refs.of('agent', agent.spawnedBy),
    huddleChat: agent.huddleChat,
    huddle: agent.huddle === null ? null : refs.of('agent', agent.huddle),
    orphanedFrom: agent.orphanedFrom === null ? null : { ref: refs.of('agent', agent.orphanedFrom.sessionId), name: agent.orphanedFrom.name },
  };
}

function shellJson(refs: BoardRefs, shell: Shell, caller: BoardCaller | null) {
  return {
    ref: refs.of('shell', shell.id),
    id: shell.id,
    kind: 'shell' as const,
    name: shell.name,
    you: isCaller(caller, 'shell', shell.id),
    zone: shell.zoneId === null ? null : refs.of('zone', shell.zoneId),
    folder: Object.values(shell.paneFolders)[0] ?? shell.cwd,
    panes: Object.keys(shell.paneFolders).length,
  };
}

function itemJson(refs: BoardRefs, item: BoardItem) {
  const shape = shapeOf(item);
  return {
    ref: refs.of('item', item.id),
    id: item.id,
    kind: item.kind,
    zone: item.zoneId === null ? null : refs.of('zone', item.zoneId),
    text: itemText(item),
    ...(shape === undefined ? {} : { shape: shape.shape, ...Object.fromEntries(shape.sections.map(({ name, lines }) => [name, lines])) }),
    ...(item.kind === 'link' || item.kind === 'issue' ? { url: (item.data as { url?: string }).url ?? null } : {}),
    ...(item.kind === 'agent-note' ? { by: refs.of('agent', (item.data as unknown as AgentNoteData).agent.sessionId) } : {}),
  };
}

function edgeJson(refs: BoardRefs, edge: FlowEdge) {
  return {
    ref: refs.of('edge', edge.id),
    id: edge.id,
    from: refs.of('agent', edge.from),
    to: refs.of('agent', edge.to),
    trigger: edge.trigger,
    payload: edge.payload,
    path: edge.path,
    conditions: edge.conditions,
    deliverAs: edge.deliverAs,
    paused: edge.paused,
    held: edge.held,
    queued: edge.queued,
    lastDelivery: edge.lastDelivery,
    deliveries: edge.deliveries,
    madeBy: edge.madeBy === null ? null : refs.of('agent', edge.madeBy),
  };
}

function isCaller(caller: BoardCaller | null, kind: 'agent' | 'shell', id: string): boolean {
  return caller !== null && caller.kind === kind && caller.tileId === id;
}

const YOU = '  ← you';

/** What sits typed and unsent at the agent's prompt, as its line's state says it (`, first prompt not sent`), or nothing. */
function unsentLabel(agent: Agent): string {
  if (agent.unsent === null) return '';
  const what = agent.unsent === FIRST_PROMPT ? 'first prompt' : `${agent.unsent.charAt(0).toLowerCase()}${agent.unsent.slice(1)}`;
  return `, ${what} not sent`;
}

/** An agent in a line. `helpers`, for a huddle's chat, is how many helpers its huddle has. */
function agentLine(refs: BoardRefs, agent: Agent, caller: BoardCaller | null, helpers?: number): string {
  const you = isCaller(caller, 'agent', agent.sessionId) ? YOU : '';
  const finished = agent.workFinishedAt === null ? '' : ', finished';
  const role = roleLabel(agent);
  const huddle = agent.huddleChat ? `  (huddle, ${plural(helpers ?? 0, 'helper')})` : '';
  return `${refs.of('agent', agent.sessionId)}  ${agent.name}  [${agent.state}${finished}${unsentLabel(agent)}]${role === null ? '' : `  (${role})`}${huddle}  ${agentDoing(agent)}${you}`;
}

/** What marks a helper's line, under its huddle's chat. */
const HELPER_MARK = '  └ ';

/**
 * The agents in lines, each huddle's helpers under its chat: those whose chat isn't among `agents` keep their place.
 * `tail` ends each line.
 */
function agentLines(refs: BoardRefs, agents: readonly Agent[], caller: BoardCaller | null, tail: (agent: Agent) => string = () => ''): string[] {
  const chats = new Set(agents.filter((agent) => agent.huddleChat).map((agent) => agent.sessionId));
  const nested = (agent: Agent) => agent.huddle !== null && chats.has(agent.huddle);
  return agents.flatMap((agent) => {
    if (nested(agent)) return [];
    const helpers = agent.huddleChat ? helpersOf(agents, agent.sessionId) : [];
    return [
      `${agentLine(refs, agent, caller, helpersOf(refs.board.agents, agent.sessionId).length)}${tail(agent)}`,
      ...helpers.map((helper) => `${HELPER_MARK}${agentLine(refs, helper, caller)}${tail(helper)}`),
    ];
  });
}

function shellLine(refs: BoardRefs, shell: Shell, caller: BoardCaller | null): string {
  const you = isCaller(caller, 'shell', shell.id) ? YOU : '';
  return `${refs.of('shell', shell.id)}  ${shell.name}  [shell]  in ${shellFolder(shell)}${you}`;
}

export function itemLine(refs: BoardRefs, item: BoardItem): string {
  const text = itemText(item);
  const by = writtenBy(refs, item);
  const shape = shapeOf(item);
  const kind = shape === undefined ? item.kind : `shape ${shape.shape}`;
  const sections = shape === undefined || shape.sections.length === 0 ? '' : `  (${sectionCounts(shape.sections)})`;
  return `${refs.of('item', item.id)}  ${kind}${text === '' ? '' : `  ${JSON.stringify(cut(text, 60))}`}${sections}${by === undefined ? '' : `  by ${by}`}`;
}

/** What a connector's end is fixed to: an item by its ref and text, else the tile or zone by its ref and name. */
function connectorEndLabel(refs: BoardRefs, end: ConnectorEnd): string {
  if (end.type === 'item') {
    const item = refs.board.items.find((each) => each.id === end.id);
    const text = item === undefined ? '' : cut(itemText(item), 30);
    return `${refs.of('item', end.id)}${text === '' ? '' : ` ${JSON.stringify(text)}`}`;
  }
  if (end.type === 'external') return `external:${end.id.slice(0, 8)}`;
  const named = end.type === 'zone' ? refs.board.zones.find((each) => each.id === end.id) : end.type === 'agent' ? refs.board.agents.find((each) => each.sessionId === end.id) : refs.board.shells.find((each) => each.id === end.id);
  return `${refs.of(end.type, end.id)}${named === undefined ? '' : ` ${named.name}`}`;
}

/** A connector's relation as a class diagram reads it, else its ends and dash as drawn. */
function connectorRelation(connector: Connector): string {
  return relationOf(connector) ?? `${connector.startEnd}–${connector.endEnd}${connector.dashed ? ', dashed' : ''}`;
}

/** A connector's labels in a line, `from` end's, middle's and `to` end's, each only if it has one. */
function connectorLabels(connector: Connector): string {
  return (
    [
      ['label', connector.label],
      ['from', connector.startLabel],
      ['to', connector.endLabel],
    ] as const
  )
    .filter(([, text]) => text !== '')
    .map(([name, text]) => `${name} ${JSON.stringify(cut(text, 40))}`)
    .join(', ');
}

export function connectorLine(refs: BoardRefs, connector: Connector): string {
  const labels = connectorLabels(connector);
  return `${refs.of('connector', connector.id)}  ${connectorEndLabel(refs, connector.from)} → ${connectorEndLabel(refs, connector.to)}  ${connectorRelation(connector)}${labels === '' ? '' : `  (${labels})`}`;
}

function connectorJson(refs: BoardRefs, connector: Connector) {
  const end = (each: ConnectorEnd) => (each.type === 'external' ? `external:${each.id}` : refs.of(each.type, each.id));
  return {
    ref: refs.of('connector', connector.id),
    id: connector.id,
    from: end(connector.from),
    to: end(connector.to),
    relation: relationOf(connector) ?? null,
    startEnd: connector.startEnd,
    endEnd: connector.endEnd,
    dashed: connector.dashed,
    style: connector.style,
    label: connector.label,
    startLabel: connector.startLabel,
    endLabel: connector.endLabel,
  };
}

/** The zone a connector is listed under: its `from` end's (a zone itself, or what is in it); null for loose. */
function connectorZone(refs: BoardRefs, connector: Connector): string | null {
  const { type, id } = connector.from;
  if (type === 'zone') return id;
  if (type === 'item') return refs.board.items.find((each) => each.id === id)?.zoneId ?? null;
  if (type === 'agent') return refs.board.agents.find((each) => each.sessionId === id)?.zoneId ?? null;
  if (type === 'shell') return refs.board.shells.find((each) => each.id === id)?.zoneId ?? null;
  return null;
}

/** The huddle whose own board a connector is on (both its ends are), or null for the main board. */
function connectorHuddle(refs: BoardRefs, connector: Connector): string | null {
  const { type, id } = connector.from;
  const huddle = type === 'item' ? refs.board.items.find((each) => each.id === id)?.huddle : undefined;
  return typeof huddle === 'string' ? huddle : null;
}

/** The connectors listed under the zone `zoneId` (null for loose) on the main board. */
export function connectorsIn(refs: BoardRefs, zoneId: string | null): Connector[] {
  return refs.board.connectors.filter((connector) => connectorHuddle(refs, connector) === null && connectorZone(refs, connector) === zoneId);
}

/** The connectors on the huddle `huddle`'s own board. */
export function connectorsOnHuddle(refs: BoardRefs, huddle: string): Connector[] {
  return refs.board.connectors.filter((connector) => connectorHuddle(refs, connector) === huddle);
}

export function zoneLine(refs: BoardRefs, zone: Zone): string {
  return `${refs.of('zone', zone.id)}  ${zone.name}  (${zoneWhere(zone)})`;
}

/** `identify`: the caller's tile and zone, or that it is outside any session. */
export function identifyView(refs: BoardRefs, caller: BoardCaller | null, socketPath: string, face: ReadFace = 'cli', boards: BoardRecord[] = []): BoardView {
  if (caller === null) {
    return {
      text: [
        `You are not in an agent-board session (no ${BOARD_TOKEN_ENV}): you act as the user, and set no status.`,
        `daemon  ${socketPath}`,
      ].join('\n'),
      json: { you: null, socket: socketPath },
    };
  }
  const zone = caller.zoneId === null ? undefined : refs.board.zones.find((each) => each.id === caller.zoneId);
  const tile =
    caller.kind === 'agent'
      ? refs.board.agents.find((agent) => agent.sessionId === caller.tileId)
      : refs.board.shells.find((shell) => shell.id === caller.tileId);
  const what = caller.side === 'agent' ? 'an agent' : caller.kind === 'agent' ? "a shell in the agent's window" : 'a shell tile';
  const lines = [`you      ${refs.of(caller.kind, caller.tileId)}  ${caller.name}  (${what})`];
  const board = boards.find((each) => each.id === caller.boardId);
  lines.push(`board    ${board === undefined ? caller.boardId : `${board.name}  ${board.id}`}`);
  lines.push(`zone     ${zone === undefined ? 'none: your tile is loose on the board' : zoneLine(refs, zone)}`);
  if (caller.side === 'agent' && tile !== undefined) {
    const agent = tile as Agent;
    lines.push(`state    ${agent.state}`, `status   ${agent.status === null ? 'not set: your tile shows your task' : agentDoing(agent)}`);
    lines.push(`pose     ${characterWords(characterReading(agent), 'yours', face)}`);
    lines.push(`category ${identifyCategoryWords(refs, agent, face)}`);
    lines.push(`branch   ${branchWords(agent)} in ${tilde(agent.worktree)}`);
    const role = roleLabel(agent);
    if (role !== null) lines.push(`role     ${role}`);
  }
  lines.push(`session  ${caller.sessionId}`, `daemon   ${socketPath}`);
  return {
    text: lines.join('\n'),
    json: {
      you: {
        ref: refs.of(caller.kind, caller.tileId),
        kind: caller.kind,
        side: caller.side,
        name: caller.name,
        session: caller.sessionId,
        orchestrates: caller.orchestrates,
        role: caller.side === 'agent' && tile !== undefined ? roleLabel(tile as Agent) : null,
        character: caller.side === 'agent' && tile !== undefined ? characterReading(tile as Agent) : null,
        board: { id: caller.boardId, name: board?.name ?? null },
        zone: zone === undefined ? null : zoneJson(refs, zone),
      },
      socket: socketPath,
    },
  };
}

/** Where a read is printed: the CLI, or an MCP tool's answer, whose hints name the tools instead of the commands. */
export type ReadFace = 'cli' | 'mcp';

/** A pointer to the next thing to do, on each face: the CLI's command, or the MCP's tool and its argument. */
export type Hint = Record<ReadFace, string>;

/** The hints the board's answers give, by what they point to. */
const HINTS = {
  board: { cli: '`agent-board tree`', mcp: '`board` with `zone: "all"`' },
  handoff: { cli: '`agent-board handoff` (or the handoff tool)', mcp: '`handoff`' },
  pose: { cli: '`agent-board status set --pose`', mcp: '`set_status` with `character`' },
  category: { cli: '`agent-board status set --category`', mcp: '`set_status` with `category`' },
  clearFlag: { cli: '`agent-board needs-you --clear`', mcp: '`needs_you` with `clear: true`' },
  addRole: { cli: '`agent-board roles set <name> -- <template>`', mcp: '`set_role` with `name` and `template`' },
  prefabs: { cli: 'agent-board prefab ls', mcp: '`prefabs`' },
  wake: { cli: '`agent-board wake`', mcp: '`wake`' },
  show: { cli: '`agent-board show <ref>`', mcp: '`read` with `agent`' },
} satisfies Record<string, Hint>;

/** How the whole board is asked for, on each face. */
const WHOLE_BOARD: Record<ReadFace, string> = { cli: '`agent-board tree --zone all`', mcp: '`board` with `zone: "all"`' };

/**
 * Why an agent is folded out of a zone's `tree`: it holds nothing (hibernated, or its session ended: `done`) or it
 * said its work is finished and came to rest. A failed agent, or one asking for permission, stays listed, for someone
 * may have to look at it; so does the caller, whom the tree marks.
 */
function quietWord(agent: Agent, caller: BoardCaller | null): 'hibernated' | 'ended' | 'finished' | null {
  if (isCaller(caller, 'agent', agent.sessionId)) return null;
  if (agent.state === 'hibernated') return 'hibernated';
  if (agent.state === 'done') return 'ended';
  return restsFinished(agent) ? 'finished' : null;
}

/** The line that stands for a zone's folded agents: `+3 more: 2 hibernated, 1 finished. … lists them.` */
function foldedLine(folded: readonly Agent[], face: ReadFace): string {
  const count = (word: string) => folded.filter((agent) => quietWord(agent, null) === word).length;
  const parts = (['hibernated', 'finished', 'ended'] as const).flatMap((word) => (count(word) === 0 ? [] : [`${count(word)} ${word}`]));
  return `+${folded.length} more: ${parts.join(', ')}. ${WHOLE_BOARD[face]} lists them.`;
}

/** The zone a `tree` shows: the one `zone` names, else the caller's; null for the whole board (`all`, or no zone of one's own). */
function treeZone(refs: BoardRefs, caller: BoardCaller | null, zone: string | undefined): string | null {
  if (zone === 'all') return null;
  if (zone === undefined) return caller?.zoneId ?? null;
  const object = refs.resolve(zone, caller);
  if (object.kind !== 'zone') throw new BoardError(`${zone} is a ${object.kind}, not a zone: give a zone's ref, or all`);
  return object.zone.id;
}

/**
 * `tree`: the caller's zone (or the one `zone` names) with its tiles and items, its hibernated, ended and finished
 * agents folded into a count line; with `all`, or for a caller in no zone, every zone with everything in it, then what
 * is loose on the board. Then what is on each huddle's own board it was read with (the caller's, from `readCards`).
 */
export function treeView(refs: BoardRefs, caller: BoardCaller | null, options: { zone?: string; face?: ReadFace } = {}): BoardView {
  const scope = treeZone(refs, caller, options.zone);
  const face = options.face ?? 'cli';
  const { agents, shells } = refs.board;
  const zones = scope === null ? refs.board.zones : refs.board.zones.filter((zone) => zone.id === scope);
  const items = refs.board.items.filter((item) => typeof item.huddle !== 'string');
  const huddles = [...new Set(refs.board.items.flatMap((item) => (typeof item.huddle === 'string' ? [item.huddle] : [])))];
  const onHuddle = (huddle: string) => refs.board.items.filter((item) => item.huddle === huddle);
  const sections = [...zones.map((zone) => zone.id), ...(scope === null ? [null] : [])].map((zoneId) => {
    const inZone = <T extends { zoneId: string | null }>(list: T[]) => list.filter((each) => each.zoneId === zoneId);
    return { zoneId, agents: inZone(agents), shells: inZone(shells), items: inZone(items), connectors: connectorsIn(refs, zoneId) };
  });
  const lines: string[] = [];
  for (const section of sections) {
    const zone = zones.find((each) => each.id === section.zoneId);
    const folded = scope === null ? [] : section.agents.filter((agent) => quietWord(agent, caller) !== null);
    const rows = [
      ...agentLines(refs, section.agents.filter((agent) => !folded.includes(agent)), caller),
      ...(folded.length === 0 ? [] : [foldedLine(folded, face)]),
      ...section.shells.map((shell) => shellLine(refs, shell, caller)),
      ...section.items.map((item) => itemLine(refs, item)),
      ...section.connectors.map((connector) => connectorLine(refs, connector)),
    ];
    if (zone === undefined && rows.length === 0) continue;
    lines.push(zone === undefined ? 'loose on the board' : zoneLine(refs, zone));
    lines.push(...(rows.length === 0 ? ['(empty)'] : rows).map((row) => `  ${row}`));
  }
  for (const huddle of huddles) {
    lines.push(`on ${huddleBoardName(refs, huddle)}`);
    lines.push(...onHuddle(huddle).map((item) => `  ${itemLine(refs, item)}`));
    lines.push(...connectorsOnHuddle(refs, huddle).map((connector) => `  ${connectorLine(refs, connector)}`));
  }
  const looseSection = sections.find((section) => section.zoneId === null);
  const others = refs.board.zones.length - zones.length;
  const loose = [agents, shells, items].reduce((sum, list) => sum + list.filter((each) => each.zoneId === null).length, 0);
  if (scope !== null && others + loose > 0) {
    const what = [...(others === 0 ? [] : [plural(others, 'other zone')]), ...(loose === 0 ? [] : [`${loose} loose on the board`])];
    lines.push(`${what.join(' and ')}: ${WHOLE_BOARD[face]} shows the whole board.`);
  }
  return {
    text: lines.length === 0 ? 'The board is empty.' : lines.join('\n'),
    json: {
      scope: scope === null ? 'all' : refs.of('zone', scope),
      zones: sections
        .filter((section) => section.zoneId !== null)
        .map((section) => ({
          ...zoneJson(refs, zones.find((zone) => zone.id === section.zoneId)!),
          tiles: [...section.agents.map((agent) => agentJson(refs, agent, caller)), ...section.shells.map((shell) => shellJson(refs, shell, caller))],
          items: section.items.map((item) => itemJson(refs, item)),
          connectors: section.connectors.map((connector) => connectorJson(refs, connector)),
        })),
      loose: {
        tiles: [...(looseSection?.agents.map((agent) => agentJson(refs, agent, caller)) ?? []), ...(looseSection?.shells.map((shell) => shellJson(refs, shell, caller)) ?? [])],
        items: looseSection?.items.map((item) => itemJson(refs, item)) ?? [],
        connectors: looseSection?.connectors.map((connector) => connectorJson(refs, connector)) ?? [],
      },
      huddleBoards: huddles.map((huddle) => ({
        huddle: refs.of('agent', huddle),
        items: onHuddle(huddle).map((item) => itemJson(refs, item)),
        connectors: connectorsOnHuddle(refs, huddle).map((connector) => connectorJson(refs, connector)),
      })),
    },
  };
}

export function zonesView(refs: BoardRefs): BoardView {
  const { zones } = refs.board;
  const count = (zoneId: string) =>
    refs.board.agents.filter((agent) => agent.zoneId === zoneId).length + refs.board.shells.filter((shell) => shell.zoneId === zoneId).length;
  return {
    text: zones.length === 0 ? 'No zones.' : zones.map((zone) => `${zoneLine(refs, zone)}  ${plural(count(zone.id), 'tile')}`).join('\n'),
    json: zones.map((zone) => ({ ...zoneJson(refs, zone), tiles: count(zone.id) })),
  };
}

export function agentsView(refs: BoardRefs, caller: BoardCaller | null): BoardView {
  const { agents } = refs.board;
  return {
    text: agents.length === 0 ? 'No agents.' : agentLines(refs, agents, caller, (agent) => `  ${inZone(refs, agent.zoneId)}`).join('\n'),
    json: agents.map((agent) => agentJson(refs, agent, caller)),
  };
}

export function shellsView(refs: BoardRefs, caller: BoardCaller | null): BoardView {
  const { shells } = refs.board;
  return {
    text: shells.length === 0 ? 'No shell tiles.' : shells.map((shell) => `${shellLine(refs, shell, caller)}  ${inZone(refs, shell.zoneId)}`).join('\n'),
    json: shells.map((shell) => shellJson(refs, shell, caller)),
  };
}

/** Where an item is: on a huddle's own board, in a zone, or loose on the main board. */
export function itemPlace(refs: BoardRefs, item: Pick<BoardItem, 'zoneId' | 'huddle'>): string {
  return typeof item.huddle === 'string' ? `(on ${huddleBoardName(refs, item.huddle)})` : inZone(refs, item.zoneId);
}

/** A huddle's own board by its chat's ref and name: `agent:ab12 Fix login's huddle board`. */
export function huddleBoardName(refs: BoardRefs, huddle: string): string {
  const chat = refs.board.agents.find((each) => each.sessionId === huddle);
  return `${refs.of('agent', huddle)}${chat === undefined ? '' : ` ${chat.name}`}'s huddle board`;
}

export function inZone(refs: BoardRefs, zoneId: string | null): string {
  const zone = zoneId === null ? undefined : refs.board.zones.find((each) => each.id === zoneId);
  return zone === undefined ? '(loose)' : `(in ${refs.of('zone', zone.id)} ${zone.name})`;
}

/** An agent as an end of an edge: its ref, name and state. */
function endLabel(refs: BoardRefs, sessionId: string): string {
  const agent = refs.board.agents.find((each) => each.sessionId === sessionId);
  return agent === undefined ? refs.of('agent', sessionId) : `${refs.of('agent', sessionId)} ${agent.name} [${agent.state}]`;
}

/** What the edge carries, and when, of its `from` agent, called `its`, or `your` to that agent. */
function edgeRule(edge: FlowEdge, whose: 'its' | 'your' = 'its'): string {
  const what = edge.payload === 'final-message' ? `${whose} final message` : `${edge.path ?? 'a file'} from ${whose} worktree`;
  const when = edge.trigger === 'auto' ? `when ${whose === 'its' ? 'it hands off' : 'you hand off'}, or else as ${whose} turn ends` : 'when the user presses Send';
  const conditions = edge.conditions.length === 0 ? '' : `, once ${edge.conditions.map(conditionText).join(' and ')}`;
  return `carries ${what} ${when}${conditions}`;
}

function conditionText(condition: FlowCondition): string {
  switch (condition.kind) {
    case 'gate-green':
      return `\`${condition.command}\` passes`;
    case 'pr-checks':
      return 'its pull request checks pass';
    case 'issue-label':
      return `its issue is labelled ${condition.label}`;
    case 'script':
      return `\`${condition.command}\` exits 0`;
  }
}

/** Where the edge stands: paused, holding or queuing a hand-off, and its last delivery. */
function edgeStanding(edge: FlowEdge): string {
  const parts: string[] = [];
  if (edge.paused) parts.push('paused');
  if (edge.held !== null) parts.push(`holding ${edge.held.name}: ${edge.held.reason}`);
  if (edge.queued !== null) parts.push(`queued ${edge.queued.name} until the next agent's turn ends`);
  if (edge.lastDelivery !== null) {
    parts.push(edge.lastDelivery.delivered ? 'last delivered' : `last skipped: ${edge.lastDelivery.reason ?? ''}`.trim());
  } else if (edge.held === null && edge.queued === null) {
    parts.push('never delivered');
  }
  return parts.join('; ');
}

/** Who made the edge, if an agent did: `, made by agent:9c1e lead`. */
function madeBy(refs: BoardRefs, edge: FlowEdge): string {
  if (edge.madeBy === null) return '';
  const agent = refs.board.agents.find((each) => each.sessionId === edge.madeBy);
  return `, made by ${refs.of('agent', edge.madeBy)}${agent === undefined ? '' : ` ${agent.name}`}`;
}

/** What the edge carries and when, how it stands, and who made it, if an agent did: one line. */
function edgeSummary(refs: BoardRefs, edge: FlowEdge, whose: 'its' | 'your' = 'its'): string {
  return `${edgeRule(edge, whose)}; ${edgeStanding(edge)}${madeBy(refs, edge)}`;
}

function edgeLines(refs: BoardRefs, edge: FlowEdge): string[] {
  return [`${refs.of('edge', edge.id)}  ${endLabel(refs, edge.from)} → ${endLabel(refs, edge.to)}`, `  ${edgeSummary(refs, edge)}`];
}

export function edgesView(refs: BoardRefs): BoardView {
  const { edges } = refs.board;
  return {
    text: edges.length === 0 ? 'No edges.' : edges.flatMap((edge) => edgeLines(refs, edge)).join('\n'),
    json: edges.map((edge) => edgeJson(refs, edge)),
  };
}

/** The boards, and the one a list shows unless asked for all: the caller's, else (outside a session) the one the app opens on. */
export interface BoardList {
  boards: BoardRecord[];
  mine: string;
}

export async function readBoardList(session: Pick<BoardSession, 'client' | 'caller'>): Promise<BoardList> {
  const boards = await session.client.call('boards.summary');
  return { boards, mine: session.caller?.boardId ?? boards.find((board) => board.open)?.id ?? '' };
}

/** What a list shows: the caller's board, or with `all` every board, each under its heading. */
export interface ListScope extends BoardList {
  all: boolean;
  face?: ReadFace;
  /** How to see every board, where the list has no `all` of its own: the end of its "more on other boards" line. */
  widen?: string;
}

const ALL_BOARDS: Record<ReadFace, string> = { cli: 'use --all', mcp: 'use `all: true`' };

/** `<name>  <id>`, and `(yours)` for the board the caller's lists show. */
function boardHeading(board: BoardRecord, mine: string): string {
  return `board ${board.name}  ${board.id}${board.id === mine ? '  (yours)' : ''}`;
}

/**
 * `view` of the caller's board, with a line counting what other boards hold of it (`count`), so nothing seems to have
 * gone; with `all`, `view` of every board under its heading.
 */
export function perBoard(refs: BoardRefs, scope: ListScope, view: (refs: BoardRefs) => BoardView, count: (refs: BoardRefs) => number): BoardView {
  if (!scope.all) {
    const mine = refs.on(scope.mine);
    const shown = view(mine);
    const more = count(refs) - count(mine);
    if (more <= 0) return shown;
    return { text: `${shown.text}\n${more} more on other boards: ${scope.widen ?? ALL_BOARDS[scope.face ?? 'cli']}.`, json: shown.json };
  }
  const groups = scope.boards.map((board) => ({ board, view: view(refs.on(board.id)) }));
  return {
    text: groups.map(({ board, view: shown }) => [boardHeading(board, scope.mine), ...shown.text.split('\n').map((line) => `  ${line}`)].join('\n')).join('\n'),
    json: { boards: groups.map(({ board, view: shown }) => ({ id: board.id, name: board.name, yours: board.id === scope.mine, view: shown.json })) },
  };
}

/** How many zones, tiles and items a board view holds: what `tree` counts on other boards. */
function everythingOn(refs: BoardRefs): number {
  const { zones, agents, shells, items } = refs.board;
  return zones.length + agents.length + shells.length + items.length;
}

/**
 * `tree` across boards: the caller's board (a zone named is shown on its own board), or with `all` every board whole.
 */
export function boardTreeView(refs: BoardRefs, caller: BoardCaller | null, scope: ListScope, zone?: string): BoardView {
  const face = scope.face ?? 'cli';
  if (scope.all) {
    if (zone !== undefined && zone !== 'all') throw new BoardError('a zone is on one board: give the zone or all the boards, not both');
    return perBoard(refs, scope, (shown) => treeView(shown, caller, { zone: 'all', face }), everythingOn);
  }
  const named = zone === undefined || zone === 'all' ? undefined : refs.resolve(zone, caller);
  const mine = named?.kind === 'zone' ? named.zone.boardId : scope.mine;
  return perBoard(refs, { ...scope, mine }, (shown) => treeView(shown, caller, { zone, face }), everythingOn);
}

/** `boards`: each board with its id, its agents and how many of them wait on the user; the caller's marked. */
export function boardsView(refs: BoardRefs, list: BoardList): BoardView {
  const rows = list.boards.map((board) => {
    const agents = refs.board.agents.filter((agent) => agent.boardId === board.id);
    // The inbox's own rule, as it shows by default: only what an agent asks for, never a finished turn.
    const needsYou = agents.filter((agent) => needsYouKind(agent, 'explicit') !== null).length;
    return { board, agents: agents.length, needsYou };
  });
  const words = ({ board, agents, needsYou }: (typeof rows)[number]) =>
    [
      `${board.id}  ${board.name}`,
      // A flow board holds intake flows and no agent.
      board.kind === 'flow' ? 'flow board' : plural(agents, 'agent'),
      ...(needsYou === 0 ? [] : [`${needsYou} need${needsYou === 1 ? 's' : ''} you`]),
      ...(board.muted ? ['muted'] : []),
      ...(board.paused ? ['paused'] : []),
      ...(board.id === list.mine ? ['(yours)'] : []),
    ].join('  ');
  return {
    text: rows.length === 0 ? 'No boards.' : rows.map(words).join('\n'),
    json: rows.map(({ board, agents, needsYou }) => ({
      id: board.id,
      name: board.name,
      kind: board.kind,
      agents,
      needsYou,
      muted: board.muted,
      paused: board.paused,
      yours: board.id === list.mine,
    })),
  };
}

/**
 * The board `text` names: its whole id, else its name, case ignored. Throws `BoardError` for none, or for a name more
 * than one board has, listing them.
 */
export function resolveBoard(boards: BoardRecord[], text: string): BoardRecord {
  const wanted = text.trim();
  const byId = boards.find((board) => board.id === wanted);
  if (byId !== undefined) return byId;
  const byName = boards.filter((board) => board.name.toLowerCase() === wanted.toLowerCase());
  if (byName.length === 1) return byName[0]!;
  const listed = (matches: BoardRecord[]) => matches.map((board) => `  ${board.id}  ${board.name}`).join('\n');
  if (byName.length > 1) throw new BoardError(`${byName.length} boards are called ${JSON.stringify(wanted)}; give one's id:\n${listed(byName)}`);
  throw new BoardError(`no board is called ${JSON.stringify(wanted)}. The boards are:\n${listed(boards)}`);
}

/**
 * The edges into and out of the caller's agent, from its side: who it hands off to, and who hands off to it, with
 * their states. Outside an agent, the edges on `list`'s board, as `edges` lists them.
 */
export function connectionsView(refs: BoardRefs, caller: BoardCaller | null, face: ReadFace = 'cli', list?: BoardList): BoardView {
  if (caller === null || caller.kind !== 'agent') {
    if (list === undefined) return edgesView(refs);
    const widen = face === 'mcp' ? 'use `list_edges` with `all: true`' : 'use `agent-board edges --all`';
    return perBoard(refs, { ...list, all: false, face, widen }, edgesView, (shown) => shown.board.edges.length);
  }
  const id = caller.tileId;
  const out = refs.board.edges.filter((edge) => edge.from === id);
  const into = refs.board.edges.filter((edge) => edge.to === id);
  const lines: string[] = [];
  lines.push(out.length === 0 ? 'You hand off to no one: no edge leaves your tile.' : 'You hand off to:');
  for (const edge of out) {
    lines.push(`  ${endLabel(refs, edge.to)} by ${refs.of('edge', edge.id)}`, `    ${edgeSummary(refs, edge, 'your')}`);
  }
  if (out.some((edge) => edge.trigger === 'auto')) {
    lines.push(`  Hand off with ${HINTS.handoff[face]} once your work is ready; else your turn's end does.`);
  }
  lines.push(into.length === 0 ? 'No one hands off to you: no edge comes into your tile.' : 'These hand off to you:');
  for (const edge of into) {
    lines.push(`  ${endLabel(refs, edge.from)} by ${refs.of('edge', edge.id)}`, `    ${edgeSummary(refs, edge)}`);
  }
  return { text: lines.join('\n'), json: { out: out.map((edge) => edgeJson(refs, edge)), in: into.map((edge) => edgeJson(refs, edge)) } };
}

/** `show <ref>`: everything about one object. */
export function showView(refs: BoardRefs, object: BoardObject, caller: BoardCaller | null): BoardView {
  const ref = refs.refOf(object);
  const rows = (pairs: [string, string | undefined | null][]) =>
    pairs.filter((pair): pair is [string, string] => pair[1] !== undefined && pair[1] !== null).map(([key, value]) => `  ${key.padEnd(10)} ${value}`);
  switch (object.kind) {
    case 'zone': {
      const { zone } = object;
      const tiles = [
        ...refs.board.agents.filter((agent) => agent.zoneId === zone.id).map((agent) => agentLine(refs, agent, caller)),
        ...refs.board.shells.filter((shell) => shell.zoneId === zone.id).map((shell) => shellLine(refs, shell, caller)),
      ];
      const items = refs.board.items.filter((item) => item.zoneId === zone.id).map((item) => itemLine(refs, item));
      return {
        text: [
          `${ref}  ${zone.name}`,
          ...rows([
            ['kind', zoneWhere(zone)],
            ['tracker', zone.tracker === null ? undefined : `${zone.tracker.provider} ${zone.tracker.scope}`],
            ['board mcp', zone.boardMcp ? 'on' : 'off'],
          ]),
          '  tiles',
          ...(tiles.length === 0 ? ['    (none)'] : tiles.map((tile) => `    ${tile}`)),
          ...(items.length === 0 ? [] : ['  items', ...items.map((item) => `    ${item}`)]),
        ].join('\n'),
        json: { ...zoneJson(refs, zone), boardMcp: zone.boardMcp, tiles: tiles.length, items: items.length },
      };
    }
    case 'agent': {
      const { agent } = object;
      const edges = refs.board.edges.filter((edge) => edge.from === agent.sessionId || edge.to === agent.sessionId);
      return {
        text: [
          `${ref}  ${agent.name}${isCaller(caller, 'agent', agent.sessionId) ? YOU : ''}`,
          ...rows([
            ['state', agent.state],
            ['status', agent.status === null ? 'not set' : agentDoing(agent)],
            ['category', agent.workCategory === null ? null : categoryWords(agent, 'its own')],
            ['task', agent.description === '' ? '(none)' : cut(agent.description, 200)],
            ['harness', `${agent.harness}${agent.model === null ? '' : ` (${agent.model})`}`],
            [
              'reasoning',
              `${agent.effort ?? "its harness's own"}${agent.effortPending === 'after-turn' ? ' (after this turn)' : agent.effortPending === 'restart' ? ' (on restart)' : ''}`,
            ],
            ['role', roleLabel(agent)],
            ['zone', inZone(refs, agent.zoneId)],
            ['repo', tilde(agent.repoRoot)],
            ['branch', agent.reviews === null ? branchWords(agent) : `(none): reviews ${agent.reviews.branch} at ${shortCommit(agent.reviews.head)}, detached`],
            ['worktree', tilde(agent.worktree)],
            ['issue', agent.issue === null ? undefined : `${agent.issue.id} ${agent.issue.title} ${agent.issue.url}`],
            ['pr', agent.pullRequests.length === 0 ? undefined : agent.pullRequests.map((pr) => `#${pr.number} ${pr.state} ${pr.url}`).join(', ')],
            ['last said', agent.lastMessage === null ? undefined : cut(agent.lastMessage, 200)],
            ['started by', agent.spawnedBy === null ? undefined : endLabel(refs, agent.spawnedBy)],
          ]),
          ...(edges.length === 0 ? [] : ['  edges', ...edges.flatMap((edge) => edgeLines(refs, edge)).map((line) => `    ${line}`)]),
        ].join('\n'),
        json: { ...agentJson(refs, agent, caller), lastMessage: agent.lastMessage, edges: edges.map((edge) => refs.of('edge', edge.id)) },
      };
    }
    case 'shell': {
      const { shell } = object;
      const folders = Object.values(shell.paneFolders);
      return {
        text: [
          `${ref}  ${shell.name}${isCaller(caller, 'shell', shell.id) ? YOU : ''}`,
          ...rows([
            ['zone', inZone(refs, shell.zoneId)],
            ['panes', `${folders.length}: ${folders.map(tilde).join(', ')}`],
          ]),
        ].join('\n'),
        json: { ...shellJson(refs, shell, caller), folders },
      };
    }
    case 'edge':
      return { text: edgeLines(refs, object.edge).join('\n'), json: edgeJson(refs, object.edge) };
    case 'item': {
      const { item } = object;
      const shape = shapeOf(item);
      const joined = refs.board.connectors.filter((connector) => [connector.from, connector.to].some((end) => end.type === 'item' && end.id === item.id));
      return {
        text: [
          `${ref}  ${shape === undefined ? item.kind : `shape ${shape.shape}`}`,
          ...rows([['zone', itemPlace(refs, item)], ['by', writtenBy(refs, item)]]),
          ...itemText(item).split('\n').map((line) => `  ${line}`),
          ...shapeSectionLines(item).map((line) => `  ${line}`),
          ...(joined.length === 0 ? [] : ['  connectors', ...joined.map((connector) => `    ${connectorLine(refs, connector)}`)]),
        ].join('\n'),
        json: { ...itemJson(refs, item), ...(joined.length === 0 ? {} : { connectors: joined.map((connector) => refs.of('connector', connector.id)) }) },
      };
    }
    case 'connector': {
      const { connector } = object;
      return {
        text: [
          `${ref}  connector`,
          ...rows([
            ['from', connectorEndLabel(refs, connector.from)],
            ['to', connectorEndLabel(refs, connector.to)],
            ['relation', connectorRelation(connector)],
            ['style', connector.style],
            ['label', connector.label === '' ? undefined : connector.label],
            ['from label', connector.startLabel === '' ? undefined : connector.startLabel],
            ['to label', connector.endLabel === '' ? undefined : connector.endLabel],
          ]),
        ].join('\n'),
        json: connectorJson(refs, connector),
      };
    }
  }
}

/**
 * Sets the caller's own status: its line (`summary`), its character's pose (`character`), its work category
 * (`category`), or more than one. Throws `BoardError` outside an agent-board session.
 */
async function setOwnStatus(
  session: BoardSession,
  summary: string | undefined,
  progress: number | undefined,
  done = false,
  character?: CharacterSet,
  category?: WorkCategoryParams,
  description?: string,
): Promise<Agent> {
  if (session.token === undefined || session.caller === null) {
    throw new BoardError(`Only an agent in an agent-board session can set its status: there is no ${BOARD_TOKEN_ENV} here.`);
  }
  return session.client.call('board.setStatus', {
    token: session.token,
    ...(summary === undefined ? {} : { summary }),
    ...(progress === undefined ? {} : { progress }),
    ...(done ? { done } : {}),
    ...(character === undefined ? {} : { character }),
    ...(description === undefined ? {} : { description }),
    ...category,
  });
}

/**
 * A character's reading in words: the pose drawn, whose it is (`own` for the agent's own), and when a pose set goes;
 * a pose the board draws over waits under it.
 */
function characterWords(reading: CharacterReading, own = 'yours', face: ReadFace = 'cli'): string {
  if (reading.yours === null) return `${reading.shown}, the board's (set one with ${HINTS.pose[face]})`;
  const whose = reading.setBy === 'you' ? own : `set by ${reading.setBy}`;
  // Each pose an agent sets is shown by its own word.
  const drawn = reading.shown === reading.yours ? whose : `the board's, over ${reading.yours} (${whose}), shown again after`;
  return `${reading.shown}, ${drawn}; it goes ${reading.expires}`;
}

/**
 * A work category set, in words: its name, its label, who it waits on, and whose it is (`own` for the agent's own); or
 * that the board guesses one, while none is set.
 */
function categoryWords(agent: Agent, own = 'yours', face: ReadFace = 'cli'): string {
  const set = agent.workCategory;
  if (set === null) return `none set: the board guesses one (set one with ${HINTS.category[face]})`;
  const label = set.label === null ? '' : ` "${set.label}"`;
  const waiting = set.waitingOn === null ? '' : `, waiting on ${set.waitingOn.who}${set.waitingOn.ref === null ? '' : ` · ${set.waitingOn.ref}`}`;
  const whose = set.setBy === null ? own : `set by ${set.setBy}`;
  const lasts = set.category === 'done' ? 'it goes with the next prompt' : 'it stays until another is set, or none';
  return `${WORK_CATEGORY_LABELS[set.category]}${label}${waiting}, ${whose}; ${lasts}`;
}

/**
 * Identify's category line: the one the agent set, else what the board guesses and why; and, over one it set, what
 * the overview shows in its place for now (Needs help while something waits on the user).
 */
function identifyCategoryWords(refs: BoardRefs, agent: Agent, face: ReadFace): string {
  const reviewers = refs.board.agents.filter((each) => each.reviewOf === agent.sessionId);
  // What the inbox lists of finished turns never makes a category, so either setting reads the same.
  const reading = workCategory(agent, { shows: 'explicit', reviewers });
  const shown = `${WORK_CATEGORY_LABELS[reading.category]}${reading.label === null ? '' : ` "${reading.label}"`}${reading.why === null ? '' : ` (${reading.why})`}`;
  if (agent.workCategory === null) return `none set: the board guesses ${shown}; set one with ${HINTS.category[face]}`;
  const own = categoryWords(agent);
  return reading.source === 'agent' ? own : `${own}; shown as ${shown} for now`;
}

/** What a status set with a category answers: the category it has now. */
function categoryAnswer(agent: Agent, face: ReadFace): string {
  return `Your category: ${categoryWords(agent, 'yours', face)}.`;
}

/** What a status set with a description answers: what the agent is for now, or that it says nothing. */
function purposeAnswer(agent: Agent, whose = 'Your'): string {
  return agent.purpose === null ? `${whose} description is cleared.` : `${whose} description: "${agent.purpose}". It stays until another is set.`;
}

/** What a status set with a pose answers: the pose drawn, the one set, and when that goes. */
function characterAnswer(agent: Agent, face: ReadFace): string {
  return `Your character: ${characterWords(characterReading(agent), 'yours', face)}.`;
}

/**
 * Flags the caller for a look (`board.needsYou`): the user, or its orchestrator if one started it. `via`, a ref, names
 * the crew member whose flag an orchestrator passes on; `run`, a shell line the user must run outside the app. With
 * `reason` undefined, clears its flag instead. Throws `BoardError` outside an agent-board session.
 */
export async function flagOwn(session: BoardSession, reason: string | undefined, via?: string, run?: string): Promise<Agent> {
  if (session.token === undefined || session.caller === null) {
    throw new BoardError(`Only an agent in an agent-board session can ask for a look: there is no ${BOARD_TOKEN_ENV} here.`);
  }
  if (reason === undefined) return session.client.call('board.needsYou', { token: session.token, clear: true });
  const crew = via === undefined ? undefined : resolveAgent(new BoardRefs(await readBoard(session.client)), via, session.caller);
  return session.client.call('board.needsYou', { token: session.token, reason, ...(crew === undefined ? {} : { via: crew.sessionId }), ...(run === undefined ? {} : { run }) });
}

/**
 * `subscribe` and `unsubscribe`: changes which kinds of board event wake the caller, and says which do now. Without
 * `kinds`, `subscribe` changes nothing and `unsubscribe` ends them all.
 */
export async function changeSubscriptions(session: BoardSession, change: 'subscribe' | 'unsubscribe', kinds?: readonly string[]): Promise<BoardView> {
  if (session.token === undefined || session.caller === null) {
    throw new BoardError(`Only an agent in an agent-board session can subscribe to events: there is no ${BOARD_TOKEN_ENV} here.`);
  }
  const unknown = kinds?.filter((kind) => !(BOARD_EVENT_KINDS as readonly string[]).includes(kind)) ?? [];
  if (unknown.length > 0) throw new BoardError(`no event kind ${unknown.join(', ')}: they are ${BOARD_EVENT_KINDS.join(', ')}`);
  const now = await session.client.call(`board.${change}`, { token: session.token, ...(kinds === undefined ? {} : { kinds: kinds as BoardEventKind[] }) });
  const rows = BOARD_EVENT_KINDS.map((kind) => `  ${now.includes(kind) ? 'on ' : 'off'}  ${kind.padEnd(15)} ${BOARD_EVENT_WORDS[kind]}`);
  const head = now.length === 0 ? 'No board event wakes you.' : 'The board wakes you with a message for each event that is on; ones that fire together come as one.';
  return { text: [head, ...rows].join('\n'), json: { kinds: now } };
}

/**
 * `rest`: the caller says it is done for now, waiting on someone else (`line`), and is paused as its turn ends, its
 * conversation kept; what wakes a paused agent wakes it. The answer says what happens, or why not.
 */
export async function restOwn(session: BoardSession, line: string): Promise<BoardView> {
  if (session.token === undefined || session.caller === null) {
    throw new BoardError(`Only an agent in an agent-board session can rest: there is no ${BOARD_TOKEN_ENV} here.`);
  }
  if (line.trim() === '') throw new BoardError('say what you wait for, in a line: "waiting for the review of PR #12"');
  const { agent, pauses } = await session.client.call('board.rest', { token: session.token, line });
  const shown = agent.status === null ? '' : ` Your tile says: "${statusLine(agent.status)}".`;
  return {
    text: pauses
      ? `Resting.${shown} End your turn now: the board pauses you as it ends, keeping your conversation. A message (send), a hand-off, your clock or the user's Wake wakes you.`
      : `Resting is turned off in Settings, so you stay running.${shown}`,
    json: { agent, pauses },
  };
}

/**
 * What flagging (`flagOwn`) did, in a line: who it reaches, or that it was cleared (`cleared`), and what still waits on
 * the user, which only they move on (a message left unsent or never delivered).
 */
export function flagLine(agent: Agent, cleared = false, face: ReadFace = 'cli'): string {
  const { flag } = agent;
  if (flag === null) return 'Your flag is cleared.';
  if (cleared) return `Nothing of yours is flagged now. Still in Needs you, for the user to see to: "${flag.reason}".`;
  if (flag.to === 'orchestrator') return `Flagged for the agent that started you: "${flag.reason}". It hears it at its prompt, and its reply clears it.`;
  const via = flag.via === null ? '' : ` (passing on ${flag.via})`;
  const run = flag.run === undefined ? '' : `, asking them to run \`${flag.run}\``;
  return `Flagged for the user in Needs you${via}: "${flag.reason}"${run}. Opening your session, or ${HINTS.clearFlag[face]}, clears it.`;
}

/**
 * Tells the user something is done (`board.alert`): `line`, and a `link` to go with it. Throws `BoardError` outside an
 * agent-board session.
 */
export async function alertUser(session: BoardSession, line: string, link?: string): Promise<Agent> {
  if (session.token === undefined || session.caller === null) {
    throw new BoardError(`Only an agent in an agent-board session can alert the user: there is no ${BOARD_TOKEN_ENV} here.`);
  }
  return session.client.call('board.alert', { token: session.token, line, ...(link === undefined ? {} : { link }) });
}

/** What alerting (`alertUser`) did, in a line: a banner and the Done list, or the Done list alone within the interval. */
export function alertLine(agent: Agent): string {
  const { alert } = agent;
  if (alert === undefined) return 'Your alert was read already.';
  if (alert.banner) return `In the user's Done list, with a banner unless they turned banners off or muted you: "${alert.line}".`;
  const minutes = ALERT_INTERVAL_MS / 60_000;
  return `In the user's Done list: "${alert.line}". No banner: you sent one less than ${minutes} minutes ago.`;
}

/** `status set --agent`: the line or pose of an agent in the caller's crew, which its tile says the caller set. */
async function setCrewStatus(
  session: BoardSession,
  ref: string,
  summary: string | undefined,
  progress: number | undefined,
  character?: CharacterSet,
  category?: WorkCategoryParams,
  description?: string,
): Promise<BoardView> {
  const { token, agent } = await orchestratorTarget(session, ref);
  await session.client.call('orchestrator.setStatus', {
    token,
    sessionId: agent.sessionId,
    ...(summary === undefined ? {} : { summary }),
    ...(progress === undefined ? {} : { progress }),
    ...(character === undefined ? {} : { character }),
    ...(description === undefined ? {} : { description }),
    ...category,
  });
  const fresh = await freshAgentLine(session, agent.sessionId);
  const reading = characterReading(fresh.agent, 'its');
  const pose = character === undefined ? '' : `\nIts character: ${characterWords(reading, 'its own', faceOf(session))}.`;
  const kind = category === undefined ? '' : `\nIts category: ${categoryWords(fresh.agent, 'its own', faceOf(session))}.`;
  const about = description === undefined ? '' : `\n${purposeAnswer(fresh.agent, 'Its')}`;
  return {
    text: `Set the status of ${fresh.line}${pose}${kind}${about}`,
    json: { ...agentJson(fresh.refs, fresh.agent, session.caller), ...(character === undefined ? {} : { character: reading }) },
  };
}

/** A status set, as the CLI and the MCP both give it: its character and category already read. */
export interface StatusSet {
  summary?: string;
  progress?: number;
  done?: boolean;
  character?: CharacterSet;
  category?: WorkCategoryParams;
  description?: string;
  /** An agent in the caller's crew to set the status of, by ref or name: the caller's own without. */
  agent?: string;
}

/** The checks a status set passes before it is sent, the CLI's and the MCP's alike. */
export function checkStatusSet(set: StatusSet): void {
  if (set.summary === undefined && set.character === undefined && set.category === undefined && set.description === undefined) {
    throw new BoardError('give a summary, a character, a category, a description, or more');
  }
  if (set.progress !== undefined && !isStatusProgress(set.progress)) throw new BoardError('progress must be a whole number from 0 to 100');
  if (set.progress !== undefined && set.summary === undefined) throw new BoardError('progress goes with a summary');
  if (set.agent !== undefined && set.done === true) throw new BoardError('done is for your own status: a crew member says it is finished itself');
}

/**
 * `status set` and `set_status`: the caller's own status, or a crew member's, and the one answer both give: what the
 * tile says now, then its category, description and character as set.
 */
export async function setStatus(session: BoardSession, set: StatusSet): Promise<BoardView> {
  checkStatusSet(set);
  const { summary, progress, character, category, description } = set;
  if (set.agent !== undefined) return setCrewStatus(session, set.agent, summary, progress, character, category, description);
  const agent = await setOwnStatus(session, summary, progress, set.done === true, character, category, description);
  const lines =
    summary === undefined
      ? []
      : [
          `Your tile now says: "${statusLine(agent.status!)}" (${agent.status!.summary.length} of ${MAX_STATUS_LENGTH} characters, shown in full)${agent.workFinishedAt === null ? '' : ', and that your work is finished'}.`,
        ];
  if (category !== undefined || set.done === true) lines.push(categoryAnswer(agent, faceOf(session)));
  if (description !== undefined) lines.push(purposeAnswer(agent));
  if (character !== undefined) {
    lines.push(characterAnswer(agent, faceOf(session)));
  }
  return { text: lines.join('\n'), json: agent };
}

/** The orchestrator commands' options for a new agent, as typed: refs and names, not ids. */
export interface NewAgentOptions {
  prompt: string;
  /** A zone ref; the caller's zone without. */
  zone?: string;
  /** A board's name or id: it starts in a zone there (the caller's, if it is there; else the board's only zone). */
  board?: string;
  harness?: string;
  model?: string;
  /** Its reasoning effort, as typed: the daemon checks it is one its harness takes. */
  effort?: string;
  role?: string;
  /** Start it without its role's template: its first message is exactly `prompt`. */
  noTemplate?: boolean;
  /** A plain tile, in no huddle and with none of its own (`startPlace`). */
  solo?: boolean;
  /** A huddle of its own on the main board, whatever the caller's huddle puts its starts on (`startPlace`). */
  onBoard?: boolean;
  name?: string;
  /** In a group, the absolute path of the repo (or a folder in one) to cut its worktree from. */
  repo?: string;
  branch?: string;
  /** The branch to cut it from, or an agent ref for that agent's branch. */
  base?: string;
  /** Join a reviewer started on an agent's branch to that agent: none without. */
  edges?: 'auto' | 'manual';
  issue?: string;
  /** What it is for, as `status set --description`: kept as its purpose from the start. */
  description?: string;
  /** Env vars and Claude settings of its own, added to what the board launches it with, and kept for its restarts. */
  launchSettings?: LaunchSettings;
}

/** The caller, and the agent `ref` names. */
async function orchestratorTarget(session: BoardSession, ref: string): Promise<{ token: string | undefined; refs: BoardRefs; agent: Agent }> {
  const { caller, token, refs } = await orchestratingCaller(session);
  return { token, refs, agent: resolveAgent(refs, ref, caller) };
}

/**
 * The caller and the board, for an orchestrator command. The daemon decides whether the caller may: an agent
 * in its own live session, a shell on the board, or the user outside a session, with no token.
 */
async function orchestratingCaller(session: BoardSession): Promise<{ caller: BoardCaller | null; token: string | undefined; refs: BoardRefs }> {
  const { caller, token } = session;
  const refs = new BoardRefs(await readBoard(session.client));
  return { caller, token, refs };
}

/** The agent `text` names, as a ref resolves it. */
export function resolveAgent(refs: BoardRefs, text: string, caller: BoardCaller | null): Agent {
  const object = refs.resolve(text, caller);
  if (object.kind !== 'agent') throw new BoardError(`${text} is a ${object.kind}, not an agent`);
  return object.agent;
}

/**
 * What `text` names as the orchestrator a handover takes a crew from: an agent on the board, or else a removed
 * orchestrator whose crew is still on it (`Agent.orphanedFrom`), by `agent:<start of its id>`, its whole id or its name.
 */
function resolveHandoverFrom(refs: BoardRefs, text: string, caller: BoardCaller | null): { sessionId: string; name: string } {
  const wanted = text.trim();
  const removed = wanted === 'me' ? [] : removedLeadsNamed(refs, wanted);
  if (removed.length === 0) return resolveAgent(refs, text, caller);
  // A removed orchestrator's ref no longer holds its prefix: a live object may have taken it, or share its name.
  const onBoard = refs.matching(wanted);
  if (onBoard.length === 0 && removed.length === 1) return removed[0]!;
  const listed = [
    ...onBoard.map((object) => `  ${refs.refOf(object)}  ${describeObject(object)}`),
    ...removed.map((lead) => `  agent:${lead.sessionId}  ${lead.name} (removed orchestrator)`),
  ].join('\n');
  throw new BoardError(`${JSON.stringify(wanted)} could be any of ${onBoard.length + removed.length} things; use a ref, or a removed orchestrator's whole id:\n${listed}`);
}

/** The removed orchestrators whose crew is still on the board (`Agent.orphanedFrom`) that `wanted` names, as `resolve` reads it. */
function removedLeadsNamed(refs: BoardRefs, wanted: string): { sessionId: string; name: string }[] {
  const removed = [...new Map(refs.board.agents.flatMap((agent) => (agent.orphanedFrom === null ? [] : [[agent.orphanedFrom.sessionId, agent.orphanedFrom] as const]))).values()];
  const prefixed = wanted.startsWith('agent:');
  const rest = prefixed ? wanted.slice('agent:'.length) : wanted;
  const byId = removed.filter((lead) => lead.sessionId === rest);
  if (byId.length === 1) return byId;
  if (prefixed && rest !== '') {
    const byPrefix = removed.filter((lead) => lead.sessionId.startsWith(rest));
    if (byPrefix.length > 0) return byPrefix;
  }
  return removed.filter((lead) => lead.name.toLowerCase() === rest.toLowerCase());
}

/** The agent as one line, with its ref read afresh: it may be new since `refs` were. */
async function freshAgentLine(session: BoardSession, sessionId: string): Promise<{ refs: BoardRefs; agent: Agent; line: string }> {
  const refs = new BoardRefs(await readBoard(session.client));
  const agent = refs.board.agents.find((each) => each.sessionId === sessionId);
  if (agent === undefined) throw new BoardError(`agent ${sessionId} is gone`);
  return { refs, agent, line: agentLine(refs, agent, session.caller) };
}

/** An agent's branch for a line of text: a detached HEAD says so, with the last branch it was on. */
function branchWords(agent: Agent): string {
  if (agent.detached) return `(detached, last on ${agent.branch})`;
  return agent.branch || '(none)';
}

/** Where a new agent works: on its branch, or, a reviewer, detached at the tip of the branch it reviews. */
function checkout(agent: Agent): string {
  return agent.reviews === null ? `on ${agent.branch}` : `detached at ${shortCommit(agent.reviews.head)} of ${agent.reviews.branch}`;
}

/** An agent's launch settings as a line: their names, never their values, which may be secrets. */
function launchSettingsWords(agent: Agent): string {
  return `Launch settings: ${launchSettingNames(agent.launchSettings) ?? 'none of its own'}.`;
}

/**
 * The zone a new agent on `board` starts in: the zone named (which must be there), else none on the caller's own board
 * (it starts beside the caller, as without `--board`), else the board's only zone. Throws `BoardError` naming its zones
 * when it has several, or saying it has none.
 */
function zoneOnBoard(refs: BoardRefs, board: BoardRecord, named: string | undefined, caller: BoardCaller | null): string | undefined {
  const zones = refs.board.zones.filter((zone) => zone.boardId === board.id);
  if (named !== undefined) {
    if (zones.some((zone) => zone.id === named)) return named;
    throw new BoardError(`${refs.of('zone', named)} is not on board ${board.name}`);
  }
  if (caller?.boardId === board.id) return undefined;
  if (zones.length === 1) return zones[0]!.id;
  if (zones.length === 0) throw new BoardError(`board ${board.name} has no zone yet, and an agent starts in a zone there: ask the user to add one in the app`);
  const listed = zones.map((zone) => `${refs.of('zone', zone.id)} ${zone.name}`).join(', ');
  throw BoardError.flagged(`board ${board.name} has ${zones.length} zones: name one with --zone (${listed})`);
}

/** `new`: starts an agent as the caller, an orchestrator. */
export async function newAgent(session: BoardSession, options: NewAgentOptions): Promise<BoardView> {
  const { caller, token, refs } = await orchestratingCaller(session);
  let zoneId: string | undefined;
  if (options.zone !== undefined) {
    const object = refs.resolve(options.zone, caller);
    if (object.kind !== 'zone') throw new BoardError(`${options.zone} is a ${object.kind}, not a zone`);
    zoneId = object.zone.id;
  }
  if (options.board !== undefined) zoneId = zoneOnBoard(refs, resolveBoard((await readBoardList(session)).boards, options.board), zoneId, caller);
  // An agent's ref names its branch: a reviewer starts from its implementer's tip. A reviewer's names the branch it
  // reviews, so a follow-up can be based on the reviewer before it.
  let baseBranch = options.base;
  let repo = options.repo;
  // The agent whose branch it starts from: a reviewer of a huddle agent's branch goes inside that huddle.
  let baseAgent: string | undefined;
  if (baseBranch !== undefined && /^agent:|^me$/.test(baseBranch)) {
    const agent = resolveAgent(refs, baseBranch, caller);
    baseAgent = agent.sessionId;
    if (agent.detached) {
      throw BoardError.flagged(`${options.base} is on a detached HEAD (last on ${agent.branch}): check a branch out there to start from, or name a branch with --base`, `${options.base} is on a detached HEAD (last on ${agent.branch}): check a branch out there to start from, or name a branch with \`base\``);
    }
    baseBranch = agent.reviews?.branch ?? agent.branch;
    if (baseBranch === '') throw new BoardError(`${options.base} has no branch to start from: it works outside git, or on a detached HEAD`);
    // The branch is the based-on agent's, so is the repo, wherever the new agent sits.
    const target = refs.board.zones.find((zone) => zone.id === (zoneId ?? caller?.zoneId));
    if (repo === undefined && (target?.repoRoot ?? target?.defaultRepo ?? null) !== agent.repoRoot) repo = agent.repoRoot;
  }
  const started = await session.client.call('orchestrator.spawn', {
    token,
    prompt: options.prompt,
    ...(zoneId === undefined ? {} : { zoneId }),
    ...(options.harness === undefined ? {} : { harness: options.harness as Harness }),
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.effort === undefined ? {} : { effort: options.effort as Effort }),
    ...(options.role === undefined ? {} : { role: options.role }),
    ...(options.noTemplate === true ? { noTemplate: true } : {}),
    // Where it goes is the daemon's to say (`startPlace`), from these and the caller's huddle.
    ...(options.solo === true ? { solo: true } : {}),
    ...(options.onBoard === true ? { onBoard: true } : {}),
    ...(baseAgent === undefined ? {} : { baseAgent }),
    ...(options.name === undefined ? {} : { name: options.name }),
    ...(repo === undefined ? {} : { repo }),
    ...(options.branch === undefined ? {} : { branch: options.branch }),
    ...(baseBranch === undefined ? {} : { baseBranch }),
    ...(options.edges === undefined ? {} : { edges: options.edges }),
    ...(options.issue === undefined ? {} : { issueId: options.issue }),
    ...(options.description === undefined ? {} : { description: options.description }),
    ...(options.launchSettings === undefined ? {} : { launchSettings: options.launchSettings }),
  });
  const fresh = await freshAgentLine(session, started.sessionId);
  // Which template its first message began with, so an orchestrator that wrote the whole prompt sees it was prefixed.
  const templateLine =
    started.template !== null
      ? `\n  Its first message begins with ${started.template}; start with --no-template to send your prompt alone.`
      : options.noTemplate === true && options.role !== undefined
        ? '\n  No role template: its first message is your prompt alone.'
        : '';
  const about = options.description === undefined ? '' : `\n  ${purposeAnswer(fresh.agent, 'Its')}`;
  const launch = fresh.agent.launchSettings === null ? '' : `\n  ${launchSettingsWords(fresh.agent)}`;
  return {
    text: `Started ${fresh.line}\n  ${checkout(started)} in ${tilde(started.worktree)}, ${inZone(fresh.refs, started.zoneId)}${templateLine}${about}${launch}`,
    json: { ...agentJson(fresh.refs, fresh.agent, session.caller), template: started.template },
  };
}

/** `roles`: the app's default roles, each with the first line of its template. */
export async function defaultRolesView(session: BoardSession): Promise<BoardView> {
  const roles = await session.client.call('orchestrator.roles', { token: session.token });
  const width = Math.max(0, ...roles.map((role) => role.name.length));
  return {
    text:
      roles.length === 0
        ? `The app has no default roles. ${HINTS.addRole[faceOf(session)]} adds one.`
        : roles.map((role) => `${role.name.padEnd(width)}  ${cut(role.body.split('\n')[0] ?? '', 80) || '(empty)'}`).join('\n'),
    json: roles,
  };
}

/** The zone a `roles` command's `--zone` names, if it names one. */
async function rolesZone(session: BoardSession, ref: string | undefined): Promise<Zone | undefined> {
  if (ref === undefined) return undefined;
  const object = new BoardRefs(await readBoard(session.client)).resolve(ref, session.caller);
  if (object.kind !== 'zone') throw new BoardError(`${ref} is a ${object.kind}, not a zone`);
  return object.zone;
}

/**
 * `roles set`: sets the app's default role `name`, used in any zone that saved no template of its own for it; with
 * `zone`, that zone's template for the name.
 */
export async function setDefaultRole(session: BoardSession, name: string, body: string, zoneRef?: string): Promise<BoardView> {
  const zone = await rolesZone(session, zoneRef);
  const role = await session.client.call('orchestrator.setRole', { token: session.token, name, body, ...(zone === undefined ? {} : { zoneId: zone.id }) });
  return {
    text:
      zone === undefined
        ? `Set the default role ${role.name}: a zone with no template of its own for ${role.name} starts its agents with it.`
        : `Set ${zone.name}'s template for ${role.name}: its agents in that role start with it.`,
    json: role,
  };
}

/** `roles remove`: removes the app's default role `name`, or with `zone` that zone's template for it. */
export async function removeDefaultRole(session: BoardSession, name: string, zoneRef?: string): Promise<BoardView> {
  const zone = await rolesZone(session, zoneRef);
  await session.client.call('orchestrator.removeRole', { token: session.token, name, ...(zone === undefined ? {} : { zoneId: zone.id }) });
  const shown = name.trim();
  return { text: zone === undefined ? `Removed the default role ${shown}.` : `Removed ${zone.name}'s template for ${shown}.`, json: { removed: shown } };
}

/** A crew prefab's member in a line: its id, role, harness, model and reasoning, and when it starts. */
function memberLine(member: PrefabMember, width: number): string {
  const what = [member.role ?? 'no role', member.harness, member.model, member.effort === null ? null : `${member.effort} effort`].filter(Boolean).join(' · ');
  const when = member.starts === 'prompt' ? 'starts on the prompt' : member.starts === 'handoff' ? "starts at the builder's first hand-off" : 'started by the lead';
  const checks = member.subagents.length === 0 ? '' : `, with ${member.subagents.map((each) => each.name).join(', ')}`;
  return `  ${member.id.padEnd(width)}  ${what}, ${when}${checks}`;
}

/** A crew prefab in a few lines: its name and what it is for, its round limit, and its members. */
function prefabLines(prefab: CrewPrefab): string {
  const width = Math.max(...prefab.members.map((member) => member.id.length));
  const tiles = prefab.onBoard === 'tiles' ? ', drawn as member tiles' : prefab.onBoard === 'huddle' ? ', drawn as a huddle: its first member is the chat' : '';
  return [
    `${prefab.name}${prefab.purpose === '' ? '' : `: ${prefab.purpose}`}`,
    `  At most ${prefab.roundLimit} review ${prefab.roundLimit === 1 ? 'round' : 'rounds'}${tiles}.`,
    ...prefab.members.map((member) => memberLine(member, width)),
  ].join('\n');
}

/** The library's prefab `name`, in ASCII case as names match, else a `BoardError` that says how to list them. */
async function libraryPrefab(session: BoardSession, name: string): Promise<LibraryPrefab> {
  const folded = (text: string) => text.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  const { prefabs, unreadable } = await session.client.call('orchestrator.prefabs', { token: session.token });
  const found = prefabs.find((each) => folded(each.name) === folded(name));
  if (found !== undefined) return found;
  const bad = unreadable.find((each) => folded(each.name) === folded(name));
  if (bad !== undefined) throw new BoardError(`the crew prefab ${bad.name} can't be read (${bad.reason}): remove it, or import it again`);
  throw BoardError.hinted(HINTS.prefabs, (hint) => `the library has no crew prefab named ${name.trim()}: ${hint} lists them`);
}

/** `prefab ls`: every prefab in the library, built-ins first, each with its members and what it is for. */
export async function prefabsView(session: BoardSession): Promise<BoardView> {
  const { prefabs, unreadable } = await session.client.call('orchestrator.prefabs', { token: session.token });
  const width = Math.max(...[...prefabs, ...unreadable].map((prefab) => prefab.name.length));
  return {
    text: [
      ...prefabs.map((prefab) => {
        const members = prefab.members.map((member) => member.id).join(', ');
        return `${prefab.name.padEnd(width)}  ${prefab.builtIn ? 'built-in' : 'saved   '}  ${members}${prefab.purpose === '' ? '' : `  ${cut(prefab.purpose, 80)}`}`;
      }),
      // Saved by an earlier release that read it looser: listed, so it can be removed or imported again.
      ...unreadable.map((bad) => `${bad.name.padEnd(width)}  unreadable  ${cut(bad.reason, 80)}: ${faceOf(session) === 'mcp' ? 'the user can remove it or import it again' : '`agent-board prefab remove` it, or import it again'}`),
    ].join('\n'),
    json: { prefabs, unreadable },
  };
}

/** `prefab show`: one prefab, its members in words, then its whole `.crew.json` file. */
export async function prefabView(session: BoardSession, name: string): Promise<BoardView> {
  const prefab = await libraryPrefab(session, name);
  return { text: `${prefabLines(prefab)}\n\n${prefabFile(prefab)}`, json: prefab };
}

/**
 * `prefab export`: writes the prefab's `.crew.json` file to `out`, never over one. Without, a file named after it in a
 * fresh temp folder: never the folder it runs in, which is often a checkout that a stray file would dirty.
 */
export async function exportPrefab(session: BoardSession, name: string, out: string | undefined): Promise<BoardView> {
  const prefab = await libraryPrefab(session, name);
  let path = out;
  try {
    path ??= join(mkdtempSync(join(tmpdir(), 'agent-board-prefab-')), prefabFileName(prefab));
    writeFileSync(path, prefabFile(prefab), { flag: 'wx' });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // No path yet: the temp folder itself could not be made.
    const where = tilde(path ?? tmpdir());
    throw new BoardError(code === 'EEXIST' ? `${where} exists already: give another --out` : `can't write ${where}: ${(error as Error).message}`);
  }
  return { text: `Wrote ${prefab.name} to ${tilde(path)}. Anyone can add it with \`agent-board prefab import\`.`, json: { prefab: prefab.name, path } };
}

/** The most a `.crew.json` file may be: a prefab is a few members, never more than this. */

/** The text of the file at `path`, for `what`: at most `maxBytes`, and only from the session's `fileFolders` when it has them. */
export function fileText(session: BoardSession, path: string, maxBytes: number, what: string): string {
  if (session.fileFolders !== undefined) return textInFolders(session.fileFolders, path, ['.json'], maxBytes, what).text;
  try {
    if (statSync(path).size > maxBytes) throw tooBig(path, what);
    return readFileSync(path, 'utf8');
  } catch (error) {
    throw unreadable(path, error);
  }
}

const tooBig = (path: string, what: string) => new BoardError(`${tilde(path)} is too big for ${what}`);

const unreadable = (path: string, error: unknown) =>
  error instanceof BoardError ? error : new BoardError(`can't read ${tilde(path)}: ${(error as Error).message}`);

/** The text and real path of the file at `path`, for `what`: at most `maxBytes`, and only one that `fileIn` allows. */
function textInFolders(folders: readonly string[], path: string, extensions: readonly string[], maxBytes: number, what: string): { text: string; real: string } {
  const real = fileIn(folders, path, extensions);
  try {
    return withPlainFile(real, (file, { size }) => {
      if (size > maxBytes) throw tooBig(path, what);
      return { text: readFileSync(file, 'utf8'), real };
    });
  } catch (error) {
    throw unreadable(path, error);
  }
}

/**
 * The real path of the file at `path`, links followed, if it has one of `extensions` and is in one of `folders`. Any
 * other is refused in the same words whether it is there or not, so the answer tells nothing of the rest of the disk.
 */
function fileIn(folders: readonly string[], path: string, extensions: readonly string[]): string {
  const realOf = (each: string) => {
    try {
      return realpathSync(each);
    } catch {
      return undefined;
    }
  };
  const real = realOf(path);
  const inside = folders.some((folder) => {
    const root = realOf(folder);
    return root !== undefined && real?.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
  });
  if (real === undefined || !inside || !extensions.includes(extname(real).toLowerCase())) {
    throw new BoardError(`can't read ${path}: this tool reads only a ${extensions.join(' or ')} file that is in ${folders.join(' or ')}. Write it there, then call this again`);
  }
  return real;
}

/** A `.crew.json` file's text, as `prefab import` and `prefab draft` read it: at most `MAX_PREFAB_FILE_BYTES`. */
const prefabFileText = (session: BoardSession, path: string) => fileText(session, path, MAX_PREFAB_FILE_BYTES, 'a crew prefab file');

/**
 * `prefab import`: reads a `.crew.json` file and shows it whole, as it would be added; with `add`, adds it to the
 * library (with `replace`, over a saved one of the same name).
 */
export async function importPrefab(session: BoardSession, path: string, options: { add: boolean; replace: boolean }): Promise<BoardView> {
  const text = prefabFileText(session, path);
  let prefab: CrewPrefab;
  try {
    prefab = parsePrefab(text);
  } catch (error) {
    throw new BoardError(`${tilde(path)}: ${(error as Error).message}`);
  }
  const whole = `${prefabLines(prefab)}\n\n${prefabFile(prefab)}`;
  if (!options.add) {
    return { text: `${tilde(path)} holds this crew prefab:\n\n${whole}\nNothing is added yet: run it again with --add to add it to the library.`, json: prefab };
  }
  const saved = await session.client.call('orchestrator.savePrefab', { token: session.token, text, ...(options.replace ? { replace: true } : {}) });
  return { text: `Added ${saved.name} to the crew prefab library:\n\n${whole}`, json: saved };
}

/** One `--assumed` line as the daemon takes it: `[<id>] <line>` is about the member, input or loop gate with that id. */
function assumedLine(line: string): PrefabAssumption {
  const about = /^\s*\[([^\]\s]+)\]\s*(.*)$/s.exec(line);
  return about === null ? { text: line, about: null } : { text: about[2]!, about: about[1]! };
}

/**
 * `prefab draft`: gives a `.crew.json` file to the user as a draft, read as `prefab import` reads it and checked as it
 * is, with a line for each thing the caller assumed. Nothing is saved, started or changed.
 */
export async function draftPrefab(session: BoardSession, path: string, assumed: readonly string[]): Promise<BoardView> {
  const token = agentToken(session, 'draft a crew prefab for the user');
  const text = prefabFileText(session, path);
  let draft: PrefabDraft;
  try {
    draft = await session.client.call('board.draftPrefab', { token, text, assumptions: assumed.map(assumedLine) });
  } catch (error) {
    if (!(error instanceof DaemonRpcError) || error.code !== RPC_ERROR.invalidParams) throw error;
    throw new BoardError(`${tilde(path)}: ${error.message}`);
  }
  const lines = draft.assumptions.map((each) => `  - ${each.about === null ? '' : `[${each.about}] `}${each.text}`);
  return {
    text:
      `Drafted ${draft.prefab.name} for the user: they open it on its board, then start, save or delete it. It waits in their Needs you, the crew library and ⌘K.` +
      `\nGive them this link in your reply, which opens it: ${prefabDraftLink(draft.id)}` +
      (lines.length === 0 ? '' : `\nWhat you assumed:\n${lines.join('\n')}`),
    json: draft,
  };
}

/** `prefab remove`: removes a prefab the library saved. */
export async function removePrefab(session: BoardSession, name: string): Promise<BoardView> {
  await session.client.call('orchestrator.removePrefab', { token: session.token, name });
  return { text: `Removed the crew prefab ${name.trim()}.`, json: { removed: name.trim() } };
}

/** What a prefab sets itself, which a start with a prefab can't: the names the MCP gives them. */
export const PREFAB_SETS = ['solo', 'harness', 'model', 'effort', 'role', 'template', 'base', 'edges', 'env', 'settings'] as const;

/**
 * The checks a start's prefab and chat pass, the CLI's and the MCP's alike: `set` is the first of `PREFAB_SETS` given,
 * if any. Returns the chat, read.
 */
export function checkPrefabStart(prefab: string | undefined, chat: string | undefined, set: (typeof PREFAB_SETS)[number] | undefined): 'implementer' | 'lead' | undefined {
  if (prefab === undefined) {
    if (chat !== undefined) throw new BoardError('chat picks the kind of huddle chat a huddle prefab starts: give a prefab too');
    return undefined;
  }
  if (set === 'solo') throw new BoardError("a prefab starts its own tiles, so solo has nothing to change there: drop solo, or the prefab");
  if (set !== undefined) throw new BoardError(`${set} is the prefab's to set: with a prefab, give only the prompt (or a file of it), zone, repo, issue, chat, name, branch and description`);
  if (chat !== undefined && chat !== 'implementer' && chat !== 'lead') throw new BoardError('chat is implementer or lead');
  return chat;
}

export interface StartPrefabOptions {
  name: string;
  prompt: string;
  zone?: string;
  /** In a group, the absolute path of the repo (or a folder in one) to cut its worktree from. */
  repo?: string;
  issue?: string;
  /** For a huddle prefab, the kind of chat in place of the prefab's. */
  chat?: 'implementer' | 'lead';
  /** What its first agent is for, as `NewAgentOptions.description`. */
  description?: string;
  /** Its first agent's name, in place of the prefab's, as `NewAgentOptions.name`. */
  agentName?: string;
  /** Its first agent's branch, as `NewAgentOptions.branch`. */
  branch?: string;
}

/** `new --prefab`: starts a crew from a prefab, its builder or lead with the prompt, and says which members start later. */
export async function startPrefab(session: BoardSession, options: StartPrefabOptions): Promise<BoardView> {
  const { caller, token, refs } = await orchestratingCaller(session);
  let zoneId: string | undefined;
  if (options.zone !== undefined) {
    const object = refs.resolve(options.zone, caller);
    if (object.kind !== 'zone') throw new BoardError(`${options.zone} is a ${object.kind}, not a zone`);
    zoneId = object.zone.id;
  }
  const crew = await session.client.call('orchestrator.startPrefab', {
    token,
    name: options.name,
    prompt: options.prompt,
    ...(zoneId === undefined ? {} : { zoneId }),
    ...(options.repo === undefined ? {} : { repo: options.repo }),
    ...(options.issue === undefined ? {} : { issueId: options.issue }),
    ...(options.chat === undefined ? {} : { huddleChat: options.chat }),
    ...(options.description === undefined ? {} : { description: options.description }),
    ...(options.agentName === undefined ? {} : { agentName: options.agentName }),
    ...(options.branch === undefined ? {} : { branch: options.branch }),
  });
  const lines = [crew.crew === null ? `Started a crew from ${crew.prefab}:` : `Started crew:${crew.crew} from ${crew.prefab}:`];
  const json: unknown[] = [];
  for (const started of crew.started) {
    const fresh = await freshAgentLine(session, started.sessionId);
    lines.push(`  ${started.member}: ${fresh.line}`, `    ${checkout(started)} in ${tilde(started.worktree)}, ${inZone(fresh.refs, started.zoneId)}`);
    if (options.description !== undefined && started === crew.started[0]) lines.push(`    ${purposeAnswer(fresh.agent, 'Its')}`);
    json.push({ member: started.member, ...agentJson(fresh.refs, fresh.agent, session.caller) });
  }
  const builder = crew.started[0]?.member ?? 'the builder';
  for (const later of crew.later) {
    lines.push(
      later.starts === 'handoff'
        ? `  ${later.member}: starts on ${builder}'s branch each time ${builder} hands off, a fresh one each round`
        : `  ${later.member}: for ${builder} to start when its work is ready`,
    );
  }
  if (crew.crew !== null) {
    lines.push(
      faceOf(session) === 'mcp'
        ? `\`wait\` with \`agents: ["crew:${crew.crew}"]\` waits until it stops.`
        : `agent-board crew show crew:${crew.crew} follows its rounds; agent-board wait crew:${crew.crew} waits until it stops.`,
    );
  }
  return { text: lines.join('\n'), json: { prefab: crew.prefab, crew: crew.crew === null ? null : `crew:${crew.crew}`, started: json, later: crew.later } };
}

/** What a crew's stop says, in words. */
const CREW_STOP_WORDS: Record<CrewStop, string> = {
  'ready-to-merge': 'ready to merge',
  'round-limit': 'stopped at its round limit',
  stopped: 'stopped',
  merged: 'merged, its agents closed',
  'builder-gone': 'stopped: its builder is gone',
  done: 'done, its agents closed',
};

/** A crew in lines: its state, its builder, and each round's reviewers with what they said. */
function crewLines(crew: Crew, name: (sessionId: string) => string): string[] {
  // A round limit of 0 is a loop gate with none.
  const of = crew.roundLimit === 0 ? '' : ` of ${crew.roundLimit}`;
  const reached = crew.roundLimit === 0 ? crew.round : Math.min(crew.round, crew.roundLimit);
  const state =
    crew.stopped === null
      ? `round ${crew.round}${of}, ${crew.phase === 'building' ? 'building' : 'reviewing'}${crew.needsYou ? ', needs you' : ''}`
      : `${CREW_STOP_WORDS[crew.stopped]} after round ${reached}${of}`;
  const waits = (crew.waiting ?? []).map(
    (wait) =>
      `  waiting: ${wait.kind === 'user' ? `your approval (${wait.at})` : `${wait.kind === 'gate' ? `loop gate ${wait.at}` : wait.kind === 'merge' ? `the merge for ${wait.at}` : wait.at} for ${wait.missing.join(', ')}`}${wait.until === null ? '' : `, until ${wait.until}`}`,
  );
  const said = (reviewer: CrewReviewer) =>
    reviewer.verdict === null
      ? reviewer.blockers === null ? 'reviewing' : 'left no verdict'
      : `${reviewer.verdict}${reviewer.blockers ? `, ${reviewer.blockers} ${reviewer.blockers === 1 ? 'blocker' : 'blockers'} open` : ''}`;
  return [
    `crew:${crew.id}  ${crew.prefab}  ${state}`,
    `  builder: ${name(crew.builder)}`,
    ...crew.reviewers.map((reviewer) => `  round ${reviewer.round}: ${reviewer.member} ${name(reviewer.sessionId)} (${said(reviewer)})`),
    ...waits,
  ];
}

/** `agent-board crew [show <crew>]`: the running crews, or one. */
export async function crewsView(session: BoardSession, crewRef?: string): Promise<BoardView> {
  const crews = await session.client.call('orchestrator.crews', { token: session.token, ...(crewRef === undefined ? {} : { crewId: crewRef }) });
  const refs = new BoardRefs(await readBoard(session.client));
  const name = (sessionId: string) => {
    const agent = refs.board.agents.find((each) => each.sessionId === sessionId);
    return agent === undefined ? `${sessionId.slice(0, 8)} (gone)` : `${agent.name} (${refs.refOf({ kind: 'agent', agent })})`;
  };
  const text = crews.length === 0 ? 'No crews: agent-board new --prefab starts one.' : crews.flatMap((crew) => crewLines(crew, name)).join('\n');
  return { text, json: crews };
}

/** `agent-board crew stop <crew>`. */
export async function stopCrew(session: BoardSession, crewRef: string): Promise<BoardView> {
  const crew = await session.client.call('orchestrator.stopCrew', { token: session.token, crewId: crewRef });
  return { text: `Stopped crew:${crew.id}: no more reviewers start, and no reviews go back. Its agents are left as they are.`, json: crew };
}

/** `agent-board crew round <crew>`: another round for a crew stopped at its limit. */
export async function crewRound(session: BoardSession, crewRef: string): Promise<BoardView> {
  const crew = await session.client.call('orchestrator.crewRound', { token: session.token, crewId: crewRef });
  const went =
    crew.phase === 'building'
      ? `round ${crew.round - 1}'s reviews went back to its builder`
      : `round ${crew.round}'s reviews go back to its builder once it can take them`;
  return { text: `crew:${crew.id} takes another round (now ${crew.roundLimit}): ${went}.`, json: crew };
}

/** How often `wait crew:<id>` asks after its crew. */
const CREW_WAIT_POLL_MS = 1000;

/** `agent-board wait crew:<id>`: until the crew stops, or `timeoutMs` passes. */
export async function waitForCrew(session: BoardSession, crewRef: string, timeoutMs: number | undefined): Promise<BoardView & { timedOut: boolean }> {
  const until = timeoutMs === undefined ? Infinity : Date.now() + timeoutMs;
  for (;;) {
    const [crew] = await session.client.call('orchestrator.crews', { token: session.token, crewId: crewRef });
    const left = until - Date.now();
    if (crew!.stopped !== null || left <= 0) {
      const view = await crewsView(session, crewRef);
      return { ...view, timedOut: crew!.stopped === null };
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(CREW_WAIT_POLL_MS, left)));
  }
}

/** How much of the message `send` prints as the agent reads it. */
const SENT_PREVIEW_LENGTH = 120;

/** What `send` prints first for how it went, before the agent's line. */
const SENT_LINES: Record<SendDelivery, string> = {
  started: 'Sent to',
  'queued-until-up': "Queued until it's up, after its first prompt:",
  waking: "Waking it with the message, typed once it's up:",
  'queued-in-turn': 'A turn started as it was typed: queued for after that turn, not yet seen taken up, at',
  'queued-after-turn': 'Queued until its turn ends, then sent as a turn of its own:',
  'queued-while-typing': 'Queued, not sent: the user is typing at its prompt. Sent as a message of its own once they stop:',
  cleared: 'Pressed Ctrl-U on what was typed at its prompt:',
};

/**
 * `send`: the agent's next message, queued until its session is up if it isn't yet; or, with `submit` or `clear`,
 * Enter pressed on what sits unsent at its prompt, or that cleared. Says how it went: a message typed whose turn never
 * started is refused by the daemon, saying so.
 */
export async function sendToAgent(
  session: BoardSession,
  ref: string,
  what: { text: string } | { submit: true } | { clear: true },
): Promise<BoardView> {
  const { token, agent } = await orchestratorTarget(session, ref);
  // One key for a message, whatever tries it takes: a try again after a dropped connection is known by it, and the
  // message is delivered once. A submit or clear carries none, so it is never made twice.
  const key = 'text' in what ? { key: randomBytes(8).toString('hex') } : {};
  const { delivery, typed } = await session.client.call('orchestrator.send', { token, sessionId: agent.sessionId, ...what, ...key });
  const fresh = await freshAgentLine(session, agent.sessionId);
  const first = 'submit' in what && delivery === 'started' ? 'Sent what was typed at its prompt:' : SENT_LINES[delivery];
  // How the message it reads starts: with the sender mark, when an agent sent it.
  const reads = typed === undefined ? '' : `\nIt reads: ${cut(typed, SENT_PREVIEW_LENGTH)}`;
  return {
    text: `${first} ${fresh.line}${reads}`,
    json: {
      ...agentJson(fresh.refs, fresh.agent, session.caller),
      queued: delivery === 'queued-until-up' || delivery === 'queued-after-turn' || delivery === 'queued-while-typing',
      delivery,
      ...(typed === undefined ? {} : { typed }),
    },
  };
}

/** `wait`: until the agents' turns end (or `until`'s states), or the timeout. With `crew`, its crew's too. */
export async function waitForAgents(
  session: BoardSession,
  agentRefs: string[],
  options: { until?: WaitState[]; any?: boolean; timeoutMs?: number; crew?: boolean },
): Promise<BoardView & { timedOut: boolean }> {
  const { caller, token, refs } = await orchestratingCaller(session);
  const ids = agentRefs.map((ref) => resolveAgent(refs, ref, caller).sessionId);
  const result = await session.client.call('orchestrator.wait', {
    token,
    sessionIds: ids,
    ...(options.crew ? { crew: true } : {}),
    ...(options.until === undefined ? {} : { states: options.until }),
    ...(options.any ? { any: true } : {}),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  const lines = result.agents.map((agent) => agentLine(refs, agent, caller));
  const head = result.timedOut
    ? `Timed out: ${options.any ? 'none is' : 'not all are'} there yet. Wait again, or look closer with ${HINTS.show[faceOf(session)]}.`
    : null;
  return {
    text: [...(head === null ? [] : [head]), ...lines].join('\n'),
    json: { timedOut: result.timedOut, agents: result.agents.map((agent) => agentJson(refs, agent, caller)) },
    timedOut: result.timedOut,
  };
}

/** What `watchCrew` heard: its events' lines, the cursor to hear on from, and whether it heard none in time. */
export interface CrewNews {
  lines: string[];
  json: unknown[];
  cursor: string;
  missed: boolean;
  timedOut: boolean;
}

/**
 * `watch` and the MCP `wait` with `since`: the crew events after `since` of the agents named and, with `crew`, its
 * crew's, as soon as there is one, or none once `timeoutMs` passes.
 */
export async function watchCrew(
  session: BoardSession,
  agentRefs: string[],
  options: { crew?: boolean; since: string; kinds?: CrewEventKind[]; timeoutMs?: number },
): Promise<CrewNews> {
  const { caller, token, refs } = await orchestratingCaller(session);
  const ids = agentRefs.map((ref) => resolveAgent(refs, ref, caller).sessionId);
  const result = await session.client.call('orchestrator.wait', {
    token,
    sessionIds: ids,
    ...(options.crew || ids.length === 0 ? { crew: true } : {}),
    since: options.since,
    ...(options.kinds === undefined ? {} : { kinds: options.kinds }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  // An agent started since the board was read has no ref yet: read it again.
  const fresh = result.events.some((event) => !refs.board.agents.some((agent) => agent.sessionId === event.sessionId))
    ? new BoardRefs(await readBoard(session.client))
    : refs;
  return {
    lines: result.events.map((event) => crewEventLine(fresh, event)),
    json: result.events.map((event) => ({ ...event, agent: fresh.of('agent', event.sessionId) })),
    cursor: result.cursor,
    missed: result.missed,
    timedOut: result.timedOut,
  };
}

/** A crew event as a line: `[<cursor>] <ref> <name>  <kind>: <detail>`. */
function crewEventLine(refs: BoardRefs, event: CrewEvent): string {
  return `[${event.cursor}] ${refs.of('agent', event.sessionId)} ${event.name}  ${event.kind}${event.detail === null ? '' : `: ${event.detail}`}`;
}

/** `read`: the agent's final message, or a file of its worktree. */
export async function readAgent(session: BoardSession, ref: string, path: string | undefined): Promise<BoardView> {
  const { token, agent } = await orchestratorTarget(session, ref);
  const result = await session.client.call('orchestrator.read', { token, sessionId: agent.sessionId, ...(path === undefined ? {} : { path }) });
  return { text: result.text, json: result };
}

/** `interrupt`: ends the agent's turn. */
export async function interruptAgent(session: BoardSession, ref: string): Promise<BoardView> {
  const { token, agent } = await orchestratorTarget(session, ref);
  await session.client.call('orchestrator.interrupt', { token, sessionId: agent.sessionId });
  const fresh = await freshAgentLine(session, agent.sessionId);
  return { text: `Interrupted ${fresh.line}`, json: agentJson(fresh.refs, fresh.agent, session.caller) };
}

/** What an effort change says of when the agent takes it. */
const EFFORT_APPLIES = {
  now: 'now',
  'after-turn': 'once its turn ends',
  restart: 'when it is next started',
} as const;

/**
 * `effort`: sets the agent's reasoning effort, as its tile's Reasoning menu does: typed at a Claude agent's prompt
 * now, or once its turn ends if it is mid-turn; a Codex agent takes it when next started.
 */
export async function setAgentEffort(session: BoardSession, ref: string, effort: string): Promise<BoardView> {
  const { token, agent } = await orchestratorTarget(session, ref);
  const { applies } = await session.client.call('orchestrator.setEffort', { token, sessionId: agent.sessionId, effort: effort as Effort });
  const fresh = await freshAgentLine(session, agent.sessionId);
  return {
    text: `Set ${effort} effort, taken ${EFFORT_APPLIES[applies]}: ${fresh.line}`,
    json: { ...agentJson(fresh.refs, fresh.agent, session.caller), applies },
  };
}

/**
 * `rename`: renames any agent's tile, `me` for the caller's own, and sets what it is for (`description`, '' clears
 * it): either or both. The last rename wins; the tile's hover card says who made it and when.
 */
export async function renameAgent(session: BoardSession, ref: string, change: { name?: string | undefined; description?: string | undefined }): Promise<BoardView> {
  if (change.name === undefined && change.description === undefined) throw BoardError.flagged('give a new name, a --description, or both');
  const { token, agent } = await orchestratorTarget(session, ref);
  await session.client.call('orchestrator.rename', {
    token,
    sessionId: agent.sessionId,
    ...(change.name === undefined ? {} : { name: change.name }),
    ...(change.description === undefined ? {} : { description: change.description }),
  });
  const fresh = await freshAgentLine(session, agent.sessionId);
  const renamed = change.name === undefined || fresh.agent.name === agent.name ? '' : `Renamed ${agent.name} to ${fresh.agent.name}. `;
  const about = change.description === undefined ? '' : `\n${purposeAnswer(fresh.agent, 'Its')}`;
  return { text: `${renamed}${fresh.line}${about}`, json: agentJson(fresh.refs, fresh.agent, session.caller) };
}

/**
 * `expand --pin` / `--unpin`: pins the agent's tile expanded, or unpins it, as its tile's Keep open does. Pinned, it
 * stays expanded where it is, at its size, and opens again by itself; nothing collapses, moves or resizes it.
 */
export async function pinAgentExpanded(session: BoardSession, ref: string, pinned: boolean): Promise<BoardView> {
  const { token, agent } = await orchestratorTarget(session, ref);
  await session.client.call('orchestrator.pinExpanded', { token, sessionId: agent.sessionId, pinned });
  const fresh = await freshAgentLine(session, agent.sessionId);
  return {
    text: `${pinned ? 'Pinned expanded: it stays open where it is until unpinned' : 'Unpinned: it may be collapsed, moved and resized again'}: ${fresh.line}`,
    json: agentJson(fresh.refs, fresh.agent, session.caller),
  };
}

/**
 * `watches`: the watches of the huddle `ref` is the chat or a helper of, changed first if `change` names any (each
 * kind it names, and how often). They read its pull request with the user's own `gh`, and only read.
 */
export async function huddleWatches(session: BoardSession, ref: string, change: HuddleWatchChange): Promise<BoardView> {
  const { token, agent } = await orchestratorTarget(session, ref);
  let chatId = agent.huddleChat ? agent.sessionId : agent.huddle;
  if (change.watches !== undefined || change.everyMinutes !== undefined || change.nextRound !== undefined) {
    ({ agent: { sessionId: chatId } } = await session.client.call('orchestrator.setWatches', { token, sessionId: agent.sessionId, ...change }));
  }
  if (chatId === null) throw new BoardError(`${ref} is in no huddle: only a huddle's chat and its helpers have watches`);
  const fresh = await freshAgentLine(session, chatId);
  const watch = fresh.agent.watch ?? huddleWatchOf(null, null);
  const pullRequest = watch.pullRequest === null ? 'no pull request yet' : `${watch.pullRequest.repo}#${watch.pullRequest.number} (${watch.pullRequest.state})`;
  const lines = [
    `Watches of ${fresh.line}`,
    `  ${watchesSummary(watch.settings)}; ${pullRequest}${watch.checkedAt === null ? '' : `, checked ${watch.checkedAt}`}`,
    ...(watch.problem === null ? [] : [`  Could not read it: ${watch.problem}`]),
    ...watch.news.map((news) => `  New: ${news.text}`),
  ];
  return { text: lines.join('\n'), json: { ...agentJson(fresh.refs, fresh.agent, session.caller), watch } };
}

/** How `reviews` says how a round stands: its verdict once kept. */
const keptReviewStands = (kept: KeptReview): string => {
  if (kept.status === 'reviewing') return 'under way';
  if (kept.status === 'failed') return `failed: ${kept.failedBecause ?? 'no review was left'}`;
  return kept.verdict === null ? 'no verdict' : kept.verdict.replaceAll('-', ' ');
};

/**
 * `reviews`: the reviews the board kept, by pull request and round, for what `of` names: a pull request (#n or
 * owner/repo#n), a branch, or an agent (its own branch, or the one it reviews). One review's text is printed whole:
 * that of `round`, or else of the last round that has one.
 */
export async function keptReviews(session: BoardSession, of: string, round?: number): Promise<BoardView> {
  const all = await session.client.call('keptReview.list', undefined);
  const pullRequest = /^(?:([^\s#]+\/[^\s#]+))?#(\d+)$/.exec(of);
  let found: KeptReview[];
  if (pullRequest !== null) {
    const [, repo, number] = pullRequest;
    found = all.filter((kept) => kept.pullRequest?.number === Number(number) && (repo === undefined || kept.pullRequest.repo.toLowerCase() === repo.toLowerCase()));
  } else {
    found = all.filter((kept) => kept.branch === of);
    if (found.length === 0) {
      const { caller, refs } = await orchestratingCaller(session);
      found = await session.client.call('keptReview.list', { sessionId: resolveAgent(refs, of, caller).sessionId });
    }
  }
  if (round !== undefined && !found.some((kept) => kept.round === round)) throw new BoardError(`${of} has no review round ${round}`);
  if (found.length === 0) return { text: `No reviews kept for ${of}`, json: [] };
  const shownRound = round ?? found.findLast((kept) => kept.review !== null)?.round;
  const lines = found.map((kept) => {
    const pr = kept.pullRequest === null ? '' : ` (${kept.pullRequest.repo}#${kept.pullRequest.number})`;
    return `Round ${kept.round} of ${kept.branch}${pr}: ${keptReviewStands(kept)}, commit ${kept.head}, by ${kept.reviewer.name}`;
  });
  const texts = found.flatMap((kept) => (kept.round === shownRound && kept.review !== null ? ['', `--- Round ${kept.round}, by ${kept.reviewer.name} ---`, kept.review.trimEnd()] : []));
  return { text: [...lines, ...texts].join('\n'), json: round === undefined ? found : found.filter((kept) => kept.round === round) };
}

/** How `new-agents-on` says where a huddle puts its starts. */
const NEW_AGENTS_ON_WORDS: Record<NewAgentsOn, string> = {
  huddle: 'inside it, on its own board',
  board: 'on the main board, each a huddle of its own',
};

/**
 * `new-agents-on`: where the huddle `ref` is the chat or a helper of puts the agents it and its helpers start, set
 * first to `on` if given: inside it, or on the main board.
 */
export async function newAgentsOn(session: BoardSession, ref: string, on: NewAgentsOn | undefined): Promise<BoardView> {
  const { token, agent } = await orchestratorTarget(session, ref);
  let chatId = agent.huddleChat ? agent.sessionId : agent.huddle;
  if (on !== undefined) ({ agent: { sessionId: chatId } } = await session.client.call('orchestrator.setNewAgentsOn', { token, sessionId: agent.sessionId, on }));
  if (chatId === null) throw new BoardError(`${ref} is in no huddle: only a huddle puts the agents it starts somewhere`);
  const fresh = await freshAgentLine(session, chatId);
  const now = fresh.agent.newAgentsOn ?? 'huddle';
  return { text: `${fresh.line}\n  New agents it starts go ${NEW_AGENTS_ON_WORDS[now]} (${now})`, json: { ...agentJson(fresh.refs, fresh.agent, session.caller), newAgentsOn: now } };
}

/**
 * `role`: gives the agent a role, or none with null, as its tile's Role menu does. Only the role changes: its session
 * isn't restarted, and no template is sent to it unless `sendTemplate` asks, when its new role's template goes to it
 * as a message from the caller (a role with none sends nothing, and says so).
 */
export async function giveAgentRole(session: BoardSession, ref: string, role: string | null, sendTemplate = false): Promise<BoardView> {
  const { token, agent } = await orchestratorTarget(session, ref);
  const { template } = await session.client.call('orchestrator.giveRole', { token, sessionId: agent.sessionId, role, ...(sendTemplate ? { sendTemplate } : {}) });
  const fresh = await freshAgentLine(session, agent.sessionId);
  const given = fresh.agent.roleName ?? fresh.agent.role;
  const done = given === null ? 'Took the role away' : `Gave the role ${given}`;
  return {
    text: `${done}${template === undefined ? '' : TEMPLATE_SENT[template]}: ${fresh.line}`,
    json: { ...agentJson(fresh.refs, fresh.agent, session.caller), ...(template === undefined ? {} : { template }) },
  };
}

/** What `role --send-template` adds for how the template went. */
const TEMPLATE_SENT: Record<NonNullable<GivenRole['template']>, string> = {
  none: '; the role has no template, so nothing was sent',
  started: ', and sent it the role\'s template',
  'queued-until-up': ", and queued the role's template until it's up",
  waking: ", and woke it with the role's template",
  'queued-in-turn': ", and queued the role's template for after its turn",
  'queued-after-turn': ", and queued the role's template until its turn ends",
  'queued-while-typing': ", and queued the role's template until the user stops typing at its prompt",
};

/** `continue`: resumes a rate-limited agent's turn on usage credits, as its harness offers. */
export async function continueAgent(session: BoardSession, ref: string): Promise<BoardView> {
  const { token, agent } = await orchestratorTarget(session, ref);
  await session.client.call('orchestrator.continueOnCredits', { token, sessionId: agent.sessionId });
  const fresh = await freshAgentLine(session, agent.sessionId);
  return { text: `Continued on credits ${fresh.line}`, json: agentJson(fresh.refs, fresh.agent, session.caller) };
}

/**
 * `restart`: starts an ended agent again in place, carrying on its conversation; with `fresh`, a new conversation
 * (on `prompt`, if any) in the same tile, worktree and branch. With `launchSettings`, it starts with those instead (each
 * part given replaces its part; an empty one clears it), stopping it first if it runs.
 */
export async function restartAgent(session: BoardSession, ref: string, anew?: { prompt?: string }, launchSettings?: LaunchSettings): Promise<BoardView> {
  const { token, agent } = await orchestratorTarget(session, ref);
  await session.client.call('orchestrator.restart', {
    token,
    sessionId: agent.sessionId,
    ...(anew === undefined ? {} : { fresh: true, ...(anew.prompt === undefined ? {} : { prompt: anew.prompt }) }),
    ...(launchSettings === undefined ? {} : { launchSettings }),
  });
  const fresh = await freshAgentLine(session, agent.sessionId);
  const keys = launchSettings === undefined ? '' : `\n  ${launchSettingsWords(fresh.agent)}`;
  return { text: `Restarted ${fresh.line}${keys}`, json: agentJson(fresh.refs, fresh.agent, session.caller) };
}

/** `pause`: hibernates an idle agent, ending its session to free what it held, its conversation kept for its wake. */
export async function pauseAgent(session: BoardSession, ref: string): Promise<BoardView> {
  const { token, refs, agent } = await orchestratorTarget(session, ref);
  const paused = await session.client.call('orchestrator.pause', { token, sessionId: agent.sessionId });
  return {
    text: `Paused ${refs.of('agent', agent.sessionId)} ${agent.name}: hibernated. ${HINTS.wake[faceOf(session)]}, a message or a hand-off wakes it.`,
    json: agentJson(refs, paused, session.caller),
  };
}

/** `wake`: starts a paused agent, or one a restart stopped, again, carrying on its conversation. */
export async function wakeAgent(session: BoardSession, ref: string): Promise<BoardView> {
  const { token, agent } = await orchestratorTarget(session, ref);
  // One key for this wake, whatever tries it takes: a try again after a dropped connection never wakes it twice.
  await session.client.call('orchestrator.wake', { token, sessionId: agent.sessionId, key: randomBytes(8).toString('hex') });
  const fresh = await freshAgentLine(session, agent.sessionId);
  return { text: `Woke ${fresh.line}`, json: agentJson(fresh.refs, fresh.agent, session.caller) };
}

/**
 * `close`: ends the agent's session and takes its tile off the board, with its worktree and branch unless they hold
 * unsaved work; with `remove`, deletes it with its worktree and branch, or refuses.
 */
export async function closeAgent(session: BoardSession, ref: string, remove: boolean): Promise<BoardView> {
  const { token, refs, agent } = await orchestratorTarget(session, ref);
  const label = `${refs.of('agent', agent.sessionId)} ${agent.name}`;
  const kept = await session.client.call('orchestrator.close', { token, sessionId: agent.sessionId, remove });
  if (remove) return { text: `Removed ${label}, its worktree and its branch.`, json: null };
  const closed = `Closed ${label} and took its tile off the board`;
  if (kept !== null) return { text: `${closed}. Its worktree ${kept.worktree} and branch ${kept.branch} stay: ${kept.why}.`, json: { kept } };
  return { text: agent.ownsWorktree ? `${closed}, with its worktree and branch: nothing in them was unsaved.` : `${closed}.`, json: { kept: null } };
}

/**
 * `close <ref…> --remove --ask` and `ask_to_remove`: asks the user, in one Allow/Deny prompt, to remove tiles
 * the orchestrator did not start; nothing is removed unless the user presses Allow. Waits for the answer, unless
 * `detached`; either way the ask outlives the call, and an answer no call waits on comes to the prompt as a message.
 */
export async function askToRemove(session: BoardSession, agentRefs: readonly string[], timeoutMs?: number, detached = false): Promise<BoardView> {
  const { caller, token, refs } = await orchestratingCaller(session);
  const sessionIds = agentRefs.map((ref) => resolveAgent(refs, ref, caller).sessionId);
  const result = await session.client.call('orchestrator.askRemove', {
    token,
    sessionIds,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(detached ? { detached } : {}),
  });
  if ('left' in result) return { text: removeAskLeftText(result.left, !detached), json: result };
  return { text: removeAskText(result), json: result };
}

/**
 * `orchestrate handover`: hands the orchestrator `fromRef`'s crew and what it made (notes, lane labels, clocks, shapes,
 * connectors, zones and edges) to the orchestrator `toRef`, which may then arrange, edit, remove and close them.
 * `fromRef` may name an orchestrator since removed, whose crew is still on the board.
 */
export async function handOver(session: BoardSession, fromRef: string, toRef: string): Promise<BoardView> {
  const { caller, token, refs } = await orchestratingCaller(session);
  const [from, to] = [resolveHandoverFrom(refs, fromRef, caller), resolveAgent(refs, toRef, caller)];
  const { crew, made } = await session.client.call('orchestrator.handover', { token, from: from.sessionId, to: to.sessionId });
  const agentsText = crew.length === 0 ? 'no agents' : crew.map((agent) => `${refs.of('agent', agent.sessionId)} ${agent.name}`).join(', ');
  return {
    text: `Handed ${refs.of('agent', from.sessionId)} ${from.name}'s crew to ${refs.of('agent', to.sessionId)} ${to.name}: ${agentsText}, and ${made} thing${made === 1 ? '' : 's'} on the board.`,
    json: { crew: crew.map((agent) => agentJson(refs, agent, caller)), made },
  };
}

/** `activity`: what orchestrators did and tried, newest first. */
export async function activityView(session: BoardSession, of: string | undefined, limit: number | undefined): Promise<BoardView> {
  const refs = new BoardRefs(await readBoard(session.client));
  const orchestratorId = of === undefined ? undefined : resolveAgent(refs, of, session.caller).sessionId;
  const entries = await session.client.call('orchestrator.activity', {
    ...(orchestratorId === undefined ? {} : { orchestratorId }),
    ...(limit === undefined ? {} : { limit }),
  });
  const line = (entry: OrchestratorActivity) => {
    const target = entry.targetName === null ? '' : ` ${entry.targetName}`;
    const detail = entry.detail === '' ? '' : `: ${cut(entry.detail, 80)}`;
    const outcome = entry.outcome === 'done' ? '' : `  REFUSED: ${entry.reason ?? ''}`;
    return `${entry.at}  ${entry.orchestratorName}  ${entry.action}${target}${detail}${outcome}`;
  };
  return { text: entries.length === 0 ? 'No orchestrator has done anything yet.' : entries.map(line).join('\n'), json: entries };
}

/** `handoff`: the caller hands its work over its own outgoing edges, or with `to` over its edge to that agent alone. */
export async function handOff(session: BoardSession, options: HandoffPayload & { to?: string }): Promise<BoardView> {
  if (session.token === undefined || session.caller === null) {
    throw new BoardError(`Only an agent in an agent-board session can hand off: there is no ${BOARD_TOKEN_ENV} here.`);
  }
  const refs = new BoardRefs(await readBoard(session.client));
  const to = options.to === undefined ? undefined : resolveAgent(refs, options.to, session.caller).sessionId;
  const outcomes = await session.client.call('board.handoff', {
    token: session.token,
    ...(to === undefined ? {} : { to }),
    ...(options.message === undefined ? {} : { message: options.message }),
    ...(options.handoverPath === undefined ? {} : { handoverPath: options.handoverPath }),
    ...(options.json === undefined ? {} : { json: options.json }),
  });
  const line = ({ to: id, outcome, name, reason }: (typeof outcomes)[number]) => {
    const agent = refs.board.agents.find((each) => each.sessionId === id);
    return `  ${refs.of('agent', id)}${agent === undefined ? '' : ` ${agent.name}`}: ${outcome} ${name}${reason === null ? '' : `: ${reason}`}`;
  };
  return {
    text:
      outcomes.length === 0
        ? 'No edge leaves your tile, so nothing was handed on. Your tile shows your work finished.'
        : [`Handed off along ${plural(outcomes.length, 'edge')}:`, ...outcomes.map(line)].join('\n'),
    json: outcomes.map((outcome) => ({ ...outcome, edge: refs.of('edge', outcome.edgeId), to: refs.of('agent', outcome.to) })),
  };
}

/** What `--carries` names, as an edge's payload: `message` is its final message. */
export const EDGE_CARRIES = { message: 'final-message', handover: 'handover', json: 'json' } as const;

/** The condition kinds as typed (`gate:pnpm check:local`, `pr-checks`, `label:ready`, `script:./ready.sh`). */
const CONDITION_WORDS: Record<string, FlowCondition['kind']> = {
  gate: 'gate-green',
  'gate-green': 'gate-green',
  'pr-checks': 'pr-checks',
  label: 'issue-label',
  'issue-label': 'issue-label',
  script: 'script',
};

/**
 * A condition as the CLI types it, `<kind>[:<command or label>]` (`gate:pnpm check:local`), or as the MCP tool takes
 * it, `{kind, command?, label?}`. Throws `BoardError` for one it can't read, or one missing its command or label.
 */
function conditionOf(value: unknown): FlowCondition {
  let word: string;
  let text: string;
  if (typeof value === 'string') {
    const colon = value.indexOf(':');
    word = (colon === -1 ? value : value.slice(0, colon)).trim();
    text = colon === -1 ? '' : value.slice(colon + 1).trim();
  } else if (typeof value === 'object' && value !== null && typeof (value as { kind?: unknown }).kind === 'string') {
    const { kind, command, label } = value as { kind: string; command?: unknown; label?: unknown };
    word = kind;
    const given = command ?? label;
    text = typeof given === 'string' ? given.trim() : '';
  } else {
    throw new BoardError(`a condition is gate:<command>, pr-checks, label:<label> or script:<command> (as JSON, {kind: ${FLOW_CONDITION_KINDS.join(' | ')}, command?, label?})`);
  }
  const kind = CONDITION_WORDS[word];
  if (kind === undefined) throw new BoardError(`${JSON.stringify(word)} is not a condition: gate:<command>, pr-checks, label:<label> or script:<command>`);
  if (kind === 'pr-checks') return { kind };
  if (text === '') throw new BoardError(`a ${word} condition needs ${kind === 'issue-label' ? 'a label' : 'a command'}`);
  return kind === 'issue-label' ? { kind, label: text } : { kind, command: text };
}

/** The options of `edge add` (and the `add_edge` tool), as typed: refs, words and conditions not yet checked. */
export interface AddEdgeOptions {
  from: string;
  to: string;
  carries: string | undefined;
  path?: string;
  trigger?: string;
  conditions?: unknown[];
}

/** An edge's rules as typed, checked: what it carries, when, and its conditions. Throws `BoardError` for a bad one. */
export function edgeRules(options: Pick<AddEdgeOptions, 'carries' | 'trigger' | 'conditions'>): {
  payload: FlowEdgePayload;
  trigger?: FlowEdgeTrigger;
  conditions: FlowCondition[];
} {
  const { carries, trigger } = options;
  if (carries === undefined || !Object.hasOwn(EDGE_CARRIES, carries)) {
    throw new BoardError(`carries must be ${Object.keys(EDGE_CARRIES).join(', ')}`);
  }
  if (trigger !== undefined && !(FLOW_EDGE_TRIGGERS as readonly string[]).includes(trigger)) throw new BoardError('the trigger must be auto or manual');
  return {
    payload: EDGE_CARRIES[carries as keyof typeof EDGE_CARRIES],
    ...(trigger === undefined ? {} : { trigger: trigger as FlowEdgeTrigger }),
    conditions: (options.conditions ?? []).map(conditionOf),
  };
}

/** `edge add`: an orchestrator joins two agents it may act on (or itself) with an edge it is marked as making. */
export async function addEdge(session: BoardSession, options: AddEdgeOptions): Promise<BoardView> {
  const { conditions, ...rules } = edgeRules(options);
  const { caller, token, refs } = await orchestratingCaller(session);
  const edge = await session.client.call('orchestrator.addEdge', {
    token,
    from: resolveAgent(refs, options.from, caller).sessionId,
    to: resolveAgent(refs, options.to, caller).sessionId,
    ...rules,
    ...(options.path === undefined ? {} : { path: options.path }),
    ...(conditions.length === 0 ? {} : { conditions }),
  });
  const fresh = new BoardRefs(await readBoard(session.client));
  const waits = edge.conditions.some((condition) => 'command' in condition)
    ? '\nIts gate or script runs nothing until the user approves it in the edge\'s rules.'
    : '';
  return { text: `Added ${edgeLines(fresh, edge).join('\n')}${waits}`, json: edgeJson(fresh, edge) };
}

/** `edge remove`: deletes an edge the caller, an orchestrator, made. */
export async function removeEdge(session: BoardSession, ref: string): Promise<BoardView> {
  const { caller, token, refs } = await orchestratingCaller(session);
  const object = refs.resolve(ref, caller);
  if (object.kind !== 'edge') throw new BoardError(`${ref} is a ${object.kind}, not an edge`);
  await session.client.call('orchestrator.removeEdge', { token, id: object.edge.id });
  return { text: `Removed ${refs.of('edge', object.edge.id)}.`, json: null };
}

/** The caller's board token, for a call only an agent in a session makes: `doing` says what, in the refusal. */
export function agentToken(session: BoardSession, doing: string): string {
  if (session.token === undefined || session.caller === null) {
    throw new BoardError(`Only an agent in an agent-board session can ${doing}: there is no ${BOARD_TOKEN_ENV} here.`);
  }
  return session.token;
}

/** `open-pr`: the caller, an agent, opens a pull request of its own branch, always as a draft. */
export async function openOwnPullRequest(session: BoardSession): Promise<BoardView> {
  const pr = await session.client.call('board.openPullRequest', { token: agentToken(session, 'open a pull request') });
  return { text: `Opened #${pr.number} as a draft: ${pr.url}\nMarking it ready, and merging, are the user's.`, json: pr };
}

/**
 * `record`: puts an entry on the caller's sidebar (a pull request it opened, a hand-off doc), or with a doc
 * `forOrchestrator`, on its orchestrator's. A doc's relative path is from `cwd`.
 */
export async function recordEntry(session: BoardSession, params: RecordParams, cwd: string): Promise<BoardView> {
  const token = agentToken(session, 'record an entry on its sidebar');
  const sent = params.kind === 'doc' ? { ...params, path: resolvePath(cwd, params.path) } : params;
  const record = await session.client.call('board.record', { token, ...sent });
  const where = record.kind === 'doc' && record.from !== null ? "your orchestrator's sidebar, and on yours" : 'your sidebar';
  const what = record.kind === 'pr' ? `${record.key}${record.title === null ? '' : ` (${record.title})`}` : record.kind === 'doc' ? record.path : record.key;
  return { text: `Recorded ${what} on ${where}.`, json: record };
}

/**
 * `pin`: puts a file, a link or a labelled note on the caller's sidebar for the user to see, or with `forOrchestrator`,
 * on its orchestrator's. A file's relative path is from `cwd`.
 */
export async function pinEntry(session: BoardSession, params: Extract<RecordParams, { kind: 'pin' }>, cwd: string): Promise<BoardView> {
  const token = agentToken(session, 'pin on its sidebar');
  const sent = params.path === undefined ? params : { ...params, path: resolvePath(cwd, params.path) };
  const record = await session.client.call('board.record', { token, ...sent });
  return { text: `Pinned ${pinName(record)} on ${record.kind === 'pin' && record.from !== null ? "your orchestrator's" : 'your'} sidebar.`, json: record };
}

/** `unpin`: takes a pin off the caller's sidebar, or its orchestrator's: a file by its path (from `cwd`), a link, or a note by its label. */
export async function unpinEntry(session: BoardSession, ref: PinRef, cwd: string): Promise<BoardView> {
  const token = agentToken(session, 'unpin from its sidebar');
  const sent = ref.path === undefined ? ref : { ...ref, path: resolvePath(cwd, ref.path) };
  const record = await session.client.call('board.unpin', { token, ...sent });
  return { text: `Unpinned ${pinName(record)} from ${ref.forOrchestrator === true ? "your orchestrator's" : 'your'} sidebar.`, json: record };
}

/**
 * `page`: writes the caller's page, the default shelf of its sidebar, replacing the one it had; with `page` null, clears
 * it. A link's relative path is from `cwd`.
 */
export async function setOwnPage(session: BoardSession, page: PageParams | null, cwd: string): Promise<BoardView> {
  const token = agentToken(session, 'write its page');
  const written = await session.client.call('board.setPage', { token, page: page === null || !Array.isArray(page.blocks) ? page : { ...page, blocks: withLinkPaths(page.blocks, cwd) } });
  if (written === null) return { text: 'Cleared your page: your sidebar shows the board\'s Now until you write one.', json: null };
  const blocks = written.blocks.length === 1 ? '1 block' : `${written.blocks.length} blocks`;
  return { text: `Wrote your page, ${written.name} (${written.icon}), with ${blocks}.`, json: written };
}

/**
 * Writes the caller's review page of a pull request (`review`'s `pr`, or the one it has), replacing the one it had
 * there; with `clear`, drops it. Relative paths of its links blocks are made absolute from `cwd`.
 */
export async function setOwnReview(session: BoardSession, review: ReviewParams, cwd: string): Promise<BoardView> {
  const token = agentToken(session, 'write its review page');
  const tabs = Array.isArray(review.tabs)
    ? review.tabs.map((tab) => (typeof tab === 'object' && tab !== null && 'blocks' in tab && Array.isArray(tab.blocks) ? { ...tab, blocks: withLinkPaths(tab.blocks, cwd) } : tab))
    : review.tabs;
  const written = await session.client.call('board.setReview', { ...review, ...(tabs === undefined ? {} : { tabs }), token });
  if (written === null) return { text: `Cleared your review page${review.pr === undefined ? '' : ` of ${review.pr}`}.`, json: null };
  const tabCount = written.tabs.length === 1 ? '1 tab' : `${written.tabs.length} tabs`;
  const round = written.round === null ? '' : `, round ${written.round}`;
  return { text: `Wrote your review page of ${written.pr} (${written.verdict}${round}), with ${tabCount}.`, json: written };
}

/**
 * Answers the user's press of a button on the caller's review page (`press:<id>`, as the press's message gave it): what
 * it did, in a line, a link to it on GitHub, and whether it was done (`ok`). The user sees it on the page, by the button.
 */
export async function replyToPress(session: BoardSession, reply: ReviewReplyParams): Promise<BoardView> {
  const token = agentToken(session, 'answer a press');
  const press = await session.client.call('board.reviewReply', { ...reply, token });
  const how = press.reply?.ok === false ? ', as not done' : '';
  return { text: `Answered press:${press.id} (${JSON.stringify(press.label)})${how}: the user sees it on your review page.`, json: press };
}

/** `blocks` with each links block's relative paths made absolute from `cwd`, the rest left for the daemon to check. */
function withLinkPaths(blocks: unknown[], cwd: string): unknown[] {
  return blocks.map((block) => {
    if (typeof block !== 'object' || block === null || !('links' in block) || !Array.isArray(block.links)) return block;
    const links = block.links.map((link: unknown) =>
      typeof link === 'object' && link !== null && 'path' in link && typeof link.path === 'string' && link.path.trim() !== '' ? { ...link, path: resolvePath(cwd, link.path.trim()) } : link,
    );
    return { ...block, links };
  });
}

/** A pin as a reply names it: a note by its label, a file or link by its label and itself, or itself. */
function pinName(record: AgentRecord): string {
  if (record.kind !== 'pin') return record.key;
  if (record.target.kind === 'note') return `the note ${record.label ?? ''}`;
  const where = record.target.kind === 'file' ? record.target.path : record.target.url;
  return record.label === null ? where : `${record.label} (${where})`;
}

/** What a crew member is told when its question or plan went to its orchestrator instead of the user. */
function sentToLead({ name }: SentToOrchestrator, what: 'question' | 'plan'): string {
  return (
    `You were started by ${name}, so your ${what} went to it, not to the user: it hears it at its prompt. Nothing waits ` +
    `on it. End your turn now: its answer comes as your next message.`
  );
}

/** `ask`: asks the user a question in the needs-you inbox and waits for the answer. */
export async function askUser(
  session: BoardSession,
  question: AskSpec,
): Promise<BoardView> {
  const token = agentToken(session, 'ask the user');
  const result = await session.client.call('board.ask', { token, ...question });
  if ('sentTo' in result) return { text: sentToLead(result, 'question'), json: result };
  const waited = minutes(question.timeoutMs ?? DEFAULT_ASK_WAIT_MS);
  const several = result.answers !== undefined;
  const kept =
    result.card === undefined
      ? ''
      : ` Your ${several ? 'questions are' : 'question is'} on the board as a steps card (item:${result.card}): the user's answers come as your next message once they send them.`;
  const each = (result.answers ?? []).map((one, at) => `${at + 1}. ${oneLine(one.question)}\n   ${one.answer === null ? '(skipped)' : one.answer.replace(/\n/g, '\n   ')}`);
  const text =
    result.outcome === 'answered'
      ? several
        ? `The user answered:\n\n${each.join('\n')}`
        : `The user answered: ${result.answer}`
      : result.outcome === 'skipped'
        ? `The user skipped ${several ? 'your questions' : 'the question'} without answering. Carry on with your best judgement, and say what you assumed.`
        : `No answer came within ${waited}.${kept || ' Carry on with your best judgement and say what you assumed, or ask again later.'}`;
  return { text, json: result };
}

/** A plan's body, as the agent gives it: inline Markdown or HTML, or a file in its folder (by its extension). */
export interface PlanSource {
  markdown?: string;
  html?: string;
  path?: string;
}

/**
 * The body and format of a plan from exactly one of its sources; a file is read relative to `cwd`, and its path kept.
 * With `fileFolders` (`BoardSession.fileFolders`), only a Markdown or HTML file in one of them is read.
 */
export function readPlanSource(source: PlanSource, cwd: string, fileFolders?: readonly string[]): { body: string; format: PlanFormat; path?: string } {
  const given = (['markdown', 'html', 'path'] as const).filter((key) => source[key] !== undefined);
  if (given.length !== 1) throw new BoardError('give the plan as exactly one of markdown, html or path');
  if (source.markdown !== undefined) return { body: source.markdown, format: 'markdown' };
  if (source.html !== undefined) return { body: source.html, format: 'html' };
  const path = resolvePath(cwd, source.path!);
  if (fileFolders !== undefined) {
    const { text, real } = textInFolders(fileFolders, path, Object.values(DOCUMENT_EXTENSIONS).flat(), MAX_PLAN_LENGTH * 4, 'a plan');
    return { body: text, format: documentFormat(real)!, path: real };
  }
  let body: string;
  try {
    body = readFileSync(path, 'utf8');
  } catch (error) {
    throw new BoardError(`can't read the plan at ${path}: ${(error as Error).message}`);
  }
  return { body, format: /\.html?$/i.test(path) ? 'html' : 'markdown', path };
}

/**
 * `show_doc` with `plan`: shows the user a plan, its next version,
 * and waits for their decision. With `onBoard`, its plan card goes beside the agent's tile.
 */
export async function presentPlan(
  session: BoardSession,
  plan: PlanSpec & { onBoard?: boolean },
): Promise<BoardView> {
  const token = agentToken(session, 'present a plan');
  const result = await session.client.call('board.presentPlan', { token, ...plan });
  if ('sentTo' in result) return { text: sentToLead(result, 'plan'), json: result };
  if ('left' in result) throw new Error('the daemon answered a plan to wait on with one left');
  return { text: planDecisionText(result, plan), json: result };
}

/**
 * `agent-board doc --plan`: shows the user a plan, as `presentPlan` does, but returns at once: a shell command can't
 * wait the hour a user may take. The decision is typed at the agent's prompt later, as a document's edit is.
 */
export async function leavePlan(session: BoardSession, plan: PlanSpec & { onBoard?: boolean }): Promise<BoardView> {
  const token = agentToken(session, 'present a plan');
  const result = await session.client.call('board.presentPlan', { token, ...plan, detached: true });
  if ('sentTo' in result) return { text: sentToLead(result, 'plan'), json: result };
  if (!('left' in result)) throw new Error('the daemon waited on a plan to leave');
  const { version } = result.left;
  const where = result.onBoard
    ? 'in their Needs you inbox and the Plan tab, and on a plan card beside your tile'
    : plan.onBoard === true
      ? 'in their Needs you inbox and the Plan tab (the user keeps docs off the board, so it has no card there)'
      : 'in their Needs you inbox and the Plan tab';
  return {
    text:
      `Plan v${version} shown to the user, ${where}. Nothing waits here: their decision (approved, changes asked for with their comments, or rejected, ` +
      `with any edits of theirs) comes to your prompt as a message, however long it takes. ` +
      'End your turn and wait for it; don\'t start the plan before.',
    json: result.left,
  };
}

/** A document as an agent shows it: one of its files, relative to `cwd`, with a title, on the board too if asked. */
export interface DocSpec {
  path: string;
  title?: string;
  onBoard?: boolean;
}

/** `show_doc`: shows the user one of the agent's Markdown or HTML files as a document, a Document tab in its window. */
export async function showDoc(session: BoardSession, doc: DocSpec, cwd: string): Promise<BoardView> {
  const token = agentToken(session, 'show the user a document');
  const shown = await session.client.call('board.showDoc', {
    token,
    path: resolvePath(cwd, doc.path),
    ...(doc.title === undefined ? {} : { title: doc.title }),
    ...(doc.onBoard === true ? { onBoard: true } : {}),
  });
  const where = shown.onBoard
    ? 'a Document tab in your window and a card beside your tile'
    : doc.onBoard === true
      ? "a Document tab in your window, listed under Made on your sidebar (the user keeps docs off the board, so it has no card there)"
      : 'a Document tab in your window';
  const editing = shown.editable
    ? 'The user may edit it there: their edit is written to the file, and you are told what changed at your prompt.'
    : shown.format === 'markdown'
      ? 'It is outside your worktree, so it is view-only; the user may send you comments on it.'
      : 'An HTML document is view-only (offline, sandboxed); the user may send you comments on it.';
  return {
    text: `Showing “${shown.title}” (v${shown.version}) to the user as ${where}. It stays live: when you write the file again, they see the new version. ${editing}`,
    json: shown,
  };
}

/** A time from now in words: `in 2h 5m`, `3 min ago`. */
function fromNow(iso: string, now: number): string {
  const ms = Date.parse(iso) - now;
  const total = Math.round(Math.abs(ms) / 60_000);
  const words = total < 60 ? `${total} min` : `${Math.floor(total / 60)}h ${total % 60}m`;
  return ms >= 0 ? `in ${words}` : `${words} ago`;
}

/** The usage readings as lines, each harness's under its name unless Claude's is the only one. */
export function usageText(usage: UsageReading, now = Date.now()): string {
  if (usage.harnesses.length === 0) return 'No usage reading yet: a Claude or Codex agent gives one as it runs.';
  if (usage.harnesses.every(({ harness }) => harness === 'claude')) return usage.harnesses.flatMap((each) => harnessUsageLines(each, now)).join('\n');
  return usage.harnesses.map((each) => [HARNESS_LABELS[each.harness], ...harnessUsageLines(each, now).map((line) => `  ${line}`)].join('\n')).join('\n');
}

/** One harness's reading as lines: each window's used and left, when it resets, and how old the reading is. */
function harnessUsageLines({ harness, windows, readAt, stale }: HarnessUsage, now: number): string[] {
  // Claude's plan has these two, whether or not the reading carried both.
  const missing = harness === 'claude' ? [FIVE_HOUR_MINUTES, SEVEN_DAY_MINUTES].filter((length) => windows.every(({ minutes }) => minutes !== length)) : [];
  const rows = [
    ...windows.map((each) => {
      const resets = each.resetsAt === null ? '' : `, resets ${each.resetsAt} (${fromNow(each.resetsAt, now)})`;
      const read = each.readAt === undefined ? '' : `, read ${fromNow(each.readAt, now)}`;
      return { minutes: each.minutes, says: `${Math.round(each.usedPercent)}% used, ${Math.round(each.remainingPercent)}% left${resets}${read}` };
    }),
    ...missing.map((minutes) => ({ minutes, says: 'not in the reading' })),
  ]
    .sort((a, b) => a.minutes - b.minutes)
    .map(({ minutes, says }) => {
      const { count, unit } = usageWindowLength(minutes);
      return { label: `${count}-${unit} window`, says };
    });
  const width = Math.max(...rows.map(({ label }) => label.length));
  const age = fromNow(readAt, now);
  return [
    ...rows.map(({ label, says }) => `${label.padEnd(width)}: ${says}`),
    stale ? `Stale: read ${age}, or a window has reset since. A ${HARNESS_LABELS[harness]} agent updates it as it runs.` : `Read ${age}.`,
  ];
}

/** Every harness's models by name, and the reasoning efforts they take: each harness's own, and a model's that differ. */
export function modelsInWords(models: HarnessModels): { names: string; efforts: string } {
  const each = (say: (list: HarnessModelList) => string) => HARNESSES.map((harness) => `${HARNESS_LABELS[harness]}: ${say(models[harness])}`).join('; ');
  return {
    names: each((list) => list.models.map((model) => model.name).join(', ')),
    efforts: each((list) => {
      const differ = list.models.filter((model) => model.efforts.join() !== list.efforts.join());
      const own = differ.map((model) => `${model.name}: ${model.efforts.join(', ')}`).join('; ');
      return `${list.efforts.join(', ') || 'none'}${own === '' ? '' : ` (${own})`}`;
    }),
  };
}

/** `models`: the models offered for each harness, with the reasoning levels each takes. */
export async function modelsView(session: BoardSession): Promise<BoardView> {
  const models = await session.client.call('harness.models');
  const rows = HARNESSES.map((harness) => ({
    harness,
    models: [...models[harness].models, { name: 'any other', efforts: models[harness].efforts }],
  }));
  const width = Math.max(...rows.flatMap((row) => row.models.map((model) => model.name.length)));
  const text = rows.map((row) => [HARNESS_LABELS[row.harness], ...row.models.map((model) => `  ${model.name.padEnd(width)}  ${model.efforts.join(', ') || 'none'}`)].join('\n'));
  return { text: text.join('\n'), json: models };
}

/** `usage`: each harness's newest plan usage reading. */
export async function usageView(session: BoardSession): Promise<BoardView> {
  const usage = await session.client.call('usage.get', { token: session.token });
  return { text: usageText(usage), json: usage };
}
