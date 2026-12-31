// External sessions: harness sessions agent-board did not spawn, reported by the opt-in global hooks
// (`external-hooks.ts`) and drawn on the board in the zone matching their folder, or in the Unsorted group.
import { realpath } from 'node:fs/promises';
import { basename, dirname, relative, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_TILE_SIZE, freeZoneSpot, sizedFootprint, ZONE_GAP, type Point } from './board-layout.ts';
import { stateAfterHook } from './harness-state.ts';
import { keyedQueue } from './keyed-queue.ts';
import { runGit } from './git.ts';
import { invalidParams, paramsObject, stringParam } from './params.ts';
import { MAX_DESCRIPTION_LENGTH, TILE_SLOT, UNSORTED_GROUP_WIDTH, unsortedGroupHeight } from './protocol.ts';
import { createZoneTable } from './zones.ts';
import type {
  SessionState,
  DaemonEvent,
  DaemonMethods,
  ExternalSession,
  Harness,
  TileMove,
} from './protocol.ts';
import type { RpcHandlers } from './rpc.ts';
import { createSubagentStore, subagentsAfterExit, subagentsAfterHook } from './subagents.ts';
import { moveParams, saveMove, tilePosition, type PositionColumns } from './tile-position.ts';

/** The Unsorted group's neutral grey. */
const UNSORTED_COLOR = '#868e96';

/** How long an ended external session stays on the board, at most, across daemon restarts. */
const KEEP_ENDED_MS = 24 * 60 * 60 * 1000;

/** How long a session that never reported its end is kept with no hook from it: it most likely died. */
const KEEP_SILENT_MS = 7 * 24 * 60 * 60 * 1000;

/** Where a session runs, as far as zones care. */
export interface SessionPlace {
  /** The git working tree its folder is in, or null outside git. */
  worktree: string | null;
  /** That tree's main repo: itself, unless it is a linked worktree. */
  repoRoot: string | null;
  /** Its folder inside `worktree`, `/`-separated; '' at the root or outside git. */
  folder: string;
  branch: string | null;
}

const NOWHERE: SessionPlace = { worktree: null, repoRoot: null, folder: '', branch: null };

/** Finds the working tree, main repo, folder and branch of `cwd`, symlinks resolved as zones' paths are. */
export async function sessionPlace(cwd: string): Promise<SessionPlace> {
  const real = await realpath(cwd).catch(() => undefined);
  if (real === undefined) return NOWHERE;
  const top = await runGit(real, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']).catch(
    () => undefined,
  );
  if (!top?.ok) return NOWHERE;
  const [toplevel, commonDir] = top.stdout.split('\n');
  if (!toplevel || !commonDir) return NOWHERE;
  const worktree = await realpath(toplevel);
  // A linked worktree's common dir is its main repo's `.git`; a bare repo's is the repo itself.
  const repoRoot = basename(commonDir) === '.git' ? await realpath(dirname(commonDir)).catch(() => worktree) : worktree;
  const branch = await runGit(real, ['branch', '--show-current']).catch(() => undefined);
  return {
    worktree,
    repoRoot,
    folder: relative(worktree, real).split(sep).join('/'),
    branch: branch?.ok && branch.stdout !== '' ? branch.stdout : null,
  };
}

/** A zone, as placement needs it. */
export interface PlacementZone {
  id: string;
  /** Null for an unbound zone. */
  repo_root: string | null;
  folder: string;
}

/**
 * The zone a session at `place` is drawn in: a zone of its repo (or of the worktree itself) whose folder holds its
 * folder, the most specific first, and the oldest of equals. Unbound zones hold none. Null means the Unsorted group.
 */
export function zoneForPlace(zones: readonly PlacementZone[], place: SessionPlace): string | null {
  let best: PlacementZone | undefined;
  for (const zone of zones) {
    if (zone.repo_root === null || (zone.repo_root !== place.repoRoot && zone.repo_root !== place.worktree)) continue;
    const holds = zone.folder === '' || place.folder === zone.folder || place.folder.startsWith(`${zone.folder}/`);
    if (holds && (best === undefined || zone.folder.length > best.folder.length)) best = zone;
  }
  return best?.id ?? null;
}

