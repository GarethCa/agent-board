import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { accountId, newProjectColumn, type ZoneAccounts } from './accounts.ts';
import { gateCommandArgv } from './gate-rules.ts';
import { runGit } from './git.ts';
import { keyedQueue } from './keyed-queue.ts';
import { clusterPlacesFrom, clusterPlacesParam } from './cluster-places.ts';
import { freeTile, lanesInside } from './shelf-layout.ts';
import { folderPath } from './repo-zone.ts';
import { boardPlacer } from './boards.ts';
import { finiteNumberParam, invalidParams, oneOf, optionalBooleanParam, optionalStringParam, paramsObject, placementsParam, stringParam } from './params.ts';
import {
  ARRANGE_SPACINGS,
  placementsFrom,
  ZONE_LAYOUT_MODES,
  CLUSTER_STYLES,
  NO_CLUSTER_PLACES,
  ZONE_LAYOUT_RULES,
  DEFAULT_ARRANGE_SPACING,
  DEFAULT_ZONE_SIZE,
  MIN_ZONE_SIZE,
  validZoneFillOpacity,
  ZONE_COLORS,
  type ArrangeSpacing,
  type ZoneLayoutMode,
  type ZoneLayoutRule,
  type DaemonEvent,
  type DaemonMethods,
  type TrackerProvider,
  type Zone,
  type ZoneClone,
  type ZoneLayout,
  type ZoneTracker,
} from './protocol.ts';
import type { RpcHandlers, RpcMethodError } from './rpc.ts';
import { zoneHasShells } from './shells.ts';
import { zoneTrackerParam, type TrackerHost } from './trackers.ts';

type ZoneMethods = Pick<
  DaemonMethods,
  | 'zone.list'
  | 'zone.add'
  | 'zone.addUnbound'
  | 'zone.bind'
  | 'zone.unbind'
  | 'zone.initRepo'
  | 'zone.setDefaultRepo'
  | 'zone.update'
  | 'zone.placeClusters'
  | 'zone.configure'
  | 'zone.setLook'
  | 'zone.setTracker'
  | 'zone.remove'
  | 'zone.restore'
>;

interface ZoneRow {
  id: string;
  /** Null while the zone is unbound. */
  repo_root: string | null;
  folder: string;
  name: string;
  color: string;
  fill_opacity: number | null;
  x: number;
  y: number;
  width: number;
  height: number;
  codex_bypass_hook_trust: number;
  trusts_folder: number;
  board_mcp: number;
  /** Null for the first account of its CLI (`accountId`). */
  claude_account: string | null;
  codex_account: string | null;
  gate_command: string | null;
  spacing: ArrangeSpacing;
  /** `Zone.placements`, as JSON. */
  placements: string;
  /** `Zone.clusterPlaces`, as JSON. */
  cluster_places: string;
  layout_mode: ZoneLayoutMode;
  layout_rule: ZoneLayoutRule;
  /** Its lanes area (`Zone.lanes`): all four set, or all NULL for lanes that fill it. */
  lanes_x: number | null;
  lanes_y: number | null;
  lanes_width: number | null;
  lanes_height: number | null;
  folded: number;
  sized_by_hand: number;
  tracker_provider: TrackerProvider | null;
  tracker_scope: string | null;
  tracker_project: string | null;
  clone_repo: string | null;
  clone_path: string | null;
  clone_made_folder: number | null;
  clone_made_owner: number | null;
  /** An unbound zone's default repo; null for none, and for a bound zone. */
  default_repo: string | null;
  /** A group's folder of the user's, outside git (`Zone.groupFolder`); null for the one the app makes, and a bound zone. */
  group_folder: string | null;
  board_id: string;
  created_at: string;
}

/** A zone to add, as `ZoneTable.insert` takes it. */
export interface NewZone extends ZoneLayout {
  /** Its id; made up if not given. */
  id?: string;
  /** The board it goes on; the board last opened if not given. */
  boardId?: string;
  repoRoot: string | null;
  folder: string;
  name: string;
  color: string;
  tracker: ZoneTracker | null;
  /** Its spacing; the default for new zones in the settings without. */
  spacing?: ArrangeSpacing;
  /** Whether Claude's trust screen is answered for its agents (`Zone.trustsFolder`); off without. */
  trustsFolder?: boolean;
  /** A group's folder of the user's, outside git, that its agents with no repo run in; the app makes one without. */
  groupFolder?: string | null;
  /** The clone it waits for, and which folders the daemon made for it, so a failed clone removes only those. */
  clone?: { repo: string; path: string; madeFolder: boolean; madeOwner: boolean };
}

/** Which folders the daemon made for a zone's clone. */
export interface CloneFolders {
  madeFolder: boolean;
  madeOwner: boolean;
}

/** Whether `path` is `<reposDir>/<owner>/<repo>`, where `zone.clone` clones a repo. */
function isManagedClonePath(reposDir: string, path: string): boolean {
  const inside = relative(reposDir, path);
  return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside) && inside.split(sep).length === 2;
}

/** A group's own folder (`Zone.groupFolder`), where its agents with no repo run: `<groupsDir>/<zone id>`. */
export function groupFolder(groupsDir: string, zoneId: string): string {
  return join(groupsDir, zoneId);
}

/** Whether `path` is a group's own folder, or in one: a plain folder the app made, outside git. */
export function inGroupFolder(groupsDir: string, path: string): boolean {
  const inside = relative(groupsDir, path);
  return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside);
}

