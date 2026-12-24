import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { boardPlacer } from './boards.ts';
import { finiteNumberParam, invalidParams, optionalBooleanParam, optionalStringParam, paramsObject, stringParam } from './params.ts';
import { itemConnectors } from './connectors.ts';
import type { ImageStore } from './image-store.ts';
import { imagesOf, type ImageSweeper } from './image-sweeper.ts';
import { isObject } from './json.ts';
import { CronError, parseCron } from './cron.ts';
import {
  clockMode,
  type ClockData,
  BOARD_ITEM_KINDS,
  CLOCK_ACTIONS,
  CLOCK_RESULTS,
  isDay,
  COLOR_SLOTS,
  FILL_SLOTS,
  HARNESSES,
  isFreshAgent,
  IMAGE_EXTENSIONS,
  issueCardProblem,
  MAX_ITEM_DATA_BYTES,
  MAX_LINK_URL,
  MAX_STICKY_TEXT,
  MAX_SUGGESTED_ARROWS,
  MAX_SUGGESTED_SHAPES,
  MAX_SUGGESTIONS,
  isLineBudget,
  MAX_AGENT_NOTE_LINES,
  MAX_CLOCK_ONLY_IF,
  type ImageRef,
  type LinkData,
  MAX_TEXT_FONT_SIZE,
  MAX_TEXT_LENGTH,
  MIN_TEXT_FONT_SIZE,
  PLAN_FORMATS,
  normalisedAngle,
  SHAPE_SECTIONS,
  SHAPE_TYPES,
  TEXT_ALIGNS,
  TEXT_SIZES,
  type BoardItem,
  type BoardItemKind,
  type DaemonEvent,
  type DaemonMethods,
} from './protocol.ts';

import type { RpcHandlers, RpcMethodError } from './rpc.ts';
import { checkQueueData } from './queues.ts';
import { checkStepsData } from './steps.ts';
import { checkTodoData } from './todos.ts';
import { STAGE_BOARD_KIND, stageBoardDataProblem } from './stage-board.ts';
import { doneLineDataProblem } from './zone-clean-up.ts';
import { zoneIdParam } from './tile-position.ts';
import { isWebUrl } from './web-url.ts';

type ItemMethods = Pick<DaemonMethods, Extract<keyof DaemonMethods, `item.${string}` | `image.${string}`>>;

const CLIENT_ID = /^[A-Za-z0-9-]{1,64}$/;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** Whether `value` is a reference to a stored image. */
function isImageRef(value: unknown, extensions: readonly string[]): value is ImageRef {
  if (typeof value !== 'object' || value === null) return false;
  const { sha256, ext } = value as Record<string, unknown>;
  return typeof sha256 === 'string' && SHA256.test(sha256) && typeof ext === 'string' && extensions.includes(ext);
}

const IMAGE_ITEM_EXTENSIONS = IMAGE_EXTENSIONS.filter((ext) => ext !== 'ico');

const isOneOf = (options: readonly unknown[], value: unknown) => options.includes(value);

/** The longest udid or device name a simulator tile keeps. */
const MAX_SIMULATOR_FIELD = 200;

function checkText(owner: string, data: Record<string, unknown>, key: string): void {
  const text = data[key];
  if (typeof text !== 'string') throw invalidParams(`${owner}'s ${key} must be a string`);
  if (text.length > MAX_TEXT_LENGTH) throw invalidParams(`${owner}'s ${key} is over ${MAX_TEXT_LENGTH} characters`);
}

function checkColor(owner: string, data: Record<string, unknown>, key: string, allowNone = false): void {
  const value = data[key];
  if (allowNone && value === null) return;
  if (typeof value !== 'string' || !HEX_COLOR.test(value)) {
    throw invalidParams(`${owner}'s ${key} must be #rrggbb${allowNone ? ' or null' : ''}`);
  }
}

/** A colour's theme slot: one of `slots`, or null for its `#rrggbb` as it is. Missing in data saved before slots. */
function checkSlot(owner: string, data: Record<string, unknown>, key: string, slots: readonly string[]): void {
  if (data[key] !== undefined && data[key] !== null) checkOneOf(owner, data, key, slots);
}

function checkOneOf(owner: string, data: Record<string, unknown>, key: string, options: readonly unknown[]): void {
  if (!isOneOf(options, data[key])) throw invalidParams(`${owner}'s ${key} must be one of ${options.join(', ')}`);
}

