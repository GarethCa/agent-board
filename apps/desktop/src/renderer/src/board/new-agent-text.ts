// What the New agent pop-up's Name box and chips read, from what is picked and typed.
import { shortIssueId, type Agent, type PrefabMember } from '@agent-board/daemon/protocol';
import { HARNESSES } from '../harness';
import { modelLabel, type AgentSetup } from './AgentSetup';
import type { PickedIssue } from './IssuePicker';
import { parseEnvLines } from './launch-env';
import type { SheetKind } from './new-agent-kind';
import { repoName } from './tiles';

/** The Name box's placeholder: what the agent is called when it is left empty. */
export function namePlaceholder({ kind, role, issue }: { kind: SheetKind; role: string | null; issue: PickedIssue | undefined }): string {
  const named = issue !== undefined ? `${shortIssueId(issue)} and its title` : kind === 'huddle' && role !== null ? 'a number like huddle-2' : "the task's first line";
  return `Optional name. If empty, ${named}`;
}

/**
 * The same for a crew, whose name goes to the agent that starts on its prompt: without one it has the prefab's, if any.
 * `ticket` is what is typed for its ticket, '' for nothing.
 */
export function crewNamePlaceholder(first: Pick<PrefabMember, 'name' | 'brief'> | undefined, ticket: string): string {
  const unnamed = ticket.trim() !== '' ? 'its ticket' : (first?.brief ?? '').trim() === '' ? "the prompt's first line" : "its brief's first line";
  return `Optional name. If empty, ${first?.name?.trim() || unnamed}`;
}

/** The agent, and its model unless it is the agent's own default: `Claude · Opus`. */
export const agentText = ({ harness, model }: Pick<AgentSetup, 'harness' | 'model'>): string =>
  model === '' ? HARNESSES[harness].label : `${HARNESSES[harness].label} · ${modelLabel(model)}`;

/** What a chip reads; `code` where it is the branches alone (`main → my-branch`), to be drawn as code, not a sentence that names one. */
interface PlaceText {
  text: string;
  /** The same in fewer words, where words stand round a name. */
  short?: string;
  code: boolean;
}

/** The new branch and what it is cut from, as typed. */
export function branchText(base: string, branch: string): PlaceText {
  const from = base.trim() || 'HEAD';
  const to = branch.trim();
  return to === '' ? { text: `New branch from ${from}`, short: `From ${from}`, code: false } : { text: `${from} → ${to}`, code: true };
}

/** What a reviewer reviews: the branch of the agent picked, else a branch of the repo's, its checked-out one unless typed. */
export function reviewsText(agent: Pick<Agent, 'name' | 'branch'> | undefined, branch: string): PlaceText {
  if (agent !== undefined) return { text: `Reviews ${agent.name} · ${agent.branch}`, code: false };
  const typed = branch.trim();
  return { text: `Reviews ${typed || "the repo's checked-out branch"}`, code: false };
}

/** Where a review starts: in the reviewed agent's own repo, named when it isn't `shown`: a repo zone's, which has no chip to give another. */
export const reviewNote = (agent: Pick<Agent, 'repoRoot'> | undefined, shown: string | null | undefined): string =>
  agent === undefined || agent.repoRoot === shown
    ? 'It starts on a detached checkout of that branch, in a worktree of its own.'
    : `Starts in ${repoName(agent.repoRoot)}, the reviewed agent's own repo, on a detached checkout of that branch in a worktree of its own.`;

/** Where an orchestrator works: the repo's own checkout, or a worktree like any agent. */
export type Checkout = 'main' | 'worktree';

/** Where an orchestrator works, and the branches typed for a new worktree: undefined where none can be. */
export function checkoutText(checkout: Checkout, branches: { base: string; branch: string } | undefined): PlaceText {
  if (checkout === 'main') return { text: 'In the main checkout', code: false };
  const base = branches?.base.trim() ?? '';
  if (branches !== undefined && branches.branch.trim() !== '') return branchText(base, branches.branch);
  return base === '' ? { text: 'In a new worktree', code: false } : { text: `In a new worktree from ${base}`, short: `Worktree from ${base}`, code: false };
}

/** How many launch settings are typed, counting a line that can't be read. */
export function launchCount(text: string): number {
  const read = parseEnvLines(text);
  if ('env' in read) return Object.keys(read.env).length;
  return text.split('\n').filter((line) => line.trim() !== '' && !line.trim().startsWith('#')).length;
}
