import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { KeptWaiting, OutboxStore, TranscriptMark, WaitingMessage } from './deliveries.ts';

/** How long a delivered row is kept, so a sender that retries with its key is answered rather than sent twice. */
export const DELIVERED_KEPT_MS = 24 * 60 * 60 * 1000;

/** A delivery key its sender may choose: what a sender mark carries. */
export const DELIVERY_KEY = /^[A-Za-z0-9_-]{1,64}$/;

/** A new delivery key: short, as it rides in the message's sender mark. */
export const newDeliveryKey = (): string => randomBytes(5).toString('hex');

/** The key a run of the clock `clockId` is kept under, one of its own: what tells the clock's runs from any message. */
export const clockRunKey = (clockId: string): string => `clock:${clockId}:${newDeliveryKey()}`;

/** The clock whose run is kept under `key` (`clockRunKey`); undefined for any other message. */
export const clockOfKey = (key: string): string | undefined => {
  if (!key.startsWith('clock:')) return undefined;
  const end = key.lastIndexOf(':');
  return end > 'clock:'.length ? key.slice('clock:'.length, end) : undefined;
};

interface OutboxRecord {
  id: number;
  key: string;
  session_id: string;
  text: string;
  from_session_id: string | null;
  about_session_id: string | null;
  lost: number | null;
  what: string | null;
  wakes: number;
  wakes_ended: number;
  withdrawn: number;
  state: 'pending' | 'typed' | 'delivered';
  transcript_path: string | null;
  transcript_at: number | null;
  at: string;
}

const kept = (row: OutboxRecord): KeptWaiting => ({
  id: row.id,
  key: row.key,
  sessionId: row.session_id,
  text: row.text,
  ...(row.from_session_id === null ? {} : { from: row.from_session_id }),
  ...(row.about_session_id === null ? {} : { about: row.about_session_id }),
  ...(row.lost === null ? {} : { lost: row.lost }),
  ...(row.what === null ? {} : { what: row.what }),
  ...(row.wakes === 1 ? { wakes: true as const } : {}),
  ...(row.wakes_ended === 1 ? { wakesEnded: true as const } : {}),
  ...(row.withdrawn === 1 ? { withdrawn: true as const } : {}),
  since: Date.parse(row.at),
  ...(row.state === 'typed' ? { typed: row.transcript_path === null || row.transcript_at === null ? null : { path: row.transcript_path, at: row.transcript_at } } : {}),
});

/**
 * The daemon's outbox, in its database (`outbox`): what it is to deliver to each agent, written before it is typed and
 * kept until its turn is seen to start on it, so a restart delivers it once the agent is back. Delivered rows older
 * than `DELIVERED_KEPT_MS` go as it opens.
 */
export function createOutbox(db: DatabaseSync, now: () => Date = () => new Date()): OutboxStore {
  const insert = db.prepare(
    'INSERT INTO outbox (key, session_id, text, from_session_id, about_session_id, lost, what, wakes, wakes_ended, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const byKey = db.prepare('SELECT * FROM outbox WHERE key = ?');
  const markTyped = db.prepare("UPDATE outbox SET state = 'typed', transcript_path = ?, transcript_at = ?, typed_at = ? WHERE id = ? AND state != 'delivered'");
  const markDelivered = db.prepare("UPDATE outbox SET state = 'delivered', delivered_at = ?, unsent = ? WHERE id = ?");
  const markPending = db.prepare("UPDATE outbox SET state = 'pending', transcript_path = NULL, transcript_at = NULL, typed_at = NULL WHERE id = ? AND state = 'typed'");
  const markWithdrawn = db.prepare('UPDATE outbox SET withdrawn = 1 WHERE id = ?');
  const remove = db.prepare('DELETE FROM outbox WHERE id = ?');
  const setText = db.prepare("UPDATE outbox SET text = ? WHERE id = ? AND state = 'pending'");
  const waiting = db.prepare("SELECT * FROM outbox WHERE state != 'delivered' ORDER BY id");
  const count = db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE session_id = ? AND state = 'pending' AND about_session_id IS NULL");
  db.prepare("DELETE FROM outbox WHERE state = 'delivered' AND delivered_at < ?").run(new Date(now().getTime() - DELIVERED_KEPT_MS).toISOString());

  return {
    add(sessionId: string, { text, from, about, lost, what, wakes, wakesEnded }: WaitingMessage, key?: string) {
      if (key !== undefined) {
        const before = byKey.get(key) as OutboxRecord | undefined;
        if (before !== undefined) return { id: before.id, key, duplicate: before.state === 'delivered' ? 'delivered' : 'waiting' };
      }
      for (;;) {
        const chosen = key ?? newDeliveryKey();
        try {
          const id = Number(insert.run(chosen, sessionId, text, from ?? null, about ?? null, lost ?? null, what ?? null, wakes === true ? 1 : 0, wakesEnded === true ? 1 : 0, now().toISOString()).lastInsertRowid);
          return { id, key: chosen };
        } catch (error) {
          // A key of its own choosing that another row has, by chance: another is chosen.
          if (key !== undefined || !/UNIQUE/.test((error as Error).message)) throw error;
        }
      }
    },
    typed: (id, mark) => void markTyped.run(mark?.path ?? null, mark?.at ?? null, now().toISOString(), id),
    delivered: (id, sent = true) => void markDelivered.run(now().toISOString(), sent ? 0 : 1, id),
    untyped: (id) => void markPending.run(id),
    withdrawn: (id) => void markWithdrawn.run(id),
    retext: (id, text) => Number(setText.run(text, id).changes) > 0,
    remove: (id) => void remove.run(id),
    all: () => (waiting.all() as unknown as OutboxRecord[]).map(kept),
    waiting: (sessionId) => (count.get(sessionId) as { n: number }).n,
    state(key, sessionId) {
      const row = byKey.get(key) as OutboxRecord | undefined;
      if (row === undefined) return undefined;
      if (sessionId !== undefined && row.session_id !== sessionId) return 'elsewhere';
      return row.state === 'delivered' ? 'delivered' : 'waiting';
    },
  };
}

export type { TranscriptMark };
