// The accounts agents run on (ADR-0036): the store, and the only place that turns an account into environment variables.
// It holds no secret and never looks in an account's folder: each CLI keeps its own sign-in there.
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { BoardConnection } from './board.ts';
import { invalidParams } from './params.ts';
import { HARNESS_LABELS, type Account, type DaemonEvent, type DaemonMethods, type Harness } from './protocol.ts';
import type { RpcHandlers } from './rpc.ts';

/** An account as the daemon keeps it, with its folder: that never leaves the daemon (`Account` has none). */
export interface StoredAccount extends Account {
  /** Its CLI's config folder, spelled as it was added; null for a first account, which is the terminal's own. */
  folder: string | null;
}

/** Each CLI's first account: what NULL is in a row. */
const FIRST_ACCOUNTS: Record<Harness, string> = { claude: 'claude', codex: 'codex' };

/** The variable that points each CLI at a config folder. */
const FOLDER_VARIABLES: Record<Harness, string> = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' };

/** The account a row's column holds: NULL is the first of `harness`. */
export function accountId(harness: Harness, column: string | null): string {
  return column ?? FIRST_ACCOUNTS[harness];
}

/**
 * What an account's agents have in their environment: nothing for a first account, else its folder in its CLI's one
 * variable. The folder is byte for byte as it was added, as a CLI may know a sign-in by how its folder is spelled.
 */
export function accountEnv(account: Pick<StoredAccount, 'harness' | 'folder'>): Record<string, string> {
  return account.folder === null ? {} : { [FOLDER_VARIABLES[account.harness]]: account.folder };
}

interface AccountRow {
  id: string;
  harness: Harness;
  name: string;
  folder: string | null;
  removed_at: string | null;
}

/** What a zone's change or restore checks an account with. */
export interface ZoneAccounts {
  /**
   * The value of a zone's column for account `id` of `harness` (`accountId` reads it back). Fails with `invalidParams`
   * for one that is unknown, of the other CLI or, unless `removedToo`, removed.
   */
  column(harness: Harness, id: string, removedToo?: boolean): string | null;
}

/** How a row names an account: NULL for a first one (`accountId` reads it back). */
const columnOf = (account: Pick<AccountRow, 'id' | 'folder'>) => (account.folder === null ? null : account.id);

export interface Accounts extends ZoneAccounts {
  /** Every account, removed ones too (agents may still be on them), in the order they were added. */
  list(): Account[];
  /** The account with its folder, for the daemon alone; undefined for an unknown one. */
  stored(id: string): StoredAccount | undefined;
  /** Adds an account that has a config folder of its own. */
  add(account: { harness: Harness; name: string; folder: string; newProjects?: boolean }): Account;
  /** Marks an added account removed; one already removed stays as it is. New projects go back to the first account if they started on it. */
  remove(id: string): void;
  handlers<Context extends BoardConnection>(): RpcHandlers<Pick<DaemonMethods, 'account.list'>, Context>;
}

export function createAccounts(db: DatabaseSync, broadcast: (event: DaemonEvent) => void): Accounts {
  const selectAll = db.prepare('SELECT * FROM accounts ORDER BY rowid');
  const selectOne = db.prepare('SELECT * FROM accounts WHERE id = ?');
  const selectFolder = db.prepare('SELECT name FROM accounts WHERE harness = ? AND folder = ? AND removed_at IS NULL');
  const insert = db.prepare('INSERT INTO accounts (id, harness, name, folder) VALUES (?, ?, ?, ?)');
  const unmark = db.prepare('UPDATE accounts SET new_projects = 0 WHERE harness = ? AND new_projects = 1');
  const mark = db.prepare('UPDATE accounts SET new_projects = 1 WHERE id = ?');
  const markRemoved = db.prepare(`UPDATE accounts SET removed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`);

  // Named field by field, so a column added to the table is never sent by accident.
  const toAccount = (row: AccountRow): Account => ({
    id: row.id,
    harness: row.harness,
    name: row.name,
    state: row.removed_at === null ? 'active' : 'removed',
  });
  const row = (id: string) => selectOne.get(id) as AccountRow | undefined;
  const list = () => (selectAll.all() as unknown as AccountRow[]).map(toAccount);
  const startNewProjectsOn = (harness: Harness, id: string) => {
    unmark.run(harness);
    mark.run(id);
  };
  const inTransaction = (change: () => void) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      change();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    broadcast({ type: 'accounts.updated', accounts: list() });
  };

  return {
    list,
    stored(id) {
      const found = row(id);
      return found && { ...toAccount(found), folder: found.folder };
    },
    column(harness, id, removedToo = false) {
      const found = row(id);
      if (found === undefined) throw invalidParams(`no account ${id}`);
      if (found.harness !== harness) throw invalidParams(`${found.name} is a ${HARNESS_LABELS[found.harness]} account, not a ${HARNESS_LABELS[harness]} one`);
      if (found.removed_at !== null && !removedToo) throw invalidParams(`${found.name} has been removed: pick another account`);
      return columnOf(found);
    },
    add({ harness, name, folder, newProjects = false }) {
      if (!isAbsolute(folder)) throw invalidParams("an account's folder must be absolute");
      const taken = selectFolder.get(harness, folder) as { name: string } | undefined;
      if (taken !== undefined) throw invalidParams(`that folder is already an account: ${taken.name}`);
      const id = randomUUID();
      inTransaction(() => {
        insert.run(id, harness, name, folder);
        if (newProjects) startNewProjectsOn(harness, id);
      });
      return toAccount(row(id)!);
    },
    remove(id) {
      const found = row(id);
      if (found === undefined) throw invalidParams(`no account ${id}`);
      if (found.folder === null) throw invalidParams(`${found.name} is ${HARNESS_LABELS[found.harness]}'s first account: it can't be removed`);
      if (found.removed_at !== null) return;
      inTransaction(() => {
        if (newProjectColumn(db, found.harness) === id) startNewProjectsOn(found.harness, FIRST_ACCOUNTS[found.harness]);
        markRemoved.run(id);
      });
    },
    handlers: () => ({ 'account.list': () => list() }),
  };
}

/** What a new zone's column for `harness` holds: the account marked for new projects, as `ZoneAccounts.column` gives it. */
export function newProjectColumn(db: DatabaseSync, harness: Harness): string | null {
  return columnOf(db.prepare('SELECT id, folder FROM accounts WHERE harness = ? AND new_projects = 1').get(harness) as Pick<AccountRow, 'id' | 'folder'>);
}
