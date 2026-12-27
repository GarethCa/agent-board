// Undoing one change of a whiteboard alone (ADR-0035): each thing it did is taken back only where no one has
// changed that since, so an undo never loses another writer's work.
import type { WhiteboardChanged, WhiteboardItem, WhiteboardWho } from './protocol.ts';
import { RpcMethodError } from './rpc.ts';
import { connectorsOn, isReal, PAIRED, pictureGone, same, shortId, snapshotOf, touched, WHOLE, withFields, type Data, type Draft, type Edit, type Items } from './whiteboard-edits.ts';
import { whoName } from './who.ts';

/** An item's edits, oldest first. */
export type HistoryOf = (itemId: string) => Edit[];

/** An item being there at all, among its fields. */
const THERE = '';

/** A field as a message names it. */
const plain = (key: string) => key.replace(/^data\./, '');

/** What a change did to each field: whose work it was before, and whose after. */
type Moves = Map<string, { from: number | undefined; to: number | undefined }>;

interface Work {
  /** The change each field's value is the work of; none for a field that is as the item was made, or as the kept history found it. */
  stands: Map<string, number>;
  /** By change, oldest first. */
  moves: Map<number, Moves>;
}

/** The work in each history read: one is replayed once, however many of its changes are asked about. */
const worked = new WeakMap<Edit[], Work>();

/**
 * Whose work each field of an item is, from its `history`, oldest first. An undo hands a field back to whoever's it was
 * before, and only the fields it took back: what it left alone is still the work of the change it undid.
 */
function workIn(history: Edit[]): Work {
  const known = worked.get(history);
  if (known !== undefined) return known;
  const stands: Work['stands'] = new Map();
  const moves: Work['moves'] = new Map();
  for (const edit of history) {
    const undone = edit.undoes === null ? undefined : moves.get(edit.undoes);
    const comesOrGoes = edit.before === null || edit.after === null;
    const fields = edit.after === null ? [] : touched(edit);
    // An item that an undo puts back or takes away again is as it was before, in every field the undone change gave it.
    const keys = !comesOrGoes ? fields : undone?.has(THERE) ? [...undone.keys()] : [THERE, ...fields];
    const moved: Moves = new Map();
    for (const key of keys) {
      const back = comesOrGoes && !undone?.has(THERE) ? undefined : undone?.get(key);
      const to = back === undefined ? edit.change : back.from;
      moved.set(key, { from: stands.get(key), to });
      if (to === undefined) stands.delete(key);
      else stands.set(key, to);
    }
    moves.set(edit.change, moved);
  }
  const work = { stands, moves };
  worked.set(history, work);
  return work;
}

/** Whose work each field was just after `change`, as `stands` says it is now. */
function stoodAfter(change: number, moves: Work['moves']): Work['stands'] {
  const stood: Work['stands'] = new Map();
  for (const [number, moved] of moves) {
    if (number > change) break;
    for (const [key, { to }] of moved) {
      if (to === undefined) stood.delete(key);
      else stood.set(key, to);
    }
  }
  return stood;
}

/** What has become of what `edit` did, from its item's `history`: for each field, whether it stands, was undone, or was changed since, and by which edit. */
function sinceEdit(edit: Edit, history: Edit[]) {
  const { stands, moves } = workIn(history);
  const did = moves.get(edit.change)!;
  return {
    standing: (key: string) => stands.get(key) === did.get(key)?.to,
    undone: (key: string) => stands.get(key) === did.get(key)?.from,
    /** The fields that are not as they were just after `edit`. */
    changed: () => {
      const stood = stoodAfter(edit.change, moves);
      return [...new Set([...stands.keys(), ...stood.keys()])].filter((key) => stands.get(key) !== stood.get(key));
    },
    /** Whose work the latest of `keys` is now: the change that wrote it, or the last to touch it when that was before `edit`. */
    by: (keys: string[]) => {
      const last = keys.map((key) => {
        const author = stands.get(key);
        return author !== undefined && author > edit.change ? author : Math.max(...[...moves].filter(([, moved]) => moved.has(key)).map(([change]) => change));
      });
      const by = history.find((each) => each.change === Math.max(...last));
      return by === undefined || by.change === edit.change ? 'since' : `by ${whoName(by.by)} in change ${by.change}`;
    },
  };
}

/**
 * Takes `edits`, all of one change, back in `draft`, and says what it left as it is, each with why. `historyOf` gives an
 * item's edits, oldest first. `check` throws for an item a write would be refused, its parent too if it `givesParent`.
 */
