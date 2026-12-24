// A review page as its tab and its pull request's diff read it: which tab shows, what each button's press has come to,
// what a press sends, and the findings a diff marks. Pure, so it is unit-tested.
import type { Agent, Finding, ReviewBlock, ReviewButton, ReviewPage, ReviewPageUpdatedEvent, ReviewPress, ReviewPressParams, ReviewTab } from '@agent-board/daemon/protocol';
import { MESSAGE_RULES, planMessage, sendTargetOf } from '@agent-board/daemon/message-plan';
import type { ReviewPageSurface } from '@agent-board/daemon/window-layout';
import { isGitHubRepo, pullRequestKey, type PullRequestRef } from '@agent-board/tracker/pull-request-ref';
import type { ReviewButtonState } from './blocks/ReviewButton';

/** The pull request a page is on, from its key (`owner/repo#n`). */
export function pullRequestOfPage(pr: string): PullRequestRef | undefined {
  const match = /^(.+)#(\d+)$/.exec(pr);
  return match === null || !isGitHubRepo(match[1]!) ? undefined : { repo: match[1]!, number: Number(match[2]) };
}

/** The tab of a page the user picked: its name, and its place, which tells two of one name apart. */
export interface OpenTab {
  name: string;
  index: number;
}

/** Which tab shows: the one picked, wherever a rewrite moved it, else the first. */
export function openTabIndex(tabs: readonly Pick<ReviewTab, 'name'>[], open: OpenTab | undefined): number {
  if (open === undefined) return 0;
  if (tabs[open.index]?.name === open.name) return open.index;
  return Math.max(0, tabs.findIndex((tab) => tab.name === open.name));
}

const findingsOf = (blocks: readonly ReviewBlock[]): Finding[] => blocks.flatMap((block) => (block.kind === 'findings' ? block.items : []));

/** Every finding of a page, over all its tabs. */
export const pageFindings = (page: ReviewPage): Finding[] => page.tabs.flatMap((tab) => findingsOf(tab.blocks));

/** How many findings a tab holds: undefined for one with no findings block, whose tab says no count. */
export const findingCount = (tab: ReviewTab): number | undefined => (tab.blocks.some((block) => block.kind === 'findings') ? findingsOf(tab.blocks).length : undefined);

type PressTarget = Parameters<typeof sendTargetOf>[0];

/** Why no button can be pressed now, by the daemon's own rules for a press: the agent has ended, or waits on the user. */
export function offReason(agent: PressTarget): string | undefined {
  const plan = planMessage(sendTargetOf(agent), MESSAGE_RULES.press);
  return plan.do === 'refuse' ? plan.reason : undefined;
}

/**
 * What the newest press of a button has come to. An answer given before the agent last wrote its review is over: a
 * button it kept can be pressed anew.
 */
function pressedState(press: ReviewPress | undefined, writtenAt: string): ReviewButtonState {
  if (press === undefined) return { kind: 'idle' };
  if (press.state !== 'answered') return { kind: press.state };
  if (press.reply === null || press.reply.at < writtenAt) return { kind: 'idle' };
  return { kind: 'replied', ok: press.reply.ok, reply: press.reply.text };
}

/** The state of every button on a page, by its id: what its last press came to, or off, with why, where it can't be pressed. */
export function buttonStates(page: ReviewPage, agent: PressTarget): Record<string, ReviewButtonState> {
  const reason = offReason(agent);
  const buttons = [...page.buttons, ...pageFindings(page).flatMap((finding) => finding.buttons)];
  return Object.fromEntries(
    buttons.map((button) => {
      const state = pressedState(page.presses.findLast((press) => press.buttonId === button.id), page.writtenAt);
      const pressable = state.kind === 'idle' || state.kind === 'no-answer';
      return [button.id, reason !== undefined && pressable ? { kind: 'off', reason } : state];
    }),
  );
}

/** What a click on a button does: asks first, for one marked `confirm` and not yet `confirmed`, or sends the press. */
export function pressStep(page: ReviewPage, button: ReviewButton, findingId: string | undefined, confirmed?: { note: string }): { do: 'ask' } | { do: 'send'; params: ReviewPressParams } {
  if (button.confirm && confirmed === undefined) return { do: 'ask' };
  const note = confirmed?.note.trim() ?? '';
  return {
    do: 'send',
    params: { sessionId: page.sessionId, pr: page.pr, writtenAt: page.writtenAt, buttonId: button.id, ...(findingId === undefined ? {} : { findingId }), ...(note === '' ? {} : { note }) },
  };
}

type DraftData = Extract<ReviewBlock, { kind: 'draft' }>;

/**
 * The draft a button's sheet shows: the review's, for a button at its foot. None for a finding's button, which is about
 * that finding, or where the review has several, as nothing says which one the button is about.
 */
export function sheetDraft(page: ReviewPage, findingId: string | undefined): DraftData | undefined {
  if (findingId !== undefined) return undefined;
  const drafts = page.tabs.flatMap((tab) => tab.blocks).filter((block): block is DraftData => block.kind === 'draft');
  return drafts.length === 1 ? drafts[0] : undefined;
}

/** A button marked `confirm` waiting for the user to send it, with the note typed so far. */
export interface Asking {
  button: ReviewButton;
  findingId: string | undefined;
  /** The writing of the review it was pressed on: once the agent writes another, what it would send may not be what the user read. */
  writtenAt: string;
  note: string;
  /** The user has sent it, so a failure to send is its own, not an earlier button's. */
  sent: boolean;
  /** Another press has reached the agent since a rewrite cut this one short, which is kept for its note alone. */
  passed?: true;
}

