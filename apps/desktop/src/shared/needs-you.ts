import { asksToRemove, needsYouKind, needsYouNow, needsYouReading, waitsOnUser, type Agent, type AgentStepsWait, type NeedsYouKind, type NeedsYouShows, type PermissionPrompt } from '@agent-board/daemon/protocol';
import { isOpenPullRequest } from '@agent-board/daemon/gate-rules';
import { ago } from '@agent-board/daemon/text-words';
import { stepsLeftWords } from '@agent-board/daemon/request-words';

// The daemon's too, whose notifications say the same.
export { askAnsweredElsewhere, stepsLeftWords, stepsWaitKey, toolSummary } from '@agent-board/daemon/request-words';

/** An agent in the needs-you inbox, and why it is there. */
export interface NeedsYouEntry {
  agent: Agent;
  kind: NeedsYouKind;
  /** When it began asking: its first permission prompt, its question or plan, its flag, or its turn's end. */
  since: string;
}

/**
 * The needs-you inbox, oldest first (`needsYouKind`): what agents asked for (permission prompts, questions, plans and
 * flags to the user) and, with `turns`, every live agent waiting at its prompt too.
 */
export function needsYouEntries(agents: readonly Agent[], shows: NeedsYouShows): NeedsYouEntry[] {
  const entries: NeedsYouEntry[] = [];
  for (const agent of agents) {
    const reading = needsYouReading(agent, shows);
    if (reading !== null) entries.push({ agent, kind: reading.kind, since: reading.since });
  }
  return entries.sort((a, b) => a.since.localeCompare(b.since));
}

/** Whether `entry` is something its agent asks of the user: anything but an agent that only ended its turn. */
export const isAsk = (entry: NeedsYouEntry): boolean => entry.kind !== 'turn';

/** Why a row is in the inbox: a needs-you request, changes ready to accept, or a problem. */
export type NeedsYouRowKind = NeedsYouKind | 'accept' | 'problem';

/** A row of the inbox: one agent, why it is there, and since when. */
export interface NeedsYouRow {
  agent: Agent;
  kind: NeedsYouRowKind;
  since: string;
}

/** What answering a row takes: one click, reading first, or a step outside the app (a command the user runs). */
export type NeedsYouEffort = 'one' | 'read' | 'out';

/** Each row kind's effort, before a command its agent carries (`AgentFlag.run`) moves a flag or a problem outside. */
const EFFORTS: Record<NeedsYouRowKind, Exclude<NeedsYouEffort, 'out'>> = {
  permission: 'one',
  asks: 'one',
  flagged: 'one',
  turn: 'one',
  todo: 'one',
  problem: 'one',
  plan: 'read',
  steps: 'read',
  accept: 'read',
};

/**
 * What answering `row` takes: `one` click (allow, pick an answer, open it), `read` first (a plan, a set of questions,
 * changes to accept), or `out`, a step outside the app: a flag or a problem whose agent names a command to run.
 */
export function needsYouEffort(row: Pick<NeedsYouRow, 'agent' | 'kind'>): NeedsYouEffort {
  const outside = (row.kind === 'flagged' || row.kind === 'problem') && row.agent.flag?.run !== undefined;
  return outside ? 'out' : EFFORTS[row.kind];
}

/** A crashed or stuck agent: one that failed, one a restart stopped, or one at its usage limit. */
export function isProblem(agent: Pick<Agent, 'state' | 'endedAt'>): boolean {
  return (agent.state === 'failed' && agent.endedAt !== null) || agent.state === 'stopped-by-restart' || agent.state === 'rate-limited';
}

/**
 * The key a failed agent's problem is dismissed by: the agent and when it ended, so a later failure of the same agent
 * is listed again. Undefined for a problem that can't be dismissed: one a restart stopped or at its usage limit stays
 * listed until it is got going again.
 */
export function problemKey(agent: Pick<Agent, 'sessionId' | 'state' | 'endedAt'>): string | undefined {
  return agent.state === 'failed' && agent.endedAt !== null ? `${agent.sessionId}@${agent.endedAt}` : undefined;
}

