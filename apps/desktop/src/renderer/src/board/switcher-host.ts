// Whose session window a pull request, page or session picked in ⌘K on the board opens in, with nothing open yet.
// Pure but for the tab it asks for, so it is unit-tested.
import { pullRequestKey, pullRequestOfUrl, type Agent } from '@agent-board/daemon/protocol';
import type { Surface } from '@agent-board/daemon/window-layout';
import type { ReviewedPullRequest } from '../review/reviews';
import { requestTab } from '../session/tab-request';

/** What the board knows when a pick lands on it. */
export interface SwitcherBoard {
  agents: readonly Agent[];
  /** The agent selected, by its session, if one alone is. */
  selected: string | undefined;
  /** Whether it was picked to open beside (⌘↵). */
  beside: boolean;
  /** What each reviewer reviews, by its session. */
  reviewed: ReadonlyMap<string, ReviewedPullRequest>;
}

/** The agent a surface is of: the one that showed the document or recorded the hand-off doc, or whose pull request it is. Undefined for any other. */
export function ownerOf(surface: Surface, agents: readonly Agent[]): Agent | undefined {
  if (surface.kind === 'document' || surface.kind === 'doc') return agents.find((agent) => agent.sessionId === surface.sessionId);
  if (surface.kind !== 'pr') return undefined;
  const key = pullRequestKey(surface);
  return agents.find((agent) =>
    [...agent.pullRequests, ...agent.pushedPullRequests].some((each) => {
      const ref = pullRequestOfUrl(each.url);
      return ref !== undefined && pullRequestKey(ref) === key;
    }),
  );
}

/**
 * The agent whose window the pick opens in, and what opens there:
 * - a reviewer opened beside (⌘↵), in its own window with the pull request it reviews beside it;
 * - else, opened beside, in the window of the agent selected;
 * - else a pull request, in the window of the agent whose it is, and a document or hand-off doc in its agent's window.
 *
 * Undefined for none: a page opened alone, or with nothing to be beside, opens in a window of its own.
 */
export function switcherPick(surface: Surface, { agents, selected, beside, reviewed }: SwitcherBoard): { host: Agent; surface: Surface } | undefined {
  if (beside) {
    const picked = surface.kind === 'session' && surface.target.kind === 'agent' ? surface.target.id : undefined;
    const reviews = picked === undefined ? undefined : reviewed.get(picked);
    const reviewer = agents.find((agent) => agent.sessionId === picked);
    if (reviews !== undefined && reviewer !== undefined) return { host: reviewer, surface: reviews.surface };
    const host = picked === selected ? undefined : agents.find((agent) => agent.sessionId === selected);
    if (host !== undefined) return { host, surface };
  }
  const owner = ownerOf(surface, agents);
  return owner && { host: owner, surface };
}

/** What a pick on the board opens: its host's window with the pick asked of it, a tab window of its own, or nothing. */
export type BoardOpening = { opens: 'window'; host: Agent; surface: Surface } | { opens: 'tab-window' } | { opens: 'nothing' };

/**
 * What a pick on the board opens. A host whose window is popped out runs in another renderer, which can't hear the tab
 * asked for, so the pick opens as if there were no host: a pull request or page in a tab window of its own, and a
 * session left to the board.
 */
export function boardOpening(surface: Surface, board: SwitcherBoard, poppedOut: (sessionId: string) => boolean): BoardOpening {
  const pick = switcherPick(surface, board);
  if (pick !== undefined && !poppedOut(pick.host.sessionId)) return { opens: 'window', ...pick };
  return surface.kind === 'session' ? { opens: 'nothing' } : { opens: 'tab-window' };
}

/**
 * Opens a pick in its host's window, by `open`. Its tab is asked for first: what a pop-up opens on gives way to a tab
 * already asked for, and one asked for after would leave it on a review instead.
 */
export function openInHost({ host, surface }: { host: Agent; surface: Surface }, beside: boolean, open: (host: Agent) => void): void {
  requestTab(host.sessionId, surface, { beside });
  open(host);
}
