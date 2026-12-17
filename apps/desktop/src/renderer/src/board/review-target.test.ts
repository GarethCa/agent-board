import { describe, expect, it } from 'vitest';
import type { Agent, Zone } from '@agent-board/daemon/protocol';
import type { RepoValue } from './RepoField';
import { lastUsedRepo, pickPlace, reviewable, reviewSpawn, startPlace, type PlacePick } from './review-target';

const zone = (fields: Partial<Zone>) => ({ id: 'z', repoRoot: '/r/storefront', defaultRepo: null, ...fields }) as Zone;
const agent = (sessionId: string, fields: Partial<Agent>) =>
  ({ sessionId, name: sessionId, zoneId: 'z', repoRoot: '/r/storefront', branch: `${sessionId}-branch`, ...fields }) as Agent;

describe('what a reviewer started in a zone can review', () => {
  it('is the branch of each agent in the zone or of its repo, newest first, never a branchless one', () => {
    const agents = [agent('a', {}), agent('b', { zoneId: 'other' }), agent('c', { branch: '' }), agent('d', { zoneId: 'other', repoRoot: '/r/api' })];

    expect(reviewable(zone({}), agents).map((each) => each.sessionId)).toEqual(['b', 'a']);
  });

  it('includes an agent of another repo in the zone, and starts the reviewer in that agent’s repo', () => {
    const api = agent('api', { repoRoot: '/r/api', branch: 'fix-login-flake' });

    expect(reviewable(zone({}), [api])).toEqual([api]);
    expect(reviewSpawn(zone({}), api)).toEqual({ baseBranch: 'fix-login-flake', baseAgent: 'api', repo: { path: '/r/api' } });
  });

  it('starts it in the zone’s own repo for one of its agents, so nothing is added to the recent repos', () => {
    expect(reviewSpawn(zone({}), agent('a', {}))).toEqual({ baseBranch: 'a-branch', baseAgent: 'a' });
  });

  it('always names the repo in a group, whose repo is its default repo or none', () => {
    const group = zone({ repoRoot: null, defaultRepo: '/r/storefront' });

    expect(reviewSpawn(group, agent('a', {}))).toEqual({ baseBranch: 'a-branch', baseAgent: 'a', repo: { path: '/r/storefront' } });
  });

  it('reviews the checked-out branch of the zone’s repo when no agent is picked', () => {
    expect(reviewSpawn(zone({}), undefined)).toEqual({});
  });
});

describe('where New agent starts, pick by pick', () => {
  const builder = agent('builder', { repoRoot: '/r/ledger' });
  const older = agent('older', { repoRoot: '/r/api' });
  const candidates = [builder, older];
  const folder = (path: string): RepoValue => ({ kind: 'folder', path, branch: null });
  const [scratch, none]: RepoValue[] = [{ kind: 'scratch' }, { kind: 'none' }];

  /** Each step: the role, or what is picked; then the repo shown and what is reviewed (`own`: the repo's own branch). */
  type Step = [does: 'reviewer' | 'implementer' | PlacePick, repo: string, reviews: string];
  const walk = (first: RepoValue, steps: Step[], group = true) => {
    let picks = { repo: first, base: '', review: 'builder' } as Parameters<typeof pickPlace>[0];
    let reviewing = false;
    return steps.map(([does]): Step => {
      if (typeof does === 'string') reviewing = does === 'reviewer';
      else picks = pickPlace(picks, does, { group, candidates });
      const { repo, reviewed } = startPlace(picks, { reviewing, group, candidates });
      return [does, reviewed?.repoRoot ?? (repo.kind === 'folder' ? repo.path : repo.kind), reviewing ? (reviewed?.sessionId ?? 'own') : '-'];
    });
  };

  const CASES: [name: string, first: RepoValue, steps: Step[]][] = [
    ['a scratch repo is back for another role, and for another agent', scratch!, [
      ['reviewer', '/r/ledger', 'builder'],
      [{ review: '' }, '/r/ledger', 'own'],
      ['implementer', 'scratch', '-'],
      ['reviewer', '/r/ledger', 'own'],
      [{ review: 'older' }, '/r/api', 'older'],
      ['implementer', 'scratch', '-'],
    ]],
    ['no repo is back for another role', none!, [
      ['reviewer', '/r/ledger', 'builder'],
      [{ review: '' }, '/r/ledger', 'own'],
      ['implementer', 'none', '-'],
    ]],
    ['a folder is the repo whose own branch is reviewed, and is kept', folder('/r/web'), [
      ['reviewer', '/r/ledger', 'builder'],
      [{ review: '' }, '/r/web', 'own'],
      [{ review: 'builder' }, '/r/ledger', 'builder'],
      ['implementer', '/r/web', '-'],
    ]],
    ['a repo picked by hand during the review is the user’s', scratch!, [
      ['reviewer', '/r/ledger', 'builder'],
      [{ review: '' }, '/r/ledger', 'own'],
      [{ repo: folder('/r/web') }, '/r/web', 'own'],
      ['implementer', '/r/web', '-'],
    ]],
    ['a scratch repo picked by hand during the review has no branch, so an agent is reviewed', folder('/r/web'), [
      ['reviewer', '/r/ledger', 'builder'],
      [{ review: '' }, '/r/web', 'own'],
      [{ repo: scratch! }, '/r/ledger', 'builder'],
      ['implementer', 'scratch', '-'],
    ]],
  ];

  it.each(CASES)('%s', (_name, first, steps) => {
    expect(walk(first, steps)).toEqual(steps);
  });

  it('reviews the repo’s own branch in a repo zone, whose repo is never picked', () => {
    const steps: Step[] = [['reviewer', '/r/ledger', 'builder'], [{ review: '' }, 'scratch', 'own'], ['implementer', 'scratch', '-']];
    expect(walk(scratch!, steps, false)).toEqual(steps);
  });

  it('has nothing to review with no agent and no repo', () => {
    expect(startPlace({ repo: scratch!, base: '', review: '' }, { reviewing: true, group: true, candidates: [] })).toEqual({ repo: scratch, reviewed: undefined, ownBranch: false });
  });

  it('starts from the branch a folder comes with, and forgets the one typed for another repo', () => {
    const place = { group: true, candidates };
    const typed = pickPlace({ repo: scratch!, base: '', review: 'builder' }, { base: 'release' }, place);
    expect(typed.base).toBe('release');
    expect(pickPlace(typed, { repo: { kind: 'folder', path: '/r/web', branch: 'dev' } }, place).base).toBe('dev');
    expect(pickPlace(typed, { review: '' }, place).base).toBe('');
  });
});

describe('the recent folders arriving in New agent', () => {
  const ledger = { path: '/r/ledger', branch: 'main' };
  const open = { starting: false, byUser: false, byGroup: false, byReview: false };

  it('show the last one used, while nothing has settled the repo', () => {
    expect(lastUsedRepo(ledger, open)).toEqual({ kind: 'folder', path: '/r/ledger', branch: 'main' });
    expect(lastUsedRepo(undefined, open)).toBeUndefined();
  });

  it('leave the repo alone during a start, so why it failed is never shown under another', () => {
    expect(lastUsedRepo(ledger, { ...open, starting: true })).toBeUndefined();
  });

  it.each(['byUser', 'byGroup', 'byReview'] as const)('leave the repo alone once it is settled %s', (by) => {
    expect(lastUsedRepo(ledger, { ...open, [by]: true })).toBeUndefined();
  });
});
