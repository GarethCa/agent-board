// What an agent tile's footer shows, and what folds into its "+N" (the TileCompact mock). Pure, so the rules are
// unit-tested; HybridTile draws it.
import type { Agent, AgentRole, AgentSchedule, LinkedIssue, PullRequest, TakenJob } from '@agent-board/daemon/protocol';
import type { Effort, EffortPending } from '@agent-board/daemon/protocol';
import { EFFORT_LABELS, modelLabel, roleText } from './AgentSetup';
import { FULL_TILE, type TileShows } from './tile-shows';

export type TileBadge =
  /** The model it was started with, when not its harness's default. */
  | { kind: 'model'; model: string }
  /** Its reasoning effort (null for its harness's own), when set, or one it has yet to take (`pending`). */
  | { kind: 'effort'; effort: Effort | null; pending: EffortPending | null }
  /**
   * Its model and reasoning effort as one tag, when either is not its harness's own (the quiet tile). Max effort, the
   * one that spends the most, keeps a tag of its own (`effort`), so it is still easy to spot.
   */
  | { kind: 'setup'; model: string | null; effort: Effort | null; pending: EffortPending | null }
  /** The role it was started in, when it has one, and a custom role's name. */
  | { kind: 'role'; role: AgentRole; name: string | null }
  | { kind: 'issue'; issue: LinkedIssue }
  /** A job it holds from a queue, as a ticket: it never folds, as it is what the agent is doing. */
  | { kind: 'job'; taken: TakenJob }
  /** It says its work is finished (`Agent.workFinishedAt`): it handed off, or set its status done. */
  | { kind: 'finished'; at: string }
  /** A pull request of its own branch, or, `pushed`, of a branch it pushed to: shown, never acted on from it. */
  | { kind: 'pr'; pr: PullRequest; pushed?: true }
  | { kind: 'schedule'; schedule: AgentSchedule }
  | { kind: 'muted' }
  /** Its shell tabs' shells: one chip, however many. */
  | { kind: 'shells' };

export interface TileFooter {
  /** The badges the footer row shows, on one line. */
  shown: TileBadge[];
  /** The rest, one line each, for the "+N" chip's list. */
  folded: string[];
  /** What never had room, as the list draws it: the jobs past the first (as lines) and the pull requests past the second (to open). */
  overflow: { jobs: string[]; pullRequests: PullRequestBadge[] };
}

/** A pull request as a footer badge: its branch's, or one of a branch it pushed to. */
export type PullRequestBadge = Extract<TileBadge, { kind: 'pr' }>;

/** Pull requests shown as chips; more fold into the "+N". */
const MAX_PULL_REQUEST_CHIPS = 2;

/**
 * The tile's footer: its model, reasoning effort and role (none for the defaults and no role, so tiles without look as before), its
 * linked issue, the jobs it holds from queues as tickets, its first pull requests (its own branch's, else those of the branches it pushed to), its schedule, a mute's bell and its shells chip (when it
 * has `shells`) as badges, and the pull requests past those folded into a "+N", so the tile's head keeps its name
 * readable however much there is. A notice is no badge (the TileCompact mock folds it): it says why the agent stopped,
 * so the tile's body shows it. The quiet tile (`shows`) merges the model and effort into one tag and draws the bell
 * beside the name instead.
 */
export function tileFooter(agent: Agent, shells = 0, jobs: readonly TakenJob[] = [], shows: Pick<TileShows, 'setupApart' | 'mutedInFooter'> = FULL_TILE, { issueInAbout = false }: { issueInAbout?: boolean } = {}): TileFooter {
  const shown: TileBadge[] = [];
  const hasEffort = agent.effort !== null || agent.effortPending !== null;
  if (shows.setupApart) {
    if (agent.model !== null) shown.push({ kind: 'model', model: agent.model });
    if (hasEffort) shown.push({ kind: 'effort', effort: agent.effort, pending: agent.effortPending });
  } else if (agent.effort === 'max') {
    if (agent.model !== null) shown.push({ kind: 'setup', model: agent.model, effort: null, pending: null });
    shown.push({ kind: 'effort', effort: 'max', pending: agent.effortPending });
  } else if (agent.model !== null || hasEffort) {
    shown.push({ kind: 'setup', model: agent.model, effort: agent.effort, pending: agent.effortPending });
  }
  if (agent.role !== null) shown.push({ kind: 'role', role: agent.role, name: agent.roleName });
  // A huddle's chat drawn as its huddle has its issue's id in its about line, so not here as well.
  if (agent.issue !== null && !issueInAbout) shown.push({ kind: 'issue', issue: agent.issue });
  // The first job it holds rides on it as a ticket; any more fold into the "+N".
  if (jobs[0] !== undefined) shown.push({ kind: 'job', taken: jobs[0] });
  // Until its session's first hook, nothing else can apply: no work to finish, branch to put up, schedule to run or shell to open.
  if (isStarting(agent)) return { shown, folded: [], overflow: { jobs: [], pullRequests: [] } };
  if (agent.workFinishedAt !== null) shown.push({ kind: 'finished', at: agent.workFinishedAt });
  const pullRequests = pullRequestBadges(agent);
  shown.push(...pullRequests.slice(0, MAX_PULL_REQUEST_CHIPS));
  if (agent.schedule !== null) shown.push({ kind: 'schedule', schedule: agent.schedule });
  if (agent.muted && shows.mutedInFooter) shown.push({ kind: 'muted' });
  if (shells > 0) shown.push({ kind: 'shells' });

  const overflow = { jobs: jobs.slice(1).map((taken) => badgeLine({ kind: 'job', taken }, shells)), pullRequests: pullRequests.slice(MAX_PULL_REQUEST_CHIPS) };
  return { shown, folded: [...overflow.jobs, ...overflow.pullRequests.map((badge) => badgeLine(badge, shells))], overflow };
}

