// Whiteboards as they are kept (ADR-0035): each change applied whole under SQLite's write lock, so two writers never lose
// each other's items; what each did to every item, before and after, so that any one can be undone alone; and the
// bound on that history. Who may write, and where a whiteboard is, is `whiteboards.ts`.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import type { Rect } from './board-layout.ts';
import { transaction } from './db-transaction.ts';
import { BOARD_EXTENT } from './drawing-params.ts';
import { isObject } from './json.ts';
import { CLIENT_ID, invalidParams, stringParam } from './params.ts';
import {
  MAX_WHITEBOARD_BYTES,
  MAX_WHITEBOARD_IMAGES_BYTES,
  MAX_WHITEBOARD_ITEMS,
  MAX_WHITEBOARD_OPS,
  MAX_WHITEBOARD_TOUCHED,
  MAX_WHITEBOARDS,
  WHITEBOARD_BLOCK_KINDS,
  WHITEBOARD_HISTORY_PAGE,
  WHITEBOARD_KEPT_DAYS,
  type ImageRef,
  type Whiteboard,
  type WhiteboardChange,
  type WhiteboardChanged,
  type WhiteboardItem,
  type WhiteboardItemKind,
  type WhiteboardMark,
  type WhiteboardOther,
  type WhiteboardTouched,
  type WhiteboardWho,
} from './protocol.ts';
import { RpcMethodError } from './rpc.ts';
import { conflict, connectorsOn, difference, endsOf, isContent, isReal, itemName, keyOf, PAIRED, pictureGone, same, shortId, snapshotOf, touched, WHOLE, type Data, type Draft, type Edit, type Items } from './whiteboard-edits.ts';
import { checkedItem, checkItem, geometryParams, itemKindParam, whiteboardTitle, type ItemSources } from './whiteboard-items.ts';
import { allUndone, takeBack, type HistoryOf } from './whiteboard-undo.ts';
import { whoName } from './who.ts';

/** The most a whiteboard's history holds, its edits' contents in bytes: past it, the oldest changes lose theirs. */
const MAX_HISTORY_BYTES = 32 * 1024 * 1024;
/** How many of a whiteboard's images, the biggest, a refusal of one more names, and how many items of each. */
const MAX_NAMED_IMAGES = 5;
/** The room between what is on a whiteboard and an item added below it. */
const ADD_GAP = 40;
/** The fewest characters of an item's id that name it. */
const MIN_REF = 4;

interface WhiteboardRow {
  id: string;
  title: string;
  huddle: string | null;
  made_by: string;
  created_at: string;
  updated_at: string;
  change: number;
  trimmed: number;
  unplaced_at: string | null;
  item_id: string | null;
  items: number;
}

interface ItemRow {
  id: string;
  kind: WhiteboardItemKind;
  x: number;
  y: number;
  width: number;
  height: number;
  z: number;
  rotation: number;
  parent: string | null;
  data: string;
  made_by: string;
  made_at: string;
  changed_by: string;
  changed_at: string;
  changed: number;
  mark: string | null;
}

interface ChangeRow {
  change: number;
  by: string;
  at: string;
  title: string | null;
  added: number;
  edited: number;
  removed: number;
  kept: number;
  undoes: number | null;
  undone_by: number | null;
}

interface EditRow {
  change: number;
  item_id: string;
  before: string | null;
  after: string | null;
  by: string;
  at: string;
  undoes: number | null;
}

/** What the checks ask of the board itself. */
type Sources = Pick<ItemSources, 'agent' | 'hasImage'>;

/** What a change came to, for its writer and for every client. */
export interface Applied {
  result: WhiteboardChanged;
  /** The change as the history lists it; null when there was nothing to do. */
  change: WhiteboardChange | null;
}

const toItem = (row: ItemRow): WhiteboardItem => ({
  id: row.id,
  kind: row.kind,
  x: row.x,
  y: row.y,
  width: row.width,
  height: row.height,
  z: row.z,
  rotation: row.rotation,
  parent: row.parent,
  data: JSON.parse(row.data) as Data,
  madeBy: JSON.parse(row.made_by) as WhiteboardWho,
  madeAt: row.made_at,
  changedBy: JSON.parse(row.changed_by) as WhiteboardWho,
  changedAt: row.changed_at,
  changed: row.changed,
  mark: row.mark === null ? null : (JSON.parse(row.mark) as WhiteboardMark),
});

const toWhiteboard = (row: WhiteboardRow): Whiteboard => ({
  id: row.id,
  title: row.title,
  huddle: row.huddle,
  itemId: row.item_id,
  items: row.items,
  change: row.change,
  madeBy: JSON.parse(row.made_by) as WhiteboardWho,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  unplacedAt: row.unplaced_at,
});

const toEdit = (row: EditRow): Edit => ({
  change: row.change,
  id: row.item_id,
  before: row.before === null ? null : (JSON.parse(row.before) as Data),
  after: row.after === null ? null : (JSON.parse(row.after) as Data),
  by: JSON.parse(row.by) as WhiteboardWho,
  at: row.at,
  undoes: row.undoes,
});

/** A size in MB, to one decimal. */
const inMb = (bytes: number) => `${Math.ceil((bytes / 1024 / 1024) * 10) / 10} MB`;

/** How long one new in no place is safe from making room for another: it may be on its way to a place. */
const JUST_MADE_MS = 60_000;

