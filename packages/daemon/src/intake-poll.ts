// An intake flow's polled sources: GitHub and Linear (ADR-0029), and the pull request sources (`intake-pr-watches.ts`).
// The GitHub and Linear sources ask their repos or teams for new issues every minute,
// GitHub through the user's own gh sign-in and Linear with the API key in the keychain, and puts each into the flow as
// an item made by the source's field map. A cursor per repo or team is kept in the database and moved past each issue
// before it is put, so a restart reads nothing twice; a source starts where the tracker is the first time it is
// polled, so nothing from before comes in. A rate limit or a failure backs off, says why on the source and in the
// flow's log, and the source tries again by itself.
import type { DatabaseSync } from 'node:sqlite';
import {
  isRepoName,
  latestGitHubNumber,
  newGitHubIssues,
  newLinearIssues,
  RateLimitedError,
  type CredentialStore,
  type GitHubPollOptions,
  type NewIssue,
} from '@agent-board/tracker';
import type { Clock } from './clock.ts';
import type { IntakeStore } from './intake-flows.ts';
import {
  isPullRequestSourceKind,
  pullRequestReposOf,
  readPullRequestSource,
  type PullRequestCursor,
  type PullRequestSourceKind,
  type PullRequestSourceReadOptions,
} from './intake-pr-watches.ts';
import { fieldMapOf, mappedItem, type IntakeFieldMap } from './intake-webhook.ts';
import { invalidParams, paramsObject, stringParam } from './params.ts';
import {
  INTAKE_POLL_INTERVAL_MS,
  type DaemonMethods,
  type IntakeFlow,
  type IntakeItemInput,
  type IntakeItemSummary,
  type IntakePoll,
  type IntakeSource,
} from './protocol.ts';
import type { RpcHandlers } from './rpc.ts';

type PollMethods = Pick<DaemonMethods, 'intake.poll'>;
type PolledKind = 'github' | 'linear' | PullRequestSourceKind;

/** How often the daemon looks for a source that is due; each is due once a minute, or later while it backs off. */
const TICK_MS = 15_000;
/** The longest a failing or rate-limited source waits before it tries again. */
const MAX_BACKOFF_MS = 30 * 60_000;
/** How far back a new Linear source looks for where to start, so a clock a little ahead of Linear's misses nothing. */
const LINEAR_START_LOOKBACK_MS = 10 * 60_000;
/** Where the keychain keeps the Linear API key: the same one a zone's Linear tracker uses. */
const LINEAR_ACCOUNT = 'linear';

/** Each kind's own field map: the issue's fields are the item's fields, and these four are filled from them. */
const FIELD_MAPS: Record<PolledKind, IntakeFieldMap> = {
  github: { title: '$.title', body: '$.body', from: '$.author', link: '$.url' },
  linear: { title: '$.title', body: '$.description', from: '$.author', link: '$.url' },
  prChangesRequested: { title: '$.title', body: '$.body', from: '$.by', link: '$.url' },
  prNewPush: { title: '$.title', body: '$.body', from: '$.by', link: '$.url' },
};

/** Whether a source of `kind` is polled. */
const isPolled = (kind: string): kind is PolledKind => kind === 'github' || kind === 'linear' || isPullRequestSourceKind(kind);

/** What a source watches, as read from its config: repos or team keys, and its filters; a pull request source's repos, none for all. */
interface Watch {
  kind: PolledKind;
  scopes: string[];
  labels: string[];
  states: string[];
  pulls: boolean;
}

/**
 * A GitHub repo's cursor is the last number read; a Linear team's is the time of the last issue read and its ids; a
 * pull request's, what it showed its source last.
 */
type Cursor = { after: number } | { since: string; seen: string[] } | PullRequestCursor;

interface CursorRow {
  flow_id: string;
  source_id: string;
  cursors: string;
  watch: string;
  polled_at: number | null;
  error: string | null;
  rate_limited: number;
  failures: number;
  next_at: number;
}

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((each) => typeof each === 'string') ? value.map((each) => each.trim()).filter((each) => each !== '') : undefined;

