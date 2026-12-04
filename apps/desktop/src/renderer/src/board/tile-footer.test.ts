import { describe, expect, it } from 'vitest';
import type { Agent, AgentSchedule, LinkedIssue, PullRequest, TakenJob } from '@agent-board/daemon/protocol';
import { badgeLine, foldCount, footerFold, foldRanking, GLANCE_FOLD_RANK, setupText, tileFooter, type FooterItem } from './tile-footer';
import { QUIET_TILE } from './tile-shows';

const issue = { provider: 'linear', id: 'ACME-58', title: 'Movable sessions', url: 'https://linear.app/x' } as LinkedIssue;
const pr = (number: number, state: PullRequest['state'] = 'open', checks: PullRequest['checks'] = 'passing') =>
  ({ number, title: `PR ${number}`, url: `https://github.com/o/r/pull/${number}`, state, checks }) as PullRequest;
const schedule = { cron: '0 9 * * 2', prompt: 'Go', enabled: true, nextRunAt: null, lastRun: null } as AgentSchedule;
const agent = (fields: Partial<Agent> = {}) =>
  ({ model: null, effort: null, effortPending: null, role: null, roleName: null, issue: null, pullRequests: [], pushedPullRequests: [], schedule: null, muted: false, seen: false, notice: null, workFinishedAt: null, startup: null, ...fields }) as Agent;

