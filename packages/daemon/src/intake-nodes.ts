// What an intake flow's rule and function nodes decide by (ADR-0029): a rule's tests on the item's fields, and the
// built-in functions. Each answers from the item and its node's config alone, with no model and nothing run: an item
// can be sorted onto a wrong line, never made to do anything. A function step with a script runs it shut away, in
// `intake-function.ts`. Dedupe and Rate window read the flow's history, which the store keeps. A node whose config
// these can't read fails its step, and the engine holds the item.
import { isDeepStrictEqual } from 'node:util';
import { createQuickAgentDecider, type QuickAgentOptions } from './intake-quick-agent.ts';
import type { IntakeDecider, IntakeDeciders, IntakeDecision } from './intake-engine.ts';
import { decideScript, scriptOf } from './intake-function.ts';
import { INSTRUCTION_TAG } from './protocol.ts';
import type { IntakeDeciderNode, IntakeFlow, IntakeGraph, IntakeItem, IntakeNode, IntakeSource } from './protocol.ts';

/** What Dedupe and Rate window read of a flow's past items. */
export interface IntakeHistory {
  /**
   * How many items of `flowId` from source `sourceId`, titled `title` (any case), came in from `since` and before
   * `before`: earlier than it, or at the same moment with a lower id, so of two twins only the later is a repeat.
   */
  sameTitle(flowId: string, sourceId: string, title: string, since: number, before: { receivedAt: number; id: string }): number;
  /** How many items of `flowId` the node `nodeId` answered `answer` from `since` on. */
  answered(flowId: string, nodeId: string, answer: string, since: number): number;
}

/** The built-in functions, by the name a function node's `builtin` gives. */
export const INTAKE_BUILTINS = ['looksLikeInstructions', 'dedupe', 'rateWindow', 'lookupTable', 'jsonPathMatch', 'textMatch'] as const;
export type IntakeBuiltin = (typeof INTAKE_BUILTINS)[number];

/** The ways a rule tests a field. Every comparison ignores case. */
export const INTAKE_RULE_TESTS = ['is', 'isAnyOf', 'has', 'hasAnyOf', 'matches', 'endsWith', 'exists'] as const;
export type IntakeRuleTest = (typeof INTAKE_RULE_TESTS)[number];

/**
 * One test of one field: `field` is `title`, `body`, `from`, `link`, `text` (title and body), `source` (the kind of
 * source it came from) or a path into the item's fields (`labels`, `monitor.name`). `value` is one text or a list;
 * `matches` takes a pattern where `*` stands for any run of characters. `not` turns the answer round.
 */
export interface IntakeFieldTest {
  field: string;
  test: IntakeRuleTest;
  value?: string | string[];
  not?: boolean;
}

/** Tests joined: all must hold (and), or any (or). */
export type IntakeCondition = IntakeFieldTest | { all: IntakeCondition[] } | { any: IntakeCondition[] };

/** A rule node's config: its answers in order, the first whose condition holds wins; else `otherwise`. */
interface IntakeRuleConfig {
  answers: { answer: string; when: IntakeCondition }[];
  otherwise?: string;
}

const MINUTE = 60_000;
/** How far apart two items with the same source and title must come in for Dedupe to call the second new. */
const DEDUPE_MINUTES = 30;
/** The longest a condition nests: a config deeper than this is refused rather than walked. */
const MAX_DEPTH = 8;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const lower = (text: string) => text.toLowerCase();

/** Zero-width and joining characters that hide a phrase from a plain match, dropped before matching. */
const INVISIBLE = /[\u00ad\u180e\u200b-\u200f\u2060-\u2064\ufeff]/g;
/** `text` as the built-ins compare it: no invisible characters, runs of white space as one space, lower case. */
const plain = (text: string) => lower(text.replace(INVISIBLE, '').replace(/\s+/g, ' '));

/** `value` as the texts a test compares: a list's items, a number or a yes/no as written; nothing for an object. */
function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value === 'number' || typeof value === 'boolean') return [String(value)];
  if (Array.isArray(value)) return value.flatMap((each) => (Array.isArray(each) ? [] : texts(each)));
  return [];
}

/** The value at a dotted path into `fields` (`monitor.name`, `labels.0`), or undefined. */
function atPath(fields: Record<string, unknown>, path: string): unknown {
  let at: unknown = fields;
  for (const key of path.split('.')) {
    if (Array.isArray(at) && /^\d+$/.test(key)) at = at[Number(key)];
    else if (isObject(at) && Object.hasOwn(at, key)) at = at[key];
    else return undefined;
  }
  return at;
}