/** The source's config read as what it watches, or why it can't be. */
export function watchOf(source: Pick<IntakeSource, 'kind' | 'config'>): Watch | string {
  const kind = source.kind;
  if (!isPolled(kind)) return `a ${kind} source isn't polled`;
  const { config } = source;
  if (isPullRequestSourceKind(kind)) {
    const repos = pullRequestReposOf(config);
    return typeof repos === 'string' ? repos : { kind, scopes: repos, labels: [], states: [], pulls: false };
  }
  const scopes = strings(kind === 'github' ? config.repos : config.teams);
  const labels = config.labels === undefined ? [] : strings(config.labels);
  const states = config.states === undefined || kind === 'github' ? [] : strings(config.states);
  if (scopes === undefined || scopes.length === 0) return kind === 'github' ? 'it names no repo to watch' : 'it names no team to watch';
  if (labels === undefined) return 'its labels are not a list of names';
  if (states === undefined) return 'its states are not a list of names';
  const badRepo = kind === 'github' ? scopes.find((repo) => !isRepoName(repo)) : undefined;
  if (badRepo !== undefined) return `${badRepo} is not a repo (owner/name)`;
  return { kind, scopes: [...new Set(scopes)], labels, states, pulls: kind === 'github' && config.pulls === true };
}

/** Where a cursor is, as `intake.poll` says it. */
function cursorText(cursor: Cursor): string {
  if ('after' in cursor) return `#${cursor.after}`;
  if ('since' in cursor) return cursor.since;
  if ('head' in cursor) return cursor.head.slice(0, 7);
  return cursor.reviews.length === 1 ? '1 review' : `${cursor.reviews.length} reviews`;
}

/** A source whose config is wrong, or which has no key: it tries again each minute, without backing off. */
class SourceConfigError extends Error {}

/** What a source watches now, as a key to tell whether its config changed since its last poll. */
const watchKey = (source: Pick<IntakeSource, 'kind' | 'config'>) => JSON.stringify(watchOf(source));

/** An issue's fields, as the item's fields and what its field map reads. */
function payloadOf(kind: PolledKind, issue: NewIssue & { number?: number }): Record<string, unknown> {
  const common = { title: issue.title, author: issue.author, labels: issue.labels, state: issue.state, url: issue.url, createdAt: issue.createdAt };
  if (kind === 'github') return { kind: issue.kind, repo: issue.scope, number: issue.number, ...common, body: issue.body };
  return { identifier: issue.id, team: issue.scope, ...common, description: issue.body };
}

/** The item a polled source makes of an issue, by the source's field map. */
function polledItem(source: Pick<IntakeSource, 'kind' | 'config'>, issue: NewIssue & { number?: number }): IntakeItemInput {
  const kind = source.kind === 'github' ? 'github' : 'linear';
  return mappedItem(fieldMapOf(source.config, FIELD_MAPS[kind]), payloadOf(kind, issue));
}

export interface IntakePollsOptions {
  db: DatabaseSync;
  store: IntakeStore;
  /** Where the Linear API key is: the keychain. */
  credentials: CredentialStore;
  clock: Clock;
  /** Puts an item into a flow (the engine's `put`). */
  put(flowId: string, sourceId: string, input: IntakeItemInput): IntakeItemSummary;
  /** How to run gh: its path, or recorded answers in a test. */
  github?: GitHubPollOptions;
  /** Linear's API (a test's fixture server) and fetch. */
  linear?: { apiUrl?: string; fetch?: typeof fetch };
  /** The board's agents' pull requests, and what each shows: what the pull request sources read. */
  pullRequests?: PullRequestSourceReadOptions;
  log?(message: string): void;
}

