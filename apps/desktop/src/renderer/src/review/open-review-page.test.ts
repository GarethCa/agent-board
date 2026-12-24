import { afterEach, describe, expect, it } from 'vitest';
import type { Agent, ReviewPage } from '@agent-board/daemon/protocol';
import { singlePane, surfaceKey, windowPanes, type ReviewPageSurface, type Surface, type WindowLayout } from '@agent-board/daemon/window-layout';
import { placeRequest } from '../session/open-beside';
import { requestTab, takeTabRequests } from '../session/tab-request';
import { reviewSurfaceOf } from '../session/tabs';
import { openPopUpOn, requestReviewPage, reviewPageOfKey, surfaceOfPage, waits } from './open-review-page';

const page = (extra: Partial<ReviewPage> = {}): ReviewPage => ({ sessionId: 's1', pr: 'acme/app#7', verdict: 'changes', round: 1, tabs: [], buttons: [], presses: [], writtenAt: '2026-01-01T09:00:00.000Z', commit: null, ...extra });
const agent = (extra: object = {}) => ({ sessionId: 's1', name: 'Review', endedAt: null, state: 'idle', permissions: [], messagesWaiting: 0, ask: null, removeAsk: null, plan: null, flag: null, ...extra }) as unknown as Agent;
const REVIEW: ReviewPageSurface = { kind: 'review-page', sessionId: 's1', repo: 'acme/app', number: 7 };

const OWN: Surface = { kind: 'own' };
const PR: Surface = { kind: 'pr', repo: 'acme/app', number: 7 };
const helper = (extra: object = {}) => agent({ sessionId: 's2', name: 'Helper', ...extra });
const WAITS = [
  ['a permission', { state: 'needs-permission' }],
  ['a question', { state: 'waiting', ask: { questions: [] } }],
  ['a plan', { state: 'waiting', plan: { decision: null, left: false } }],
] as const;

/** What the agent's panes show, focused last, once its pop-up is open: `kept` is the layout it was left with, `was` whose tab an open one is on. */
function opened(chat: Agent, { pages = [page()], helpers = [], on, up = false, was = 's1', kept = singlePane([OWN]) }: { pages?: ReviewPage[]; helpers?: Agent[]; on?: string; up?: boolean; was?: string; kept?: WindowLayout } = {}) {
  const shows = openPopUpOn({ chat, helpers, on, pages, up });
  const shown = shows === 'as-it-is' ? was : (shows.on ?? chat.sessionId);
  return { shown, ...taken([chat, ...helpers].find((each) => each.sessionId === shown)!, kept, true) };
}

/** What the agent's window shows, focused last, once it has taken the tabs it was asked for: as it opens (`opening`), or open already. */
function taken(of: Agent, kept: WindowLayout, opening: boolean) {
  let made = 0;
  const newId = () => `n${++made}`;
  let layout = kept;
  let focused = windowPanes(kept)[0]!.id;
  for (const request of takeTabRequests(of.sessionId)) {
    const placed = placeRequest(layout, request, { paneId: focused, newId, ratioOf: () => 0.5, waiting: waits(of), opening });
    layout = placed.layout;
    focused = placed.focused ?? focused;
  }
  const panes = windowPanes(layout);
  return { focused: panes.find((pane) => pane.id === focused)!.active, panes: panes.map((pane) => pane.active), tabs: panes.flatMap((pane) => pane.tabs.map(surfaceKey)) };
}

const REVIEW_KEY = surfaceKey(REVIEW);
const OWN_KEY = surfaceKey(OWN);
const PR_KEY = surfaceKey(PR);

afterEach(() => ['s1', 's2'].forEach(takeTabRequests));

