import { describe, expect, it } from 'vitest';
import type { HuddleWatch, HuddleWatchNews, KeptReviewRound } from '@agent-board/daemon/protocol';
import { focusBackOnClose, roundsIcon, untoldNews, watchIcons, watchLine, watchesOn } from './huddle-watch-view';

const AT = '2026-11-14T09:00:00.000Z';
const off = { tile: false, chat: false };
const tile = { tile: true, chat: false };
const both = { tile: true, chat: true };

const SEEN: NonNullable<HuddleWatch['seen']> = {
  lastReview: { by: 'sam', state: 'CHANGES_REQUESTED', at: AT },
  approvals: { by: [], decision: 'CHANGES_REQUESTED' },
  merge: { state: 'open', mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED' },
  checks: { state: 'passing', passing: 2, total: 2 },
};

const watchOf = (fields: Partial<HuddleWatch> = {}): HuddleWatch => ({
  settings: { reviews: off, approvals: off, merge: off, checks: off, everyMinutes: 5, nextRound: true },
  pullRequest: { repo: 'acme/app', number: 648, url: 'https://github.com/acme/app/pull/648', state: 'open' },
  seen: SEEN,
  news: [],
  ask: null,
  checkedAt: AT,
  problem: null,
  ...fields,
});
const news = (kind: HuddleWatchNews['kind'], text: string, by: string | null = null): HuddleWatchNews => ({ kind, text, at: AT, by });
const settings = (on: Partial<HuddleWatch['settings']>) => ({ ...watchOf().settings, ...on });

describe("a huddle's review round", () => {
  const round = (fields: Partial<KeptReviewRound>): KeptReviewRound => ({ round: 1, status: 'kept', verdict: 'changes-requested', head: 'a1b2c3d4', reviewer: 'critic', failedBecause: null, started: true, followedUp: false, ...fields });

  it('shows none before the first review, then the last round by number, with every verdict in its title', () => {
    expect(roundsIcon([])).toBeUndefined();
    expect(roundsIcon([round({ followedUp: true }), round({ round: 2, status: 'reviewing', verdict: null })])).toEqual({
      kind: 'rounds',
      label: 'R2',
      tone: 'quiet',
      title: 'Review round 2: under way · Review round 1: changes requested',
    });
  });

  it('is green once every review of the last round approves, and orange when one failed', () => {
    expect(roundsIcon([round({ followedUp: true }), round({ round: 2, verdict: 'approve' })])?.tone).toBe('good');
    expect(roundsIcon([round({ verdict: 'approve' }), round({ verdict: 'changes-requested' })])?.tone).toBe('quiet');
    expect(roundsIcon([round({ status: 'failed', verdict: null })])).toMatchObject({ tone: 'bad', title: 'Review round 1: ended without a review' });
    expect(roundsIcon([round({ status: 'failed', verdict: null, started: false })])?.title).toBe('Review round 1: did not start');
  });

  it('is not green while an earlier review still waits for its next round, whoever approved since', () => {
    expect(roundsIcon([round({}), round({ round: 2, verdict: 'approve', reviewer: 'security' })])).toMatchObject({
      label: 'R2',
      tone: 'quiet',
      title: 'Review round 2: approved · Review round 1: changes requested, not followed up yet',
    });
    expect(roundsIcon([round({ status: 'failed', verdict: null }), round({ round: 2, verdict: 'approve' })])?.tone).toBe('bad');
    expect(roundsIcon([round({ verdict: 'approve' }), round({ round: 2, verdict: 'approve', reviewer: 'security' })])).toMatchObject({ tone: 'good', title: 'Review round 2: approved · Review round 1: approved' });
  });
});

describe("a huddle's watch icons", () => {
  it('shows none until a watch is on, then one for each, grey while nothing is new', () => {
    expect(watchIcons(undefined, true)).toEqual([]);
    expect(watchIcons(watchOf(), true)).toEqual([]);
    const icons = watchIcons(watchOf({ settings: settings({ reviews: tile, checks: { tile: false, chat: true } }) }), true);
    expect(icons.map(({ kind, label, tone }) => ({ kind, label, tone }))).toEqual([
      { kind: 'reviews', label: 'sam', tone: 'quiet' },
      { kind: 'checks', label: '2/2', tone: 'good' },
    ]);
    expect(icons[0]!.title).toBe('Human reviews: sam requested changes');
  });

  it('turns blue while its kind has news the tile shows to read', () => {
    const [icon] = watchIcons(watchOf({ settings: settings({ reviews: tile }), news: [news('reviews', 'sam requested changes', 'sam')] }), true);
    expect(icon).toMatchObject({ tone: 'new', title: 'Human reviews: sam requested changes · news to read' });
  });

  it('stays its own colour while the tile shows no news to read: something else asks, or it merged', () => {
    const [icon] = watchIcons(watchOf({ settings: settings({ reviews: tile }), news: [news('reviews', 'sam requested changes', 'sam')] }), false);
    expect(icon).toMatchObject({ tone: 'quiet', title: 'Human reviews: sam requested changes' });
  });

  it('leaves news its chat was told to the chat: not blue', () => {
    const [icon] = watchIcons(watchOf({ settings: settings({ reviews: both }), news: [news('reviews', 'sam requested changes', 'sam')] }), true);
    expect(icon).toMatchObject({ tone: 'quiet' });
  });

  it('keeps orange and green over blue, so a failing check still reads as the user’s to fix', () => {
    const on = settings({ merge: tile, checks: tile });
    const icons = watchIcons(
      watchOf({ settings: on, seen: { ...SEEN, merge: { state: 'merged', mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }, checks: { state: 'failing', passing: 1, total: 3 } }, news: [news('merge', 'Merged'), news('checks', 'Checks failing: 1 of 3 passing')] }),
      true,
    );
    expect(icons.map(({ tone }) => tone)).toEqual(['good', 'bad']);
    expect(icons[1]!.title).toBe('Checks (CI): failing, 1 of 3 passing · news to read');
  });

  it('hides its grey watches when asked, and words the rest as if only they were on', () => {
    const all = settings({ reviews: tile, approvals: tile, merge: tile, checks: tile });
    const seen = { ...SEEN, approvals: { by: ['sam'], decision: 'APPROVED' }, checks: { state: 'pending' as const, passing: 1, total: 3 } };
    const icons = watchIcons(watchOf({ settings: all, seen, news: [news('reviews', 'sam requested changes', 'sam')], ask: 'new-review' }), true, { quiet: false });
    // Merge open and checks running are grey: two watches are left, with room for their words.
    expect(icons.map(({ kind, label, tone }) => ({ kind, label, tone }))).toEqual([
      { kind: 'reviews', label: 'sam', tone: 'new' },
      { kind: 'approvals', label: '1', tone: 'good' },
    ]);
  });

  it('drops every word past two watches, so the row keeps room for its helpers and pull request', () => {
    const all = settings({ reviews: tile, approvals: tile, merge: tile, checks: tile });
    const seen = { ...SEEN, approvals: { by: ['sam'], decision: 'APPROVED' }, checks: { state: 'failing' as const, passing: 1, total: 3 } };
    const icons = watchIcons(watchOf({ settings: all, seen, news: [news('reviews', 'sam requested changes', 'sam')], ask: 'new-review' }), true);
    expect(icons.map(({ kind, label, tone }) => ({ kind, label, tone }))).toEqual([
      { kind: 'reviews', label: undefined, tone: 'new' },
      { kind: 'approvals', label: undefined, tone: 'good' },
      { kind: 'merge', label: undefined, tone: 'quiet' },
      { kind: 'checks', label: undefined, tone: 'bad' },
    ]);
    // Its tooltip still says it all.
    expect(icons[3]!.title).toBe('Checks (CI): failing, 1 of 3 passing');
  });

  it('names someone outside the repo without saying how they reviewed', () => {
    const [icon] = watchIcons(watchOf({ settings: settings({ reviews: tile }), seen: { ...SEEN, lastReview: { by: 'stranger', state: '', at: AT } } }), true);
    expect(icon).toMatchObject({ label: 'stranger', title: 'Human reviews: last from @stranger' });
  });

  it("says the repo's rules approve, not who, when no person of the repo's did", () => {
    const on = settings({ approvals: tile });
    const [rules] = watchIcons(watchOf({ settings: on, seen: { ...SEEN, approvals: { by: [], decision: 'APPROVED' } } }), true);
    expect(rules).toMatchObject({ label: undefined, tone: 'good', title: 'Approval status: approved under the repo’s rules' });
    const [people] = watchIcons(watchOf({ settings: on, seen: { ...SEEN, approvals: { by: ['sam', 'priya'], decision: 'APPROVED' } } }), true);
    expect(people).toMatchObject({ label: '2', tone: 'good', title: 'Approval status: approved by sam, priya' });
  });

  it('marks a conflict, a branch behind its base and failing checks for the user, and a merge as good', () => {
    const on = settings({ merge: tile, checks: tile });
    const tones = (seen: Partial<NonNullable<HuddleWatch['seen']>>) => watchIcons(watchOf({ settings: on, seen: { ...SEEN, ...seen } }), true).map((icon) => icon.tone);
    expect(tones({ merge: { state: 'open', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }, checks: { state: 'failing', passing: 1, total: 3 } })).toEqual(['bad', 'bad']);
    expect(tones({ merge: { state: 'open', mergeable: 'MERGEABLE', mergeStateStatus: 'BEHIND' } })).toEqual(['bad', 'good']);
    expect(tones({ merge: { state: 'merged', mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' } })).toEqual(['good', 'good']);
  });

  it('waits for its first read before it says anything', () => {
    expect(watchIcons(watchOf({ settings: settings({ merge: both }), seen: null }), true)).toEqual([{ kind: 'merge', label: undefined, tone: 'quiet', title: 'Merge status: not read yet' }]);
  });
});

describe("the card's line from its watches", () => {
  it('is the newest review while it asks New review, with its pull request', () => {
    const watch = watchOf({ settings: settings({ reviews: tile, approvals: tile }), ask: 'new-review', news: [news('reviews', 'tom reviewed', 'tom'), news('approvals', 'sam approved', 'sam')] });
    expect(watchLine(watch)).toEqual({ text: 'sam approved on #648.', review: true });
  });

  it('is its newest merge or check news, quietly, when no review asks', () => {
    const watch = watchOf({ settings: settings({ merge: tile, checks: tile }), news: [news('merge', 'Behind its base branch'), news('checks', 'Checks failing: 1 of 3 passing')] });
    expect(watchLine(watch)).toEqual({ text: 'Checks failing: 1 of 3 passing.', review: false });
  });

  it("leaves the line to the chat when the chat was told the news", () => {
    const watch = watchOf({ settings: settings({ reviews: both, checks: both }), news: [news('reviews', 'sam requested changes', 'sam'), news('checks', 'Checks failing: 1 of 3 passing')] });
    expect(untoldNews(watch)).toEqual([]);
    expect(watchLine(watch)).toBeUndefined();
    expect(watchLine(undefined)).toBeUndefined();
  });

  it('lists the watches that are on in their order', () => {
    expect(watchesOn(watchOf({ settings: settings({ checks: both, reviews: { tile: false, chat: true } }) }))).toEqual(['reviews', 'checks']);
  });
});

describe('the Watches sheet under ⋯, as it closes', () => {
  const body = { tag: 'body' };
  const terminal = { tag: 'textarea' };
  const composer = { tag: 'textarea' };

  it('gives the focus back to ⋯ when Esc closed it, the focus gone from the sheet with it', () => {
    expect(focusBackOnClose({ pressedOutside: false, active: body, body })).toBe(true);
    expect(focusBackOnClose({ pressedOutside: false, active: null, body })).toBe(true);
  });

  it('leaves the focus in the terminal or composer a click outside put it in', () => {
    expect(focusBackOnClose({ pressedOutside: true, active: terminal, body })).toBe(false);
    expect(focusBackOnClose({ pressedOutside: true, active: composer, body })).toBe(false);
  });

  it("doesn't take the focus to ⋯ after a click on the board or anything else that takes none, as a menu's own button wouldn't", () => {
    expect(focusBackOnClose({ pressedOutside: true, active: body, body })).toBe(false);
    expect(focusBackOnClose({ pressedOutside: true, active: null, body })).toBe(false);
  });

  it('leaves the focus where it already went when Esc closed it from outside the sheet', () => {
    expect(focusBackOnClose({ pressedOutside: false, active: composer, body })).toBe(false);
  });
});