export function createIntakePolls(options: IntakePollsOptions) {
  const { db, store, credentials, clock } = options;
  const selectRow = db.prepare('SELECT * FROM intake_poll_cursors WHERE flow_id = ? AND source_id = ?');
  const selectRows = db.prepare('SELECT flow_id, source_id FROM intake_poll_cursors');
  const upsertRow = db.prepare(
    `INSERT INTO intake_poll_cursors (flow_id, source_id, cursors, watch, polled_at, error, rate_limited, failures, next_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (flow_id, source_id) DO UPDATE SET cursors = excluded.cursors, watch = excluded.watch, polled_at = excluded.polled_at,
       error = excluded.error, rate_limited = excluded.rate_limited, failures = excluded.failures, next_at = excluded.next_at`,
  );
  const saveCursors = db.prepare('UPDATE intake_poll_cursors SET cursors = ? WHERE flow_id = ? AND source_id = ?');
  const deleteRow = db.prepare('DELETE FROM intake_poll_cursors WHERE flow_id = ? AND source_id = ?');
  // Set at a read's first failure in a row, kept while they go on, and cleared once a read goes well.
  const markFailing = db.prepare('UPDATE intake_poll_cursors SET failing_since = CASE WHEN error IS NOT NULL THEN COALESCE(failing_since, ?) END WHERE flow_id = ? AND source_id = ?');
  // A source it cannot read at all (no key, a config it cannot use) counts no failures: it fails from its first read.
  const selectFailing = db.prepare(
    'SELECT source_id, error, failures, COALESCE(failing_since, polled_at) AS since FROM intake_poll_cursors WHERE flow_id = ? AND error IS NOT NULL AND (failures >= ? OR failures = 0)',
  );

  /** The sources being polled now, by `flow/source`: one poll at a time each. */
  const polling = new Map<string, Promise<void>>();
  let cancel: (() => void) | undefined;
  let stopped = false;

  const rowOf = (flowId: string, sourceId: string) => selectRow.get(flowId, sourceId) as CursorRow | undefined;
  const cursorsOf = (row: CursorRow | undefined): Record<string, Cursor> => (row === undefined ? {} : (JSON.parse(row.cursors) as Record<string, Cursor>));

  /** The flows' polled sources: every flow but a draft, a paused one too, since it keeps collecting. */
  const polledSources = (): { flow: IntakeFlow; source: IntakeSource }[] =>
    store
      .list()
      .filter((flow) => flow.draft === null)
      .flatMap((flow) => flow.graph.sources.filter((source) => isPolled(source.kind)).map((source) => ({ flow, source })));

  /** Each repo or team's new issues, oldest first, the cursor moved past each before it is put. */
  async function read(flow: IntakeFlow, source: IntakeSource, watch: Watch, cursors: Record<string, Cursor>, save: () => void) {
    if (isPullRequestSourceKind(watch.kind)) {
      if (options.pullRequests === undefined) throw new SourceConfigError("this board doesn't watch its agents' pull requests");
      const fieldMap = fieldMapOf(source.config, FIELD_MAPS[watch.kind]);
      return readPullRequestSource(watch.kind, watch.scopes, cursors as Record<string, PullRequestCursor>, {
        ...options.pullRequests,
        now: () => clock.now(),
        save,
        stopped: () => stopped,
        take: (fields) => take(flow, source, `${String(fields.repo)}#${String(fields.number)}`, () => mappedItem(fieldMap, fields)),
      });
    }
    const credential = watch.kind === 'linear' ? await credentials.get(LINEAR_ACCOUNT) : undefined;
    if (watch.kind === 'linear' && (credential === undefined || credential === '')) throw new SourceConfigError('there is no Linear API key in the keychain: add one in Settings');
    for (const scope of watch.scopes) {
      const cursor = cursors[scope];
      if (watch.kind === 'github') {
        const github = options.github ?? {};
        if (cursor === undefined || !('after' in cursor)) {
          cursors[scope] = { after: await latestGitHubNumber(scope, github) };
          save();
          continue;
        }
        const { issues, latest, fellShort } = await newGitHubIssues(scope, { after: cursor.after, labels: watch.labels, pulls: watch.pulls }, github);
        if (fellShort) store.log(flow.id, 'source', null, `${source.name} found more new on ${scope} than it reads at once: the oldest were skipped`);
        for (const issue of issues) {
          cursors[scope] = { after: issue.number };
          if (stopped) throw new Error('the daemon is stopping');
          save();
          take(flow, source, issue.id, () => polledItem(source, issue));
        }
        // Past what it read and left (pull requests, other labels), so the next poll doesn't read them again; at the last
        // one put when more are waiting.
        cursors[scope] = { after: latest };
        save();
      } else {
        const linear = { credential: credential!, ...options.linear };
        if (cursor === undefined || !('since' in cursor)) {
          // From the team's newest issue of late, by Linear's own clock; from a little before now when there is none.
          const since = new Date(clock.now() - LINEAR_START_LOOKBACK_MS).toISOString();
          const { issues } = await newLinearIssues(scope, { since }, linear);
          const latest = issues.reduce((at, issue) => (issue.createdAt > at ? issue.createdAt : at), since);
          cursors[scope] = { since: latest, seen: issues.filter((issue) => issue.createdAt === latest).map((issue) => issue.id) };
          save();
          continue;
        }
        const { issues, fellShort } = await newLinearIssues(scope, { since: cursor.since, labels: watch.labels, states: watch.states }, linear);
        if (fellShort) store.log(flow.id, 'source', null, `${source.name} found more new on ${scope} than it reads at once: the oldest were skipped`);
        for (const issue of issues) {
          const at = cursors[scope] as { since: string; seen: string[] };
          if (issue.createdAt < at.since || (issue.createdAt === at.since && at.seen.includes(issue.id))) continue;
          cursors[scope] = issue.createdAt === at.since ? { since: at.since, seen: [...at.seen, issue.id] } : { since: issue.createdAt, seen: [issue.id] };
          if (stopped) throw new Error('the daemon is stopping');
          save();
          take(flow, source, issue.id, () => polledItem(source, issue));
        }
      }
    }
  }

  /** Puts an item into the flow; one the flow refuses (it became a draft, or the source went) is only logged. */
  function take(flow: IntakeFlow, source: IntakeSource, what: string, item: () => IntakeItemInput) {
    try {
      options.put(flow.id, source.id, item());
    } catch (error) {
      options.log?.(`intake: ${source.name} could not put ${what} into ${flow.name}: ${(error as Error).message}`);
    }
  }

  async function poll(flow: IntakeFlow, source: IntakeSource): Promise<void> {
    const started = clock.now();
    const before = rowOf(flow.id, source.id);
    const watch = watchOf(source);
    const key = watchKey(source);
    // Only the repos and teams it watches now keep a cursor: one dropped and added again starts afresh. A pull request
    // source keeps its pull requests' own, as long as they last.
    const kept = cursorsOf(before);
    const cursors: Record<string, Cursor> = typeof watch !== 'string' && isPullRequestSourceKind(watch.kind) ? kept : {};
    if (typeof watch !== 'string' && !isPullRequestSourceKind(watch.kind)) for (const scope of watch.scopes) if (kept[scope] !== undefined) cursors[scope] = kept[scope];
    // A changed config starts afresh: no count of failures, and no old error, which with no failures would read as a
    // config it cannot use while its first read runs.
    const same = before?.watch === key;
    const failures = same ? before.failures : 0;
    const next = started + INTAKE_POLL_INTERVAL_MS;
    // The row exists before the first cursor moves, so each save lands.
    upsertRow.run(flow.id, source.id, JSON.stringify(cursors), key, before?.polled_at ?? null, same ? before.error : null, before?.rate_limited ?? 0, failures, next);
    markFailing.run(started, flow.id, source.id);
    const save = () => void saveCursors.run(JSON.stringify(cursors), flow.id, source.id);
    try {
      if (typeof watch === 'string') throw new SourceConfigError(watch);
      await read(flow, source, watch, cursors, save);
      upsertRow.run(flow.id, source.id, JSON.stringify(cursors), key, clock.now(), null, 0, 0, next);
      markFailing.run(started, flow.id, source.id);
      if (before?.error != null) store.log(flow.id, 'source', null, `${source.name} reads again`);
    } catch (error) {
      if (stopped || rowOf(flow.id, source.id) === undefined) return;
      const now = clock.now();
      const message = (error as Error).message;
      if (error instanceof SourceConfigError) {
        // Nothing to wait out: it is read again each minute, and at once when its config changes.
        upsertRow.run(flow.id, source.id, JSON.stringify(cursors), key, now, message, 0, 0, next);
        markFailing.run(now, flow.id, source.id);
        if (before?.error !== message) store.log(flow.id, 'source', null, `${source.name} could not read: ${message}`);
        return;
      }
      const backoff = Math.min(INTAKE_POLL_INTERVAL_MS * 2 ** (failures + 1), MAX_BACKOFF_MS);
      if (error instanceof RateLimitedError) {
        const until = now + Math.min(Math.max(error.retryAfterMs ?? backoff, INTAKE_POLL_INTERVAL_MS), MAX_BACKOFF_MS);
        upsertRow.run(flow.id, source.id, JSON.stringify(cursors), key, now, message, 1, failures + 1, until);
        markFailing.run(now, flow.id, source.id);
        if (before?.rate_limited !== 1) store.log(flow.id, 'source', null, `${source.name} waits until ${new Date(until).toISOString().slice(11, 16)} UTC: ${message}`);
        return;
      }
      upsertRow.run(flow.id, source.id, JSON.stringify(cursors), key, now, message, 0, failures + 1, now + backoff);
      markFailing.run(now, flow.id, source.id);
      if (before?.error !== message) store.log(flow.id, 'source', null, `${source.name} could not read: ${message}`);
    }
  }

  /** Polls the source unless a poll of it is under way; resolves when that poll is done. */
  const pollOnce = (flow: IntakeFlow, source: IntakeSource): Promise<void> => {
    const key = `${flow.id}/${source.id}`;
    const running = polling.get(key);
    if (running !== undefined) return running;
    const done = poll(flow, source)
      .catch((error: unknown) => options.log?.(`intake: could not poll ${source.name}: ${(error as Error).message}`))
      .finally(() => polling.delete(key));
    polling.set(key, done);
    return done;
  };

  /** Polls every source that is due, and forgets the cursors of sources no flow has now. Resolves when they are done. */
  async function tick(): Promise<void> {
    const now = clock.now();
    const sources = polledSources();
    // A clock source keeps when it fires next in a row here too (`intake-clock-source.ts`).
    const live = new Set(store.list().flatMap((flow) => flow.graph.sources.filter(({ kind }) => isPolled(kind) || kind === 'clock').map((source) => `${flow.id}/${source.id}`)));
    for (const row of selectRows.all() as unknown as Pick<CursorRow, 'flow_id' | 'source_id'>[]) {
      if (!live.has(`${row.flow_id}/${row.source_id}`)) deleteRow.run(row.flow_id, row.source_id);
    }
    // Due once its wait is over, or at once when its config has changed since its last poll.
    const due = sources.filter(({ flow, source }) => {
      const row = rowOf(flow.id, source.id);
      return row === undefined || row.next_at <= now || row.watch !== watchKey(source);
    });
    await Promise.all(due.map(({ flow, source }) => pollOnce(flow, source)));
  }

  const schedule = () => {
    if (stopped) return;
    cancel = clock.setTimer(() => {
      tick()
        .catch((error: unknown) => options.log?.(`intake: could not poll the sources: ${(error as Error).message}`))
        .finally(schedule);
    }, TICK_MS);
  };

  const handlers: RpcHandlers<PollMethods, unknown> = {
    'intake.poll': (params): IntakePoll => {
      const fields = paramsObject(params);
      const flow = store.mustFlow(stringParam(fields, 'flowId'));
      const sourceId = stringParam(fields, 'sourceId');
      const source = flow.graph.sources.find((each) => each.id === sourceId);
      if (source === undefined) throw invalidParams(`the flow ${flow.name} has no source ${sourceId}`);
      if (!isPolled(source.kind)) throw invalidParams(`${source.name} is not a polled source`);
      const watch = watchOf(source);
      const row = rowOf(flow.id, source.id);
      const cursors = cursorsOf(row);
      const iso = (ms: number) => new Date(ms).toISOString();
      return {
        flowId: flow.id,
        sourceId: source.id,
        kind: source.kind,
        watches: typeof watch === 'string' ? [] : watch.scopes,
        labels: typeof watch === 'string' ? [] : watch.labels,
        states: typeof watch === 'string' ? [] : watch.states,
        pulls: typeof watch !== 'string' && watch.pulls,
        fieldMap: fieldMapOf(source.config, FIELD_MAPS[source.kind]),
        cursors: Object.entries(cursors).map(([scope, cursor]) => ({ scope, after: cursorText(cursor) })),
        polledAt: row?.polled_at == null ? null : iso(row.polled_at),
        nextAt: iso(row?.next_at ?? clock.now()),
        error: row === undefined ? (typeof watch === 'string' ? watch : null) : row.error,
        rateLimitedUntil: row?.rate_limited === 1 ? iso(row.next_at) : null,
      };
    },
  };

  return {
    handlers,
    tick,
    /**
     * The flow's polled sources whose last `atLeast` reads or more failed, and those it cannot read at all (`failures`
     * 0): the last failure, and since when.
     */
    failing(flowId: string, atLeast: number): { sourceId: string; error: string; failures: number; since: number }[] {
      const rows = selectFailing.all(flowId, atLeast) as { source_id: string; error: string; failures: number; since: number | null }[];
      return rows.map((row) => ({ sourceId: row.source_id, error: row.error, failures: row.failures, since: row.since ?? clock.now() }));
    },
    /** What a pull request source keeps of the pull request `key` (its `repo#number`, lower case), when it has seen it. */
    pullRequestCursor(flowId: string, sourceId: string, key: string): PullRequestCursor | undefined {
      return (cursorsOf(rowOf(flowId, sourceId)) as Record<string, PullRequestCursor>)[key];
    },
    /** Polls each source once now, then looks for due ones every 15 seconds. */
    start() {
      stopped = false;
      void tick()
        .catch((error: unknown) => options.log?.(`intake: could not poll the sources: ${(error as Error).message}`))
        .finally(schedule);
    },
    /** Stops looking for due sources; resolves once the polls under way are done, none of them putting anything more. */
    stop(): Promise<void> {
      stopped = true;
      cancel?.();
      return Promise.all(polling.values()).then(() => undefined);
    },
  };
}
