import { randomBytes } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { transaction } from './db-transaction.ts';
import { absolutePathParam, colorParam, invalidParams, optionalBooleanParam, optionalStringParam, paramsObject, stringParam } from './params.ts';
import { BOARD_DELETE_UNDO_MS, BOARD_KINDS, BOARDS_ERROR, lastUsedBoard, MAX_BOARD_ICON, MAX_BOARD_NAME, ZONE_COLORS, type Board, type BoardKind, type BoardSummary, type DaemonEvent, type DeleteBoardResult, type DaemonMethods, type MoveToBoardResult, type ArrangeSpacing, type BoardPausePreview } from './protocol.ts';
import { RpcMethodError, type RpcHandlers } from './rpc.ts';
import { AGENT_TILE_SIZE, tileSlot, zoneGrid } from './board-layout.ts';
import { placeMoved, type TargetZone } from './board-move-placement.ts';

/** The `view_state` key of the board the app opens on. */
const LAST_BOARD = 'lastBoard';
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

type BoardsMethods = Pick<DaemonMethods, Extract<keyof DaemonMethods, `boards.${string}`>>;

/** What `boards.moveItems` moved, by kind, for the daemon to send each one's update. */
export interface MovedRows {
  zones: string[];
  agents: string[];
  shells: string[];
  items: string[];
}

/** What deleting and moving do outside this table: the daemon's own removals, and the updates moved rows send. */
export interface BoardEffects {
  /** How many of the agents and shells on the board are held behind an Undo of their own: to the user, off it already. */
  held(boardId: string): { agents: number; shells: number };
  /** Removes those now, their Undo with them. */
  removeHeld(boardId: string): Promise<void>;
  /** Removes a zone as `zone.remove` does, its own clean-up included. */
  removeZone(id: string): unknown;
  /** Deletes an item as `item.delete` does, its connectors included. */
  removeItem(id: string): unknown;
  /** Closes an agent as the user's own close keeping its worktree and branch does: its tabs and helpers go with it. */
  closeAgent(id: string): unknown;
  /** Closes a shell as `shell.delete` does, its tabs with it. */
  closeShell(id: string): unknown;
  /** Waits until the whiteboards of every closed huddle are on the board. */
  whiteboardsSettled(): unknown;
  /** Sends each moved row's update. */
  announce(moved: MovedRows): void;
  /** Deletes a flow board's intake flows as `intake.delete` does, each stopping its runs. */
  removeFlows(boardId: string): unknown;
  /** Removes a flow edge as `flowEdge.remove` does, once the move is kept. */
  removeFlowEdge(id: string): unknown;
  /** Writes a line to the daemon's log: a clean-up after a kept move that failed. */
  log(message: string): void;
  /** Sends each put-back line's update. */
  announceLines(lines: { connectors: string[]; edges: string[] }): void;
  /** Pauses or wakes the board's agents once the board is marked paused or running again (`BoardPause`). */
  pauseChanged(boardId: string, paused: boolean): void;
  /** What pausing the board would do now. */
  pausePreview(boardId: string): BoardPausePreview;
}

/** The lines a move leaves joining two boards, by id. */
interface Crossings {
  connectors: string[];
  edges: string[];
}

/** The tables a move changes, each with its key, its kind in `MovedRows` and what a refusal calls one. */
const MOVED_TABLES = {
  zones: { key: 'id', kind: 'zones', label: 'zone' },
  agents: { key: 'session_id', kind: 'agents', label: 'agent' },
  shells: { key: 'id', kind: 'shells', label: 'shell' },
  board_items: { key: 'id', kind: 'items', label: 'item' },
} as const;
type MovedTable = keyof typeof MOVED_TABLES;

/** The table each kind of connector end is kept in; a kind not named here (a session outside the app) always stays. */
const LINE_END_TABLES: Record<string, { table: string; key: string } | undefined> = {
  agent: { table: 'agents', key: 'session_id' },
  shell: { table: 'shells', key: 'id' },
  zone: { table: 'zones', key: 'id' },
  item: { table: 'board_items', key: 'id' },
};

/** A moved row as it was: its board, zone and place. */
interface MovedRow {
  table: MovedTable;
  id: string;
  board_id: string;
  zone_id: string | null;
  x: number | null;
  y: number | null;
}

/** What `boards.undoMove` puts back: each moved row as it was, and the rows of the lines the move removed. */
interface MoveRecord {
  rows: MovedRow[];
  connectors: Record<string, SQLInputValue>[];
  edges: Record<string, SQLInputValue>[];
  edgeEvents: Record<string, SQLInputValue>[];
}

/** How many recent moves can be put back. */
const MAX_UNDOS = 20;

/** Where a new zone, agent, shell or item is put: the board it names, its zone, or the agent it comes from. */
export interface NewRowPlace {
  boardId?: string | null;
  zoneId?: string | null;
  /** The agent it comes from: the calling agent, or for a tab or a huddle item its holder. */
  agentId?: string | null;
}

export interface Boards {
  /** This install's id: the owner of the boards it makes, and the viewer its mutes are kept for. */
  readonly installId: string;
  list(): Board[];
  /** The board, or `invalidParams` naming it. */
  get(id: string): Board;
  /** Whether the board is hidden by a delete that can still be undone. */
  hidden(id: string): boolean;
  /** The board the app shows: the one last opened, else the first. */
  shown(): Board | undefined;
  /**
   * The board a new row goes on: the one given, else its zone's, else its agent's, else the board last opened, else the
   * first. A board given that isn't its zone's is refused.
   */
  boardFor(place: NewRowPlace): string;
  handlers<Context>(): RpcHandlers<BoardsMethods, Context>;
  /** Removes at once the boards an undoable delete has hidden: as the daemon stops, so none comes back at its next start. */
  close(): Promise<void>;
}

interface BoardRow {
  id: string;
  name: string;
  kind: BoardKind;
  icon: string | null;
  color: string;
  default_repo: string | null;
  default_folder: string | null;
  position: number;
  paused_at: string | null;
  created_at: string;
  last_opened_at: string | null;
  owner: string;
  muted: number | null;
}

/** A new board's id: `brd_` and a ULID, unique on every install, so a link naming it finds no other board. */
function newBoardId(now = Date.now()): string {
  let time = '';
  for (let shift = 45; shift >= 0; shift -= 5) time += CROCKFORD[Math.floor(now / 2 ** shift) % 32];
  const random = [...randomBytes(16)].map((byte) => CROCKFORD[byte & 31]).join('');
  return `brd_${time}${random}`;
}

/** Refuses a flow board where a zone, agent, shell or item would go: it holds only intake flows. */
function notFlowBoard(board: { name: string; kind: string }): void {
  if (board.kind === 'flow') throw invalidParams(`${board.name} is a flow board: it holds intake flows, not zones, agents, shells or items`);
}

/** The first of the zone colours with the fewest `rows`, each a colour and how many have it. */
export function leastUsedColor(rows: unknown[]): string {
  const uses = new Map((rows as { color: string; n: number }[]).map((row) => [row.color, row.n]));
  return ZONE_COLORS.reduce((best, color) => ((uses.get(color) ?? 0) < (uses.get(best) ?? 0) ? color : best));
}

