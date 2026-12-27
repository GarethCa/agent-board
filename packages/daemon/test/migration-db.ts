import { DatabaseSync } from 'node:sqlite';
import { onTestFinished } from 'vitest';
import { MIGRATIONS, migrate } from '../src/migrate.ts';

/** A database migrated to just before the migration `name`, closed as the test ends; `through` takes it past that one. */
export function databaseBefore(name: string) {
  const index = MIGRATIONS.findIndex((migration) => migration.name === name);
  if (index < 0) throw new Error(`no migration called ${name}`);
  const db = new DatabaseSync(':memory:');
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  migrate(db, MIGRATIONS.slice(0, index));
  return { db, through: () => migrate(db, MIGRATIONS.slice(0, index + 1)) };
}
