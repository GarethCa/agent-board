import type { Finding, ReviewBlock, ReviewButton, ReviewPage, ReviewPress, ReviewTab } from '@agent-board/daemon/protocol';
import { describe, expect, it } from 'vitest';
import { askAfterSend, askOf, buttonStates, commitStanding, cutShort, findingCount, findingsOn, hasPage, newlyWritten, openTabIndex, pressStep, pullRequestOfPage, rewrittenNotice, sheetDraft, withPageChange, writesAfter } from './review-page';

const button = (id: string, extra: Partial<ReviewButton> = {}): ReviewButton => ({ id, label: `Do ${id}`, primary: false, confirm: false, ...extra });
const finding = (id: string, extra: Partial<Finding> = {}): Finding => ({ id, severity: 'blocker', title: `Finding ${id}`, file: 'src/charge.ts', line: 88, why: 'Because.', code: null, buttons: [], ...extra });
const findings = (...items: Finding[]): ReviewBlock => ({ kind: 'findings', title: null, icon: null, items });
const tab = (name: string, ...blocks: ReviewBlock[]): ReviewTab => ({ name, icon: 'bug', blocks });
const page = (extra: Partial<ReviewPage> = {}): ReviewPage => ({
  sessionId: 's1',
  pr: 'acme/app#7',
  verdict: 'changes',
  round: 1,
  tabs: [tab('Findings', findings(finding('f1')))],
  buttons: [button('approve')],
  writtenAt: '2026-12-22T14:00:00.000Z',
  commit: null,
  presses: [],
  ...extra,
});
const press = (extra: Partial<ReviewPress> = {}): ReviewPress => ({ id: 'aaaaaaaa', buttonId: 'approve', findingId: null, label: 'Do approve', note: null, state: 'sent', at: '2026-12-22T14:01:00.000Z', reply: null, ...extra });
const agent = { name: 'Review checkout', endedAt: null, state: 'waiting', permissions: [], messagesWaiting: 0, ask: null, removeAsk: null, plan: null } as Parameters<typeof buttonStates>[1];

describe("a review page's pull request", () => {
  it('is read back from its key, and is none for a key that names none', () => {
    expect(pullRequestOfPage('acme/app.js#7')).toEqual({ repo: 'acme/app.js', number: 7 });
    expect(pullRequestOfPage('acme#7')).toBeUndefined();
    expect(pullRequestOfPage('acme/app#')).toBeUndefined();
  });
});

describe('the tab shown when the agent rewrites its review', () => {
  const tabs = [tab('Findings'), tab('Draft'), tab('Rounds')];

  it('is the first until one is picked', () => {
    expect(openTabIndex(tabs, undefined)).toBe(0);
  });

  it('stays the one you were on, wherever it moved to', () => {
    expect(openTabIndex(tabs, { name: 'Draft', index: 1 })).toBe(1);
    expect(openTabIndex([tab('Draft'), tab('Findings')], { name: 'Draft', index: 1 })).toBe(0);
  });

  it('falls back to the first once it is gone', () => {
    expect(openTabIndex([tab('Findings'), tab('Rounds')], { name: 'Draft', index: 1 })).toBe(0);
  });

  it('tells two tabs of one name apart by their place', () => {
    expect(openTabIndex([tab('Notes'), tab('Notes')], { name: 'Notes', index: 1 })).toBe(1);
  });
});

describe("a tab's count", () => {
  it('is how many findings it holds, over all its findings blocks', () => {
    expect(findingCount(tab('All', findings(finding('a'), finding('b')), findings(finding('c'))))).toBe(3);
    expect(findingCount(tab('Findings', findings()))).toBe(0);
  });

  it('is none for a tab with no findings block', () => {
    expect(findingCount(tab('Draft', { kind: 'markdown', title: null, icon: null, text: 'Hi' }))).toBeUndefined();
  });
});

