// What a blank flow board offers to start from: the sources that can start a flow, and whole ready-made flows. Each is
// a graph saved as a new flow; the settings it leaves out are the blanks the guide then asks for (`flow-blanks.ts`).
import { INSTRUCTION_TAG, type IntakeGraph, type IntakeNode, type IntakeSource, type IntakeSourceKind, type TrackerProvider } from '@agent-board/daemon/protocol';

/** Something a flow can start from, or a whole flow, as the blank board offers it. */
export interface FlowStart {
  id: string;
  /** Its name there, and the new flow's unless `flowName` is. */
  name: string;
  flowName?: string;
  /** What it does, in a line. */
  line: string;
  /** The tracker it reads, which must be connected before it brings anything in. */
  tracker?: TrackerProvider;
  graph: IntakeGraph;
}

const EMPTY: IntakeGraph = { sources: [], nodes: [] };

const yourOk: IntakeNode = { id: 'your-ok', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} };
/** The hold the instruction check sends to: tagged, so the user sees why; the shared Your OK stays untagged. */
const instructionHold: IntakeNode = { id: 'instruction-hold', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: { tag: INSTRUCTION_TAG } };

/**
 * `source` then `nodes`, with Looks like instructions? between them: what looks like instructions to an agent waits for
 * the user. The app puts one in any new flow without it; placed here, the flow keeps its own tagged hold for the check's
 * `yes`, apart from the plain Your OK that steps and the check's `no` use. Incidents has no step using the plain one,
 * but keeps it: a hold the user adds steps' lines to must not be the tagged one, which would head ordinary items as
 * instruction-like text.
 */
function checked(source: Omit<IntakeSource, 'next' | 'config'>, next: string, nodes: IntakeNode[]): IntakeGraph {
  const check: IntakeNode = { id: 'check', kind: 'function', name: 'Looks like instructions?', config: { builtin: 'looksLikeInstructions' }, next: { no: next, yes: instructionHold.id } };
  return { sources: [{ ...source, next: check.id, config: {} }], nodes: [check, ...nodes, yourOk, instructionHold] };
}

/** A flow of one source with a Your OK after it: each item waits for the user until they add steps between. */
const fromSource = (kind: IntakeSourceKind, id: string, name: string): IntakeGraph => checked({ id, kind, name }, yourOk.id, []);

/** The cards under "What should start this flow?". */
export const SOURCE_STARTS: readonly FlowStart[] = [
  { id: 'github', name: 'GitHub issues', line: 'A new issue in a repo you pick', tracker: 'github', graph: fromSource('github', 'issues', 'GitHub issues') },
  { id: 'linear', name: 'Linear tickets', line: 'A new ticket in a team you pick', tracker: 'linear', graph: fromSource('linear', 'tickets', 'Linear tickets') },
  { id: 'changes', name: 'Changes requested', line: 'Someone reviews one of your agents’ pull requests', tracker: 'github', graph: fromSource('prChangesRequested', 'changes', 'Changes requested') },
  { id: 'webhook', name: 'Anything else', flowName: 'Webhook', line: 'Any service that can send to a web address', graph: fromSource('webhook', 'webhook', 'Webhook') },
];

/** The whole flows beside the cards. */
export const FLOW_STARTERS: readonly FlowStart[] = [
  {
    id: 'issues-to-agents',
    name: 'GitHub issues to agents',
    line: 'Sort new issues, build the good ones one at a time',
    tracker: 'github',
    graph: checked({ id: 'issues', kind: 'github', name: 'GitHub issues' }, 'sort', [
      { id: 'sort', kind: 'quickAgent', name: 'Worth building?', config: {}, next: { yes: 'one', no: 'drop', unsure: yourOk.id } },
      { id: 'one', kind: 'limit', name: 'One at a time', config: { atATime: 1, freesWhen: 'finished' }, next: 'build' },
      { id: 'build', kind: 'outcome', name: 'An agent builds it', outcome: 'huddle', config: {} },
      { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
    ]),
  },
  {
    id: 'fix-changes',
    name: 'Fix requested changes',
    line: 'Wake the agent that wrote the pull request',
    tracker: 'github',
    graph: checked({ id: 'changes', kind: 'prChangesRequested', name: 'Changes requested' }, 'says', [
      { id: 'says', kind: 'rule', name: 'Says what to change?', config: { answers: [{ answer: 'yes', when: { field: 'body', test: 'exists' } }], otherwise: 'no' }, next: { yes: 'author', no: yourOk.id } },
      { id: 'author', kind: 'outcome', name: 'The agent that wrote it', outcome: 'message', config: { to: 'prAuthorAgent' } },
    ]),
  },
  {
    id: 'incidents',
    name: 'Incidents two at a time',
    line: 'Start on the serious ones, queue the rest',
    // A webhook: nothing brings items in from incident.io by itself yet.
    graph: checked({ id: 'incidents', kind: 'webhook', name: 'Incidents' }, 'serious', [
      { id: 'serious', kind: 'rule', name: 'Serious?', config: { answers: [{ answer: 'yes', when: { field: 'text', test: 'hasAnyOf', value: ['critical', 'major', 'sev1', 'sev2'] } }], otherwise: 'no' }, next: { yes: 'two', no: 'later' } },
      { id: 'two', kind: 'limit', name: 'Two at a time', config: { atATime: 2, freesWhen: 'finished' }, next: 'respond' },
      { id: 'respond', kind: 'outcome', name: 'An agent responds', outcome: 'huddle', config: {} },
      { id: 'later', kind: 'outcome', name: 'The rest', outcome: 'queue', config: {} },
    ]),
  },
  { id: 'empty', name: 'An empty flow', line: 'Nothing in it yet: add each step yourself', graph: EMPTY },
];