export function takeBack(draft: Draft, edits: Edit[], historyOf: HistoryOf, check: (item: WhiteboardItem, givesParent: boolean) => void): WhiteboardChanged['left'] {
  const { items } = draft;
  const left: WhiteboardChanged['left'] = [];
  const leave = (id: string, why: string) => void left.push({ id, why: `item ${shortId(id)} ${why}` });

  /** Why `item` can't be as an undo would have it, if a write couldn't make it so. */
  const refused = (item: WhiteboardItem, givesParent: boolean): string | undefined => {
    try {
      check(item, givesParent);
      return undefined;
    } catch (error) {
      if (error instanceof RpcMethodError) return error.message;
      throw error;
    }
  };

  const sinceOf = (edit: Edit) => sinceEdit(edit, historyOf(edit.id));

  /** The edit that last said item `child` was made from its block. */
  const linkOf = (child: WhiteboardItem): Edit | undefined => {
    const history = historyOf(child.id);
    const { stands } = workIn(history);
    const linked = stands.get('parent') ?? stands.get(THERE);
    return history.find((each) => each.change === linked);
  };

  /** What was there before anything is taken back. */
  const were = [...items.values()];
  /**
   * What someone else than who undoes has made of Mermaid block `blockId` since `change`, if it stands and shows: a new
   * source, or shapes. A block that other shapes hid all along shows nothing that one more could cover.
   */
  const remadeSince = (blockId: string, change: number): string | undefined => {
    const isTheirs = (edit?: Edit): edit is Edit => edit !== undefined && edit.change > change && !same(edit.by, draft.by);
    const links = were.filter(({ kind, parent }) => kind === 'shape' && parent === blockId).map(linkOf);
    if (!links.every(isTheirs)) return undefined;
    const history = historyOf(blockId);
    const source = history.find((each) => each.change === workIn(history).stands.get('data.source'));
    if (isTheirs(source)) return `${whoName(source.by)} changed the source of item ${shortId(blockId)} in change ${source.change}`;
    const [made] = links;
    return made && `${whoName(made.by)} made shapes from item ${shortId(blockId)} in change ${made.change}`;
  };
  const remade = new Map<string, string | undefined>();

  /** Why shape `item` can't be given its Mermaid block back, which it would hide: a write by one who had not read what became of that is refused too. */
  const whyApart = ({ kind, parent }: WhiteboardItem, { change }: Edit): string | undefined => {
    if (kind !== 'shape' || parent === null || items.get(parent)?.kind !== 'mermaid') return undefined;
    if (!remade.has(parent)) remade.set(parent, remadeSince(parent, change));
    return remade.get(parent);
  };
  /** The blocks whose shapes did not come back. */
  const shown = new Set<string | null>();

  const putBack = (edit: Edit) => {
    const since = sinceOf(edit);
    if (since.undone(THERE)) return;
    if (items.has(edit.id)) return leave(edit.id, 'is back already');
    if (!since.standing(THERE)) return leave(edit.id, `was removed again ${since.by([THERE])}`);
    if (pictureGone(edit)) return leave(edit.id, "can't come back: its picture is gone, let go to make room for newer ones");
    // Its block may have gone before it did: it comes back as it was.
    const item = { ...snapshotOf(edit), mark: null };
    const apart = whyApart(item, edit);
    if (apart !== undefined) shown.add(item.parent);
    const why = apart ?? refused(item, false);
    if (why !== undefined) return leave(edit.id, `can't come back: ${why}`);
    items.set(edit.id, item);
  };

  const changeBack = (edit: Edit) => {
    const item = items.get(edit.id);
    const before = edit.before!;
    const since = sinceOf(edit);
    if (item === undefined) return leave(edit.id, `was removed ${since.by([THERE])}`);
    const did = touched(edit);
    /** Whether a field can go back by the one it goes with: that goes back too, has already, or is as `edit` found it and left it. */
    const pairAllows = (pair: string) => (did.includes(pair) ? since.standing(pair) || since.undone(pair) : !since.changed().includes(pair));
    const fields: Data = {};
    const changed: string[] = [];
    for (const key of did) {
      if (since.undone(key)) continue;
      const pair = PAIRED[key];
      if (since.standing(key) && (pair === undefined || pairAllows(pair))) fields[key] = before[key];
      else changed.push(key);
    }
    const whose = changed.flatMap((key) => [key, PAIRED[key] ?? key]);
    if (changed.length > 0) leave(edit.id, `had its ${changed.map(plain).join(', ')} changed ${since.by(whose)}`);
    if (Object.keys(fields).length === 0) return;
    if (shown.has(edit.id)) return leave(edit.id, 'stays as it is, as the shapes made from it do not come back');
    const unfit = (next: WhiteboardItem, givesParent: boolean) => refused(next, givesParent) ?? (givesParent ? whyApart(next, edit) : undefined);
    // All of it; or, where a write of it all would be refused, each field that would not be, with the one it goes with.
    const all = withFields(item, fields);
    if (unfit(all, 'parent' in fields) === undefined) return void items.set(edit.id, all);
    let next = item;
    const rest = new Set(Object.keys(fields));
    for (const key of rest) {
      const together = [key, PAIRED[key]].filter((each): each is string => each !== undefined && rest.delete(each));
      const given = withFields(next, Object.fromEntries(together.map((each) => [each, fields[each]])));
      const why = unfit(given, key === 'parent');
      if (why === undefined) next = given;
      else leave(edit.id, `can't have its ${together.map(plain).join(', ')} back: ${why}`);
    }
    items.set(edit.id, next);
  };

  /** Why a line that would go with the item it joins must stay: someone else made it, or their work on it stands. */
  const whyLineStays = (line: WhiteboardItem, by: WhiteboardWho): string | undefined => {
    if (!same(line.madeBy, by)) return `of ${whoName(line.madeBy)}`;
    const history = historyOf(line.id);
    if (history[0]?.before !== null) return 'whose older changes are no longer kept';
    const standing = new Set(workIn(history).stands.values());
    const theirs = history.findLast((each) => standing.has(each.change) && !same(each.by, by));
    return theirs === undefined ? undefined : `changed by ${whoName(theirs.by)} in change ${theirs.change}`;
  };

  /** Why a block `edit` added must stay for an item made from it: someone else has said since that it was. */
  const whyBlockStays = (child: WhiteboardItem, edit: Edit): string | undefined => {
    const link = linkOf(child);
    if (link === undefined || link.change <= edit.change || same(link.by, edit.by)) return undefined;
    return `made from it by ${whoName(link.by)} in change ${link.change}`;
  };

  const takeAway = (edit: Edit) => {
    const item = items.get(edit.id);
    if (item === undefined) return;
    const since = sinceOf(edit);
    const changed = since.changed();
    if (changed.length > 0) return leave(edit.id, `was changed ${since.by(changed)}`);
    const joined = connectorsOn(items, edit.id);
    for (const line of joined) {
      const why = whyLineStays(line, edit.by) ?? (left.some(({ id }) => id === line.id) ? `of ${whoName(line.madeBy)}` : undefined);
      if (why !== undefined) return leave(edit.id, `is joined by line ${shortId(line.id)}, ${why}`);
    }
    for (const child of items.values()) {
      if (child.parent !== edit.id) continue;
      const why = whyBlockStays(child, edit) ?? (left.some(({ id }) => id === child.id) ? `of ${whoName(child.madeBy)}` : undefined);
      if (why !== undefined) return leave(edit.id, `is used by item ${shortId(child.id)}, ${why}`);
    }
    for (const each of [edit.id, ...joined.map((connector) => connector.id)]) items.delete(each);
  };

  const ofItems = edits.filter((edit) => edit.id !== WHOLE);
  const isConnector = (edit: Edit) => (edit.before === null ? items.get(edit.id) : snapshotOf(edit))?.kind === 'connector';
  // What a connector joins is there before it comes back, and it is gone before what it joins goes.
  const removed = ofItems.filter((edit) => edit.after === null);
  for (const edit of removed.filter((each) => !isConnector(each))) putBack(edit);
  for (const edit of removed.filter(isConnector)) putBack(edit);
  for (const edit of ofItems) if (edit.before !== null && edit.after !== null && isReal(edit)) changeBack(edit);
  const added = ofItems.filter((edit) => edit.before === null);
  // And an item made from a block goes, or is left, before its block: one left keeps its block.
  const madeFromBlock = (edit: Edit) => (items.get(edit.id)?.parent ?? null) !== null;
  const [lines, others] = [added.filter(isConnector), added.filter((each) => !isConnector(each))];
  for (const edit of [...lines, ...others.filter(madeFromBlock), ...others.filter((each) => !madeFromBlock(each))]) takeAway(edit);

  const title = edits.find((edit) => edit.id === WHOLE);
  if (title !== undefined) {
    const since = sinceOf(title);
    if (since.standing('title')) draft.title = title.before!.title as string;
    else if (!since.undone('title')) left.push({ id: null, why: `it was renamed ${since.by(['title'])}` });
  }
  return left;
}

/** Whether nothing is left of the change that made `edits`, on a whiteboard that holds `items`: each thing it did is undone, or gone. */
export const allUndone = (edits: Edit[], items: Items, historyOf: HistoryOf): boolean =>
  edits.every((edit) => {
    if (edit.before === null) return !items.has(edit.id);
    const since = sinceEdit(edit, historyOf(edit.id));
    return (edit.after === null ? [THERE] : touched(edit)).every(since.undone);
  });