function checkBoolean(owner: string, data: Record<string, unknown>, key: string): void {
  if (typeof data[key] !== 'boolean') throw invalidParams(`${owner}'s ${key} must be true or false`);
}

/**
 * Each kind's check of an item's whole `data`, as it would be stored: throws `invalidParams` saying what is wrong. A
 * new kind adds its own here. Keys a kind doesn't know are kept, within the size cap.
 */
const KIND_DATA: Record<BoardItemKind, (data: Record<string, unknown>) => void> = {
  whiteboard: (data) => {
    if (typeof data.whiteboardId !== 'string') throw invalidParams("a whiteboard's whiteboardId must be its id");
    if (Object.keys(data).length > 1) throw invalidParams("a whiteboard's object holds only its whiteboardId: what is on it is in the whiteboard");
  },
  sticky: (data) => {
    if (typeof data.text !== 'string') throw invalidParams("a sticky note's text must be a string");
    if (data.text.length > MAX_STICKY_TEXT) {
      throw invalidParams(`a sticky note's text is over ${MAX_STICKY_TEXT} characters`);
    }
    if (typeof data.color !== 'string' || !HEX_COLOR.test(data.color)) {
      throw invalidParams("a sticky note's color must be #rrggbb");
    }
  },
  'agent-note': (data) => {
    if (typeof data.text !== 'string') throw invalidParams("an agent note's text must be a string");
    if (data.text.length > MAX_STICKY_TEXT) throw invalidParams(`an agent note's text is over ${MAX_STICKY_TEXT} characters`);
    const agent = data.agent as Record<string, unknown> | undefined;
    const known =
      isObject(agent) &&
      typeof agent.sessionId === 'string' &&
      typeof agent.name === 'string' &&
      isOneOf(HARNESSES, agent.harness) &&
      (agent.role === null || typeof agent.role === 'string');
    if (!known) throw invalidParams("an agent note's agent must be { sessionId, name, harness, role }");
    if (typeof data.writtenAt !== 'string') throw invalidParams("an agent note's writtenAt must be a time");
    checkBoolean('an agent note', data, 'editedByUser');
    if (data.asked !== undefined) checkText('an agent note', data, 'asked');
    if (data.about !== undefined && typeof data.about !== 'string') throw invalidParams("an agent note's about must be a session id");
    if (data.suggestions !== undefined) {
      const ok =
        Array.isArray(data.suggestions) &&
        data.suggestions.length <= MAX_SUGGESTIONS &&
        data.suggestions.every(
          (each) =>
            isObject(each) &&
            typeof each.id === 'string' &&
            typeof each.title === 'string' &&
            Array.isArray(each.shapes) &&
            each.shapes.length <= MAX_SUGGESTED_SHAPES &&
            Array.isArray(each.arrows) &&
            each.arrows.length <= MAX_SUGGESTED_ARROWS,
        );
      if (!ok) throw invalidParams(`an agent note's suggestions must be at most ${MAX_SUGGESTIONS} of { id, title, shapes, arrows }`);
    }
    if (data.lines !== undefined && data.lines !== null && !isLineBudget(data.lines)) {
      throw invalidParams(`an agent note's lines must be a whole number from 1 to ${MAX_AGENT_NOTE_LINES}, or null`);
    }
  },
  document: (data) => {
    if (typeof data.documentId !== 'string') throw invalidParams("a document card's documentId must be a string");
    const agent = data.agent as Record<string, unknown> | undefined;
    if (!isObject(agent) || typeof agent.sessionId !== 'string' || typeof agent.name !== 'string' || !isOneOf(HARNESSES, agent.harness)) {
      throw invalidParams("a document card's agent must be { sessionId, name, harness, role }");
    }
    checkText('a document card', data, 'title');
    checkOneOf('a document card', data, 'format', PLAN_FORMATS);
    checkBoolean('a document card', data, 'collapsed');
  },
  steps: (data) => checkStepsData(data),
  queue: (data) => checkQueueData(data),
  todo: (data) => checkTodoData(data),
  simulator: (data) => {
    for (const key of ['udid', 'deviceName']) {
      const value = data[key];
      if (typeof value !== 'string' || value.length > MAX_SIMULATOR_FIELD) {
        throw invalidParams(`a simulator tile's ${key} must be a string of at most ${MAX_SIMULATOR_FIELD} characters`);
      }
    }
    if (data.byItself !== undefined && data.byItself !== null && typeof data.byItself !== 'boolean') throw invalidParams("a simulator tile's byItself must be true, false or null");
    for (const key of ['lastDriver', 'huddle']) {
      const agent = data[key];
      if (agent === undefined || agent === null) continue;
      if (!isObject(agent) || typeof agent.sessionId !== 'string' || typeof agent.name !== 'string') {
        throw invalidParams(`a simulator tile's ${key} must be an agent's sessionId and name, or null`);
      }
    }
  },
  stages: (data) => {
    const problem = stageBoardDataProblem(data);
    if (problem !== null) throw invalidParams(problem);
  },
  'done-line': (data) => {
    const problem = doneLineDataProblem(data);
    if (problem !== null) throw invalidParams(problem);
  },
  // The rest of a crew card's data is the board's own, written from its crew (`crew-cards.ts`).
  crew: (data) => {
    if (typeof data.crewId !== 'string') throw invalidParams("a crew card's crewId must be a string");
    checkBoolean('a crew card', data, 'tiles');
  },
  plan: (data) => {
    const agent = data.agent as Record<string, unknown> | undefined;
    if (!isObject(agent) || typeof agent.sessionId !== 'string' || typeof agent.name !== 'string' || !isOneOf(HARNESSES, agent.harness)) {
      throw invalidParams("a plan card's agent must be { sessionId, name, harness, role }");
    }
    checkText('a plan card', data, 'title');
  },
  image: (data) => {
    if (!isImageRef(data, IMAGE_ITEM_EXTENSIONS)) throw invalidParams("an image's data must be a stored image's sha256 and ext");
  },
  link: (data) => {
    const { url, title, domain, favicon, status } = data as Partial<Record<keyof LinkData, unknown>>;
    if (typeof url !== 'string' || url.length > MAX_LINK_URL || !isWebUrl(url)) {
      throw invalidParams(`a link card's url must be an https URL of at most ${MAX_LINK_URL} characters`);
    }
    for (const [name, value] of Object.entries({ title, domain })) {
      if (value !== undefined && typeof value !== 'string') throw invalidParams(`a link card's ${name} must be a string`);
    }
    if (favicon !== undefined && !isImageRef(favicon, IMAGE_EXTENSIONS)) {
      throw invalidParams("a link card's favicon must be a stored image's sha256 and ext");
    }
    if (status !== undefined) {
      const s = status as Record<string, unknown> | null;
      const ok =
        typeof s === 'object' && s !== null && (s.kind === 'issue' || s.kind === 'pr') && typeof s.id === 'string' && typeof s.state === 'string';
      if (!ok) throw invalidParams("a link card's status must be { kind, id, state }");
    }
},
  issue: (data) => {
    const problem = issueCardProblem(data);
    if (problem !== undefined) throw invalidParams(problem);
  },
  text: (data) => {
    const owner = 'a text item';
    checkText(owner, data, 'text');
    checkOneOf(owner, data, 'size', TEXT_SIZES);
    if (data.fontSize !== undefined && !(typeof data.fontSize === 'number' && data.fontSize >= MIN_TEXT_FONT_SIZE && data.fontSize <= MAX_TEXT_FONT_SIZE)) {
      throw invalidParams(`a text item's fontSize must be a number from ${MIN_TEXT_FONT_SIZE} to ${MAX_TEXT_FONT_SIZE}`);
    }
    if (data.minHeight !== undefined && !(typeof data.minHeight === 'number' && data.minHeight >= 0)) {
      throw invalidParams("a text item's minHeight must be a number, 0 or more");
    }
    checkOneOf(owner, data, 'align', TEXT_ALIGNS);
    checkBoolean(owner, data, 'bold');
    checkBoolean(owner, data, 'italic');
    checkBoolean(owner, data, 'wrap');
    checkColor(owner, data, 'color');
    checkSlot(owner, data, 'colorSlot', COLOR_SLOTS);
  },
  clock: (data) => {
    const owner = 'a clock';
    if (typeof data.cron !== 'string') throw invalidParams("a clock's cron must be a string");
    try {
      parseCron(data.cron);
    } catch (error) {
      if (error instanceof CronError) throw invalidParams(`a clock's cron can't be used: ${error.message}`);
      throw error;
    }
    checkBoolean(owner, data, 'enabled');
    checkBoolean(owner, data, 'folded');
    checkOneOf(owner, data, 'does', CLOCK_ACTIONS);
    // Missing on a clock made before it.
    if (data.hibernate !== undefined) checkBoolean(owner, data, 'hibernate');
    if (data.startsAgent !== undefined) checkBoolean(owner, data, 'startsAgent');
    if (data.startsFresh !== undefined) checkBoolean(owner, data, 'startsFresh');
    if (data.tucked !== undefined) checkBoolean(owner, data, 'tucked');
    for (const key of ['modeSetBy', 'stoppedBy']) {
      if (data[key] != null && !isClockMark(data[key])) throw invalidParams(`a clock's ${key} must be { sessionId, name, why, at } or null`);
    }
    if (data.offUntil != null && !isOffUntil(data.offUntil)) throw invalidParams("a clock's offUntil must be { date: YYYY-MM-DD, remindedAt } or null");
    checkOneOf(owner, data, 'result', CLOCK_RESULTS);
    if (typeof data.prompt !== 'string') throw invalidParams("a clock's prompt must be a string");
    if (data.prompt.length > MAX_STICKY_TEXT) throw invalidParams(`a clock's prompt is over ${MAX_STICKY_TEXT} characters`);
    for (const key of ['agent', 'handoffTo']) {
      if (data[key] !== null && typeof data[key] !== 'string') throw invalidParams(`a clock's ${key} must be a session id or null`);
    }
    if (!isFreshAgent(data.fresh)) throw invalidParams("a clock's fresh must be { harness, model, role, closeWhenDone }");
    if (data.onlyIf != null && !isOnlyIf(data.onlyIf)) {
      throw invalidParams(`a clock's onlyIf must be { command, cwd, fingerprint }, its command up to ${MAX_CLOCK_ONLY_IF} characters, or null`);
    }
  },
  shape: (data) => {
    const owner = 'a shape';
    checkOneOf(owner, data, 'shape', SHAPE_TYPES);
    checkColor(owner, data, 'fill', true);
    checkColor(owner, data, 'stroke');
    checkColor(owner, data, 'textColor');
    checkSlot(owner, data, 'fillSlot', FILL_SLOTS);
    checkSlot(owner, data, 'strokeSlot', COLOR_SLOTS);
    checkSlot(owner, data, 'textColorSlot', COLOR_SLOTS);
    if (typeof data.strokeWidth !== 'number' || !(data.strokeWidth >= 0 && data.strokeWidth <= 20)) {
      throw invalidParams("a shape's strokeWidth must be a number from 0 to 20");
    }
    checkBoolean(owner, data, 'dashed');
    checkBoolean(owner, data, 'bold');
    checkText(owner, data, 'text');
    checkOneOf(owner, data, 'textSize', TEXT_SIZES);
    // Shapes saved before these existed have none: the board draws them with the defaults.
    if (data.align !== undefined) checkOneOf(owner, data, 'align', TEXT_ALIGNS);
    if (data.mono !== undefined) checkBoolean(owner, data, 'mono');
    // Shapes saved before sections existed have none. The text and the sections share one text's length, so a shape
    // always fits an item's data.
    for (const section of SHAPE_SECTIONS) if (data[section] !== undefined) checkText(owner, data, section);
    const length = [data.text, ...SHAPE_SECTIONS.map((section) => data[section])].reduce<number>(
      (total, text) => total + (typeof text === 'string' ? text.length : 0),
      0,
    );
    if (length > MAX_TEXT_LENGTH) throw invalidParams(`a shape's text and sections are over ${MAX_TEXT_LENGTH} characters together`);
    if (data.fontSize !== undefined && data.fontSize !== null && !(typeof data.fontSize === 'number' && data.fontSize >= MIN_TEXT_FONT_SIZE && data.fontSize <= MAX_TEXT_FONT_SIZE)) {
      throw invalidParams(`a shape's fontSize must be null, or a number from ${MIN_TEXT_FONT_SIZE} to ${MAX_TEXT_FONT_SIZE}`);
    }
  },
};