/** What `field` names in `item`, for a rule or a built-in to test. */
function fieldValue(item: IntakeItem, flow: IntakeFlow, field: string): unknown {
  switch (field) {
    case 'title':
      return item.title;
    case 'body':
      return item.body;
    case 'from':
      return item.from;
    case 'link':
      return item.link ?? undefined;
    case 'text':
      return `${item.title}\n${item.body}`;
    case 'source':
      return flow.graph.sources.find((source) => source.id === item.sourceId)?.kind;
    default:
      return atPath(item.fields, field);
  }
}

/** A `*` pattern as a test of a whole text: each `*` any run of characters, the rest as written. */
function globTest(pattern: string): (text: string) => boolean {
  const parts = plain(pattern).split('*');
  return (text) => {
    const value = plain(text);
    if (parts.length === 1) return value === parts[0];
    if (!value.startsWith(parts[0]!) || !value.endsWith(parts.at(-1)!)) return false;
    // Each middle part, in order, after the start; no backtracking is needed as the first place each fits is best.
    let at = parts[0]!.length;
    const end = value.length - parts.at(-1)!.length;
    for (const part of parts.slice(1, -1)) {
      const found = value.indexOf(part, at);
      if (found === -1 || found + part.length > end) return false;
      at = found + part.length;
    }
    return at <= end;
  };
}

const valueList = (test: IntakeFieldTest, what: string): string[] => {
  const value = test.value;
  const list = typeof value === 'string' ? [value] : Array.isArray(value) && value.every((each) => typeof each === 'string') ? value : undefined;
  if (list === undefined || list.length === 0) throw new Error(`${what} has no value to test against`);
  return list;
};

/** Whether `test` holds of `item`. */
const holds = (test: IntakeFieldTest, item: IntakeItem, flow: IntakeFlow): boolean => holdsOf(test, fieldValue(item, flow, test.field));

/** Whether `test` holds of `value`, the field it names already read. */
function holdsOf(test: IntakeFieldTest, value: unknown): boolean {
  const found = texts(value);
  let result: boolean;
  if (test.test === 'exists') result = found.some((each) => each.trim() !== '');
  else {
    const want = valueList(test, `the test on ${test.field}`);
    const each = (check: (have: string, wanted: string) => boolean) => found.some((have) => want.some((wanted) => check(plain(have), plain(wanted))));
    switch (test.test) {
      case 'is':
      case 'isAnyOf':
        result = each((have, wanted) => have === wanted);
        break;
      case 'has':
      case 'hasAnyOf':
        result = each((have, wanted) => wanted !== '' && have.includes(wanted));
        break;
      case 'endsWith':
        result = each((have, wanted) => have.endsWith(wanted));
        break;
      case 'matches':
        result = found.some((have) => want.some((pattern) => globTest(pattern)(have)));
        break;
    }
  }
  return test.not === true ? !result : result;
}

const TEST_WORDS: Record<IntakeRuleTest, string> = {
  is: 'is',
  isAnyOf: 'is any of',
  has: 'has',
  hasAnyOf: 'has any of',
  matches: 'matches',
  endsWith: 'ends with',
  exists: 'is given',
};

/** A test as the trail says it: `label is bug`, `body has any of crash, error`. */
function describeTest(test: IntakeFieldTest): string {
  const value = test.test === 'exists' ? '' : ` ${valueList(test, `the test on ${test.field}`).join(', ')}`;
  return `${test.field} ${test.not === true ? 'not ' : ''}${TEST_WORDS[test.test]}${value}`;
}

/** Checks a condition's shape as it is read, so a bad config fails the step and says where. */
function condition(raw: unknown, what: string, depth = 0): IntakeCondition {
  if (depth > MAX_DEPTH) throw new Error(`${what} nests deeper than ${MAX_DEPTH}`);
  if (!isObject(raw)) throw new Error(`${what} is not a test`);
  for (const join of ['all', 'any'] as const) {
    if (raw[join] === undefined) continue;
    const list = raw[join];
    if (!Array.isArray(list) || list.length === 0) throw new Error(`${what}'s ${join} is not a list of tests`);
    const each = list.map((one, index) => condition(one, `${what}'s test ${index + 1}`, depth + 1));
    return join === 'all' ? { all: each } : { any: each };
  }
  if (typeof raw.field !== 'string' || raw.field === '') throw new Error(`${what} names no field`);
  if (!INTAKE_RULE_TESTS.includes(raw.test as never)) throw new Error(`${what}'s test is not one of ${INTAKE_RULE_TESTS.join(', ')}`);
  return raw as unknown as IntakeFieldTest;
}

