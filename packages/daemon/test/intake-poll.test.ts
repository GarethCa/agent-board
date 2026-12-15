import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createMemoryCredentialStore, RECORDED_GH_NEW_ISSUES, RECORDED_LINEAR_NEW_ISSUES, replayFetch, replayGhApi, type HttpInteraction } from '@agent-board/tracker/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { createIntakeStore, type IntakeStore } from '../src/intake-flows.ts';
import { createIntakePolls, watchOf } from '../src/intake-poll.ts';
import { migrate } from '../src/migrate.ts';
import type { IntakeGraph, IntakeItemInput, IntakeSource } from '../src/protocol.ts';
import { createFakeClock, type FakeClock } from './fake-clock.ts';
import { insertFlowBoard } from './helpers.ts';

const linearFixtures = JSON.parse(readFileSync(RECORDED_LINEAR_NEW_ISSUES, 'utf8')) as { interactions: HttpInteraction[] };

const graphOf = (...sources: IntakeSource[]): IntakeGraph => ({
  sources,
  nodes: [{ id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} }],
});
const github = (config: Record<string, unknown>): IntakeSource => ({ id: 'gh', kind: 'github', name: 'GitHub issues', next: 'drop', config });
const linear = (config: Record<string, unknown>): IntakeSource => ({ id: 'lin', kind: 'linear', name: 'Linear · Triage', next: 'drop', config });

let db: DatabaseSync;
let clock: FakeClock;
let store: IntakeStore;

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  insertFlowBoard(db);
  clock = createFakeClock(new Date('2026-12-02T09:00:00Z'));
  store = createIntakeStore(db, clock);
});

/** A poller on the recorded answers, and what it put into which flow. */
async function poller(options: { gh?: ReturnType<typeof replayGhApi>; linearKey?: string | null; linear?: HttpInteraction[] } = {}) {
  const gh = options.gh ?? replayGhApi(RECORDED_GH_NEW_ISSUES);
  const replay = replayFetch([...linearFixtures.interactions, ...(options.linear ?? [])]);
  const credentials = createMemoryCredentialStore();
  let linearCalls = 0;
  if (options.linearKey !== null) await credentials.set('linear', options.linearKey ?? 'lin_api_test');
  const put: { flowId: string; sourceId: string; input: IntakeItemInput }[] = [];
  const polls = createIntakePolls({
    db,
    store,
    credentials,
    clock,
    put: (flowId, sourceId, input) => {
      put.push({ flowId, sourceId, input });
      return {} as never;
    },
    github: { run: gh.run },
    linear: {
      fetch: (input, init) => {
        linearCalls++;
        return replay.fetch(input, init);
      },
    },
  });
  return { polls, put, gh, credentials, linearCalls: () => linearCalls };
}

const minutes = (n: number) => clock.advance(n * 60_000);