/**
 * The board a new zone, agent, shell or item goes on: the one given, else its zone's, else its agent's, else the board
 * last opened, else the first, never a flow board. A board given that isn't there, isn't its zone's, or is a flow board
 * is refused.
 */
export function boardPlacer(db: DatabaseSync): (place: NewRowPlace) => string {
  const board = db.prepare('SELECT id, name, kind FROM boards WHERE id = ?');
  const first = db.prepare("SELECT id FROM boards WHERE kind = 'board' ORDER BY position, rowid LIMIT 1");
  const lastOpened = db.prepare(
    "SELECT b.id FROM view_state v JOIN boards b ON b.id = v.value ->> '$' WHERE v.key = 'lastBoard' AND b.kind = 'board'",
  );
  const zoneBoard = db.prepare('SELECT board_id FROM zones WHERE id = ?');
  const agentBoard = db.prepare('SELECT board_id FROM agents WHERE session_id = ?');
  return ({ boardId, zoneId, agentId }) => {
    const ofZone = zoneId == null ? undefined : (zoneBoard.get(zoneId) as { board_id: string } | undefined)?.board_id;
    if (boardId != null) {
      const given = board.get(boardId) as { name: string; kind: string } | undefined;
      if (given === undefined) throwNoBoard(boardId);
      notFlowBoard(given);
      if (ofZone !== undefined && ofZone !== boardId) throw invalidParams(`zone ${zoneId} is on another board than ${boardId}`);
      return boardId;
    }
    if (ofZone !== undefined) return ofZone;
    const ofAgent = agentId == null ? undefined : (agentBoard.get(agentId) as { board_id: string } | undefined)?.board_id;
    return ofAgent ?? ((lastOpened.get() ?? first.get()) as { id: string }).id;
  };
}

/**
 * Fails for a tile on board `boardId` going into zone `zoneId` on another: a move within the board never takes it to
 * another, `boards.moveItems` does.
 */
export function sameBoardCheck(db: DatabaseSync): (what: string, boardId: string, zoneId: string | null) => void {
  const zoneBoard = db.prepare('SELECT board_id FROM zones WHERE id = ?');
  return (what, boardId, zoneId) => {
    if (zoneId === null) return;
    const row = zoneBoard.get(zoneId) as { board_id: string } | undefined;
    if (row !== undefined && row.board_id !== boardId) throw invalidParams(`zone ${zoneId} is on another board than ${what}: move it with boards.moveItems`);
  };
}

/** The folder a new agent on a board starts in when nothing else names one: its default repo and folder, or null. */
export function boardDefaultPath(db: DatabaseSync): (boardId: string) => string | null {
  const select = db.prepare('SELECT default_repo, default_folder FROM boards WHERE id = ?');
  return (boardId) => {
    const row = select.get(boardId) as { default_repo: string | null; default_folder: string | null } | undefined;
    if (row?.default_repo == null) return null;
    return row.default_folder === null ? row.default_repo : join(row.default_repo, row.default_folder);
  };
}