/** The `zones` table, shared by the `zone.*` handlers and the clones they start. */
export interface ZoneTable {
  get(id: string): Zone;
  /** Undefined for an unknown zone. */
  find(id: string): Zone | undefined;
  list(): Zone[];
  /** Adds the zone and announces it; for a bound one, remembers its folder as a recent one. */
  insert(zone: NewZone): Zone;
  /** Binds an unbound zone (one that is not cloning, unless `clone`), and remembers the folder. False if it is gone. */
  bind(id: string, repoRoot: string, folder: string, options?: { clone?: boolean }): boolean;
  /** Clears a zone's clone, leaving it unbound. */
  clearClone(id: string): void;
  /** Zones still waiting for a clone, as a daemon that went away left them. */
  cloning(): Zone[];
  /** Which folders the daemon made for the zone's clone; none for a zone that isn't cloning. */
  cloneFolders(id: string): CloneFolders;
  /** Deletes the zone, with no checks, and announces it. False if it was gone already. */
  remove(id: string, extra?: { cloneFailed?: string }): boolean;
  /** Whether agents' or shells' tiles are in it. */
  holdsSessions(id: string): boolean;
  announce(id: string, extra?: { cloneFailed?: string }): void;
  /** The least-used of `ZONE_COLORS`. */
  leastUsedColor(): string;
  /** Remembers a folder a zone was made for. */
  rememberFolder(path: string): void;
  /**
   * After the tile `key` (`agent:<id>`, `shell:<id>`) moved to `zoneId` (null, loose): marks it placed by hand if
   * `byHand` and that zone keeps a layout rule; else drops a mark it had in another zone. Announces each zone whose
   * marks changed. Its free mark likewise: set if `byHand` put it, at `at` (its place in the zone), in the free area of
   * a zone on shelves or in clusters, cleared if `byHand` put it anywhere else or it left that zone.
   */
  tileMoved(key: string, zoneId: string | null, byHand: boolean, at: { x: number; y: number } | null, free?: boolean): void;
  /**
   * The tile `key` is in `zoneId` now (null, loose; undefined, gone), however it got there: a mark it had in another
   * zone goes, so it is not pinned again if it comes back. Not announced: a mark counts only while its tile is in its
   * zone, so the zone's list is as it was.
   */
  tileSeen(key: string, zoneId: string | null | undefined): void;
  /** Drops every free mark in `zoneId` (`Zone.free`), as its lanes come to fill it. Not announced: its caller does. */
  dropFree(zoneId: string): void;
  /** Drops the marks of `keys` in the zone (all of them without), announcing it if any went. Whether any did. */
  dropHandPlaced(zoneId: string, keys?: readonly string[]): boolean;
}