/** Its pull requests as badges, its branch's first, then those of the branches it pushed to. */
function pullRequestBadges(agent: Agent): PullRequestBadge[] {
  return [...agent.pullRequests.map((pr) => ({ kind: 'pr' as const, pr })), ...agent.pushedPullRequests.map((pr) => ({ kind: 'pr' as const, pr, pushed: true as const }))];
}

/** Whether the agent is still starting: its tile shows its start's steps, and only the badges that already apply. */
export function isStarting(agent: Agent): boolean {
  return agent.startup !== null && !agent.startup.failed;
}

/** A pull request's checks, in words. */
export function checksLabel(pr: PullRequest): string {
  return pr.checks === 'none' ? 'no checks' : `checks ${pr.checks}`;
}

/**
 * The most lines the footer takes; the badges that don't fit in it fold into the "+N". One, so a badge arriving (a pull
 * request) never takes a second line from the description above it and moves the rows of a fixed-size tile.
 */
export const FOOTER_LINES = 1;

/**
 * The order the footer's badges fold into the "+N" when they don't fit in its line (the mock leaves it open): the
 * shells chip, the schedule, the role before the reasoning effort before the model, the mute's bell, then pull requests, the later first. The issue
 * never folds: it is what the tile is for, and it is short. Nor does finished: it is what a lead looks for.
 */
const FOLD_ORDER: TileBadge['kind'][] = ['shells', 'schedule', 'role', 'effort', 'setup', 'model', 'muted', 'pr'];

/**
 * The order a huddle's Porthole or Shelf band folds when its row is full: the issue first, then its whiteboards (tabs of its
 * pop-up), then the pull request a ready-to-merge huddle is opened for. Its simulator on the board, an icon, never folds. Any other tile's folds its issue and pull request so
 * round a review's verdict, which stays; the "+N" gives way last of all (see `foldsPlus`), and its age never does.
 */
export const GLANCE_FOLD_RANK = { issue: 0, whiteboards: 1, pr: 2 } as const;

/** Where the chips beside the badges fold, after every badge (those rank from 0), the lower first: docs go before the review, and the flow that started it nearly last. */
export const EXTRA_FOLD_RANK = { docs: 100, whiteboards: 101, simulator: 102, plan: 103, review: 104, gate: 105, queued: 106, messages: 107, flow: 108, verdict: 109 } as const;

