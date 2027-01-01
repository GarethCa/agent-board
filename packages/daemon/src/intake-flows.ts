// Intake flows (ADR-0029, ADR 0033), backed by the `intake_*` tables: a flow board's flows, each a graph of sources,
// deciders and outcomes saved as a new version at every change, with its colour and its nodes' places kept beside the
// versions; the items that came in, each with the trail of its steps; and the flow's log. This module checks graphs, keeps the store and serves the `intake.*` methods; the engine
// (`intake-engine.ts`) runs the items.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Clock } from './clock.ts';
import { transaction } from './db-transaction.ts';
import { stampScripts, withoutKeptSecret } from './intake-function.ts';
import { heldWay, type IntakeHoldBack } from './intake-held.ts';
import { DAY_MS, HOUR_MS, withHuddleLimits } from './intake-limits.ts';
import { withInstructionCheck } from './intake-nodes.ts';
import { invalidParams, optionalBooleanParam, optionalCountParam, optionalStringParam, paramsObject, plainLine, stringParam } from './params.ts';
import { HIDDEN } from './prefab-paths.ts';
import {
  INTAKE_DECIDER_KINDS,
  INTAKE_DROPPED_KEEP_MS,
  INTAKE_ITEM_STATUSES,
  INTAKE_LIMIT_FREES,
  INTAKE_LOG_KEEP_MS,
  INTAKE_MESSAGE_IF_GONE,
  INTAKE_MESSAGE_TO,
  INTAKE_OUTCOME_KINDS,
  INTAKE_SOURCE_KINDS,
  MAX_INTAKE_DRAFTS_PER_BOARD,
  MAX_INTAKE_FLOWS_PER_BOARD,
  MAX_INTAKE_LIMIT,
  MAX_INTAKE_LIMIT_STUCK_MINUTES,
  MAX_INTAKE_LIVE_HELD,
  MAX_INTAKE_NODES,
  MAX_INTAKE_SOURCES,
  type DaemonEvent,
  type DaemonMethods,
  type Harness,
  type Assumption,
  type IntakeCounts,
  type IntakeDeciderKind,
  type IntakeDeciderNode,
  type IntakeDraft,
  type IntakeFlow,
  type IntakeGraph,
  type IntakeHeldWay,
  type IntakeItem,
  type IntakeItemInput,
  type IntakeItemStatus,
  type IntakeItemSummary,
  type IntakeLimitConfig,
  type IntakeLimitFrees,
  type IntakeLimitNode,
  type IntakeLimitState,
  type IntakeLogKind,
  type IntakeLogLine,
  type IntakeLoose,
  type IntakeMade,
  type IntakeMadeKind,
  type IntakeOrigin,
  type IntakeNode,
  type IntakeOutcomeKind,
  type IntakePlace,
  type IntakeSource,
  type IntakeStepAnswer,
  type IntakeTrailStep,
  type Who,
} from './protocol.ts';
import type { RpcHandlers } from './rpc.ts';
import { USER } from './who.ts';
import { isObject } from './json.ts';
import { findSecret, secretShape } from './secret-shapes.ts';

/** Where a huddle's new agent starts: its chat's name, zone (null for none), repo and harness. */
export interface IntakeHuddlePlace {
  name: string;
  zoneId: string | null;
  repo: string;
  harness: Harness;
}

type IntakeMethods = Pick<
  DaemonMethods,
  | 'intake.list'
  | 'intake.get'
  | 'intake.save'
  | 'intake.arrange'
  | 'intake.loose'
  | 'intake.setLoose'
  | 'intake.delete'
  | 'intake.pause'
  | 'intake.items'
  | 'intake.trail'
  | 'intake.origin'
  | 'intake.origins'
  | 'intake.counts'
  | 'intake.log'
  | 'intake.answers'
  | 'intake.sendNow'
  | 'intake.ok'
  | 'intake.done'
  | 'intake.drop'
>;

/** A graph id: a source's or a node's, unique in its flow. */
const GRAPH_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const MAX_GRAPH_NAME = 80;
const MAX_ANSWER = 40;
const MAX_CONFIG_BYTES = 16 * 1024;
/** How much is told of where in a config a secret is. */
const MAX_TOLD_PATH = 120;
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

const iso = (ms: number) => new Date(ms).toISOString();
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/**
 * Refuses text kept with a flow (a name, an answer, a reason) that has the shape of a token, never saying it. Such text
 * is what people read, so a word like "password" in it says nothing. Called before any other refusal that repeats it.
 */
export function refuseToken(text: string, what: string): void {
  const shape = secretShape(text);
  if (shape === undefined) return;
  throw invalidParams(`${what} looks like it holds ${shape}: a flow keeps every version of its steps, and what is said of them, so no secret may be there. Take it out. If it was saved before, replace it where it came from.`);
}

/** Refuses a token in the ids, answers and lines of `raw`, a graph not checked yet: most refusals of a graph repeat those. */
function refuseTokensInLines(raw: { sources: unknown[]; nodes: unknown[] }): void {
  for (const [kind, list] of [['source', raw.sources], ['step', raw.nodes]] as const) {
    list.forEach((each, index) => {
      if (!isObject(each)) return;
      if (typeof each.id === 'string') refuseToken(each.id, `${kind} ${index + 1}'s id`);
      const what = `${kind} ${typeof each.id === 'string' && GRAPH_ID.test(each.id) ? each.id : index + 1}`;
      const lines = isObject(each.next) ? Object.entries(each.next) : [['', each.next] as const];
      for (const [answer, to] of lines) {
        refuseToken(answer, `${what}'s answer`);
        if (typeof to === 'string') refuseToken(to, `${what}'s line`);
      }
    });
  }
}

/** A name in a graph: one line, no control characters and none of the board's ⟨ ⟩ marks, 1 to 80 characters. */
function graphName(value: unknown, what: string): string {
  if (typeof value !== 'string') throw invalidParams(`${what} needs a name`);
  if (/[⟨⟩]/.test(value)) throw invalidParams(`${what}'s name must not hold ⟨ or ⟩: those mark the board's own lines`);
  const name = plainLine(value);
  if (name === '') throw invalidParams(`${what} needs a name`);
  if (name.length > MAX_GRAPH_NAME) throw invalidParams(`${what}'s name is at most ${MAX_GRAPH_NAME} characters`);
  refuseToken(name, `${what}'s name`);
  return name;
}

function graphId(value: unknown, what: string, seen: Set<string>): string {
  if (typeof value !== 'string' || !GRAPH_ID.test(value)) throw invalidParams(`${what} needs an id of letters, digits, - and _, at most 40`);
  if (seen.has(value)) throw invalidParams(`two of the flow's sources and steps share the id ${value}`);
  seen.add(value);
  return value;
}

/** Refuses a config that looks like it holds a secret: every version of a flow is kept, so it would stay after it is taken out. Never says the secret. */
function refuseSecret(value: Record<string, unknown>, what: string): void {
  const found = findSecret(value);
  if (found === undefined) return;
  const where = `${what}'s ${found.path.slice(0, MAX_TOLD_PATH)}`;
  throw invalidParams(
    `${where} ${found.shape === undefined ? 'is named as a secret is' : `looks like it holds ${found.shape}`}: a flow keeps every version of its settings, so no secret may be in them. ` +
      `Take it out${what.startsWith('source ') ? ' (a source gets its own from the keychain)' : ''}. If it was saved before, replace it where it came from: older versions keep it.`,
  );
}

function config(value: unknown, what: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (!isObject(value)) throw invalidParams(`${what}'s config must be an object`);
  if (bytes(value) > MAX_CONFIG_BYTES) throw invalidParams(`${what}'s config is at most ${MAX_CONFIG_BYTES / 1024} KB`);
  refuseSecret(value, what);
  return value;
}

function oneOfList<T extends string>(value: unknown, options: readonly T[], what: string): T {
  if (!options.includes(value as T)) throw invalidParams(`${what} must be one of ${options.join(', ')}`);
  return value as T;
}

/** The steps a node's lines go to: a decider's, one per answer; a limit's one; an outcome's none. */
const linesOut = (node: IntakeNode): string[] => (node.kind === 'outcome' ? [] : node.kind === 'limit' ? [node.next] : Object.values(node.next));

/** A limit's config, checked: whole counts from 1, at least one of them, and what frees a slot (`finished` unless it says). */
function limitConfig(value: unknown, what: string): IntakeLimitConfig {
  if (!isObject(value)) throw invalidParams(`${what} is a limit: its config needs atATime, perHour or perDay`);
  const known = new Set(['atATime', 'perHour', 'perDay', 'freesWhen', 'stuckMinutes']);
  const other = Object.keys(value).find((key) => !known.has(key));
  if (other !== undefined) throw invalidParams(`${what}'s config has ${JSON.stringify(other).slice(0, 40)}: a limit takes atATime, perHour, perDay, freesWhen and stuckMinutes`);
  const result: IntakeLimitConfig = { freesWhen: value.freesWhen === undefined ? 'finished' : oneOfList(value.freesWhen, INTAKE_LIMIT_FREES, `${what}'s freesWhen`) };
  for (const key of ['atATime', 'perHour', 'perDay'] as const) {
    const count = value[key];
    if (count === undefined) continue;
    if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > MAX_INTAKE_LIMIT) throw invalidParams(`${what}'s ${key} must be a whole number from 1 to ${MAX_INTAKE_LIMIT}`);
    result[key] = count as number;
  }
  const stuck = value.stuckMinutes;
  if (stuck !== undefined) {
    if (!Number.isInteger(stuck) || (stuck as number) < 1 || (stuck as number) > MAX_INTAKE_LIMIT_STUCK_MINUTES) {
      throw invalidParams(`${what}'s stuckMinutes must be a whole number from 1 to ${MAX_INTAKE_LIMIT_STUCK_MINUTES}`);
    }
    result.stuckMinutes = stuck as number;
  }
  if (result.atATime === undefined && result.perHour === undefined && result.perDay === undefined) throw invalidParams(`${what} is a limit: its config needs atATime, perHour or perDay`);
  return result;
}