/** The zones table. `cloneProgress` says how far each clone is: progress lives in memory only. */
export function createZoneTable(
  db: DatabaseSync,
  broadcast: (event: DaemonEvent) => void,
  cloneProgress: (id: string) => Pick<ZoneClone, 'phase' | 'percent'> | undefined,
  /** Where managed clones are (`<reposDir>/<owner>/<repo>`). */
  reposDir: string,
  /** Where groups' own folders are (`groupFolder`). */
  groupsDir: string,
  /** The spacing a new zone takes when it is given none: the settings' `arrangeSpacing`. */
  newZoneSpacing: () => ArrangeSpacing = () => DEFAULT_ARRANGE_SPACING,
): ZoneTable {
  const selectAll = db.prepare('SELECT * FROM zones ORDER BY rowid');
  const selectOne = db.prepare('SELECT * FROM zones WHERE id = ?');
  const selectCloning = db.prepare('SELECT * FROM zones WHERE clone_repo IS NOT NULL ORDER BY rowid');
  // A mark counts only while its tile is in the zone: one that moved away, or is gone, is not listed.
  const selectHandPlaced = db.prepare(
    `SELECT tile_key FROM zone_hand_placed h WHERE zone_id = ?1 AND (
       (tile_key LIKE 'agent:%' AND EXISTS (SELECT 1 FROM agents WHERE session_id = substr(h.tile_key, 7) AND zone_id = ?1))
       OR (tile_key LIKE 'shell:%' AND EXISTS (SELECT 1 FROM shells WHERE id = substr(h.tile_key, 7) AND zone_id = ?1)))
     ORDER BY placed_at, tile_key`,
  );
  const selectMark = db.prepare('SELECT zone_id FROM zone_hand_placed WHERE tile_key = ?');
  const upsertMark = db.prepare(
    `INSERT INTO zone_hand_placed (tile_key, zone_id) VALUES (?, ?)
     ON CONFLICT (tile_key) DO UPDATE SET zone_id = excluded.zone_id, placed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  );
  const deleteMark = db.prepare('DELETE FROM zone_hand_placed WHERE tile_key = ?');
  const deleteMarkIn = db.prepare('DELETE FROM zone_hand_placed WHERE tile_key = ? AND zone_id = ?');
  const deleteMarkOutside = db.prepare('DELETE FROM zone_hand_placed WHERE tile_key = ? AND zone_id IS NOT ?');
  const deleteMarksIn = db.prepare('DELETE FROM zone_hand_placed WHERE zone_id = ?');
  // A free mark, as a hand mark: it counts only while its tile is in the zone.
  const selectFree = db.prepare(
    `SELECT tile_key FROM zone_free_tiles f WHERE zone_id = ?1 AND (
       (tile_key LIKE 'agent:%' AND EXISTS (SELECT 1 FROM agents WHERE session_id = substr(f.tile_key, 7) AND zone_id = ?1))
       OR (tile_key LIKE 'shell:%' AND EXISTS (SELECT 1 FROM shells WHERE id = substr(f.tile_key, 7) AND zone_id = ?1)))
     ORDER BY placed_at, tile_key`,
  );
  const selectFreeMark = db.prepare('SELECT zone_id FROM zone_free_tiles WHERE tile_key = ?');
  const upsertFree = db.prepare(
    `INSERT INTO zone_free_tiles (tile_key, zone_id) VALUES (?, ?)
     ON CONFLICT (tile_key) DO UPDATE SET zone_id = excluded.zone_id, placed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  );
  const deleteFree = db.prepare('DELETE FROM zone_free_tiles WHERE tile_key = ?');
  const deleteFreeOutside = db.prepare('DELETE FROM zone_free_tiles WHERE tile_key = ? AND zone_id IS NOT ?');
  const deleteFreeIn = db.prepare('DELETE FROM zone_free_tiles WHERE zone_id = ?');
  const insert = db.prepare(
    `INSERT INTO zones (id, repo_root, folder, name, color, x, y, width, height, tracker_provider, tracker_scope,
       tracker_project, clone_repo, clone_path, clone_made_folder, clone_made_owner, spacing, group_folder, trusts_folder, board_id, claude_account, codex_account)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // A bound zone's repo is its own: binding drops a group's default repo, and its folder.
  // Only a zone with a repo trusts its folder (`Zone.trustsFolder`), and only the one it was opted in for: a zone
  // bound by a finished clone keeps what was asked for it, any other binding starts off.
  const bind = db.prepare(
    `UPDATE zones SET repo_root = ?, folder = ?, default_repo = NULL, group_folder = NULL, clone_repo = NULL, clone_path = NULL,
       clone_made_folder = NULL, clone_made_owner = NULL WHERE id = ? AND repo_root IS NULL`,
  );
  const bindNotCloning = db.prepare(
    'UPDATE zones SET repo_root = ?, folder = ?, default_repo = NULL, group_folder = NULL, trusts_folder = 0 WHERE id = ? AND repo_root IS NULL AND clone_repo IS NULL',
  );
  // A clone that failed or was cancelled leaves an unbound zone, which trusts nothing.
  const clearClone = db.prepare(
    'UPDATE zones SET clone_repo = NULL, clone_path = NULL, clone_made_folder = NULL, clone_made_owner = NULL, trusts_folder = 0 WHERE id = ?',
  );
  const remove = db.prepare('DELETE FROM zones WHERE id = ? RETURNING board_id');
  const boardFor = boardPlacer(db);
  const colorUse = db.prepare('SELECT color, count(*) AS n FROM zones GROUP BY color');
  const sessionsIn = db.prepare(
    'SELECT (SELECT count(*) FROM agents WHERE zone_id = ?1) + (SELECT count(*) FROM shells WHERE zone_id = ?1) AS n',
  );
  const remember = db.prepare(
    `INSERT INTO recent_folders (path) VALUES (?)
     ON CONFLICT (path) DO UPDATE SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  );

  const toZone = (row: ZoneRow): Zone => ({
    id: row.id,
    boardId: row.board_id,
    kind: row.repo_root === null ? 'unbound' : row.folder === '' ? 'repo' : 'folder',
    repoRoot: row.repo_root,
    folder: row.folder,
    name: row.name,
    color: row.color,
    fillOpacity: row.fill_opacity,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    codexBypassHookTrust: row.codex_bypass_hook_trust === 1,
    trustsFolder: row.trusts_folder === 1,
    boardMcp: row.board_mcp === 1,
    claudeAccount: accountId('claude', row.claude_account),
    codexAccount: accountId('codex', row.codex_account),
    gateCommand: row.gate_command,
    spacing: row.spacing,
    placements: placementsFrom(row.placements),
    layoutMode: row.layout_mode,
    layoutRule: row.layout_rule,
    lanes: rowLanes(row),
    handPlaced: row.layout_rule === 'off' ? [] : (selectHandPlaced.all(row.id) as { tile_key: string }[]).map((mark) => mark.tile_key),
    free: row.lanes_x === null ? [] : (selectFree.all(row.id) as { tile_key: string }[]).map((mark) => mark.tile_key),
    clusterPlaces: clusterPlacesFrom(row.cluster_places),
    folded: row.folded === 1,
    sizedByHand: row.sized_by_hand === 1,
    tracker:
      row.tracker_provider === null || row.tracker_scope === null
        ? null
        : {
            provider: row.tracker_provider,
            scope: row.tracker_scope,
            ...(row.tracker_project === null ? {} : { project: row.tracker_project }),
          },
    clone:
      row.clone_repo === null || row.clone_path === null
        ? null
        : { repo: row.clone_repo, path: row.clone_path, phase: null, percent: null, ...cloneProgress(row.id) },
    managedClone: row.repo_root !== null && row.folder === '' && isManagedClonePath(reposDir, row.repo_root),
    defaultRepo: row.default_repo,
    groupFolder: row.repo_root === null ? (row.group_folder ?? groupFolder(groupsDir, row.id)) : null,
    userFolder: row.repo_root === null && row.group_folder !== null,
    createdAt: row.created_at,
  });
  const find = (id: string) => {
    const row = selectOne.get(id) as ZoneRow | undefined;
    return row === undefined ? undefined : toZone(row);
  };
  const get = (id: string): Zone => find(id) ?? throwNoZone(id);
  const rememberFolder = (path: string) => void remember.run(path);
  const announce = (id: string, extra: { cloneFailed?: string } = {}) => {
    const zone = find(id);
    if (zone !== undefined) broadcast({ type: 'zone.updated', zone, ...extra });
  };

  return {
    get,
    find,
    list: () => (selectAll.all() as unknown as ZoneRow[]).map(toZone),
    insert(zone) {
      const id = zone.id ?? randomUUID();
      insert.run(
        id,
        zone.repoRoot,
        zone.folder,
        zone.name,
        zone.color,
        zone.x,
        zone.y,
        zone.width,
        zone.height,
        zone.tracker?.provider ?? null,
        zone.tracker?.scope ?? null,
        zone.tracker?.project ?? null,
        zone.clone?.repo ?? null,
        zone.clone?.path ?? null,
        zone.clone === undefined ? null : Number(zone.clone.madeFolder),
        zone.clone === undefined ? null : Number(zone.clone.madeOwner),
        zone.spacing ?? newZoneSpacing(),
        // The folder the app would make for it is kept as none: it is found again from the zone's id.
        zone.groupFolder == null || zone.groupFolder === groupFolder(groupsDir, id) ? null : zone.groupFolder,
        zone.trustsFolder === true ? 1 : 0,
        boardFor({ boardId: zone.boardId }),
        newProjectColumn(db, 'claude'),
        newProjectColumn(db, 'codex'),
      );
      if (zone.repoRoot !== null) rememberFolder(folderPath(zone.repoRoot, zone.folder));
      announce(id);
      return get(id);
    },
    bind(id, repoRoot, folder, { clone = false } = {}) {
      if ((clone ? bind : bindNotCloning).run(repoRoot, folder, id).changes === 0) return false;
      rememberFolder(folderPath(repoRoot, folder));
      announce(id);
      return true;
    },
    clearClone: (id) => void clearClone.run(id),
    cloning: () => (selectCloning.all() as unknown as ZoneRow[]).map(toZone),
    cloneFolders(id) {
      const row = selectOne.get(id) as ZoneRow | undefined;
      return { madeFolder: row?.clone_made_folder === 1, madeOwner: row?.clone_made_owner === 1 };
    },
    remove(id, extra = {}) {
      const gone = remove.get(id) as { board_id: string } | undefined;
      if (gone === undefined) return false;
      broadcast({ type: 'zone.removed', id, boardId: gone.board_id, ...extra });
      return true;
    },
    holdsSessions: (id) => (sessionsIn.get(id) as { n: number }).n > 0,
    announce,
    leastUsedColor() {
      const uses = new Map((colorUse.all() as { color: string; n: number }[]).map((row) => [row.color, row.n]));
      return ZONE_COLORS.reduce((best, color) => ((uses.get(color) ?? 0) < (uses.get(best) ?? 0) ? color : best));
    },
    rememberFolder,
    tileMoved(key, zoneId, byHand, at, putBack) {
      const was = (selectMark.get(key) as { zone_id: string } | undefined)?.zone_id;
      const row = zoneId === null ? undefined : (selectOne.get(zoneId) as ZoneRow | undefined);
      const ruled = row?.layout_rule;
      const marks = byHand && ruled !== undefined && ruled !== 'off';
      // A move that isn't the user's (pushed clear, undone, laid out) keeps the mark while the tile stays in its zone.
      if (marks) upsertMark.run(key, zoneId);
      else if (was !== undefined && was !== zoneId) deleteMark.run(key);
      if (was !== undefined && was !== zoneId) announce(was);
      if (zoneId !== null && marks && was !== zoneId) announce(zoneId);

      // Its free mark: set or cleared by where the user put it down, or as an undo puts it back (`putBack`), kept through
      // any other move in its zone.
      const freeWas = (selectFreeMark.get(key) as { zone_id: string } | undefined)?.zone_id;
      const laned = row !== undefined && row.layout_mode !== 'free' && rowLanes(row) !== null;
      const free = laned && (putBack ?? (byHand && at !== null && freeTile(rowLanes(row), at)));
      if (free) upsertFree.run(key, zoneId);
      else if (byHand || putBack !== undefined || freeWas !== zoneId) deleteFree.run(key);
      const freeNow = (selectFreeMark.get(key) as { zone_id: string } | undefined)?.zone_id;
      if (freeWas !== freeNow) {
        if (freeWas !== undefined) announce(freeWas);
        if (freeNow !== undefined) announce(freeNow);
      }
    },
    tileSeen(key, zoneId) {
      deleteMarkOutside.run(key, zoneId ?? null);
      deleteFreeOutside.run(key, zoneId ?? null);
    },
    dropFree(zoneId) {
      deleteFreeIn.run(zoneId);
    },
    dropHandPlaced(zoneId, keys) {
      const changes = keys === undefined ? Number(deleteMarksIn.run(zoneId).changes) : keys.reduce((n, key) => n + Number(deleteMarkIn.run(key, zoneId).changes), 0);
      if (changes > 0) announce(zoneId);
      return changes > 0;
    },
  };
}

