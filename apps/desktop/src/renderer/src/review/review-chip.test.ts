import type { Finding, FindingSeverity, ReviewPage, ReviewPress, ReviewVerdict } from '@agent-board/daemon/protocol';
import { describe, expect, it } from 'vitest';
import { chipPageOf, reviewChip } from './review-chip';

const finding = (id: string, severity: FindingSeverity): Finding => ({ id, severity, title: `Finding ${id}`, file: 'src/charge.ts', line: 88, why: 'Because.', code: null, buttons: [] });
const page = (verdict: ReviewVerdict, severities: FindingSeverity[] = [], extra: Partial<ReviewPage> = {}): ReviewPage => ({
  sessionId: 's1',
  pr: 'acme/app#7',
  verdict,
  round: 1,
  tabs: [{ name: 'Findings', icon: 'bug', blocks: [{ kind: 'findings', title: null, icon: null, items: severities.map((severity, at) => finding(`f${at}`, severity)) }] }],
  buttons: [],
  writtenAt: '2026-12-22T14:00:00.000Z',
  commit: null,
  presses: [],
  ...extra,
});
const press = (extra: Partial<ReviewPress> = {}): ReviewPress => ({ id: 'aaaaaaaa', buttonId: 'post', findingId: null, label: 'Post it', note: null, state: 'sent', at: '2026-12-22T14:01:00.000Z', reply: null, ...extra });
const answered = (text: string, ok = true, at = '2026-12-22T14:02:00.000Z') => press({ state: 'answered', reply: { ok, text, at, link: null } });

describe("a review's chip", () => {
  it.each([
    ['approve', 'Approve', 'success'],
    ['changes', 'Changes', 'waiting'],
    ['comment', 'Comment', 'neutral'],
    ['none', 'No verdict', 'neutral'],
  ] as const)('says the verdict %s as "%s", in its colour', (verdict, text, tone) => {
    expect(reviewChip(page(verdict))).toMatchObject({ text, tone, mark: undefined });
  });

  it('counts the findings that matter most, and all of them in its tooltip', () => {
    expect(reviewChip(page('changes', ['blocker'])).text).toBe('Changes · 1 blocker');
    expect(reviewChip(page('approve', ['minor', 'minor'])).text).toBe('Approve · 2 minors');
    const chip = reviewChip(page('changes', ['minor', 'major', 'blocker', 'major']));
    expect(chip.text).toBe('Changes · 1 blocker');
    expect(chip.title).toBe('Review of #7: Changes requested, 1 blocker · 2 majors · 1 minor.\nOpen it in a Review tab.');
  });

  it('says Sent while a press waits for the agent, delivered yet or not', () => {
    expect(reviewChip(page('changes', ['blocker'], { presses: [press()] }))).toMatchObject({ text: 'Sent', mark: 'sent', tone: 'waiting' });
    const queued = reviewChip(page('changes', [], { presses: [press({ state: 'queued' })] }));
    expect(queued).toMatchObject({ text: 'Sent', mark: 'sent' });
    expect(queued.title).toContain('“Post it” is queued for the agent.');
  });

  it('then says what was done, ticked once', () => {
    expect(reviewChip(page('approve', ['minor'], { presses: [answered('posted')] }))).toMatchObject({ text: 'Approve · posted', mark: 'done', tone: 'success' });
    expect(reviewChip(page('approve', [], { presses: [answered('posted ✓')] })).text).toBe('Approve · posted');
  });

  it("marks what couldn't be done", () => {
    expect(reviewChip(page('approve', [], { presses: [answered('no access', false)] }))).toMatchObject({ text: 'Approve · no access', mark: 'failed' });
  });

  it('says the newest answer, and Sent again after another press', () => {
    const [first, second] = [answered('checked again', true, '2026-12-22T14:05:00.000Z'), answered('posted')];
    expect(reviewChip(page('approve', [], { presses: [first, second] })).text).toBe('Approve · checked again');
    expect(reviewChip(page('approve', [], { presses: [first, press()] })).text).toBe('Sent');
  });

  it('is back to the count after a press the agent never answered, or once the review is written again', () => {
    expect(reviewChip(page('changes', ['blocker'], { presses: [press({ state: 'no-answer' })] }))).toMatchObject({ text: 'Changes · 1 blocker', mark: undefined });
    expect(reviewChip(page('changes', ['blocker'], { presses: [answered('posted')], writtenAt: '2026-12-22T15:00:00.000Z' })).text).toBe('Changes · 1 blocker');
  });
});

describe('the review a tile shows', () => {
  const older = page('approve');
  const newer = page('changes', [], { sessionId: 's2', writtenAt: '2026-12-22T15:00:00.000Z' });

  it("is the one written last, of the tile's own agents", () => {
    expect(chipPageOf([newer, older], ['s1', 's2'])).toBe(newer);
    expect(chipPageOf([newer, older], ['s1'])).toBe(older);
  });

  it('is none for agents with no review, and until the reviews are read', () => {
    expect(chipPageOf([newer], ['s1'])).toBeUndefined();
    expect(chipPageOf(undefined, ['s1'])).toBeUndefined();
  });
});