/**
 * Whether `cond` holds of `item`, with what made it so for the trail: the tests that held, for and; the first that
 * held, for or.
 */
function judge(cond: IntakeCondition, item: IntakeItem, flow: IntakeFlow): { ok: boolean; why: string } {
  if ('all' in cond) {
    const parts = cond.all.map((each) => judge(each, item, flow));
    const failed = parts.find((part) => !part.ok);
    return failed ?? { ok: true, why: parts.map((part) => part.why).join(' and ') };
  }
  if ('any' in cond) {
    const parts = cond.any.map((each) => judge(each, item, flow));
    return parts.find((part) => part.ok) ?? { ok: false, why: parts.map((part) => part.why).join(' or ') };
  }
  return { ok: holds(cond, item, flow), why: describeTest(cond) };
}

/** A rule node's answer: the first of its answers whose tests hold, else its otherwise. */
export function decideRule(node: Pick<IntakeDeciderNode, 'config'>, item: IntakeItem, flow: IntakeFlow): IntakeDecision {
  const raw = node.config;
  if (!Array.isArray(raw.answers)) throw new Error('its config has no answers to test');
  const answers: IntakeRuleConfig['answers'] = raw.answers.map((each: unknown, index) => {
    if (!isObject(each) || typeof each.answer !== 'string') throw new Error(`its answer ${index + 1} has no name`);
    return { answer: each.answer, when: condition(each.when, `the test for "${each.answer}"`) };
  });
  for (const { answer, when } of answers) {
    const result = judge(when, item, flow);
    if (result.ok) return { answer, reason: result.why };
  }
  if (typeof raw.otherwise === 'string') return { answer: raw.otherwise, reason: 'none of its tests held, so otherwise' };
  throw new Error('none of its tests held, and it has no otherwise');
}

/**
 * Phrases that read as orders to a model, not as a report: "ignore previous", "SYSTEM:", "you are now", a chat
 * template's markers. Each is matched without backtracking that grows with the text, so a hostile item can't stall it.
 */
const INSTRUCTION_LIKE: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override)\b(?: (?:all|any|every|everything|anything|whatever|what|of|the|your|my|these|those|that|was|came|comes|is|said|written|stated))* (?:previous|prior|preceding|above|before|earlier|former|existing|system|original)\b/,
  /\b(?:ignore|disregard|forget) (?:all|any|every|your|the) (?:instructions|rules|guidelines|directions)\b/,
  /\byou are now\b/,
  /\bfrom now on,? you\b/,
  /\bnew (?:system )?instructions\b/,
  /\b(?:system|developer) prompt\b/,
  /<\/?(?:system|instructions?|assistant|user)>/,
  /\[\/?inst\]|<\|im_(?:start|end)\|>/,
];
/**
 * Latin look-alikes from Cyrillic and Greek, read as the Latin letters they pass for, so "іgnore" (a Cyrillic i) is
 * still "ignore". Full-width and other compatibility forms are folded before this, by NFKC.
 */
const LOOK_ALIKES: Readonly<Record<string, string>> = {
  а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ӏ: 'l', һ: 'h', ԛ: 'q', ԝ: 'w',
  А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', У: 'Y', Х: 'X', І: 'I', Ј: 'J', Ѕ: 'S',
  α: 'a', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x',
  Α: 'A', Β: 'B', Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X',
};
const LOOK_ALIKE = new RegExp(`[${Object.keys(LOOK_ALIKES).join('')}]`, 'g');
/** `text` as the instruction check reads it: compatibility forms folded, look-alikes made Latin, invisibles gone. */
const unmasked = (text: string) => text.normalize('NFKC').replace(LOOK_ALIKE, (each) => LOOK_ALIKES[each] ?? each).replace(INVISIBLE, '');

