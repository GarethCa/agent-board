import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isRepoName, latestGitHubNumber, newGitHubIssues, newLinearIssues, RateLimitedError, TrackerError } from '../src/index.ts';
import { RECORDED_GH_NEW_ISSUES, RECORDED_LINEAR_NEW_ISSUES, replayFetch, replayGhApi, type HttpInteraction } from '../src/testing.ts';

const linear = JSON.parse(readFileSync(RECORDED_LINEAR_NEW_ISSUES, 'utf8')) as { interactions: HttpInteraction[] };

describe('new GitHub issues', () => {
  it("starts from the repo's highest number, issue or pull request", async () => {
    const { run } = replayGhApi(RECORDED_GH_NEW_ISSUES);
    expect(await latestGitHubNumber('acme/app', { run })).toBe(40);
  });

  it('gives the issues after the cursor, oldest first, as plain fields; pull requests only when asked', async () => {
    const { run } = replayGhApi(RECORDED_GH_NEW_ISSUES);
    const { issues, latest } = await newGitHubIssues('acme/app', { after: 40 }, { run });
    expect(latest).toBe(43);
    expect(issues.map((issue) => issue.id)).toEqual(['acme/app#41', 'acme/app#43']);
    expect(issues[1]).toEqual({
      kind: 'issue',
      scope: 'acme/app',
      id: 'acme/app#43',
      number: 43,
      title: 'Login button does nothing on Safari',
      body: 'Steps: open the app in Safari, press Log in.\nNothing happens.',
      author: 'octocat',
      labels: ['bug', 'web'],
      state: 'open',
      url: 'https://github.com/acme/app/issues/43',
      createdAt: '2026-12-02T09:02:00Z',
    });
    const { issues: withPulls } = await newGitHubIssues('acme/app', { after: 41, pulls: true }, { run });
    expect(withPulls.map((issue) => [issue.number, issue.kind, issue.body])).toEqual([
      [42, 'pullRequest', ''],
      [43, 'issue', expect.any(String)],
    ]);
  });

  it('keeps the issues with any of the labels it watches, and still reads past the rest', async () => {
    const { run } = replayGhApi(RECORDED_GH_NEW_ISSUES);
    const { issues, latest } = await newGitHubIssues('acme/app', { after: 40, labels: ['feature', 'web'] }, { run });
    expect(issues.map((issue) => issue.number)).toEqual([41, 43]);
    expect((await newGitHubIssues('acme/app', { after: 40, labels: ['nothing'] }, { run })).issues).toEqual([]);
    expect(latest).toBe(43);
  });

  const page = (from: number) =>
    Array.from({ length: 100 }, (_, i) => ({ number: from - i, title: `#${from - i}`, state: 'open', html_url: `https://github.com/a/b/issues/${from - i}`, created_at: '2026-12-02T09:00:00Z' }));
  const base = 'repos/a/b/issues?state=all&sort=created&direction=desc&per_page=100&page=';

  it("reads the next page while a full one hasn't reached the cursor", async () => {
    const { run, calls } = replayGhApi({ [`${base}1`]: page(250), [`${base}2`]: page(150) });
    const { issues, fellShort } = await newGitHubIssues('a/b', { after: 120 }, { run });
    expect(calls).toHaveLength(2);
    expect(issues).toHaveLength(130);
    expect(issues[0]!.number).toBe(121);
    expect(fellShort).toBe(false);
  });

  it('hands back the oldest 500 and leaves the cursor at the last of them, so the next read carries on', async () => {
    const pages = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`${base}${i + 1}`, page(700 - i * 100)]));
    const { run } = replayGhApi(pages);
    const first = await newGitHubIssues('a/b', { after: 50 }, { run });
    expect([first.issues.length, first.issues[0]!.number, first.issues.at(-1)!.number, first.latest]).toEqual([500, 51, 550, 550]);
    const next = await newGitHubIssues('a/b', { after: first.latest }, { run });
    expect([next.issues.length, next.issues[0]!.number, next.latest]).toEqual([150, 551, 700]);
  });

  it('says when it went through every page it may without reaching the cursor', async () => {
    const pages = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`${base}${i + 1}`, page(9000 - i * 100)]));
    const { run, calls } = replayGhApi(pages);
    const { issues, fellShort } = await newGitHubIssues('a/b', { after: 10 }, { run });
    expect([calls.length, fellShort, issues[0]!.number]).toEqual([50, true, 4001]);
  });

  it("names GitHub's rate limit as such", async () => {
    const path = 'repos/acme/app/issues?state=all&sort=created&direction=desc&per_page=100&page=1';
    const { run } = replayGhApi({}, { [path]: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' });
    await expect(newGitHubIssues('acme/app', { after: 0 }, { run })).rejects.toBeInstanceOf(RateLimitedError);
  });

  it("refuses a repo that isn't owner/name without running gh", async () => {
    const { run, calls } = replayGhApi({});
    for (const repo of ['nope', '../..', 'acme/..', 'acme/.', './app', '.acme/app']) {
      await expect(newGitHubIssues(repo, { after: 0 }, { run })).rejects.toBeInstanceOf(TrackerError);
      await expect(latestGitHubNumber(repo, { run })).rejects.toBeInstanceOf(TrackerError);
    }
    expect(calls).toEqual([]);
  });

  it('takes a repo whose name starts with a dot, as `.github` does', () => {
    expect(isRepoName('acme/.github')).toBe(true);
    expect(isRepoName('.github/acme')).toBe(false);
  });
});

