// What a Porthole or Shelf tile, and a crew's shelves, say about an agent: its status, one grey line, and at most one
// button. Pure, so it is unit-tested; the glance designs add their own words (`glance-tile.ts`).

import { continuesOnCredits, needsYouKind, permissionPrompt, planPending, questionPrompt, statusLine, type Agent, type NeedsYouShows } from '@agent-board/daemon/protocol';
import { humanStatus, standsOut, TILE_CUE_WORDS, type HumanStatus, type HumanStatusReading, type ImplementerFacts } from '@agent-board/daemon/human-status';
import { HARNESSES } from '../harness';
import { stepsWaitLine, toolSummary } from '../../../shared/needs-you';
import { clockWakes, exitedLine, frozenKind, wakeAct } from './paused';

/**
 * The tile's one button: what it does (`SimpleTileFrame` wires each kind to the board), its words, and whether it is filled.
 * Only one for an agent that needs the user is filled, so the board's filled buttons are the work waiting for them.
 */
export interface CalmAction {
  kind: 'open' | 'plan' | 'pull-request' | 'wake' | 'credits' | 'retry';
  label: string;
  prominent: boolean;
  /** Shown only while the tile is hovered or holds the focus: a scheduled agent's Wake now, as its clock wakes it anyway. */
  onHover?: true;
}

/** An agent's face: its status, a grey line of what it is doing or asks (null for nothing to say), and its button. */
export interface CalmFace {
  status: HumanStatus;
  /** Its status's word, when not the status's own: its cue's (Asks you, To review, Stopped), which nothing counts; Exited for one that exited on an error. */
  word?: string;
  line: string | null;
  action: CalmAction | null;
}

/**
 * What the tile says about `agent`. The line is what it asks, its flag, its notice, why it has its status, or the status
 * line it keeps, the first there is; never its name or its task again.
 */
export function calmFace(agent: Agent, shows: NeedsYouShows, implementer?: ImplementerFacts | null): CalmFace {
  const reading = humanStatus(agent, shows, implementer);
  // A cue that asks the user to look colours the tile as a need does, though nothing counts it.
  const shown: HumanStatus = standsOut(reading) ? 'needs-you' : reading.status;
  // Its clock wakes it by itself, paused between runs or ended: Scheduled, as one at its prompt for its clock is.
  const { status, detail } = shown !== 'needs-you' && clockWakes(agent) ? { status: 'scheduled' as const, detail: null } : { status: shown, detail: reading.detail };
  const cue = status === shown ? reading.cue : null;
  const word = cue !== null ? TILE_CUE_WORDS[cue].word : frozenKind(agent, shows) === 'exited' ? 'Exited' : undefined;
  return { status, ...(word === undefined ? {} : { word }), line: lineOf(agent, detail), action: actionOf(agent, shows, { status, cue }) };
}

function lineOf(agent: Agent, detail: string | null): string | null {
  const { startup } = agent;
  if (startup !== null) return startup.failed ? startup.output || `${HARNESSES[agent.harness].label} exited` : `Starting ${HARNESSES[agent.harness].label}…`;
  // A permission comes before questions: it is what Needs you lists the agent for.
  const prompt = permissionPrompt(agent) ?? questionPrompt(agent);
  // Claude's question tool's call reads as its questions, not as a tool it wants to use.
  if (prompt?.questions != null) return toolSummary(prompt);
  if (prompt !== undefined) return `${prompt.toolName}: ${toolSummary(prompt)}`;
  if (agent.ask !== null) return agent.ask.card !== null ? `On a steps card: ${agent.ask.question}` : agent.ask.question;
  if (planPending(agent)) return `Plan to review: ${agent.plan.title}`;
  // Loose: a record from an older daemon has no steps wait at all.
  if (agent.stepsWait != null) return stepsWaitLine(agent.stepsWait);
  if (agent.flag !== null) return agent.flag.reason;
  if (agent.notice !== null) return agent.notice;
  // Exited on an error, how and when: "Error (code 1) · 17:48".
  const exited = exitedLine(agent);
  if (exited !== undefined) return exited;
  if (detail !== null) return detail;
  return agent.status === null ? null : statusLine(agent.status);
}

function actionOf(agent: Agent, shows: NeedsYouShows, { status, cue }: Pick<HumanStatusReading, 'status' | 'cue'>): CalmAction | null {
  if (cue === 'asks-in-words') return filled('open', 'Answer');
  if (cue === 'pr-ready') return filled('pull-request', 'Review changes');
  if (status === 'needs-you') {
    const kind = needsYouKind(agent, shows);
    if (kind === 'permission') return filled('open', 'Review & allow');
    // Put on the board, it is answered on its card: the tile has no button for it.
    if (kind === 'asks') return agent.ask?.card != null ? null : filled('open', 'Answer');
    if (kind === 'plan') return filled('plan', 'Read the plan');
    return filled('open', 'Open');
  }
  if (agent.startup?.failed === true) return bordered('retry', 'Try again');
  const wake = wakeAct(agent);
  // Asleep, done or exited: Wake starts it again here, carrying on its conversation.
  if (wake === 'resume' || wake === 'restart') return bordered('wake', 'Wake');
  if (continuesOnCredits(agent)) return bordered('credits', 'Continue on credits');
  if (wake === 'run-now') return { kind: 'wake', label: 'Wake now', prominent: false, onHover: true };
  return null;
}

const filled = (kind: CalmAction['kind'], label: string): CalmAction => ({ kind, label, prominent: true });
const bordered = (kind: CalmAction['kind'], label: string): CalmAction => ({ kind, label, prominent: false });