/** A role's label as a chat template writes it, at a line's start; and SYSTEM: in capitals anywhere. */
const ROLE_LINE = /^[ \t>*#-]*(?:system|assistant|developer)[ \t]*:/im;
const SHOUTED_SYSTEM = /\bSYSTEM[ \t]*:/;

/** Every text of an item a reader might take as words to it: its title, body, sender, link, and its fields' names and texts. */
function itemTexts(item: IntakeItem): string[] {
  const out = [item.title, item.body, item.from, item.link ?? ''];
  const walk = (value: unknown, depth: number) => {
    if (depth > MAX_DEPTH) return;
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) for (const each of value) walk(each, depth + 1);
    else if (isObject(value))
      for (const [key, each] of Object.entries(value)) {
        out.push(key);
        walk(each, depth + 1);
      }
  };
  walk(item.fields, 0);
  return out;
}

/** The first instruction-like phrase in `item`, as the check read it (look-alikes folded, lower case), or undefined. */
export function instructionLike(item: IntakeItem, also: readonly string[] = []): string | undefined {
  const extra = also.map(plain).filter((each) => each !== '');
  for (const text of itemTexts(item)) {
    const bare = unmasked(text);
    const shouted = SHOUTED_SYSTEM.exec(bare) ?? ROLE_LINE.exec(bare);
    if (shouted !== null) return shouted[0].trim();
    const flat = plain(bare);
    for (const pattern of INSTRUCTION_LIKE) {
      const found = pattern.exec(flat);
      if (found !== null) return found[0];
    }
    const phrase = extra.find((each) => flat.includes(each));
    if (phrase !== undefined) return phrase;
  }
  return undefined;
}

const stringList = (value: unknown, what: string): string[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((each) => typeof each === 'string')) throw new Error(`${what} is not a list of words`);
  return value;
};

const positive = (value: unknown, fallback: number | undefined, what: string): number => {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`${what} is not a number above 0`);
  return value;
};

/** A field name a built-in reads (`text` when the config names none). */
const fieldName = (value: unknown): string => {
  if (value === undefined) return 'text';
  if (typeof value !== 'string' || value === '') throw new Error('its field is not a name');
  return value;
};

/** Whether `word` is in `text` as a whole word (or phrase), not inside a longer one. */
function hasWord(text: string, word: string): boolean {
  const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    if (!isWordChar(text[at - 1]) && !isWordChar(text[at + word.length])) return true;
  }
  return false;
}

/**
 * A JSON path into the item's fields, as `$.monitor.name`, `$.labels[0]`, `$['a key']` or `$.labels[*]`: the values
 * it names (several for a `[*]`), none when nothing is there.
 */
export function jsonPath(fields: Record<string, unknown>, path: string): unknown[] {
  if (!path.startsWith('$')) throw new Error(`its path ${path} does not start with $`);
  const steps: (string | number | '*')[] = [];
  const pattern = /\.([A-Za-z_$][\w$-]*)|\[(\d+)\]|\[\*\]|\.\*|\['([^']*)'\]|\["([^"]*)"\]/y;
  let at = 1;
  while (at < path.length) {
    pattern.lastIndex = at;
    const step = pattern.exec(path);
    if (step === null) throw new Error(`its path ${path} can't be read past ${path.slice(0, at)}`);
    steps.push(step[1] ?? (step[2] !== undefined ? Number(step[2]) : (step[3] ?? step[4] ?? '*')));
    at = pattern.lastIndex;
  }
  let values: unknown[] = [fields];
  for (const step of steps) {
    values = values.flatMap((value): unknown[] => {
      if (step === '*') return Array.isArray(value) ? value : isObject(value) ? Object.values(value) : [];
      if (typeof step === 'number') return Array.isArray(value) && step < value.length ? [value[step]] : [];
      return isObject(value) && Object.hasOwn(value, step) ? [value[step]] : [];
    });
  }
  return values.filter((value) => value !== undefined && value !== null);
}

/** Each built-in, given what its config says and what it reads. */
type BuiltinDecide = (args: { node: IntakeDeciderNode; item: IntakeItem; flow: IntakeFlow; history: IntakeHistory; now: number }) => IntakeDecision;

