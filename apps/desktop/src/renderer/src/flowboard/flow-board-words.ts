// What a flow board's steps say on their cards: a rule's tests, a quick agent's model and caps, a function's job, a
// limit's counts and a source's origin. Read from each step's config as saved; a config it can't read says less, never throws.
import { cronWords } from '@agent-board/daemon/cron';
import type { UsagePause } from '@agent-board/daemon/usage-pacing';
import { QUICK_AGENT_DEFAULTS, type IntakeDeciderNode, type IntakeGraph, type IntakeLimitConfig, type IntakeLimitState, type IntakeRuleTest, type IntakeSource, type IntakeSourceKind } from '@agent-board/daemon/protocol';
import { isObject } from '@agent-board/daemon/json';
import { usagePauseText } from '../usage-pause';
import { blanksOf } from './flow-blanks';

const strings = (value: unknown): string[] => (typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : []);

/** The words for each way a rule tests a field, as the item's trail says them. */
export const TEST_WORDS: Record<IntakeRuleTest, string> = {
  is: 'is',
  isAnyOf: 'is any of',
  has: 'has',
  hasAnyOf: 'has any of',
  matches: 'matches',
  endsWith: 'ends with',
  exists: 'is given',
};

/** A condition as a line: `labels has bug`, tests joined by and or or. */
function conditionText(raw: unknown): string {
  if (!isObject(raw)) return '?';
  if (Array.isArray(raw.all)) return raw.all.map(conditionText).join(' and ');
  if (Array.isArray(raw.any)) return raw.any.map(conditionText).join(' or ');
  if (typeof raw.field !== 'string' || typeof raw.test !== 'string' || !(raw.test in TEST_WORDS)) return '?';
  const value = raw.test === 'exists' ? '' : ` ${strings(raw.value).join(', ')}`;
  return `${raw.field} ${raw.not === true ? 'not ' : ''}${TEST_WORDS[raw.test as IntakeRuleTest]}${value}`;
}

/** A rule's answers in the order it tries them, each with the test that gives it, and last where everything else goes. */
export function ruleLines(rule: IntakeDeciderNode): { answer: string; text: string }[] {
  const { answers, otherwise } = rule.config;
  if (!Array.isArray(answers)) return [];
  const lines = answers.filter(isObject).flatMap((each) => (typeof each.answer === 'string' ? [{ answer: each.answer, text: conditionText(each.when) }] : []));
  return typeof otherwise === 'string' ? [...lines, { answer: otherwise, text: 'otherwise' }] : lines;
}

/** A cost in dollars: in cents under a dollar (`0.4¢`), else in dollars (`$1`, `$1.50`). */
export function centsWords(dollars: number): string {
  if (dollars >= 1) return `$${dollars.toFixed(2).replace('.00', '')}`;
  return `${Number((dollars * 100).toFixed(1))}¢`;
}

