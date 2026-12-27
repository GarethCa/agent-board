import type { DatabaseSync } from 'node:sqlite';

/** Runs `run` in one transaction and returns its result: a throw rolls it all back. It takes the write lock at the start. */
export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