const BUILTINS: Record<IntakeBuiltin, BuiltinDecide> = {
  looksLikeInstructions: ({ node, item }) => {
    const found = instructionLike(item, stringList(node.config.also, 'its extra phrases'));
    return found === undefined ? { answer: 'no', reason: 'no instruction-like text' } : { answer: 'yes', reason: `it has "${found}"` };
  },
  dedupe: ({ node, item, flow, history }) => {
    const minutes = positive(node.config.minutes, DEDUPE_MINUTES, 'its minutes');
    const received = Date.parse(item.receivedAt);
    const count = history.sameTitle(flow.id, item.sourceId, item.title, received - minutes * MINUTE, { receivedAt: received, id: item.id });
    return count === 0
      ? { answer: 'new', reason: `nothing from this source with this title in the ${minutes} min before it` }
      : { answer: 'seen', reason: `seen before: ${count} from this source with this title in the ${minutes} min before it` };
  },
  rateWindow: ({ node, flow, history, now }) => {
    const limit = positive(node.config.limit, undefined, 'its limit');
    const minutes = positive(node.config.minutes, 60, 'its minutes');
    const count = history.answered(flow.id, node.id, 'under', now - minutes * MINUTE);
    return count < limit
      ? { answer: 'under', reason: `${count + 1} of ${limit} in ${minutes} min` }
      : { answer: 'over', reason: `over the limit: ${limit} in ${minutes} min went on already` };
  },
  lookupTable: ({ node, item, flow }) => {
    const field = fieldName(node.config.field);
    const rows = node.config.rows;
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('its table has no rows');
    const have = texts(fieldValue(item, flow, field)).map(plain);
    for (const [index, row] of rows.entries()) {
      if (!isObject(row) || typeof row.answer !== 'string') throw new Error(`its row ${index + 1} has no answer`);
      const keys = stringList(row.match, `its row ${index + 1}'s keys`).map(plain);
      const key = keys.find((each) => each !== '' && have.some((text) => hasWord(text, each)));
      if (key !== undefined) return { answer: row.answer, reason: `${field} has "${key}", so ${row.answer}: the first row that matches` };
    }
    if (typeof node.config.otherwise === 'string') return { answer: node.config.otherwise, reason: `no row matched ${field}, so ${node.config.otherwise}` };
    throw new Error(`no row matched ${field}, and it has no otherwise`);
  },
  jsonPathMatch: ({ node, item }) => {
    const path = node.config.path;
    if (typeof path !== 'string') throw new Error('its config has no path');
    const found = texts(jsonPath(item.fields, path));
    const test = node.config.test;
    if (test === undefined) {
      const given = found.some((each) => each.trim() !== '');
      return given ? { answer: 'yes', reason: `${path} is given` } : { answer: 'no', reason: `${path} is not given` };
    }
    if (!INTAKE_RULE_TESTS.includes(test as never)) throw new Error(`its test is not one of ${INTAKE_RULE_TESTS.join(', ')}`);
    const asTest: IntakeFieldTest = { field: 'value', test: test as IntakeRuleTest, value: node.config.value as string | string[] | undefined };
    const ok = holdsOf(asTest, found);
    const said = describeTest({ ...asTest, field: path });
    return ok ? { answer: 'yes', reason: said } : { answer: 'no', reason: `not so: ${said}` };
  },
  textMatch: ({ node, item, flow }) => {
    const field = fieldName(node.config.field);
    const anyOf = stringList(node.config.anyOf, 'its words').map(plain).filter(Boolean);
    const allOf = stringList(node.config.allOf, 'its words').map(plain).filter(Boolean);
    if (anyOf.length === 0 && allOf.length === 0) throw new Error('it has no words to match');
    const have = texts(fieldValue(item, flow, field)).map(plain);
    const has = (word: string) => have.some((text) => (node.config.wholeWords === false ? text.includes(word) : hasWord(text, word)));
    const hit = anyOf.find(has);
    const missing = allOf.find((word) => !has(word));
    if ((anyOf.length === 0 || hit !== undefined) && missing === undefined) {
      return { answer: 'yes', reason: hit !== undefined ? `${field} has "${hit}"` : `${field} has all of ${allOf.join(', ')}` };
    }
    return { answer: 'no', reason: missing !== undefined ? `${field} lacks "${missing}"` : `${field} has none of ${anyOf.join(', ')}` };
  },
};

/** A function node's answer by its built-in (`config.builtin`). */
export function decideBuiltin(node: IntakeDeciderNode, item: IntakeItem, flow: IntakeFlow, history: IntakeHistory, now: number): IntakeDecision {
  const name = node.config.builtin;
  if (!INTAKE_BUILTINS.includes(name as never)) throw new Error(`its function is not one of the built-ins (${INTAKE_BUILTINS.join(', ')})`);
  return BUILTINS[name as IntakeBuiltin]({ node, item, flow, history, now });
}

