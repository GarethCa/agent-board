// Intake flows (ADR-0029, ADR 0033), backed by the `intake_*` tables: a flow board's flows, each a graph of sources,
// deciders and outcomes saved as a new version at every change, with its colour and its nodes' places kept beside the
// versions; the items that came in, each with the trail of its steps; and the flow's log. This module checks graphs, keeps the store and serves the `intake.*` methods; the engine
// (`intake-engine.ts`) runs the items.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Clock } from './clock.ts';
import { stampScripts } from './intake-function.ts';
import { withInstructionCheck } from './intake-nodes.ts';
import { invalidParams, optionalBooleanParam, optionalCountParam, optionalStringParam, paramsObject, plainLine, stringParam } from './params.ts';
import { HIDDEN } from './prefab-paths.ts';
import {
  INTAKE_DECIDER_KINDS,
  INTAKE_DROPPED_KEEP_MS,
  INTAKE_LOG_KEEP_MS,
  INTAKE_OUTCOME_KINDS,
  INTAKE_SOURCE_KINDS,
  MAX_INTAKE_DRAFTS_PER_BOARD,
  MAX_INTAKE_FLOWS_PER_BOARD,
  MAX_INTAKE_NODES,
  MAX_INTAKE_SOURCES,
  type DaemonEvent,
  type DaemonMethods,
  type IntakeAssumption,
  type IntakeCounts,
  type IntakeDeciderKind,
  type IntakeDraft,
  type IntakeFlow,
  type IntakeGraph,
  type IntakeItem,
  type IntakeItemInput,
  type IntakeItemStatus,
  type IntakeItemSummary,
  type IntakeLogKind,
  type IntakeLogLine,
  type IntakeNode,
  type IntakeOutcomeKind,
  type IntakePlace,
  type IntakeSource,
  type IntakeTrailStep,
  type IntakeWho,
} from './protocol.ts';
import type { RpcHandlers } from './rpc.ts';

type IntakeMethods = Pick<
  DaemonMethods,
  | 'intake.list'
  | 'intake.get'
  | 'intake.save'
  | 'intake.arrange'
  | 'intake.delete'
  | 'intake.pause'
  | 'intake.items'
  | 'intake.trail'
  | 'intake.counts'
  | 'intake.log'
>;

/** A graph id: a source's or a node's, unique in its flow. */
const GRAPH_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const MAX_GRAPH_NAME = 80;
const MAX_ANSWER = 40;
const MAX_CONFIG_BYTES = 16 * 1024;
/** What an item may carry: its title, sender and link are cut to fit; a body or fields past their cap are refused. */
const MAX_ITEM_TITLE = 200;
const MAX_ITEM_FROM = 200;
const MAX_ITEM_LINK = 2000;
const MAX_ITEM_BODY_BYTES = 64 * 1024;
const MAX_ITEM_FIELDS_BYTES = 64 * 1024;
/** A decider's reason, as the trail keeps it. */
const MAX_REASON = 300;
/** The versions kept of one flow, newest first; older ones go unless an item still runs on them. */
const MAX_VERSIONS = 100;
const LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
const USER: IntakeWho = { kind: 'user' };

const iso = (ms: number) => new Date(ms).toISOString();
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** A name in a graph: one line, no control characters and none of the board's ⟨ ⟩ marks, 1 to 80 characters. */
function graphName(value: unknown, what: string): string {
  if (typeof value !== 'string') throw invalidParams(`${what} needs a name`);
  if (/[⟨⟩]/.test(value)) throw invalidParams(`${what}'s name must not hold ⟨ or ⟩: those mark the board's own lines`);
  const name = plainLine(value);
  if (name === '') throw invalidParams(`${what} needs a name`);
  if (name.length > MAX_GRAPH_NAME) throw invalidParams(`${what}'s name is at most ${MAX_GRAPH_NAME} characters`);
  return name;
}

function graphId(value: unknown, what: string, seen: Set<string>): string {
  if (typeof value !== 'string' || !GRAPH_ID.test(value)) throw invalidParams(`${what} needs an id of letters, digits, - and _, at most 40`);
  if (seen.has(value)) throw invalidParams(`two of the flow's sources and steps share the id ${value}`);
  seen.add(value);
  return value;
}

function config(value: unknown, what: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (!isObject(value)) throw invalidParams(`${what}'s config must be an object`);
  if (bytes(value) > MAX_CONFIG_BYTES) throw invalidParams(`${what}'s config is at most ${MAX_CONFIG_BYTES / 1024} KB`);
  return value;
}

function oneOfList<T extends string>(value: unknown, options: readonly T[], what: string): T {
  if (!options.includes(value as T)) throw invalidParams(`${what} must be one of ${options.join(', ')}`);
  return value as T;
}

/**
 * `raw` as a flow's graph, checked whole: unique ids, every source and line going to a node of the flow, deciders
 * with at least one line out and outcomes with none, and no loop, so every item ends. Anything else is refused,
 * saying why. A node's config is its kind's to read: only its size is checked here.
 */