/**
 * `raw` as a flow's graph, checked whole: unique ids, every source and line going to a node of the flow, deciders
 * with at least one line out and outcomes with none, and no loop, so every item ends. Anything else is refused,
 * saying why. A node's config is its kind's to read: only its size is checked here, that it holds no secret, and whom a
 * message outcome messages. Names, ids and answers hold no token either.
 */
export function parseIntakeGraph(raw: unknown): IntakeGraph {
  if (!isObject(raw)) throw invalidParams('graph must be an object of sources and nodes');
  if (!Array.isArray(raw.sources) || !Array.isArray(raw.nodes)) throw invalidParams('graph needs a list of sources and a list of nodes');
  if (raw.sources.length > MAX_INTAKE_SOURCES) throw invalidParams(`a flow has at most ${MAX_INTAKE_SOURCES} sources`);
  if (raw.nodes.length > MAX_INTAKE_NODES) throw invalidParams(`a flow has at most ${MAX_INTAKE_NODES} steps`);
  refuseTokensInLines({ sources: raw.sources, nodes: raw.nodes });
  const seen = new Set<string>();
  const nodes: IntakeNode[] = raw.nodes.map((each: unknown, index) => {
    if (!isObject(each)) throw invalidParams(`step ${index + 1} must be an object`);
    const id = graphId(each.id, `step ${index + 1}`, seen);
    const what = `step ${id}`;
    const name = graphName(each.name, what);
    if (each.kind === 'outcome') {
      if (each.next !== undefined) throw invalidParams(`${what} is an outcome: it has no lines out`);
      const outcome = oneOfList(each.outcome, INTAKE_OUTCOME_KINDS, `${what}'s outcome`);
      const given = config(each.config, what);
      if (outcome === 'message') {
        oneOfList(given.to, INTAKE_MESSAGE_TO, `${what}'s to`);
        if (given.ifGone !== undefined) oneOfList(given.ifGone, INTAKE_MESSAGE_IF_GONE, `${what}'s ifGone`);
      }
      return { id, kind: 'outcome', name, outcome, config: given };
    }
    if (each.kind === 'limit') {
      if (typeof each.next !== 'string') throw invalidParams(`${what} is a limit: it has one line out, the step it goes to`);
      // Looked at whole first: a limit's refusal of a setting it doesn't take says that setting's name.
      if (isObject(each.config)) config(each.config, what);
      return { id, kind: 'limit', name, config: limitConfig(each.config, what), next: each.next };
    }
    const kind = oneOfList(each.kind, [...INTAKE_DECIDER_KINDS, 'limit', 'outcome'], `${what}'s kind`) as IntakeDeciderKind;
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
    return { id, kind, name, config: config(withoutKeptSecret(kind, each.config), what), next };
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
  for (const node of nodes) {
    if (node.kind === 'limit') goesTo(node.next, `step ${node.id}`);
    else if (node.kind !== 'outcome') for (const [answer, to] of Object.entries(node.next)) goesTo(to, `step ${node.id}'s line "${answer}"`);
  }
  for (const node of nodes) if (node.kind === 'router') checkRouter(node, byId);
  // No loop: walked depth first, a step met again while still on the path closes one.
  const state = new Map<string, 'on' | 'done'>();
  const walk = (node: IntakeNode, path: string[]) => {
    if (state.get(node.id) === 'done') return;
    if (state.get(node.id) === 'on') throw invalidParams(`the flow loops: ${[...path.slice(path.indexOf(node.id)), node.id].join(' → ')}; every item must end`);
    state.set(node.id, 'on');
    for (const to of linesOut(node)) walk(byId.get(to)!, [...path, node.id]);
    state.set(node.id, 'done');
  };
  for (const node of nodes) walk(node, []);
  return { sources, nodes };
}

/** Where a loose step's lines out go while it is checked: an outcome no step is, taken out again after. */
const LOOSE_END = 'loose-end';

/**
 * A flow board's loose steps, checked as a flow's are but joined to nothing: every line out names no step (''), and
 * none goes to another. Read with the lines `parseIntakeGraph` checks, each to an end taken out again.
 */
function parseLooseGraph(raw: unknown): IntakeGraph {
  if (!isObject(raw) || !Array.isArray(raw.sources) || !Array.isArray(raw.nodes)) return parseIntakeGraph(raw);
  refuseTokensInLines({ sources: raw.sources, nodes: raw.nodes });
  const ids = new Set([...raw.sources, ...raw.nodes].map((each: unknown) => (isObject(each) ? each.id : undefined)));
  let end = LOOSE_END;
  for (let n = 2; ids.has(end); n++) end = `${LOOSE_END}-${n}`;
  const unwired = (to: unknown, what: string) => {
    if (to !== '') throw invalidParams(`${what} is loose: its lines out go nowhere ('') until it is joined into a flow`);
    return end;
  };
  const sources = raw.sources.map((each: unknown, index) => (isObject(each) ? { ...each, next: unwired(each.next, `source ${String(each.id ?? index + 1)}`) } : each));
  const nodes = raw.nodes.map((each: unknown, index) => {
    if (!isObject(each) || each.kind === 'outcome') return each;
    const what = `step ${String(each.id ?? index + 1)}`;
    if (each.kind === 'limit') return { ...each, next: unwired(each.next, what) };
    if (!isObject(each.next)) return each;
    return { ...each, next: Object.fromEntries(Object.entries(each.next).map(([answer, to]) => [answer, unwired(to, what)])) };
  });
  const parsed = parseIntakeGraph({ sources, nodes: [...nodes, { id: end, kind: 'outcome', name: 'End', outcome: 'drop', config: {} }] });
  const looseLines = (next: Record<string, string>) => Object.fromEntries(Object.keys(next).map((answer) => [answer, '']));
  return {
    sources: parsed.sources.map((source) => ({ ...source, next: '' })),
    nodes: parsed.nodes
      .filter((node) => node.id !== end)
      .map((node): IntakeNode => (node.kind === 'outcome' ? node : node.kind === 'limit' ? { ...node, next: '' } : { ...node, next: looseLines(node.next) })),
  };
}

/**
 * A router's shape: an otherwise row that is one of its lines out, so every item goes somewhere; a line out for each of
 * its rows and none that no row picks; and every line out to an outcome, the destination its row picks. Its rows'
 * tests are a rule's, read as the item runs.
 */
function checkRouter(node: IntakeDeciderNode, byId: Map<string, IntakeNode>): void {
  const what = `step ${node.id} is a router`;
  const otherwise = node.config.otherwise;
  if (typeof otherwise !== 'string' || !Object.hasOwn(node.next, otherwise)) throw invalidParams(`${what}: it needs an otherwise row, one of its lines out`);
  const rows = Array.isArray(node.config.answers) ? node.config.answers.map((row: unknown) => (isObject(row) ? row.answer : undefined)) : [];
  for (const answer of rows) {
    if (typeof answer === 'string' && !Object.hasOwn(node.next, answer)) throw invalidParams(`${what}: its row "${answer}" needs a line out, to the destination it picks`);
  }
  for (const [answer, to] of Object.entries(node.next)) {
    if (answer !== otherwise && !rows.includes(answer)) throw invalidParams(`${what}: its line "${answer}" is no row's, so nothing goes down it`);
    // Limits may stand in front of the outcome, as they let only so many items through to it.
    let at = byId.get(to);
    for (const seen = new Set<string>(); at?.kind === 'limit' && !seen.has(at.id); at = byId.get(at.next)) seen.add(at.id);
    if (at?.kind !== 'outcome') throw invalidParams(`${what}: its line "${answer}" must go to an outcome, the destination its row picks, or to limits in front of one`);
  }
}

/** Untrusted text kept as data: one line for a title or sender (cut to fit), the body as it came minus control characters. */
const cutLine = (value: string, max: number) => plainLine(value).slice(0, max);
const bodyText = (value: string) => value.replace(/\r\n?/g, '\n').replace(/[^\P{C}\n\t]/gu, '');

/** What a source made of something that came in, checked and cleaned for the store. */
export function intakeItemInput(raw: IntakeItemInput): IntakeItemInput {
  if (typeof raw.title !== 'string' || typeof raw.body !== 'string' || typeof raw.from !== 'string') throw new Error('an item needs a title, a body and who it is from, each as text: { "title", "body", "from" }');
  const body = bodyText(raw.body);
  if (Buffer.byteLength(body) > MAX_ITEM_BODY_BYTES) throw new Error(`an item's body is at most ${MAX_ITEM_BODY_BYTES / 1024} KB`);
  const fields = raw.fields ?? {};
  if (!isObject(fields)) throw new Error("an item's fields must be an object");
  if (bytes(fields) > MAX_ITEM_FIELDS_BYTES) throw new Error(`an item's fields are at most ${MAX_ITEM_FIELDS_BYTES / 1024} KB`);
  const link = raw.link === null || raw.link === undefined ? null : cutLine(String(raw.link), MAX_ITEM_LINK) || null;
  return { title: cutLine(raw.title, MAX_ITEM_TITLE) || '(no title)', body, from: cutLine(raw.from, MAX_ITEM_FROM), link, fields };
}

/** A decider's reason as the trail keeps it: one line, at most 300 characters. */
export const trailReason = (reason: string) => plainLine(reason).slice(0, MAX_REASON);

/** Why agent `name`, cut off mid-turn by a restart, still holds a slot, and what frees it: one that is not `live` refuses a message. */
const cutOffWhy = (name: string, live: boolean) => `${name} was cut off by a restart: ${live ? 'message it, or stop it' : 'resume it, or remove it'}, to free its slot`;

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
  waiting_since: number | null;
  stuck_at: number | null;
  held_back_at: string | null;
  held_back_by: string | null;
}

interface MadeRow {
  ref: string;
  kind: IntakeMadeKind;
  flow_id: string;
  item_id: string;
  at: number;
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
  /** Whether the user let it past the usage hold at the huddle step that held it back. */
  pastUsage: boolean;
}

const FLOW_COLUMNS =
  'f.*, v.graph, v.saved_at, v.saved_by, d.assumptions AS draft_assumptions, d.drafter_tile, d.drafter_name, d.closes_drafter, d.created_at AS draft_created_at';
/** A draft's row, as `IntakeFlow.draft`, or null for a live flow. */
const draftOf = (row: FlowRow): IntakeDraft | null =>
  row.draft_created_at === null
    ? null
    : {
        assumptions: JSON.parse(row.draft_assumptions!) as Assumption[],
        drafter: { tileId: row.drafter_tile!, name: row.drafter_name! },
        closesDrafter: row.closes_drafter === 1,
        createdAt: iso(row.draft_created_at),
      };

/** What makes a new flow a draft: what its drafter assumed, who drafted it, and whether it closes as the draft is kept. */
export interface IntakeDraftInput {
  assumptions: Assumption[];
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
  savedBy: JSON.parse(row.saved_by) as Who,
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
  status: row.stuck_at !== null && row.status === 'running' ? 'stuck' : row.status,
  version: row.version,
  outcome: row.outcome,
  reason: row.reason,
  receivedAt: iso(row.received_at),
  endedAt: row.ended_at === null ? null : iso(row.ended_at),
  waitingAt: row.waiting_since === null || row.at_node === null ? null : { nodeId: row.at_node, since: iso(row.waiting_since) },
});

