// Going back to an older build: a backup of the database before each migration run, a record of the migrations it
// ran and which an older daemon may ignore, and, when it may not, the command that puts the backup back. See
// docs/rolling-back.md.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { keepLaunchSettingNamesOnly } from './launch-settings.ts';
import { makePrivateFile } from './private-files.ts';
import { shellQuote } from './shell-words.ts';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** How many backups are kept beside the database: the most recent, by when they were made. */
const KEPT_BACKUPS = 3;

/**
 * What a migration's first line says about an older daemon opening the database after it: `-- backward-safe: <why>`
 * when it only adds what an older daemon never reads (a table, or a column with a default) and drops, renames and
 * rewrites nothing; `-- not backward-safe: <why>` otherwise. One exception is safe: a column made again under the same
 * name with its values kept, only to let its CHECK allow more, when an older daemon copes with the new values. Undefined when the first line says neither, with a reason.
 * Only the first line counts, so a later comment can't change it.
 */
export function backwardSafety(sql: string): 'safe' | 'unsafe' | undefined {
  const first = /^-- (not )?backward-safe: \S/.exec(sql.split('\n', 1)[0]!);
  if (first === null) return undefined;
  return first[1] === undefined ? 'safe' : 'unsafe';
}

function isBackwardSafe(migration: Migration): boolean {
  return backwardSafety(migration.sql) === 'safe';
}

/**
 * A migration's SQL as a hash, so a database can tell when it ran a different migration under the same number (one
 * reverted, then landed again changed). Whole-line comments and spacing don't count; a comment after SQL on its line
 * does. The shipped migrations' checksums are frozen in a test, so an edit to one fails there, not on a user's board.
 */
export function migrationChecksum(sql: string): string {
  const statements = sql
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .replace(/\s+/g, ' ')
    .trim();
  return createHash('sha256').update(statements).digest('hex');
}

/**
 * The migrations applied to the database, written in each migration's own transaction: what it was, its SQL's
 * checksum, and whether an older daemon may ignore it. Kept outside the numbered migrations: it describes them.
 */
export function recordMigration(db: DatabaseSync, migration: Migration): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    sql_sha256 TEXT NOT NULL,
    backward_safe INTEGER NOT NULL CHECK (backward_safe IN (0, 1)),
    applied_at TEXT NOT NULL
  )`);
  db.prepare(
    'INSERT OR REPLACE INTO schema_migrations (version, name, sql_sha256, backward_safe, applied_at) VALUES (?, ?, ?, ?, ?)',
  ).run(migration.version, migration.name, migrationChecksum(migration.sql), isBackwardSafe(migration) ? 1 : 0, new Date().toISOString());
}

interface Recorded {
  version: number;
  name: string;
  sql_sha256: string;
  backward_safe: number;
}

function recorded(db: DatabaseSync, after: number, upTo: number): Map<number, Recorded> {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get() !== undefined;
  if (!exists) return new Map();
  const rows = db
    .prepare('SELECT version, name, sql_sha256, backward_safe FROM schema_migrations WHERE version > ? AND version <= ?')
    .all(after, upTo) as unknown as Recorded[];
  return new Map(rows.map((row) => [row.version, row]));
}

/**
 * Throws, naming the backup to go back to and the command that does it, when the database ran one of `migrations`
 * as different SQL from what this build has: a migration reverted and then landed again, changed, under its number.
 * Migrating on would skip the new SQL, and the board would then fail on what it added.
 */
export function checkRecordedMigrations(db: DatabaseSync, migrations: readonly Migration[], version: number): void {
  const known = Math.min(version, migrations.length);
  const rows = recorded(db, 0, known);
  for (const migration of migrations.slice(0, known)) {
    const row = rows.get(migration.version);
    if (row === undefined || row.sql_sha256 === migrationChecksum(migration.sql)) continue;
    const v = migration.version;
    refuse(db, {
      problem:
        `this build's migration ${v} (${migration.name}) is not the one this database ran as migration ${v} (${row.name}): ` +
        'it was changed after the database ran it, so this build would skip the change and then fail on it',
      backupAtMost: v - 1,
      version,
      noBackup: `Open it with the build that last ran on it; this build can't, until its migration ${v} is put back as it was.`,
      withBackup: ({ path, command, kept }) =>
        `Open it with the build that last ran on it, or go back to the backup from before migration ${v}, ${path}: ` +
        `quit agent-board and run \`${command}\`. The database as it is now stays as ${kept}, and that build opens it as it is.`,
    });
  }
}

