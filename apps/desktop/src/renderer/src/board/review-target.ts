// What a reviewer started from a zone's New agent dialog reviews: another agent's branch, in that agent's repo.
import type { Agent, SpawnAgentParams, Zone } from '@agent-board/daemon/protocol';
import type { RepoValue } from './RepoField';

/** The agents whose branches it can review: in the zone, or of its repo (any, with no zone), with a branch, newest first. */
export function reviewable(zone: Zone | undefined, agents: readonly Agent[]): Agent[] {
  return agents.filter((agent) => agent.branch !== '' && (zone === undefined || agent.zoneId === zone.id || agent.repoRoot === zone.repoRoot)).reverse();
}

/** What the user has picked of where a new agent starts. */
export interface PlacePicks {
  /** The repo picked: what every role but a reviewer's starts in, whatever is reviewed meanwhile. */
  repo: RepoValue;
  /** The branch to cut from, or to review, as typed: '' for the one checked out. */
  base: string;
  /** What a reviewer reviews: an agent, by session id, or '' for a branch of the repo's own. */
  review: string;
  /** The repo whose own branch is reviewed, kept apart from the one picked, which has no branch to review. */
  branchRepo?: string;
}

/** One pick: a repo, a branch typed, or what to review. */
export type PlacePick = { repo: RepoValue } | { base: string } | { review: string };

interface PlaceOptions {
  /** In a group, or no zone, where the repo is picked: a repo zone's agent works in its own. */
  group: boolean;
  candidates: readonly Agent[];
}

/** The picks once `pick` is made. A repo picked by hand is the user's, and ends any kept for a review. */
export function pickPlace(picks: PlacePicks, pick: PlacePick, options: PlaceOptions): PlacePicks {
  if ('base' in pick) return { ...picks, base: pick.base };
  if ('repo' in pick) return { ...picks, repo: pick.repo, base: pick.repo.kind === 'folder' ? (pick.repo.branch ?? '') : '', branchRepo: undefined };
  if (pick.review !== '') return { ...picks, review: pick.review, branchRepo: undefined };
  const { ownBranch, reviewed } = startPlace(picks, { ...options, reviewing: true });
  // With no repo picked that has a branch, it is a branch of the repo shown: the agent's.
  return ownBranch || reviewed === undefined ? { ...picks, review: '' } : { ...picks, review: '', base: '', branchRepo: reviewed.repoRoot };
}

/**
 * The repo to show once the recent folders arrive: the last one used. None where something has settled it already: the
 * group's own repo or folder, one the user picked, a branch being reviewed, or a start under way, which is for the repo
 * shown as it was made.
 */
export function lastUsedRepo(
  lastUsed: { path: string; branch: string | null } | undefined,
  settled: { starting: boolean; byUser: boolean; byGroup: boolean; byReview: boolean },
): RepoValue | undefined {
  if (lastUsed === undefined || Object.values(settled).some(Boolean)) return undefined;
  return { kind: 'folder', path: lastUsed.path, branch: lastUsed.branch };
}

/**
 * Where a new agent starts: the repo shown, whether that has a branch of its own to review, and the agent whose branch
 * a reviewer reviews (none for the repo's own). With no repo that has one, that is the newest agent until one is picked.
 */
export function startPlace(
  { repo: picked, review, branchRepo }: PlacePicks,
  { reviewing, group, candidates }: PlaceOptions & { reviewing: boolean },
): { repo: RepoValue; ownBranch: boolean; reviewed: Agent | undefined } {
  const repo: RepoValue = reviewing && branchRepo !== undefined ? { kind: 'folder', path: branchRepo, branch: null } : picked;
  const ownBranch = !group || repo.kind === 'folder';
  const reviewed = reviewing ? (candidates.find((agent) => agent.sessionId === review) ?? (ownBranch ? undefined : candidates[0])) : undefined;
  return { repo, ownBranch, reviewed };
}

/**
 * The spawn's branch to review and repo, for `reviewed`: its branch, checked out of its own repo, which a zone may not
 * share (an agent dragged in keeps its repo). Its zone's own repo needs no naming. With none picked, the zone's repo's
 * checked-out branch.
 */
export function reviewSpawn(zone: Zone | undefined, reviewed: Agent | undefined): Pick<SpawnAgentParams, 'baseBranch' | 'baseAgent' | 'repo'> {
  if (reviewed === undefined) return {};
  // The agent too, so a reviewer of a huddle's agent goes inside that huddle, as from `agent-board new --base agent:<ref>`.
  const base = { baseBranch: reviewed.branch, baseAgent: reviewed.sessionId };
  return reviewed.repoRoot === zone?.repoRoot ? base : { ...base, repo: { path: reviewed.repoRoot } };
}
