/**
 * The security review an agent keeps in its worktree (`.agent-board/security-review-<issue>.md`), which whoever merges
 * its pull request reads there: no agent takes that worktree away while the pull request is open.
 */
import type { PullRequest, PullRequestRef } from '@agent-board/tracker';
import type { Agent } from './protocol.ts';
import { securityReviewsOf } from './review-files.ts';

/** At most this many pull requests are asked about for one agent: one with reviews of more keeps them all. */
const MAX_ASKED = 10;

/** Why a security review must stay. */
export interface SecurityReviewHold {
  /** The reason, to follow the agent's name: `it holds the security review of …`. */
  why: string;
  /** Its pull request is open, so waiting for the merge ends this. Else it couldn't be told, which waiting may not change. */
  isOpen: boolean;
}

export interface SecurityReviewOptions {
  /**
   * Every GitHub repo (`owner/repo`) the agent's pull requests may be in. Never one guessed from another agent's pull
   * requests: the same number there is another pull request.
   */
  reposOf(agent: Agent): Promise<string[]>;
  /** The pull request as GitHub has it now; undefined for one it doesn't have. */
  view(ref: PullRequestRef): Promise<PullRequest | undefined>;
}

/**
 * Why the security reviews in the agent's own worktree must stay, or undefined when it has none, or only of pull
 * requests merged or closed. GitHub is asked each time, as a merge is often followed at once by the clean-up. A review
 * whose pull request can't be told, or asked about, stays; so does one whose number is open in any of the repos (a fork
 * and its parent), or ended differently in two. A repo with no such number says nothing.
 */
export function createSecurityReviewCheck({ reposOf, view }: SecurityReviewOptions): (agent: Agent) => Promise<SecurityReviewHold | undefined> {
  const unknown = (why: string): SecurityReviewHold => ({ why, isOpen: false });

  const holdOf = async (number: number, repos: readonly string[]): Promise<SecurityReviewHold | undefined> => {
    const review = `it holds the security review of pull request #${number}`;
    const notChecked = (why: string) => unknown(`${review}, and whether that is still open could not be checked: ${why}`);
    if (repos.length === 0) return notChecked('its checkout has no remote on GitHub');
    let failure: string | undefined;
    const over = new Map<string, string>();
    for (const repo of repos) {
      try {
        const state = (await view({ repo, number }))?.state;
        if (state === 'open' || state === 'draft') return { why: `${review}, which is still open`, isOpen: true };
        if (state !== undefined) over.set(state, repo);
      } catch (error) {
        failure ??= (error as Error).message;
      }
    }
    if (failure !== undefined) return notChecked(failure);
    if (over.size > 1) return notChecked(`#${number} is ${[...over].map(([state, repo]) => `${state} in ${repo}`).join(', but ')}`);
    return over.size === 1 ? undefined : notChecked(`GitHub shows no #${number} in ${repos.join(' or ')}`);
  };

  return async (agent) => {
    if (!agent.ownsWorktree) return undefined;
    const numbers = new Set(securityReviewsOf(agent.worktree));
    if (numbers.size === 0) return undefined;
    if (numbers.has(undefined)) {
      return unknown(
        "it holds a security review (.agent-board/security-review-*.md) whose first heading doesn't name one pull request, as (#123), so whether that is still open can't be checked",
      );
    }
    if (numbers.size > MAX_ASKED) return unknown(`it holds the security reviews of more than ${MAX_ASKED} pull requests, too many to check`);
    const repos = [...new Set((await reposOf(agent)).map((repo) => repo.toLowerCase()))];
    for (const number of numbers) {
      const hold = await holdOf(number!, repos);
      if (hold !== undefined) return hold;
    }
    return undefined;
  };
}