describe('a tile’s footer', () => {
  it('is empty for an agent with nothing to show', () => {
    expect(tileFooter(agent())).toEqual({ shown: [], folded: [], overflow: { jobs: [], pullRequests: [] } });
  });

  it('shows the first job it holds as a ticket, after its issue, and folds any more into the +N', () => {
    const taken = { sessionId: 's', queueId: 'q', queueTitle: 'api jobs', job: { id: 'j', text: 'Fix the login' } } as TakenJob;
    const more = { ...taken, job: { id: 'k', text: 'Write the docs' } } as TakenJob;
    const footer = tileFooter(agent({ issue }), 0, [taken, more]);
    expect(footer.shown).toEqual([{ kind: 'issue', issue }, { kind: 'job', taken }]);
    expect(footer.folded).toEqual(['Its job from “api jobs”: Write the docs']);
    expect(foldRanking(footer.shown)).toEqual([]);
    expect(badgeLine({ kind: 'job', taken }, 0)).toBe('Its job from “api jobs”: Fix the login');
  });

  it('leaves the issue out when the about line already shows its id, as a huddle does', () => {
    expect(tileFooter(agent({ issue }), 0, [], QUIET_TILE, { issueInAbout: true }).shown).toEqual([]);
    expect(tileFooter(agent({ issue, huddleChat: true }), 0, [], QUIET_TILE).shown).toEqual([{ kind: 'issue', issue }]);
  });

  it('shows the issue, the pull requests and the schedule, in that order', () => {
    const footer = tileFooter(agent({ issue, pullRequests: [pr(214), pr(215)], schedule }));

    expect(footer.shown).toEqual([
      { kind: 'issue', issue },
      { kind: 'pr', pr: pr(214) },
      { kind: 'pr', pr: pr(215) },
      { kind: 'schedule', schedule },
    ]);
    expect(footer.folded).toEqual([]);
  });

  it('shows the pull requests of branches it pushed to, marked so, folding past the second as its own do', () => {
    const footer = tileFooter(agent({ issue, pushedPullRequests: [pr(174, 'merged'), pr(175), pr(176)] }));

    expect(footer.shown).toEqual([
      { kind: 'issue', issue },
      { kind: 'pr', pr: pr(174, 'merged'), pushed: true },
      { kind: 'pr', pr: pr(175), pushed: true },
    ]);
    expect(footer.folded).toEqual(['Pushed to #176 PR 176: open, checks passing']);
    // The list draws what never had room from the badges themselves, so a row can open its pull request.
    expect(footer.overflow).toEqual({ jobs: [], pullRequests: [{ kind: 'pr', pr: pr(176), pushed: true }] });
    expect(badgeLine({ kind: 'pr', pr: pr(174, 'merged'), pushed: true }, 0)).toBe('Pushed to #174 PR 174: merged, checks passing');
  });

  it('shows the model and the role first, and neither for the default model and no role', () => {
    expect(tileFooter(agent({ model: 'opus', role: 'reviewer', issue })).shown).toEqual([
      { kind: 'model', model: 'opus' },
      { kind: 'role', role: 'reviewer', name: null },
      { kind: 'issue', issue },
    ]);
    expect(tileFooter(agent({ role: 'implementer' })).shown).toEqual([{ kind: 'role', role: 'implementer', name: null }]);
  });

  it('shows the reasoning effort after the model, when it is not the harness’s own, and folds it before the model', () => {
    const { shown } = tileFooter(agent({ model: 'opus', effort: 'high', role: 'reviewer' }));
    expect(shown).toEqual([
      { kind: 'model', model: 'opus' },
      { kind: 'effort', effort: 'high', pending: null },
      { kind: 'role', role: 'reviewer', name: null },
    ]);
    expect(badgeLine({ kind: 'effort', effort: 'xhigh', pending: null }, 0)).toBe('Reasoning: Extra high');
    expect(badgeLine({ kind: 'effort', effort: 'max', pending: 'after-turn' }, 0)).toBe('Reasoning: Max, after this turn');
    expect(foldRanking(shown).map((index) => shown[index]!.kind)).toEqual(['role', 'effort', 'model']);
    expect(tileFooter(agent()).shown).toEqual([]);
  });

  it('shows a level still to be taken, the harness’s own included, as pending', () => {
    expect(tileFooter(agent({ effort: null, effortPending: 'restart' })).shown).toEqual([{ kind: 'effort', effort: null, pending: 'restart' }]);
    expect(badgeLine({ kind: 'effort', effort: null, pending: 'restart' }, 0)).toBe('Reasoning: Default, on restart');
  });

  it('names a custom role by its own name, and an unnamed one Custom', () => {
    const named = tileFooter(agent({ role: 'custom', roleName: 'designer' })).shown;
    expect(named).toEqual([{ kind: 'role', role: 'custom', name: 'designer' }]);
    expect(badgeLine(named[0]!, 0)).toBe('Role: designer');
    expect(badgeLine(tileFooter(agent({ role: 'custom' })).shown[0]!, 0)).toBe('Role: Custom');
  });

  it('shows that it says its work is finished after its issue, never folding it', () => {
    const workFinishedAt = '2026-10-16T10:00:00.000Z';
    const footer = tileFooter(agent({ issue, workFinishedAt, pullRequests: [pr(214)] }));
    expect(footer.shown).toEqual([{ kind: 'issue', issue }, { kind: 'finished', at: workFinishedAt }, { kind: 'pr', pr: pr(214) }]);
    expect(foldRanking(footer.shown)).not.toContain(1);
    expect(badgeLine({ kind: 'finished', at: workFinishedAt }, 0)).toBe('Says its work is finished');
    expect(tileFooter(agent({ workFinishedAt: null })).shown).toEqual([]);
  });

  it('shows one shells chip after the rest when the agent has shells, however many, and none without', () => {
    expect(tileFooter(agent({ issue, muted: true }), 3).shown).toEqual([{ kind: 'issue', issue }, { kind: 'muted' }, { kind: 'shells' }]);
    expect(tileFooter(agent(), 0).shown).toEqual([]);
  });

  it('shows only the model, role and issue while the agent starts: no pull request, schedule, mute, shells or finished yet', () => {
    const starting = agent({ model: 'opus', role: 'implementer', roleName: 'implementer', issue, pullRequests: [pr(1)], schedule, muted: true, workFinishedAt: '2026-01-01T00:00:00Z', startup: { output: null, failed: false } });
    expect(tileFooter(starting, 2)).toEqual({
      shown: [{ kind: 'model', model: 'opus' }, { kind: 'role', role: 'implementer', name: 'implementer' }, { kind: 'issue', issue }],
      folded: [],
      overflow: { jobs: [], pullRequests: [] },
    });
    // Once live, the same agent shows them all.
    expect(tileFooter({ ...starting, startup: null }, 2).shown.map((badge) => badge.kind)).toEqual(['model', 'role', 'issue', 'finished', 'pr', 'schedule', 'muted', 'shells']);
  });

  it('shows a mute as a bell, never folded on its own into a cryptic +1', () => {
    expect(tileFooter(agent({ muted: true }))).toEqual({ shown: [{ kind: 'muted' }], folded: [], overflow: { jobs: [], pullRequests: [] } });
  });

  it('folds pull requests past the second into a +N, each with a line for its tooltip', () => {
    const footer = tileFooter(
      agent({ issue, pullRequests: [pr(214), pr(215), pr(216, 'merged', 'none')], schedule, muted: true, notice: 'Worktree is 3 commits behind main' }),
    );

    expect(footer.shown.map((badge) => badge.kind)).toEqual(['issue', 'pr', 'pr', 'schedule', 'muted']);
    expect(footer.folded).toEqual(['#216 PR 216: merged, no checks']);
  });
});

