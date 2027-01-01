// Why a change to a flow wasn't saved, in plain words on the step it is about, with the fix that takes one press. The
// daemon's refusals are written for agents, with ids and field names in them: each is turned into words here, and one
// not known is said plainly too, never shown as it came. Pure, so every message is unit-tested.
import type { IntakeDeciderNode, IntakeGraph, IntakeNode, IntakeSource } from '@agent-board/daemon/protocol';
import { joinSteps, withYourOk } from './flow-board-edit';
import { answersOf } from './flow-board-words';

/** Why a save was refused, and where. */
export interface SaveProblem {
  /** What happened, in a few words. */
  title: string;
  /** What it means, and what to do about it. */
  text: string;
  /** Someone saved the flow after the version the change was made to: it is read again, not overwritten. */
  conflict: boolean;
  /** The source or step it is about, when it is about one of the graph's; else it is the flow's. */
  stepId: string | null;
  /** The lines out of that step to join somewhere else, when that fixes it. */
  fix: LinesFix | null;
}

/** Lines out of step `from` that need a step to go to: those of `answers`, null for a source's or a limit's only one. */
export interface LinesFix {
  from: string;
  answers: readonly (string | null)[];
}

/** A problem's words in one line, for a toast or a lane. */
export const problemLine = ({ title, text }: Pick<SaveProblem, 'title' | 'text'>): string => `${title}. ${text}`;

/** What the one-press fix says it does. */
export const FIX_LABEL = 'Join to Your approval';
export const PICK_LABEL = 'Pick another step';
/** What picking another step says it does: with more than one line to join, which one it is for. */
export const pickLabel = ({ answers: [first, ...more] }: LinesFix): string => (first == null || more.length === 0 ? PICK_LABEL : `Pick a step for “${first}”`);
/** Said under every problem shown on a step. */
export const NOT_SAVED = 'Your change is saved once this is fixed.';

/** `graph` with each of `fix`'s lines going to step `to`; null when one can't. */
export const joinLines = (graph: IntakeGraph, fix: LinesFix, to: string): IntakeGraph | null =>
  fix.answers.reduce<IntakeGraph | null>((before, answer) => before && joinSteps(before, fix.from, to, answer), graph);

/** `graph` with each of `fix`'s lines going to its Your approval, made if it has none: there an item waits for the user. */
export function joinYourOk(before: IntakeGraph, fix: LinesFix): IntakeGraph | null {
  const { graph, yourOk } = withYourOk(before);
  return joinLines(graph, fix, yourOk);
}

type Step = IntakeSource | IntakeNode;
type Words = Pick<SaveProblem, 'title' | 'text'> & { fix?: LinesFix };

const stepOf = (graph: IntakeGraph, id: string): Step | undefined => graph.sources.find((source) => source.id === id) ?? graph.nodes.find((node) => node.id === id);
const isDecider = (graph: IntakeGraph, step: Step): step is IntakeDeciderNode => !graph.sources.some((source) => source === step) && step.kind !== 'limit' && step.kind !== 'outcome';

/** Whether a source takes only issues: a GitHub one may take pull requests too. */
const onlyIssues = ({ kind, config }: IntakeSource) => kind === 'linear' || (kind === 'github' && config.pulls !== true);
const onlyPullRequests = ({ kind }: IntakeSource) => kind === 'prChangesRequested' || kind === 'prNewPush';

/** What comes in to the flow, as its steps speak of it: issues or pull requests, when that is all it takes. */
function itemsOf({ sources }: IntakeGraph): string {
  if (sources.length === 0) return 'Items';
  if (sources.every(onlyIssues)) return 'Issues';
  return sources.every(onlyPullRequests) ? 'Pull requests' : 'Items';
}