/** The boards (ADR 0030): the level above zones, each holding its own zones, agents, shells and items. */
export function createBoards(db: DatabaseSync, broadcast: (event: DaemonEvent) => void, effects: BoardEffects): Boards {
  const installId = (db.prepare('SELECT id FROM install').get() as { id: string }).id;
  const columns = 'b.*, p.muted';
  const joinPrefs = 'LEFT JOIN board_prefs p ON p.board_id = b.id AND p.viewer = ?';
  const selectAll = db.prepare(`SELECT ${columns} FROM boards b ${joinPrefs} ORDER BY b.position, b.rowid`);
  const selectOne = db.prepare(`SELECT ${columns} FROM boards b ${joinPrefs} WHERE b.id = ?`);
  const insert = db.prepare(
    `INSERT INTO boards (id, name, icon, color, default_repo, default_folder, position, created_at, owner, kind)
     VALUES (?, ?, ?, ?, ?, ?, (SELECT coalesce(max(position) + 1, 0) FROM boards), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?, ?)`,
  );
  const update = db.prepare('UPDATE boards SET name = ?, icon = ?, color = ?, default_repo = ?, default_folder = ? WHERE id = ?');
  const setPosition = db.prepare('UPDATE boards SET position = ? WHERE id = ?');
  const setPaused = db.prepare("UPDATE boards SET paused_at = CASE WHEN ? THEN coalesce(paused_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) END WHERE id = ?");
  const setOpened = db.prepare("UPDATE boards SET last_opened_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?");
  const upsertMuted = db.prepare(
    'INSERT INTO board_prefs (board_id, viewer, muted) VALUES (?, ?, ?) ON CONFLICT (board_id, viewer) DO UPDATE SET muted = excluded.muted',
  );
  const colorUse = db.prepare('SELECT color, count(*) AS n FROM boards GROUP BY color');
  const selectView = db.prepare('SELECT value FROM view_state WHERE key = ?');
  const upsertView = db.prepare('INSERT INTO view_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  const deleteView = db.prepare('DELETE FROM view_state WHERE key = ?');
  const tiles = db.prepare(
    `SELECT (SELECT count(*) FROM agents WHERE board_id = ?1) AS agents, (SELECT count(*) FROM shells WHERE board_id = ?1) AS shells,
       (SELECT count(*) FROM zones WHERE board_id = ?1) AS zones, (SELECT count(*) FROM board_items WHERE board_id = ?1) AS items`,
  );
  const zonesOn = db.prepare('SELECT id FROM zones WHERE board_id = ? ORDER BY rowid');
  const itemsOn = db.prepare('SELECT id FROM board_items WHERE board_id = ? ORDER BY rowid');
  const whiteboardsOn = db.prepare("SELECT id FROM board_items WHERE board_id = ? AND kind = 'whiteboard' ORDER BY rowid");
  const flowsOn = db.prepare('SELECT id FROM intake_flows WHERE board_id = ? ORDER BY rowid');
  // A huddle's chat before its helpers, and a shell tile before its tabs: each takes the others with it.
  const agentsOn = db.prepare('SELECT session_id AS id FROM agents WHERE board_id = ? ORDER BY (huddle IS NOT NULL AND huddle <> session_id), rowid');
  const shellsOn = db.prepare('SELECT id FROM shells WHERE board_id = ? ORDER BY owner_id IS NOT NULL, rowid');
  const agentOn = db.prepare('SELECT 1 FROM agents WHERE session_id = ? AND board_id = ?');
  const shellOn = db.prepare('SELECT 1 FROM shells WHERE id = ? AND board_id = ?');
  // What has a place of its own on the board, for a move of everything on it: what is in a zone goes with its zone,
  // a helper with its huddle's chat, a tab with its owner.
  const looseOn = {
    zones: zonesOn,
    agents: db.prepare('SELECT session_id AS id FROM agents WHERE board_id = ? AND zone_id IS NULL AND (huddle IS NULL OR huddle = session_id) ORDER BY rowid'),
    shells: db.prepare('SELECT id FROM shells WHERE board_id = ? AND zone_id IS NULL AND owner_id IS NULL ORDER BY rowid'),
    items: db.prepare('SELECT id FROM board_items WHERE board_id = ? AND zone_id IS NULL AND huddle IS NULL ORDER BY rowid'),
  };
  const remove = db.prepare('DELETE FROM boards WHERE id = ?');
  // A helper on the board whose huddle's chat is on another: a move of the board's chats leaves it behind.
  const strandedHelpers = db.prepare(
    'SELECT h.name, c.name AS chat FROM agents h JOIN agents c ON c.session_id = h.huddle WHERE h.board_id = ?1 AND h.huddle <> h.session_id AND c.board_id IS NOT ?1 ORDER BY h.rowid',
  );

  const toBoard = (row: BoardRow): Board => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    icon: row.icon,
    color: row.color,
    defaultRepo: row.default_repo,
    defaultFolder: row.default_folder,
    position: row.position,
    pausedAt: row.paused_at,
    createdAt: row.created_at,
    lastOpenedAt: row.last_opened_at,
    owner: row.owner,
    muted: row.muted === 1,
  });
  /** Boards an undoable delete has hidden, by their undo token: gone from every list until removed or put back. */
  const deleting = new Map<string, { id: string; timer: NodeJS.Timeout; wasShown: boolean; removing: boolean; had: Set<string> }>();
  const hidden = (id: string) => [...deleting.values()].some((each) => each.id === id);
  const list = () => (selectAll.all(installId) as unknown as BoardRow[]).map(toBoard).filter((board) => !hidden(board.id));
  /** The board `id`; one being deleted only with `hiddenToo`. */
  const find = (id: string, hiddenToo = false) => {
    const row = selectOne.get(installId, id) as BoardRow | undefined;
    return row === undefined || (!hiddenToo && hidden(row.id)) ? undefined : toBoard(row);
  };
  const get = (id: string) => find(id) ?? throwNoBoard(id);
  const changed = (id?: string) => {
    broadcast({ type: 'boards.changed', boards: list() });
    return id === undefined ? undefined : get(id);
  };
  const boardFor = boardPlacer(db);

  /** Runs `run` in a transaction that is always rolled back: what it would do, with nothing done. */
  const rolledBack = <T>(run: () => T): T => {
    db.exec('BEGIN');
    try {
      return run();
    } finally {
      db.exec('ROLLBACK');
    }
  };

  /** The recent moves `boards.undoMove` can put back, by their undo token, oldest first. */
  const undos = new Map<string, MoveRecord>();

  const moveItems = (to: string, asked: MovedRows, withCrew: boolean): { moved: MovedRows; record: MoveRecord; crew: string[] } => {
    const moved: MovedRows = { zones: [], agents: [], shells: [], items: [] };
    const record: MoveRecord = { rows: [], connectors: [], edges: [], edgeEvents: [] };
    const remember = (table: MovedTable, id: string) => {
      const { key } = MOVED_TABLES[table];
      const zone = table === 'zones' ? 'NULL' : 'zone_id';
      const was = db.prepare(`SELECT board_id, ${zone} AS zone_id, x, y FROM ${table} WHERE ${key} = ?`).get(id) as Omit<MovedRow, 'table' | 'id'> | undefined;
      if (was === undefined) throw invalidParams(`no ${MOVED_TABLES[table].label} ${id}`);
      if (was.board_id === to) throw invalidParams(`${MOVED_TABLES[table].label} ${id} is on ${get(to).name} already`);
      record.rows.push({ table, id, ...was });
    };
    const zoneOf = (table: MovedTable, id: string) => {
      remember(table, id);
      return record.rows.at(-1)!.zone_id;
    };
    // A tile moved without its zone leaves it, kept where it was on the board; one in a zone moving with it stays in it.
    const stays = (zoneId: string | null) => zoneId !== null && asked.zones.includes(zoneId);
    const leave = (leaveZone: boolean) =>
      leaveZone ? ', zone_id = NULL, x = x + coalesce((SELECT z.x FROM zones z WHERE z.id = zone_id), 0), y = y + coalesce((SELECT z.y FROM zones z WHERE z.id = zone_id), 0)' : '';
    const moveTabs = (kind: 'agent' | 'shell', ownerId: string) => {
      for (const tab of db.prepare('SELECT id FROM shells WHERE owner_kind = ? AND owner_id = ? ORDER BY rowid').all(kind, ownerId) as { id: string }[]) {
        remember('shells', tab.id);
        db.prepare('UPDATE shells SET board_id = ? WHERE id = ?').run(to, tab.id);
        moved.shells.push(tab.id);
      }
    };
    const moveShell = (id: string, leaveZone: boolean) => {
      db.prepare(`UPDATE shells SET board_id = ?${leave(leaveZone)} WHERE id = ?`).run(to, id);
      moved.shells.push(id);
      moveTabs('shell', id);
    };
    // An agent takes its tabs, and its huddle's helpers, which stay in its zone (or out of one with it).
    const moveAgent = (id: string, leaveZone: boolean) => {
      // A board's pause is its own: moved, an agent is no longer one it waits for or woke, and stays as it is.
      db.prepare(`UPDATE agents SET board_id = ?, board_pause = NULL${leave(leaveZone)} WHERE session_id = ?`).run(to, id);
      moved.agents.push(id);
      moveTabs('agent', id);
      for (const { session_id: helper } of db.prepare('SELECT session_id FROM agents WHERE huddle = ?1 AND session_id <> ?1 ORDER BY rowid').all(id) as { session_id: string }[]) {
        if (moved.agents.includes(helper)) continue;
        remember('agents', helper);
        db.prepare('UPDATE agents SET board_id = ?, board_pause = NULL, zone_id = (SELECT zone_id FROM agents WHERE session_id = ?) WHERE session_id = ?').run(to, id, helper);
        moved.agents.push(helper);
        moveTabs('agent', helper);
      }
    };
    for (const id of asked.zones) {
      remember('zones', id);
      db.prepare('UPDATE zones SET board_id = ? WHERE id = ?').run(to, id);
      moved.zones.push(id);
      // A helper goes where its chat goes, which takes it if the chat is in a zone moving too.
      for (const row of db.prepare('SELECT session_id FROM agents WHERE zone_id = ? AND (huddle IS NULL OR huddle = session_id) ORDER BY rowid').all(id) as { session_id: string }[]) {
        if (moved.agents.includes(row.session_id)) continue;
        remember('agents', row.session_id);
        moveAgent(row.session_id, false);
      }
      for (const row of db.prepare('SELECT id FROM shells WHERE zone_id = ? ORDER BY rowid').all(id) as { id: string }[]) {
        if (moved.shells.includes(row.id)) continue;
        remember('shells', row.id);
        moveShell(row.id, false);
      }
      for (const row of db.prepare('SELECT id FROM board_items WHERE zone_id = ? ORDER BY rowid').all(id) as { id: string }[]) {
        remember('board_items', row.id);
        db.prepare('UPDATE board_items SET board_id = ? WHERE id = ?').run(to, row.id);
        moved.items.push(row.id);
      }
    }
    const chatOf = (id: string) => (db.prepare('SELECT huddle FROM agents WHERE session_id = ?').get(id) as { huddle: string | null } | undefined)?.huddle ?? null;
    for (const id of asked.agents) {
      if (moved.agents.includes(id)) continue;
      const chat = chatOf(id);
      if (chat !== null && chat !== id) throw invalidParams(`agent ${id} is a helper in ${chat}'s huddle: it goes where its huddle goes`);
      moveAgent(id, !stays(zoneOf('agents', id)));
    }
    // A crew goes as far as it reaches: each moved agent's reviewers and the agents it started, then theirs, on a board
    // the move leaves and not finished: running, paused, or stopped by a restart until it is resumed. A helper goes with
    // its huddle, never on its own.
    const crewOf = db.prepare(
      `SELECT a.session_id FROM agents a JOIN sessions s ON s.id = a.session_id
       WHERE (a.review_of IN (SELECT value FROM json_each(?1)) OR a.spawned_by IN (SELECT value FROM json_each(?1)))
         AND (a.huddle IS NULL OR a.huddle = a.session_id) AND a.session_id NOT IN (SELECT value FROM json_each(?1))
         AND a.board_id IN (SELECT value FROM json_each(?2))
         AND (s.ended_at IS NULL OR a.hibernated_at IS NOT NULL OR s.stopped_by_restart = 1)
       ORDER BY a.rowid`,
    );
    const left = JSON.stringify([...new Set(record.rows.map((row) => row.board_id))]);
    for (let found = withCrew; found; ) {
      const next = crewOf.all(JSON.stringify(moved.agents), left) as { session_id: string }[];
      for (const { session_id: id } of next) moveAgent(id, !stays(zoneOf('agents', id)));
      found = next.length > 0;
    }
    // A tab goes with its owner, so its owner's tiles go first and a tab asked for without its owner is refused.
    const ownerOf = (id: string) => (db.prepare('SELECT owner_id FROM shells WHERE id = ?').get(id) as { owner_id: string | null } | undefined)?.owner_id ?? null;
    const [tabs, shellTiles] = [asked.shells.filter((id) => ownerOf(id) !== null), asked.shells.filter((id) => ownerOf(id) === null)];
    for (const id of shellTiles) if (!moved.shells.includes(id)) moveShell(id, !stays(zoneOf('shells', id)));
    for (const id of tabs) {
      if (!moved.shells.includes(id)) throw invalidParams(`shell ${id} is a tab of ${ownerOf(id)}: it goes where its owner goes`);
    }
    for (const id of asked.items) {
      if (moved.items.includes(id)) continue;
      const zoneId = zoneOf('board_items', id);
      const { huddle } = db.prepare('SELECT huddle FROM board_items WHERE id = ?').get(id) as { huddle: string | null };
      if (huddle !== null) throw invalidParams(`item ${id} is on a huddle's board: it goes where its huddle goes`);
      db.prepare(`UPDATE board_items SET board_id = ?${leave(!stays(zoneId))} WHERE id = ?`).run(to, id);
      moved.items.push(id);
    }
    const inAskedZone = new Set(record.rows.filter((row) => row.table === 'agents' && row.zone_id !== null && asked.zones.includes(row.zone_id)).map((row) => row.id));
    const crew = moved.agents.filter((id) => !asked.agents.includes(id) && !inAskedZone.has(id));
    return { moved, record, crew };
  };

  /**
   * Places what moved on board `to` clear of what was there (`placeMoved`): the zones together, a loose tile in its
   * repo's zone, the rest together.
   */
  const place = (to: string, moved: MovedRows) => {
    const listed = (column: string) => `${column} IN (SELECT value FROM json_each(?))`;
    const ids = (list: string[]) => JSON.stringify(list);
    type Placed = { id: string; zone_id: string | null; x: number | null; y: number | null; width: number; height: number; path: string | null };
    const tile = `${AGENT_TILE_SIZE.width} AS width, ${AGENT_TILE_SIZE.height} AS height`;
    const rows = (sql: string, args: SQLInputValue[]) => db.prepare(`${sql} ORDER BY rowid`).all(...args) as unknown as Placed[];
    // A helper sits in its huddle and a tab in its owner: neither has a place of its own on the board. An agent works in
    // its worktree when that is in its repo (a folder of it), else in the repo, as a worktree of its own is a copy of all.
    const agentPath = "CASE WHEN worktree = repo_root OR substr(worktree, 1, length(repo_root) + 1) = repo_root || '/' THEN worktree ELSE repo_root END";
    const agentsWhere = (where: string, ...args: SQLInputValue[]) =>
      rows(`SELECT 'agent:' || session_id AS id, zone_id, x, y, ${tile}, ${agentPath} AS path FROM agents WHERE (huddle IS NULL OR huddle = session_id) AND ${where}`, args);
    const shellsWhere = (where: string, ...args: SQLInputValue[]) => rows(`SELECT 'shell:' || id AS id, zone_id, x, y, ${tile}, cwd AS path FROM shells WHERE owner_id IS NULL AND ${where}`, args);
    const itemsWhere = (where: string, ...args: SQLInputValue[]) => rows(`SELECT 'item:' || id AS id, zone_id, x, y, width, height, NULL AS path FROM board_items WHERE ${where}`, args);
    const staying = [
      ...agentsWhere(`board_id = ? AND NOT ${listed('session_id')}`, to, ids(moved.agents)),
      ...shellsWhere(`board_id = ? AND NOT ${listed('id')}`, to, ids(moved.shells)),
      ...itemsWhere(`board_id = ? AND NOT ${listed('id')}`, to, ids(moved.items)),
    ];
    const rectOf = (row: Placed, index: number, zone?: { width: number; spacing: ArrangeSpacing }) => ({
      ...(row.x === null || row.y === null ? (zone === undefined ? { x: 0, y: 0 } : tileSlot(index, zone.width, zoneGrid(zone.spacing))) : { x: row.x, y: row.y }),
      width: row.width,
      height: row.height,
    });
    type ZoneRow = { id: string; x: number; y: number; width: number; height: number; repo_root: string | null; folder: string; spacing: ArrangeSpacing };
    const zoneRows = (where: string, ...args: SQLInputValue[]) =>
      db.prepare(`SELECT id, x, y, width, height, repo_root, coalesce(folder, '') AS folder, spacing FROM zones WHERE ${where} ORDER BY rowid`).all(...args) as unknown as ZoneRow[];
    const zones: TargetZone[] = zoneRows(`board_id = ? AND NOT ${listed('id')}`, to, ids(moved.zones)).map((zone) => {
      const inZone = staying.filter((row) => row.zone_id === zone.id);
      const tiles = inZone.filter((row) => !row.id.startsWith('item:'));
      return {
        id: zone.id,
        x: zone.x,
        y: zone.y,
        width: zone.width,
        height: zone.height,
        repoRoot: zone.repo_root,
        folder: zone.folder,
        spacing: zone.spacing,
        tiles: tiles.map((row, index) => rectOf(row, index, zone)),
        items: inZone.filter((row) => row.id.startsWith('item:')).map((row, index) => rectOf(row, index)),
      };
    });
    const movingLoose = [
      ...agentsWhere(`zone_id IS NULL AND ${listed('session_id')}`, ids(moved.agents)),
      ...shellsWhere(`zone_id IS NULL AND ${listed('id')}`, ids(moved.shells)),
      ...itemsWhere(`zone_id IS NULL AND ${listed('id')}`, ids(moved.items)),
    ];
    const placed = placeMoved({
      zones,
      loose: staying.filter((row) => row.zone_id === null).map((row, index) => rectOf(row, index)),
      movingZones: zoneRows(listed('id'), ids(moved.zones)),
      movingLoose: movingLoose.map((row, index) => ({ id: row.id, path: row.path, ...rectOf(row, index) })),
    });
    for (const id of moved.zones) db.prepare('UPDATE zones SET x = x + ?, y = y + ? WHERE id = ?').run(placed.zoneShift.x, placed.zoneShift.y, id);
    const tables = { agent: ['agents', 'session_id'], shell: ['shells', 'id'], item: ['board_items', 'id'] } as const;
    for (const [key, spot] of placed.loose) {
      const [table, column] = tables[key.slice(0, key.indexOf(':')) as keyof typeof tables];
      db.prepare(`UPDATE ${table} SET zone_id = ?, x = ?, y = ? WHERE ${column} = ?`).run(spot.zoneId, spot.x, spot.y, key.slice(key.indexOf(':') + 1));
    }
  };

  /**
   * Removes the connectors in `crossing`, keeping their rows and those of its flow edges (with each one's history) in
   * `record` to put back. The flow edges go once the move is kept (`effects.removeFlowEdge` tells every client).
   */
  const prune = (crossing: Crossings, record: MoveRecord) => {
    const rowsOf = (table: string, column: string, ids: string[]) =>
      db.prepare(`SELECT * FROM ${table} WHERE ${column} IN (SELECT value FROM json_each(?)) ORDER BY rowid`).all(JSON.stringify(ids)) as Record<string, SQLInputValue>[];
    record.connectors = rowsOf('connectors', 'id', crossing.connectors);
    record.edges = rowsOf('flow_edges', 'id', crossing.edges);
    record.edgeEvents = rowsOf('flow_edge_events', 'edge_id', crossing.edges);
    for (const id of crossing.connectors) db.prepare('DELETE FROM connectors WHERE id = ?').run(id);
  };

  /**
   * Puts back a move's rows, in the order they moved (a zone before its tiles), and then the lines it removed. A line
   * drawn since that would be left joining two boards is removed: its connector here, its flow edge (in `removed`) once
   * the undo is kept.
   */
  const undoMove = (record: MoveRecord): MovedRows => {
    const restored: MovedRows = { zones: [], agents: [], shells: [], items: [] };
    for (const board of new Set(record.rows.map((row) => row.board_id))) {
      if (find(board) === undefined) throw invalidParams(`board ${board} has been deleted: the move can't be put back`);
    }
    for (const row of record.rows) {
      const { key } = MOVED_TABLES[row.table];
      // A zone deleted since, or moved to another board, can't take its tile back: the tile goes loose on its board.
      const zoneId = row.zone_id !== null && db.prepare('SELECT 1 FROM zones WHERE id = ? AND board_id = ?').get(row.zone_id, row.board_id) !== undefined ? row.zone_id : null;
      const zone = row.table === 'zones' ? '' : ', zone_id = ?';
      const values = row.table === 'zones' ? [row.board_id, row.x, row.y, row.id] : [row.board_id, zoneId, row.x, row.y, row.id];
      if (db.prepare(`UPDATE ${row.table} SET board_id = ?${zone}, x = ?, y = ? WHERE ${key} = ?`).run(...values).changes > 0) {
        const kind = MOVED_TABLES[row.table].kind;
        if (!restored[kind].includes(row.id)) restored[kind].push(row.id);
      }
    }
    const insert = (table: string, row: Record<string, SQLInputValue>) => {
      const columns = Object.keys(row);
      return db.prepare(`INSERT OR IGNORE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...columns.map((column) => row[column]!)).changes > 0;
    };
    const exists = (type: string, id: string) => {
      const table = LINE_END_TABLES[type];
      return table === undefined || db.prepare(`SELECT 1 FROM ${table.table} WHERE ${table.key} = ?`).get(id) !== undefined;
    };
    // The lines the move removed aren't back yet, so a line crossing now was drawn since: the user's, never removed.
    const inTheWay = crossings(restored);
    if (inTheWay.connectors.length + inTheWay.edges.length > 0) {
      const named = [...inTheWay.connectors.map((id) => `connector ${id}`), ...inTheWay.edges.map((id) => `flow edge ${id}`)];
      throw new RpcMethodError(BOARDS_ERROR.crossesBoards, `a line drawn since the move would join two boards (${named.join(', ')}): remove it, then undo again`);
    }
    // A removed line whose end has gone, or moved to another board since, stays removed: it is never put back across.
    const lines = { connectors: [] as string[], edges: [] as string[] };
    for (const row of record.connectors) {
      const [fromType, fromId, toType, toId] = [row.from_type, row.from_id, row.to_type, row.to_id] as string[];
      if (exists(fromType!, fromId!) && exists(toType!, toId!) && !endsApart(fromType!, fromId!, toType!, toId!) && insert('connectors', row)) lines.connectors.push(row.id as string);
    }
    for (const row of record.edges) {
      const [from, to] = [row.from_session_id, row.to_session_id] as string[];
      if (exists('agent', from!) && exists('agent', to!) && !endsApart('agent', from!, 'agent', to!) && insert('flow_edges', row)) lines.edges.push(row.id as string);
    }
    for (const row of record.edgeEvents) if (lines.edges.includes(row.edge_id as string)) insert('flow_edge_events', row);
    effects.announceLines(lines);
    return restored;
  };

  /** How many of `rows` have a place of their own on the board: a huddle's helper and a tab go with another, uncounted. */
  const shown = (rows: MovedRows) => {
    const helpers = db.prepare('SELECT count(*) AS n FROM agents WHERE session_id IN (SELECT value FROM json_each(?)) AND huddle IS NOT NULL AND huddle <> session_id').get(JSON.stringify(rows.agents)) as { n: number };
    const tabs = db.prepare('SELECT count(*) AS n FROM shells WHERE id IN (SELECT value FROM json_each(?)) AND owner_id IS NOT NULL').get(JSON.stringify(rows.shells)) as { n: number };
    return rows.zones.length + rows.agents.length - helpers.n + rows.shells.length - tabs.n + rows.items.length;
  };

  /** Whether a line's two ends, as a connector names them, are on different boards. */
  const endsApart = (fromType: string, fromId: string, toType: string, toId: string) =>
    (db.prepare(`SELECT ${boardOfEnd('?1', '?2')} <> ${boardOfEnd('?3', '?4')} AS apart`).get(fromType, fromId, toType, toId) as { apart: number | null }).apart === 1;

  /**
   * The connectors and flow edges with an end in `moved` whose two ends are on different boards. A session started
   * outside the app is on no board of its own, so a line to one never crosses.
   */
  const crossings = (moved: MovedRows): Crossings => {
    const ends = JSON.stringify([
      ...moved.zones.map((id) => ['zone', id]),
      ...moved.agents.map((id) => ['agent', id]),
      ...moved.shells.map((id) => ['shell', id]),
      ...moved.items.map((id) => ['item', id]),
    ]);
    const connectors = db
      .prepare(
        `SELECT id FROM connectors c
         WHERE EXISTS (SELECT 1 FROM json_each(?1) m WHERE (m.value ->> 0 = c.from_type AND m.value ->> 1 = c.from_id) OR (m.value ->> 0 = c.to_type AND m.value ->> 1 = c.to_id))
           AND ${boardOfEnd('c.from_type', 'c.from_id')} <> ${boardOfEnd('c.to_type', 'c.to_id')}
         ORDER BY rowid`,
      )
      .all(ends) as { id: string }[];
    const edges = db
      .prepare(
        `SELECT e.id FROM flow_edges e JOIN agents f ON f.session_id = e.from_session_id JOIN agents t ON t.session_id = e.to_session_id
         WHERE (e.from_session_id IN (SELECT value FROM json_each(?1)) OR e.to_session_id IN (SELECT value FROM json_each(?1)))
           AND f.board_id <> t.board_id
         ORDER BY e.rowid`,
      )
      .all(JSON.stringify(moved.agents)) as { id: string }[];
    return { connectors: connectors.map((row) => row.id), edges: edges.map((row) => row.id) };
  };

  /** The board the app shows (`lastBoard`), as its id. */
  const shownBoard = () => {
    const last = selectView.get(LAST_BOARD) as { value: string } | undefined;
    return last === undefined ? undefined : (JSON.parse(last.value) as unknown);
  };
  /** The one of `boards` the app shows: the one last opened, else the first. */
  const shownOf = (boards: readonly Board[]): Board | undefined => {
    const last = shownBoard();
    return boards.find((board) => board.id === last) ?? boards[0];
  };
  /** Shows `next` (by default the board used last) in place of `id` if `id` is the one shown: the board shown then, else null. */
  const showNextIfShown = (id: string, next = lastUsedBoard(list(), id)!.id): string | null => {
    if (shownBoard() !== id) return null;
    upsertView.run(LAST_BOARD, JSON.stringify(next));
    return next;
  };
  /** `board`, if it holds zones, agents, shells and items; a flow board holds only flows. */
  const boardOfZones = (board: Board): Board => {
    notFlowBoard(board);
    return board;
  };
  /**
   * Refuses while agents or shells are on the board, but for ones the user deleted (`held`) until they are removed, and
   * (`all`) zones or items, which should have gone by then.
   */
  const checkEmpty = (board: Board, all: boolean) => {
    const on = tiles.get(board.id) as { agents: number; shells: number; zones: number; items: number };
    const held = all ? { agents: 0, shells: 0 } : effects.held(board.id);
    const left = [plural(on.agents - held.agents, 'agent'), plural(on.shells - held.shells, 'shell'), ...(all ? [plural(on.zones, 'zone'), plural(on.items, 'item')] : [])];
    const named = left.filter((each) => each !== null);
    if (named.length > 0) throw new RpcMethodError(BOARDS_ERROR.notEmpty, `${board.name} still has ${named.join(', ')}: move them or close them first`);
  };
  /** Its zones, items and flows, as `zone:<id>`, `item:<id>` and `flow:<id>`: what an undoable delete will remove, as it was when hidden. */
  const whatIsOn = (id: string) =>
    new Set([
      ...(zonesOn.all(id) as { id: string }[]).map((row) => `zone:${row.id}`),
      ...(itemsOn.all(id) as { id: string }[]).map((row) => `item:${row.id}`),
      ...(flowsOn.all(id) as { id: string }[]).map((row) => `flow:${row.id}`),
    ]);
  /**
   * Removes the board with its zones, items and flows, as their own removals do: the board shown next (`next`, else the
   * one used last) if it was shown, else null. Nothing is removed while an agent or shell is on it, or (with `had`) a
   * zone, item or flow not in `had`, which landed on it since.
   */
  const removeBoard = async (board: Board, { had, next }: { had?: Set<string>; next?: string } = {}): Promise<string | null> => {
    checkEmpty(board, false);
    const landed = had === undefined ? [] : [...whatIsOn(board.id)].filter((each) => !had.has(each));
    if (landed.length > 0) throw new RpcMethodError(BOARDS_ERROR.notEmpty, `${landed.join(', ')} landed on ${board.name} since it was deleted`);
    // Only now that the board is sure to go. One whose removal is refused is back on it, and keeps it.
    await effects.removeHeld(board.id);
    checkEmpty(board, false);
    for (const { id } of zonesOn.all(board.id) as { id: string }[]) await effects.removeZone(id);
    for (const { id } of itemsOn.all(board.id) as { id: string }[]) await effects.removeItem(id);
    if (board.kind === 'flow') await effects.removeFlows(board.id);
    // Checked again with the delete in one step: something may have landed on the board while its zones went.
    return transaction(db, () => {
      checkEmpty(board, true);
      remove.run(board.id);
      deleteView.run(`camera:${board.id}`);
      return showNextIfShown(board.id, next);
    });
  };
  /**
   * Moves everything with a place of its own on board `from` to `to`. Its undo is dropped: the board it would put things
   * back on is going. A line from it to a third board is removed, as Move to board does when told to: one end would be
   * left on a board that is gone. A helper whose huddle is on another board can't go without it, so it is refused first.
   */
  const moveEverything = (from: Board, to: string) => {
    const stranded = strandedHelpers.all(from.id) as { name: string; chat: string }[];
    if (stranded.length > 0) {
      const named = stranded.map((row) => `${row.name} (a helper in ${row.chat}'s huddle)`).join(', ');
      throw new RpcMethodError(BOARDS_ERROR.notEmpty, `${named} can only move with its huddle, which is on another board: close it, or move its huddle here, first`);
    }
    const ids = (kind: keyof typeof looseOn) => (looseOn[kind].all(from.id) as { id: string }[]).map((row) => row.id);
    const asked = { zones: ids('zones'), agents: ids('agents'), shells: ids('shells'), items: ids('items') };
    if (Object.values(asked).every((each) => each.length === 0)) return;
    moveForGood({ to, ...asked, prune: true });
  };
  /** A move off a board that is going, so with no undo. */
  const moveForGood = (params: { to: string; prune: true } & Partial<MovedRows>) => {
    const { undo } = moveToBoard(params);
    if (undo !== null) undos.delete(undo);
  };
  /** Closes every agent and shell on the board, as the user's own close keeping the worktree does, one at a time. */
  const closeEverything = async (id: string) => {
    // One may already have gone with another: a helper with its chat, a tab with its owner.
    for (const { id: agent } of agentsOn.all(id) as { id: string }[]) if (agentOn.get(agent, id) !== undefined) await effects.closeAgent(agent);
    for (const { id: shell } of shellsOn.all(id) as { id: string }[]) if (shellOn.get(shell, id) !== undefined) await effects.closeShell(shell);
  };
  /**
   * Closes everything on `board`, which is about to go. A whiteboard that was only a closed huddle's tab lands on the
   * board as its huddle goes, and is moved on to the board used last, as nothing on one is lost with its huddle.
   */
  const closeKeepingWhiteboards = async (board: Board) => {
    const whiteboards = () => (whiteboardsOn.all(board.id) as { id: string }[]).map((row) => row.id);
    const own = new Set(whiteboards());
    await effects.removeHeld(board.id);
    await closeEverything(board.id);
    await effects.whiteboardsSettled();
    const items = whiteboards().filter((id) => !own.has(id));
    if (items.length === 0) return;
    const to = lastUsedBoard(list().filter((each) => each.kind === 'board'), board.id)!.id;
    moveForGood({ to, items, prune: true });
  };
  /** An undoable delete: the board hidden now, and removed once its undo has run out. */
  const hide = (board: Board): DeleteBoardResult => {
    const undo = `del_${randomBytes(9).toString('base64url')}`;
    const timer = setTimeout(() => void finishDelete(undo), BOARD_DELETE_UNDO_MS);
    timer.unref();
    deleting.set(undo, { id: board.id, timer, wasShown: shownBoard() === board.id, removing: false, had: whatIsOn(board.id) });
    const opened = showNextIfShown(board.id);
    changed();
    return { undo, opened };
  };
  /**
   * Removes a board an undoable delete hid. One that something landed on meanwhile is kept whole, and shows again; the
   * board shown stays as it is.
   */
  const finishDelete = async (undo: string) => {
    const entry = deleting.get(undo);
    if (entry === undefined || entry.removing) return;
    entry.removing = true;
    clearTimeout(entry.timer);
    const board = find(entry.id, true);
    try {
      if (board !== undefined) await removeBoard(board, { had: entry.had });
    } catch (error) {
      effects.log(`kept board ${board!.name} rather than delete it: ${(error as Error).message}`);
    } finally {
      deleting.delete(undo);
      changed();
    }
  };

  /** `boards.moveItems`, which a delete that moves everything on the board calls too. */
  const moveToBoard = (params: unknown): MoveToBoardResult => {
    const fields = paramsObject(params);
    // A new board is made in the move, so a dry run or a refused move leaves none behind.
    const newName = fields.newBoard === undefined ? undefined : nameParam({ name: fields.newBoard });
    if ((newName === undefined) === (fields.to === undefined)) throw invalidParams('give the board to move to, to or newBoard, one of them');
    const target = () => {
      if (newName === undefined) return boardOfZones(get(stringParam(fields, 'to'))).id;
      const id = newBoardId();
      insert.run(id, newName, null, leastUsedColor(colorUse.all()), null, null, installId, 'board');
      return id;
    };
    const asked: MovedRows = { zones: idsParam(fields, 'zones'), agents: idsParam(fields, 'agents'), shells: idsParam(fields, 'shells'), items: idsParam(fields, 'items') };
    const [withCrew, pruning, dryRun] = (['crew', 'prune', 'dryRun'] as const).map((name) => optionalBooleanParam(fields, name) === true);
    const expected = expectParam(fields);
    if (dryRun) {
      return rolledBack(() => {
        const to = target();
        const { moved, crew } = moveItems(to, asked, withCrew!);
        return { to: get(to), moved: shown(moved), crew, pruned: crossings(moved), undo: null };
      });
    }
    const { to, moved, crew, crossing, undo } = transaction(db, () => {
      const to = target();
      const done = moveItems(to, asked, withCrew!);
      place(to, done.moved);
      const across = crossings(done.moved);
      if (expected !== undefined && !(sameIds(expected.crew, done.crew) && sameIds(expected.pruned.connectors, across.connectors) && sameIds(expected.pruned.edges, across.edges))) {
        throw new RpcMethodError(BOARDS_ERROR.changed, 'the board changed since you were asked: the move would take or remove other than it said, so nothing moved');
      }
      if (across.connectors.length + across.edges.length > 0) {
        if (!pruning) {
          const named = [...across.connectors.map((id) => `connector ${id}`), ...across.edges.map((id) => `flow edge ${id}`)];
          throw new RpcMethodError(BOARDS_ERROR.crossesBoards, `the move would leave ${named.join(', ')} joining two boards: move both ends together`);
        }
        prune(across, done.record);
      }
      const token = `mv_${randomBytes(9).toString('base64url')}`;
      undos.set(token, done.record);
      for (const old of [...undos.keys()].slice(0, Math.max(0, undos.size - MAX_UNDOS))) undos.delete(old);
      return { ...done, to, crossing: across, undo: token };
    });
    if (newName !== undefined) changed();
    for (const id of crossing.connectors) broadcast({ type: 'connector.removed', id });
    // The move is kept by now: an edge that will not go is logged, so the caller still gets its undo.
    for (const id of crossing.edges) {
      try {
        effects.removeFlowEdge(id);
      } catch (error) {
        effects.log(`could not remove flow edge ${id} after a move to another board: ${(error as Error).message}`);
      }
    }
    effects.announce(moved);
    return { to: get(to), moved: shown(moved), crew, pruned: crossing, undo };
  };

  return {
    installId,
    list,
    get,
    hidden,
    shown: () => shownOf(list()),
    boardFor,
    close: async () => {
      await Promise.all([...deleting.keys()].map(finishDelete));
    },
    handlers: () => ({
      'boards.list': () => list(),
      'boards.summary': (): BoardSummary[] => {
        const boards = list();
        const open = shownOf(boards);
        return boards.map((board) => ({ id: board.id, name: board.name, kind: board.kind, muted: board.muted, paused: board.pausedAt !== null, open: board === open }));
      },
      'boards.create': (params) => {
        const fields = paramsObject(params);
        const look = iconAndColour(fields, { color: leastUsedColor(colorUse.all()), icon: null });
        const where = defaultPlace(fields, { repo: null, folder: null });
        const kind = fields.kind === undefined ? 'board' : fields.kind;
        if (!BOARD_KINDS.includes(kind as BoardKind)) throw invalidParams(`kind must be one of ${BOARD_KINDS.join(', ')}`);
        const id = newBoardId();
        insert.run(id, nameParam(fields), look.icon, look.color, where.repo, where.folder, installId, kind as BoardKind);
        return changed(id)!;
      },
      'boards.update': (params) => {
        const fields = paramsObject(params);
        const board = get(stringParam(fields, 'id'));
        const name = fields.name === undefined ? board.name : nameParam(fields);
        const look = iconAndColour(fields, board);
        const where = defaultPlace(fields, { repo: board.defaultRepo, folder: board.defaultFolder });
        update.run(name, look.icon, look.color, where.repo, where.folder, board.id);
        return changed(board.id)!;
      },
      'boards.reorder': (params) => {
        const ids = paramsObject(params).ids;
        const known = list().map((board) => board.id);
        if (!Array.isArray(ids) || ids.length !== known.length || new Set(ids).size !== ids.length || !ids.every((id) => known.includes(id as string))) {
          throw invalidParams('ids must name every board once');
        }
        transaction(db, () => ids.forEach((id, position) => setPosition.run(position, id as string)));
        changed();
        return list();
      },
      'boards.setMuted': (params) => {
        const fields = paramsObject(params);
        const board = get(stringParam(fields, 'id'));
        upsertMuted.run(board.id, installId, requiredBoolean(fields, 'muted') ? 1 : 0);
        return changed(board.id)!;
      },
      'boards.setPaused': (params) => {
        const fields = paramsObject(params);
        const board = get(stringParam(fields, 'id'));
        const paused = requiredBoolean(fields, 'paused');
        // A board's pause is its agents', and a flow board has none: its flows keep taking items whatever it shows.
        if (board.kind === 'flow') throw invalidParams(`${board.name} is a flow board, which has no pause: pause its flows one by one`);
        setPaused.run(paused ? 1 : 0, board.id);
        // Pausing a paused board, or resuming a running one, asks nothing more of its agents.
        if (paused !== (board.pausedAt !== null)) effects.pauseChanged(board.id, paused);
        return changed(board.id)!;
      },
      'boards.pausePreview': (params) => effects.pausePreview(get(stringParam(paramsObject(params), 'id')).id),
      'boards.open': (params) => {
        const board = get(stringParam(paramsObject(params), 'id'));
        setOpened.run(board.id);
        upsertView.run(LAST_BOARD, JSON.stringify(board.id));
        return changed(board.id)!;
      },
      'boards.delete': async (params): Promise<DeleteBoardResult> => {
        const fields = paramsObject(params);
        const board = get(stringParam(fields, 'id'));
        const moveTo = optionalStringParam(fields, 'move');
        const closing = optionalBooleanParam(fields, 'close') === true;
        const undoable = optionalBooleanParam(fields, 'undoable') === true;
        if (moveTo !== undefined && closing) throw invalidParams('give move or close, not both');
        if (undoable && (moveTo !== undefined || closing)) throw invalidParams('only a delete that moves and closes nothing can be undone');
        if (board.kind === 'flow' && (moveTo !== undefined || closing)) throw invalidParams(`${board.name} is a flow board: its flows can't move, and it has nothing to close; delete it to delete them`);
        // A flow board is no board to be on: one board of zones always stays.
        if (board.kind === 'board' && !list().some((each) => each.kind === 'board' && each.id !== board.id)) {
          throw new RpcMethodError(BOARDS_ERROR.lastBoard, `${board.name} is the only board: there is always one to be on`);
        }
        if (moveTo === board.id) throw invalidParams(`what is on ${board.name} can't move to ${board.name}`);
        const target = moveTo === undefined ? undefined : boardOfZones(get(moveTo)).id;
        if (target !== undefined) moveEverything(board, target);
        else if (closing) await closeKeepingWhiteboards(board);
        else checkEmpty(board, false);
        if (undoable) return hide(board);
        // Moved, the shown board's things are on the target: the app follows them there.
        const opened = await removeBoard(board, { next: target });
        changed();
        return { undo: null, opened };
      },
      'boards.undoDelete': (params) => {
        const undo = stringParam(paramsObject(params), 'undo');
        const entry = deleting.get(undo);
        if (entry === undefined || entry.removing) throw invalidParams('that board is gone: too late to put it back');
        clearTimeout(entry.timer);
        deleting.delete(undo);
        if (entry.wasShown) upsertView.run(LAST_BOARD, JSON.stringify(entry.id));
        return changed(entry.id)!;
      },
      'boards.moveItems': (params) => moveToBoard(params),
      'boards.undoMove': (params) => {
        const token = stringParam(paramsObject(params), 'undo');
        const record = undos.get(token);
        if (record === undefined) throw new RpcMethodError(BOARDS_ERROR.undoGone, 'that move is too old to put back, or already was');
        const restored = transaction(db, () => undoMove(record));
        undos.delete(token);
        effects.announce(restored);
        return { restored: shown(restored) };
      },
    }),
  };
}

/**
 * SQL for the board a line's end is on, from SQL for its type and id: null for a session started outside the app, which
 * is on no board of its own, so a line to one never joins two boards.
 */
function boardOfEnd(type: string, id: string): string {
  return `CASE ${type} WHEN 'agent' THEN (SELECT board_id FROM agents WHERE session_id = ${id})
      WHEN 'shell' THEN (SELECT board_id FROM shells WHERE id = ${id})
      WHEN 'zone' THEN (SELECT board_id FROM zones WHERE id = ${id})
      WHEN 'item' THEN (SELECT coalesce(i.board_id, (SELECT board_id FROM agents WHERE session_id = i.huddle)) FROM board_items i WHERE i.id = ${id}) END`;
}

/** `n` of `what`, or null for none. */
function plural(n: number, what: string): string | null {
  return n === 0 ? null : `${n} ${what}${n === 1 ? '' : 's'}`;
}

function throwNoBoard(id: string): never {
  throw invalidParams(`no board ${id}`);
}

function nameParam(fields: Record<string, unknown>): string {
  const name = stringParam(fields, 'name').trim();
  if (name === '' || name.length > MAX_BOARD_NAME) throw invalidParams(`name must be 1 to ${MAX_BOARD_NAME} characters`);
  return name;
}

function requiredBoolean(fields: Record<string, unknown>, name: string): boolean {
  const value = optionalBooleanParam(fields, name);
  if (value === undefined) throw invalidParams(`${name} must be a boolean`);
  return value;
}

/** A board's icon and colour from params, each kept as `current` when not given. */
function iconAndColour(fields: Record<string, unknown>, current: { icon: string | null; color: string }): { icon: string | null; color: string } {
  const icon = fields.icon === undefined ? current.icon : fields.icon === null ? null : stringParam(fields, 'icon').trim() || null;
  if (icon !== null && [...icon].length > MAX_BOARD_ICON) throw invalidParams('icon must be an emoji or a letter');
  const color = fields.color === undefined ? current.color : colorParam(fields);
  return { icon, color };
}

/** A board's default repo and folder from params, each kept when not given; no repo has no folder. */
function defaultPlace(fields: Record<string, unknown>, current: { repo: string | null; folder: string | null }): { repo: string | null; folder: string | null } {
  const repo = fields.defaultRepo === undefined ? current.repo : fields.defaultRepo === null ? null : absolutePathParam(fields, 'defaultRepo');
  const folder = fields.defaultFolder === undefined ? current.folder : fields.defaultFolder === null ? null : (optionalStringParam(fields, 'defaultFolder') ?? null);
  if (folder !== null && (isAbsolute(folder) || folder.split('/').includes('..'))) throw invalidParams(`defaultFolder must be inside the repo, got ${folder}`);
  return repo === null ? { repo: null, folder: null } : { repo, folder: folder === '' ? null : folder };
}

/** `expect`: the crew and pruned lines a dry run said, if given. */
function expectParam(fields: Record<string, unknown>): { crew: string[]; pruned: { connectors: string[]; edges: string[] } } | undefined {
  const value = fields['expect'];
  if (value === undefined) return undefined;
  const bad = () => invalidParams('expect must be { crew, pruned: { connectors, edges } }, as a dry run gave them');
  if (typeof value !== 'object' || value === null) throw bad();
  const { crew, pruned } = value as Record<string, unknown>;
  if (typeof pruned !== 'object' || pruned === null) throw bad();
  const { connectors, edges } = pruned as Record<string, unknown>;
  const ids = (list: unknown) => {
    if (!Array.isArray(list) || !list.every((id) => typeof id === 'string')) throw bad();
    return list as string[];
  };
  return { crew: ids(crew), pruned: { connectors: ids(connectors), edges: ids(edges) } };
}

/** Whether `a` and `b` hold the same ids, in any order. */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  const set = new Set(a);
  return set.size === new Set(b).size && b.every((id) => set.has(id));
}

function idsParam(fields: Record<string, unknown>, name: string): string[] {
  const value = fields[name];
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((id) => typeof id === 'string')) throw invalidParams(`${name} must be a list of ids`);
  return [...new Set(value as string[])];
}