describe('a GitHub source', () => {
  it("starts at the repo's newest number, then brings in each new issue once, oldest first, by its field map", async () => {
    const flow = store.create('fb', 'Inbox', graphOf(github({ repos: ['acme/app'] })), { kind: 'user' });
    const { polls, put } = await poller();
    await polls.tick();
    expect(put).toEqual([]);
    expect(polls.handlers['intake.poll']({ flowId: flow.id, sourceId: 'gh' }, undefined)).toMatchObject({ cursors: [{ scope: 'acme/app', after: '#40' }] });

    minutes(1);
    await polls.tick();
    expect(put.map((each) => each.input.title)).toEqual(['Dark mode for settings', 'Login button does nothing on Safari']);
    expect(put[1]).toMatchObject({
      flowId: flow.id,
      sourceId: 'gh',
      input: {
        body: 'Steps: open the app in Safari, press Log in.\nNothing happens.',
        from: 'octocat',
        link: 'https://github.com/acme/app/issues/43',
        fields: { kind: 'issue', repo: 'acme/app', number: 43, labels: ['bug', 'web'], state: 'open' },
      },
    });

    minutes(1);
    await polls.tick();
    expect(put).toHaveLength(2);
  });

  it('waits a minute between polls', async () => {
    store.create('fb', 'Inbox', graphOf(github({ repos: ['acme/app'] })), { kind: 'user' });
    const { polls, gh } = await poller();
    await polls.tick();
    clock.advance(30_000);
    await polls.tick();
    expect(gh.calls).toHaveLength(1);
    clock.advance(30_000);
    await polls.tick();
    expect(gh.calls).toHaveLength(2);
  });

  it('brings in pull requests only when asked', async () => {
    store.create('fb', 'Inbox', graphOf(github({ repos: ['acme/app'], pulls: true })), { kind: 'user' });
    const { polls, put } = await poller();
    await polls.tick();
    minutes(1);
    await polls.tick();
    expect(put.map((each) => each.input.fields.number)).toEqual([41, 42, 43]);
    expect(put[1]!.input.fields.kind).toBe('pullRequest');

  });

  it('brings in only the issues with any of its labels, and moves its cursor past the rest', async () => {
    const flow = store.create('fb', 'Inbox', graphOf(github({ repos: ['acme/app'], labels: ['bug', 'nothing'] })), { kind: 'user' });
    const { polls, put } = await poller();
    await polls.tick();
    minutes(1);
    await polls.tick();
    expect(put.map((each) => each.input.fields.number)).toEqual([43]);
    expect(polls.handlers['intake.poll']({ flowId: flow.id, sourceId: 'gh' }, undefined)).toMatchObject({ labels: ['bug', 'nothing'], cursors: [{ scope: 'acme/app', after: '#43' }] });
  });

  it('reads nothing twice after a restart: its cursor is in the database', async () => {
    store.create('fb', 'Inbox', graphOf(github({ repos: ['acme/app'] })), { kind: 'user' });
    const first = await poller();
    await first.polls.tick();
    minutes(1);
    await first.polls.tick();
    expect(first.put).toHaveLength(2);
    first.polls.stop();

    minutes(1);
    const second = await poller();
    await second.polls.tick();
    minutes(1);
    await second.polls.tick();
    expect(second.gh.calls).toHaveLength(2);
    expect(second.put).toEqual([]);
  });

  it('puts nothing more once stopped, and stop waits for the poll under way', async () => {
    store.create('fb', 'Inbox', graphOf(github({ repos: ['acme/app'] })), { kind: 'user' });
    const recorded = replayGhApi(RECORDED_GH_NEW_ISSUES);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let hold = false;
    const gh = { ...recorded, run: async (args: string[]) => (hold ? held.then(() => recorded.run(args)) : recorded.run(args)) };
    const { polls, put } = await poller({ gh });
    await polls.tick();
    hold = true;
    minutes(1);
    const polling = polls.tick();
    let stopped = false;
    const stopping = polls.stop().then(() => (stopped = true));
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await Promise.all([polling, stopping]);
    expect(put).toEqual([]);
    expect(db.prepare('SELECT cursors FROM intake_poll_cursors').get()).toEqual({ cursors: JSON.stringify({ 'acme/app': { after: 40 } }) });
  });

  it("uses the source's own field map over the built-in one", async () => {
    store.create('fb', 'Inbox', graphOf(github({ repos: ['acme/app'], fields: { title: '[$.repo#$.number] $.title' } })), { kind: 'user' });
    const { polls, put } = await poller();
    await polls.tick();
    minutes(1);
    await polls.tick();
    expect(put[0]!.input).toMatchObject({ title: '[acme/app#41] Dark mode for settings', from: 'mona' });
  });

  it('backs off on a rate limit, says so on the source and in the log, and says when it reads again', async () => {
    const path = 'repos/acme/app/issues?state=all&sort=created&direction=desc&per_page=100&page=1';
    const recorded = JSON.parse(readFileSync(RECORDED_GH_NEW_ISSUES, 'utf8')) as Record<string, unknown>;
    const refuse: Record<string, string> = { [path]: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' };
    const gh = replayGhApi(recorded, refuse);
    const flow = store.create('fb', 'Inbox', graphOf(github({ repos: ['acme/app'] })), { kind: 'user' });
    const { polls, put } = await poller({ gh });
    await polls.tick();
    minutes(1);
    await polls.tick();
    const limited = polls.handlers['intake.poll']({ flowId: flow.id, sourceId: 'gh' }, undefined) as { rateLimitedUntil: string | null; error: string | null };
    expect(limited.rateLimitedUntil).toBe('2026-12-02T09:03:00.000Z');
    expect(limited.error).toMatch(/rate limit/);
    expect(store.logLines(flow.id, 10).map((line) => line.detail)).toContain("GitHub issues waits until 09:03 UTC: GitHub's API rate limit was reached");

    minutes(1);
    await polls.tick();
    expect(gh.calls).toHaveLength(2);

    delete refuse[path];
    minutes(1);
    await polls.tick();
    expect(put).toHaveLength(2);
    expect(polls.handlers['intake.poll']({ flowId: flow.id, sourceId: 'gh' }, undefined)).toMatchObject({ error: null, rateLimitedUntil: null });
    expect(store.logLines(flow.id, 1)[0]!.detail).toBe('GitHub issues reads again');
  });

  it('says since when a source keeps failing to read, until it reads again', async () => {
    const path = 'repos/acme/app/issues?state=all&sort=created&direction=desc&per_page=100&page=1';
    const refuse: Record<string, string> = { [path]: 'gh: Bad credentials (HTTP 401)' };
    const gh = replayGhApi(JSON.parse(readFileSync(RECORDED_GH_NEW_ISSUES, 'utf8')) as Record<string, unknown>, refuse);
    const flow = store.create('fb', 'Inbox', graphOf(github({ repos: ['acme/app'] })), { kind: 'user' });
    const { polls } = await poller({ gh });
    // Its first read only finds where to start, which asks for the newest issue alone.
    await polls.tick();
    minutes(10);
    for (let read = 0; read < 3; read++) {
      await polls.tick();
      minutes(10);
    }
    expect(polls.failing(flow.id, 3)).toEqual([{ sourceId: 'gh', error: expect.stringMatching(/401/), failures: 3, since: Date.parse('2026-12-02T09:10:00Z') }]);
    expect(polls.failing(flow.id, 4)).toEqual([]);

    // A source failing from before its start was kept is taken as failing since its last read.
    db.exec('UPDATE intake_poll_cursors SET failing_since = NULL');
    expect(polls.failing(flow.id, 3)[0]!.since).toBe(Date.parse('2026-12-02T09:30:00Z'));

    delete refuse[path];
    await polls.tick();
    expect(polls.failing(flow.id, 1)).toEqual([]);
  });

  it('says why a source it cannot read is wrong, without asking GitHub, and reads it as soon as it is put right', async () => {
    const flow = store.create('fb', 'Inbox', graphOf(github({ repos: ['not a repo'] })), { kind: 'user' });
    const { polls, gh } = await poller();
    await polls.tick();
    expect(gh.calls).toEqual([]);
    expect(polls.handlers['intake.poll']({ flowId: flow.id, sourceId: 'gh' }, undefined)).toMatchObject({ error: 'not a repo is not a repo (owner/name)', nextAt: '2026-12-02T09:01:00.000Z' });
    expect(watchOf(github({}))).toBe('it names no repo to watch');

    store.save(flow.id, flow.version, flow.name, graphOf(github({ repos: ['acme/app'] })), { kind: 'user' });
    await polls.tick();
    expect(gh.calls).toHaveLength(1);
    expect(polls.handlers['intake.poll']({ flowId: flow.id, sourceId: 'gh' }, undefined)).toMatchObject({ error: null, cursors: [{ scope: 'acme/app', after: '#40' }] });
  });

  it('drops the old error once its config changes, so its first read after is not taken for a config it cannot use', async () => {
    const flow = store.create('fb', 'Inbox', graphOf(github({ repos: ['not a repo'] })), { kind: 'user' });
    const recorded = replayGhApi(RECORDED_GH_NEW_ISSUES);
    const during: unknown[] = [];
    const { polls } = await poller({
      gh: {
        ...recorded,
        run: (...args: Parameters<typeof recorded.run>) => {
          during.push(polls.failing(flow.id, 3));
          return recorded.run(...args);
        },
      },
    });
    await polls.tick();
    expect(polls.failing(flow.id, 3)).toMatchObject([{ sourceId: 'gh', failures: 0 }]);

    store.save(flow.id, flow.version, flow.name, graphOf(github({ repos: ['acme/app'] })), { kind: 'user' });
    await polls.tick();
    expect(during).toEqual([[]]);
  });
});

describe('a Linear source', () => {
  /** A 429 from Linear for team `team`, its limit lifting `inMs` from now by the real clock, as Linear's header gives it. */
  const limitedFor = (team: string, inMs: number): HttpInteraction => {
    const request = linearFixtures.interactions[0]!.request;
    return {
      request: { ...request, body: { ...(request.body as object), variables: { filter: { team: { key: { eq: team } }, createdAt: { gte: '2026-12-02T08:50:00.000Z' } }, first: 100 } } },
      response: { status: 429, body: { errors: [{ message: 'Too many requests' }] }, headers: { 'x-ratelimit-requests-reset': String(Date.now() + inMs) } },
    };
  };
  /** A recorded answer for team `team` asked again from `since`, as a new source asks for where to start a few minutes on. */
  const askedFrom = (team: string, since: string): HttpInteraction => {
    const recorded = linearFixtures.interactions.find((each) => JSON.stringify(each.request.body).includes(`"eq":"${team}"`))!;
    const body = recorded.request.body as { query: string; variables: { filter: object } };
    return { ...recorded, request: { ...recorded.request, body: { ...body, variables: { ...body.variables, filter: { ...body.variables.filter, createdAt: { gte: since } } } } } };
  };
  const pollOf = (polls: Awaited<ReturnType<typeof poller>>['polls'], flowId: string) =>
    polls.handlers['intake.poll']({ flowId, sourceId: 'lin' }, undefined) as { rateLimitedUntil: string | null; error: string | null; nextAt: string };

  it("starts from the team's newest issue, then brings in each new one once across pages, with the key from the keychain", async () => {
    const flow = store.create('fb', 'Inbox', graphOf(linear({ teams: ['ENG'] })), { kind: 'user' });
    const { polls, put } = await poller();
    await polls.tick();
    expect(put).toEqual([]);
    expect(polls.handlers['intake.poll']({ flowId: flow.id, sourceId: 'lin' }, undefined)).toMatchObject({ cursors: [{ scope: 'ENG', after: '2026-12-02T08:55:00.000Z' }] });
    minutes(1);
    await polls.tick();
    expect(put.map((each) => [each.input.title, each.input.from, each.input.body])).toEqual([
      ['Add a dark theme', '', ''],
      ['Export to CSV times out', 'Ada Lovelace', 'Large boards never finish exporting.'],
    ]);
    expect(put[1]!.input.fields).toMatchObject({ identifier: 'ENG-8', team: 'ENG', state: 'Triage', labels: ['Bug'] });
    expect(polls.handlers['intake.poll']({ flowId: flow.id, sourceId: 'lin' }, undefined)).toMatchObject({
      kind: 'linear',
      watches: ['ENG'],
      fieldMap: { title: '$.title', body: '$.description', from: '$.author', link: '$.url' },
      cursors: [{ scope: 'ENG', after: '2026-12-02T09:03:00.000Z' }],
      polledAt: '2026-12-02T09:01:00.000Z',
      nextAt: '2026-12-02T09:02:00.000Z',
      error: null,
    });
  });

  it('brings in an issue made in the same millisecond as the last one read, and neither again', async () => {
    store.create('fb', 'Inbox', graphOf(linear({ teams: ['ENG'] })), { kind: 'user' });
    const { polls, put } = await poller();
    await polls.tick();
    minutes(1);
    await polls.tick();
    minutes(1);
    await polls.tick();
    expect(put.map((each) => each.input.fields.identifier)).toEqual(['ENG-7', 'ENG-8', 'ENG-9']);
    minutes(1);
    await polls.tick();
    expect(put).toHaveLength(3);
  });

  it('reads nothing twice after a restart', async () => {
    store.create('fb', 'Inbox', graphOf(linear({ teams: ['ENG'] })), { kind: 'user' });
    const first = await poller();
    await first.polls.tick();
    minutes(1);
    await first.polls.tick();
    await first.polls.stop();
    const second = await poller();
    minutes(1);
    await second.polls.tick();
    expect(second.put.map((each) => each.input.fields.identifier)).toEqual(['ENG-9']);
  });

  it('asks for only the labels and states it watches', async () => {
    store.create('fb', 'Inbox', graphOf(linear({ teams: ['ENG'], labels: ['Bug'], states: ['Triage'] })), { kind: 'user' });
    const { polls, put } = await poller();
    await polls.tick();
    minutes(1);
    await polls.tick();
    expect(put.map((each) => each.input.fields.identifier)).toEqual(['ENG-8']);
  });

  it('backs off on a rate limit, doubling while it lasts', async () => {
    const flow = store.create('fb', 'Inbox', graphOf(linear({ teams: ['BUSY'] })), { kind: 'user' });
    const { polls, linearCalls } = await poller({ linear: [askedFrom('BUSY', '2026-12-02T08:52:00.000Z')] });
    await polls.tick();
    expect(pollOf(polls, flow.id).rateLimitedUntil).toBe('2026-12-02T09:02:00.000Z');
    minutes(2);
    await polls.tick();
    expect(linearCalls()).toBe(2);
    expect(pollOf(polls, flow.id).rateLimitedUntil).toBe('2026-12-02T09:06:00.000Z');
  });

  it('waits as long as Linear says, up to half an hour', async () => {
    const flow = store.create('fb', 'Inbox', graphOf(linear({ teams: ['SLOW'] }), linear({ teams: ['STUCK'] })), { kind: 'user' });
    const { polls } = await poller({ linear: [limitedFor('SLOW', 5 * 60_000), limitedFor('STUCK', 2 * 60 * 60_000)] });
    const second = { ...linear({ teams: ['STUCK'] }), id: 'lin2' };
    store.save(flow.id, flow.version, flow.name, graphOf(linear({ teams: ['SLOW'] }), second), { kind: 'user' });
    await polls.tick();
    const slow = Date.parse(pollOf(polls, flow.id).rateLimitedUntil!) - Date.parse('2026-12-02T09:00:00Z');
    expect(slow).toBeGreaterThan(4 * 60_000);
    expect(slow).toBeLessThanOrEqual(5 * 60_000);
    expect(polls.handlers['intake.poll']({ flowId: flow.id, sourceId: 'lin2' }, undefined)).toMatchObject({ rateLimitedUntil: '2026-12-02T09:30:00.000Z' });
  });

  it('says so when the keychain has no Linear key, and reads within a minute of one being added', async () => {
    const flow = store.create('fb', 'Inbox', graphOf(linear({ teams: ['ENG'] })), { kind: 'user' });
    const { polls, linearCalls, credentials } = await poller({ linearKey: null, linear: [askedFrom('ENG', '2026-12-02T08:52:00.000Z')] });
    await polls.tick();
    expect(linearCalls()).toBe(0);
    expect(pollOf(polls, flow.id)).toMatchObject({ error: 'there is no Linear API key in the keychain: add one in Settings', nextAt: '2026-12-02T09:01:00.000Z' });
    expect(store.logLines(flow.id, 1)[0]!.detail).toBe('Linear · Triage could not read: there is no Linear API key in the keychain: add one in Settings');
    minutes(1);
    await polls.tick();
    expect(pollOf(polls, flow.id).nextAt).toBe('2026-12-02T09:02:00.000Z');
    // It cannot read at all, so it fails from its first read, counting no failures.
    expect(polls.failing(flow.id, 3)).toEqual([{ sourceId: 'lin', error: expect.stringMatching(/no Linear API key/), failures: 0, since: Date.parse('2026-12-02T09:00:00Z') }]);
    await credentials.set('linear', 'lin_api_test');
    minutes(1);
    await polls.tick();
    expect(linearCalls()).toBe(1);
    expect(pollOf(polls, flow.id).error).toBeNull();
    expect(polls.failing(flow.id, 1)).toEqual([]);
  });
});

describe('which sources are polled', () => {
  it('polls a paused flow, which keeps collecting, but never a draft', async () => {
    const paused = store.create('fb', 'Paused', graphOf(github({ repos: ['acme/app'] })), { kind: 'user' });
    store.setPaused(paused.id, true, { kind: 'user' });
    store.create('fb', 'Draft', graphOf(github({ repos: ['acme/app'] })), { kind: 'user' }, { assumptions: [], drafter: { tileId: 't', name: 'Drafter' }, closesDrafter: false });
    const { polls, put } = await poller();
    await polls.tick();
    minutes(1);
    await polls.tick();
    expect(new Set(put.map((each) => each.flowId))).toEqual(new Set([paused.id]));
  });

  it("forgets a source's cursor once its flow no longer has it", async () => {
    const flow = store.create('fb', 'Inbox', graphOf(github({ repos: ['acme/app'] })), { kind: 'user' });
    const { polls } = await poller();
    await polls.tick();
    store.save(flow.id, flow.version, flow.name, graphOf(), { kind: 'user' });
    await polls.tick();
    expect(db.prepare('SELECT COUNT(*) AS n FROM intake_poll_cursors').get()).toEqual({ n: 0 });
  });
});