/** `data` as stored for an item of `kind`, once it passes the kind's check and the size cap; throws if it doesn't. */
export function checkedData(kind: BoardItemKind, data: Record<string, unknown>): string {
  // A kind this daemon doesn't know (a newer app's) can be moved and deleted, but its data can't be checked, so not changed.
  if (!Object.hasOwn(KIND_DATA, kind)) throw invalidParams(`this version can't change the data of a ${String(kind)} item`);
  KIND_DATA[kind](data);
  const encoded = JSON.stringify(data);
  if (Buffer.byteLength(encoded) > MAX_ITEM_DATA_BYTES) {
    throw invalidParams(`an item's data is over ${MAX_ITEM_DATA_BYTES} bytes`);
  }
  return encoded;
}

interface ItemRow {
  id: string;
  kind: BoardItemKind;
  zone_id: string | null;
  huddle: string | null;
  board_id: string | null;
  /** Its board: its own, or on a huddle's board its huddle chat's. */
  on_board: string;
  x: number;
  y: number;
  width: number;
  height: number;
  z: number;
  rotation: number;
  data: string;
  created_at: string;
  updated_at: string;
}

/**
 * An item's columns, with the board it is on: its own, or on a huddle's board its huddle chat's. An item whose chat is
 * gone is about to go with it, and meanwhile reports the first board.
 */