interface ExternalRow extends PositionColumns {
  position_zone_id: string | null;
  id: string;
  harness: Harness;
  session_id: string;
  cwd: string;
  worktree: string | null;
  repo_root: string | null;
  folder: string;
  branch: string | null;
  description: string;
  state: SessionState;
  transcript_path: string | null;
  created_at: string;
  last_event_at: string;
  ended_at: string | null;
  dismissed_at: string | null;
}

/** An external session as resuming it in agent-board needs it. */
export interface ResumableSession extends ExternalSession {
  /** The main repo of its worktree when first seen, or null outside git. */
  repoRoot: string | null;
  /** Its folder inside its worktree, `/`-separated; '' at the root or outside git. */
  folder: string;
  /** Its transcript, if a hook has named it. */
  transcriptPath: string | null;
}

export interface ExternalSessionHostOptions {
  db: DatabaseSync;
  /**
   * Whether a session id is one of agent-board's own agents, which its own hooks report: one it spawned, or an external
   * session it adopted, which may still be running in its old terminal too.
   */
  isAgentSession(sessionId: string): boolean;
  broadcast(event: DaemonEvent): void;
  log(message: string): void;
  /** Where groups' own folders are (`groupFolder`), which the Unsorted group it makes is told of. */
  groupsDir: string;
}

export interface ExternalSessionHost {
  /** Records a global hook's call: a new session appears, a known one moves. */
  onHook(harness: Harness, payload: Record<string, unknown>): Promise<void>;
  list(): ExternalSession[];
  /**
   * Takes a session off the board. A live one stays off, its hooks followed out of sight, until it starts again
   * (`SessionStart`, e.g. a resume); an ended one is forgotten.
   */
  dismiss(id: string): void;
  /**
   * Makes the Unsorted group if sessions shown have no zone and no place and no unbound marked group exists (see
   * `placeUnsorted` below). Called when a zone change may have left sessions with none: the host does the rest itself.
   */
  placeUnsorted(): void;
  /** Moves the session's tile within its zone, into any other, or out onto the board. Only its tile moves. */
  move(id: string, move: TileMove): ExternalSession;
  /** The session, shown on the board, as resuming it needs it; undefined for an unknown or dismissed one. */
  resumable(id: string): ResumableSession | undefined;
  /** Forgets a session adopted as an agent: its tile is the agent's now, and its hooks are the agent's. */
  adopted(id: string): void;
}

/**
 * Owns external sessions, in the `external_sessions` table so they outlive the daemon (which exits when the app has
 * been closed a while, while the sessions run on). A session's tile follows its hooks as an agent's does (ADR-0004).
 * Ended sessions are dropped a day after they end, and silent ones after a week, when a daemon starts.
 */
