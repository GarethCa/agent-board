import { sendTargetOf } from '@agent-board/daemon/message-plan';
import type { Agent, ReviewPage } from '@agent-board/daemon/protocol';
import type { ReviewPageSurface } from '@agent-board/daemon/window-layout';
import { askedForTab, requestTab } from '../session/tab-request';
import { reviewPageSurfaceOf } from '../session/tabs';
import { chipPageOf } from './review-chip';
import { pullRequestOfPage } from './review-page';

/** The surface of a page, or undefined for one on no pull request a tab can show. */
export function surfaceOfPage(page: Pick<ReviewPage, 'sessionId' | 'pr'>): ReviewPageSurface | undefined {
  const pr = pullRequestOfPage(page.pr);
  return pr === undefined ? undefined : reviewPageSurfaceOf(page.sessionId, pr);
}

/** The review page a tab's key names, as its window is asked for it over IPC; undefined for any other tab's. */
export function reviewPageOfKey(key: string): ReviewPageSurface | undefined {
  const [, sessionId, pr] = /^review-page:([^:]+):(.+)$/.exec(key) ?? [];
  return sessionId === undefined || pr === undefined ? undefined : surfaceOfPage({ sessionId, pr });
}

/** What reaching an agent's pop-up is told: the agent, its huddle's helpers it has tabs for, and which one was reached. */
interface PopUpReached {
  chat: Agent;
  helpers: readonly Agent[];
  on: string | undefined;
  pages: readonly ReviewPage[] | undefined;
  /** Whether that pop-up is open already. */
  up: boolean;
}

/** What a pop-up that is reached shows: the tab of the helper `on` names, else its chat's, or what it shows already. */
export type PopUpShows = { on: string | undefined } | 'as-it-is';

/**
 * Asks for the tab an agent's pop-up opens on, and gives whose tab that is. A tab the user asked for
 * wins. An agent that waits on the user (a permission, a question, a plan) shows its own tab, which says so, with its
 * review a tab beside it. Else a pop-up that wasn't open opens on the review its tile's chip shows: a huddle's newest,
 * whoever wrote it, unless one of its agents waits; a helper's own, when that helper was reached. One that was open is
 * left on whatever it shows, unless a helper was named.
 */
export function openPopUpOn({ chat, helpers, on, pages, up }: PopUpReached): PopUpShows {
  const reached = helpers.find((helper) => helper.sessionId === on) ?? chat;
  if (askedForTab(reached.sessionId)) return { on };
  const members = on === undefined ? [chat, ...helpers] : [reached];
  if (waits(reached) || (!up && members.some(waits))) {
    if (askForReview(chipPageOf(pages, [reached.sessionId]))) requestTab(reached.sessionId, { kind: 'own' }, { unasked: true });
    return { on };
  }
  if (up) return on === undefined ? 'as-it-is' : { on };
  const page = chipPageOf(pages, members.map((each) => each.sessionId));
  if (page === undefined || askedForTab(page.sessionId) || !askForReview(page)) return { on };
  return { on: page.sessionId === chat.sessionId ? undefined : page.sessionId };
}

/** Whether the agent waits on the user, for a permission, or an answer to a question or a plan: no review opened by itself covers it. */
export const waits = (agent: Agent): boolean => sendTargetOf(agent).blocked !== undefined;

/** Asks the window of the agent that wrote the page for its review, by itself; whether there is one it can show. */
function askForReview(page: ReviewPage | undefined): boolean {
  const surface = page === undefined ? undefined : surfaceOfPage(page);
  if (surface === undefined) return false;
  requestTab(surface.sessionId, surface, { unasked: true });
  return true;
}

/** Asks the window of the agent that wrote the page to show it, with its pull request's tab beside it. */
export function requestReviewPage(page: Pick<ReviewPage, 'sessionId' | 'pr'>): void {
  const pr = pullRequestOfPage(page.pr);
  if (pr !== undefined) requestTab(page.sessionId, { kind: 'pr', ...pr }, { besideOf: reviewPageSurfaceOf(page.sessionId, pr), unasked: true });
}