/** The lines out of `step` whose next step `broken` finds wrong: by answer, undefined where one has no line. */
function linesOf(graph: IntakeGraph, step: Step, broken: (to: string | undefined) => boolean): LinesFix {
  if (!isDecider(graph, step)) return { from: step.id, answers: [null] };
  const answers = answersOf(step);
  return { from: step.id, answers: (answers.length === 0 ? ['otherwise'] : answers).filter((answer) => broken(Object.hasOwn(step.next, answer) ? step.next[answer] : undefined)) };
}

/** `fix`'s lines go nowhere: which, and what joining them does. */
function nowhere(graph: IntakeGraph, fix: LinesFix, why: string): Words | null {
  const [first, ...more] = fix.answers;
  if (first === undefined) return null;
  const items = itemsOf(graph);
  const who = first === null ? `${items} have` : more.length === 0 ? `“${first}” has` : `“${first}” and ${more.length} more have`;
  return { title: `${who} nowhere to go from here`, text: `${why} Join to Your approval, and ${items.toLowerCase()} that get this far wait for you there.`, fix };
}

const gone = (graph: IntakeGraph) => (to: string | undefined) => to !== undefined && !graph.nodes.some((node) => node.id === to);
// Read from outside, a line may hold what is no step's id at all.
const unjoined = (to: unknown) => typeof to !== 'string' || to === '';

/** A refusal of a step whose settings, name or answers look like they hold a secret. The daemon says where, never the secret. */
const SECRET = / (?:is named as a secret is|looks like it holds an? [a-z ]+): a flow keeps every version /i;
const SECRET_WORDS: Words = {
  title: 'This looks like it holds a secret',
  text: 'A flow keeps every version of its steps, so a password or token can’t go in one. Take it out, or delete this step and add it again. If it was saved before, replace it where it came from: older versions keep it.',
};