describe('pressing a button', () => {
  it('sends at once when it asks for no confirm', () => {
    expect(pressStep(page(), button('fix'), 'f1')).toEqual({ do: 'send', params: { sessionId: 's1', pr: 'acme/app#7', writtenAt: '2026-12-22T14:00:00.000Z', buttonId: 'fix', findingId: 'f1' } });
  });

  it('asks first when it is marked confirm, and sends nothing until answered', () => {
    expect(pressStep(page(), button('approve', { confirm: true }), undefined)).toEqual({ do: 'ask' });
  });

  it('sends what was confirmed with the note, trimmed, and no note for an empty one', () => {
    const confirmed = button('approve', { confirm: true });
    expect(pressStep(page(), confirmed, undefined, { note: '  Be kind.\n' })).toEqual({ do: 'send', params: { sessionId: 's1', pr: 'acme/app#7', writtenAt: '2026-12-22T14:00:00.000Z', buttonId: 'approve', note: 'Be kind.' } });
    expect(pressStep(page(), confirmed, undefined, { note: '   ' })).toEqual({ do: 'send', params: { sessionId: 's1', pr: 'acme/app#7', writtenAt: '2026-12-22T14:00:00.000Z', buttonId: 'approve' } });
  });

  it("shows the review's draft on a foot button's sheet, not on a finding's", () => {
    const draft: ReviewBlock = { kind: 'draft', title: null, icon: null, event: 'request_changes', body: 'Two things.', comments: [] };
    const drafted = page({ tabs: [tab('Findings', findings(finding('f1'))), tab('Draft', draft)] });
    expect(sheetDraft(drafted, undefined)).toBe(draft);
    expect(sheetDraft(drafted, 'f1')).toBeUndefined();
    expect(sheetDraft(page(), undefined)).toBeUndefined();
  });

  it('shows no draft when the review has several, as nothing says which is meant', () => {
    const draft = (body: string): ReviewBlock => ({ kind: 'draft', title: null, icon: null, event: 'comment', body, comments: [] });
    expect(sheetDraft(page({ tabs: [tab('One', draft('First')), tab('Two', draft('Second'))] }), undefined)).toBeUndefined();
  });

  it('is cut short by a rewrite, and the next one asked keeps the note', () => {
    const asked = { ...askOf(page(), button('approve'), undefined, undefined), note: 'Be kind' };
    const rewritten = page({ writtenAt: '2026-12-22T15:00:00.000Z' });
    expect(cutShort(page(), asked)).toBe(false);
    expect(cutShort(rewritten, asked)).toBe(true);
    expect(cutShort(rewritten, undefined)).toBe(false);
    expect(askOf(rewritten, button('fix'), 'f1', asked)).toEqual({ button: button('fix'), findingId: 'f1', writtenAt: '2026-12-22T15:00:00.000Z', note: 'Be kind', sent: false });
  });

  it('is closed by its own press reaching the agent, never by one made before it opened', () => {
    const asked = askOf(page(), button('approve'), undefined, undefined);
    expect(askAfterSend(asked, undefined, false)).toBe(asked);
    expect(askAfterSend({ ...asked, sent: true }, asked, true)).toBeUndefined();
    // Cancelled while it was sent, with another opened since.
    expect(askAfterSend(asked, { ...asked, sent: true }, true)).toBe(asked);
  });

  it('once cut short is over at the next press, unless it holds a note', () => {
    const asked = askOf(page(), button('approve'), undefined, undefined);
    const noted = { ...asked, note: 'Be kind', sent: true };
    expect(askAfterSend(asked, asked, false)).toBeUndefined();
    expect(askAfterSend(noted, noted, false)).toMatchObject({ note: 'Be kind' });
  });

  it('says nothing was sent only until a later press is, and then only that the note is kept', () => {
    const asked = askOf(page(), button('approve'), undefined, undefined);
    const noted = { ...asked, note: 'Be kind' };
    expect(rewrittenNotice(asked)).toBe('The agent rewrote its review, so nothing was sent.');
    expect(rewrittenNotice(noted)).toBe('The agent rewrote its review, so nothing was sent. Your note is kept for the next button that asks.');
    const later = askAfterSend(noted, noted, false)!;
    expect(rewrittenNotice(later)).toBe('Your note is kept for the next button that asks.');
    // The next sheet, cut short in turn, starts over.
    expect(rewrittenNotice(askOf(page(), button('fix'), undefined, later))).toContain('nothing was sent');
  });
});