/** `imageSize` is how many bytes an image's file has. */
export function createWhiteboardStore(db: DatabaseSync, imageSize: (ref: ImageRef) => number, now: () => Date = () => new Date()) {
  // Its items are counted as they are drawn: without a Mermaid block turned into shapes, or a line to it.
  const COLUMNS = `w.*, (SELECT i.id FROM board_items i WHERE i.kind = 'whiteboard' AND json_extract(i.data, '$.whiteboardId') = w.id) AS item_id,
    (SELECT count(*) FROM whiteboard_items i WHERE i.whiteboard_id = w.id AND NOT EXISTS (
      SELECT 1 FROM whiteboard_items b
      WHERE b.id IN (i.id, CASE i.kind WHEN 'connector' THEN json_extract(i.data, '$.from.id') END, CASE i.kind WHEN 'connector' THEN json_extract(i.data, '$.to.id') END)
        AND b.kind = 'mermaid' AND EXISTS (SELECT 1 FROM whiteboard_items s WHERE s.whiteboard_id = b.whiteboard_id AND s.parent = b.id AND s.kind = 'shape')
    )) AS items`;
  const EDITS = `SELECT e.change, e.item_id, e.before, e.after, c.by, c.at, c.undoes FROM whiteboard_edits e
    JOIN whiteboard_changes c ON c.whiteboard_id = e.whiteboard_id AND c.change = e.change`;
  const sql = {
    all: db.prepare(`SELECT ${COLUMNS} FROM whiteboards w ORDER BY w.updated_at DESC, w.id`),
    one: db.prepare(`SELECT ${COLUMNS} FROM whiteboards w WHERE w.id = ?`),
    count: db.prepare('SELECT count(*) AS n FROM whiteboards'),
    emptiest: db.prepare(`SELECT id FROM whiteboards w WHERE change = 0 AND huddle IS NULL AND unplaced_at < ?
      AND NOT EXISTS (SELECT 1 FROM board_items i WHERE i.kind = 'whiteboard' AND json_extract(i.data, '$.whiteboardId') = w.id) ORDER BY unplaced_at LIMIT 1`),
    add: db.prepare('INSERT INTO whiteboards (id, title, huddle, made_by, created_at, updated_at, unplaced_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    place: db.prepare('UPDATE whiteboards SET huddle = ?, unplaced_at = ? WHERE id = ?'),
    drop: db.prepare('DELETE FROM whiteboards WHERE id = ?'),
    saved: db.prepare('UPDATE whiteboards SET title = ?, change = ?, updated_at = ? WHERE id = ?'),
    items: db.prepare('SELECT * FROM whiteboard_items WHERE whiteboard_id = ? ORDER BY z, rowid'),
    size: db.prepare('SELECT coalesce(sum(length(CAST(data AS BLOB))), 0) AS bytes FROM whiteboard_items WHERE whiteboard_id = ?'),
    used: db.prepare('SELECT 1 FROM whiteboard_items WHERE id = ?1 UNION ALL SELECT 1 FROM whiteboard_edits WHERE item_id = ?1 LIMIT 1'),
    put: db.prepare(`INSERT INTO whiteboard_items (id, whiteboard_id, kind, x, y, width, height, z, rotation, parent, data, made_by, made_at, changed_by, changed_at, changed, mark)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET x = excluded.x, y = excluded.y, width = excluded.width, height = excluded.height, z = excluded.z, rotation = excluded.rotation,
        parent = excluded.parent, data = excluded.data, changed_by = excluded.changed_by, changed_at = excluded.changed_at, changed = excluded.changed, mark = excluded.mark`),
    remove: db.prepare('DELETE FROM whiteboard_items WHERE id = ?'),
    addChange: db.prepare('INSERT INTO whiteboard_changes (whiteboard_id, change, by, at, title, added, edited, removed, kept, undoes, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    addEdit: db.prepare('INSERT INTO whiteboard_edits (whiteboard_id, change, item_id, kind, before, after) VALUES (?, ?, ?, ?, ?, ?)'),
    undos: db.prepare('SELECT * FROM whiteboard_changes WHERE whiteboard_id = ? AND undoes IS NOT NULL ORDER BY change'),
    undone: db.prepare('UPDATE whiteboard_changes SET undone_by = ? WHERE whiteboard_id = ? AND change = ?'),
    change: db.prepare('SELECT * FROM whiteboard_changes WHERE whiteboard_id = ? AND change = ?'),
    history: db.prepare('SELECT * FROM whiteboard_changes WHERE whiteboard_id = ? AND change < ? ORDER BY change DESC LIMIT ?'),
    others: db.prepare(`SELECT 1 FROM whiteboard_changes WHERE whiteboard_id = ? AND (by ->> '$.kind') || coalesce(':' || (by ->> '$.sessionId'), '') <> ? LIMIT 1`),
    // The unary + keeps these on the index by item: the one by whiteboard would read its whole history.
    editsSince: db.prepare(`${EDITS} WHERE e.whiteboard_id = ? AND e.change > ? ORDER BY e.change`),
    editsOf: db.prepare(`${EDITS} WHERE +e.whiteboard_id = ? AND e.item_id = ? ORDER BY e.change`),
    editsIn: db.prepare(`${EDITS} WHERE e.whiteboard_id = ? AND e.change = ?`),
    gone: db.prepare(`SELECT DISTINCT item_id FROM whiteboard_edits WHERE +whiteboard_id = ? AND item_id >= ? AND item_id < ? LIMIT 2`),
    held: db.prepare('SELECT change, bytes FROM whiteboard_changes WHERE whiteboard_id = ? AND bytes > 0 ORDER BY change DESC'),
    heldImages: db.prepare(`SELECT before ->> '$.data.sha256' AS sha256, before ->> '$.data.ext' AS ext FROM whiteboard_edits
      WHERE whiteboard_id = ? AND kind = 'image' AND before ->> '$.data.sha256' IS NOT NULL ORDER BY change DESC`),
    // What is left is an image whose picture is gone: `pictureGone`.
    letGoImage: db.prepare(`UPDATE whiteboard_edits SET before = json_remove(before, '$.data.sha256')
      WHERE whiteboard_id = ? AND kind = 'image' AND before ->> '$.data.sha256' = ? RETURNING change`),
    letGo: db.prepare('DELETE FROM whiteboard_edits WHERE whiteboard_id = ? AND change <= ?'),
    emptied: db.prepare('UPDATE whiteboard_changes SET bytes = 0 WHERE whiteboard_id = ? AND change <= ?'),
    trimmed: db.prepare('UPDATE whiteboards SET trimmed = ? WHERE id = ?'),
  };

  const rowOf = (id: string): WhiteboardRow => {
    const row = sql.one.get(id) as WhiteboardRow | undefined;
    if (row === undefined) throw invalidParams(`there is no whiteboard ${shortId(id)} now`);
    return row;
  };
  const itemsOf = (id: string): Items => new Map((sql.items.all(id) as unknown as ItemRow[]).map((row) => [row.id, toItem(row)]));
  const editsOf = (board: WhiteboardRow, itemId: string) => (sql.editsOf.all(board.id, itemId) as unknown as EditRow[]).map(toEdit);

  /** Each item's edits, oldest first, read once: not for use past a write. */
  const historiesOf = (board: WhiteboardRow): HistoryOf => {
    const histories = new Map<string, Edit[]>();
    return (itemId) => histories.get(itemId) ?? histories.set(itemId, editsOf(board, itemId)).get(itemId)!;
  };

  const editsIn = (id: string, change: number) => (sql.editsIn.all(id, change) as unknown as EditRow[]).map(toEdit);

  const draftOf = (board: WhiteboardRow, by: WhiteboardWho): Draft & { board: WhiteboardRow } => {
    const was = itemsOf(board.id);
    return { board, by, number: board.change + 1, at: now().toISOString(), was, items: new Map(was), title: board.title, marks: new Map() };
  };

  /** The id `ref` names: an item's own, or the start of one only it has, gone ones too. */
  const idOf = (draft: Draft & { board: WhiteboardRow }, ref: string): string => {
    const wanted = ref.startsWith('item:') ? ref.slice(5) : ref;
    if (draft.items.has(wanted) || draft.was.has(wanted)) return wanted;
    const missing = () => invalidParams(`there is no item ${JSON.stringify(ref.slice(0, 64))} on “${draft.title}”: read it for its items' ids`);
    if (wanted.length < MIN_REF) throw missing();
    const here = [...new Set([...draft.items.keys(), ...draft.was.keys()])].filter((id) => id.startsWith(wanted));
    if (here.length > 1) throw invalidParams(`more than one item's id starts ${wanted}: give more of it`);
    if (here.length === 1) return here[0]!;
    const gone = sql.gone.all(draft.board.id, wanted, `${wanted}\u{10ffff}`) as { item_id: string }[];
    if (gone.length !== 1) throw missing();
    return gone[0]!.item_id;
  };

  /** What a write and an undo both ask of `draft`: the items a connector or a parent names, by what `find` makes of a ref. */
  const checksIn = (draft: Draft, find: (ref: string) => string, sources: Sources) => {
    const { items } = draft;
    const present = (ref: string): WhiteboardItem => {
      const item = items.get(find(ref));
      if (item === undefined) throw invalidParams(`item ${shortId(find(ref))} was removed from “${draft.title}”`);
      return item;
    };
    const asked: ItemSources = {
      ...sources,
      rect: (each) => items.get(each) as Rect,
      end: (ref) => {
        const item = present(ref);
        if (item.kind === 'connector') throw invalidParams('a connector joins items, not another connector');
        return item.id;
      },
    };
    const parentOf = (given: unknown, kind: WhiteboardItemKind, self?: string): string | null => {
      if (given === null) return null;
      if (typeof given !== 'string') throw invalidParams('parent must be the id of a block, or null');
      const parent = present(given);
      const isBlock = (each: WhiteboardItemKind) => (WHITEBOARD_BLOCK_KINDS as readonly string[]).includes(each);
      if (!isBlock(parent.kind) || parent.id === self || isBlock(kind)) throw invalidParams('a parent is the Mermaid, Markdown or code block that other items were made from');
      return parent.id;
    };
    return { asked, parentOf };
  };

  /** Refuses a `draft` of more items, or more on them, than a whiteboard holds. */
  const checkRoom = ({ board, was, items }: Draft & { board: WhiteboardRow }) => {
    if (items.size > MAX_WHITEBOARD_ITEMS) throw invalidParams(`a whiteboard holds at most ${MAX_WHITEBOARD_ITEMS} items, and this would make ${items.size}: start another`);
    const sizeOf = (item: WhiteboardItem | undefined) => (item === undefined ? 0 : Buffer.byteLength(JSON.stringify(item.data)));
    let { bytes } = sql.size.get(board.id) as { bytes: number };
    for (const id of new Set([...was.keys(), ...items.keys()])) if (was.get(id) !== items.get(id)) bytes += sizeOf(items.get(id)) - sizeOf(was.get(id));
    if (bytes > MAX_WHITEBOARD_BYTES) throw invalidParams(`a whiteboard holds at most ${MAX_WHITEBOARD_BYTES / 1024 / 1024} MB: start another`);
  };

  /** Takes change `number` back in `draft`, each thing it gives back checked as a write is, and says what it left. */
  const undoIn = (draft: Draft & { board: WhiteboardRow }, number: number, historyOf: HistoryOf, sources: Sources) => {
    const { asked, parentOf } = checksIn(draft, (itemId) => itemId, sources);
    const check = (item: WhiteboardItem, givesParent: boolean) => {
      if (givesParent) parentOf(item.parent, item.kind, item.id);
      checkItem(item, asked);
    };
    return takeBack(draft, editsIn(draft.board.id, number), historyOf, check);
  };

  /** Keeps `draft`: its edits worked out from how the whiteboard was, checked against its limits, and its history bounded. */
  const save = (draft: Draft & { board: WhiteboardRow }, more: { undoes?: number; kept: number }): { change: number | null; items: string[]; removed: string[]; dropped: WhiteboardChanged['dropped'] } => {
    const { board, by, number, at, was, items } = draft;
    const edits: { id: string; kind: string; before: Data | null; after: Data | null }[] = [];
    const counts = { added: 0, edited: 0, removed: 0 };
    const changed: string[] = [];
    const removed: string[] = [];
    const title = draft.title === board.title ? null : draft.title;
    if (title !== null) edits.push({ id: WHOLE, kind: 'whiteboard', before: { title: board.title }, after: { title } });
    for (const [id, item] of was) {
      if (items.has(id)) continue;
      edits.push({ id, kind: item.kind, before: item as unknown as Data, after: null });
      counts.removed++;
      removed.push(id);
    }
    for (const [id, item] of items) {
      const old = was.get(id);
      if (old === item) continue;
      const mark = draft.marks.get(id) ?? item.mark;
      const author = { changedBy: by, changedAt: at, changed: number };
      if (old === undefined) {
        // A put-back's fields that differ from how it was removed are what its writer changed.
        const last = editsOf(board, id).findLast((edit) => edit.after === null);
        edits.push({ id, kind: item.kind, before: null, after: last === undefined ? {} : difference(snapshotOf(last), item).after });
        items.set(id, { ...item, ...author, mark });
        counts.added++;
      } else {
        const { before, after } = difference(old, item);
        const real = Object.keys(before).length + Object.keys(after).length > 0;
        const marked = !isDeepStrictEqual(old.mark, mark);
        if (!real && !marked) {
          items.set(id, old);
          continue;
        }
        edits.push({ id, kind: item.kind, before: marked ? { ...before, mark: old.mark } : before, after: marked ? { ...after, mark } : after });
        items.set(id, { ...item, ...(real ? author : {}), mark });
        if (real) counts.edited++;
      }
      changed.push(id);
    }
    if (edits.length === 0) return { change: null, items: [], removed: [], dropped: { changes: null, pictures: [] } };
    checkRoom(draft);

    for (const id of removed) sql.remove.run(id);
    for (const id of changed) {
      const item = items.get(id)!;
      sql.put.run(
        id, board.id, item.kind, item.x, item.y, item.width, item.height, item.z, item.rotation, item.parent, JSON.stringify(item.data),
        JSON.stringify(item.madeBy), item.madeAt, JSON.stringify(item.changedBy), item.changedAt, item.changed, item.mark === null ? null : JSON.stringify(item.mark),
      );
    }
    const kept = edits.map((edit) => ({ ...edit, before: edit.before === null ? null : JSON.stringify(edit.before), after: edit.after === null ? null : JSON.stringify(edit.after) }));
    const bytes = kept.reduce((sum, edit) => sum + Buffer.byteLength(edit.before ?? '') + Buffer.byteLength(edit.after ?? ''), 0);
    sql.addChange.run(board.id, number, JSON.stringify(by), at, title, counts.added, counts.edited, counts.removed, more.kept, more.undoes ?? null, bytes);
    for (const edit of kept) sql.addEdit.run(board.id, number, edit.id, edit.kind, edit.before, edit.after);
    sql.saved.run(draft.title, number, at, board.id);
    const addsImage = changed.some((id) => items.get(id)!.kind === 'image' && !was.has(id));
    const pictures = addsImage ? trimImages(draft) : [];
    const dropped = { changes: trim(board.id, number), pictures };
    return { change: number, items: changed, removed, dropped };
  };

  /** Lets go of what the oldest changes held, so that the rest is within `MAX_HISTORY_BYTES`; never the newest's. Gives the last that did. */
  const trim = (id: string, newest: number): number | null => {
    let sum = 0;
    const over = (sql.held.all(id) as { change: number; bytes: number }[]).find((row) => (sum += row.bytes) > MAX_HISTORY_BYTES && row.change !== newest);
    if (over === undefined) return null;
    sql.letGo.run(id, over.change);
    sql.emptied.run(id, over.change);
    sql.trimmed.run(over.change, id);
    return over.change;
  };

  /**
   * Keeps the files of a whiteboard's images, each counted once, within `MAX_WHITEBOARD_IMAGES_BYTES`: the history lets
   * go of its pictures, the oldest changes' first, and only those on the whiteboard itself can be too much.
   * Gives the changes that let go of any.
   */
  const trimImages = ({ board, was, items }: Draft & { board: WhiteboardRow }): number[] => {
    const sizes = new Map<string, number>();
    let sum = 0;
    const count = (ref: ImageRef) => {
      if (sizes.has(ref.sha256)) return;
      const size = imageSize(ref);
      sizes.set(ref.sha256, size);
      sum += size;
    };
    /** The items that show each image: one image goes only with all of them. */
    const shownBy = new Map<string, string[]>();
    for (const item of items.values()) {
      if (item.kind !== 'image') continue;
      const ref = item.data as unknown as ImageRef;
      count(ref);
      if (was.has(item.id)) shownBy.set(ref.sha256, [...(shownBy.get(ref.sha256) ?? []), shortId(item.id)]);
    }
    if (sum > MAX_WHITEBOARD_IMAGES_BYTES) {
      const biggest = [...shownBy].sort(([a], [b]) => sizes.get(b)! - sizes.get(a)!).slice(0, MAX_NAMED_IMAGES);
      const named = biggest.map(([sha256, ids]) => {
        const all = ids.length > MAX_NAMED_IMAGES ? [...ids.slice(0, MAX_NAMED_IMAGES), `${ids.length - MAX_NAMED_IMAGES} more`] : ids;
        return `${all.join(' and ')} (${inMb(sizes.get(sha256)!)}${ids.length > 1 ? ', the same image' : ''})`;
      });
      const instead = named.length === 0 ? 'add fewer, or smaller ones' : `remove some first, or start another. The biggest there: ${named.join('; ')}`;
      throw invalidParams(`a whiteboard holds at most ${inMb(MAX_WHITEBOARD_IMAGES_BYTES)} of images, and these would come to ${inMb(sum)}: ${instead}`);
    }
    // Newest first: from the first picture there is no room for, every one that nothing newer holds goes.
    const gone = new Set<string>();
    for (const ref of sql.heldImages.all(board.id) as unknown as ImageRef[]) {
      if (sizes.has(ref.sha256)) continue;
      count(ref);
      if (sum > MAX_WHITEBOARD_IMAGES_BYTES) gone.add(ref.sha256);
    }
    const from = [...gone].flatMap((sha256) => (sql.letGoImage.all(board.id, sha256) as { change: number }[]).map((edit) => edit.change));
    return [...new Set(from)].sort((a, b) => a - b);
  };

  const didAnything = (row: ChangeRow) => row.title !== null || row.added + row.edited + row.removed > 0;
  const toChange = (row: ChangeRow, touched: WhiteboardTouched[], undoable: boolean): WhiteboardChange => ({
    change: row.change,
    by: JSON.parse(row.by) as WhiteboardWho,
    at: row.at,
    title: row.title,
    added: row.added,
    edited: row.edited,
    removed: row.removed,
    touched,
    kept: row.kept,
    undoes: row.undoes,
    undoneBy: row.undone_by,
    undoable,
  });

  /** `rows` of the history of `board` as it is now, each with whether an undo of it would do anything: each is tried, on a draft that goes nowhere. */
  const listed = (board: WhiteboardRow, rows: ChangeRow[], sources: Sources, historyOf = historiesOf(board)): WhiteboardChange[] => {
    const asIs = draftOf(board, { kind: 'user' });
    const canUndo = (row: ChangeRow) => {
      if (row.undone_by !== null || !didAnything(row) || row.change <= board.trimmed) return false;
      const draft = { ...asIs, items: new Map(asIs.was) };
      undoIn(draft, row.change, historyOf, sources);
      const differs = draft.title !== board.title || draft.items.size !== asIs.was.size || [...draft.items].some(([id, item]) => item !== asIs.was.get(id));
      if (!differs) return false;
      // Its images have room: the history keeps no picture that doesn't.
      try {
        checkRoom(draft);
        return true;
      } catch (error) {
        if (error instanceof RpcMethodError) return false;
        throw error;
      }
    };
    const touchedBy = ({ change }: ChangeRow) =>
      editsIn(board.id, change)
        .filter((edit) => edit.id !== WHOLE && isReal(edit))
        .slice(0, MAX_WHITEBOARD_TOUCHED)
        .flatMap((edit): WhiteboardTouched[] => {
          // As it is now, or as it was when it last went: that is newer than this change, so never let go of before it.
          const last = edit.after === null ? edit : historyOf(edit.id).findLast((each) => each.after === null);
          const item = asIs.was.get(edit.id) ?? (last === undefined ? undefined : snapshotOf(last));
          return item === undefined ? [] : [{ id: edit.id, what: edit.before === null ? 'added' : edit.after === null ? 'removed' : 'edited', kind: item.kind, name: itemName(item) }];
        });
    return rows.map((row) => toChange(row, row.change <= board.trimmed ? [] : touchedBy(row), canUndo(row)));
  };

  /**
   * Change `number`, just made, as the history lists it. Nothing is newer, so all it did stands, and its own edits say as
   * much as its items' whole histories: those would cost every write more, the longer they are.
   */
  const listedNow = (id: string, number: number, sources: Sources) => {
    const edits = new Map(editsIn(id, number).map((edit) => [edit.id, [edit]]));
    return listed(rowOf(id), [sql.change.get(id, number) as unknown as ChangeRow], sources, (itemId) => edits.get(itemId) ?? [])[0]!;
  };

  /** The last change `by` has read once it has made one without saying what it read: all of them only if all are its own. */
  const readBy = (board: WhiteboardRow, by: WhiteboardWho): number | null => (sql.others.get(board.id, keyOf(by)) === undefined ? rowOf(board.id).change : null);

  /**
   * Marks what `undo` left nothing of as undone by it, and what it did again as not undone: the change it undid, and all
   * that are joined to that by undos, as undoing an undo does its change again, or by an item it put back. What it had
   * to leave of a change can be undone yet, once nothing newer stands on it.
   */
  const markUndone = (board: WhiteboardRow, undo: number, items: Items) => {
    const undos = sql.undos.all(board.id) as unknown as ChangeRow[];
    const undid = new Map(undos.map((row) => [row.change, row.undoes!]));
    let first = undo;
    while (undid.has(first)) first = undid.get(first)!;
    // An undo is newer than what it undoes, so one pass finds them all.
    const joined = new Set([first]);
    for (const row of undos) if (joined.has(row.undoes!)) joined.add(row.change);
    const { trimmed } = rowOf(board.id);
    const historyOf = historiesOf(board);
    // An item it put back is there again for every change to that item.
    for (const edit of editsIn(board.id, undo)) if (edit.before === null) for (const { change } of historyOf(edit.id)) joined.add(change);
    for (const change of joined) {
      if (change <= trimmed) continue;
      const undone = allUndone(editsIn(board.id, change), items, historyOf);
      if (undone !== ((sql.change.get(board.id, change) as unknown as ChangeRow).undone_by !== null)) sql.undone.run(undone ? undo : null, board.id, change);
    }
  };

  return {
    list: (): Whiteboard[] => (sql.all.all() as unknown as WhiteboardRow[]).map(toWhiteboard),
    get: (id: string): Whiteboard => toWhiteboard(rowOf(id)),
    items: (id: string): WhiteboardItem[] => [...itemsOf(id).values()],

    /** Makes one. At the most there may be, one in no place that nothing was ever written on goes to make room: its id is `gone`. */
    add(title: unknown, huddle: string | null, by: WhiteboardWho): { made: Whiteboard; gone: string | null } {
      const checked = whiteboardTitle(title);
      let gone: string | null = null;
      if ((sql.count.get() as { n: number }).n >= MAX_WHITEBOARDS) {
        const empty = sql.emptiest.get(new Date(now().getTime() - JUST_MADE_MS).toISOString()) as { id: string } | undefined;
        if (empty === undefined) {
          throw invalidParams(`there are ${MAX_WHITEBOARDS} whiteboards, the most there may be: use one of them. One in no huddle and on no board goes after ${WHITEBOARD_KEPT_DAYS} days`);
        }
        gone = empty.id;
        sql.drop.run(gone);
      }
      const id = randomUUID();
      const at = now().toISOString();
      sql.add.run(id, checked, huddle, JSON.stringify(by), at, at, huddle === null ? at : null);
      return { made: toWhiteboard(rowOf(id)), gone };
    },

    /** Makes a whiteboard `huddle`'s tab, or none's. Its object on the board is the board's own to make and take. */
    setHuddle(id: string, huddle: string | null): Whiteboard {
      const row = rowOf(id);
      sql.place.run(huddle, huddle !== null || row.item_id !== null ? null : (row.unplaced_at ?? now().toISOString()), id);
      return toWhiteboard(rowOf(id));
    },

    drop: (id: string) => void sql.drop.run(id),

    history(id: string, sources: Sources, before: number = Number.MAX_SAFE_INTEGER): WhiteboardChange[] {
      return listed(rowOf(id), sql.history.all(id, before, WHITEBOARD_HISTORY_PAGE) as unknown as ChangeRow[], sources);
    },

    /** Applies `ops` as one change by `by`, who last read change `seen`. */
    change(id: string, by: WhiteboardWho, seen: number | undefined, ops: unknown, sources: Sources): Applied {
      if (!Array.isArray(ops) || ops.length === 0 || ops.length > MAX_WHITEBOARD_OPS) throw invalidParams(`ops must be 1 to ${MAX_WHITEBOARD_OPS} steps`);
      return transaction(db, () => {
        const board = rowOf(id);
        if (seen !== undefined && seen > board.change) throw invalidParams(`seen is ${seen}, but the last change to “${board.title}” is ${board.change}`);
        if (seen !== undefined && seen < board.trimmed) throw conflict(`“${board.title}” has changed too much since change ${seen}: read it again`);
        const draft = draftOf(board, by);
        const { items } = draft;
        const since = seen === undefined ? [] : (sql.editsSince.all(id, seen) as unknown as EditRow[]).map(toEdit);
        const theirs = since.filter((edit) => !same(edit.by, by));
        const theirsTo = new Map<string, Edit[]>();
        for (const edit of theirs) {
          const to = theirsTo.get(edit.id);
          if (to === undefined) theirsTo.set(edit.id, [edit]);
          else to.push(edit);
        }
        const names: Record<string, string> = {};
        const named = new Map<string, string>();
        const kept = new Map<string, Edit>();
        const putBack = new Set<string>();

        const find = (ref: string) => named.get(ref) ?? idOf(draft, ref);
        const { asked, parentOf } = checksIn(draft, find, sources);
        const needsSeen = (itemId: string, doing: string) => {
          if (seen === undefined && draft.was.has(itemId)) throw invalidParams(`${doing} needs seen: the last change you read of “${board.title}”, as reading it says`);
        };

        /**
         * The block `op` says an item was made from. Shapes made from a Mermaid block stand in for it, so its source must be
         * as this writer read it, with no shapes of someone else's in its place yet.
         */
        const newParent = (op: Data, kind: WhiteboardItemKind, self?: string): string | null => {
          const parent = parentOf(op.parent, kind, self);
          if (parent === null || kind !== 'shape' || items.get(parent)!.kind !== 'mermaid') return parent;
          const isMadeFrom = (item?: WhiteboardItem) => item?.kind === 'shape' && item.parent === parent;
          const doing = (edit: Edit): string | undefined => {
            if (edit.id === parent) return touched(edit).includes('data.source') ? 'changed the source of' : undefined;
            if (edit.id === WHOLE) return undefined;
            if (edit.after === null) return isMadeFrom(snapshotOf(edit)) ? 'removed shapes made from' : undefined;
            return edit.before === null && isMadeFrom(draft.was.get(edit.id)) ? 'made shapes from' : undefined;
          };
          const clash = theirs.findLast((edit) => doing(edit) !== undefined);
          if (clash === undefined) return parent;
          const what = doing(clash);
          throw conflict(`${whoName(clash.by)} ${what} item ${shortId(parent)} in change ${clash.change}, after the change you last read (${seen}). Nothing was changed: read it again first`);
        };

        const add = (op: Data) => {
          const kind = itemKindParam(op.kind);
          const itemId = op.id === undefined ? randomUUID() : stringParam(op, 'id');
          if (!CLIENT_ID.test(itemId) || itemId.length < MIN_REF) throw invalidParams(`an item id is letters, digits and -, ${MIN_REF} to 64`);
          if (items.has(itemId) || sql.used.get(itemId) !== undefined) throw invalidParams(`there is, or was, an item ${itemId}: give another id`);
          const geometry = geometryParams(op);
          if (kind === 'connector' && Object.keys(geometry).some((key) => key !== 'z')) throw invalidParams("a connector has no place or size: its ends' do");
          const checked = checkedItem(kind, op.data, undefined, geometry.x !== undefined || geometry.y !== undefined, asked);
          const placed = kind === 'connector' ? { x: 0, y: 0 } : { ...below(items), ...checked.at, ...geometry };
          if (Math.abs(placed.x) > BOARD_EXTENT || Math.abs(placed.y) > BOARD_EXTENT) throw invalidParams('there is no room left below everything: give it an x and y');
          const item: WhiteboardItem = {
            id: itemId,
            kind,
            width: 0,
            height: 0,
            z: Math.max(0, ...[...items.values()].map((each) => each.z)) + 1,
            rotation: 0,
            ...checked.size,
            ...geometry,
            x: placed.x,
            y: placed.y,
            parent: op.parent === undefined ? null : newParent(op, kind),
            data: checked.data,
            madeBy: by,
            madeAt: draft.at,
            changedBy: by,
            changedAt: draft.at,
            changed: draft.number,
            mark: null,
          };
          items.set(itemId, item);
          if (op.as === undefined) return;
          const as = stringParam(op, 'as');
          if (!CLIENT_ID.test(as) || named.has(as)) throw invalidParams('as names an item once in a change: letters, digits and -, at most 64');
          named.set(as, itemId);
          names[as] = itemId;
        };

        /** An item someone else removed since `seen`, put back as it was, with its connectors that went with it. */
        const restore = (itemId: string): WhiteboardItem => {
          const gone = theirsTo.get(itemId)?.findLast((edit) => edit.after === null);
          const last = editsOf(board, itemId).at(-1);
          if (gone === undefined || last === undefined || last.change !== gone.change || last.after !== null) {
            throw conflict(
              last === undefined || last.after !== null
                ? `item ${shortId(itemId)} is removed earlier in this change`
                : `item ${shortId(itemId)} was removed by ${whoName(last.by)} in change ${last.change}: undo that change to bring it back`,
            );
          }
          if (pictureGone(gone)) throw conflict(`item ${shortId(itemId)} was removed by ${whoName(gone.by)} in change ${gone.change}, and its picture is gone: add the image again`);
          const mark = (edit: Edit): WhiteboardMark => ({ what: 'removed', by: edit.by, at: edit.at, change: draft.number });
          const item = { ...snapshotOf(gone), mark: mark(gone) };
          items.set(itemId, item);
          putBack.add(itemId);
          for (const edit of theirs) {
            if (edit.after !== null || items.has(edit.id) || edit.id === WHOLE) continue;
            const connector = snapshotOf(edit);
            if (connector.kind !== 'connector' || !endsOf(connector).includes(itemId) || !endsOf(connector).every((end) => items.has(end))) continue;
            if (editsOf(board, edit.id).at(-1)?.change !== edit.change) continue;
            items.set(edit.id, { ...connector, mark: mark(edit) });
            putBack.add(edit.id);
          }
          return item;
        };

        const edit = (op: Data) => {
          const itemId = find(stringParam(op, 'id'));
          needsSeen(itemId, 'an edit');
          if (seen === undefined && !items.has(itemId)) throw invalidParams(`item ${shortId(itemId)} was removed from “${board.title}”`);
          const item = items.get(itemId) ?? restore(itemId);
          const geometry = geometryParams(op);
          if (item.kind === 'connector' && Object.keys(geometry).some((key) => key !== 'z')) throw invalidParams("a connector has no place or size: move its ends' items");
          const checked = op.data === undefined ? { data: item.data } : checkedItem(item.kind, op.data, item.data, true, asked);
          const parent = op.parent === undefined || op.parent === item.parent ? item.parent : newParent(op, item.kind, itemId);
          const next = { ...item, ...checked.size, ...geometry, parent, data: checked.data };
          // Two writers on one field: the second is told, rather than writing over words it never read.
          const wanted = difference(item, next);
          const fields = new Set([...Object.keys(wanted.before), ...Object.keys(wanted.after)].filter(isContent));
          const clash = theirsTo.get(itemId)?.findLast((each) => each.after !== null && touched(each).some((key) => fields.has(key) || fields.has(PAIRED[key] ?? key)));
          if (clash !== undefined) {
            const what = touched(clash).filter((key) => fields.has(key) || fields.has(PAIRED[key] ?? key)).map((key) => key.replace(/^data\./, '')).join(', ');
            throw conflict(`${whoName(clash.by)} changed the ${what} of item ${shortId(itemId)} in change ${clash.change}, after the change you last read (${seen}). Nothing was changed: read it again, then give yours with what it says now in mind`);
          }
          const cleared = next.mark !== null && !putBack.has(itemId) && seen !== undefined && seen >= next.mark.change;
          items.set(itemId, cleared ? { ...next, mark: null } : next);
        };

        const remove = (op: Data) => {
          const itemId = find(stringParam(op, 'id'));
          if (!items.has(itemId)) return;
          needsSeen(itemId, 'a remove');
          const joined = connectorsOn(items, itemId);
          // What someone else did to it, or joined to it, that this writer has not read.
          const unread = [itemId, ...joined.map((each) => each.id)].flatMap((each) => theirsTo.get(each) ?? []).findLast((each) => isReal(each));
          if (unread !== undefined) {
            kept.set(itemId, unread);
            draft.marks.set(itemId, { what: 'kept', by, at: draft.at, change: draft.number });
            items.set(itemId, { ...items.get(itemId)! });
            return;
          }
          for (const each of [itemId, ...joined.map((connector) => connector.id)]) items.delete(each);
        };

        const rename = (op: Data) => {
          if (seen === undefined) throw invalidParams(`a rename needs seen: the last change you read of “${board.title}”, as reading it says`);
          const title = whiteboardTitle(op.title);
          const clash = theirsTo.get(WHOLE)?.at(-1);
          if (clash !== undefined && title !== draft.title) throw conflict(`${whoName(clash.by)} renamed it “${board.title}” in change ${clash.change}, after the change you last read (${seen}). Nothing was changed`);
          draft.title = title;
        };

        const steps: Record<string, (op: Data) => void> = { add, edit, remove, rename };
        ops.forEach((op: unknown, index) => {
          const step = isObject(op) && typeof op.op === 'string' && Object.hasOwn(steps, op.op) ? steps[op.op] : undefined;
          if (step === undefined) throw invalidParams(`step ${index + 1}: op must be add, edit, remove or rename`);
          try {
            step(op as Data);
          } catch (error) {
            // Which of many was wrong, as nothing of a refused change is applied.
            if (error instanceof RpcMethodError && ops.length > 1) throw new RpcMethodError(error.code, `step ${index + 1}: ${error.message}`);
            throw error;
          }
        });
        for (const each of [...kept.keys()]) if (!items.has(each)) kept.delete(each);

        const saved = save(draft, { kept: kept.size });
        const latest = new Map(theirs.filter((each) => each.id !== WHOLE).map((each) => [each.id, each]));
        const other = (itemId: string, by_: Edit): WhiteboardOther => ({ id: itemId, item: items.get(itemId) ?? null, by: by_.by, change: by_.change });
        return {
          result: {
            whiteboard: toWhiteboard(rowOf(id)),
            change: saved.change,
            seen: seen === undefined ? readBy(board, by) : rowOf(id).change,
            items: saved.items.map((each) => items.get(each)!),
            removed: saved.removed,
            names,
            kept: [...kept].map(([itemId, each]) => other(itemId, each)),
            putBack: [...putBack].filter((each) => items.has(each)),
            others: [...latest].filter(([itemId]) => !kept.has(itemId)).map(([itemId, each]) => other(itemId, each)),
            retitledBy: theirsTo.get(WHOLE)?.at(-1)?.by ?? null,
            left: [],
            dropped: saved.dropped,
          },
          change: saved.change === null ? null : listedNow(id, saved.change, sources),
        };
      });
    },

    /** Undoes change `number` as one by `by`, leaving alone what was changed since. */
    undo(id: string, by: WhiteboardWho, number: number, sources: Sources): Applied {
      return transaction(db, () => {
        const board = rowOf(id);
        const row = sql.change.get(id, number) as ChangeRow | undefined;
        if (row === undefined) throw invalidParams(`“${board.title}” has no change ${number}: its history lists them`);
        if (row.undone_by !== null) throw invalidParams(`change ${number} was undone already, by change ${row.undone_by}`);
        if (row.change <= board.trimmed) throw invalidParams(`change ${number} is too old to undo: what it did is no longer kept`);
        const draft = draftOf(board, by);
        const left = undoIn(draft, number, historiesOf(board), sources);
        const saved = save(draft, { undoes: number, kept: 0 });
        if (saved.change === null) throw conflict([`nothing of change ${number} is left to undo`, ...left.slice(0, 5).map((each) => each.why)].join('. '));
        markUndone(board, saved.change, draft.items);
        return {
          result: {
            whiteboard: toWhiteboard(rowOf(id)),
            change: saved.change,
            seen: readBy(board, by),
            items: saved.items.map((each) => draft.items.get(each)!),
            removed: saved.removed,
            names: {},
            kept: [],
            putBack: [],
            others: [],
            retitledBy: null,
            left,
            dropped: saved.dropped,
          },
          change: listedNow(id, saved.change, sources),
        };
      });
    },
  };
}

/** Where an item added without a place goes: under everything there, in line with its left edge. */
function below(items: Items): { x: number; y: number } {
  const placed = [...items.values()].filter((item) => item.kind !== 'connector');
  if (placed.length === 0) return { x: 0, y: 0 };
  return { x: Math.min(...placed.map((item) => item.x)), y: Math.max(...placed.map((item) => item.y + item.height)) + ADD_GAP };
}