/**
 * The `zone.*` RPC handlers that need no clone, backed by the `zones` table. They don't use the calling connection. A
 * zone is only bound to a tracker scope that `trackers` confirms.
 */
export function zoneHandlers<Context>(
  db: DatabaseSync,
  zones: ZoneTable,
  trackers: Pick<TrackerHost, 'checkScope'>,
  accounts: ZoneAccounts,
  /** The zone is being removed: the agents being started in it are dismissed, so none runs on with no tile. */
  onRemoving: (zoneId: string) => void = () => {},
): RpcHandlers<ZoneMethods, Context> {
  const updateLayout = db.prepare('UPDATE zones SET x = ?, y = ?, width = ?, height = ? WHERE id = ?');
  const boardThere = db.prepare('SELECT 1 FROM boards WHERE id = ?');
  const updateLanes = db.prepare('UPDATE zones SET lanes_x = ?, lanes_y = ?, lanes_width = ?, lanes_height = ? WHERE id = ?');
  const updateClusterPlaces = db.prepare('UPDATE zones SET cluster_places = ? WHERE id = ?');
  const updateName = db.prepare('UPDATE zones SET name = ? WHERE id = ?');
  const updateColor = db.prepare('UPDATE zones SET color = ? WHERE id = ?');
  const updateFillOpacity = db.prepare('UPDATE zones SET fill_opacity = ? WHERE id = ?');
  const updateBypass = db.prepare('UPDATE zones SET codex_bypass_hook_trust = ? WHERE id = ?');
  const updateTrustsFolder = db.prepare('UPDATE zones SET trusts_folder = ? WHERE id = ?');
  const updateBoardMcp = db.prepare('UPDATE zones SET board_mcp = ? WHERE id = ?');
  const updateClaudeAccount = db.prepare('UPDATE zones SET claude_account = ? WHERE id = ?');
  const updateCodexAccount = db.prepare('UPDATE zones SET codex_account = ? WHERE id = ?');
  const updateGateCommand = db.prepare('UPDATE zones SET gate_command = ? WHERE id = ?');
  const updateSpacing = db.prepare('UPDATE zones SET spacing = ? WHERE id = ?');
  const updatePlacements = db.prepare('UPDATE zones SET placements = ? WHERE id = ?');
  const updateLayoutMode = db.prepare('UPDATE zones SET layout_mode = ? WHERE id = ?');
  const updateSizedByHand = db.prepare('UPDATE zones SET sized_by_hand = ? WHERE id = ?');
  const updateLayoutRule = db.prepare('UPDATE zones SET layout_rule = ? WHERE id = ?');
  const updateTracker = db.prepare('UPDATE zones SET tracker_provider = ?, tracker_scope = ?, tracker_project = ? WHERE id = ?');
  // Its tracker stays, and so its issue cards and agents' links: a group's issues start agents in a repo picked for
  // each. The tracker is taken away on its own, from the zone's tracker dialog.
  const unbind = db.prepare(`UPDATE zones SET repo_root = NULL, folder = '', default_repo = NULL, trusts_folder = 0 WHERE id = ?`);
  const updateDefaultRepo = db.prepare('UPDATE zones SET default_repo = ? WHERE id = ?');
  const agentCount = db.prepare('SELECT count(*) AS n FROM agents WHERE zone_id = ?');
  const selectGroupFolder = db.prepare('SELECT group_folder FROM zones WHERE id = ?');
  /**
   * Binds of one zone run one at a time, so a second sees the first's result and is refused before it touches the
   * disk. New projects are made one at a time, across zones too, so a second bind to the same folder finds it no
   * longer empty. Neither can then run `git init` over another bind's repo, or undo it.
   */
  const queue = keyedQueue();
  const PROJECTS = 'new projects';
  const changed = (id: string) => {
    zones.announce(id);
    return zones.get(id);
  };

  return {
    'zone.list': () => zones.list(),
    'zone.add': async (params) => {
      const fields = paramsObject(params);
      const path = stringParam(fields, 'path');
      if (!isAbsolute(path)) throw invalidParams(`path must be absolute, got ${path}`);
      const look = newZoneParams(fields, zones);
      const found = await zoneFolder(path);
      const tracker = await checkedTracker(fields, trackers);
      // A folder outside git is a group whose own folder it is: its agents run there, with no worktree or branch.
      if (found.repoRoot === null) {
        return zones.insert({ ...look, name: look.name ?? basename(found.path), repoRoot: null, folder: '', tracker, groupFolder: found.path, trustsFolder: false });
      }
      const { repoRoot, folder } = found;
      const name = look.name ?? (folder === '' ? basename(repoRoot) : `${basename(repoRoot)}/${folder}`);
      return zones.insert({ ...look, name, repoRoot, folder, tracker });
    },
    'zone.addUnbound': async (params) => {
      const fields = paramsObject(params);
      const name = stringParam(fields, 'name').trim();
      if (name === '') throw invalidParams('name must not be blank');
      const look = newZoneParams(fields, zones);
      const tracker = await checkedTracker(fields, trackers);
      return zones.insert({ ...look, name, repoRoot: null, folder: '', tracker, trustsFolder: false });
    },
    'zone.bind': async (params) => {
      const fields = paramsObject(params);
      const id = stringParam(fields, 'id');
      const as = fields.as;
      const path = stringParam(fields, 'path');
      if (as !== 'repo' && as !== 'project') throw invalidParams(`as must be 'repo' or 'project', got ${String(as)}`);
      if (!isAbsolute(path)) throw invalidParams(`path must be absolute, got ${path}`);
      return queue(`zone ${id}`, async () => {
        const zone = zones.get(id);
        if (zone.repoRoot !== null) throw alreadyBound(zone);
        if (zone.clone !== null) throw stillCloning(zone);
        if (as === 'repo') {
          const { repoRoot, folder } = await resolveZoneFolder(path);
          if (!zones.bind(id, repoRoot, folder)) throw noZone(id);
          return zones.get(id);
        }
        return queue(PROJECTS, async () => {
          const { repoRoot, folder, undo } = await initProject(path);
          // The zone was removed meanwhile: the project made for it is no one's, so it goes.
          if (!zones.bind(id, repoRoot, folder)) {
            await undo();
            throw noZone(id);
          }
          return zones.get(id);
        });
      });
    },
    'zone.unbind': (params) => {
      const id = stringParam(paramsObject(params), 'id');
      return queue(`zone ${id}`, async () => {
        const zone = zones.get(id);
        if (zone.clone !== null) throw stillCloning(zone);
        unbind.run(id);
        return changed(id);
      });
    },
    'zone.initRepo': (params) => {
      const id = stringParam(paramsObject(params), 'id');
      return queue(`zone ${id}`, async () => {
        const zone = zones.get(id);
        if (zone.repoRoot !== null) throw invalidParams(`${zone.name} is a git repo already`);
        const folder = (selectGroupFolder.get(id) as { group_folder: string | null } | undefined)?.group_folder ?? null;
        if (folder === null) throw invalidParams(`${zone.name} has no folder of yours to make a git repo of`);
        if (!(await stat(folder).catch(() => undefined))?.isDirectory()) {
          throw invalidParams(`${folder} is gone: add a zone for the folder where it is now`);
        }
        // `git init` alone, on the user's click: no commit is made for them. Its agents then get worktrees with none.
        if ((await gitToplevel(folder)) === null) {
          const made = await runGit(folder, ['init', '--quiet']);
          if (!made.ok) throw invalidParams(`could not make ${folder} a git repo: ${made.stderr}`);
        }
        const { repoRoot, folder: inRepo } = await resolveZoneFolder(folder);
        if (!zones.bind(id, repoRoot, inRepo)) throw noZone(id);
        return zones.get(id);
      });
    },
    'zone.setDefaultRepo': async (params) => {
      const fields = paramsObject(params);
      const id = stringParam(fields, 'id');
      const path = fields.path === null ? null : stringParam(fields, 'path');
      if (path !== null && !isAbsolute(path)) throw invalidParams(`path must be absolute, got ${path}`);
      return queue(`zone ${id}`, async () => {
        const zone = zones.get(id);
        if (zone.repoRoot !== null) throw invalidParams(`${zone.name} is bound to a repo already: its agents start there`);
        const folder = path === null ? null : await resolveZoneFolder(path);
        const repo = folder === null ? null : folderPath(folder.repoRoot, folder.folder);
        updateDefaultRepo.run(repo, id);
        if (repo !== null) zones.rememberFolder(repo);
        return changed(id);
      });
    },
    'zone.update': (params) => {
      const fields = paramsObject(params);
      const id = stringParam(fields, 'id');
      const layout = layoutParams(fields);
      const given = fields.lanes === undefined ? undefined : lanesParam(fields);
      const byHand = optionalBooleanParam(fields, 'byHand');
      const was = zones.get(id).lanes;
      updateLayout.run(layout.x, layout.y, layout.width, layout.height, id);
      if (byHand !== undefined) updateSizedByHand.run(byHand ? 1 : 0, id);
      // Kept inside the zone, resized under it or given reaching past it.
      const lanes = given === undefined ? was : given;
      const kept = lanes === null ? null : lanesInside(lanes, layout);
      if (given !== undefined || JSON.stringify(kept) !== JSON.stringify(was)) {
        updateLanes.run(kept?.x ?? null, kept?.y ?? null, kept?.width ?? null, kept?.height ?? null, id);
      }
      // Lanes that fill the zone leave it no free area: its tiles are all laid out again, from wherever they are.
      if (kept === null) zones.dropFree(id);
      return changed(id);
    },
    'zone.placeClusters': (params) => {
      const fields = paramsObject(params);
      const id = stringParam(fields, 'id');
      const style = oneOf(fields, 'style', CLUSTER_STYLES);
      const places = clusterPlacesParam(fields, 'places');
      const kept = zones.get(id).clusterPlaces;
      updateClusterPlaces.run(JSON.stringify({ ...kept, [style]: places ?? NO_CLUSTER_PLACES }), id);
      return changed(id);
    },
    'zone.configure': (params) => {
      const fields = paramsObject(params);
      const id = stringParam(fields, 'id');
      const bypass = optionalBooleanParam(fields, 'codexBypassHookTrust');
      const trustsFolder = optionalBooleanParam(fields, 'trustsFolder');
      const boardMcp = optionalBooleanParam(fields, 'boardMcp');
      const claudeAccount = optionalStringParam(fields, 'claudeAccount');
      const codexAccount = optionalStringParam(fields, 'codexAccount');
      const gateCommand = gateCommandParam(fields);
      const spacing = fields.spacing === undefined ? undefined : oneOf(fields, 'spacing', ARRANGE_SPACINGS);
      const placements = fields.placements === undefined ? undefined : placementsParam(fields.placements, 'placements');
      const layoutMode = fields.layoutMode === undefined ? undefined : oneOf(fields, 'layoutMode', ZONE_LAYOUT_MODES);
      const layoutRule = fields.layoutRule === undefined ? undefined : oneOf(fields, 'layoutRule', ZONE_LAYOUT_RULES);
      if (bypass === undefined && trustsFolder === undefined && boardMcp === undefined && claudeAccount === undefined && codexAccount === undefined && gateCommand === undefined && spacing === undefined && placements === undefined && layoutMode === undefined && layoutRule === undefined) {
        throw invalidParams('give codexBypassHookTrust, trustsFolder, boardMcp, claudeAccount, codexAccount, gateCommand, spacing, placements, layoutMode or layoutRule');
      }
      // A rule moves the tiles' saved places and a view only draws them elsewhere, so a zone never has both.
      if (layoutRule !== undefined && layoutRule !== 'off' && layoutMode !== undefined && layoutMode !== 'free') {
        throw invalidParams(`a zone keeps a layout rule or a ${layoutMode} view, not both`);
      }
      const zone = zones.get(id);
      if (trustsFolder === true && zone.repoRoot === null) {
        throw invalidParams(`${zone.name} has no repo: only a zone of a repo or folder can trust its folder`);
      }
      const claudeColumn = claudeAccount === undefined ? undefined : accounts.column('claude', claudeAccount);
      const codexColumn = codexAccount === undefined ? undefined : accounts.column('codex', codexAccount);
      if (gateCommand !== undefined) updateGateCommand.run(gateCommand, id);
      if (spacing !== undefined) updateSpacing.run(spacing, id);
      if (placements !== undefined) updatePlacements.run(JSON.stringify({ ...zone.placements, ...placements }), id);
      if (layoutMode !== undefined) updateLayoutMode.run(layoutMode, id);
      if (layoutMode !== undefined && layoutMode !== 'free' && layoutRule === undefined) updateLayoutRule.run('off', id);
      if (layoutRule !== undefined && layoutRule !== 'off') updateLayoutMode.run('free', id);
      if (layoutRule !== undefined) updateLayoutRule.run(layoutRule, id);
      // The tiles placed by hand were placed against the rule they left: under another rule, or none, they start afresh.
      if (zones.get(id).layoutRule !== zone.layoutRule) zones.dropHandPlaced(id);
      // A size the user gave it was for the layout it had: under another, it is fitted afresh.
      if (zones.get(id).layoutMode !== zone.layoutMode) updateSizedByHand.run(0, id);
      if (bypass !== undefined) updateBypass.run(bypass ? 1 : 0, id);
      if (trustsFolder !== undefined) updateTrustsFolder.run(trustsFolder ? 1 : 0, id);
      if (boardMcp !== undefined) updateBoardMcp.run(boardMcp ? 1 : 0, id);
      if (claudeColumn !== undefined) updateClaudeAccount.run(claudeColumn, id);
      if (codexColumn !== undefined) updateCodexAccount.run(codexColumn, id);
      return changed(id);
    },
    // The colour is any #rrggbb, not only a `ZONE_COLORS` one: the pickers offer those, and zones keep whatever they had.
    'zone.setLook': (params) => {
      const fields = paramsObject(params);
      const id = stringParam(fields, 'id');
      const name = optionalStringParam(fields, 'name')?.trim();
      if (name === '') throw invalidParams('name must not be blank');
      const color = optionalStringParam(fields, 'color')?.toLowerCase();
      if (color !== undefined && !/^#[0-9a-f]{6}$/.test(color)) throw invalidParams(`color must be #rrggbb, got ${color}`);
      const fillOpacity = fields.fillOpacity;
      if (fillOpacity !== undefined && fillOpacity !== null && !validZoneFillOpacity(fillOpacity)) {
        throw invalidParams(`fillOpacity must be a whole percent from 0 to 40 in steps of 2, or null, got ${String(fillOpacity)}`);
      }
      zones.get(id);
      if (name !== undefined) updateName.run(name, id);
      if (color !== undefined) updateColor.run(color, id);
      if (fillOpacity !== undefined) updateFillOpacity.run(fillOpacity, id);
      return changed(id);
    },
    'zone.setTracker': async (params) => {
      const fields = paramsObject(params);
      const id = stringParam(fields, 'id');
      const wanted = zoneTrackerParam(fields);
      zones.get(id); // An unknown zone fails before the tracker is asked anything.
      const tracker = wanted === null ? null : await trackers.checkScope(wanted);
      updateTracker.run(tracker?.provider ?? null, tracker?.scope ?? null, tracker?.project ?? null, id);
      return changed(id);
    },
    'zone.restore': async (params) => {
      const fields = paramsObject(params);
      const id = stringParam(fields, 'id');
      const name = stringParam(fields, 'name').trim();
      if (name === '') throw invalidParams('name must not be blank');
      const color = stringParam(fields, 'color').toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(color)) throw invalidParams(`color must be #rrggbb, got ${color}`);
      const fillOpacity = fields.fillOpacity;
      if (fillOpacity !== null && !validZoneFillOpacity(fillOpacity)) throw invalidParams(`fillOpacity must be a valid percent or null, got ${String(fillOpacity)}`);
      const layout = layoutParams(fields);
      const defaultRepo = fields.defaultRepo === null ? null : stringParam(fields, 'defaultRepo');
      if (defaultRepo !== null && !isAbsolute(defaultRepo)) throw invalidParams(`defaultRepo must be absolute, got ${defaultRepo}`);
      const tracker = zoneTrackerParam(fields);
      const repoRoot = fields.repoRoot === undefined || fields.repoRoot === null ? null : stringParam(fields, 'repoRoot');
      if (repoRoot !== null && !isAbsolute(repoRoot)) throw invalidParams(`repoRoot must be absolute, got ${repoRoot}`);
      const boundFolder = optionalStringParam(fields, 'folder') ?? '';
      const ownFolder = fields.groupFolder === undefined || fields.groupFolder === null ? null : stringParam(fields, 'groupFolder');
      if (ownFolder !== null && !isAbsolute(ownFolder)) throw invalidParams(`groupFolder must be absolute, got ${ownFolder}`);
      // A snapshot from before zones had a spacing is of a zone laid out at normal's gaps, as the migration keeps those.
      const spacing = fields.spacing === undefined ? 'normal' : oneOf(fields, 'spacing', ARRANGE_SPACINGS);
      const layoutMode = fields.layoutMode === undefined ? 'free' : oneOf(fields, 'layoutMode', ZONE_LAYOUT_MODES);
      // A snapshot from before zones kept a rule is of a zone with none.
      const layoutRule = fields.layoutRule === undefined ? 'off' : oneOf(fields, 'layoutRule', ZONE_LAYOUT_RULES);
      // A snapshot from before zones had lanes areas of their own is of one whose lanes fill it.
      const lanes = fields.lanes === undefined || fields.lanes === null ? null : lanesInside(lanesParam(fields)!, layout);
      // It comes back on the accounts it had, one removed since too: another is never picked for it. A snapshot from before
      // zones had accounts is of one on the first ones.
      const claudeAccount = optionalStringParam(fields, 'claudeAccount');
      const codexAccount = optionalStringParam(fields, 'codexAccount');
      const claudeColumn = claudeAccount === undefined ? null : accounts.column('claude', claudeAccount, true);
      const codexColumn = codexAccount === undefined ? null : accounts.column('codex', codexAccount, true);
      return queue(`zone ${id}`, async () => {
        if (zones.find(id) !== undefined) throw invalidParams(`zone ${id} exists already`);
        // As the setter does; but a folder that has gone since is left out, rather than failing the undo it is for.
        const folder = defaultRepo === null ? null : await resolveZoneFolder(defaultRepo).catch(() => null);
        const repo = folder === null ? null : folderPath(folder.repoRoot, folder.folder);
        // A zone that was bound to a repo is bound again if it still is one; if not, it comes back as the group it is.
        const bound = repoRoot === null ? null : await resolveZoneFolder(folderPath(repoRoot, boundFolder)).catch(() => null);
        // A group's folder of the user's comes back while it is still a folder outside git; else the app's is used.
        const plain = ownFolder === null || bound !== null ? null : await zoneFolder(ownFolder).catch(() => null);
        const kept = plain?.repoRoot === null ? plain.path : null;
        // Its board, unless that board has gone since: then where a new zone goes.
        const boardId = optionalStringParam(fields, 'boardId');
        const onBoard = boardId !== undefined && boardThere.get(boardId) !== undefined ? boardId : undefined;
        zones.insert({ ...layout, id, boardId: onBoard, name, color, repoRoot: bound?.repoRoot ?? null, folder: bound?.folder ?? '', tracker, spacing, groupFolder: kept });
        updateFillOpacity.run(fillOpacity, id);
        updateLayoutMode.run(layoutRule === 'off' ? layoutMode : 'free', id);
        updateLayoutRule.run(layoutRule, id);
        updateLanes.run(lanes?.x ?? null, lanes?.y ?? null, lanes?.width ?? null, lanes?.height ?? null, id);
        updateSizedByHand.run(optionalBooleanParam(fields, 'sizedByHand') === true ? 1 : 0, id);
        updateBypass.run(optionalBooleanParam(fields, 'codexBypassHookTrust') === false ? 0 : 1, id);
        updateTrustsFolder.run(bound !== null && optionalBooleanParam(fields, 'trustsFolder') === true ? 1 : 0, id);
        updateBoardMcp.run(optionalBooleanParam(fields, 'boardMcp') === false ? 0 : 1, id);
        updateClaudeAccount.run(claudeColumn, id);
        updateCodexAccount.run(codexColumn, id);
        updateGateCommand.run(gateCommandParam(fields) ?? null, id);
        updateDefaultRepo.run(repo, id);
        if (repo !== null) zones.rememberFolder(repo);
        return changed(id);
      });
    },
    'zone.remove': (params) => {
      const id = stringParam(paramsObject(params), 'id');
      const zone = zones.find(id);
      if (zone?.clone != null) throw invalidParams(`zone ${id} is still cloning; cancel the clone first`);
      if ((agentCount.get(id) as { n: number }).n > 0) throw invalidParams(`zone ${id} still has agents; move them out or delete them first`);
      if (zoneHasShells(db, id)) throw invalidParams(`zone ${id} still has shells; delete them first`);
      if (zone !== undefined) onRemoving(id);
      if (!zones.remove(id)) throw noZone(id);
      return null;
    },
  };
}

