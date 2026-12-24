// What a step's sheet changes in its flow's graph: a limit's caps and what frees a slot, a rule's tests, a router's
// field, rows and where each goes, a quick agent's question, model and caps. Pure, so the rules are unit-tested; the
// sheet saves each change as a new version of its flow, through the board's edit path.
import { QUICK_AGENT_DEFAULTS, type IntakeGraph, type IntakeLimitConfig, type IntakeNode } from '@agent-board/daemon/protocol';
import { freshId, joinSteps, removeLine } from '../flow-board-edit';

/** The ways a rule tests a field, in the order the sheet lists them. */
export const RULE_TESTS = ['is', 'isAnyOf', 'has', 'hasAnyOf', 'matches', 'endsWith', 'exists'] as const;
export type RuleTest = (typeof RULE_TESTS)[number];

/** One test of one field, as a rule's config holds it. */
export interface FieldTest {
  field: string;
  test: RuleTest;
  value?: string | string[];
  not?: boolean;
}

/** One answer of a rule: the tests that give it, joined by all or any. */
export interface RuleGroup {
  answer: string;
  join: 'all' | 'any';
  tests: FieldTest[];
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isTest = (value: unknown): value is FieldTest => isObject(value) && typeof value.field === 'string' && RULE_TESTS.includes(value.test as RuleTest);
export const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * `graph` with step `id`'s config as `make` makes it. Null when the flow has no such step, it is an end (an end has its
 * own sheet), or nothing changed: no new version for that.
 */
export function changeStep(graph: IntakeGraph, id: string, make: (config: Record<string, unknown>) => Record<string, unknown> | null): IntakeGraph | null {
  const step = graph.nodes.find((node) => node.id === id);
  if (step === undefined || step.kind === 'outcome') return null;
  const config = make(step.config);
  if (config === null || sameJson(config, step.config)) return null;
  return { ...graph, nodes: graph.nodes.map((node): IntakeNode => (node.id === id ? ({ ...node, config } as IntakeNode) : node)) };
}

/** `graph` with one of decider `id`'s answers going to step `to` of the flow. Null when nothing changes, or no such step. */
export function setStepLine(graph: IntakeGraph, id: string, answer: string, to: string): IntakeGraph | null {
  const step = graph.nodes.find((node) => node.id === id);
  if (step === undefined || step.kind === 'outcome' || step.kind === 'limit' || !graph.nodes.some((node) => node.id === to) || step.next[answer] === to) return null;
  return { ...graph, nodes: graph.nodes.map((node) => (node.id === id ? { ...step, next: { ...step.next, [answer]: to } } : node)) };
}

// A limit

/** A limit's three caps, in the order its sheet shows them. */
export const LIMIT_CAPS = ['atATime', 'perHour', 'perDay'] as const;
export type LimitCap = (typeof LIMIT_CAPS)[number];

/**
 * `config` with `cap` one more or one less: up from off to one, down from one to off. Null when that would leave the
 * limit no cap at all, which would let everything through.
 */
export function stepCap(config: IntakeLimitConfig, cap: LimitCap, by: 1 | -1): IntakeLimitConfig | null {
  const now = typeof config[cap] === 'number' ? config[cap] : 0;
  if (now === 0 && by === -1) return null;
  const next = Math.max(0, now + by);
  const rest = { ...config };
  delete rest[cap];
  const stepped: IntakeLimitConfig = next === 0 ? rest : { ...rest, [cap]: next };
  return LIMIT_CAPS.some((each) => typeof stepped[each] === 'number') ? stepped : null;
}

/** `graph` with limit `id`'s `cap` stepped by one; null when it can't be. */
export const setCap = (graph: IntakeGraph, id: string, cap: LimitCap, by: 1 | -1) => changeStep(graph, id, (config) => stepCap(config as IntakeLimitConfig, cap, by));

// A rule

/** A condition as the tests the sheet shows in rows: one test, or a join of tests. Null for tests nested deeper. */
function groupOf(when: unknown): Pick<RuleGroup, 'join' | 'tests'> | null {
  if (isTest(when)) return { join: 'all', tests: [when] };
  if (!isObject(when)) return null;
  for (const join of ['all', 'any'] as const) {
    const list = when[join];
    if (Array.isArray(list) && list.length > 0 && list.every(isTest)) return { join, tests: list };
  }
  return null;
}

/**
 * A rule's answers, each with its tests in rows, in the order it tries them. Null when the sheet can't show one as rows
 * (tests within tests): its card still says it, and an agent can change it.
 */
export function ruleGroups(config: Record<string, unknown>): RuleGroup[] | null {
  if (!Array.isArray(config.answers)) return null;
  const groups: RuleGroup[] = [];
  for (const each of config.answers) {
    if (!isObject(each) || typeof each.answer !== 'string') return null;
    const group = groupOf(each.when);
    if (group === null) return null;
    groups.push({ answer: each.answer, ...group });
  }
  return groups;
}

/** A group as a rule's condition: one test on its own, else the join of them. */
const whenOf = ({ join, tests }: Pick<RuleGroup, 'join' | 'tests'>) => (tests.length === 1 && join === 'all' ? tests[0]! : { [join]: tests });