const madeOf = (row: MadeRow): IntakeMade => ({ kind: row.kind, ref: row.ref, flowId: row.flow_id, itemId: row.item_id, at: iso(row.at) });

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

/** `boardHidden` is whether a board is hidden by a delete that can still be undone: no flow board to name or draft on. */
export function createIntakeStore(db: DatabaseSync, clock: Clock, boardHidden: (boardId: string) => boolean = () => false) {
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
  const flowBoards = () => (selectFlowBoards.all() as unknown as FlowBoardName[]).filter((board) => !boardHidden(board.id));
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
  const selectLoose = db.prepare('SELECT graph, places FROM intake_loose WHERE board_id = ?');
  const upsertLoose = db.prepare('INSERT INTO intake_loose (board_id, graph, places) VALUES (?, ?, ?) ON CONFLICT (board_id) DO UPDATE SET graph = excluded.graph, places = excluded.places');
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
  // A running item not waiting at a limit, nor stuck: one the daemon stopped in the middle of.
  const selectInterrupted = db.prepare(
    "SELECT * FROM intake_items WHERE flow_id = ? AND status = 'running' AND waiting_since IS NULL AND stuck_at IS NULL ORDER BY received_at, rowid",
  );
  // Items waiting at limits, the longest waiting first.
  const selectAtLimits = db.prepare(
    "SELECT * FROM intake_items WHERE flow_id = ? AND status = 'running' AND waiting_since IS NOT NULL AND stuck_at IS NULL ORDER BY waiting_since, received_at, rowid",
  );
  const selectOldestWaiting = db.prepare("SELECT * FROM intake_items WHERE flow_id = ? AND status = 'waiting' ORDER BY received_at, rowid LIMIT 1");
  /** What held the item back at its huddle step, the user having let it past all but, while it is held, the last. */
  const heldBackBy = (row: ItemRow | undefined) => (row?.held_back_by?.split(',') ?? []) as IntakeHoldBack[];
  const place = (row: ItemRow): IntakeItemPlace => ({ item: itemOf(row), atNode: row.at_node, pastUsage: heldBackBy(row).includes('usage') });
  // Waiting its turn, or waiting at a limit: both still to run.
  const toRun = "(status = 'waiting' OR (status = 'running' AND waiting_since IS NOT NULL AND stuck_at IS NULL))";
  const waitingCount = db.prepare(`SELECT COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND ${toRun}`);
  const selectOldestToRun = db.prepare(`SELECT * FROM intake_items WHERE flow_id = ? AND id IS NOT ? AND ${toRun} ORDER BY received_at, rowid LIMIT 1`);
  const flowsWithWork = db.prepare("SELECT DISTINCT flow_id FROM intake_items WHERE status IN ('running', 'waiting') AND stuck_at IS NULL");
  const startItem = db.prepare("UPDATE intake_items SET status = 'running', version = ?, at_node = ? WHERE id = ? RETURNING *");
  const moveItem = db.prepare('UPDATE intake_items SET at_node = ? WHERE id = ?');
  const endItemRow = db.prepare('UPDATE intake_items SET status = ?, outcome = ?, reason = ?, at_node = NULL, waiting_since = NULL, stuck_at = NULL, held_back_at = ?, held_back_by = ?, ended_at = ? WHERE id = ? RETURNING *');
  const parkItem = db.prepare('UPDATE intake_items SET waiting_since = COALESCE(waiting_since, ?) WHERE id = ? RETURNING *');
  const passItem = db.prepare('UPDATE intake_items SET at_node = ?, waiting_since = NULL WHERE id = ?');
  // A limit's slots: one an item holds from the limit letting it through until its event frees it, once.
  // An item passes a limit again only after its slot there was freed, as it was stuck: it takes a fresh one.
  const takeSlot = db.prepare(
    `INSERT INTO intake_limit_slots (item_id, flow_id, node_id, frees_when, taken_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (item_id, node_id) DO UPDATE SET frees_when = excluded.frees_when, taken_at = excluded.taken_at,
       agent = NULL, job = NULL, freed_at = NULL, counts = 1 WHERE freed_at IS NOT NULL`,
  );
  const slotsHeld = db.prepare('SELECT COUNT(*) AS n FROM intake_limit_slots WHERE flow_id = ? AND node_id = ? AND freed_at IS NULL');
  const slotsTaken = db.prepare('SELECT COUNT(*) AS n FROM intake_limit_slots WHERE flow_id = ? AND node_id = ? AND counts = 1 AND taken_at > ?');
  const nthTaken = db.prepare('SELECT taken_at FROM intake_limit_slots WHERE flow_id = ? AND node_id = ? AND counts = 1 AND taken_at > ? ORDER BY taken_at LIMIT 1 OFFSET ?');
  const bindSlots = db.prepare('UPDATE intake_limit_slots SET agent = ?, job = ? WHERE item_id = ? AND freed_at IS NULL');
  const freeItemSlots = db.prepare('UPDATE intake_limit_slots SET freed_at = ?, counts = ? WHERE item_id = ? AND freed_at IS NULL RETURNING flow_id');
  // An agent a message outcome messaged has its pull request already, and may be busy with something else: its slot
  // frees, on `finished` as on `turnEnded`, as the turn that took the message ends, once the outbox no longer holds it.
  // Accepted: a message typed just as another turn starts reads as delivered at once, so that turn's end frees the slot,
  // a turn early at most.
  const messaged = "item_id IN (SELECT id FROM intake_items WHERE outcome = 'message')";
  const freeAgentSlots = db.prepare(
    `UPDATE intake_limit_slots SET freed_at = ? WHERE agent = ? AND freed_at IS NULL
       AND ((frees_when = ? AND NOT ${messaged}) OR (? AND job IS NULL)) AND (job IS NULL OR ?) RETURNING flow_id`,
  );
  const messagedHeld = `freed_at IS NULL AND agent IS NOT NULL AND frees_when <> 'huddleClosed' AND ${messaged}`;
  const itsMessage = "SELECT 1 FROM outbox WHERE key = 'intake-' || substr(item_id, instr(item_id, ':') + 1)";
  const freeMessagedSlots = db.prepare(
    `UPDATE intake_limit_slots SET freed_at = ? WHERE agent = ? AND ${messagedHeld} AND NOT EXISTS (${itsMessage} AND state <> 'delivered') RETURNING flow_id`,
  );
  // An agent cut off mid-turn by a restart may yet carry that turn on: its slot waits for the turn's end.
  const carriesOn = 'agent IN (SELECT session_id FROM agents WHERE turn_cut_off = 1)';
  const freeStoppedSlots = db.prepare(
    `UPDATE intake_limit_slots SET freed_at = ? WHERE agent = ? AND ${messagedHeld} AND NOT ${carriesOn} AND NOT EXISTS (${itsMessage} AND state <> 'delivered') RETURNING flow_id`,
  );
  // Handed back, a message leaves the outbox; one delivered stays in it, its turn perhaps under way.
  const freeHandedBackSlots = db.prepare(`UPDATE intake_limit_slots SET freed_at = ? WHERE agent = ? AND ${messagedHeld} AND NOT EXISTS (${itsMessage}) RETURNING flow_id`);
  const freeLostMessagedSlots = db.prepare(`UPDATE intake_limit_slots SET freed_at = ? WHERE ${messagedHeld} AND NOT ${carriesOn} AND NOT EXISTS (${itsMessage} AND state <> 'delivered')`);
  const freeJobSlots = db.prepare('UPDATE intake_limit_slots SET freed_at = ? WHERE job = ? AND freed_at IS NULL AND (? OR frees_when = ? OR agent IS NULL) RETURNING flow_id');
  const freeLostAgentSlots = db.prepare(
    'UPDATE intake_limit_slots SET freed_at = ? WHERE agent IS NOT NULL AND freed_at IS NULL AND agent NOT IN (SELECT session_id FROM agents)',
  );
  const freeLostJobSlots = db.prepare('UPDATE intake_limit_slots SET freed_at = ? WHERE job IS NOT NULL AND freed_at IS NULL AND job NOT IN (SELECT id FROM queue_jobs)');
  const bindJobTaker = db.prepare('UPDATE intake_limit_slots SET agent = ? WHERE job = ? AND freed_at IS NULL');
  const unbindTaker = db.prepare('UPDATE intake_limit_slots SET agent = NULL WHERE agent = ? AND job IS NOT NULL AND freed_at IS NULL');
  const selectSlots = db.prepare(
    `SELECT s.item_id, s.agent, s.job, s.taken_at, i.title, a.name AS cut_off, e.ended_at IS NULL AS live
     FROM intake_limit_slots s JOIN intake_items i ON i.id = s.item_id
     LEFT JOIN agents a ON a.session_id = s.agent AND a.turn_cut_off = 1 AND s.frees_when <> 'huddleClosed' AND i.outcome = 'message'
     LEFT JOIN sessions e ON e.id = a.session_id
     WHERE s.flow_id = ? AND s.node_id = ? AND s.freed_at IS NULL ORDER BY s.taken_at, s.rowid`,
  );
  const selectWaitingAt = db.prepare(
    "SELECT id, title, waiting_since FROM intake_items WHERE flow_id = ? AND status = 'running' AND at_node = ? AND waiting_since IS NOT NULL ORDER BY waiting_since, received_at, rowid",
  );
  const insertStep = db.prepare(
    `INSERT INTO intake_trail (item_id, seq, node_id, node_name, kind, answer, reason, at, ms, cost)
     VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM intake_trail WHERE item_id = ?), ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const selectSteps = db.prepare('SELECT * FROM intake_trail WHERE item_id = ? ORDER BY seq');
  const selectAnswers = db.prepare(
    "SELECT t.*, i.title FROM intake_trail t JOIN intake_items i ON i.id = t.item_id WHERE i.flow_id = ? AND t.node_id = ? AND t.kind <> 'user' ORDER BY t.at DESC, t.rowid DESC LIMIT ?",
  );
  const countIn = db.prepare('SELECT COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND received_at >= ?');
  const countEnded = db.prepare('SELECT status, COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND ended_at >= ? GROUP BY status');
  const countWaiting = db.prepare("SELECT COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND status IN ('waiting', 'running') AND stuck_at IS NULL");
  const countStuck = db.prepare('SELECT COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND stuck_at IS NOT NULL');
  // A stuck item waits at `at_node`, the step that sent it to the outcome it can't reach, its outcome and why kept.
  const stickItem = db.prepare("UPDATE intake_items SET stuck_at = ?, at_node = ?, outcome = ?, reason = ? WHERE id = ? AND status = 'running' RETURNING *");
  // A save sends its stuck items on, from where they wait, on the version it saved.
  const releaseStuck = db.prepare(
    'UPDATE intake_items SET stuck_at = NULL, version = ?, outcome = NULL, reason = NULL WHERE flow_id = ? AND stuck_at IS NOT NULL RETURNING *',
  );
  // One that finds its destination gone on a version a save has passed goes on from where it would wait, on the newest.
  const savedSince = db.prepare('SELECT f.version FROM intake_flows f JOIN intake_items i ON i.flow_id = f.id WHERE i.id = ? AND f.version > i.version');
  const moveOn = db.prepare("UPDATE intake_items SET version = ?, at_node = ? WHERE id = ? AND status = 'running' RETURNING *");
  const insertMade = db.prepare('INSERT OR IGNORE INTO intake_made (ref, kind, flow_id, item_id, at) VALUES (?, ?, (SELECT flow_id FROM intake_items WHERE id = ?), ?, ?)');
  const selectMade = db.prepare('SELECT * FROM intake_made WHERE item_id = ? ORDER BY at, rowid');
  // A session the flow started as a huddle is that huddle, whatever messages the flow sent it after.
  const selectOrigin = db.prepare("SELECT * FROM intake_made WHERE ref = ? ORDER BY kind = 'huddle' DESC, at DESC, rowid DESC LIMIT 1");
  const sweepMade = db.prepare('DELETE FROM intake_made WHERE item_id NOT IN (SELECT id FROM intake_items)');
  const zoneQueues = db.prepare("SELECT id, json_extract(data, '$.title') AS title FROM board_items WHERE kind = 'queue' AND zone_id = ?");
  const zonesByRef = db.prepare("SELECT z.id, b.name AS board FROM zones z JOIN boards b ON b.id = z.board_id WHERE z.id LIKE ? ESCAPE '\\' ORDER BY z.id");
  const zonesByName = db.prepare('SELECT z.id, b.name AS board FROM zones z JOIN boards b ON b.id = z.board_id WHERE lower(z.name) = lower(?) ORDER BY z.id');
  const agentExists = db.prepare('SELECT 1 FROM agents WHERE session_id = ?');
  const agentEnded = db.prepare('SELECT 1 FROM agents a JOIN sessions s ON s.id = a.session_id WHERE a.session_id = ? AND s.ended_at IS NOT NULL AND a.hibernated_at IS NULL');
  // An item sent to an agent its step names (`agent`) says nothing of the one the item itself names; and only a pull
  // request source's items name one the board found itself, where a webhook's fields are whatever its sender wrote.
  const messagedForItsAgent = `m.kind = 'message' AND i.outcome IS NOT 'agent' AND EXISTS (SELECT 1 FROM intake_flow_versions v, json_each(v.graph, '$.sources') s
         WHERE v.flow_id = i.flow_id AND v.version = i.version AND json_extract(s.value, '$.id') = i.source_id
           AND json_extract(s.value, '$.kind') IN ('prChangesRequested', 'prNewPush'))`;
  const startedInPlace = db.prepare(
    `SELECT m.ref FROM intake_made m JOIN intake_items i ON i.id = m.item_id JOIN agents a ON a.session_id = m.ref
     WHERE m.ref <> ?1 AND json_extract(i.fields, '$.agent.sessionId') = ?1 AND ${messagedForItsAgent}
     ORDER BY m.at DESC, m.rowid DESC LIMIT 1`,
  );
  // The oldest of each comes first: what started it, where the later ones only messaged it.
  const selectStarted = db.prepare(
    `SELECT m.*, i.version FROM intake_made m JOIN intake_items i ON i.id = m.item_id
     WHERE m.kind IN ('huddle', 'job') OR (m.ref <> json_extract(i.fields, '$.agent.sessionId') AND ${messagedForItsAgent})
     ORDER BY m.kind = 'message', m.at, m.rowid`,
  );
  const selectChat = db.prepare('SELECT a.name, a.zone_id, a.repo_root, s.harness FROM agents a JOIN sessions s ON s.id = a.session_id WHERE a.session_id = ? AND a.huddle_chat = 1');
  const agentsByRef = db.prepare("SELECT session_id FROM agents WHERE session_id LIKE ? ESCAPE '\\' LIMIT 2");
  const agentsByName = db.prepare('SELECT session_id FROM agents WHERE lower(name) = lower(?) LIMIT 2');
  // What Dedupe, Rate window and the huddle cap read of a flow's past.
  const countSameTitle = db.prepare(
    `SELECT COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND source_id = ? AND lower(title) = lower(?) AND received_at >= ?
       AND (received_at < ? OR (received_at = ? AND id < ?))`,
  );
  const markHuddleStart = db.prepare('UPDATE intake_items SET huddle_started_at = ? WHERE id = ?');
  const countHuddleStarts = db.prepare('SELECT COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND huddle_started_at >= ?');
  const countAnswered = db.prepare(
    "SELECT COUNT(*) AS n FROM intake_trail t JOIN intake_items i ON i.id = t.item_id WHERE i.flow_id = ? AND t.node_id = ? AND t.kind <> 'user' AND t.answer = ? AND t.at >= ?",
  );
  const sweepDropped = db.prepare("DELETE FROM intake_items WHERE status = 'dropped' AND ended_at < ?");
  // A routed item whose agent or job still holds a limit's slot is kept until the slot frees, as the slot goes with it.
  const sweepRouted = db.prepare(
    "DELETE FROM intake_items WHERE status = 'routed' AND ended_at < ? AND id NOT IN (SELECT item_id FROM intake_limit_slots WHERE freed_at IS NULL)",
  );
  const sweepLog = db.prepare('DELETE FROM intake_log WHERE at < ?');
  // A flow's live state: the lines its items took (a source's or limit's one line, a decider's by its answer), where
  // its items are, the steps its stuck items wait on, and a step's last few steps. The lines read only the last hour's
  // steps, by time, never every item the flow keeps; a step's last few walk back from its newest.
  const linesTaken = db.prepare(
    `SELECT t.node_id, t.answer, COUNT(DISTINCT t.item_id) AS n FROM intake_trail t INDEXED BY intake_trail_at JOIN intake_items i ON i.id = t.item_id
     WHERE i.flow_id = ? AND t.at >= ? AND (t.kind IN ('source', 'limit') OR (t.kind <> 'outcome' AND t.answer IS NOT NULL)) GROUP BY t.node_id, t.answer`,
  );
  const selectUnended = db.prepare("SELECT * FROM intake_items WHERE flow_id = ? AND status IN ('waiting', 'running') ORDER BY received_at, rowid");
  const selectHeld = db.prepare("SELECT * FROM intake_items WHERE flow_id = ? AND status = 'held' ORDER BY ended_at DESC, rowid DESC LIMIT ?");
  const countHeld = db.prepare("SELECT COUNT(*) AS n FROM intake_items WHERE flow_id = ? AND status = 'held'");
  // MIN picks the row of the longest stuck, so its reason comes with it.
  const selectStuckAt = db.prepare(
    `SELECT t.node_id, MIN(i.stuck_at) AS since, i.reason FROM intake_items i
     JOIN intake_trail t ON t.item_id = i.id AND t.seq = (SELECT MAX(seq) FROM intake_trail WHERE item_id = i.id)
     WHERE i.flow_id = ? AND i.stuck_at IS NOT NULL GROUP BY t.node_id`,
  );
  const selectLastAt = db.prepare(
    "SELECT t.node_name AS name, t.answer, t.reason, t.at FROM intake_trail t JOIN intake_items i ON i.id = t.item_id WHERE t.node_id = ? AND i.flow_id = ? AND t.kind <> 'user' ORDER BY t.at DESC, t.rowid DESC LIMIT ?",
  );

  // A held item the user let go on: running again from `at_node`, as one the daemon stopped in the middle of.
  const releaseHeld = db.prepare(
    "UPDATE intake_items SET status = 'running', version = ?, at_node = ?, outcome = NULL, reason = NULL, ended_at = NULL WHERE id = ? AND status = 'held' RETURNING *",
  );

  const flowRow = (id: string) => selectFlow.get(id) as FlowRow | undefined;
  const mustFlow = (id: string): FlowRow => {
    const row = flowRow(id);
    if (row === undefined) throw invalidParams(`there is no intake flow ${id}: it was deleted`);
    return row;
  };
  const log = (flowId: string, kind: IntakeLogKind, by: Who | null, detail: string) =>
    insertLog.run(flowId, clock.now(), kind, by === null ? null : JSON.stringify(by), detail);
  const endItem = (id: string, status: IntakeEndStatus, outcome: IntakeOutcomeKind, reason: string, back: { at: string; by: readonly IntakeHoldBack[] } | null = null): IntakeItemSummary | undefined => {
    const row = endItemRow.get(status, outcome, reason, back?.at ?? null, back?.by.join(',') ?? null, clock.now(), id) as ItemRow | undefined;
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
    if (board.kind !== 'flow') throw invalidParams(`${board.name} is a board of zones, which holds no flows: ${flowBoardsToName(flowBoards())}`);
    return { id: board.id, name: board.name };
  };
  const whoName = (who: Who) => (who.kind === 'user' ? 'you' : who.name);
  /**
   * The queue `named` names in zone `zoneId`, by its id, its ref (`item:` and the id's start) or a title only one of
   * the zone's queues has; else how many have that title.
   */
  const queueIn = (zoneId: string, named: string): { id: string; title: string } | number => {
    const queues = (zoneQueues.all(zoneId) as { id: string; title: unknown }[]).map((row) => ({ id: row.id, title: typeof row.title === 'string' ? row.title : '' }));
    const byId = queues.find((queue) => queue.id === named);
    if (byId !== undefined) return byId;
    const want = named.trim().toLowerCase();
    const ref = /^item:([0-9a-z-]+)$/.exec(want);
    const byRef = ref === null ? [] : queues.filter((queue) => queue.id.startsWith(ref[1]!));
    const byTitle = byRef.length > 0 ? byRef : queues.filter((queue) => queue.title.trim().toLowerCase() === want);
    return byTitle.length === 1 ? byTitle[0]! : byTitle.length;
  };
  /** What an SQL LIKE matches for a ref's id `start`. */
  const startingWith = (start: string) => `${start.replace(/[\\%_]/g, '\\$&')}%`;
  /**
   * The id of the zone `named` names: its id, its ref (`zone:` and the id's start) or a name only it has. Refused, for
   * step `what`, when none or several are called that.
   */
  const zoneNamed = (what: string, named: string): string => {
    if (zoneExists.get(named) !== undefined) return named;
    const ref = /^zone:([0-9a-z-]+)$/i.exec(named.trim());
    const rows = (ref === null ? zonesByName.all(named.trim()) : zonesByRef.all(startingWith(ref[1]!))) as { id: string; board: string }[];
    if (rows.length === 1) return rows[0]!.id;
    if (rows.length === 0) throw invalidParams(`${what} lands in a zone that is gone: pick another, by its id, its ref (zone:…) or a name only it has`);
    throw invalidParams(`${what} names the zone ${named}, which ${rows.length} zones are called: name one by its ref, ${rows.map((row) => `zone:${row.id} (on ${row.board})`).join(' or ')}`);
  };
  /** The session of the agent `named` names: its session id, its ref (`agent:` and the id's start) or a name only it has. */
  const agentSession = (named: string): string | undefined => {
    if (agentExists.get(named) !== undefined) return named;
    const ref = /^agent:([0-9a-z-]+)$/i.exec(named.trim());
    const rows = (ref === null ? agentsByName.all(named.trim()) : agentsByRef.all(startingWith(ref[1]!))) as { session_id: string }[];
    return rows.length === 1 ? rows[0]!.session_id : undefined;
  };
  /**
   * Refuses a graph with an outcome that names a zone, a queue or an agent that is not there, naming the step; else the
   * graph to keep, each zone named by its id and each agent by its session. One that names none is left for the user to
   * pick: an item that reaches it is stuck until they do.
   */
  const checkDestinations = (graph: IntakeGraph): IntakeGraph => {
    const nodes = graph.nodes.map((node) => {
      if (node.kind !== 'outcome') return node;
      const what = `${node.name} (step ${node.id})`;
      const named = (key: string) => {
        const value = node.config[key];
        return typeof value === 'string' && value.trim() !== '' ? value : undefined;
      };
      const zone = node.outcome === 'huddle' || node.outcome === 'queue' ? named('zoneId') : undefined;
      const zoneId = zone === undefined ? undefined : zoneNamed(what, zone);
      const queue = node.outcome === 'queue' ? named('queue') : undefined;
      if (queue !== undefined && zoneId === undefined) throw invalidParams(`${what} names the queue ${queue} but no zone: give the zone it is in too (zoneId)`);
      const found = queue === undefined || zoneId === undefined ? undefined : queueIn(zoneId, queue);
      if (found === 0) throw invalidParams(`${what} names the queue ${queue}, which its zone has none of: pick another, or make it in that zone first`);
      if (typeof found === 'number') throw invalidParams(`${what} names the queue ${queue}, which ${found} of its zone's queues are called: name it by its id`);
      const agentId = node.outcome === 'agent' ? named('agentId') : undefined;
      const session = agentId === undefined ? undefined : agentSession(agentId);
      if (agentId !== undefined && session === undefined) throw invalidParams(`${what} sends to an agent that is gone: pick another, by its ref (agent:…) or a name only it has`);
      const ids = {
        ...(zoneId === undefined ? {} : { zoneId }),
        // A title stays as it was written, as a queue made again under it is found; a ref is only for saying it.
        ...(found === undefined || !/^item:/i.test(queue!.trim()) ? {} : { queue: found.id }),
        ...(session === undefined ? {} : { agentId: session }),
      };
      return Object.entries(ids).every(([key, id]) => node.config[key] === id) ? node : { ...node, config: { ...node.config, ...ids } };
    });
    return { ...graph, nodes };
  };

  const store = {
    flow: (id: string): IntakeFlow | undefined => {
      const row = flowRow(id);
      return row === undefined ? undefined : flowOf(row);
    },
    mustFlow: (id: string): IntakeFlow => flowOf(mustFlow(id)),
    mustFlowBoard,
    /** Flow board `boardId`'s loose steps: none until it is given some. */
    loose(boardId: string): IntakeLoose {
      mustFlowBoard(boardId);
      const row = selectLoose.get(boardId) as { graph: string; places: string } | undefined;
      if (row === undefined) return { boardId, graph: { sources: [], nodes: [] }, places: {} };
      return { boardId, graph: JSON.parse(row.graph) as IntakeGraph, places: JSON.parse(row.places) as Record<string, IntakePlace> };
    },
    /** Sets flow board `boardId`'s loose steps and their places, checked already: neither is a version, so nothing is logged. */
    setLoose(boardId: string, graph: IntakeGraph, places: Record<string, IntakePlace>): IntakeLoose {
      mustFlowBoard(boardId);
      upsertLoose.run(boardId, JSON.stringify(graph), JSON.stringify(places));
      return { boardId, graph, places };
    },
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
    flowBoards,
    /** Whether zone `zoneId` is still there, for an outcome that lands in it. */
    zoneExists: (zoneId: string): boolean => zoneExists.get(zoneId) !== undefined,
    /** Whether the agent of session `sessionId` is still there, for an outcome that sends to it. */
    agentExists: (sessionId: string): boolean => agentExists.get(sessionId) !== undefined,
    /** Whether that agent's session has ended and it is not merely paused, so no message wakes it. */
    agentEnded: (sessionId: string): boolean => agentEnded.get(sessionId) !== undefined,
    /** The agent still there that a message item last started in place of agent `sessionId`, since removed. */
    startedInPlaceOf: (sessionId: string): string | undefined => (startedInPlace.get(sessionId) as { ref: string } | undefined)?.ref,
    /** Where a new agent in the huddle of chat `sessionId` starts: the chat's zone, repo and harness; undefined once it is gone. */
    huddleOf: (sessionId: string): IntakeHuddlePlace | undefined => {
      const row = selectChat.get(sessionId) as { name: string; zone_id: string | null; repo_root: string; harness: Harness } | undefined;
      return row === undefined ? undefined : { name: row.name, zoneId: row.zone_id, repo: row.repo_root, harness: row.harness };
    },
    queueIn,
    checkDestinations,
    /** Where zone `zoneId`'s flows went: the flow board of the oldest flow with a step that lands in it; undefined for none. */
    movedTo: (zoneId: string): FlowBoardName | undefined => {
      const board = boardLandingIn.get(zoneId) as FlowBoardName | undefined;
      return board === undefined || boardHidden(board.id) ? undefined : board;
    },

    /** Makes a flow on flow board `boardId`: live, or a draft that runs nothing until it is kept (`draft`). */
    create(boardId: string, name: string, graph: IntakeGraph, by: Who, draft?: IntakeDraftInput): IntakeFlow {
      mustFlowBoard(boardId);
      if (draft !== undefined && (boardDraftCount.get(boardId) as { n: number }).n >= MAX_INTAKE_DRAFTS_PER_BOARD) {
        throw invalidParams(`the flow board has ${MAX_INTAKE_DRAFTS_PER_BOARD} drafts waiting already: change one of them, or ask the user to keep or discard some`);
      }
      if (draft === undefined) roomForOneMore(boardId);
      graph = checkDestinations(graph);
      const id = `intake:${randomUUID()}`;
      const now = clock.now();
      transaction(db, () => {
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
    keep(id: string, by: Who): IntakeFlow {
      const current = mustFlow(id);
      if (current.draft_created_at === null) throw invalidParams(`intake flow ${id} is live already: it is no draft`);
      roomForOneMore(current.board_id);
      transaction(db, () => {
        deleteDraft.run(id);
        log(id, 'kept', by, `${whoName(by)} kept the draft: it is live`);
      });
      return flowOf(mustFlow(id));
    },

    /**
     * Saves `graph` as the next version of flow `id`, if its latest is still `baseVersion`; with `assumptions`, a
     * draft's are replaced too.
     */
    save(id: string, baseVersion: number, name: string, graph: IntakeGraph, by: Who, assumptions?: Assumption[]): IntakeFlow {
      return store.saveReleasing(id, baseVersion, name, graph, by, assumptions).flow;
    },
    /** Saves as `save` does, with the stuck items the save sent on, for the app to hear of. */
    saveReleasing(
      id: string,
      baseVersion: number,
      name: string,
      graph: IntakeGraph,
      by: Who,
      assumptions?: Assumption[],
    ): { flow: IntakeFlow; released: IntakeItemSummary[] } {
      const current = mustFlow(id);
      if (current.version !== baseVersion) {
        throw invalidParams(`intake flow ${id} is at version ${current.version}, not ${baseVersion}: read it again and make the change there`, 'conflict');
      }
      graph = checkDestinations(graph);
      const version = baseVersion + 1;
      const now = clock.now();
      let released: ItemRow[] = [];
      transaction(db, () => {
        insertVersion.run(id, version, JSON.stringify(graph), now, JSON.stringify(by));
        bumpFlow.run(name, version, now, id, baseVersion);
        // Its stuck items go on from where they wait, on this version: wake the flow to run them.
        released = releaseStuck.all(version, id) as unknown as ItemRow[];
        // A step the save takes out keeps no place: the app would echo it back with the next move.
        setLook.run(current.color, JSON.stringify(placesIn(JSON.parse(current.places) as Record<string, IntakePlace>, graph)), id);
        pruneVersions.run(id, version - MAX_VERSIONS, id);
        if (assumptions !== undefined) setAssumptions.run(JSON.stringify(assumptions), id);
        log(id, 'saved', by, `${whoName(by)} saved version ${version}`);
      });
      return { flow: flowOf(mustFlow(id)), released: released.map(summaryOf) };
    },

    setPaused(id: string, paused: boolean, by: Who): IntakeFlow {
      const current = mustFlow(id);
      if ((current.paused === 1) === paused) return flowOf(current);
      transaction(db, () => {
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
        by: row.by === null ? null : (JSON.parse(row.by) as Who),
        detail: row.detail,
      })),

    /** Adds an item to wait its turn, with `firstStep` (its source's) in its trail: both or neither. */
    addItem(flowId: string, sourceId: string, input: IntakeItemInput, firstStep?: IntakeStepInput): IntakeItemSummary {
      return transaction(db, () => {
        const row = insertItem.get(`intake-item:${randomUUID()}`, flowId, sourceId, input.title, input.body, input.from, input.link, JSON.stringify(input.fields), clock.now()) as unknown as ItemRow;
        if (firstStep !== undefined) addStep(row.id, firstStep);
        return summaryOf(row);
      });
    },
    item(id: string): IntakeItem | undefined {
      const row = selectItem.get(id) as ItemRow | undefined;
      return row === undefined ? undefined : itemOf(row);
    },
    /**
     * The item the flow runs next: one it was in the middle of; else the longest waiting at a limit that `goesOn` lets
     * go on; else its oldest waiting. Any that `startsNow` refuses is passed over.
     */
    next(flowId: string, goesOn: (place: IntakeItemPlace) => boolean = () => true, startsNow: (place: IntakeItemPlace) => boolean = () => true): IntakeItemPlace | undefined {
      const interrupted = (selectInterrupted.all(flowId) as unknown as ItemRow[]).map(place).find(startsNow);
      if (interrupted !== undefined) return interrupted;
      const atLimit = (selectAtLimits.all(flowId) as unknown as ItemRow[]).map(place).find((each) => goesOn(each) && startsNow(each));
      if (atLimit !== undefined) return atLimit;
      // Those waiting their turn all run on the flow's current version, so what holds the oldest holds them all.
      const waiting = selectOldestWaiting.get(flowId) as ItemRow | undefined;
      return waiting === undefined || !startsNow(place(waiting)) ? undefined : place(waiting);
    },
    /** The oldest item still to run, waiting its turn or at a limit, but `except`: the one the flow is running now. */
    oldestToRun(flowId: string, except: string | null = null): IntakeItemSummary | undefined {
      const row = selectOldestToRun.get(flowId, except) as ItemRow | undefined;
      return row === undefined ? undefined : summaryOf(row);
    },
    /** How many of the flow's items are still to run: waiting their turn, or at a limit. */
    waitingCount: (flowId: string): number => (waitingCount.get(flowId) as { n: number }).n,
    flowsWithWork: (): string[] => (flowsWithWork.all() as { flow_id: string }[]).map((row) => row.flow_id),
    startItem: (id: string, version: number, atNode: string): IntakeItemSummary => summaryOf(startItem.get(version, atNode, id) as unknown as ItemRow),
    endItem,
    addStep,
    /** Writes a step to the trail and moves the item on to `to` (null: it stays), both or neither. */
    recordStep(itemId: string, step: IntakeStepInput, to: string | null): void {
      transaction(db, () => {
        addStep(itemId, step);
        if (to !== null) moveItem.run(to, itemId);
      });
    },
    /**
     * Writes the step that found the item's destination gone, and leaves the item stuck at `from`, the step that sent
     * it there, with its outcome and why: it runs again once the flow is saved. All or none. A save since the item
     * started has already sent the stuck on, so it goes on at once, from `from` on the newest version.
     */
    stickWithStep(itemId: string, step: IntakeStepInput, from: string, outcome: IntakeOutcomeKind, reason: string): IntakeItemSummary | undefined {
      return transaction(db, () => {
        addStep(itemId, step);
        // It routed nothing, so the slots it took on its way free at once, counting in no hour or day.
        freeItemSlots.run(clock.now(), 0, itemId);
        const newer = savedSince.get(itemId) as { version: number } | undefined;
        const row = (newer === undefined ? stickItem.get(clock.now(), from, outcome, reason, itemId) : moveOn.get(newer.version, from, itemId)) as ItemRow | undefined;
        return row === undefined ? undefined : summaryOf(row);
      });
    },
    /** What the user let running item `itemId` past at step `nodeId`, which held it back. */
    letPast(itemId: string, nodeId: string): readonly IntakeHoldBack[] {
      const row = selectItem.get(itemId) as ItemRow | undefined;
      return row?.held_back_at === nodeId ? heldBackBy(row) : [];
    },
    /** Which way held item `item` goes when the user lets it, on `flow` as it stands. */
    wayOf: (flow: Pick<IntakeFlow, 'graph' | 'version'>, item: Pick<IntakeItem, 'id' | 'sourceId'>): IntakeHeldWay => heldWay(flow.graph, flow.version, store.steps(item.id), item.sourceId),
    /**
     * Lets a held item go on the way `way` says, on its flow's newest version, with the user's step in its trail:
     * running again, for the engine to take up. Undefined when it is not held.
     */
    letOn(itemId: string, flow: Pick<IntakeFlow, 'graph'>, way: Exclude<IntakeHeldWay, { does: 'done' }>): IntakeItemSummary | undefined {
      const nameOf = (id: string) => [...flow.graph.sources, ...flow.graph.nodes].find((each) => each.id === id)?.name ?? id;
      const answer = way.does === 'on' ? way.answer : null;
      const reason = way.does === 'on' ? `you let it through, on to ${nameOf(way.to)}` : `you let it go on again from ${nameOf(way.from)}`;
      return transaction(db, () => {
        const row = releaseHeld.get(way.version, way.from, itemId) as ItemRow | undefined;
        if (row === undefined) return undefined;
        addStep(itemId, { nodeId: way.from, name: nameOf(way.from), kind: 'user', answer, reason, at: clock.now(), ms: 0, cost: null });
        return summaryOf(row);
      });
    },
    /** Ends a held or stuck item as the user said, at no step of its flow. */
    endHeld(itemId: string, status: 'routed' | 'dropped', reason: string): IntakeItemSummary {
      const outcome = status === 'routed' ? 'hold' : 'drop';
      const step: IntakeStepInput = { nodeId: '', name: status === 'routed' ? 'Done by you' : 'Dropped by you', kind: 'outcome', answer: outcome, reason, at: clock.now(), ms: 0, cost: null };
      return store.endWithStep(itemId, step, status, outcome, reason)!;
    },
    /** Notes that item `itemId`'s outcome made `ref`: a huddle's or an agent's session, or a job. */
    noteMade(itemId: string, kind: IntakeMadeKind, ref: string): void {
      insertMade.run(ref, kind, itemId, itemId, clock.now());
    },
    made: (itemId: string): IntakeMade[] => (selectMade.all(itemId) as unknown as MadeRow[]).map(madeOf),
    /** The flow and item that last made `ref`, while the flow is there. */
    origin(ref: string): IntakeMade | null {
      const row = selectOrigin.get(ref) as MadeRow | undefined;
      return row === undefined ? null : madeOf(row);
    },
    /** What flows started, each once: never an agent one only messaged. */
    origins(): IntakeOrigin[] {
      const started = new Map<string, IntakeOrigin>();
      for (const row of selectStarted.all() as unknown as (MadeRow & { version: number | null })[]) {
        if (!started.has(row.ref)) started.set(row.ref, { ...madeOf(row), version: row.version });
      }
      return [...started.values()];
    },
    /**
     * Writes the step the item ended on and ends it there, with its limits' slots: held now through the agent or job
     * `through` names, or else freed, counting in their hours and days only if `counts`. `heldBack` says what at
     * the step held it back, for the user to let it past, on top of what they already did there. All or none.
     */
    endWithStep(
      itemId: string,
      step: IntakeStepInput,
      status: IntakeEndStatus,
      outcome: IntakeOutcomeKind,
      reason: string,
      through: { agent?: string | null; job?: string | null; counts?: boolean; heldBack?: IntakeHoldBack } = {},
    ): IntakeItemSummary | undefined {
      return transaction(db, () => {
        addStep(itemId, step);
        const agent = through.agent ?? null;
        const job = through.job ?? null;
        if (agent !== null || job !== null) bindSlots.run(agent, job, itemId);
        else freeItemSlots.run(clock.now(), through.counts === true ? 1 : 0, itemId);
        const back = through.heldBack === undefined ? null : { at: step.nodeId, by: [...store.letPast(itemId, step.nodeId), through.heldBack] };
        return endItem(itemId, status, outcome, reason, back);
      });
    },
    /** Parks a running item at the limit it is at, waiting for a slot: since now, or since it first began to wait there. */
    waitAtLimit: (itemId: string): IntakeItemSummary | undefined => {
      const row = parkItem.get(clock.now(), itemId) as ItemRow | undefined;
      return row === undefined ? undefined : summaryOf(row);
    },
    /** Lets an item through limit `node`: it takes a slot, the step goes in its trail, and it moves on, all or none. */
    passLimit(itemId: string, flowId: string, node: IntakeLimitNode, step: IntakeStepInput): void {
      transaction(db, () => {
        takeSlot.run(itemId, flowId, node.id, node.config.freesWhen ?? 'finished', clock.now());
        addStep(itemId, step);
        passItem.run(node.next, itemId);
      });
    },
    /** How many of limit `nodeId`'s slots are held now. */
    slotsHeld: (flowId: string, nodeId: string): number => (slotsHeld.get(flowId, nodeId) as { n: number }).n,
    /** How many items limit `nodeId` let through after `since`, that went on to start something. */
    slotsTaken: (flowId: string, nodeId: string, since: number): number => (slotsTaken.get(flowId, nodeId, since) as { n: number }).n,
    /** When the `n`th (from 0) of those was let through. */
    nthTaken: (flowId: string, nodeId: string, since: number, n: number): number | undefined => (nthTaken.get(flowId, nodeId, since, n) as { taken_at: number } | undefined)?.taken_at,
    /**
     * Frees the slots agent `sessionId` holds that `event` frees, each once, and returns the flows they were in. Its
     * huddle closing (`gone`) frees every slot of its own as well, as no other event can come now; a queue job's slot
     * frees on its own job's events, as its job goes back to its queue for another to take. A messaged agent's frees as
     * the turn that took its message ends, unless it waits for the huddle to close.
     */
    freeAgent(sessionId: string, event: IntakeLimitFrees, gone = false): string[] {
      // No transaction of its own: it may run inside a caller's, and each statement stands alone.
      const rows = freeAgentSlots.all(clock.now(), sessionId, event, gone ? 1 : 0, event === 'finished' ? 0 : 1) as { flow_id: string }[];
      if (gone) unbindTaker.run(sessionId);
      if (event === 'turnEnded') rows.push(...(freeMessagedSlots.all(clock.now(), sessionId) as { flow_id: string }[]));
      return [...new Set(rows.map((row) => row.flow_id))];
    },
    /**
     * Frees the slots agent `sessionId` was messaged through that no turn's end will free: with no turn of its own under
     * way or to carry on (`stopped`), each whose message no longer waits to be typed; else each whose message was handed back. Returns
     * the flows they were in.
     */
    freeMessaged(sessionId: string, stopped: boolean): string[] {
      const rows = (stopped ? freeStoppedSlots : freeHandedBackSlots).all(clock.now(), sessionId) as { flow_id: string }[];
      return [...new Set(rows.map((row) => row.flow_id))];
    },
    /**
     * A queue job a slot is held through changed: taken by `taker` (bound, so its huddle closing or turn ending frees the
     * slot), dropped back (`taker` null), done, or removed. Returns the flows whose slots it freed.
     */
    jobChanged(jobId: string, change: { taker: string | null; done: boolean; removed: boolean }): string[] {
      // One statement, run inside the queue's own transaction. Done, its taker keeps the slots that free as its huddle
      // closes or its turn ends.
      if (!change.done && !change.removed) {
        bindJobTaker.run(change.taker, jobId);
        return [];
      }
      const rows = freeJobSlots.all(clock.now(), jobId, change.removed ? 1 : 0, 'finished') as { flow_id: string }[];
      return [...new Set(rows.map((row) => row.flow_id))];
    },
    /**
     * Frees the slots no event will free now: those of queue jobs that are gone (their queue card deleted, and its jobs
     * with it), of agents that are gone (removed before the slot was bound to them, or while the daemon was down), and of
     * messaged agents whose turn on the message went with the daemon before, unless cut off, to be carried on. For the daemon's start, before any turn.
     */
    freeLost(): void {
      freeLostJobSlots.run(clock.now());
      freeLostAgentSlots.run(clock.now());
      freeLostMessagedSlots.run(clock.now());
    },
    /** Each limit of `graph` as it stands in flow `flowId`: its slots held, the items waiting for one, and its last hour and day. */
    limits(flowId: string, graph: IntakeGraph): IntakeLimitState[] {
      const now = clock.now();
      return graph.nodes.flatMap((node) => {
        if (node.kind !== 'limit') return [];
        const slots = selectSlots.all(flowId, node.id) as { item_id: string; agent: string | null; job: string | null; taken_at: number; title: string; cut_off: string | null; live: number }[];
        const waiting = selectWaitingAt.all(flowId, node.id) as { id: string; title: string; waiting_since: number }[];
        return [
          {
            nodeId: node.id,
            name: node.name,
            config: node.config,
            slots: slots.map((row) => ({ itemId: row.item_id, title: row.title, agent: row.agent, job: row.job, since: iso(row.taken_at), cutOff: row.cut_off === null ? null : cutOffWhy(row.cut_off, row.live === 1) })),
            waiting: waiting.map((row) => ({ itemId: row.id, title: row.title, since: iso(row.waiting_since) })),
            lastHour: (slotsTaken.get(flowId, node.id, now - HOUR_MS) as { n: number }).n,
            lastDay: (slotsTaken.get(flowId, node.id, now - DAY_MS) as { n: number }).n,
          },
        ];
      });
    },
    sameTitle: (flowId: string, sourceId: string, title: string, since: number, before: { receivedAt: number; id: string }): number =>
      (countSameTitle.get(flowId, sourceId, title, since, before.receivedAt, before.receivedAt, before.id) as { n: number }).n,
    answered: (flowId: string, nodeId: string, answer: string, since: number): number => (countAnswered.get(flowId, nodeId, answer, since) as { n: number }).n,
    /** Notes that `itemId`'s huddle, which no limit's hour or day counted, began to start at `at`: counted whatever follows. */
    huddleStarting(itemId: string, at: number): void {
      markHuddleStart.run(at, itemId);
    },
    /** How many of `flowId`'s items no limit counted began to start a huddle from `since` on, however they ended. */
    huddlesStarted: (flowId: string, since: number): number => (countHuddleStarts.get(flowId, since) as { n: number }).n,
    steps: (itemId: string): IntakeTrailStep[] => (selectSteps.all(itemId) as unknown as StepRow[]).map(stepOf),
    /** Step `nodeId`'s last `limit` answers in flow `flowId`, newest first, each with its item's title. */
    answers: (flowId: string, nodeId: string, limit: number): IntakeStepAnswer[] =>
      (selectAnswers.all(flowId, nodeId, limit) as unknown as (StepRow & { item_id: string; title: string })[]).map((row) => ({ itemId: row.item_id, title: row.title, ...stepOf(row) })),
    items(flowId: string, filter: { status?: IntakeItemStatus; before?: number; limit: number }): IntakeItemSummary[] {
      const where = ['flow_id = ?'];
      const args: (string | number)[] = [flowId];
      if (filter.status === 'stuck') where.push("status = 'running' AND stuck_at IS NOT NULL");
      else if (filter.status !== undefined) {
        where.push('status = ?');
        args.push(filter.status);
        if (filter.status === 'running') where.push('stuck_at IS NULL');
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
        stuck: (countStuck.get(flowId) as { n: number }).n,
      };
      for (const { status, n } of countEnded.all(flowId, since) as { status: 'routed' | 'held' | 'dropped'; n: number }[]) result[status] = n;
      return result;
    },
    /**
     * How many items took each line out of a source or step from `since` on, by `from` and answer (null for a source's
     * or a limit's): an item asked again at a step, as one stuck is once its flow is saved, counts once.
     */
    linesTaken: (flowId: string, since: number): { from: string; answer: string | null; n: number }[] =>
      (linesTaken.all(flowId, since) as { node_id: string; answer: string | null; n: number }[]).map((row) => ({ from: row.node_id, answer: row.answer, n: row.n })),
    /**
     * The flow's items still under way, oldest first, then its held ones, newest first: each with the step it is at,
     * since when it waits at a limit or is stuck, and when it ended.
     */
    liveItems(flowId: string): { item: IntakeItemSummary; atNode: string | null; stuckAt: number | null }[] {
      const rows = [...(selectUnended.all(flowId) as unknown as ItemRow[]), ...(selectHeld.all(flowId, MAX_INTAKE_LIVE_HELD) as unknown as ItemRow[])];
      return rows.map((row) => ({ item: summaryOf(row), atNode: row.at_node, stuckAt: row.stuck_at }));
    },
    /** How many of the flow's items are held. */
    heldCount: (flowId: string): number => (countHeld.get(flowId) as { n: number }).n,
    /** The steps whose destination is gone, each with why and since when its longest stuck item has waited. */
    stuckOutcomes: (flowId: string): { nodeId: string; reason: string; since: number }[] =>
      (selectStuckAt.all(flowId) as { node_id: string; since: number; reason: string | null }[]).map((row) => ({ nodeId: row.node_id, reason: row.reason ?? '', since: row.since })),
    /** The last `n` steps items of the flow took at `nodeId`, newest first, each with the step's name as it took it. */
    lastSteps: (flowId: string, nodeId: string, n: number): { name: string; answer: string | null; reason: string; at: number }[] =>
      selectLastAt.all(nodeId, flowId, n) as { name: string; answer: string | null; reason: string; at: number }[],
    /** Lets go of what is kept no longer: drops after 7 days, routed items and log lines after 30. */
    sweep() {
      const now = clock.now();
      sweepDropped.run(now - INTAKE_DROPPED_KEEP_MS);
      sweepRouted.run(now - INTAKE_LOG_KEEP_MS);
      sweepLog.run(now - INTAKE_LOG_KEEP_MS);
      sweepMade.run();
    },
  };
  return store;
}

export type IntakeStore = ReturnType<typeof createIntakeStore>;

/** What the handlers ask of the engine: to run a flow's items, or to stop running them. */
export interface IntakeRunner {
  /** Runs the flow's waiting items, if it is not paused and not running them already. */
  wake(flowId: string): void;
  /** Stops running the flow's items: it was deleted. */
  forget(flowId: string): void;
  /** Lets an item waiting at a limit through it once, full or not, and runs the flow: the user sent it on. */
  sendOn(flowId: string, itemId: string): void;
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

interface FlowBoardName {
  id: string;
  name: string;
}

/** What a refusal tells its caller to do about the board: which flow boards to name, or that an agent's draft makes the first. */
function flowBoardsToName(boards: readonly FlowBoardName[]): string {
  if (boards.length === 0) return 'there is no flow board yet, so name no board or zone: an agent’s draft makes one';
  return `name the board (boardId), one of ${boards.map((each) => `${each.name} (${each.id})`).join(', ')}`;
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
  throw invalidParams(`intake flows are on flow boards now, not zones: ${flowBoardsToName(boards)}`);
}

/** The flow board `boardId` names, else the only one, or undefined with none yet: refused for a zone, and with several to pick from. */
export function flowBoardParam(store: Pick<IntakeStore, 'movedTo' | 'flowBoards' | 'mustFlowBoard'>, fields: Record<string, unknown>): string | undefined {
  refuseZone(store, fields);
  const boardId = optionalStringParam(fields, 'boardId');
  if (boardId !== undefined) return store.mustFlowBoard(boardId).id;
  const boards = store.flowBoards();
  if (boards.length <= 1) return boards[0]?.id;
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
  const mustBeItem = (itemId: string) => {
    const item = store.item(itemId);
    if (item === undefined) throw invalidParams(`there is no intake item ${itemId}: it was let go, or its flow deleted`);
    return item;
  };
  /** The held item a press names, its flow and its way, refused when it isn't as the user saw it: gone on, held again, or its flow saved. */
  const pressed = (params: unknown) => {
    const fields = paramsObject(params);
    const item = mustBeItem(stringParam(fields, 'itemId'));
    const heldAt = stringParam(fields, 'heldAt');
    const version = optionalCountParam(fields, 'version');
    if (version === undefined) throw invalidParams('version must be the flow version the item was shown on');
    if (item.status !== 'held') throw invalidParams(`${item.title} is not waiting for your approval: it has gone on already`);
    if (item.endedAt !== heldAt) throw invalidParams(`${item.title} went on and was held again since: read why before you let it go on`);
    const flow = store.mustFlow(item.flowId);
    if (flow.version !== version) throw invalidParams(`${flow.name} was changed since: check where ${item.title} goes now, and press again`);
    return { item, flow, way: store.wayOf(flow, item) };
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
      const flow = version === undefined ? store.mustFlow(id) : store.flowAt(id, version);
      return { ...flow, limits: store.limits(flow.id, flow.graph) };
    },
    'intake.save': (params) => {
      const fields = paramsObject(params);
      refuseZone(store, fields);
      const name = graphName(fields.name, 'the flow');
      const graph = parseIntakeGraph(fields.graph);
      const id = optionalStringParam(fields, 'id');
      // A new flow checks every item for instruction-like text first; the user may take the check out after.
      if (id === undefined) return updated(store.create(stringParam(fields, 'boardId'), name, stampScripts(parseIntakeGraph(withHuddleLimits(withInstructionCheck(graph))), null, USER, true), USER));
      const baseVersion = optionalCountParam(fields, 'baseVersion');
      if (baseVersion === undefined) throw invalidParams('baseVersion must be the version the change was made to');
      // A script the user changes is theirs, and kept as they saved it.
      const { flow, released } = store.saveReleasing(id, baseVersion, name, stampScripts(graph, store.mustFlow(id).graph, USER, true), USER);
      // Its stuck items go on now, not when the next item comes in.
      for (const item of released) broadcast({ type: 'intake.item', item });
      runner.wake(flow.id);
      return updated(flow);
    },
    'intake.arrange': (params) => {
      const fields = paramsObject(params);
      const flow = store.mustFlow(stringParam(fields, 'id'));
      const color = fields.color;
      if (color !== undefined && color !== null && (typeof color !== 'string' || !COLOR.test(color))) throw invalidParams('color must be #rrggbb, or null');
      const places = fields.places === undefined ? undefined : placesParam(fields.places, flow.graph);
      return updated(store.arrange(flow.id, { color: color as string | null | undefined, places }));
    },
    'intake.loose': (params) => store.loose(stringParam(paramsObject(params), 'boardId')),
    'intake.setLoose': (params) => {
      const fields = paramsObject(params);
      const graph = parseLooseGraph(fields.graph);
      const loose = store.setLoose(stringParam(fields, 'boardId'), graph, placesParam(fields.places ?? {}, graph));
      broadcast({ type: 'intake.loose', loose });
      return loose;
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
      const status = fields.status === undefined ? undefined : oneOfList(fields.status, INTAKE_ITEM_STATUSES, 'status');
      const before = optionalStringParam(fields, 'before');
      const beforeMs = before === undefined ? undefined : Date.parse(before);
      if (beforeMs !== undefined && Number.isNaN(beforeMs)) throw invalidParams('before must be a time, as an item gives it');
      return { items: store.items(flowId, { status, before: beforeMs, limit: limitParam(fields) }) };
    },
    'intake.trail': (params) => {
      const itemId = stringParam(paramsObject(params), 'itemId');
      const item = mustBeItem(itemId);
      return { item, steps: store.steps(itemId), made: store.made(itemId) };
    },
    'intake.origin': (params) => store.origin(stringParam(paramsObject(params), 'ref')),
    'intake.origins': () => ({ origins: store.origins() }),
    'intake.counts': (params) => store.counts(store.mustFlow(stringParam(paramsObject(params), 'flowId')).id),
    'intake.log': (params) => {
      const fields = paramsObject(params);
      return { lines: store.logLines(store.mustFlow(stringParam(fields, 'flowId')).id, limitParam(fields)) };
    },
    'intake.answers': (params) => {
      const fields = paramsObject(params);
      return { answers: store.answers(store.mustFlow(stringParam(fields, 'flowId')).id, stringParam(fields, 'nodeId'), limitParam(fields)) };
    },
    'intake.sendNow': (params) => {
      const item = mustBeItem(stringParam(paramsObject(params), 'itemId'));
      if (item.status !== 'running' || item.waitingAt === null) throw invalidParams(`${item.title} is not waiting at a limit: it has gone on already, or never reached one`);
      const flow = store.mustFlow(item.flowId);
      if (flow.paused) throw invalidParams(`${flow.name} is paused: resume it to send an item on`);
      runner.sendOn(flow.id, item.id);
      return null;
    },
    'intake.ok': (params) => {
      const { item, flow, way } = pressed(params);
      if (way.does === 'done') throw invalidParams(`${item.title} has no one way on in ${flow.name}: mark it done, or drop it`);
      if (flow.paused) throw invalidParams(`${flow.name} is paused: resume it to let an item go on`);
      const after = store.letOn(item.id, flow, way)!;
      broadcast({ type: 'intake.item', item: after });
      runner.wake(flow.id);
      return after;
    },
    'intake.done': (params) => {
      const { item, way } = pressed(params);
      if (way.does !== 'done') throw invalidParams(`${item.title} has a way on: give it your approval, or drop it`);
      const after = store.endHeld(item.id, 'routed', 'you marked it done');
      broadcast({ type: 'intake.item', item: after });
      return after;
    },
    'intake.drop': (params) => {
      const item = mustBeItem(stringParam(paramsObject(params), 'itemId'));
      if (item.status !== 'held' && item.status !== 'stuck') throw invalidParams(`${item.title} is not held: it has gone on already`);
      const after = store.endHeld(item.id, 'dropped', 'you dropped it');
      broadcast({ type: 'intake.item', item: after });
      return after;
    },
  };
}