describe('what an agent’s pop-up opens on', () => {
  it('is its newest review page, if it has one', () => {
    expect(opened(agent(), { pages: [page({ pr: 'acme/app#6', writtenAt: '2026-01-01T08:00:00.000Z' }), page()] })).toMatchObject({ focused: REVIEW_KEY, tabs: [OWN_KEY, REVIEW_KEY] });
    expect(opened(agent(), { pages: [page({ sessionId: 's9' })] })).toMatchObject({ focused: OWN_KEY, tabs: [OWN_KEY] });
    expect(openPopUpOn({ chat: agent(), helpers: [], on: undefined, pages: undefined, up: false })).toEqual({ on: undefined });
  });

  it('is its review once it has ended, or has flagged you, too', () => {
    expect(opened(agent({ state: 'done', endedAt: '2026-01-01T10:00:00.000Z' })).focused).toBe(REVIEW_KEY);
    expect(opened(agent({ flag: { id: 1, reason: 'Your call', at: '2026-01-01T10:00:00.000Z', to: 'user', via: null } })).focused).toBe(REVIEW_KEY);
  });

  it('is the review, with its pull request beside it, when it was written with the pop-up closed', () => {
    requestReviewPage(page());
    expect(opened(agent())).toMatchObject({ focused: REVIEW_KEY, panes: [REVIEW_KEY, PR_KEY] });
  });

  describe.each(WAITS)('while it waits on you for %s', (_what, waiting) => {
    it('is its own tab, its review kept beside it', () => {
      expect(opened(agent(waiting))).toMatchObject({ focused: OWN_KEY, panes: [OWN_KEY], tabs: [OWN_KEY, REVIEW_KEY] });
    });

    it('is its own tab over a review written with the pop-up closed', () => {
      requestReviewPage(page());
      expect(opened(agent(waiting))).toMatchObject({ focused: OWN_KEY, panes: [OWN_KEY, PR_KEY], tabs: [OWN_KEY, REVIEW_KEY, PR_KEY] });
    });

    it('is its own tab though it was left on its review', () => {
      expect(opened(agent(waiting), { kept: { ...singlePane([OWN, REVIEW]), active: REVIEW_KEY } })).toMatchObject({ focused: OWN_KEY, tabs: [OWN_KEY, REVIEW_KEY] });
    });

    it('is its own tab when its pop-up was already open', () => {
      expect(opened(agent(waiting), { up: true, kept: { ...singlePane([OWN, REVIEW]), active: REVIEW_KEY } }).focused).toBe(OWN_KEY);
    });

    it('is the tab you asked for, when you asked for one', () => {
      requestReviewPage(page());
      requestTab('s1', REVIEW);
      expect(opened(agent(waiting)).focused).toBe(REVIEW_KEY);
    });
  });

  it('is what it showed, when it was already open', () => {
    expect(opened(agent(), { up: true })).toMatchObject({ focused: OWN_KEY, tabs: [OWN_KEY] });
  });

  it('is the tab you asked for, when you asked for one', () => {
    requestTab('s1', PR);
    requestReviewPage(page());
    expect(opened(agent())).toMatchObject({ focused: PR_KEY, panes: [REVIEW_KEY, PR_KEY] });
  });
});

describe('what a huddle’s pop-up opens on', () => {
  const theirs = page({ sessionId: 's2', writtenAt: '2026-01-01T10:00:00.000Z' });
  const THEIRS_KEY = surfaceKey({ ...REVIEW, sessionId: 's2' });

  it('is the review its chip shows, on the tab of the helper that wrote it', () => {
    expect(opened(agent(), { helpers: [helper()], pages: [page(), theirs] })).toMatchObject({ shown: 's2', focused: THEIRS_KEY });
    expect(opened(agent(), { helpers: [helper()], pages: [theirs] })).toMatchObject({ shown: 's2', focused: THEIRS_KEY });
  });

  it('is its chat while the chat or a helper waits on you', () => {
    expect(opened(agent({ state: 'needs-permission' }), { helpers: [helper()], pages: [theirs] })).toMatchObject({ shown: 's1', focused: OWN_KEY });
    expect(opened(agent(), { helpers: [helper({ state: 'needs-permission' })], pages: [page(), theirs] })).toMatchObject({ shown: 's1', focused: OWN_KEY });
  });

  it('is the chat it was on when it was already open', () => {
    expect(opened(agent(), { helpers: [helper()], pages: [theirs], up: true })).toMatchObject({ shown: 's1', focused: OWN_KEY });
  });

  it('is the helper’s tab it was on when it was already open, unless its chat waits or you asked for a tab there', () => {
    const left = { helpers: [helper()], pages: [theirs], up: true, was: 's2' };
    expect(opened(agent(), left)).toMatchObject({ shown: 's2' });
    expect(opened(agent({ state: 'needs-permission' }), left)).toMatchObject({ shown: 's1', focused: OWN_KEY });
    requestTab('s1', PR);
    expect(opened(agent(), left)).toMatchObject({ shown: 's1', focused: PR_KEY });
  });

  it('is the helper you reached: its own review, or its own tab while it waits', () => {
    expect(opened(agent(), { helpers: [helper()], on: 's2', pages: [page(), theirs] })).toMatchObject({ shown: 's2', focused: THEIRS_KEY });
    expect(opened(agent(), { helpers: [helper()], on: 's2' })).toMatchObject({ shown: 's2', focused: OWN_KEY });
    expect(opened(agent(), { helpers: [helper({ state: 'needs-permission' })], on: 's2', pages: [theirs] })).toMatchObject({ shown: 's2', focused: OWN_KEY });
  });
});