describe("a button's state", () => {
  const stateOf = (presses: ReviewPress[], who = agent) => buttonStates(page({ presses }), who)['approve'];

  it('is idle until pressed, then follows its newest press', () => {
    expect(stateOf([])).toEqual({ kind: 'idle' });
    expect(stateOf([press({ state: 'no-answer' }), press({ id: 'bbbbbbbb' })])).toEqual({ kind: 'sent' });
    expect(stateOf([press({ state: 'queued' })])).toEqual({ kind: 'queued' });
    expect(stateOf([press({ state: 'no-answer' })])).toEqual({ kind: 'no-answer' });
  });

  it("carries the agent's answer, until the agent rewrites the review with the button still on it", () => {
    const answered = (at: string) => press({ state: 'answered', reply: { text: 'Posted.', link: null, ok: true, at } });
    expect(stateOf([answered('2026-12-22T14:02:00.000Z')])).toEqual({ kind: 'replied', ok: true, reply: 'Posted.' });
    expect(stateOf([answered('2026-12-22T13:59:00.000Z')])).toEqual({ kind: 'idle' });
  });

  it('is off with the reason for an ended agent, a finding’s buttons too, while an answer still reads', () => {
    const ended = { ...agent, endedAt: '2026-12-22T15:00:00.000Z', state: 'done' } as typeof agent;
    const withFinding = page({ tabs: [tab('Findings', findings(finding('f1', { buttons: [button('fix')] })))] });
    expect(buttonStates(withFinding, ended)).toEqual({ approve: { kind: 'off', reason: 'Review checkout has ended' }, fix: { kind: 'off', reason: 'Review checkout has ended' } });
    expect(stateOf([press({ state: 'answered', reply: { text: 'Posted.', link: null, ok: true, at: '2026-12-22T14:02:00.000Z' } })], ended)).toMatchObject({ kind: 'replied' });
  });

  it('stays pressable for a paused agent, which a press wakes, and one mid-turn, which gets it after', () => {
    expect(stateOf([], { ...agent, endedAt: '2026-12-22T15:00:00.000Z', state: 'hibernated' } as typeof agent)).toEqual({ kind: 'idle' });
    expect(stateOf([], { ...agent, state: 'running' } as typeof agent)).toEqual({ kind: 'idle' });
  });

  it('is off while the agent waits on a permission', () => {
    expect(stateOf([], { ...agent, state: 'needs-permission' })).toEqual({ kind: 'off', reason: "Review checkout needs the user's permission first" });
  });
});

describe('the pages a window knows', () => {
  const changed = (review: ReviewPage | null, extra = {}) => ({ type: 'reviewPage.updated' as const, sessionId: 's1', pr: 'acme/app#7', review, ...extra });

  it('take a new page, a rewrite in place of the old, and lose one cleared', () => {
    const other = page({ pr: 'acme/app#8' });
    const added = withPageChange([other], changed(page()));
    expect(added).toEqual([other, page()]);
    expect(withPageChange(added, changed(page({ round: 2 })))).toEqual([other, page({ round: 2 })]);
    expect(withPageChange(added, changed(null))).toEqual([other]);
  });

  it('say whether one is there, whatever case its repo is written in, and nothing before they are read', () => {
    const surface = { kind: 'review-page', sessionId: 's1', repo: 'Acme/App', number: 7 } as const;
    expect(hasPage([page()], surface)).toBe(true);
    expect(hasPage([page({ sessionId: 's2' })], surface)).toBe(false);
    expect(hasPage(undefined, surface)).toBe(true);
  });
});