const ITEM_COLUMNS = `*, coalesce(board_id, (SELECT a.board_id FROM agents a WHERE a.session_id = board_items.huddle),
  (SELECT id FROM boards ORDER BY position, rowid LIMIT 1)) AS on_board`;

export interface ItemHandlerOptions {
  images: ImageStore;
  sweeper: ImageSweeper;
  /** Looks up what a new link card can show of its URL. */
  linkCards: { enrich(url: string): Promise<Partial<LinkData>> };
  log: (message: string) => void;
}

/**
 * The `item.*` RPC handlers, backed by the `board_items` table. Every change is broadcast to every client, so each
 * window's board stays live. They don't use the calling connection.
 */
export function itemHandlers<Context>(
  db: DatabaseSync,
  /** Sends `event`; for `item.removed`, `about` is the item it removed, for the daemon to scope it by (never sent). */
  broadcast: (event: DaemonEvent, about?: BoardItem) => void,
  { images, sweeper, linkCards, log }: ItemHandlerOptions,
): RpcHandlers<ItemMethods, Context> {
  const selectAll = db.prepare(`SELECT ${ITEM_COLUMNS} FROM board_items ORDER BY z, rowid`);
  const selectMain = db.prepare(`SELECT ${ITEM_COLUMNS} FROM board_items WHERE huddle IS NULL ORDER BY z, rowid`);
  const selectOnHuddle = db.prepare(`SELECT ${ITEM_COLUMNS} FROM board_items WHERE huddle = ? ORDER BY z, rowid`);
  const selectOne = db.prepare(`SELECT ${ITEM_COLUMNS} FROM board_items WHERE id = ?`);
  const insert = db.prepare(
    `INSERT INTO board_items (id, kind, zone_id, huddle, board_id, x, y, width, height, z, rotation, data)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT coalesce(max(z), 0) + 1 FROM board_items), ?, ?)`,
  );
  const update = db.prepare(
    `UPDATE board_items SET zone_id = ?, huddle = ?, board_id = ?, x = ?, y = ?, width = ?, height = ?, z = ?, rotation = ?, data = ?,
     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
  );
  const huddleChat = db.prepare('SELECT huddle_chat FROM agents WHERE session_id = ?');
  const connectorOn = db.prepare("SELECT 1 FROM connectors WHERE (from_type = 'item' AND from_id = ?1) OR (to_type = 'item' AND to_id = ?1) LIMIT 1");
  const remove = db.prepare('DELETE FROM board_items WHERE id = ?');
  const connectorsOn = itemConnectors(db);
  const boardFor = boardPlacer(db);
  const unenrichedLinks = db.prepare("SELECT id FROM board_items WHERE kind = 'link' AND json_extract(data, '$.domain') IS NULL");
  const zoneOrigin = db.prepare('SELECT x, y FROM zones WHERE id = ?');
  const stageBoardIn = db.prepare('SELECT id FROM board_items WHERE kind = ? AND zone_id = ? AND id != ?');

  const get = (id: string): BoardItem => {
    const row = selectOne.get(id) as ItemRow | undefined;
    if (row === undefined) throw noItem(id);
    return toItem(row);
  };

  /** Where the zone's (or, for null, the board's) origin is on the board. */
  const originOf = (zoneId: string | null): { x: number; y: number } => {
    if (zoneId === null) return { x: 0, y: 0 };
    const zone = zoneOrigin.get(zoneId) as { x: number; y: number } | undefined;
    if (zone === undefined) throw invalidParams(`no zone ${zoneId}`);
    return zone;
  };

  /** Checks an item may go on `huddle`'s board: a huddle chat's, and in no zone there. */
  const checkHuddlePlace = (huddle: string, zoneId: string | null) => {
    const row = huddleChat.get(huddle) as { huddle_chat: number } | undefined;
    if (row?.huddle_chat !== 1) throw invalidParams(`${huddle} is no huddle's chat: only a huddle's chat has a board of its own`);
    if (zoneId !== null) throw invalidParams("an item on a huddle's board is in no zone: give zoneId null");
  };

  /** Checks a stage board goes in a zone, and in one that has none yet: a zone has at most one. */
  const checkStageBoardPlace = (id: string, zoneId: string | null) => {
    if (zoneId === null) throw invalidParams('a stage board belongs in a zone');
    if (stageBoardIn.get(STAGE_BOARD_KIND, zoneId, id) !== undefined) throw invalidParams(`zone ${zoneId} already has a stage board`);
  };

  /** Checks the stored images an item's data refers to are there. */
  const checkImagesStored = (data: Record<string, unknown>) => {
    for (const ref of [data, data.favicon]) {
      if (isImageRef(ref, IMAGE_EXTENSIONS) && !images.has(ref)) throw invalidParams(`image ${ref.sha256} is not stored`);
    }
  };

  /** Fills in a new link card from its page, once the page answers; the card is there meanwhile with its bare URL. */
  const enrichLink = (item: BoardItem) => {
    void linkCards
      .enrich((item.data as unknown as LinkData).url)
      .then((found) => {
        if (selectOne.get(item.id) === undefined) return; // deleted meanwhile
        const current = get(item.id);
        announce(writeData(current, found));
      })
      .catch((error: Error) => log(`could not fill in a link card: ${error.message}`));
  };

  const writeData = (item: BoardItem, patch: Record<string, unknown>): BoardItem => {
    const data = checkedData(item.kind, { ...item.data, ...patch });
    update.run(item.zoneId, item.huddle, item.huddle === null ? item.boardId : null, item.x, item.y, item.width, item.height, item.z, item.rotation, data, item.id);
    return get(item.id);
  };

  const announce = (item: BoardItem): BoardItem => {
    broadcast({ type: 'item.updated', item });
    return item;
  };

  sweeper.sweep();
  // A card whose page was never read (the daemon stopped first) gets another go.
  for (const { id } of unenrichedLinks.all() as { id: string }[]) enrichLink(get(id));

  return {
    'image.import': (params) => images.importFile(stringParam(paramsObject(params), 'path')),
    'image.paste': (params) => ({ path: images.pasteFile(stringParam(paramsObject(params), 'path')) }),
    'item.list': (params) => {
      const fields = params === undefined || params === null ? {} : paramsObject(params);
      const rows =
        fields.allBoards === true ? selectAll.all() : fields.huddle === undefined ? selectMain.all() : selectOnHuddle.all(stringParam(fields, 'huddle'));
      return (rows as unknown as ItemRow[]).map(toItem);
    },
    'item.create': (params) => {
      const fields = paramsObject(params);
      const kind = fields.kind;
      if (!BOARD_ITEM_KINDS.includes(kind as BoardItemKind)) throw invalidParams(`unknown board item kind ${String(kind)}`);
      const zoneId = zoneIdParam(fields);
      originOf(zoneId);
      const huddle = huddleParam(fields);
      if (huddle !== null) checkHuddlePlace(huddle, zoneId);
      const data = dataParam(fields);
      checkedData(kind as BoardItemKind, data);
      checkImagesStored(data);
      const id = fields.id === undefined ? randomUUID() : stringParam(fields, 'id');
      if (!CLIENT_ID.test(id)) throw invalidParams('an item id is letters, digits and -, at most 64');
      if (selectOne.get(id) !== undefined) throw invalidParams(`board item ${id} already exists`);
      if (kind === STAGE_BOARD_KIND) checkStageBoardPlace(id, zoneId);
      // On a huddle's board it is on its chat's; elsewhere on the board given, its zone's, or the one last opened.
      const boardId = huddle !== null ? null : boardFor({ boardId: optionalStringParam(fields, 'boardId'), zoneId });
      insert.run(
        id,
        kind as BoardItemKind,
        zoneId,
        huddle,
        boardId,
        finiteNumberParam(fields, 'x'),
        finiteNumberParam(fields, 'y'),
        sizeParam(fields, 'width'),
        sizeParam(fields, 'height'),
        fields.rotation === undefined ? 0 : rotationParam(fields),
        checkedData(kind as BoardItemKind, data),
      );
      const created = announce(get(id));
      if (created.kind === 'link') enrichLink(created);
      return created;
    },
    'item.update': (params) => {
      const fields = paramsObject(params);
      const item = get(stringParam(fields, 'id'));
      const has = (name: string) => fields[name] !== undefined;
      let { x, y } = item;
      const huddle = fields.huddle === undefined ? item.huddle : huddleParam(fields);
      // Onto a huddle's board, it leaves its zone: that board has none.
      const zoneId = has('zoneId') ? zoneIdParam(fields) : huddle !== null ? null : item.zoneId;
      if (huddle !== null) checkHuddlePlace(huddle, zoneId);
      if (huddle !== item.huddle) {
        // Another level: its place on the board it goes to, as one board's positions mean nothing on another's.
        if (!has('x') || !has('y')) throw invalidParams("moving an item to another board takes its x and y there");
        if (connectorOn.get(item.id) !== undefined) throw invalidParams("that item is joined by a connector to an object on its board: remove the connector first");
        if (item.kind === STAGE_BOARD_KIND) checkStageBoardPlace(item.id, zoneId);
        originOf(zoneId);
      } else if (zoneId !== item.zoneId) {
        if (item.kind === STAGE_BOARD_KIND) checkStageBoardPlace(item.id, zoneId);
        // Moved to another zone: the same place on the board, in the new zone's terms.
        const from = originOf(item.zoneId);
        const to = originOf(zoneId);
        x += from.x - to.x;
        y += from.y - to.y;
      }
      if (has('x')) x = finiteNumberParam(fields, 'x');
      if (has('y')) y = finiteNumberParam(fields, 'y');
      const patch = has('data') ? dataParam(fields) : undefined;
      const data = patch === undefined ? item.data : { ...item.data, ...patch };
      if (item.kind === 'clock' && patch !== undefined) clearClockMarks(item.data, data, patch);
      // A shape of a kind this daemon doesn't know (a newer app's), which the patch leaves be or names again (as undo and
      // redo send the whole item back), is checked as a rectangle and stored with its own kind, so the newer app finds it
      // as it was.
      const keptKind =
        item.kind === 'shape' && patch !== undefined && (!('shape' in patch) || patch.shape === item.data.shape) && !isOneOf(SHAPE_TYPES, data.shape);
      if (has('data')) checkImagesStored(data);
      let encoded = JSON.stringify(item.data);
      if (patch !== undefined && keptKind) {
        checkedData(item.kind, { ...data, shape: 'rectangle' });
        encoded = JSON.stringify(data);
      } else if (patch !== undefined) encoded = checkedData(item.kind, data);
      // Off a huddle's board, it stays on its board: a zone on another is refused, as moving board is `boards.moveItems`.
      // Off its huddle's board into a zone, it goes on that zone's.
      const boardId = huddle !== null ? null : boardFor(item.huddle !== null && zoneId !== null ? { zoneId } : { boardId: item.boardId, zoneId });
      update.run(
        zoneId,
        huddle,
        boardId,
        x,
        y,
        has('width') ? sizeParam(fields, 'width') : item.width,
        has('height') ? sizeParam(fields, 'height') : item.height,
        has('z') ? finiteNumberParam(fields, 'z') : item.z,
        has('rotation') ? rotationParam(fields) : item.rotation,
        encoded,
        item.id,
      );
      const updated = announce(get(item.id));
      // A replaced image or favicon may have been the last use of its file.
      if (has('data') && (item.kind === 'image' || item.kind === 'link')) sweeper.sweep();
      return updated;
    },
    'item.delete': (params) => {
      const p = paramsObject(params);
      const id = stringParam(p, 'id');
      const doomed = get(id);
      // Read before it goes: the `connectors_leave_deleted_item` trigger takes its connectors with it.
      const undo = optionalBooleanParam(p, 'undoable') === true ? { item: doomed, connectors: connectorsOn(id) } : undefined;
      // Its images stay through the grace period, so undoing the delete can make it again.
      for (const sha256 of imagesOf(doomed.data)) images.spare(sha256);
      remove.run(id);
      broadcast({ type: 'item.removed', id, huddle: doomed.huddle, boardId: doomed.boardId, ...(undo === undefined ? {} : { undo }) }, doomed);
      sweeper.sweep();
      return null;
    },
  };
}

/**
 * Runs `remove`, which removes the zone, then tells every client about the items it held: the
 * `board_items_leave_removed_zone` trigger moves them onto the board, inside the zone's own delete.
 */
/** Tells clients about the items again, as they are now: those that are gone are passed over. */
export function itemAnnouncer(db: DatabaseSync, broadcast: (event: DaemonEvent) => void): (ids: readonly string[]) => void {
  const selectOne = db.prepare(`SELECT ${ITEM_COLUMNS} FROM board_items WHERE id = ?`);
  return (ids) => {
    for (const id of ids) {
      const row = selectOne.get(id) as ItemRow | undefined;
      if (row !== undefined) broadcast({ type: 'item.updated', item: toItem(row) });
    }
  };
}

export function itemsLeavingZone(
  db: DatabaseSync,
  broadcast: (event: DaemonEvent) => void,
): <T>(zoneId: string | undefined, remove: () => T | Promise<T>) => Promise<T> {
  const inZone = db.prepare('SELECT id FROM board_items WHERE zone_id = ?');
  const announce = itemAnnouncer(db, broadcast);
  return async (zoneId, remove) => {
    const ids = zoneId === undefined ? [] : (inZone.all(zoneId) as { id: string }[]).map((row) => row.id);
    const result = await remove();
    announce(ids);
    return result;
  };
}

function toItem(row: ItemRow): BoardItem {
  return {
    id: row.id,
    kind: row.kind,
    zoneId: row.zone_id,
    huddle: row.huddle,
    boardId: row.on_board,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    z: row.z,
    rotation: row.rotation,
    data: JSON.parse(row.data) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** A width or height: at least 1. */
function sizeParam(fields: Record<string, unknown>, name: string): number {
  const value = finiteNumberParam(fields, name);
  if (value < 1) throw invalidParams(`${name} must be at least 1`);
  return value;
}

/** An angle in degrees, as kept. */
function rotationParam(fields: Record<string, unknown>): number {
  return normalisedAngle(finiteNumberParam(fields, 'rotation'));
}

/** The level an item goes on: a huddle chat's session id, or null (or none) for the main board. */
function huddleParam(fields: Record<string, unknown>): string | null {
  return fields.huddle === undefined || fields.huddle === null ? null : stringParam(fields, 'huddle');
}

function dataParam(fields: Record<string, unknown>): Record<string, unknown> {
  const data = fields.data;
  if (!isObject(data)) throw invalidParams('data must be an object');
  return data;
}

function noItem(id: string): RpcMethodError {
  return invalidParams(`no board item ${id}`);
}

function isClockMark(value: unknown): boolean {
  return isObject(value) && ['sessionId', 'name', 'why', 'at'].every((key) => typeof value[key] === 'string');
}

/** A clock's off-until day, and when its reminder went out. */
function isOffUntil(value: unknown): boolean {
  return isObject(value) && isDay(value.date) && (value.remindedAt === null || typeof value.remindedAt === 'string');
}

/** A clock's only-if script: a command, not blank and not too long, and the sha-256 of what it ran when set. */
function isOnlyIf(value: unknown): boolean {
  if (!isObject(value) || typeof value.command !== 'string' || (value.cwd !== undefined && typeof value.cwd !== 'string') || typeof value.fingerprint !== 'string') return false;
  return value.command.trim() !== '' && value.command.length <= MAX_CLOCK_ONLY_IF && (value.cwd === undefined || isAbsolute(value.cwd)) && /^[0-9a-f]{64}$/.test(value.fingerprint);
}

/**
 * The marks of an agent's change to its own clock go once the user changes it back: a new mode clears `modeSetBy`, and
 * turning it on again clears `stoppedBy` and `offUntil`, unless the change sets them itself (as `clock.self` and undo do).
 */
function clearClockMarks(was: Record<string, unknown>, data: Record<string, unknown>, patch: Record<string, unknown>) {
  const mode = (each: Record<string, unknown>) => clockMode(each as Pick<ClockData, 'does' | 'hibernate'>);
  if (!('modeSetBy' in patch) && was.modeSetBy != null && mode(was) !== mode(data)) data.modeSetBy = null;
  const turnedOn = was.enabled === false && data.enabled === true;
  if (!('stoppedBy' in patch) && was.stoppedBy != null && turnedOn) data.stoppedBy = null;
  if (!('offUntil' in patch) && was.offUntil != null && turnedOn) data.offUntil = null;
}