/** A new zone's layout and look from wire params: its size and colour defaulted, its name left to the caller. */
export function newZoneParams(
  fields: Record<string, unknown>,
  zones: Pick<ZoneTable, 'leastUsedColor'>,
): ZoneLayout & { name: string | undefined; color: string; trustsFolder: boolean; boardId: string | undefined } {
  const layout = layoutParams({
    x: fields.x,
    y: fields.y,
    width: fields.width ?? DEFAULT_ZONE_SIZE.width,
    height: fields.height ?? DEFAULT_ZONE_SIZE.height,
  });
  const name = optionalStringParam(fields, 'name')?.trim();
  if (name === '') throw invalidParams('name must not be blank');
  const color = fields.color === undefined ? zones.leastUsedColor() : stringParam(fields, 'color').toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(color)) throw invalidParams(`color must be #rrggbb, got ${color}`);
  return { ...layout, name, color, trustsFolder: optionalBooleanParam(fields, 'trustsFolder') === true, boardId: optionalStringParam(fields, 'boardId') };
}

/** The tracker a new zone asks for, checked with the tracker, or null for none. */
async function checkedTracker(
  fields: Record<string, unknown>,
  trackers: Pick<TrackerHost, 'checkScope'>,
): Promise<ZoneTracker | null> {
  if (fields.tracker === undefined || fields.tracker === null) return null;
  const wanted = zoneTrackerParam(fields);
  return wanted === null ? null : trackers.checkScope(wanted);
}