/**
 * What Dismiss on `row` clears, for a request that isn't real: its agent's flag to the user, or a failed agent's
 * problem (`problemKey`). Undefined for any other row, a question's being its Skip, and for a flag that goes only once
 * answered: Claude's trust screen, or a message not yet delivered, which the daemon refuses to dismiss.
 */
export function dismissal(row: Pick<NeedsYouRow, 'agent' | 'kind'>): 'flag' | 'problem' | undefined {
  const { agent } = row;
  if (row.kind === 'problem') return problemKey(agent) === undefined ? undefined : 'problem';
  if (row.kind !== 'flagged' || agent.flag?.to !== 'user') return undefined;
  return agent.trustFolder === null && agent.undelivered.length === 0 ? 'flag' : undefined;
}

/**
 * Whether an agent's changes wait for the user to accept: an open pull request of a branch it owns, while it sits at
 * its prompt or has ended, asking for nothing. A crew member's go to its orchestrator, which takes its changes.
 */
export function readyToAccept(agent: Agent, shows: NeedsYouShows): boolean {
  if (needsYouKind(agent, shows) !== null || isProblem(agent) || agent.ledBy !== null) return false;
  if (!agent.ownsWorktree || agent.plainFolder || agent.branch === '') return false;
  const between = agent.endedAt !== null || agent.state === 'idle' || agent.state === 'waiting';
  return between && agent.pullRequests.some(isOpenPullRequest);
}

/**
 * Whether an accept clicked on `clicked` still stands when its moment comes, read from `now`, the agent as it is then:
 * still ready to accept, and no turn finished since. A reply sent meanwhile means the user wants more, not the merge.
 */
export function stillReadyToAccept(clicked: Pick<Agent, 'finishedAt'>, now: Agent | undefined, shows: NeedsYouShows): boolean {
  return now !== undefined && readyToAccept(now, shows) && now.finishedAt === clicked.finishedAt;
}

/** The requests (`needsYouEntries`), then each agent's changes ready to accept or its problem not dismissed, unsorted. */
function requestRows(agents: readonly Agent[], shows: NeedsYouShows, dismissed: ReadonlySet<string>): NeedsYouRow[] {
  const rows: NeedsYouRow[] = [...needsYouEntries(agents, shows)];
  for (const agent of agents) {
    if (readyToAccept(agent, shows)) rows.push({ agent, kind: 'accept', since: agent.workFinishedAt ?? agent.finishedAt ?? agent.createdAt });
    else if (needsYouKind(agent, shows) === null && isProblem(agent) && !dismissed.has(problemKey(agent) ?? '')) rows.push({ agent, kind: 'problem', since: agent.endedAt ?? agent.finishedAt ?? agent.createdAt });
  }
  return rows;
}

/** One section of the inbox, by what answering its rows takes (`needsYouEffort`), with its rows oldest first. */
export interface NeedsYouEffortSection {
  id: NeedsYouEffort;
  title: string;
  rows: NeedsYouRow[];
}

/** The inbox's sections by what a request takes, in their order. */
export const EFFORT_SECTIONS: readonly Omit<NeedsYouEffortSection, 'rows'>[] = [
  { id: 'one', title: 'One click' },
  { id: 'read', title: 'Read, then decide' },
  { id: 'out', title: 'Outside the app' },
];

/**
 * The inbox by what each request takes: One click, Read, then decide, and Outside the app, in that order, each
 * oldest first, with no empty section. An agent is listed once, under what it asks for first. A failed agent's problem
 * the user dismissed (`dismissed`, by `problemKey`) isn't listed. The requests are `needsYouEntries` exactly; the changes
 * and problems aren't requests, so they count toward no badge and raise no notification. What agents alerted is done is
 * listed apart.
 */
export function needsYouEffortSections(agents: readonly Agent[], shows: NeedsYouShows, dismissed: ReadonlySet<string> = new Set()): NeedsYouEffortSection[] {
  const rows = requestRows(agents, shows, dismissed).sort((a, b) => a.since.localeCompare(b.since));
  return EFFORT_SECTIONS.map((section) => ({ ...section, rows: rows.filter((row) => needsYouEffort(row) === section.id) })).filter((section) => section.rows.length > 0);
}

/** The agents in the needs-you inbox, oldest first. */
export function needsYou(agents: readonly Agent[], shows: NeedsYouShows): Agent[] {
  return needsYouEntries(agents, shows).map((entry) => entry.agent);
}