/**
 * Throws, naming the backup to go back to and the command that does it, unless every migration past `known` up to
 * `version` is recorded as backward-safe, so a daemon that knows only `known` may open a database at `version`.
 */
export function checkNewerDatabase(db: DatabaseSync, version: number, known: number): void {
  const rows = recorded(db, known, version);
  for (let v = known + 1; v <= version; v++) {
    const row = rows.get(v);
    if (row?.backward_safe === 1) continue;
    const why = row === undefined
      ? `it has no record of whether migration ${v} can be ignored`
      : `migration ${v} (${row.name}) changed it in a way this build can't read`;
    refuse(db, {
      problem: `database is at schema version ${version}, newer than this daemon knows (${known}): ${why}`,
      backupAtMost: known,
      version,
      noBackup: `Install a build that knows this database's version ${version} to open it.`,
      withBackup: ({ path, command, kept }) =>
        `The backup from before that upgrade is ${path}. To go back to it, quit agent-board and run \`${command}\`; ` +
        `the database as it is now stays as ${kept}, and a build that knows its version opens it as it is.`,
    });
  }
}

interface Refusal {
  /** What is wrong, as the message's first sentence. */
  problem: string;
  /** The newest schema version a backup to go back to may be from. */
  backupAtMost: number;
  /** The database's schema version. */
  version: number;
  /** What to do when there is no such backup. */
  noBackup: string;
  /** What to do when there is: go back to the backup at `path` with `command`, which keeps the database as `kept`. */
  withBackup: (restore: { path: string; command: string; kept: string }) => string;
}

/** Throws the refusal's problem and what to do: with the newest backup it may go back to, and the command, if any. */
function refuse(db: DatabaseSync, { problem, backupAtMost, version, noBackup, withBackup }: Refusal): never {
  const file = databaseFile(db);
  const backup = file === undefined ? undefined : newestBackup(file, backupAtMost);
  if (file === undefined || backup === undefined) {
    throw new Error(`${problem}, and there is no backup from schema version ${backupAtMost} or older to go back to. ${noBackup}`);
  }
  const dir = dirname(file);
  const kept = keptName(file, version);
  // `test` first, so running the command again (from the shell's history, say) stops before it moves anything onto
  // the kept copy. Not `mv -n`: whether it fails when it moves nothing differs between systems.
  const command = [
    `cd ${shellQuote(dir)}`,
    `test ! -e ${shellQuote(kept)}`,
    `mv ${shellQuote(basename(file))} ${shellQuote(kept)}`,
    `cp ${shellQuote(basename(backup.path))} ${shellQuote(basename(file))}`,
  ].join(' && ');
  throw new Error(`${problem}. ${withBackup({ path: backup.path, command, kept: join(dir, kept) })}`);
}

/** Where the restore command moves the database: a name nothing has yet, so an earlier one kept there stays. */
function keptName(file: string, version: number): string {
  const name = `${basename(file)}.v${version}.newer`;
  let candidate = name;
  for (let n = 2; existsSync(join(dirname(file), candidate)); n++) candidate = `${name}.${n}`;
  return candidate;
}

/**
 * Copies the database, as it is at `version`, to `<file>.v<version>.bak` beside it, replacing an older copy from the
 * same version, then removes all but the most recent {@link KEPT_BACKUPS}. Returns the copy's path, or undefined for
 * a database with no file (in memory). Throws if it can't make the copy: no migration runs without one.
 */
export function backUp(db: DatabaseSync, version: number): string | undefined {
  const file = databaseFile(db);
  if (file === undefined) return undefined;
  const path = `${file}.v${version}.bak`;
  const partial = `${path}.partial`;
  try {
    rmSync(partial, { force: true, recursive: true });
    // `VACUUM INTO` fills an empty file and keeps its mode, so the copy is private while it is written too.
    makePrivateFile(partial);
    // A consistent copy of what is committed, the write-ahead log's pages included, from the open connection.
    db.prepare('VACUUM INTO ?').run(partial);
    chmodSync(partial, 0o600);
    dropSecrets(partial);
    // So a backup that a crash cuts short is never the one the restore command names.
    renameSync(partial, path);
  } catch (error) {
    rmSync(partial, { force: true, recursive: true });
    throw new Error(`could not back up the database to ${path} before migrating it: ${(error as Error).message}`, { cause: error });
  }
  for (const old of backups(file).slice(KEPT_BACKUPS)) rmSync(old.path, { force: true });
  return path;
}