/** Asks about a press, with the note typed for one the agent's rewrite cut short. */
export const askOf = (page: ReviewPage, button: ReviewButton, findingId: string | undefined, before: Asking | undefined): Asking => ({
  button,
  findingId,
  writtenAt: page.writtenAt,
  note: before?.note ?? '',
  sent: false,
});

/**
 * What is asked once the daemon has taken a press, where `before` was asked as it was made. A sheet's own press closes
 * it. A plain button's clears one a rewrite cut short, or keeps it for its note alone, and leaves one opened meanwhile.
 */
export function askAfterSend(current: Asking | undefined, before: Asking | undefined, confirmed: boolean): Asking | undefined {
  if (current === undefined) return undefined;
  if (confirmed) return current.sent ? undefined : current;
  if (current !== before) return current;
  return current.note === '' ? undefined : { ...current, passed: true };
}

/** What the page says of a sheet the agent's rewrite closed: that nothing was sent, until another press is, and that its note is kept. */
export const rewrittenNotice = (asked: Asking): string =>
  [...(asked.passed ? [] : ['The agent rewrote its review, so nothing was sent.']), ...(asked.note === '' ? [] : ['Your note is kept for the next button that asks.'])].join(' ');

/** Whether the agent has rewritten its review under an open sheet, which closes it. */
export const cutShort = (page: ReviewPage, asked: Asking | undefined): boolean => asked !== undefined && asked.writtenAt !== page.writtenAt;

const pageKey = (page: Pick<ReviewPage, 'sessionId' | 'pr'>) => `${page.sessionId}:${page.pr}`;

/** The pages with one change taken: a page new or written again, or one cleared. */
export function withPageChange(pages: readonly ReviewPage[], change: ReviewPageUpdatedEvent): ReviewPage[] {
  const key = pageKey(change);
  if (change.review === null) return pages.filter((page) => pageKey(page) !== key);
  const review = change.review;
  return pages.some((page) => pageKey(page) === key) ? pages.map((page) => (pageKey(page) === key ? review : page)) : [...pages, review];
}

/** The page a tab shows. */
export const pageOf = (pages: readonly ReviewPage[] | undefined, surface: ReviewPageSurface): ReviewPage | undefined =>
  pages?.find((page) => pageKey(page) === `${surface.sessionId}:${pullRequestKey(surface)}`);

/** Whether a tab's page is still there: taken to be, until the pages have been read. */
export const hasPage = (pages: readonly ReviewPage[] | undefined, surface: ReviewPageSurface): boolean => pages === undefined || pageOf(pages, surface) !== undefined;

/**
 * The pages to open by themselves, against those `seen` before (undefined at the first look, which opens none): each
 * one new, and each written for another round. A press, an answer or a rewrite in the same round opens nothing.
 */
export function newlyWritten(seen: ReadonlyMap<string, number | null> | undefined, pages: readonly ReviewPage[]): { seen: ReadonlyMap<string, number | null>; opened: ReviewPage[] } {
  return {
    seen: new Map(pages.map((page) => [pageKey(page), page.round])),
    opened: seen === undefined ? [] : pages.filter((page) => !seen.has(pageKey(page)) || seen.get(pageKey(page)) !== page.round),
  };
}

/** A finding on a pull request, and the agent whose review it is in. */
export interface PlacedFinding {
  sessionId: Agent['sessionId'];
  finding: Finding;
  /** The commit its review was written on, when the pull request has moved on since. */
  olderCommit?: string;
  /** The commit its review was written on, when the diff shown was read before that and may be the older. */
  newerCommit?: string;
}

/** A pull request's head commit as a tab read it from GitHub, and when that read started. */
export interface HeadRead {
  commit: string;
  startedAt: number;
}

/**
 * How the commit a review page was written on stands to the pull request's head as a tab read it. `older`: the pull
 * request has moved on since. `newer`: the two differ, but that read started before the page was written, so the head
 * may be the older one and is to be read again. Undefined when they are the same, or either isn't known.
 */
export function commitStanding(page: Pick<ReviewPage, 'commit' | 'writtenAt'>, head: HeadRead | undefined): 'older' | 'newer' | undefined {
  if (!page.commit || head === undefined || head.commit === page.commit) return undefined;
  return head.startedAt > Date.parse(page.writtenAt) ? 'older' : 'newer';
}

/** The writes of a pull request's review pages that `head` may be older than, as one key: undefined for none. */
export function writesAfter(pages: readonly ReviewPage[] | undefined, pr: PullRequestRef, head: HeadRead): string | undefined {
  const key = pullRequestKey(pr);
  const newer = (pages ?? []).filter((page) => page.pr === key && commitStanding(page, head) === 'newer');
  return newer.length === 0 ? undefined : newer.map((page) => `${page.sessionId} ${page.writtenAt}`).join(' ');
}

/** A commit as it is shown: its first seven characters. */
export const shortCommit = (commit: string) => commit.slice(0, 7);

/** Every agent's findings on a pull request, for its diff to mark; those from another commit than its `head` say which. */
export function findingsOn(pages: readonly ReviewPage[] | undefined, pr: PullRequestRef, head?: HeadRead): PlacedFinding[] {
  const key = pullRequestKey(pr);
  return (pages ?? [])
    .filter((page) => page.pr === key)
    .flatMap((page) => {
      const standing = commitStanding(page, head);
      const commit = standing === undefined ? {} : { [standing === 'older' ? 'olderCommit' : 'newerCommit']: page.commit! };
      return pageFindings(page).map((finding) => ({ sessionId: page.sessionId, finding, ...commit }));
    });
}