describe('new Linear issues', () => {
  const since = '2026-12-02T08:55:00.000Z';
  const options = (interactions: readonly HttpInteraction[] = linear.interactions) => ({ credential: 'lin_api_test', fetch: replayFetch(interactions).fetch });

  it("gives a team's issues made since a time, every page, oldest first, as plain fields", async () => {
    const { issues, fellShort } = await newLinearIssues('ENG', { since }, options());
    expect(fellShort).toBe(false);
    expect(issues.map((issue) => issue.id)).toEqual(['ENG-6', 'ENG-7', 'ENG-8']);
    expect(issues[1]).toEqual({
      kind: 'issue',
      scope: 'ENG',
      id: 'ENG-7',
      title: 'Add a dark theme',
      body: '',
      author: '',
      labels: [],
      state: 'Backlog',
      url: 'https://linear.app/workspace/issue/ENG-7/add-a-dark-theme',
      createdAt: '2026-12-02T09:00:00.000Z',
    });
    expect(issues[2]).toMatchObject({ body: 'Large boards never finish exporting.', author: 'Ada Lovelace', labels: ['Bug'], state: 'Triage' });
  });

  it('asks Linear for the labels and states it watches', async () => {
    const { issues } = await newLinearIssues('ENG', { since, labels: ['Bug'], states: ['Triage'] }, options());
    expect(issues.map((issue) => issue.id)).toEqual(['ENG-8']);
  });

  it('hands back the oldest 500 of every page, newest first as Linear gives them', async () => {
    const query = (linear.interactions[0]!.request.body as { query: string }).query;
    const at = (n: number) => new Date(Date.UTC(2026, 11, 2, 9) + n * 1000).toISOString();
    const pages: HttpInteraction[] = Array.from({ length: 6 }, (_, p) => ({
      request: {
        method: 'POST',
        url: 'https://api.linear.app/graphql',
        body: { query, variables: { filter: { team: { key: { eq: 'BIG' } }, createdAt: { gte: since } }, first: 100, ...(p === 0 ? {} : { after: `c${p}` }) } },
      },
      response: {
        status: 200,
        body: {
          data: {
            issues: {
              pageInfo: { hasNextPage: p < 5, endCursor: `c${p + 1}` },
              nodes: Array.from({ length: 100 }, (_, i) => {
                const n = 600 - p * 100 - i;
                return { identifier: `BIG-${n}`, title: `#${n}`, description: null, url: `https://linear.app/acme/issue/BIG-${n}`, createdAt: at(n), state: { name: 'Triage' }, team: { key: 'BIG' }, creator: null, labels: { nodes: [] } };
              }),
            },
          },
        },
      },
    }));
    const { issues } = await newLinearIssues('BIG', { since }, options(pages));
    expect([issues.length, issues[0]!.id, issues.at(-1)!.id]).toEqual([500, 'BIG-1', 'BIG-500']);
  });

  it("names Linear's rate limit as such, with how long it lasts when Linear says", async () => {
    await expect(newLinearIssues('BUSY', { since: '2026-12-02T08:50:00.000Z' }, options())).rejects.toBeInstanceOf(RateLimitedError);
    const reset = Date.now() + 5 * 60_000;
    const limited: HttpInteraction = {
      request: { ...linear.interactions[0]!.request, body: { ...(linear.interactions[0]!.request.body as object), variables: { filter: { team: { key: { eq: 'SLOW' } }, createdAt: { gte: since } }, first: 100 } } },
      response: { status: 429, body: { errors: [{ message: 'Too many requests' }] }, headers: { 'x-ratelimit-requests-reset': String(reset) } },
    };
    const error = await newLinearIssues('SLOW', { since }, options([limited])).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).retryAfterMs).toBeGreaterThan(4 * 60_000);
    expect((error as RateLimitedError).retryAfterMs).toBeLessThanOrEqual(5 * 60_000);
  });
});