describe('which pages open by themselves', () => {
  it('none of those there at first, then each one new, and one on a new round', () => {
    const first = newlyWritten(undefined, [page()]);
    expect(first.opened).toEqual([]);
    const next = newlyWritten(first.seen, [page(), page({ pr: 'acme/app#8' })]);
    expect(next.opened.map((one) => one.pr)).toEqual(['acme/app#8']);
    expect(newlyWritten(next.seen, [page({ round: 2 }), page({ pr: 'acme/app#8' })]).opened.map((one) => one.pr)).toEqual(['acme/app#7']);
  });

  it('not again for a press, an answer or a rewrite in the same round', () => {
    const { seen } = newlyWritten(undefined, [page()]);
    expect(newlyWritten(seen, [page({ presses: [press()], writtenAt: '2026-12-22T15:00:00.000Z' })]).opened).toEqual([]);
  });

  it('again for one cleared and then written anew', () => {
    const { seen } = newlyWritten(undefined, [page()]);
    expect(newlyWritten(newlyWritten(seen, []).seen, [page()]).opened).toHaveLength(1);
  });
});

describe('the findings a pull request’s diff marks', () => {
  it('are every agent’s on that pull request, each with whose it is', () => {
    const pages = [page(), page({ sessionId: 's2', tabs: [tab('Mine', findings(finding('g1')))] }), page({ pr: 'acme/app#8' })];
    expect(findingsOn(pages, { repo: 'Acme/app', number: 7 }).map((one) => [one.sessionId, one.finding.id])).toEqual([
      ['s1', 'f1'],
      ['s2', 'g1'],
    ]);
    expect(findingsOn(undefined, { repo: 'acme/app', number: 7 })).toEqual([]);
  });

  it('say which are from an older commit than the pull request is at', () => {
    const pages = [page({ commit: A }), page({ sessionId: 's2', commit: B }), page({ sessionId: 's3' })];
    expect(findingsOn(pages, { repo: 'acme/app', number: 7 }, { commit: B, startedAt: AFTER }).map((one) => [one.sessionId, one.olderCommit])).toEqual([
      ['s1', A],
      ['s2', undefined],
      ['s3', undefined],
    ]);
  });
});

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const WRITTEN = Date.parse('2026-12-22T14:00:00.000Z');
const AFTER = WRITTEN + 60_000;

describe('the commit a review was written on, against the pull request’s head', () => {
  it('is older once the pull request has moved to another since', () => {
    expect(commitStanding(page({ commit: A }), { commit: B, startedAt: AFTER })).toBe('older');
    expect(commitStanding(page({ commit: A }), { commit: A, startedAt: AFTER })).toBeUndefined();
  });

  it('is neither with no commit, or a pull request not read yet', () => {
    expect(commitStanding(page(), { commit: B, startedAt: AFTER })).toBeUndefined();
    expect(commitStanding(page({ commit: A }), undefined)).toBeUndefined();
  });

  it('may be newer than a head whose read started before the page was written, even one that ended after', () => {
    expect(commitStanding(page({ commit: B }), { commit: A, startedAt: WRITTEN - 1 })).toBe('newer');
    expect(commitStanding(page({ commit: A }), { commit: A, startedAt: WRITTEN - 1 })).toBeUndefined();
  });

  it('names each write a head is to be read again for, a rewrite anew', () => {
    const pr = { repo: 'acme/app', number: 7 };
    const head = { commit: A, startedAt: WRITTEN - 60_000 };
    const first = writesAfter([page({ commit: B }), page({ sessionId: 's2', commit: A })], pr, head);
    expect(first).toBeDefined();
    expect(writesAfter([page({ commit: B, writtenAt: '2026-12-22T14:05:00.000Z' })], pr, head)).not.toBe(first);
    expect(writesAfter([page({ commit: B })], { ...pr, number: 8 }, head)).toBeUndefined();
    expect(writesAfter([page({ commit: B })], pr, { commit: A, startedAt: AFTER })).toBeUndefined();
  });

  it('is said on its findings when the diff shown may be the older', () => {
    expect(findingsOn([page({ commit: B })], { repo: 'acme/app', number: 7 }, { commit: A, startedAt: WRITTEN - 60_000 })).toMatchObject([{ newerCommit: B }]);
  });
});