/** `graph` with rule `id`'s answer at `index` as `make` makes its group; null when it can't be read or nothing changes. */
function changeGroup(graph: IntakeGraph, id: string, index: number, make: (group: RuleGroup) => RuleGroup | null): IntakeGraph | null {
  return changeStep(graph, id, (config) => {
    const groups = ruleGroups(config);
    const group = groups?.[index];
    const made = group === undefined ? null : make(group);
    if (made === null || made.tests.length === 0) return null;
    const answers = (config.answers as unknown[]).map((each, at) => (at === index ? { ...(each as object), when: whenOf(made) } : each));
    return { ...config, answers };
  });
}

/** A new test: it holds when the title is given, so the rule still runs before the user says more. */
const NEW_TEST: FieldTest = { field: 'title', test: 'exists' };

export const setRuleTest = (graph: IntakeGraph, id: string, index: number, at: number, test: FieldTest) =>
  changeGroup(graph, id, index, (group) => ({ ...group, tests: group.tests.map((each, n) => (n === at ? test : each)) }));
export const addRuleTest = (graph: IntakeGraph, id: string, index: number) => changeGroup(graph, id, index, (group) => ({ ...group, tests: [...group.tests, NEW_TEST] }));
/** Takes a test out; an answer keeps its last one (null). */
export const removeRuleTest = (graph: IntakeGraph, id: string, index: number, at: number) => changeGroup(graph, id, index, (group) => ({ ...group, tests: group.tests.filter((_, n) => n !== at) }));
export const setRuleJoin = (graph: IntakeGraph, id: string, index: number, join: RuleGroup['join']) => changeGroup(graph, id, index, (group) => ({ ...group, join }));

/** A test and its not as the one choice the sheet's menu gives: `has`, `not has`. */
export const testChoice = (test: FieldTest) => `${test.not === true ? 'not ' : ''}${test.test}`;

/** `test` with the test a choice names; a test that takes no value drops its value. */
export function testOfChoice(test: FieldTest, choice: string): FieldTest {
  const not = choice.startsWith('not ');
  const kind = (not ? choice.slice(4) : choice) as RuleTest;
  const { value, ...rest } = test;
  delete rest.not;
  return { ...rest, test: kind, ...(kind === 'exists' || value === undefined ? {} : { value }), ...(not ? { not: true } : {}) };
}

// A router

/** A router's row: the answer it gives, and the values of its field that give it. */
export interface RouterRow {
  answer: string;
  values: string[];
}

/**
 * A router's field, its rows in order and its otherwise. Null when the sheet can't show it as rows: rows on different
 * fields, or tests other than is.
 */
export function routerOf(config: Record<string, unknown>): { field: string; rows: RouterRow[]; otherwise: string | undefined } | null {
  if (!Array.isArray(config.answers)) return null;
  const rows: RouterRow[] = [];
  let field: string | undefined;
  for (const each of config.answers) {
    if (!isObject(each) || typeof each.answer !== 'string' || !isTest(each.when)) return null;
    const { when } = each;
    if ((when.test !== 'is' && when.test !== 'isAnyOf') || when.not === true || (field !== undefined && when.field !== field)) return null;
    field = when.field;
    rows.push({ answer: each.answer, values: typeof when.value === 'string' ? [when.value] : (when.value ?? []) });
  }
  return { field: field ?? '', rows, otherwise: typeof config.otherwise === 'string' ? config.otherwise : undefined };
}

/** A row as a router's answer: one value as is, several as is any of. */
const rowAnswer = (field: string, row: RouterRow) => ({ answer: row.answer, when: { field, test: row.values.length === 1 ? 'is' : 'isAnyOf', value: row.values.length === 1 ? row.values[0] : row.values } });

/** `graph` with router `id`'s field and rows as `make` makes them; null when it can't be read or nothing changes. */
function changeRouter(graph: IntakeGraph, id: string, make: (router: { field: string; rows: RouterRow[] }) => { field: string; rows: RouterRow[] } | null): IntakeGraph | null {
  return changeStep(graph, id, (config) => {
    const router = routerOf(config);
    const made = router === null ? null : make(router);
    if (made === null || made.field.trim() === '' || made.rows.some((row) => row.values.length === 0)) return null;
    return { ...config, answers: made.rows.map((row) => rowAnswer(made.field, row)) };
  });
}

export const setRouteOn = (graph: IntakeGraph, id: string, field: string) => changeRouter(graph, id, (router) => ({ ...router, field: field.trim() }));

export const setRouterValues = (graph: IntakeGraph, id: string, answer: string, values: string[]) =>
  changeRouter(graph, id, (router) => ({ ...router, rows: router.rows.map((row) => (row.answer === answer ? { ...row, values } : row)) }));

/** A row's values from what the user typed: comma-separated, blanks dropped. */
export const valuesOf = (text: string) => text.split(',').flatMap((each) => (each.trim() === '' ? [] : [each.trim()]));