/** A number of seconds: `30 s`, `1 min`. */
export const secondsWords = (seconds: number): string => (seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`);

/** The model a quick agent asks, its cost cap an item and its time limit, its defaults where the step sets none. */
export function quickAgentChips(step: IntakeDeciderNode): string[] {
  const { model, maxCost, timeoutSeconds } = step.config;
  const seconds = typeof timeoutSeconds === 'number' ? timeoutSeconds : QUICK_AGENT_DEFAULTS.timeoutSeconds;
  return [
    typeof model === 'string' ? model : QUICK_AGENT_DEFAULTS.model,
    `≤ ${centsWords(typeof maxCost === 'number' ? maxCost : QUICK_AGENT_DEFAULTS.maxCost)}`,
    secondsWords(seconds),
  ];
}

/** The answers a quick agent may give, its defaults where the step sets none. */
export function quickAgentAnswers(step: IntakeDeciderNode): string[] {
  const answers = strings(step.config.answers);
  return answers.length > 0 ? answers : [...QUICK_AGENT_DEFAULTS.answers];
}

/** What each built-in function answers, but a lookup table, whose answers are its rows'. */
const BUILTIN_ANSWERS: Record<string, readonly string[]> = {
  looksLikeInstructions: ['yes', 'no'],
  dedupe: ['new', 'seen'],
  rateWindow: ['under', 'over'],
  jsonPathMatch: ['yes', 'no'],
  textMatch: ['yes', 'no'],
};

/** A function's answers, as its built-in gives them: none for code of its own, whose answers are only its lines. */
function functionAnswers(step: IntakeDeciderNode): string[] {
  const { builtin, rows, otherwise } = step.config;
  if (builtin !== 'lookupTable') return typeof builtin === 'string' ? [...(BUILTIN_ANSWERS[builtin] ?? [])] : [];
  const answers = Array.isArray(rows) ? rows.flatMap((row) => (isObject(row) && typeof row.answer === 'string' ? [row.answer] : [])) : [];
  return typeof otherwise === 'string' ? [...answers, otherwise] : answers;
}

/**
 * A decider's answers, each a line out it may have, joined or not: a rule's rows and otherwise, an agent's answers or a
 * built-in function's, then any other line it has.
 */
export function answersOf(step: IntakeDeciderNode): string[] {
  const named = step.kind === 'rule' || step.kind === 'router' ? ruleLines(step).map((line) => line.answer) : step.kind === 'quickAgent' ? quickAgentAnswers(step) : functionAnswers(step);
  return [...new Set([...named, ...Object.keys(step.next)])];
}

/** What each built-in function does, in a line. */
const BUILTIN_LINES: Record<string, string> = {
  looksLikeInstructions: 'Looks for instructions to an agent',
  dedupe: 'Drops repeats',
  rateWindow: 'Counts items in a window',
  lookupTable: 'Looks a field up in a table',
  jsonPathMatch: 'Matches a field by its path',
  textMatch: 'Matches words in the text',
};

/** A function step's job: its built-in's, else just that it is code. */
export function functionLine(step: IntakeDeciderNode): string {
  const { builtin } = step.config;
  return typeof builtin === 'string' ? (BUILTIN_LINES[builtin] ?? 'Function') : 'Function';
}

export const SOURCE_NAMES: Record<IntakeSourceKind, string> = {
  webhook: 'Webhook',
  github: 'GitHub',
  linear: 'Linear',
  slack: 'Slack',
  incidentio: 'incident.io',
  prChangesRequested: 'Changes requested',
  prNewPush: 'New push',
  clock: 'Clock',
};

/** The pull requests a pull request source watches when its config names no repos. */
const PULL_REQUESTS_WATCHED: Partial<Record<IntakeSourceKind, string>> = {
  prChangesRequested: 'your agents’ pull requests',
  prNewPush: 'pull requests your agents reviewed',
};

/** When a clock fires, `Weekdays 09:00`, unless its source's name says so already, and the time zone it keeps to. */
function clockTimes({ name, config }: IntakeSource): string[] {
  const times = typeof config.cron === 'string' && config.cron.trim() !== '' ? cronWords(config.cron) : 'no times set';
  const zone = typeof config.tz === 'string' && config.tz.trim() !== '' ? [config.tz.trim()] : [];
  return name.toLowerCase().includes(times.toLowerCase()) ? zone : [times, ...zone];
}

/** Where a source takes its items from: its kind, when a clock fires, the repos, teams or pull requests it polls and how often. */
export function sourceLine(source: IntakeSource): string {
  if (source.kind === 'clock') return [SOURCE_NAMES.clock, ...clockTimes(source)].join(' · ');
  const watched = PULL_REQUESTS_WATCHED[source.kind];
  const polled = source.kind === 'github' || watched !== undefined ? strings(source.config.repos) : source.kind === 'linear' ? strings(source.config.teams) : null;
  if (polled === null) return SOURCE_NAMES[source.kind];
  const what = polled.length > 0 ? [polled.join(', ')] : watched === undefined ? [] : [watched];
  return [SOURCE_NAMES[source.kind], ...what, 'every min'].join(' · ');
}

/** What frees a limit's slot, as its card says it. */
const FREES_WORDS: Record<string, string> = {
  finished: 'Frees as its agent finishes',
  huddleClosed: 'Frees as its huddle closes',
  turnEnded: 'Frees as its agent’s turn ends',
};

/** A limit's counts on one line, `6 at a time · 3 an hour`, and what frees a slot on the next. */
export function limitLines(config: IntakeLimitConfig): { counts: string; frees: string } {
  const count = (value: unknown, words: string) => (typeof value === 'number' ? [`${value} ${words}`] : []);
  const counts = [...count(config.atATime, 'at a time'), ...count(config.perHour, 'an hour'), ...count(config.perDay, 'a day')];
  const frees = typeof config.freesWhen === 'string' && config.freesWhen in FREES_WORDS ? config.freesWhen : 'finished';
  return { counts: counts.length === 0 ? 'No limit set' : counts.join(' · '), frees: FREES_WORDS[frees]! };
}

/** What a limit holds, in words: how many are running, and how many wait and which goes next; null while it holds nothing or isn't read. */
export function limitNow(state: Pick<IntakeLimitState, 'slots' | 'waiting'> | undefined): { running: string; waiting: string | null } | null {
  if (state === undefined || (state.slots.length === 0 && state.waiting.length === 0)) return null;
  const next = state.waiting[0];
  return { running: `Running now: ${state.slots.length}`, waiting: next === undefined ? null : `${state.waiting.length} waiting, next is ${next.title}` };
}

/**
 * How a flow stands, for the chip by its name: the one state that says most. `pause` is what usage pacing holds of it: a
 * flow held for usage never reads live, but one that wouldn't run anyway says why it wouldn't. Blanks left to fill come
 * before either pause, as its items have nowhere to come from or go.
 */
export function laneStatus(
  { draft, paused, graph }: { draft: boolean; paused: boolean; graph: IntakeGraph },
  pause: UsagePause | null,
): { state: 'draft' | 'unset' | 'paused' | 'usage' | 'live'; text: string } {
  if (draft) return { state: 'draft', text: 'draft' };
  if (blanksOf(graph).length > 0) return { state: 'unset', text: 'not set up' };
  if (paused) return { state: 'paused', text: 'paused' };
  if (pause !== null) return { state: 'usage', text: usagePauseText(pause) };
  return { state: 'live', text: 'live' };
}