describe('which badges fold first', () => {
  it('folds the role before the model, and never the issue', () => {
    const { shown } = tileFooter(agent({ model: 'opus', role: 'reviewer', issue, schedule, muted: true, pullRequests: [pr(1), pr(2)] }), 2);
    const order = foldRanking(shown).map((index) => shown[index]!.kind);

    expect(order.indexOf('role')).toBeLessThan(order.indexOf('model'));
    expect(order).toEqual(['shells', 'schedule', 'role', 'model', 'muted', 'pr', 'pr']);
    expect(order).not.toContain('issue');
  });

  it('folds the later pull request first', () => {
    const { shown } = tileFooter(agent({ pullRequests: [pr(1), pr(2)] }));

    expect(foldRanking(shown)).toEqual([1, 0]);
  });

  it('says what a folded badge was, for the +N chip’s tooltip', () => {
    const base = agent({ model: 'claude-opus-5-5-20261001-experimental', role: 'follow-up-reviewer', issue, schedule, muted: true, pullRequests: [pr(7)] });
    const lines = tileFooter(base, 2).shown.map((badge) => badgeLine(badge, 2));

    expect(lines).toEqual([
      'Model: claude-opus-5-5-20261001-experimental',
      'Role: Follow-up reviewer',
      'ACME-58 Movable sessions',
      '#7 PR 7: open, checks passing',
      'Schedule: 0 9 * * 2',
      'Notifications muted',
      '2 shells',
    ]);
  });
});

describe('how many badges fold to keep the footer to two lines', () => {
  const badge = (width: number, rank: number): FooterItem => ({ kind: 'badge', width, rank });
  const fixed = (width: number): FooterItem => ({ kind: 'fixed', width });
  const plus = (width: number): FooterItem => ({ kind: 'plus', width });

  it('folds nothing when it all fits in two lines', () => {
    const items = [badge(60, 0), badge(60, 1), badge(60, 2), plus(20), fixed(50)];

    expect(foldCount({ items, available: 130, gap: 5, maxLines: 2, plusShown: false })).toBe(0);
  });

  it('folds the lowest ranks until the rest, and the +N, fit', () => {
    // 100 wide: [60 60] [60 60] [60 +N pill] is three lines; folding one leaves badges 60,60 | 60 +20 | pill.
    const items = [badge(60, 3), badge(60, 2), badge(60, 1), badge(60, 0), plus(20), fixed(50)];

    expect(foldCount({ items, available: 125, gap: 5, maxLines: 2, plusShown: false })).toBe(2);
  });

  it('counts a badge wider than the footer as the footer’s width, as it shrinks to it', () => {
    const items = [badge(500, 0), fixed(50)];

    expect(foldCount({ items, available: 100, gap: 5, maxLines: 2, plusShown: false })).toBe(0);
  });

  it('keeps the +N’s room when pull requests already fold into it', () => {
    const items = [badge(60, 0), plus(30), fixed(50)];

    expect(foldCount({ items, available: 100, gap: 5, maxLines: 1, plusShown: true })).toBe(1);
  });

  it('stops at every badge folded when even the fixed items need more than two lines', () => {
    const items = [badge(60, 0), plus(30), fixed(90), fixed(90), fixed(90)];

    expect(foldCount({ items, available: 100, gap: 5, maxLines: 2, plusShown: false })).toBe(1);
  });
});