/** A refusal about a step, by the words after the daemon's name for it, and what to say instead. */
const ON_STEP: readonly [RegExp, (graph: IntakeGraph, step: Step, match: RegExpExecArray) => Words | null][] = [
  [SECRET, () => SECRET_WORDS],
  [/^(?:'s line ".*")? goes to .*, which is no step of the flow$/s, (graph, step) => nowhere(graph, linesOf(graph, step, gone(graph)), 'The step that came next is gone.')],
  [/^ needs at least one line out|^ must name the step its items go to first$|^ is a limit: it has one line out|^ is a router: it needs an otherwise row|^ is a router: its row ".*" needs a line out|^'s line ".*" must name the step it goes to$/s, (graph, step) => nowhere(graph, linesOf(graph, step, unjoined), 'Nothing comes next yet.')],
  [
    /^ is a router: its line "(.*)" must go to an outcome/s,
    (_graph, step, match) => ({
      title: `“${match[1]}” can’t go to that step`,
      text: 'A router sends items to where they end up: a queue, an agent, Your approval or Drop, or a limit in front of one.',
      fix: { from: step.id, answers: [match[1]!] },
    }),
  ],
  [/^ is a router: its line "(.*)" is no row's/s, (_graph, _step, match) => ({ title: `Nothing goes to “${match[1]}”`, text: 'No row of this router picks it. Delete its line, or add a row for it.' })],
  [/^ needs a name$/, () => ({ title: 'This needs a name', text: 'Give it one, so you can tell it from the others.' })],
  [/^'s name must not hold/, () => ({ title: 'This name can’t be used', text: 'It has ⟨ or ⟩ in it, which the board keeps for its own lines. Take them out.' })],
  [/^'s name is at most (\d+) characters$/, (_graph, _step, match) => ({ title: 'This name is too long', text: `Keep it to ${match[1]} characters.` })],
  [/^ needs an id of/, () => ({ title: 'This step can’t be saved as it is', text: 'Delete it, and add it again.' })],
  [/ must be one of /, () => ({ title: 'This has a setting the app doesn’t know', text: 'Open it and pick the setting again, or delete it and add a new one.' })],
  [/ is an outcome: it has no lines out$/, () => ({ title: 'Nothing can come after this', text: 'Items end here. Take out the line that leaves it.' })],
  [/'s config must be an object$/, () => ({ title: 'This step’s settings can’t be read', text: 'Delete it, and add it again.' })],
  [/'s config is at most (\d+) KB$/, (_graph, _step, match) => ({ title: 'This step holds too much', text: `Its settings can take ${match[1]} KB at most. Make them shorter.` })],
  [/ is a limit: its config needs/, () => ({ title: 'This limit has no limit yet', text: 'Set how many it lets through at a time, an hour or a day.' })],
  [/'s config has .*: a limit takes /s, () => ({ title: 'This limit has a setting it doesn’t use', text: 'Delete it, and add a new limit.' })],
  [/'s (atATime|perHour|perDay) must be a whole number from 1 to (\d+)$/, (_graph, _step, match) => ({ title: 'This limit’s number won’t work', text: `How many it lets through ${CAP_WORDS[match[1]!]} is a whole number from 1 to ${match[2]}.` })],
  [/'s stuckMinutes must be a whole number from 1 to (\d+)$/, (_graph, _step, match) => ({ title: 'This limit’s wait won’t work', text: `How long before an item counts as stuck is a whole number of minutes, from 1 to ${match[1]}.` })],
  [/'s answers are one line each, at most (\d+) characters$/, (_graph, _step, match) => ({ title: 'One of its answers is too long', text: `Keep each to one line of ${match[1]} characters.` })],
  [/ can't have an answer named /, () => ({ title: 'One of its answers can’t be used', text: 'Give that answer another name.' })],
  [/ lands in a zone that is gone/, () => ({ title: 'Its zone is gone', text: 'It was deleted. Delete this step and add one that goes to another zone, or ask an agent to point it at one.' })],
  [/ names the zone .*, which \d+ zones are called/s, () => ({ title: 'More than one zone has this name', text: 'It can’t tell which you mean. Rename one of those zones, then make the change again.' })],
  [/ names the queue .* but no zone/s, () => ({ title: 'It doesn’t say which zone its queue is in', text: 'Ask an agent to point it at the queue, or delete this step and add another.' })],
  [/ names the queue .*, which its zone has none of/s, () => ({ title: 'Its queue is gone', text: 'Its zone has no such queue. Add one with that name there, or delete this step and add another.' })],
  [/ names the queue .*, which \d+ of its zone's queues are called/s, () => ({ title: 'More than one queue has this name', text: 'It can’t tell which you mean. Rename one of those queues, then make the change again.' })],
  [/ sends to an agent that is gone/, () => ({ title: 'Its agent is gone', text: 'It was removed. Delete this step and add one for another agent, or ask an agent to point it at one.' })],
];

const CAP_WORDS: Record<string, string> = { atATime: 'at a time', perHour: 'an hour', perDay: 'a day' };

/** A refusal about the whole flow, and what to say instead. */
const ON_FLOW: readonly [RegExp, (match: RegExpExecArray) => Words][] = [
  [/^the flow's name looks like it holds an? /, () => ({ title: 'This name looks like it holds a secret', text: 'The name is kept with the flow and in its log. Give it another, and if this one was saved before, replace the secret where it came from.' })],
  [/^a flow has at most (\d+) (sources|steps)$/, (match) => ({ title: `A flow holds ${match[1]} ${match[2]} at most`, text: 'Take one out first, or start another flow.' })],
  [/^a flow board holds at most (\d+) /, (match) => ({ title: `A flow board holds ${match[1]} flows at most`, text: 'Delete one first, or make another flow board.' })],
  [/^two of the flow's sources and steps share the id /, () => ({ title: 'Two of its steps are mixed up', text: 'Undo, then add the step again.' })],
  [/^there is no intake flow /, () => ({ title: 'This flow was deleted', text: 'There is nothing left to save the change to.' })],
];
const UNKNOWN: Words = { title: 'This change can’t be saved', text: 'Try it again, and undo it if it still can’t be.' };

// The daemon's refusal of a save made to an older version. Its error code doesn't cross IPC, only its words: the
// daemon's own test pins them.
const CONFLICT = /^intake flow \S+ is at version \d+, not \d+: read it again/;
const LOOP = /^the flow loops: (.+); every item must end$/;
/** The daemon names a step `step <id>` or `source <id>`, and one that lands somewhere `<its name> (step <id>)`. */
const NAMED = /^(?:step|source) ([A-Za-z0-9][\w-]*)(.*)$/s;
const NAMED_END = /^.*? \(step ([A-Za-z0-9][\w-]*)\)( (?:lands|names|sends) .*)$/s;

/** The step a refusal names, and what it says of it. A step's name is the user's, and may read like the daemon's words. */
function namedStep(message: string, graph: IntakeGraph): { step: Step; said: string } | undefined {
  for (const node of graph.nodes) {
    const name = `${node.name.trim()} (step ${node.id})`;
    if (node.kind === 'outcome' && message.startsWith(`${name} `)) return { step: node, said: message.slice(name.length) };
  }
  for (const pattern of [NAMED, NAMED_END]) {
    const match = pattern.exec(message);
    const step = match === null ? undefined : stepOf(graph, match[1]!);
    if (step !== undefined) return { step, said: match![2]! };
  }
  return undefined;
}

/** What a refusal about the whole flow says in plain words, if it is one known. */
function flowWords(message: string): Words | undefined {
  for (const [pattern, words] of ON_FLOW) {
    const match = pattern.exec(message);
    if (match !== null) return words(match);
  }
  return undefined;
}

/** Why a change to no graph wasn't made, in plain words: where steps sit, or the steps in no flow. */
export function asideLine(message: string): string {
  const words = flowWords(message) ?? (SECRET.test(message) ? SECRET_WORDS : undefined);
  return words === undefined ? 'Try it again.' : problemLine(words);
}

/** The line that closes a loop, taken from the step it leaves: joined elsewhere, the loop is open. */
function loopProblem(graph: IntakeGraph, path: readonly string[]): (Words & { stepId: string }) | null {
  const back = path.at(-1);
  const step = stepOf(graph, path.at(-2) ?? '');
  const start = back === undefined ? undefined : stepOf(graph, back);
  if (step === undefined || start === undefined) return null;
  const fix = linesOf(graph, step, (to) => to === back);
  const [first] = fix.answers;
  if (first === undefined) return null;
  const items = itemsOf(graph);
  const from = first === null ? 'This step' : `“${first}”`;
  return { stepId: step.id, title: `${items} would go round and round`, text: `${from} leads back to ${start === step ? 'this step' : `“${start.name}”`}, so they never reach an end.`, fix };
}

/** What a refused save of `graph` says in plain words, the step it is about, and what fixes it. */
export function saveProblem(message: string, graph: IntakeGraph): SaveProblem {
  if (CONFLICT.test(message)) return { title: 'Someone else saved this flow first', text: 'It shows their version now, and your change was not saved.', conflict: true, stepId: null, fix: null };
  const problem = (words: Words, stepId: string | null): SaveProblem => ({ title: words.title, text: words.text, conflict: false, stepId, fix: words.fix ?? null });
  const loop = LOOP.exec(message);
  if (loop !== null) {
    const found = loopProblem(graph, loop[1]!.split(' → '));
    return problem(found ?? { title: 'Items would go round and round', text: 'Its steps lead back to each other. Join one of them to an end.' }, found?.stepId ?? null);
  }
  const named = namedStep(message, graph);
  if (named !== undefined) {
    const { step, said: refusal } = named;
    for (const [pattern, words] of ON_STEP) {
      const match = pattern.exec(refusal);
      const said = match === null ? null : words(graph, step, match);
      if (said !== null) return problem(said, step.id);
    }
    return problem(UNKNOWN, step.id);
  }
  return problem(flowWords(message) ?? UNKNOWN, null);
}