/** How many agents need the user now: those in the inbox whose ask they haven't opened the session of yet. */
export function unseenCount(agents: readonly Agent[], shows: NeedsYouShows): number {
  return agents.filter((agent) => needsYouNow(agent, shows)).length;
}

/** The agent's prompts the inbox can still answer: the daemon holds their hooks. */
export function heldPrompts(agent: Agent): PermissionPrompt[] {
  return agent.permissions.filter((prompt) => prompt.heldUntil !== null);
}

/**
 * Whether a prompt waits for the user on the board alone: its harness's terminal shows no prompt until the user answers
 * here or asks to answer there. It has no countdown.
 */
export const waitsOnBoard = (prompt: PermissionPrompt): boolean => prompt.untilAnswered === true && prompt.heldUntil !== null;

/** What a tile and a terminal say of an agent one of whose prompts waits on the board alone (`waitsOnBoard`). */
export const WAITS_IN_NEEDS_YOU = 'for your answer in Needs you';

/**
 * Whether the inbox's row for the agent shows a time that moves on: a held prompt's countdown, a wait's "since", a
 * flag's age, or how long a remove ask still waits (one no call waits on too, though the agent isn't waiting for it).
 */
export function rowTicks(agent: Agent): boolean {
  return heldPrompts(agent).length > 0 || waitsOnUser(agent) || asksToRemove(agent) || agent.flag !== null;
}

/** Whole seconds, rounded up, until a held prompt's hold lapses to the terminal; 0 once it has. */
export function secondsLeft(prompt: PermissionPrompt, now: number): number {
  return prompt.heldUntil === null ? 0 : Math.max(0, Math.ceil((Date.parse(prompt.heldUntil) - now) / 1000));
}

/** What an agent waiting on a steps card asks, in a line: its set's questions left, or the user's to-do it waits on. */
export function stepsWaitLine(wait: AgentStepsWait): string {
  if (wait.kind === 'todo') return `Waits on your to-do: ${wait.text}`;
  const left = stepsLeftWords(wait);
  // The count first, so it survives a tile cutting the line short.
  return `${left[0]!.toUpperCase()}${left.slice(1)} · “${wait.title}”`;
}

/** How long ago `at` was, roughly: "just now", "4 min ago", "2 h ago", "3 d ago". */
export function sinceText(at: string, now: number): string {
  return ago(at, now, 'inbox');
}

/**
 * How long until `sinceText(at, …)` reads differently from what it reads at `now`, ms: the next whole minute since
 * `at`, at which its minutes, hours or days can turn over (and never between two). From before `at`, as a clock behind
 * the daemon's sees it, that is a minute after `at`.
 */
export function sinceTextChangesIn(at: string, now: number): number {
  const elapsed = now - Date.parse(at);
  // A time that doesn't parse reads the same ever after: look again in a minute, never at once.
  if (!Number.isFinite(elapsed)) return 60_000;
  return elapsed < 0 ? 60_000 - elapsed : 60_000 - (elapsed % 60_000);
}

/**
 * Calls `onTick` with the time now at once, and again each time `sinceText(at, …)` would read differently, until the
 * returned stop is called: the clock behind a line that says how long ago `at` was.
 */
export function startSinceClock(at: string, onTick: (now: number) => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const tick = () => {
    const now = Date.now();
    onTick(now);
    timer = setTimeout(tick, sinceTextChangesIn(at, now));
  };
  tick();
  return () => clearTimeout(timer);
}

/**
 * How much longer a question or plan waits for the user, until `expiresAt`: "28 more minutes", rounded up,
 * then the seconds of its last minute.
 */
export function waitLeft(expiresAt: string, now: number): string {
  const seconds = Math.ceil((Date.parse(expiresAt) - now) / 1000);
  if (seconds <= 0) return 'no longer';
  if (seconds < 60) return `${seconds} more second${seconds === 1 ? '' : 's'}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} more minute${minutes === 1 ? '' : 's'}`;
}

/** How many need the user, in words: "1 needs you", "3 need you". */
export const needWords = (count: number): string => `${count} need${count === 1 ? 's' : ''} you`;