export function createExternalSessionHost(options: ExternalSessionHostOptions): ExternalSessionHost {
  const { db } = options;
  const selectShown = db.prepare('SELECT * FROM external_sessions WHERE dismissed_at IS NULL ORDER BY created_at, rowid');
  const selectOne = db.prepare('SELECT * FROM external_sessions WHERE id = ?');
  const selectZones = db.prepare('SELECT id, repo_root, folder FROM zones ORDER BY rowid');
  const selectUnsorted = db.prepare('SELECT id FROM zones WHERE unsorted = 1 AND repo_root IS NULL ORDER BY rowid LIMIT 1');
  // The right edge of each zone as the board draws it: grown to hold the tiles saved in it, as `fitToTiles` does.
  const selectExtents = db.prepare(
    `SELECT z.x, z.y, z.width, z.height,
       (SELECT max(x) FROM (
          SELECT x FROM agents WHERE zone_id = z.id AND x IS NOT NULL
          UNION ALL SELECT x FROM shells WHERE zone_id = z.id AND x IS NOT NULL
          UNION ALL SELECT x FROM external_sessions WHERE position_zone_id = z.id AND x IS NOT NULL)) AS tile_x
     FROM zones z`,
  );
  // The tiles loose on the board, which a new zone keeps clear of too.
  const selectLooseTiles = db.prepare(
    `SELECT x, y FROM agents WHERE zone_id IS NULL AND x IS NOT NULL AND y IS NOT NULL
     UNION ALL SELECT x, y FROM shells WHERE zone_id IS NULL AND x IS NOT NULL AND y IS NOT NULL
     UNION ALL SELECT x, y FROM external_sessions WHERE position_zone_id IS NULL AND x IS NOT NULL AND y IS NOT NULL`,
  );
  const markUnsorted = db.prepare('UPDATE zones SET unsorted = 1 WHERE id = ?');
  // It only makes the Unsorted group, which is bound to no repo, so which folders are managed clones doesn't matter.
  const zoneTable = createZoneTable(db, options.broadcast, () => undefined, '', options.groupsDir);
  const insert = db.prepare(
    `INSERT INTO external_sessions (id, harness, session_id, cwd, worktree, repo_root, folder, branch, state)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'idle')`,
  );
  const update = db.prepare(
    `UPDATE external_sessions SET state = ?, description = ?, transcript_path = ?, ended_at = ?, dismissed_at = ?,
     last_event_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
  );
  const remove = db.prepare('DELETE FROM external_sessions WHERE id = ?');
  const updatePlace = db.prepare('UPDATE external_sessions SET position_zone_id = ?, x = ?, y = ?, z = ? WHERE id = ?');
  const markDismissed = db.prepare(
    "UPDATE external_sessions SET dismissed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND dismissed_at IS NULL",
  );

  const now = Date.now();
  const pruned = db
    .prepare('DELETE FROM external_sessions WHERE ended_at < ? OR (ended_at IS NULL AND last_event_at < ?)')
    .run(new Date(now - KEEP_ENDED_MS).toISOString(), new Date(now - KEEP_SILENT_MS).toISOString());
  if (pruned.changes > 0) options.log(`dropped ${pruned.changes} old external session(s)`);

  const subagents = createSubagentStore();

  const unsortedId = () => (selectUnsorted.get() as { id: string } | undefined)?.id ?? null;

  const toSession = (
    row: ExternalRow,
    zones = selectZones.all() as unknown as PlacementZone[],
    unsorted: string | null = unsortedId(),
  ): ExternalSession => {
    // Where it was put, while that zone is still there; else where its folder puts it, to be slotted in.
    const position = tilePosition(row);
    const placed = isPlaced(row, zones);
    // With neither, the Unsorted group holds it, if there is one: see `placeUnsorted`.
    const zoneId = placed
      ? row.position_zone_id
      : (zoneForPlace(zones, { worktree: row.worktree, repoRoot: row.repo_root, folder: row.folder, branch: row.branch }) ??
        unsorted);
    return {
      id: row.id,
      harness: row.harness,
      sessionId: row.session_id,
      zoneId,
      position: placed ? position : null,
      name: basename(row.worktree ?? row.cwd) || row.cwd,
      cwd: row.cwd,
      worktree: row.worktree,
      branch: row.branch,
      description: row.description,
      state: row.state,
      createdAt: row.created_at,
      lastEventAt: row.last_event_at,
      endedAt: row.ended_at,
      subagents: [...subagents.of(row.id)],
    };
  };

  /**
   * Makes sure the sessions shown that no zone holds, and that were never put anywhere, have a group to be in: the
   * Unsorted group, made right of every zone and level with the topmost the first time one has none, and kept (the
   * user may move, resize, rename and dissolve it like any group) until it is bound or removed, when the next such
   * session gets a fresh one. Its zone is announced before any session says it is in it.
   */
  const placeUnsorted = () => {
    if (selectUnsorted.get() !== undefined) return;
    const zones = selectZones.all() as unknown as PlacementZone[];
    const unplaced = (selectShown.all() as unknown as ExternalRow[]).filter(
      (row) =>
        !isPlaced(row, zones) &&
        zoneForPlace(zones, { worktree: row.worktree, repoRoot: row.repo_root, folder: row.folder, branch: row.branch }) === null,
    );
    if (unplaced.length === 0) return;
    const extents = selectExtents.all() as unknown as { x: number; y: number; width: number; height: number; tile_x: number | null }[];
    const drawnRight = (extent: (typeof extents)[number]) =>
      extent.x + Math.max(extent.width, extent.tile_x === null ? 0 : extent.tile_x + TILE_SLOT.width + TILE_SLOT.padding);
    const right = extents.length === 0 ? null : Math.max(...extents.map(drawnRight));
    const top = extents.length === 0 ? null : Math.min(...extents.map((extent) => extent.y));
    const size = { width: UNSORTED_GROUP_WIDTH, height: unsortedGroupHeight(unplaced.length) };
    // Placed as any new zone is: right of the zones, a zone gap from the one beside it, and clear of the loose tiles.
    const rooms = [
      ...extents.map((extent) => ({ x: extent.x, y: extent.y, width: drawnRight(extent) - extent.x, height: extent.height })),
      ...(selectLooseTiles.all() as unknown as Point[]).map((tile) => sizedFootprint(tile, AGENT_TILE_SIZE)),
    ];
    const at = freeZoneSpot({ x: right === null ? 0 : right + ZONE_GAP, y: top ?? 0 }, size, rooms);
    const zone = zoneTable.insert({
      repoRoot: null,
      folder: '',
      name: 'Unsorted',
      color: UNSORTED_COLOR,
      ...at,
      ...size,
      tracker: null,
    });
    markUnsorted.run(zone.id);
    options.log(`made the Unsorted group for ${unplaced.length} external session(s)`);
  };

  const get = (id: string): ExternalSession | undefined => {
    const row = selectOne.get(id) as ExternalRow | undefined;
    return row && toSession(row);
  };

  const broadcast = (id: string) => {
    const session = get(id);
    if (session !== undefined) options.broadcast({ type: 'external.updated', session });
  };

  /** A session off the board: its subagents forgotten, and every client told. */
  const announceRemoved = (id: string) => {
    subagents.delete(id);
    options.broadcast({ type: 'external.removed', id });
  };

  // A board from before Unsorted was a group has sessions in no zone: they go in it, where the old area was.
  placeUnsorted();

  /** A session's hooks are handled one at a time, in order: its first one waits on git to place it. */
  const inSessionQueue = keyedQueue();

  return {
    onHook(harness, payload) {
      const sessionId = payload.session_id;
      if (typeof sessionId !== 'string' || sessionId === '') return Promise.resolve();
      if (options.isAgentSession(sessionId)) return Promise.resolve();
      const id = `${harness}:${sessionId}`;
      const event = payload.hook_event_name;
      return inSessionQueue(id, async () => {
        let row = selectOne.get(id) as ExternalRow | undefined;
        let revived = false;
        let appeared = false;
        // Out of sight until it starts again; ending while dismissed forgets it.
        if (row?.dismissed_at != null && event === 'SessionEnd') {
          remove.run(id);
          subagents.delete(id);
          return;
        }
        if (row?.dismissed_at != null && event === 'SessionStart') {
          row = { ...row, dismissed_at: null };
          revived = true;
        }
        const hidden = row?.dismissed_at != null;
        if (row === undefined) {
          // A session first heard of as it ends would only leave a tile behind.
          if (event === 'SessionEnd') return;
          const cwd = typeof payload.cwd === 'string' ? payload.cwd : '';
          const place = cwd === '' ? NOWHERE : await sessionPlace(cwd);
          insert.run(id, harness, sessionId, cwd, place.worktree, place.repoRoot, place.folder, place.branch);
          row = selectOne.get(id) as unknown as ExternalRow;
          appeared = true;
          options.log(`external ${harness} session ${sessionId} in ${cwd}`);
        } else if (row.ended_at !== null) {
          // Only a resume brings an ended session back; anything else is a straggler from before its end.
          if (event !== 'SessionStart') return;
          row = { ...row, ended_at: null };
          revived = true;
        }

        const ended = event === 'SessionEnd';
        const state = stateAfterHook(harness, row.state, payload);
        const nowDate = new Date();
        const nextSubagents = ended
          ? subagentsAfterExit(subagents.of(id), state, nowDate, { stopped: harness === 'claude' })
          : subagentsAfterHook(subagents.of(id), payload, nowDate);
        const prompt = event === 'UserPromptSubmit' && typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
        const description = row.description || prompt.slice(0, MAX_DESCRIPTION_LENGTH);
        const transcript = typeof payload.transcript_path === 'string' ? payload.transcript_path : row.transcript_path;
        const endedAt = ended ? nowDate.toISOString() : row.ended_at;

        const changed =
          revived ||
          state !== row.state ||
          description !== row.description ||
          endedAt !== row.ended_at ||
          nextSubagents !== subagents.of(id);
        update.run(state, description, transcript, endedAt, row.dismissed_at, id);
        // Only a session that has just appeared (or is back) may be one no zone holds.
        if (!hidden && (appeared || revived)) placeUnsorted();
        subagents.set(id, nextSubagents);
        if (changed && !hidden) broadcast(id);
      });
    },

    list() {
      const zones = selectZones.all() as unknown as PlacementZone[];
      const unsorted = unsortedId();
      return (selectShown.all() as unknown as ExternalRow[]).map((row) => toSession(row, zones, unsorted));
    },

    placeUnsorted,

    dismiss(id) {
      const row = selectOne.get(id) as ExternalRow | undefined;
      if (row === undefined || row.dismissed_at !== null) throw invalidParams(`no external session ${id}`);
      if (row.ended_at === null) markDismissed.run(id);
      else remove.run(id);
      announceRemoved(id);
    },

    move(id, move) {
      const session = get(id);
      if (session === undefined) throw invalidParams(`no external session ${id}`);
      if (move.zoneId !== null && !hasZone(selectZones.all() as unknown as PlacementZone[], move.zoneId)) {
        throw invalidParams(`no zone ${move.zoneId}`);
      }
      saveMove(db, updatePlace, id, session.position, move);
      broadcast(id);
      return get(id)!;
    },

    resumable(id) {
      const row = selectOne.get(id) as ExternalRow | undefined;
      if (row === undefined || row.dismissed_at !== null) return undefined;
      return { ...toSession(row), repoRoot: row.repo_root, folder: row.folder, transcriptPath: row.transcript_path };
    },

    adopted(id) {
      remove.run(id);
      announceRemoved(id);
    },
  };
}

/** Whether the session was put somewhere that still holds: loose, or in a zone that is still there. */
function isPlaced(row: ExternalRow, zones: readonly PlacementZone[]): boolean {
  return tilePosition(row) !== null && (row.position_zone_id === null || hasZone(zones, row.position_zone_id));
}

/** Whether `zones` has the zone `id`. */
function hasZone(zones: readonly PlacementZone[], id: string): boolean {
  return zones.some((zone) => zone.id === id);
}

/** The `external.*` RPC handlers. */
export function externalHandlers<Context>(
  external: ExternalSessionHost,
): RpcHandlers<Pick<DaemonMethods, 'external.list' | 'external.move' | 'external.dismiss'>, Context> {
  return {
    'external.list': () => external.list(),
    'external.move': (params) => {
      const p = paramsObject(params);
      return external.move(stringParam(p, 'id'), moveParams(p));
    },
    'external.dismiss': (params) => {
      external.dismiss(stringParam(paramsObject(params), 'id'));
      return null;
    },
  };
}