describe('the quiet tile’s footer', () => {
  it('merges the model and the reasoning effort into one tag', () => {
    const { shown } = tileFooter(agent({ model: 'opus', effort: 'high', role: 'reviewer' }), 0, [], QUIET_TILE);
    expect(shown).toEqual([
      { kind: 'setup', model: 'opus', effort: 'high', pending: null },
      { kind: 'role', role: 'reviewer', name: null },
    ]);
    expect(setupText({ kind: 'setup', model: 'opus', effort: 'high', pending: null })).toBe('Opus · High');
    expect(badgeLine(shown[0]!, 0)).toBe('Model and reasoning: Opus · High');
    expect(foldRanking(shown).map((index) => shown[index]!.kind)).toEqual(['role', 'setup']);
  });

  it('shows the one tag for a model alone, or an effort alone, still to come', () => {
    expect(tileFooter(agent({ model: 'opus' }), 0, [], QUIET_TILE).shown).toEqual([{ kind: 'setup', model: 'opus', effort: null, pending: null }]);
    const coming = tileFooter(agent({ effort: 'low', effortPending: 'after-turn' }), 0, [], QUIET_TILE).shown;
    expect(coming).toEqual([{ kind: 'setup', model: null, effort: 'low', pending: 'after-turn' }]);
    expect(setupText(coming[0] as Parameters<typeof setupText>[0])).toBe('Low…');
  });

  it('shows no tag for the harness’s own model and effort', () => {
    expect(tileFooter(agent(), 0, [], QUIET_TILE).shown).toEqual([]);
  });

  it('keeps Max effort a tag of its own', () => {
    expect(tileFooter(agent({ model: 'opus', effort: 'max' }), 0, [], QUIET_TILE).shown).toEqual([
      { kind: 'setup', model: 'opus', effort: null, pending: null },
      { kind: 'effort', effort: 'max', pending: null },
    ]);
    expect(tileFooter(agent({ effort: 'max' }), 0, [], QUIET_TILE).shown).toEqual([{ kind: 'effort', effort: 'max', pending: null }]);
  });

  it('leaves the muted bell out: it is beside the name', () => {
    expect(tileFooter(agent({ issue, muted: true }), 0, [], QUIET_TILE).shown).toEqual([{ kind: 'issue', issue }]);
  });
});

describe('a button shown only on hover, in the footer', () => {
  const badge = (width: number, rank: number): FooterItem => ({ kind: 'badge', width, rank });
  const fixed = (width: number): FooterItem => ({ kind: 'fixed', width });
  const plus = (width: number): FooterItem => ({ kind: 'plus', width });
  const hover = (width: number): FooterItem => ({ kind: 'hover', width });
  // A scheduled agent's footer: its setup, its clock (the first badge to fold), the "+N", its state and Wake now.
  const scheduled = (wake: number) => [badge(90, 1), badge(100, 0), plus(25), fixed(90), hover(wake)];

  it('keeps its spot while everything fits, so showing it moves nothing', () => {
    expect(footerFold({ items: scheduled(60), available: 360, gap: 5, maxLines: 1, plusShown: false })).toEqual({ hoverHidden: false, folded: 0, crewTight: false, squeezed: false });
  });

  it('gives way first when it doesn’t fit, and the clock stays: no badge folds for it, and no "+N" shows', () => {
    expect(footerFold({ items: scheduled(80), available: 300, gap: 5, maxLines: 1, plusShown: false })).toEqual({ hoverHidden: true, folded: 0, crewTight: false, squeezed: false });
  });

  it('gives way before the badges that still fold without it', () => {
    expect(footerFold({ items: scheduled(80), available: 250, gap: 5, maxLines: 1, plusShown: false })).toEqual({ hoverHidden: true, folded: 1, crewTight: false, squeezed: false });
  });
});