/**
 * Opens the backup at `path` to clear what it must not keep: with no journal file to hold the old pages, and what is
 * cleared overwritten in the file. Returns what `clear` returns.
 */
function clearInCopy<T>(path: string, clear: (copy: DatabaseSync) => T): T {
  const copy = new DatabaseSync(path);
  try {
    copy.exec('PRAGMA journal_mode = MEMORY');
    copy.exec('PRAGMA secure_delete = ON');
    return clear(copy);
  } finally {
    copy.close();
  }
}

/**
 * Clears, in a new backup at `path`, what no backup keeps: held hand-off copies, notifications, and launch settings'
 * values.
 */
function dropSecrets(path: string): void {
  clearInCopy(path, (copy) => {
    dropHeldCopies(copy);
    dropNotices(copy);
    keepLaunchSettingNamesOnly(copy);
  });
}

/**
 * Takes out of every backup beside the database the launch settings' values an older build kept in it, keeping their
 * names: the keychain keeps the values (`launch-settings-keychain.ts`), and a backup must not. A board restored
 * from one starts those agents with the values the keychain has, or none. Each backup keeps its time, by which the
 * newest are kept. Returns how many it changed; a backup it can't open is left as it is.
 */
export function scrubBackups(db: DatabaseSync): number {
  const file = databaseFile(db);
  if (file === undefined) return 0;
  let changed = 0;
  for (const backup of backups(file)) {
    try {
      const { atime, mtime } = statSync(backup.path);
      // Opening it can write to it too (its journal mode), so its time is put back either way.
      const cleared = clearInCopy(backup.path, keepLaunchSettingNamesOnly);
      utimesSync(backup.path, atime, mtime);
      if (cleared > 0) changed++;
    } catch {
      // Not a database this build can open: nothing it wrote.
    }
  }
  return changed;
}

/**
 * Clears, in a backup, the copies of held and queued hand-off files, as the "Path only" setting does: a copy is meant
 * to last only until its hand-off is delivered or dropped, and a backup would keep it on. A restored board reads the
 * file again at delivery. A final message is kept anyway (on its agent), so its copy stays.
 */
function dropHeldCopies(copy: DatabaseSync): void {
  const columns = new Set((copy.prepare('PRAGMA table_info(flow_edges)').all() as { name: string }[]).map((column) => column.name));
  const cleared = ['held_text', 'queued_text'].filter((column) => columns.has(column));
  if (cleared.length === 0) return;
  const where = columns.has('payload') ? " WHERE payload != 'final-message'" : '';
  copy.exec(`UPDATE flow_edges SET ${cleared.map((column) => `${column} = NULL`).join(', ')}${where}`);
}

/**
 * Empties, in a backup, the notifications' outbox: one waiting to be sent can say a command an agent asked to run, and
 * is kept only until it is sent. A restored board would be sending old news. A database from before it has no table.
 */
function dropNotices(copy: DatabaseSync): void {
  const table = copy.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notice_outbox'").get();
  if (table !== undefined) copy.exec('DELETE FROM notice_outbox');
}

interface Backup {
  path: string;
  version: number;
  madeAt: number;
}

/** The backups beside `file`, most recent first. */
function backups(file: string): Backup[] {
  const name = basename(file);
  const dir = dirname(file);
  const found: Backup[] = [];
  for (const entry of readdirSync(dir)) {
    const digits = entry.startsWith(`${name}.v`) && entry.endsWith('.bak') ? entry.slice(name.length + 2, -'.bak'.length) : '';
    if (!/^\d+$/.test(digits)) continue;
    const path = join(dir, entry);
    found.push({ path, version: Number(digits), madeAt: statSync(path).mtimeMs });
  }
  return found.sort((a, b) => b.madeAt - a.madeAt || b.version - a.version);
}

/** The backup from the newest version at most `version`: one a daemon that knows `version` can open and migrate. */
function newestBackup(file: string, version: number): Backup | undefined {
  return backups(file)
    .filter((backup) => backup.version <= version)
    .sort((a, b) => b.version - a.version || b.madeAt - a.madeAt)[0];
}

/** The open database's file, or undefined when it has none (in memory, or a temporary database). */
function databaseFile(db: DatabaseSync): string | undefined {
  const main = (db.prepare('PRAGMA database_list').all() as { name: string; file: string }[]).find((row) => row.name === 'main');
  return main?.file ? main.file : undefined;
}