function stillCloning(zone: Zone): RpcMethodError {
  return invalidParams(`${zone.name} is still cloning ${zone.clone?.repo ?? 'its repo'}: wait for it to finish`);
}

/**
 * Finds the git repo a picked folder belongs to. Symlinks are resolved first, so a zone is always recorded against
 * the real repo root, and the folder is its path inside that root ('' when the folder is the root).
 */
export async function resolveZoneFolder(path: string): Promise<{ repoRoot: string; folder: string }> {
  const real = await realpath(path).catch(() => undefined);
  if (real === undefined || !(await stat(real)).isDirectory()) throw invalidParams(`${path} is not a folder`);
  const toplevel = await gitToplevel(real);
  if (toplevel === null) throw invalidParams(`${path} is not inside a git repository`);
  const repoRoot = await realpath(toplevel);
  return { repoRoot, folder: relative(repoRoot, real).split(sep).join('/') };
}

/**
 * A picked folder as a zone takes it: resolved as `resolveZoneFolder` does when it is in a git repo, else the folder
 * itself, resolved, with no repo (a group's own folder, outside git).
 */
export async function zoneFolder(path: string): Promise<{ path: string; repoRoot: string; folder: string } | { path: string; repoRoot: null }> {
  const real = await realpath(path).catch(() => undefined);
  if (real === undefined || !(await stat(real)).isDirectory()) throw invalidParams(`${path} is not a folder`);
  if ((await gitToplevel(real)) === null) return { path: real, repoRoot: null };
  return { path: real, ...(await resolveZoneFolder(real)) };
}