// An expanded tile and a session window draw the same body, which takes its requests while it is open, or as it opens.
describe.each([
  ['a session window or a tile expanded in place, open already', 's1', false],
  ['a session window or an expanded tile opened since', 's1', true],
  ['a helper’s tab picked in an open pop-up', 's2', true],
] as const)('a review written for %s', (_place, sessionId, opening) => {
  const theirs = page({ sessionId });
  const surface: ReviewPageSurface = { ...REVIEW, sessionId };
  const key = surfaceKey(surface);
  const plain = singlePane([OWN]);

  it('shows with nothing waiting, its pull request beside it', () => {
    requestReviewPage(theirs);
    expect(taken(agent({ sessionId }), plain, opening)).toMatchObject({ focused: PR_KEY, panes: [key, PR_KEY] });
  });

  describe.each(WAITS)('while its agent waits on you for %s', (_what, waiting) => {
    const waitingAgent = agent({ sessionId, ...waiting });

    it('is a tab behind the agent’s own, its pull request in a pane beside', () => {
      requestReviewPage(theirs);
      expect(taken(waitingAgent, plain, opening)).toEqual({ focused: OWN_KEY, panes: [OWN_KEY, PR_KEY], tabs: [OWN_KEY, key, PR_KEY] });
    });

    it('leaves a pull request’s tab open already where it is', () => {
      requestReviewPage(theirs);
      expect(taken(waitingAgent, singlePane([OWN, PR]), opening)).toEqual({ focused: OWN_KEY, panes: [OWN_KEY], tabs: [OWN_KEY, PR_KEY, key] });
    });

    it('gives way to the review’s tab, when you asked for it', () => {
      requestReviewPage(theirs);
      requestTab(sessionId, surface);
      expect(taken(waitingAgent, plain, opening).focused).toBe(key);
    });

    it('gives way to the review’s tab you asked for before a new round of it', () => {
      requestTab(sessionId, surface);
      requestReviewPage(theirs);
      expect(taken(waitingAgent, plain, opening)).toMatchObject({ focused: key, panes: [key, PR_KEY] });
    });

    it('gives way to both tabs, when you asked for both', () => {
      requestReviewPage(theirs);
      requestTab(sessionId, surface);
      requestTab(sessionId, PR);
      expect(taken(waitingAgent, plain, opening)).toMatchObject({ focused: PR_KEY, panes: [key, PR_KEY] });
    });

    it('leaves Open PR beside as it is: the review round you read, and its pull request beside it', () => {
      const round = reviewSurfaceOf(sessionId);
      requestTab(sessionId, PR, { besideOf: round });
      expect(taken(waitingAgent, plain, opening)).toMatchObject({ focused: PR_KEY, panes: [surfaceKey(round), PR_KEY] });
    });

    it('gives way to its pull request’s tab, when you asked for it, and stays behind', () => {
      requestTab(sessionId, PR);
      requestReviewPage(theirs);
      expect(taken(waitingAgent, plain, opening)).toMatchObject({ focused: PR_KEY, panes: [OWN_KEY, PR_KEY] });
    });

    it('covers nothing on a new round: the own tab shows as the window opens, and one you are reading stays', () => {
      requestReviewPage(theirs);
      const reading = { ...singlePane([OWN, surface]), active: key };
      expect(taken(waitingAgent, reading, opening).panes[0]).toBe(opening ? OWN_KEY : key);
    });
  });
});

it('reads a review page back from its tab’s key, and nothing from another tab’s', () => {
  expect(reviewPageOfKey(surfaceKey(surfaceOfPage(page())!))).toEqual(REVIEW);
  expect(reviewPageOfKey('pr:acme/app#7')).toBeUndefined();
  expect(reviewPageOfKey('s1')).toBeUndefined();
});
