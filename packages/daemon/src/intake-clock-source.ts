// An intake flow's clock sources: each makes one item every time its cron expression fires, by the clocks of its time
// zone. When a source fires next is kept in the database, in the row a polled source keeps its cursors in, so a time
// that passed while the app was closed or the machine slept fires once as soon as it can, however many passed.
import type { DatabaseSync } from 'node:sqlite';
import type { Clock } from './clock.ts';
import { CronError, nextRun, parseCron } from './cron.ts';
import { blanksOf } from './intake-blanks.ts';
import type { IntakeStore } from './intake-flows.ts';
import type { DaemonEvent, IntakeFlow, IntakeItemInput, IntakeItemSummary, IntakeSource } from './protocol.ts';

/** The longest it goes without looking at the time, as a timer stands still while the machine sleeps. */
const MAX_WAIT_MS = 15_000;
/** How long after its time an item is late enough for the flow's log to say so. */
const LATE_MS = 60_000;

/** What a source's next time was planned from, kept with it to tell when that changes: its config, and the zone it came to. */
interface Plan {
  kind: 'clock';
  cron: unknown;
  tz: unknown;
  zone: string;
}

interface ClockRow {
  watch: string;
  error: string | null;
  next_at: number;
}

export interface IntakeClockSourcesOptions {
  db: DatabaseSync;
  store: IntakeStore;
  clock: Clock;
  /** Puts an item into a flow (the engine's `put`). */
  put(flowId: string, sourceId: string, input: IntakeItemInput): IntakeItemSummary;
  log?(message: string): void;
}

/** What the source plans by now: its own time zone, else the machine's, which may change under it. */
function planOf({ config }: IntakeSource): Plan {
  const zone = typeof config.tz === 'string' && config.tz.trim() !== '' ? config.tz.trim() : Intl.DateTimeFormat().resolvedOptions().timeZone;
  return { kind: 'clock', cron: config.cron ?? null, tz: config.tz ?? null, zone };
}

/** When a source with `plan` fires next after `after`. Throws `CronError`, saying what is wrong, for a config that can't fire. */
function nextOf(plan: Plan, after: number): number {
  if (typeof plan.cron !== 'string' || plan.cron.trim() === '') throw new CronError('it has no cron expression to fire by');
  if (plan.tz !== null && typeof plan.tz !== 'string') throw new CronError('its tz is not the name of a time zone');
  return nextRun(parseCron(plan.cron), new Date(after), plan.zone).getTime();
}

export function createIntakeClockSources(options: IntakeClockSourcesOptions) {
  const { db, store, clock } = options;
  const selectRow = db.prepare('SELECT watch, error, next_at FROM intake_poll_cursors WHERE flow_id = ? AND source_id = ?');
  const upsertRow = db.prepare(
    `INSERT INTO intake_poll_cursors (flow_id, source_id, cursors, watch, polled_at, error, rate_limited, failures, next_at) VALUES (?, ?, '{}', ?, ?, ?, 0, 0, ?)
     ON CONFLICT (flow_id, source_id) DO UPDATE SET cursors = excluded.cursors, watch = excluded.watch, polled_at = excluded.polled_at, error = excluded.error,
       rate_limited = 0, failures = 0, failing_since = NULL, next_at = excluded.next_at`,
  );
  let running = false;
  /** Whether any flow that is set up had a source with a time to fire at when last looked. */
  let planned = false;
  let cancel: (() => void) | undefined;

  /** Fires the source if its time has come, and plans its next. Returns when that is; null for a config that can't fire. */
  function check(flow: IntakeFlow, source: IntakeSource, now: number): number | null {
    const row = selectRow.get(flow.id, source.id) as ClockRow | undefined;
    const plan = planOf(source);
    const key = JSON.stringify(plan);
    if (row?.watch === key && (row.error !== null || row.next_at > now)) return row.error === null ? row.next_at : null;

    // A time that came before the machine's zone changed still counts; one planned by another config doesn't.
    const was = row === undefined ? null : (JSON.parse(row.watch) as Partial<Plan> | string | null);
    const samePlan = was !== null && typeof was === 'object' && JSON.stringify({ ...was, zone: plan.zone }) === key;
    const due = row !== undefined && samePlan && row.error === null && row.next_at <= now ? row.next_at : null;

    let next: number | null = null;
    let error: string | null = null;
    try {
      next = nextOf(plan, now);
    } catch (caught) {
      if (!(caught instanceof CronError)) throw caught;
      error = caught.message;
    }
    // Saved before the item is put, so a restart in between doesn't fire it twice.
    upsertRow.run(flow.id, source.id, key, now, error, next ?? now);
    if (error !== null && error !== row?.error) store.log(flow.id, 'source', null, `${source.name} cannot fire: ${error}`);
    if (due !== null) fire(flow, source, plan, due, now);
    return next;
  }

  function fire(flow: IntakeFlow, source: IntakeSource, plan: Plan, due: number, now: number) {
    const dueAt = new Date(due).toISOString();
    const dueWords = `${dueAt.slice(0, 16).replace('T', ' ')} UTC`;
    const { title } = source.config;
    try {
      options.put(flow.id, source.id, {
        title: typeof title === 'string' && title.trim() !== '' ? title : source.name,
        body: '',
        from: source.name,
        link: null,
        fields: { cron: plan.cron, tz: plan.zone, dueAt, firedAt: new Date(now).toISOString() },
      });
    } catch (error) {
      // Its next time is saved already, so this one is not tried again: the flow's log says it was missed.
      const why = (error as Error).message;
      options.log?.(`intake: ${source.name} could not fire into ${flow.name}: ${why}`);
      store.log(flow.id, 'source', null, `${source.name} made no item for ${dueWords}: ${why}`);
      return;
    }
    if (now - due >= LATE_MS) store.log(flow.id, 'source', null, `${source.name} fired late, once: it was due ${dueWords}`);
  }

  /** Checks every flow's clock sources, a paused flow's too, since it keeps collecting, then waits for the next time. */
  function tick() {
    cancel?.();
    cancel = undefined;
    if (!running) return;
    const now = clock.now();
    let wait = MAX_WAIT_MS;
    let found = false;
    try {
      for (const flow of store.list()) {
        if (flow.draft !== null) continue;
        const setUp = blanksOf(flow.graph).length === 0;
        for (const source of flow.graph.sources) {
          if (source.kind !== 'clock') continue;
          try {
            const next = check(flow, source, now);
            if (next !== null) {
              found ||= setUp;
              wait = Math.min(wait, next - now);
            }
          } catch (error) {
            // It is looked at again at the next tick, so the daemon stays up for it.
            found ||= setUp;
            options.log?.(`intake: ${source.name} could not fire into ${flow.name}: ${(error as Error).message}`);
          }
        }
      }
    } catch (error) {
      found = planned;
      options.log?.(`intake: could not read the clock sources: ${(error as Error).message}`);
    }
    planned = found;
    cancel = clock.setTimer(tick, wait);
  }

  return {
    /** A daemon event: a flow made or saved may have a clock to plan at once, so a time moments away isn't missed; one deleted may have had the last. */
    onEvent(event: DaemonEvent) {
      if (event.type === 'intake.updated' && event.live === undefined) tick();
    },
    /** Whether any flow has a source with a time to fire at, which the daemon stays up for: a paused one too, as it still collects, but no draft and none with a setting left blank. */
    hasPlanned: () => planned,
    /** Fires what came due while the daemon was stopped, then each source at its times. */
    start() {
      running = true;
      tick();
    },
    stop() {
      running = false;
      cancel?.();
      cancel = undefined;
    },
  };
}