/**
 * Makes a new git repo in `path`, an empty folder or a missing one whose parent exists, with an empty first commit so
 * worktrees can branch from it. That commit is unsigned, runs none of the user's hooks and copies no template, so no
 * prompt or failing hook of theirs can stall or break it; it is authored by agent-board when git has no identity to
 * use. On failure it leaves no repo behind, nor a folder it created; `undo` does the same for a caller that can't use
 * the repo after all.
 */
export async function initProject(
  path: string,
): Promise<{ repoRoot: string; folder: string; undo: () => Promise<void> }> {
  const found = await stat(path).catch(() => undefined);
  if (found !== undefined && !found.isDirectory()) throw invalidParams(`${path} is not a folder`);
  // Finder may have left its .DS_Store in a folder that is otherwise empty.
  if (found !== undefined && (await readdir(path)).some((entry) => entry !== '.DS_Store')) {
    throw invalidParams(`${path} is not empty`);
  }
  if (found === undefined) {
    await mkdir(path).catch((error: NodeJS.ErrnoException) => {
      throw invalidParams(`can't create ${path}: ${error.code ?? error.message}`);
    });
  }
  const repoRoot = await realpath(path);
  const git = async (args: string[]) => {
    const { ok, stderr } = await runGit(repoRoot, args);
    if (!ok) throw invalidParams(`can't make a git repo in ${path}: ${stderr}`);
  };
  const undo = () => rm(found === undefined ? repoRoot : join(repoRoot, '.git'), { recursive: true, force: true });
  try {
    // An empty --template keeps init.templateDir's hooks and files out.
    await git(['init', '--quiet', '--template=']);
    const identity = await Promise.all(['user.name', 'user.email'].map((key) => runGit(repoRoot, ['config', key])));
    const fallback = identity.every((result) => result.ok)
      ? []
      : ['-c', 'user.name=agent-board', '-c', 'user.email=agent-board@localhost'];
    // `runGit` runs no hooks, post-commit included.
    await git([...fallback, '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '--no-verify', '-m', 'Initial commit']);
  } catch (error) {
    await undo();
    throw error;
  }
  return { repoRoot, folder: '', undo };
}

/**
 * The root of the git work tree `dir` is in, or null when it is outside git: git says it is not in a repository (read
 * in the C locale) and there is no `.git` in it or above it. A repo git won't read (one it finds of dubious ownership,
 * a bare repo, a damaged `.git`) is never taken as outside git: it is refused with git's reason.
 */
async function gitToplevel(dir: string): Promise<string | null> {
  const { ok, stdout, stderr } = await runGit(dir, ['rev-parse', '--show-toplevel'], undefined, { LC_ALL: 'C' });
  if (ok && stdout !== '') return stdout;
  if (!ok && stderr.includes('not a git repository') && !dotGitAbove(dir)) return null;
  throw invalidParams(`git can't read ${dir} as a repo: ${stderr || 'it has no work tree'}`);
}

/** Whether `dir`, or a folder above it, has a `.git`: a repo is there, whether or not git can read it. */
function dotGitAbove(dir: string): boolean {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return true;
    if (dirname(at) === at) return false;
  }
}

/** A zone's layout from wire params, at least `MIN_ZONE_SIZE`. */
function layoutParams(fields: Record<string, unknown>): ZoneLayout {
  const layout = {
    x: finiteNumberParam(fields, 'x'),
    y: finiteNumberParam(fields, 'y'),
    width: finiteNumberParam(fields, 'width'),
    height: finiteNumberParam(fields, 'height'),
  };
  if (layout.width < MIN_ZONE_SIZE.width || layout.height < MIN_ZONE_SIZE.height) {
    throw invalidParams(`a zone must be at least ${MIN_ZONE_SIZE.width}×${MIN_ZONE_SIZE.height}`);
  }
  return layout;
}

/** A zone row's lanes area: null unless all four of its columns are set. */
function rowLanes(row: ZoneRow): ZoneLayout | null {
  return row.lanes_x === null || row.lanes_y === null || row.lanes_width === null || row.lanes_height === null
    ? null
    : { x: row.lanes_x, y: row.lanes_y, width: row.lanes_width, height: row.lanes_height };
}

/** A `zone.update`'s `lanes`: a lanes area with a size, relative to the zone, or null for lanes that fill it. */
function lanesParam(fields: Record<string, unknown>): ZoneLayout | null {
  if (fields.lanes === null) return null;
  const lanes = paramsObject(fields.lanes);
  const area = { x: finiteNumberParam(lanes, 'x'), y: finiteNumberParam(lanes, 'y'), width: finiteNumberParam(lanes, 'width'), height: finiteNumberParam(lanes, 'height') };
  if (area.width <= 0 || area.height <= 0) throw invalidParams('lanes must have a width and a height');
  return area;
}

function alreadyBound(zone: Zone): RpcMethodError {
  const path = zone.folder === '' ? zone.repoRoot : `${zone.repoRoot}/${zone.folder}`;
  return invalidParams(`zone ${zone.id} is already bound to ${path}`);
}

function noZone(id: string): RpcMethodError {
  return invalidParams(`no zone ${id}`);
}

function throwNoZone(id: string): never {
  throw noZone(id);
}

/** The `gateCommand` param: undefined when absent, null for none (or only spaces), else a command `gateCommandArgv` can run. */
function gateCommandParam(fields: Record<string, unknown>): string | null | undefined {
  const value = fields.gateCommand;
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw invalidParams('gateCommand must be a string or null');
  const command = value.trim();
  if (command === '') return null;
  try {
    gateCommandArgv(command);
  } catch (error) {
    throw invalidParams((error as Error).message);
  }
  return command;
}
