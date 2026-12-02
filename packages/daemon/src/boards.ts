import { randomBytes } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { invalidParams, optionalBooleanParam, optionalStringParam, paramsObject, stringParam } from './params.ts';
import { BOARDS_ERROR, ZONE_COLORS, type Board, type BoardSummary, type DaemonEvent, type DaemonMethods } from './protocol.ts';
import { RpcMethodError, type RpcHandlers } from './rpc.ts';

/** Longest board name, in characters. */
const MAX_BOARD_NAME = 80;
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
  /** Removes a zone as `zone.remove` does, its own clean-up included. */
  removeZone(id: string): unknown;
  /** Deletes an item as `item.delete` does, its connectors included. */
  removeItem(id: string): unknown;
  /** Sends each moved row's update. */
  announce(moved: MovedRows): void;
}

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
  /**
   * The board a new row goes on: the one given, else its zone's, else its agent's, else the board last opened, else the
   * first. A board given that isn't its zone's is refused.
   */
  boardFor(place: NewRowPlace): string;
  handlers<Context>(): RpcHandlers<BoardsMethods, Context>;
}

interface BoardRow {
  id: string;
  name: string;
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

/**
 * The board a new zone, agent, shell or item goes on: the one given, else its zone's, else its agent's, else the board
 * last opened, else the first. A board given that isn't there, or isn't its zone's, is refused.
 */
export function boardPlacer(db: DatabaseSync): (place: NewRowPlace) => string {
  const board = db.prepare('SELECT id FROM boards WHERE id = ?');
  const first = db.prepare('SELECT id FROM boards ORDER BY position, rowid LIMIT 1');
  const lastOpened = db.prepare("SELECT b.id FROM view_state v JOIN boards b ON b.id = v.value ->> '$' WHERE v.key = 'lastBoard'");
  const zoneBoard = db.prepare('SELECT board_id FROM zones WHERE id = ?');
  const agentBoard = db.prepare('SELECT board_id FROM agents WHERE session_id = ?');
  return ({ boardId, zoneId, agentId }) => {
    const ofZone = zoneId == null ? undefined : (zoneBoard.get(zoneId) as { board_id: string } | undefined)?.board_id;
    if (boardId != null) {
      if (board.get(boardId) === undefined) throwNoBoard(boardId);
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
    `INSERT INTO boards (id, name, icon, color, default_repo, default_folder, position, created_at, owner)
     VALUES (?, ?, ?, ?, ?, ?, (SELECT coalesce(max(position) + 1, 0) FROM boards), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?)`,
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
  const remove = db.prepare('DELETE FROM boards WHERE id = ?');

  const toBoard = (row: BoardRow): Board => ({
    id: row.id,
    name: row.name,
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
  const list = () => (selectAll.all(installId) as unknown as BoardRow[]).map(toBoard);
  const find = (id: string) => {
    const row = selectOne.get(installId, id) as BoardRow | undefined;
    return row === undefined ? undefined : toBoard(row);
  };
  const get = (id: string) => find(id) ?? throwNoBoard(id);
  const changed = (id?: string) => {
    broadcast({ type: 'boards.changed', boards: list() });
    return id === undefined ? undefined : get(id);
  };
  const leastUsedColor = () => {
    const uses = new Map((colorUse.all() as { color: string; n: number }[]).map((row) => [row.color, row.n]));
    return ZONE_COLORS.reduce((best, color) => ((uses.get(color) ?? 0) < (uses.get(best) ?? 0) ? color : best));
  };
  const boardFor = boardPlacer(db);

  const transaction = <T>(run: () => T): T => {
    db.exec('BEGIN');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  const moveItems = (to: string, asked: MovedRows): MovedRows => {
    const moved: MovedRows = { zones: [], agents: [], shells: [], items: [] };
    const zoneOf = (table: string, key: string, id: string) => {
      const row = db.prepare(`SELECT zone_id FROM ${table} WHERE ${key} = ?`).get(id) as { zone_id: string | null } | undefined;
      if (row === undefined) throw invalidParams(`no ${table === 'board_items' ? 'item' : table.slice(0, -1)} ${id}`);
      return row.zone_id;
    };
    // A tile moved without its zone leaves it, kept where it was on the board; one in a zone moving with it stays in it.
    const stays = (zoneId: string | null) => zoneId !== null && asked.zones.includes(zoneId);
    const leave = (leaveZone: boolean) =>
      leaveZone ? ', zone_id = NULL, x = x + coalesce((SELECT z.x FROM zones z WHERE z.id = zone_id), 0), y = y + coalesce((SELECT z.y FROM zones z WHERE z.id = zone_id), 0)' : '';
    const moveShell = (id: string, leaveZone: boolean) => {
      db.prepare(`UPDATE shells SET board_id = ?${leave(leaveZone)} WHERE id = ?`).run(to, id);
      moved.shells.push(id);
      for (const tab of db.prepare("SELECT id FROM shells WHERE owner_kind = 'shell' AND owner_id = ? ORDER BY rowid").all(id) as { id: string }[]) {
        db.prepare('UPDATE shells SET board_id = ? WHERE id = ?').run(to, tab.id);
        moved.shells.push(tab.id);
      }
    };
    const moveAgent = (id: string, leaveZone: boolean) => {
      db.prepare(`UPDATE agents SET board_id = ?${leave(leaveZone)} WHERE session_id = ?`).run(to, id);
      moved.agents.push(id);
      for (const tab of db.prepare("SELECT id FROM shells WHERE owner_kind = 'agent' AND owner_id = ? ORDER BY rowid").all(id) as { id: string }[]) {
        db.prepare('UPDATE shells SET board_id = ? WHERE id = ?').run(to, tab.id);
        moved.shells.push(tab.id);
      }
    };
    for (const id of asked.zones) {
      if (db.prepare('UPDATE zones SET board_id = ? WHERE id = ?').run(to, id).changes === 0) throw invalidParams(`no zone ${id}`);
      moved.zones.push(id);
      for (const row of db.prepare('SELECT session_id FROM agents WHERE zone_id = ? ORDER BY rowid').all(id) as { session_id: string }[]) {
        moveAgent(row.session_id, false);
      }
      for (const row of db.prepare('SELECT id FROM shells WHERE zone_id = ? ORDER BY rowid').all(id) as { id: string }[]) moveShell(row.id, false);
      for (const row of db.prepare('SELECT id FROM board_items WHERE zone_id = ? ORDER BY rowid').all(id) as { id: string }[]) {
        db.prepare('UPDATE board_items SET board_id = ? WHERE id = ?').run(to, row.id);
        moved.items.push(row.id);
      }
    }
    for (const id of asked.agents) if (!moved.agents.includes(id)) moveAgent(id, !stays(zoneOf('agents', 'session_id', id)));
    // A tab goes with its owner, so its owner's tiles go first and a tab asked for without its owner is refused.
    const ownerOf = (id: string) => (db.prepare('SELECT owner_id FROM shells WHERE id = ?').get(id) as { owner_id: string | null } | undefined)?.owner_id ?? null;
    const [tabs, shellTiles] = [asked.shells.filter((id) => ownerOf(id) !== null), asked.shells.filter((id) => ownerOf(id) === null)];
    for (const id of shellTiles) if (!moved.shells.includes(id)) moveShell(id, !stays(zoneOf('shells', 'id', id)));
    for (const id of tabs) {
      if (!moved.shells.includes(id)) throw invalidParams(`shell ${id} is a tab of ${ownerOf(id)}: it goes where its owner goes`);
    }
    for (const id of asked.items) {
      if (moved.items.includes(id)) continue;
      const zoneId = zoneOf('board_items', 'id', id);
      const { huddle } = db.prepare('SELECT huddle FROM board_items WHERE id = ?').get(id) as { huddle: string | null };
      if (huddle !== null) throw invalidParams(`item ${id} is on a huddle's board: it goes where its huddle goes`);
      db.prepare(`UPDATE board_items SET board_id = ?${leave(!stays(zoneId))} WHERE id = ?`).run(to, id);
      moved.items.push(id);
    }
    const crossing = crossings(moved);
    if (crossing.length > 0) {
      throw new RpcMethodError(BOARDS_ERROR.crossesBoards, `the move would leave ${crossing.join(', ')} joining two boards: move both ends together`);
    }
    return moved;
  };

  /**
   * The connectors and flow edges with an end in `moved` whose two ends are on different boards. A session started
   * outside the app is on no board of its own, so a line to one never crosses.
   */
  const crossings = (moved: MovedRows): string[] => {
    const end = (type: string, id: string) => `CASE ${type} WHEN 'agent' THEN (SELECT board_id FROM agents WHERE session_id = ${id})
      WHEN 'shell' THEN (SELECT board_id FROM shells WHERE id = ${id})
      WHEN 'zone' THEN (SELECT board_id FROM zones WHERE id = ${id})
      WHEN 'item' THEN (SELECT coalesce(i.board_id, (SELECT board_id FROM agents WHERE session_id = i.huddle)) FROM board_items i WHERE i.id = ${id}) END`;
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
           AND ${end('c.from_type', 'c.from_id')} <> ${end('c.to_type', 'c.to_id')}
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
    return [...connectors.map((row) => `connector ${row.id}`), ...edges.map((row) => `flow edge ${row.id}`)];
  };

  return {
    installId,
    list,
    get,
    boardFor,
    handlers: () => ({
      'boards.list': () => list(),
      'boards.summary': (): BoardSummary[] => {
        const boards = list();
        const last = selectView.get(LAST_BOARD) as { value: string } | undefined;
        const lastId = last === undefined ? undefined : (JSON.parse(last.value) as unknown);
        const open = boards.find((board) => board.id === lastId) ?? boards[0];
        return boards.map((board) => ({ id: board.id, name: board.name, muted: board.muted, paused: board.pausedAt !== null, open: board === open }));
      },
      'boards.create': (params) => {
        const fields = paramsObject(params);
        const look = boardLook(fields, { color: leastUsedColor(), icon: null });
        const where = defaultPlace(fields, { repo: null, folder: null });
        const id = newBoardId();
        insert.run(id, nameParam(fields), look.icon, look.color, where.repo, where.folder, installId);
        return changed(id)!;
      },
      'boards.update': (params) => {
        const fields = paramsObject(params);
        const board = get(stringParam(fields, 'id'));
        const name = fields.name === undefined ? board.name : nameParam(fields);
        const look = boardLook(fields, board);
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
        transaction(() => ids.forEach((id, position) => setPosition.run(position, id as string)));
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
        setPaused.run(requiredBoolean(fields, 'paused') ? 1 : 0, board.id);
        return changed(board.id)!;
      },
      'boards.open': (params) => {
        const board = get(stringParam(paramsObject(params), 'id'));
        setOpened.run(board.id);
        upsertView.run(LAST_BOARD, JSON.stringify(board.id));
        return changed(board.id)!;
      },
      'boards.delete': async (params) => {
        const board = get(stringParam(paramsObject(params), 'id'));
        if (list().length === 1) throw new RpcMethodError(BOARDS_ERROR.lastBoard, `${board.name} is the only board: there is always one to be on`);
        /** Refuses while agents or shells are on the board, and (`all`) zones or items, which should have gone by then. */
        const checkEmpty = (all: boolean) => {
          const on = tiles.get(board.id) as { agents: number; shells: number; zones: number; items: number };
          const left = [plural(on.agents, 'agent'), plural(on.shells, 'shell'), ...(all ? [plural(on.zones, 'zone'), plural(on.items, 'item')] : [])];
          const named = left.filter((each) => each !== null);
          if (named.length > 0) throw new RpcMethodError(BOARDS_ERROR.notEmpty, `${board.name} still has ${named.join(', ')}: move or delete them first`);
        };
        checkEmpty(false);
        for (const { id } of zonesOn.all(board.id) as { id: string }[]) await effects.removeZone(id);
        for (const { id } of itemsOn.all(board.id) as { id: string }[]) await effects.removeItem(id);
        // Checked again with the delete in one step: something may have landed on the board while its zones went.
        transaction(() => {
          checkEmpty(true);
          remove.run(board.id);
          deleteView.run(`camera:${board.id}`);
          const last = selectView.get(LAST_BOARD) as { value: string } | undefined;
          if (last !== undefined && JSON.parse(last.value) === board.id) upsertView.run(LAST_BOARD, JSON.stringify(list()[0]!.id));
        });
        changed();
        return null;
      },
      'boards.moveItems': (params) => {
        const fields = paramsObject(params);
        const to = get(stringParam(fields, 'to')).id;
        const asked: MovedRows = { zones: idsParam(fields, 'zones'), agents: idsParam(fields, 'agents'), shells: idsParam(fields, 'shells'), items: idsParam(fields, 'items') };
        const moved = transaction(() => moveItems(to, asked));
        effects.announce(moved);
        return { moved: moved.zones.length + moved.agents.length + moved.shells.length + moved.items.length };
      },
    }),
  };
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
function boardLook(fields: Record<string, unknown>, current: { icon: string | null; color: string }): { icon: string | null; color: string } {
  const icon = fields.icon === undefined ? current.icon : fields.icon === null ? null : stringParam(fields, 'icon').trim() || null;
  if (icon !== null && [...icon].length > 4) throw invalidParams('icon must be an emoji or a letter');
  const color = fields.color === undefined ? current.color : stringParam(fields, 'color').toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(color)) throw invalidParams(`color must be #rrggbb, got ${color}`);
  return { icon, color };
}

/** A board's default repo and folder from params, each kept when not given; no repo has no folder. */
function defaultPlace(fields: Record<string, unknown>, current: { repo: string | null; folder: string | null }): { repo: string | null; folder: string | null } {
  const repo = fields.defaultRepo === undefined ? current.repo : fields.defaultRepo === null ? null : stringParam(fields, 'defaultRepo');
  if (repo !== null && !isAbsolute(repo)) throw invalidParams(`defaultRepo must be absolute, got ${repo}`);
  const folder = fields.defaultFolder === undefined ? current.folder : fields.defaultFolder === null ? null : (optionalStringParam(fields, 'defaultFolder') ?? null);
  if (folder !== null && (isAbsolute(folder) || folder.split('/').includes('..'))) throw invalidParams(`defaultFolder must be inside the repo, got ${folder}`);
  return repo === null ? { repo: null, folder: null } : { repo, folder: folder === '' ? null : folder };
}

function idsParam(fields: Record<string, unknown>, name: string): string[] {
  const value = fields[name];
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((id) => typeof id === 'string')) throw invalidParams(`${name} must be a list of ids`);
  return [...new Set(value as string[])];
}
