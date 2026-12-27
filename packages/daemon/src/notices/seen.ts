import type { DatabaseSync } from 'node:sqlite';

/** What one source of notifications last knew, by key, over restarts (`notice_seen`). */
export interface Seen {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  forget(key: string): void;
  keys(): string[];
}

export function createSeen(db: DatabaseSync, source: 'pull-request' | 'flow-step', now: () => number): Seen {
  const select = db.prepare('SELECT value FROM notice_seen WHERE source = ? AND key = ?');
  const selectKeys = db.prepare('SELECT key FROM notice_seen WHERE source = ? ORDER BY key');
  const upsert = db.prepare(
    'INSERT INTO notice_seen (source, key, value, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT (source, key) DO UPDATE SET value = excluded.value, seen_at = excluded.seen_at',
  );
  const remove = db.prepare('DELETE FROM notice_seen WHERE source = ? AND key = ?');
  return {
    get: (key) => (select.get(source, key) as { value: string } | undefined)?.value,
    set: (key, value) => void upsert.run(source, key, value, new Date(now()).toISOString()),
    forget: (key) => void remove.run(source, key),
    keys: () => (selectKeys.all(source) as { key: string }[]).map(({ key }) => key),
  };
}