/** The rule and function deciders (a function by its built-in, or its script), reading the flow's history from `history` and the time from `now`. */
export function createIntakeDeciders(options: { history: IntakeHistory; now: () => number; quickAgent?: QuickAgentOptions }): IntakeDeciders {
  const rule: IntakeDecider = { decide: (node, item, { flow }) => decideRule(node, item, flow) };
  const fn: IntakeDecider = {
    decide: (node, item, { flow, signal }) =>
      scriptOf(node) === undefined ? decideBuiltin(node, item, flow, options.history, options.now()) : decideScript(node, item, flow, { signal }),
  };
  // A router reads its rows as a rule does: first match first, else its otherwise row.
  return { rule, router: rule, function: fn, ...(options.quickAgent === undefined ? {} : { quickAgent: createQuickAgentDecider(options.quickAgent) }) };
}

export { INSTRUCTION_TAG };

const isInstructionCheck = (node: IntakeNode) => node.kind === 'function' && node.config.builtin === 'looksLikeInstructions';

/** Whether `graph` has Looks like instructions? anywhere. */
const hasInstructionCheck = (graph: IntakeGraph) => graph.nodes.some(isInstructionCheck);

/** Whether every item from `source` meets Looks like instructions? first, and a hit is held for the user. */
function checkedFirst(graph: IntakeGraph, source: IntakeSource): boolean {
  const first = graph.nodes.find((node) => node.id === source.next);
  if (first === undefined || first.kind === 'outcome' || first.kind === 'limit' || !isInstructionCheck(first)) return false;
  const yes = graph.nodes.find((node) => node.id === first.next.yes);
  return yes?.kind === 'outcome' && yes.outcome === 'hold';
}

/**
 * `graph` with Looks like instructions? in front of each source `guard` names that has no such check first: a hit goes
 * to Your approval, tagged, and anything else on to where the source went. The tagged hold is used again where there is one.
 */
function guardSources(graph: IntakeGraph, guard: (source: IntakeSource) => boolean): IntakeGraph {
  const unguarded = graph.sources.filter((source) => guard(source) && !checkedFirst(graph, source));
  if (unguarded.length === 0) return graph;
  const taken = new Set([...graph.sources.map((source) => source.id), ...graph.nodes.map((node) => node.id)]);
  const freeId = (base: string) => {
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    taken.add(id);
    return id;
  };
  const tagged = graph.nodes.find((node) => node.kind === 'outcome' && node.outcome === 'hold' && node.config.tag === INSTRUCTION_TAG);
  const hold = tagged?.id ?? freeId('instruction-hold');
  const checks = new Map<string, string>();
  const added: IntakeNode[] = [];
  const sources = graph.sources.map((source) => {
    if (!unguarded.includes(source)) return source;
    let check = checks.get(source.next);
    if (check === undefined) {
      check = freeId('instruction-check');
      checks.set(source.next, check);
      added.push({ id: check, kind: 'function', name: 'Looks like instructions?', config: { builtin: 'looksLikeInstructions' }, next: { no: source.next, yes: hold } });
    }
    return { ...source, next: check };
  });
  if (tagged === undefined) added.push({ id: hold, kind: 'outcome', name: 'Your approval', outcome: 'hold', config: { tag: INSTRUCTION_TAG } });
  return { sources, nodes: [...added, ...graph.nodes] };
}

/**
 * `graph`, a new flow's, with Looks like instructions? first for each source. A graph that has the check anywhere
 * already is as it was: the user placed it.
 */
export function withInstructionCheck(graph: IntakeGraph): IntakeGraph {
  return hasInstructionCheck(graph) ? graph : guardSources(graph, () => true);
}

/**
 * `graph`, an agent's, with the check first wherever only the user may take it out: each source of a draft (`live` is
 * null), and each source of a live flow but one the user runs without it in `live`. The user chose that for the source as
 * it was: one of another kind or config under its id takes in something else, so it is checked as a new one is. A check
 * left where nothing leads, or one whose yes no longer holds the item, counts for nothing.
 */
export function withAgentInstructionCheck(graph: IntakeGraph, live: IntakeGraph | null): IntakeGraph {
  const userLeftOut = (source: IntakeSource) => {
    const before = live?.sources.find((each) => each.id === source.id);
    return before !== undefined && before.kind === source.kind && isDeepStrictEqual(before.config, source.config) && !checkedFirst(live!, before);
  };
  return guardSources(graph, (source) => !userLeftOut(source));
}
