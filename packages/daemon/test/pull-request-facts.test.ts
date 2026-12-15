import { onTestFinished, describe, expect, it } from 'vitest';
import { pullRequestWatchFacts, ghLogin, type PullRequestWatchFacts } from '@agent-board/tracker';
import { createFakeGitHub, FAKE_GITHUB_STATE } from '@agent-board/tracker/testing';
import { createPullRequestFacts } from '../src/pull-request-facts.ts';
import { createFakeClock } from './fake-clock.ts';

const pullRequest = { repo: 'acme/app', number: 41, title: 'Cap the retries', headRefName: 'cap-retries', state: 'OPEN' as const, isDraft: false, statusCheckRollup: [] };

function setup() {
  const github = createFakeGitHub({ ...FAKE_GITHUB_STATE, pullRequests: [pullRequest, { ...pullRequest, number: 42 }] });
  onTestFinished(github.dispose);
  const clock = createFakeClock(new Date('2026-12-02T09:00:00Z'));
  const facts = createPullRequestFacts({ clock, read: (ref) => pullRequestWatchFacts(ref, { gh: github.gh }), login: () => ghLogin({ gh: github.gh }) });
  const views = () => github.calls().filter((call) => call.args[0] === 'pr').map((call) => call.args[2]);
  const logins = () => github.calls().filter((call) => call.args[0] === 'api').length;
  return { github, clock, facts, views, logins };
}

describe('createPullRequestFacts', () => {
  it('reads a pull request once a minute however many ask, sharing a read under way', async () => {
    const { clock, facts, views } = setup();
    const ref = { repo: 'acme/app', number: 41 };
    const [first, second] = await Promise.all([facts.get(ref), facts.get({ repo: 'Acme/App', number: 41 })]);
    expect(first).toBe(second);
    clock.advance(59_000);
    expect(await facts.get(ref)).toBe(first);
    await facts.get({ repo: 'acme/app', number: 42 });
    expect(views()).toEqual(['41', '42']);
    clock.advance(1_000);
    expect(await facts.get(ref)).not.toBe(first);
    expect(views()).toEqual(['41', '42', '41']);
  });

  it('reads now when asked for a fresh read, and shares that read from then on', async () => {
    const { github, clock, facts, views } = setup();
    const ref = { repo: 'acme/app', number: 41 };
    const first = await facts.get(ref);
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [{ ...pullRequest, state: 'MERGED' as const }] });
    clock.advance(10_000);
    expect(await facts.get(ref)).toBe(first);
    const fresh = await facts.get(ref, { fresh: true });
    expect(fresh).not.toBe(first);
    expect(fresh.state).toBe('merged');
    clock.advance(59_000);
    expect(await facts.get(ref)).toBe(fresh);
    expect(views()).toEqual(['41', '41']);
  });

  it('keeps a fresh read when a read it overtook fails', async () => {
    const { clock } = setup();
    const pending: { resolve(facts: PullRequestWatchFacts): void; reject(error: Error): void }[] = [];
    let reads = 0;
    const facts = createPullRequestFacts({
      clock,
      read: () => {
        reads += 1;
        return new Promise((resolve, reject) => pending.push({ resolve, reject }));
      },
      login: async () => 'octocat',
    });
    const ref = { repo: 'acme/app', number: 41 };
    const read = { ...ref, state: 'open' } as PullRequestWatchFacts;
    const older = facts.get(ref);
    const fresh = facts.get(ref, { fresh: true });
    pending[0]!.reject(new Error('gh timed out'));
    await expect(older).rejects.toThrow('gh timed out');
    pending[1]!.resolve(read);
    expect(await fresh).toBe(read);
    expect(await facts.get(ref)).toBe(read);
    expect(reads).toBe(2);
  });

  it('keeps no failed read: the next ask reads again', async () => {
    const { github, facts, views } = setup();
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [], unreadableRepos: ['acme/app'] });
    await expect(facts.get({ repo: 'acme/app', number: 41 })).rejects.toThrow(/SAML/);
    github.setState({ ...FAKE_GITHUB_STATE, pullRequests: [pullRequest] });
    await expect(facts.get({ repo: 'acme/app', number: 41 })).resolves.toMatchObject({ number: 41 });
    expect(views()).toEqual(['41', '41']);
  });

  it('asks who gh is signed in as once', async () => {
    const { facts, logins } = setup();
    expect(await Promise.all([facts.viewer(), facts.viewer()])).toEqual(['octocat', 'octocat']);
    expect(await facts.viewer()).toBe('octocat');
    expect(logins()).toBe(1);
  });
});