describe('a huddle’s crew row, in the footer', () => {
  const badge = (width: number, rank: number): FooterItem => ({ kind: 'badge', width, rank });
  const fixed = (width: number): FooterItem => ({ kind: 'fixed', width });
  const plus = (width: number): FooterItem => ({ kind: 'plus', width });
  const crew = (width: number, tightWidth: number): FooterItem => ({ kind: 'crew', width, tightWidth });
  // A huddle's footer: a badge, the "+N", its state word, its crew of three, and its button.
  const huddle = [badge(60, 0), plus(25), fixed(90), crew(60, 40), fixed(50)];
  const fit = (available: number) => footerFold({ items: huddle, available, gap: 5, maxLines: 1, plusShown: false });

  it('stays whole while everything fits', () => {
    expect(fit(280)).toEqual({ hoverHidden: false, folded: 0, crewTight: false, squeezed: false });
  });

  it('ranks above every badge: the badges fold first, and the row stays whole', () => {
    expect(fit(240)).toEqual({ hoverHidden: false, folded: 1, crewTight: false, squeezed: false });
  });

  it('draws tight, one robot and a "+N", only once every badge has folded and the line is still too long', () => {
    expect(fit(220)).toEqual({ hoverHidden: false, folded: 1, crewTight: true, squeezed: false });
  });

  it('keeps to its line when even the tight row leaves no room, its state word giving way rather than its button dropping a row', () => {
    // Ready to merge with two helpers: the word (140), the tight row (one robot and "+2", as tight as it gets beside a
    // button) and Merge (70) are 275 wide in a 245 footer. Nothing folds; the footer is squeezed.
    const ready = [fixed(140), crew(55, 55), fixed(70)];
    expect(footerFold({ items: ready, available: 245, gap: 5, maxLines: 1, plusShown: false })).toEqual({ hoverHidden: false, folded: 0, crewTight: true, squeezed: true });
    expect(footerFold({ items: ready, available: 275, gap: 5, maxLines: 1, plusShown: false })).toEqual({ hoverHidden: false, folded: 0, crewTight: false, squeezed: false });
  });

  it('brings back the badges that fit beside the tight row', () => {
    const items = [badge(30, 0), badge(30, 1), plus(25), fixed(90), crew(80, 30), fixed(50)];
    expect(footerFold({ items, available: 250, gap: 5, maxLines: 1, plusShown: false })).toEqual({ hoverHidden: false, folded: 0, crewTight: true, squeezed: false });
  });

  it('goes tight beside a state word that fits only by shrinking: its natural width counts, not its shrunk one', () => {
    // Needing you, the footer doesn't wrap: the word "Needs you" and its time (150 wide) would shrink to the 85 left
    // beside a whole row and the Answer button, and the row would draw over it.
    const needsYou = (word: number) => [fixed(word), crew(60, 40), fixed(50)];
    expect(footerFold({ items: needsYou(85), available: 205, gap: 5, maxLines: 1, plusShown: false }).crewTight).toBe(false);
    expect(footerFold({ items: needsYou(150), available: 205, gap: 5, maxLines: 1, plusShown: false }).crewTight).toBe(true);
  });

  it("folds a huddle band's issue chip, then its age, then its pull request, before its robots go tight", () => {
    // A Porthole or Shelf band: its state word, its issue and pull request chips, the "+N", its robots, then its age (350
    // wide with nothing folded).
    const band = [fixed(110), badge(70, GLANCE_FOLD_RANK.issue), badge(50, GLANCE_FOLD_RANK.pr), plus(25), crew(60, 40), badge(40, GLANCE_FOLD_RANK.age)];
    const fit = (available: number) => footerFold({ items: band, available, gap: 5, maxLines: 1, plusShown: false, plusFrom: GLANCE_FOLD_RANK.pr });
    expect(fit(350)).toEqual({ hoverHidden: false, folded: 0, crewTight: false, squeezed: false });
    // The issue and the age fold quietly: no "+N" takes room for them.
    expect(fit(275)).toEqual({ hoverHidden: false, folded: 1, crewTight: false, squeezed: false });
    expect(fit(270)).toEqual({ hoverHidden: false, folded: 2, crewTight: false, squeezed: false });
    // The pull request, which a ready-to-merge huddle is opened for, goes last, and leaves a "+1" in its place.
    expect(fit(205)).toEqual({ hoverHidden: false, folded: 3, crewTight: false, squeezed: false });
    expect(fit(200)).toEqual({ hoverHidden: false, folded: 3, crewTight: true, squeezed: false });
    expect(fit(170)).toEqual({ hoverHidden: false, folded: 3, crewTight: true, squeezed: true });
  });

  it('keeps Classic\'s "+N" for every badge: one folded below `plusFrom` takes its room too', () => {
    const items = [badge(70, 0), badge(50, 1), plus(25), fixed(100)];
    // 70 + 50 + 100 and two gaps fit 230; folding the first badge leaves 50 + 25 + 100 and two gaps, 185.
    expect(foldCount({ items, available: 200, gap: 5, maxLines: 1, plusShown: false })).toBe(1);
    expect(foldCount({ items, available: 180, gap: 5, maxLines: 1, plusShown: false })).toBe(2);
    // From rank 1 on, the first folds quietly (155 fits 180) and only the second brings the "+N".
    expect(foldCount({ items, available: 180, gap: 5, maxLines: 1, plusShown: false, plusFrom: 1 })).toBe(1);
  });

  it('draws tight with no badges at all, when its state word and button leave it no room', () => {
    expect(footerFold({ items: [fixed(90), crew(60, 40), fixed(50)], available: 190, gap: 5, maxLines: 1, plusShown: false })).toEqual({ hoverHidden: false, folded: 0, crewTight: true, squeezed: false });
    expect(footerFold({ items: [fixed(90), crew(60, 40), fixed(50)], available: 210, gap: 5, maxLines: 1, plusShown: false })).toEqual({ hoverHidden: false, folded: 0, crewTight: false, squeezed: false });
  });
});