/** The indexes in `shown` of the badges that can fold, in the order they do. */
export function foldRanking(shown: TileBadge[]): number[] {
  return shown
    .map((badge, index) => ({ index, rank: FOLD_ORDER.indexOf(badge.kind) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank || b.index - a.index)
    .map(({ index }) => index);
}

/** What a badge says, in a line, for the "+N" chip's list once it has folded into it. */
export function badgeLine(badge: TileBadge, shells: number): string {
  switch (badge.kind) {
    case 'model':
      return `Model: ${modelLabel(badge.model)}`;
    case 'effort':
      return `Reasoning: ${badge.effort === null ? 'Default' : EFFORT_LABELS[badge.effort]}${badge.pending === null ? '' : badge.pending === 'after-turn' ? ', after this turn' : ', on restart'}`;
    case 'setup':
      return `Model and reasoning: ${setupText(badge)}`;
    case 'role':
      return `Role: ${roleText(badge.role, badge.name)}`;
    case 'issue':
      return `${badge.issue.id} ${badge.issue.title}`;
    case 'job':
      return `Its job from “${badge.taken.queueTitle}”: ${badge.taken.job.text}`;
    case 'finished':
      return 'Says its work is finished';
    case 'pr':
      return `${badge.pushed ? 'Pushed to ' : ''}#${badge.pr.number} ${badge.pr.title}: ${badge.pr.state}, ${checksLabel(badge.pr)}`;
    case 'schedule':
      return `Schedule: ${badge.schedule.cron}`;
    case 'muted':
      return 'Notifications muted';
    case 'shells':
      return `${shells} ${shells === 1 ? 'shell' : 'shells'}`;
  }
}

/** One child of the footer, as measured: a badge that can fold, the "+N" chip, a button shown only on hover, or something that stays. */
export type FooterItem =
  | { kind: 'badge'; width: number; rank: number }
  | { kind: 'plus'; width: number }
  | { kind: 'hover'; width: number }
  | { kind: 'fixed'; width: number };

/** How many lines `items` take in a row `available` wide, wrapping like the footer's flex row; one wider than it shrinks to it. */
function linesTaken(items: FooterItem[], available: number, gap: number): number {
  let lines = 1;
  let used = 0;
  for (const { width } of items) {
    const each = Math.min(width, available);
    if (used > 0 && used + gap + each > available) {
      lines += 1;
      used = each;
    } else used += (used > 0 ? gap : 0) + each;
  }
  return lines;
}

/**
 * How many of the footer's badges fold into the "+N" to keep it to `maxLines`: the lowest `rank`s go first, and the "+N"
 * takes its place once one ranked `plusFrom` or above has (`plusShown` when pull requests past the second are already in
 * it). Classic's "+N" holds every badge (`plusFrom` 0); a huddle's band folds its issue and whiteboards quietly, and
 * shows a "+N" only for its pull request. `items` are in the order the footer draws them. When even the fixed ones need more lines,
 * every badge folds.
 */
export function foldCount({ items, available, gap, maxLines, plusShown, plusFrom = 0 }: FooterFit): number {
  const badges = items.filter((item): item is Extract<FooterItem, { kind: 'badge' }> => item.kind === 'badge').sort((a, b) => a.rank - b.rank);
  for (let folded = 0; folded < badges.length; folded++) {
    const gone = new Set<FooterItem>(badges.slice(0, folded));
    const plus = plusShown || badges.slice(0, folded).some((badge) => badge.rank >= plusFrom);
    const kept = items.filter((item) => !gone.has(item) && (item.kind !== 'plus' || plus));
    if (linesTaken(kept, available, gap) <= maxLines) return folded;
  }
  return badges.length;
}

/**
 * Whether a review's verdict leaves out what follows its word (its count, or an answer's text): when the row is still too
 * long with its `folded` badges gone, and the "+N" that holds one of them in its place. So the pull request goes first, then
 * the count, then a Porthole or Shelf tile's "+N" (see `foldsPlus`).
 */
export function foldsDetail(fit: FooterFit, folded: number): boolean {
  return staysTooLong(fit, folded);
}

/**
 * Whether a Porthole or Shelf tile's "+N" gives way to its review's verdict: when the row is still too long without what
 * follows the verdict's word, `detail` wide. Only past that does the word shorten; the tile's own state and its time never do.
 */
export function foldsPlus(fit: FooterFit, folded: number, detail: number): boolean {
  return staysTooLong({ ...fit, available: fit.available + detail }, folded);
}

/** Whether the row takes more than its lines with its `folded` badges gone, and the "+N" in their place if one brings it. */
function staysTooLong({ items, available, gap, maxLines, plusShown, plusFrom = 0 }: FooterFit, folded: number): boolean {
  const badges = items.filter((item): item is Extract<FooterItem, { kind: 'badge' }> => item.kind === 'badge').sort((a, b) => a.rank - b.rank);
  const gone = new Set<FooterItem>(badges.slice(0, folded));
  const plus = plusShown || badges.slice(0, folded).some((badge) => badge.rank >= plusFrom);
  return linesTaken(items.filter((item) => !gone.has(item) && (item.kind !== 'plus' || plus) && item.kind !== 'hover'), available, gap) > maxLines;
}

/** A footer to fit: its items as measured, its room and gap, its lines, and when its "+N" shows (see `foldCount`). */
export type FooterFit = { items: FooterItem[]; available: number; gap: number; maxLines: number; plusShown: boolean; plusFrom?: number };

/** What a merged setup tag says: "Opus · High", "Opus", "High"; a reasoning effort still to come reads as coming, "High…". */
export function setupText(badge: Extract<TileBadge, { kind: 'setup' }>): string {
  const effort = badge.effort === null && badge.pending === null ? null : `${badge.effort === null ? 'Default' : EFFORT_LABELS[badge.effort]}${badge.pending === null ? '' : '…'}`;
  return [...(badge.model === null ? [] : [modelLabel(badge.model)]), ...(effort === null ? [] : [effort])].join(' · ');
}


/**
 * How the footer keeps to `maxLines`: whether its buttons shown only on hover give way, and how many badges then fold
 * into the "+N". A hover button keeps its spot while everything fits, so showing it moves nothing; when it doesn't fit,
 * it goes first and quietly (no "+N": what it does is in the tile's ⋯ too), so it never takes a badge's place.
 */
export function footerFold(fit: FooterFit): { hoverHidden: boolean; folded: number } {
  const folded = foldCount(fit);
  if (!fit.items.some((item) => item.kind === 'hover')) return { hoverHidden: false, folded };
  // With no badge to fold, a row too long still folds none: its own length says whether the button fits.
  const { items, available, gap, maxLines, plusShown } = fit;
  if (folded === 0 && linesTaken(items.filter((item) => item.kind !== 'plus' || plusShown), available, gap) <= maxLines) return { hoverHidden: false, folded };
  return { hoverHidden: true, folded: foldCount({ ...fit, items: fit.items.filter((item) => item.kind !== 'hover') }) };
}