/**
 * `graph` with a new last row on router `id`, routing `value` of `field` (the field its rows have, or the one the user
 * names first): its answer named for the value, going where otherwise goes, so the flow still saves.
 */
export function addRouterRow(graph: IntakeGraph, id: string, field: string, value: string): IntakeGraph | null {
  const step = graph.nodes.find((node) => node.id === id);
  if (step === undefined || step.kind !== 'router' || value.trim() === '') return null;
  const router = routerOf(step.config);
  if (router === null) return null;
  const taken = { sources: [], nodes: Object.keys(step.next).map((each) => ({ id: each })) } as unknown as IntakeGraph;
  const answer = freshId(taken, value.trim().toLowerCase().replace(/\s+/g, '-'));
  const to = router.otherwise === undefined ? undefined : step.next[router.otherwise];
  const changed = changeRouter(graph, id, (was) => ({ field: was.rows.length > 0 ? was.field : field.trim(), rows: [...was.rows, { answer, values: [value.trim()] }] }));
  if (changed === null) return null;
  return to === undefined ? changed : setStepLine(changed, id, answer, to);
}

/** `graph` without router `id`'s row for `answer`, and its line out. */
export function removeRouterRow(graph: IntakeGraph, id: string, answer: string): IntakeGraph | null {
  const changed = changeRouter(graph, id, (router) => ({ ...router, rows: router.rows.filter((row) => row.answer !== answer) }));
  if (changed === null) return null;
  return {
    ...changed,
    nodes: changed.nodes.map((node) => (node.id === id && node.kind === 'router' ? { ...node, next: Object.fromEntries(Object.entries(node.next).filter(([each]) => each !== answer)) } : node)),
  };
}

// A quick agent

export interface QuickAgentPatch {
  question?: string;
  model?: string;
  maxCost?: number;
  timeoutSeconds?: number;
}

/** A quick agent's config with `patch`: a model or cap set back to its default is dropped, so the default can change. */
export function withQuickAgent(config: Record<string, unknown>, patch: QuickAgentPatch): Record<string, unknown> {
  const next: Record<string, unknown> = { ...config, ...patch };
  for (const key of ['model', 'maxCost', 'timeoutSeconds'] as const) if (next[key] === QUICK_AGENT_DEFAULTS[key]) delete next[key];
  return next;
}

// Words

/** How long since `since`, roughly: `38 min`, `3 h`, `2 days`. */
export function durationWords(since: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(since)) / 60_000);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'}`;
}

/** A cost in dollars as the sheet says it: in cents under a dollar (`0.4¢`), else in dollars. */
export function centsWords(dollars: number): string {
  if (dollars >= 1) return `$${Number(dollars.toFixed(2))}`;
  return `${Number((dollars * 100).toFixed(1))}¢`;
}

/** Whether a key's target is in a step's sheet or an item's trail, which keep the board's delete keys to themselves. */
export const inSheet = (target: EventTarget | null): boolean => (target as Partial<Element> | null)?.closest?.('.flow-sheet, .flow-trail') != null;

/**
 * Where a router's line may go: an outcome, or a limit that leads to one through other limits. These are the
 * destinations a router picks.
 */
export function routerEnds(graph: IntakeGraph, routerId: string): IntakeNode[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const endsIn = (node: IntakeNode | undefined, seen = new Set<string>()): boolean => {
    if (node?.kind === 'outcome') return true;
    if (node?.kind !== 'limit' || seen.has(node.id)) return false;
    return endsIn(byId.get(node.next), seen.add(node.id));
  };
  return graph.nodes.filter((node) => node.id !== routerId && endsIn(node));
}

/** The steps a step's line out may go to, as its goes-to menu lists them: a router's destinations, else any other step. */
export function goesToChoices(graph: IntakeGraph, from: string): IntakeNode[] {
  const step = graph.nodes.find((node) => node.id === from);
  return step?.kind === 'router' ? routerEnds(graph, from) : graph.nodes.filter((node) => node.id !== from);
}

/**
 * Whether step `from`'s line for `answer` may go to no step, its items waiting for your OK: a rule's or an agent's
 * answer may, while another of its lines goes somewhere (a step needs one line out); never a router's (each of its rows
 * needs a line out) nor a limit's one line.
 */
export function mayWaitForYourOk(graph: IntakeGraph, from: string, answer: string | null): boolean {
  const step = graph.nodes.find((node) => node.id === from);
  if (answer === null || step === undefined || step.kind === 'outcome' || step.kind === 'limit' || step.kind === 'router') return false;
  return Object.keys(step.next).some((each) => each !== answer);
}

/**
 * `graph` with step `from`'s line for `answer` going to step `to`, as drawing the line does. With `to` null it goes to
 * no step, so its items wait for your OK, where `mayWaitForYourOk` says it may; null where it may not.
 */
export function goTo(graph: IntakeGraph, from: string, answer: string | null, to: string | null): IntakeGraph | null {
  if (to !== null) return joinSteps(graph, from, to, answer);
  return mayWaitForYourOk(graph, from, answer) ? removeLine(graph, from, answer) : null;
}