export function parseIntakeGraph(raw: unknown): IntakeGraph {
  if (!isObject(raw)) throw invalidParams('graph must be an object of sources and nodes');
  if (!Array.isArray(raw.sources) || !Array.isArray(raw.nodes)) throw invalidParams('graph needs a list of sources and a list of nodes');
  if (raw.sources.length > MAX_INTAKE_SOURCES) throw invalidParams(`a flow has at most ${MAX_INTAKE_SOURCES} sources`);
  if (raw.nodes.length > MAX_INTAKE_NODES) throw invalidParams(`a flow has at most ${MAX_INTAKE_NODES} steps`);
  const seen = new Set<string>();
  const nodes: IntakeNode[] = raw.nodes.map((each: unknown, index) => {
    if (!isObject(each)) throw invalidParams(`step ${index + 1} must be an object`);
    const id = graphId(each.id, `step ${index + 1}`, seen);
    const what = `step ${id}`;
    const name = graphName(each.name, what);
    if (each.kind === 'outcome') {
      if (each.next !== undefined) throw invalidParams(`${what} is an outcome: it has no lines out`);
      return { id, kind: 'outcome', name, outcome: oneOfList(each.outcome, INTAKE_OUTCOME_KINDS, `${what}'s outcome`), config: config(each.config, what) };
    }
    const kind = oneOfList(each.kind, [...INTAKE_DECIDER_KINDS, 'outcome'], `${what}'s kind`) as IntakeDeciderKind;
    if (!isObject(each.next)) throw invalidParams(`${what} needs at least one line out: an answer and the step it goes to`);
    const next: Record<string, string> = {};
    for (const [answer, to] of Object.entries(each.next)) {
      if (answer.trim() !== answer || answer === '' || answer.length > MAX_ANSWER || HIDDEN.test(answer)) {
        throw invalidParams(`${what}'s answers are one line each, at most ${MAX_ANSWER} characters`);
      }
      // Set on a plain object, it would change the object's prototype and be no line at all.
      if (answer === '__proto__') throw invalidParams(`${what} can't have an answer named __proto__`);
      if (typeof to !== 'string') throw invalidParams(`${what}'s line "${answer}" must name the step it goes to`);
      next[answer] = to;
    }
    if (Object.keys(next).length === 0) throw invalidParams(`${what} needs at least one line out: an answer and the step it goes to`);
    return { id, kind, name, config: config(each.config, what), next };
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const goesTo = (to: string, from: string) => {
    if (!byId.has(to)) throw invalidParams(`${from} goes to ${JSON.stringify(to).slice(0, 50)}, which is no step of the flow`);
  };
  const sources: IntakeSource[] = raw.sources.map((each: unknown, index) => {
    if (!isObject(each)) throw invalidParams(`source ${index + 1} must be an object`);
    const id = graphId(each.id, `source ${index + 1}`, seen);
    const what = `source ${id}`;
    const name = graphName(each.name, what);
    const kind = oneOfList(each.kind, INTAKE_SOURCE_KINDS, `${what}'s kind`);
    if (typeof each.next !== 'string') throw invalidParams(`${what} must name the step its items go to first`);
    goesTo(each.next, what);
    return { id, kind, name, next: each.next, config: config(each.config, what) };
  });
  for (const node of nodes) if (node.kind !== 'outcome') for (const [answer, to] of Object.entries(node.next)) goesTo(to, `step ${node.id}'s line "${answer}"`);
  // No loop: walked depth first, a step met again while still on the path closes one.
  const state = new Map<string, 'on' | 'done'>();
  const walk = (node: IntakeNode, path: string[]) => {
    if (state.get(node.id) === 'done') return;
    if (state.get(node.id) === 'on') throw invalidParams(`the flow loops: ${[...path.slice(path.indexOf(node.id)), node.id].join(' → ')}; every item must end`);
    state.set(node.id, 'on');
    if (node.kind !== 'outcome') for (const to of Object.values(node.next)) walk(byId.get(to)!, [...path, node.id]);
    state.set(node.id, 'done');
  };
  for (const node of nodes) walk(node, []);
  return { sources, nodes };
}

/** Untrusted text kept as data: one line for a title or sender (cut to fit), the body as it came minus control characters. */
const oneLine = (value: string, max: number) => plainLine(value).slice(0, max);
const bodyText = (value: string) => value.replace(/\r\n?/g, '\n').replace(/[^\P{C}\n\t]/gu, '');

/** What a source made of something that came in, checked and cleaned for the store. */
export function intakeItemInput(raw: IntakeItemInput): IntakeItemInput {
  if (typeof raw.title !== 'string' || typeof raw.body !== 'string' || typeof raw.from !== 'string') throw new Error('an item needs a title, a body and who it is from');
  const body = bodyText(raw.body);
  if (Buffer.byteLength(body) > MAX_ITEM_BODY_BYTES) throw new Error(`an item's body is at most ${MAX_ITEM_BODY_BYTES / 1024} KB`);
  const fields = raw.fields ?? {};
  if (!isObject(fields)) throw new Error("an item's fields must be an object");
  if (bytes(fields) > MAX_ITEM_FIELDS_BYTES) throw new Error(`an item's fields are at most ${MAX_ITEM_FIELDS_BYTES / 1024} KB`);
  const link = raw.link === null || raw.link === undefined ? null : oneLine(String(raw.link), MAX_ITEM_LINK) || null;
  return { title: oneLine(raw.title, MAX_ITEM_TITLE) || '(no title)', body, from: oneLine(raw.from, MAX_ITEM_FROM), link, fields };
}

/** A decider's reason as the trail keeps it: one line, at most 300 characters. */
export const trailReason = (reason: string) => plainLine(reason).slice(0, MAX_REASON);

interface FlowRow {
  id: string;
  board_id: string;
  name: string;
  version: number;
  paused: number;
  color: string | null;
  places: string;
  created_at: number;
  updated_at: number;
  graph: string;
  saved_at: number;
  saved_by: string;
  draft_assumptions: string | null;
  drafter_tile: string | null;
  drafter_name: string | null;
  closes_drafter: number | null;
  draft_created_at: number | null;
}

interface ItemRow {
  id: string;
  flow_id: string;
  source_id: string;
  version: number | null;
  status: IntakeItemStatus;
  at_node: string | null;
  title: string;
  body: string;
  sender: string;
  link: string | null;
  fields: string;
  outcome: IntakeOutcomeKind | null;
  reason: string | null;
  received_at: number;
  ended_at: number | null;
}

interface StepRow {
  seq: number;
  node_id: string;
  node_name: string;
  kind: IntakeTrailStep['kind'];
  answer: string | null;
  reason: string;
  at: number;
  ms: number;
  cost: number | null;
}

interface LogRow {
  id: number;
  at: number;
  kind: IntakeLogKind;
  by: string | null;
  detail: string;
}

/** A step for an item's trail, its time as the clock gives it. */
type IntakeStepInput = Omit<IntakeTrailStep, 'seq' | 'at'> & { at: number };
type IntakeEndStatus = 'routed' | 'held' | 'dropped';

/** An item where the engine left it: its flow version and the node it is at, while it runs. */
export interface IntakeItemPlace {
  item: IntakeItem;
  atNode: string | null;
}

const FLOW_COLUMNS =
  'f.*, v.graph, v.saved_at, v.saved_by, d.assumptions AS draft_assumptions, d.drafter_tile, d.drafter_name, d.closes_drafter, d.created_at AS draft_created_at';
/** A draft's row, as `IntakeFlow.draft`, or null for a live flow. */
const draftOf = (row: FlowRow): IntakeDraft | null =>
  row.draft_created_at === null
    ? null
    : {
        assumptions: JSON.parse(row.draft_assumptions!) as IntakeAssumption[],
        drafter: { tileId: row.drafter_tile!, name: row.drafter_name! },
        closesDrafter: row.closes_drafter === 1,
        createdAt: iso(row.draft_created_at),
      };

/** What makes a new flow a draft: what its drafter assumed, who drafted it, and whether it closes as the draft is kept. */
export interface IntakeDraftInput {
  assumptions: IntakeAssumption[];
  drafter: { tileId: string; name: string };
  closesDrafter: boolean;
}

const flowOf = (row: FlowRow): IntakeFlow => ({
  id: row.id,
  boardId: row.board_id,
  name: row.name,
  version: row.version,
  paused: row.paused === 1,
  color: row.color,
  places: JSON.parse(row.places) as Record<string, IntakePlace>,
  graph: JSON.parse(row.graph) as IntakeGraph,
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
  savedBy: JSON.parse(row.saved_by) as IntakeWho,
  savedAt: iso(row.saved_at),
  draft: draftOf(row),
});

const summaryOf = (row: ItemRow): IntakeItemSummary => ({
  id: row.id,
  flowId: row.flow_id,
  sourceId: row.source_id,
  title: row.title,
  from: row.sender,
  link: row.link,
  status: row.status,
  version: row.version,
  outcome: row.outcome,
  reason: row.reason,
  receivedAt: iso(row.received_at),
  endedAt: row.ended_at === null ? null : iso(row.ended_at),
});

const itemOf = (row: ItemRow): IntakeItem => ({ ...summaryOf(row), body: row.body, fields: JSON.parse(row.fields) as Record<string, unknown> });

const stepOf = (row: StepRow): IntakeTrailStep => ({
  seq: row.seq,
  nodeId: row.node_id,
  name: row.node_name,
  kind: row.kind,
  answer: row.answer,
  reason: row.reason,
  at: iso(row.at),
  ms: row.ms,
  cost: row.cost,
});

/** Local midnight before `now`, when today's counts start. */
function startOfDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

export function createIntakeStore(db: DatabaseSync, clock: Clock) {
  const flowJoin = `FROM intake_flows f JOIN intake_flow_versions v ON v.flow_id = f.id AND v.version = f.version LEFT JOIN intake_drafts d ON d.flow_id = f.id`;
  const selectFlow = db.prepare(`SELECT ${FLOW_COLUMNS} ${flowJoin} WHERE f.id = ?`);
  const selectFlows = db.prepare(`SELECT ${FLOW_COLUMNS} ${flowJoin} ORDER BY f.created_at, f.id`);
  const selectBoardFlows = db.prepare(`SELECT ${FLOW_COLUMNS} ${flowJoin} WHERE f.board_id = ? ORDER BY f.created_at, f.id`);
  const selectVersion = db.prepare(
    `SELECT ${FLOW_COLUMNS} FROM intake_flows f JOIN intake_flow_versions v ON v.flow_id = f.id LEFT JOIN intake_drafts d ON d.flow_id = f.id WHERE f.id = ? AND v.version = ?`,
  );
  const selectGraph = db.prepare('SELECT graph FROM intake_flow_versions WHERE flow_id = ? AND version = ?');
  // A flow board's live flows and its drafts, each to its own cap: an agent's drafts never take the user's room.
  const boardFlowCount = db.prepare('SELECT COUNT(*) AS n FROM intake_flows f WHERE board_id = ? AND NOT EXISTS (SELECT 1 FROM intake_drafts d WHERE d.flow_id = f.id)');
  const boardDraftCount = db.prepare('SELECT COUNT(*) AS n FROM intake_drafts d JOIN intake_flows f ON f.id = d.flow_id WHERE f.board_id = ?');
  const selectBoard = db.prepare('SELECT id, name, kind FROM boards WHERE id = ?');
  const selectFlowBoards = db.prepare("SELECT id, name FROM boards WHERE kind = 'flow' ORDER BY position, id");
  const zoneExists = db.prepare('SELECT 1 FROM zones WHERE id = ?');
  // The flow board of the oldest flow with a step that lands in a zone, at the flow's latest version.
  const boardLandingIn = db.prepare(
    `SELECT b.id, b.name FROM intake_flows f JOIN boards b ON b.id = f.board_id
       JOIN intake_flow_versions v ON v.flow_id = f.id AND v.version = f.version
     WHERE EXISTS (SELECT 1 FROM json_each(v.graph, '$.nodes') n WHERE n.value ->> '$.config.zoneId' = ?)
     ORDER BY f.created_at, f.id LIMIT 1`,
  );
  const insertFlow = db.prepare('INSERT INTO intake_flows (id, board_id, name, version, paused, created_at, updated_at) VALUES (?, ?, ?, 1, 0, ?, ?)');
  const setLook = db.prepare('UPDATE intake_flows SET color = ?, places = ? WHERE id = ?');
  const insertVersion = db.prepare('INSERT INTO intake_flow_versions (flow_id, version, graph, saved_at, saved_by) VALUES (?, ?, ?, ?, ?)');
  const bumpFlow = db.prepare('UPDATE intake_flows SET name = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?');
  const pruneVersions = db.prepare(
    `DELETE FROM intake_flow_versions WHERE flow_id = ? AND version <= ?
       AND version NOT IN (SELECT version FROM intake_items WHERE flow_id = ? AND status = 'running' AND version IS NOT NULL)`,
  );
  const setPaused = db.prepare('UPDATE intake_flows SET paused = ?, updated_at = ? WHERE id = ?');
  const deleteFlow = db.prepare('DELETE FROM intake_flows WHERE id = ?');
  const insertDraft = db.prepare('INSERT INTO intake_drafts (flow_id, assumptions, drafter_tile, drafter_name, closes_drafter, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const setAssumptions = db.prepare('UPDATE intake_drafts SET assumptions = ? WHERE flow_id = ?');
  const deleteDraft = db.prepare('DELETE FROM intake_drafts WHERE flow_id = ?');
  const insertLog = db.prepare('INSERT INTO intake_log (flow_id, at, kind, by, detail) VALUES (?, ?, ?, ?, ?)');
  const selectLog = db.prepare('SELECT id, at, kind, by, detail FROM intake_log WHERE flow_id = ? ORDER BY id DESC LIMIT ?');

  const insertItem = db.prepare(
    `INSERT INTO intake_items (id, flow_id, source_id, status, title, body, sender, link, fields, received_at)
     VALUES (?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?) RETURNING *`,
  );
  const selectItem = db.prepare('SELECT * FROM intake_items WHERE id = ?');
  // A running item first: one the daemon stopped in the middle of; then the oldest waiting.
  const selectNext = db.prepare(
    `SELECT * FROM intake_items WHERE flow_id = ? AND status IN ('running', 'waiting')
     ORDER BY status = 'running' DESC, received_at, rowid LIMIT 1`,
  );
  const selectOldestWaiting = db.prepare("SELECT * FROM intake_items WHERE flow_id = ? AND status = 'waiting' ORDER BY received_at, rowid LIMIT 1");
  const waitingCount = db.prepare("SELECT COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND status = 'waiting'");
  const flowsWithWork = db.prepare("SELECT DISTINCT flow_id FROM intake_items WHERE status IN ('running', 'waiting')");
  const startItem = db.prepare("UPDATE intake_items SET status = 'running', version = ?, at_node = ? WHERE id = ? RETURNING *");
  const moveItem = db.prepare('UPDATE intake_items SET at_node = ? WHERE id = ?');
  const endItemRow = db.prepare('UPDATE intake_items SET status = ?, outcome = ?, reason = ?, at_node = NULL, ended_at = ? WHERE id = ? RETURNING *');
  const insertStep = db.prepare(
    `INSERT INTO intake_trail (item_id, seq, node_id, node_name, kind, answer, reason, at, ms, cost)
     VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM intake_trail WHERE item_id = ?), ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const selectSteps = db.prepare('SELECT * FROM intake_trail WHERE item_id = ? ORDER BY seq');
  const countIn = db.prepare('SELECT COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND received_at >= ?');
  const countEnded = db.prepare('SELECT status, COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND ended_at >= ? GROUP BY status');
  const countWaiting = db.prepare("SELECT COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND status IN ('waiting', 'running')");
  // What Dedupe, Rate window and the huddle cap read of a flow's past.
  const countSameTitle = db.prepare(
    `SELECT COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND source_id = ? AND lower(title) = lower(?) AND received_at >= ?
       AND (received_at < ? OR (received_at = ? AND id < ?))`,
  );
  const countAnswered = db.prepare(
    'SELECT COUNT(*) AS n FROM intake_trail t JOIN intake_items i ON i.id = t.item_id WHERE i.flow_id = ? AND t.node_id = ? AND t.answer = ? AND t.at >= ?',
  );
  const markHuddleStart = db.prepare('UPDATE intake_items SET huddle_started_at = ? WHERE id = ?');
  const countHuddleStarts = db.prepare('SELECT COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND huddle_started_at >= ?');
  const sweepDropped = db.prepare("DELETE FROM intake_items WHERE status = 'dropped' AND ended_at < ?");
  const sweepRouted = db.prepare("DELETE FROM intake_items WHERE status = 'routed' AND ended_at < ?");
  const sweepLog = db.prepare('DELETE FROM intake_log WHERE at < ?');

  const flowRow = (id: string) => selectFlow.get(id) as FlowRow | undefined;
  const mustFlow = (id: string): FlowRow => {
    const row = flowRow(id);
    if (row === undefined) throw invalidParams(`there is no intake flow ${id}: it was deleted`);
    return row;
  };
  const log = (flowId: string, kind: IntakeLogKind, by: IntakeWho | null, detail: string) =>
    insertLog.run(flowId, clock.now(), kind, by === null ? null : JSON.stringify(by), detail);
  const transaction = <T>(run: () => T): T => {
    db.exec('BEGIN');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const endItem = (id: string, status: IntakeEndStatus, outcome: IntakeOutcomeKind, reason: string): IntakeItemSummary | undefined => {
    const row = endItemRow.get(status, outcome, reason, clock.now(), id) as ItemRow | undefined;
    return row === undefined ? undefined : summaryOf(row);
  };
  const addStep = (itemId: string, step: IntakeStepInput) =>
    void insertStep.run(itemId, itemId, step.nodeId, step.name, step.kind, step.answer, step.reason, step.at, step.ms, step.cost);
  const roomForOneMore = (boardId: string) => {
    if ((boardFlowCount.get(boardId) as { n: number }).n >= MAX_INTAKE_FLOWS_PER_BOARD) {
      throw invalidParams(`a flow board holds at most ${MAX_INTAKE_FLOWS_PER_BOARD} intake flows: delete one first, or make another flow board`);
    }
  };
  /** `boardId` if it is a flow board; else why not. */
  const mustFlowBoard = (boardId: string) => {
    const board = selectBoard.get(boardId) as { id: string; name: string; kind: string } | undefined;
    if (board === undefined) throw invalidParams(`there is no board ${boardId}`);
    if (board.kind !== 'flow') throw invalidParams(`${board.name} is a board of zones, which holds no flows: name a flow board`);
    return { id: board.id, name: board.name };
  };
  const whoName = (who: IntakeWho) => (who.kind === 'user' ? 'you' : who.name);

  return {
    flow: (id: string): IntakeFlow | undefined => {
      const row = flowRow(id);
      return row === undefined ? undefined : flowOf(row);
    },
    mustFlow: (id: string): IntakeFlow => flowOf(mustFlow(id)),
    mustFlowBoard,
    flowAt(id: string, version: number): IntakeFlow {
      const row = selectVersion.get(id, version) as FlowRow | undefined;
      if (row === undefined) throw invalidParams(`intake flow ${id} has no version ${version} kept`);
      return { ...flowOf(row), version };
    },
    /** The graph of `flowId` at `version`, while that version is kept. */
    graphAt(flowId: string, version: number): IntakeGraph | undefined {
      const row = selectGraph.get(flowId, version) as { graph: string } | undefined;
      return row === undefined ? undefined : (JSON.parse(row.graph) as IntakeGraph);
    },
    list: (boardId?: string): IntakeFlow[] => ((boardId === undefined ? selectFlows.all() : selectBoardFlows.all(boardId)) as unknown as FlowRow[]).map(flowOf),
    /** The flow boards, in the boards' order. */
    flowBoards: (): { id: string; name: string }[] => selectFlowBoards.all() as { id: string; name: string }[],
    /** Whether zone `zoneId` is still there, for an outcome that lands in it. */
    zoneExists: (zoneId: string): boolean => zoneExists.get(zoneId) !== undefined,
    /** Where zone `zoneId`'s flows went: the flow board of the oldest flow with a step that lands in it; undefined for none. */
    movedTo: (zoneId: string): { id: string; name: string } | undefined => boardLandingIn.get(zoneId) as { id: string; name: string } | undefined,

    /** Makes a flow on flow board `boardId`: live, or a draft that runs nothing until it is kept (`draft`). */
    create(boardId: string, name: string, graph: IntakeGraph, by: IntakeWho, draft?: IntakeDraftInput): IntakeFlow {
      mustFlowBoard(boardId);
      if (draft !== undefined && (boardDraftCount.get(boardId) as { n: number }).n >= MAX_INTAKE_DRAFTS_PER_BOARD) {
        throw invalidParams(`the flow board has ${MAX_INTAKE_DRAFTS_PER_BOARD} drafts waiting already: change one of them, or ask the user to keep or discard some`);
      }
      if (draft === undefined) roomForOneMore(boardId);
      const id = `intake:${randomUUID()}`;
      const now = clock.now();
      transaction(() => {
        insertFlow.run(id, boardId, name, now, now);
        insertVersion.run(id, 1, JSON.stringify(graph), now, JSON.stringify(by));
        if (draft === undefined) {
          log(id, 'created', by, `${whoName(by)} made the flow ${name}`);
        } else {
          insertDraft.run(id, JSON.stringify(draft.assumptions), draft.drafter.tileId, draft.drafter.name, draft.closesDrafter ? 1 : 0, now);
          log(id, 'drafted', by, `${whoName(by)} drafted the flow ${name}`);
        }
      });
      return flowOf(mustFlow(id));
    },

    /** A draft goes live: it runs the items that come in from now on. */
    keep(id: string, by: IntakeWho): IntakeFlow {
      const current = mustFlow(id);
      if (current.draft_created_at === null) throw invalidParams(`intake flow ${id} is live already: it is no draft`);
      roomForOneMore(current.board_id);
      transaction(() => {
        deleteDraft.run(id);
        log(id, 'kept', by, `${whoName(by)} kept the draft: it is live`);
      });
      return flowOf(mustFlow(id));
    },

    /**
     * Saves `graph` as the next version of flow `id`, if its latest is still `baseVersion`; with `assumptions`, a
     * draft's are replaced too.
     */
    save(id: string, baseVersion: number, name: string, graph: IntakeGraph, by: IntakeWho, assumptions?: IntakeAssumption[]): IntakeFlow {
      const current = mustFlow(id);
      if (current.version !== baseVersion) {
        throw invalidParams(`intake flow ${id} is at version ${current.version}, not ${baseVersion}: read it again and make the change there`, 'conflict');
      }
      const version = baseVersion + 1;
      const now = clock.now();
      transaction(() => {
        insertVersion.run(id, version, JSON.stringify(graph), now, JSON.stringify(by));
        bumpFlow.run(name, version, now, id, baseVersion);
        // A step the save takes out keeps no place: the app would echo it back with the next move.
        setLook.run(current.color, JSON.stringify(placesIn(JSON.parse(current.places) as Record<string, IntakePlace>, graph)), id);
        pruneVersions.run(id, version - MAX_VERSIONS, id);
        if (assumptions !== undefined) setAssumptions.run(JSON.stringify(assumptions), id);
        log(id, 'saved', by, `${whoName(by)} saved version ${version}`);
      });
      return flowOf(mustFlow(id));
    },

    setPaused(id: string, paused: boolean, by: IntakeWho): IntakeFlow {
      const current = mustFlow(id);
      if ((current.paused === 1) === paused) return flowOf(current);
      transaction(() => {
        setPaused.run(paused ? 1 : 0, clock.now(), id);
        log(id, paused ? 'paused' : 'resumed', by, `${whoName(by)} ${paused ? 'paused' : 'resumed'} the flow`);
      });
      return flowOf(mustFlow(id));
    },

    /** Sets the flow's colour and its nodes' places, as given; neither is a version, so nothing is logged. */
    arrange(id: string, look: { color?: string | null; places?: Record<string, IntakePlace> }): IntakeFlow {
      const current = mustFlow(id);
      setLook.run(look.color === undefined ? current.color : look.color, look.places === undefined ? current.places : JSON.stringify(look.places), id);
      return flowOf(mustFlow(id));
    },

    remove(id: string): void {
      if (deleteFlow.run(id).changes === 0) throw invalidParams(`there is no intake flow ${id}: it was deleted`);
    },

    log,
    logLines: (flowId: string, limit: number): IntakeLogLine[] =>
      (selectLog.all(flowId, limit) as unknown as LogRow[]).map((row) => ({
        id: row.id,
        at: iso(row.at),
        kind: row.kind,
        by: row.by === null ? null : (JSON.parse(row.by) as IntakeWho),
        detail: row.detail,
      })),

    /** Adds an item to wait its turn, with `firstStep` (its source's) in its trail: both or neither. */
    addItem(flowId: string, sourceId: string, input: IntakeItemInput, firstStep?: IntakeStepInput): IntakeItemSummary {
      return transaction(() => {
        const row = insertItem.get(`intake-item:${randomUUID()}`, flowId, sourceId, input.title, input.body, input.from, input.link, JSON.stringify(input.fields), clock.now()) as unknown as ItemRow;
        if (firstStep !== undefined) addStep(row.id, firstStep);
        return summaryOf(row);
      });
    },
    item(id: string): IntakeItem | undefined {
      const row = selectItem.get(id) as ItemRow | undefined;
      return row === undefined ? undefined : itemOf(row);
    },
    /** The item the flow runs next: one it was in the middle of, else its oldest waiting. */
    next(flowId: string): IntakeItemPlace | undefined {
      const row = selectNext.get(flowId) as ItemRow | undefined;
      return row === undefined ? undefined : { item: itemOf(row), atNode: row.at_node };
    },
    oldestWaiting(flowId: string): IntakeItemSummary | undefined {
      const row = selectOldestWaiting.get(flowId) as ItemRow | undefined;
      return row === undefined ? undefined : summaryOf(row);
    },
    waitingCount: (flowId: string): number => (waitingCount.get(flowId) as { n: number }).n,
    flowsWithWork: (): string[] => (flowsWithWork.all() as { flow_id: string }[]).map((row) => row.flow_id),
    startItem: (id: string, version: number, atNode: string): IntakeItemSummary => summaryOf(startItem.get(version, atNode, id) as unknown as ItemRow),
    endItem,
    addStep,
    /** Writes a step to the trail and moves the item on to `to` (null: it stays), both or neither. */
    recordStep(itemId: string, step: IntakeStepInput, to: string | null): void {
      transaction(() => {
        addStep(itemId, step);
        if (to !== null) moveItem.run(to, itemId);
      });
    },
    /** Writes the step the item ended on and ends it there, both or neither. */
    endWithStep(itemId: string, step: IntakeStepInput, status: IntakeEndStatus, outcome: IntakeOutcomeKind, reason: string): IntakeItemSummary | undefined {
      return transaction(() => {
        addStep(itemId, step);
        return endItem(itemId, status, outcome, reason);
      });
    },
    sameTitle: (flowId: string, sourceId: string, title: string, since: number, before: { receivedAt: number; id: string }): number =>
      (countSameTitle.get(flowId, sourceId, title, since, before.receivedAt, before.receivedAt, before.id) as { n: number }).n,
    answered: (flowId: string, nodeId: string, answer: string, since: number): number => (countAnswered.get(flowId, nodeId, answer, since) as { n: number }).n,
    /** Notes that `itemId`'s huddle began to start at `at`, before anything is started, so the cap counts it whatever follows. */
    huddleStarting(itemId: string, at: number): void {
      markHuddleStart.run(at, itemId);
    },
    /** How many of `flowId`'s items began to start a huddle from `since` on, however they ended. */
    huddlesStarted: (flowId: string, since: number): number => (countHuddleStarts.get(flowId, since) as { n: number }).n,
    steps: (itemId: string): IntakeTrailStep[] => (selectSteps.all(itemId) as unknown as StepRow[]).map(stepOf),
    items(flowId: string, filter: { status?: IntakeItemStatus; before?: number; limit: number }): IntakeItemSummary[] {
      const where = ['flow_id = ?'];
      const args: (string | number)[] = [flowId];
      if (filter.status !== undefined) {
        where.push('status = ?');
        args.push(filter.status);
      }
      if (filter.before !== undefined) {
        where.push('received_at < ?');
        args.push(filter.before);
      }
      const rows = db.prepare(`SELECT * FROM intake_items WHERE ${where.join(' AND ')} ORDER BY received_at DESC, rowid DESC LIMIT ?`).all(...args, filter.limit);
      return (rows as unknown as ItemRow[]).map(summaryOf);
    },
    counts(flowId: string): IntakeCounts {
      const since = startOfDay(clock.now());
      const result: IntakeCounts = {
        since: iso(since),
        in: (countIn.get(flowId, since) as { n: number }).n,
        routed: 0,
        held: 0,
        dropped: 0,
        waiting: (countWaiting.get(flowId) as { n: number }).n,
      };
      for (const { status, n } of countEnded.all(flowId, since) as { status: 'routed' | 'held' | 'dropped'; n: number }[]) result[status] = n;
      return result;
    },
    /** Lets go of what is kept no longer: drops after 7 days, routed items and log lines after 30. */
    sweep() {
      const now = clock.now();
      sweepDropped.run(now - INTAKE_DROPPED_KEEP_MS);
      sweepRouted.run(now - INTAKE_LOG_KEEP_MS);
      sweepLog.run(now - INTAKE_LOG_KEEP_MS);
    },
  };
}

export type IntakeStore = ReturnType<typeof createIntakeStore>;

/** What the handlers ask of the engine: to run a flow's items, or to stop running them. */
export interface IntakeRunner {
  /** Runs the flow's waiting items, if it is not paused and not running them already. */
  wake(flowId: string): void;
  /** Stops running the flow's items: it was deleted. */
  forget(flowId: string): void;
}

export interface IntakeHandlerOptions {
  store: IntakeStore;
  runner: IntakeRunner;
  broadcast(event: DaemonEvent): void;
}

const COLOR = /^#[0-9a-fA-F]{6}$/;

/** The places of `places` that are of a source or step `graph` still has. */
function placesIn<Place>(places: Record<string, Place>, graph: IntakeGraph): Record<string, Place> {
  const ids = new Set([...graph.sources.map((source) => source.id), ...graph.nodes.map((node) => node.id)]);
  return Object.fromEntries(Object.entries(places).filter(([id]) => ids.has(id)));
}

/**
 * A flow's places, checked: each at a finite x and y. One for a source or step `graph` doesn't have is dropped: the app
 * may still hold it from before a save took that step out.
 */
function placesParam(value: unknown, graph: IntakeGraph): Record<string, IntakePlace> {
  if (!isObject(value)) throw invalidParams('places must be an object of ids, each with its x and y');
  const places: Record<string, IntakePlace> = {};
  for (const [id, place] of Object.entries(placesIn(value, graph))) {
    if (!isObject(place) || !Number.isFinite(place.x) || !Number.isFinite(place.y)) throw invalidParams(`places: ${id}'s place needs a number x and y`);
    places[id] = { x: place.x as number, y: place.y as number };
  }
  return places;
}

/**
 * Refuses `zoneId` where a call names a zone for its flows: they are on flow boards now. The error names the flow
 * board the zone's flows moved to, else the flow boards there are, so the caller can name one next time.
 */
export function refuseZone(store: Pick<IntakeStore, 'movedTo' | 'flowBoards'>, fields: Record<string, unknown>): void {
  const zoneId = optionalStringParam(fields, 'zoneId');
  if (zoneId === undefined) return;
  const board = store.movedTo(zoneId);
  if (board !== undefined) throw invalidParams(`intake flows are on flow boards now, not zones: name the board (boardId), as zone ${zoneId}'s are on ${board.name} (${board.id})`);
  const boards = store.flowBoards();
  if (boards.length === 0) throw invalidParams('intake flows are on flow boards now, not zones, and there is no flow board yet: make one');
  throw invalidParams(`intake flows are on flow boards now, not zones: name the board (boardId), one of ${boards.map((each) => `${each.name} (${each.id})`).join(', ')}`);
}

/** The flow board `boardId` names, else the only one: refused for a zone, and when there are none or several to pick from. */
export function flowBoardParam(store: Pick<IntakeStore, 'movedTo' | 'flowBoards'>, fields: Record<string, unknown>): string {
  refuseZone(store, fields);
  const boardId = optionalStringParam(fields, 'boardId');
  if (boardId !== undefined) return boardId;
  const boards = store.flowBoards();
  if (boards.length === 1) return boards[0]!.id;
  if (boards.length === 0) throw invalidParams('there is no flow board to put the flow on: the user makes one in the app');
  throw invalidParams(`name the flow board (boardId): there are ${boards.length}, ${boards.map((board) => `${board.name} (${board.id})`).join(', ')}`);
}

const limitParam = (fields: Record<string, unknown>) => Math.min(optionalCountParam(fields, 'limit') ?? LIST_LIMIT, MAX_LIST_LIMIT) || LIST_LIMIT;

/** The `intake.*` methods. Every change is the user's, who calls them from the app. */
export function intakeHandlers<Context>(options: IntakeHandlerOptions): RpcHandlers<IntakeMethods, Context> {
  const { store, runner, broadcast } = options;
  const updated = (flow: IntakeFlow) => {
    broadcast({ type: 'intake.updated', flowId: flow.id, flow });
    return flow;
  };
  return {
    'intake.list': (params) => {
      const fields = paramsObject(params ?? {});
      refuseZone(store, fields);
      const boardId = optionalStringParam(fields, 'boardId');
      return { flows: store.list(boardId === undefined ? undefined : store.mustFlowBoard(boardId).id) };
    },
    'intake.get': (params) => {
      const fields = paramsObject(params);
      const id = stringParam(fields, 'id');
      const version = optionalCountParam(fields, 'version');
      return version === undefined ? store.mustFlow(id) : store.flowAt(id, version);
    },
    'intake.save': (params) => {
      const fields = paramsObject(params);
      refuseZone(store, fields);
      const name = graphName(fields.name, 'the flow');
      const graph = parseIntakeGraph(fields.graph);
      const id = optionalStringParam(fields, 'id');
      // A new flow checks every item for instruction-like text first; the user may take the check out after.
      if (id === undefined) return updated(store.create(stringParam(fields, 'boardId'), name, stampScripts(parseIntakeGraph(withInstructionCheck(graph)), null, USER, true), USER));
      const baseVersion = optionalCountParam(fields, 'baseVersion');
      if (baseVersion === undefined) throw invalidParams('baseVersion must be the version the change was made to');
      // A script the user changes is theirs, and kept as they saved it.
      return updated(store.save(id, baseVersion, name, stampScripts(graph, store.mustFlow(id).graph, USER, true), USER));
    },
    'intake.arrange': (params) => {
      const fields = paramsObject(params);
      const flow = store.mustFlow(stringParam(fields, 'id'));
      const color = fields.color;
      if (color !== undefined && color !== null && (typeof color !== 'string' || !COLOR.test(color))) throw invalidParams('color must be #rrggbb, or null');
      const places = fields.places === undefined ? undefined : placesParam(fields.places, flow.graph);
      return updated(store.arrange(flow.id, { color: color as string | null | undefined, places }));
    },
    'intake.delete': (params) => {
      const id = stringParam(paramsObject(params), 'id');
      store.remove(id);
      runner.forget(id);
      broadcast({ type: 'intake.updated', flowId: id, flow: null });
      return null;
    },
    'intake.pause': (params) => {
      const fields = paramsObject(params);
      const paused = optionalBooleanParam(fields, 'paused');
      if (paused === undefined) throw invalidParams('paused must be true or false');
      const flow = updated(store.setPaused(stringParam(fields, 'id'), paused, USER));
      if (!paused) runner.wake(flow.id);
      return flow;
    },
    'intake.items': (params) => {
      const fields = paramsObject(params);
      const flowId = store.mustFlow(stringParam(fields, 'flowId')).id;
      const status = fields.status === undefined ? undefined : oneOfList(fields.status, ['waiting', 'running', 'routed', 'held', 'dropped'] as const, 'status');
      const before = optionalStringParam(fields, 'before');
      const beforeMs = before === undefined ? undefined : Date.parse(before);
      if (beforeMs !== undefined && Number.isNaN(beforeMs)) throw invalidParams('before must be a time, as an item gives it');
      return { items: store.items(flowId, { status, before: beforeMs, limit: limitParam(fields) }) };
    },
    'intake.trail': (params) => {
      const itemId = stringParam(paramsObject(params), 'itemId');
      const item = store.item(itemId);
      if (item === undefined) throw invalidParams(`there is no intake item ${itemId}: it was let go, or its flow deleted`);
      return { item, steps: store.steps(itemId) };
    },
    'intake.counts': (params) => store.counts(store.mustFlow(stringParam(paramsObject(params), 'flowId')).id),
    'intake.log': (params) => {
      const fields = paramsObject(params);
      return { lines: store.logLines(store.mustFlow(stringParam(fields, 'flowId')).id, limitParam(fields)) };
    },
  };
}
