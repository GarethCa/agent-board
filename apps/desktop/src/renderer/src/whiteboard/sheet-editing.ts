// What the user draws on an open whiteboard: shown at once, saved in order, and undone a step at a time. Others may be
// drawing on it too, so a save says what the user had seen, and one that would lose someone's work is told to them
// instead. No React here, so it is unit-tested.
import { MAX_WHITEBOARD_OPS } from '@agent-board/daemon/protocol';
import type { WhiteboardChanged, WhiteboardItem, WhiteboardItemFields, WhiteboardOp, WhiteboardView, WhiteboardWho } from '@agent-board/daemon/protocol';
import type { WhiteboardsApi } from '../../../preload/api';
import { ipcErrorMessage } from '../../../shared/errors';
import { standIns, stillApart, stillShapes } from './mermaid-shapes';

/** Something to tell the user: what came of a save or an undo that isn't what they drew. */
export interface SheetNews {
  message: string;
  tone: 'info' | 'error';
  /** What it is about: it takes the place of what was said about the same, and is put away by `unsay`. */
  about?: string;
  /** Saves theirs after all, over what was changed meanwhile. */
  useMine?: () => void;
  /** Saves it once more, as nothing of anyone's was in the way. */
  tryAgain?: () => void;
  /** The user closed it, and so gives up what it offered. Taking its offer may count as closing it, and may come after. */
  closed?: () => void;
}

/** What to say of a save in place of the usual. */
export interface SaveWords {
  /** Why it was refused, when someone else changed what it was about: it is then given up, with no offer to save it after all. */
  clash?(message: string): string;
  /** Says what came of it, once saved; false leaves that to the usual words. */
  tell?(changed: WhiteboardChanged): boolean;
}

/** A save on its way: drawn on top of what the daemon last said until that has it. */
interface Pending {
  steps: Step[];
  /** The change it became, once known. */
  change?: number;
}
/** One op, with what it made of an item: the same item again gives the same one, so it isn't drawn again. */
interface Step {
  op: WhiteboardOp;
  made: WeakMap<WhiteboardItem, WhiteboardItem>;
  added?: WhiteboardItem;
}

/** An op with the last change it may be saved over: one the user has seen, or was told is in its way. */
interface Kept {
  op: WhiteboardOp;
  over: number;
  /** Whose change it was refused for, and would be saved over: its message names them. */
  whose?: string;
}
/** What the daemon refused to save, kept for the user to save after all. */
interface Refused {
  kept: Kept[];
}
/** An item being typed in: what the user had seen as it began, and the fields they have since chosen to save over more. */
interface Typing {
  seen: number;
  key: string;
  told: Map<string, number>;
}

/** What one ⌘Z takes back: the changes made as one, oldest first. */
interface UndoStep {
  changes: number[];
  key?: string | undefined;
  /** How many of its saves are still on their way. */
  waiting: number;
  /** The items it added. */
  added: Set<string>;
  /** Every item it has to do with: a connector's ends too. */
  about: Set<string>;
}

const USER: WhiteboardWho = { kind: 'user' };
const nameOf = (who: WhiteboardWho | undefined): string => (who === undefined ? 'Someone else' : who.kind === 'user' ? 'You' : who.name);

/** The ids an op is about: its item, and for a connector the two it joins. */
const idsOf = (op: WhiteboardOp): string[] => {
  if (op.op === 'rename') return [];
  const ends = op.op === 'remove' ? [] : [op.data?.from, op.data?.to].map((end) => (end as { id?: string } | undefined)?.id);
  return [op.id, ...ends].filter((id) => id !== undefined);
};

const joins = (item: WhiteboardItem, id: string): boolean =>
  item.kind === 'connector' && [item.data.from, item.data.to].some((end) => (end as { id?: string } | undefined)?.id === id);

const PLACE = ['x', 'y', 'width', 'height', 'z', 'rotation', 'parent'] as const;
/** The fields of its place an op gives. */
const placeIn = (op: WhiteboardItemFields): Partial<WhiteboardItem> => Object.fromEntries(PLACE.filter((key) => op[key] !== undefined).map((key) => [key, op[key]]));

/** `items` with a step drawn on them. Again on items that already have it, it changes nothing. */
function drawn(items: readonly WhiteboardItem[], step: Step): readonly WhiteboardItem[] {
  const { op } = step;
  switch (op.op) {
    case 'rename':
      return items;
    case 'remove':
      return items.filter((item) => item.id !== op.id && !joins(item, op.id));
    case 'add': {
      if (items.some((item) => item.id === op.id)) return items;
      const { id = '', kind, data = {} } = op;
      const at = new Date().toISOString();
      step.added ??= {
        id, kind, x: 0, y: 0, width: 0, height: 0, rotation: 0, parent: null, z: Math.max(0, ...items.map((item) => item.z)) + 1, ...placeIn(op), data,
        madeBy: USER, madeAt: at, changedBy: USER, changedAt: at, changed: 0, mark: null,
      };
      return [...items, step.added];
    }
    case 'edit': {
      let moved = false;
      const next = items.map((item) => {
        if (item.id !== op.id) return item;
        let made = step.made.get(item);
        if (made === undefined) step.made.set(item, (made = { ...item, ...placeIn(op), data: { ...item.data, ...op.data } }));
        moved = made.z !== item.z;
        return made;
      });
      return moved ? next.sort((a, b) => a.z - b.z) : next;
    }
  }
}

type EditOp = Extract<WhiteboardOp, { op: 'edit' }>;
const EDIT_PLACE = [...PLACE, 'data'] as const;
/** The fields an edit gives. */
const fieldsOf = (op: EditOp): string[] => [...PLACE.filter((key) => op[key] !== undefined), ...Object.keys(op.data ?? {})];

/** `op` without what `later` has said since; undefined when that is all of it. */
function without(op: WhiteboardOp, later: WhiteboardOp): WhiteboardOp | undefined {
  if (op.op === 'rename' || later.op === 'rename' || op.id !== later.id) return op;
  if (later.op !== 'edit' || op.op !== 'edit') return undefined;
  const data = Object.fromEntries(Object.entries(op.data ?? {}).filter(([key]) => later.data === undefined || !(key in later.data)));
  const place = placeIn(op);
  for (const key of PLACE) if (later[key] !== undefined) delete place[key];
  const left = { op: 'edit', id: op.id, ...place, ...(Object.keys(data).length > 0 && { data }) } as EditOp;
  return EDIT_PLACE.some((key) => left[key] !== undefined) ? left : undefined;
}
/** `kept` without what any of `later` has said since. */
const leftOf = (kept: readonly Kept[], later: readonly WhiteboardOp[]): Kept[] =>
  kept.flatMap((each) => {
    const left = later.reduce<WhiteboardOp | undefined>((rest, op) => rest && without(rest, op), each.op);
    return left === undefined ? [] : [{ ...each, op: left }];
  });

/** `op` in parts, each with the change it may be saved over: what `told` says of a field, and `seen` for the rest. */
function partsOf(op: WhiteboardOp, seen: number, told: (field: string) => number | undefined): Kept[] {
  if (op.op !== 'edit') return [{ op, over: seen }];
  const parts = new Map<number, EditOp>();
  const add = (field: string, more: (part: EditOp) => Partial<EditOp>) => {
    const over = Math.max(seen, told(field) ?? 0);
    const part = parts.get(over) ?? { op: 'edit', id: op.id };
    parts.set(over, { ...part, ...more(part) });
  };
  for (const key of PLACE) if (op[key] !== undefined) add(key, () => ({ [key]: op[key] }));
  for (const [key, value] of Object.entries(op.data ?? {})) add(key, (part) => ({ data: { ...part.data, [key]: value } }));
  return parts.size > 1 ? [...parts].map(([over, part]) => ({ op: part, over })) : [{ op, over: [...parts.keys()][0] ?? seen }];
}

/** `kept` as the saves it takes, in its order: each over one change, and no more than the daemon takes at once. */
function savesOf(kept: readonly Kept[]): { ops: WhiteboardOp[]; over: number }[] {
  const saves: { ops: WhiteboardOp[]; over: number }[] = [];
  for (const { op, over } of kept) {
    const last = saves.at(-1);
    if (last?.over === over && last.ops.length < MAX_WHITEBOARD_OPS) last.ops.push(op);
    else saves.push({ ops: [op], over });
  }
  return saves;
}

/** Whether the daemon refused a save as someone else changed the same. */
const isClash = (message: string): boolean => /after the change you last read/.test(message);
/** A colour and its slot say one thing: whoever changed one changed the other. */
const oneField = (field: string): string => field.replace(/Slot$/, '');
/** What a clash names: who changed which fields of what item, in what change. It names one, though there may be more. */
function clashOf(message: string): { by: string; fields: Set<string>; item: string; change: number } | undefined {
  const [, by, fields, item, change] = /^(?:step \d+: )?(.+) changed the (.+) of item (\S+) in change (\d+), after the change you last read/.exec(message) ?? [];
  return by === undefined ? undefined : { by, fields: new Set(fields!.split(', ').map(oneField)), item: item!, change: Number(change) };
}
/** `ops`, refused with `message`, each part with what it may be saved over next: only what `message` names is raised. `someone` is who, when it names nobody. */
function keptOf(ops: readonly WhiteboardOp[], seen: number, message: string, now: number, someone: string): Kept[] {
  const asSeen = ops.map((op) => ({ op, over: seen }));
  if (!isClash(message)) return asSeen;
  const clash = clashOf(message);
  const parts = ops.flatMap((op) =>
    partsOf(op, seen, (field) => (clash !== undefined && op.op === 'edit' && op.id.startsWith(clash.item) && clash.fields.has(oneField(field)) ? clash.change : undefined)),
  );
  if (parts.some(({ over }) => over > seen)) return parts.map((part) => (part.over > seen ? { ...part, whose: clash!.by } : part));
  // It names no field of these. The change that was in the way may not have been heard of yet.
  const over = Math.max(now, Number(/in change (\d+), after the change/.exec(message)?.[1] ?? 0));
  return ops.map((op) => ({ op, over, whose: clash?.by ?? someone }));
}
const named = new Intl.ListFormat('en-GB');

/** The connection to the daemon went, so whether it did what was asked isn't known. */
const isDropped = (message: string): boolean => /daemon connection closed$|no agent-board daemon answered/.test(message);
/** Why the daemon has nothing to undo of a change. */
const isUndone = (message: string): boolean => /left to undo|undone already|too old to undo/.test(message);
/** How long before a daemon out of reach is asked again. */
const AGAIN_MS = 1_000;
/** How many times a save or an undo is sent when the connection drops on it each time: it may be what drops it. */
const MAX_SENDS = 5;

/**
 * The change that `ops`, sent when `before` was the last one, became, going by what `view` now has; undefined when they
 * were not done. An add or an edit of the user's own tells by the number it left; removes alone, by all being gone.
 */
function landedAs(ops: readonly WhiteboardOp[], before: number, view: WhiteboardView): { change: number | undefined } | undefined {
  const there = new Map(view.items.map((item) => [item.id, item]));
  const added = ops.filter((op) => op.op === 'add' && op.id !== undefined && there.has(op.id));
  const own = ops.flatMap((op) => {
    const item = op.op === 'rename' || op.id === undefined ? undefined : there.get(op.id);
    return item !== undefined && item.changedBy.kind === 'user' && item.changed > before ? [item.changed] : [];
  });
  const gone = ops.every((op) => op.op === 'remove' && !there.has(op.id)) && view.whiteboard.change > before;
  if (added.length === 0 && own.length === 0 && !gone) return undefined;
  return { change: own.length > 0 ? Math.max(...own) : view.whiteboard.change === before + 1 ? before + 1 : undefined };
}

export interface SheetEditingOptions {
  id: string;
  api: Pick<WhiteboardsApi, 'change' | 'undo' | 'read'>;
  /** Called when what there is to draw has changed. */
  show(): void;
  say(news: SheetNews): void;
  /** Puts away what was said about `about`. */
  unsay(about: string): void;
  /** Waits before asking a daemon out of reach again. */
  pause?(): Promise<unknown>;
}

export function createSheetEditing({ id, api, show, say, unsay, pause = () => new Promise((done) => setTimeout(done, AGAIN_MS)) }: SheetEditingOptions) {
  let view: WhiteboardView | undefined;
  let pending: readonly Pending[] = [];
  let items: readonly WhiteboardItem[] = [];
  /** Saves and undos go one at a time, in the order they were made. */
  let queue: Promise<void> = Promise.resolve();
  const undos: UndoStep[] = [];
  /** Another list once something new is drawn: a step put back on the old one is forgotten with it. */
  let redos: UndoStep[] = [];
  /** The items being typed in, with what the user had seen as each began. */
  const typing = new Map<string, Typing>();
  let typed = 0;
  /** The last change made here: the sheet may not have heard of it yet. */
  let own = 0;
  /** Items whose add was refused: what was drawn on them meanwhile is kept with it. */
  const lost = new Set<string>();
  /** What was refused, by what it is about: nothing drawn or typed is lost with it. */
  const refused = new Map<string, Refused>();

  const now = () => view?.whiteboard.change ?? 0;

  const draw = () => {
    items = pending.reduce<readonly WhiteboardItem[]>((all, each) => each.steps.reduce(drawn, all), view?.items ?? []);
    show();
  };
  const settle = (done?: Pending) => {
    pending = pending.filter((each) => each !== done && (each.change === undefined || each.change > now()));
    draw();
  };

  /** Who changed one of `ids` since `seen`, if the sheet has heard. */
  const whoChanged = (ids: readonly string[], seen: number): WhiteboardWho | undefined =>
    view?.items.find((item) => ids.includes(item.id) && item.changed > seen && item.changedBy.kind === 'agent')?.changedBy;

  const take = (next: WhiteboardView) => {
    view = next;
    // One thought refused that is there after all: what is drawn on it now can be saved.
    if (lost.size > 0) for (const item of next.items) lost.delete(item.id);
    settle();
  };

  const forget = (about: string) => {
    if (refused.delete(about)) unsay(about);
  };
  /** `ops` have been saved: what was refused of the same is older, and no longer offered. */
  const outdate = (ops: readonly WhiteboardOp[]) => {
    for (const [about, each] of [...refused]) {
      each.kept = leftOf(each.kept, ops);
      if (each.kept.length === 0) forget(about);
    }
  };
  /** Keeps `op`, drawn on something whose add was refused, with that add: they are saved together, or given up together. */
  const hold = (op: WhiteboardOp, over: number) => {
    const ids = idsOf(op);
    const [about, mine] = [...refused].find(([, { kept }]) => kept.some((each) => each.op.op === 'add' && each.op.id !== undefined && ids.includes(each.op.id))) ?? [];
    if (op.op === 'add' && op.id !== undefined) lost.add(op.id);
    // Given up already.
    if (about === undefined || mine === undefined) return;
    if (op.op !== 'remove') {
      mine.kept = [...mine.kept.flatMap((each) => (each.op.op === 'add' ? [each] : leftOf([each], [op]))), { op, over }];
      return;
    }
    // What was joined to it goes too, and what was done to that.
    const gone = new Set([op.id]);
    mine.kept = mine.kept.filter((each) => {
      if (!idsOf(each.op).some((id) => gone.has(id))) return true;
      if (each.op.op === 'add' && each.op.id !== undefined) gone.add(each.op.id);
      return false;
    });
    if (mine.kept.length === 0) forget(about);
  };
  /**
   * Says that `ops` were not saved, and offers to save them after all: one message for the same things, with the latest of
   * each, that names everyone whose change it would be saved over. Only what someone changed meanwhile, and the user is told
   * of, is ever saved over: anything else that is in the way is refused again, and told of then.
   */
  const refuse = (ops: readonly WhiteboardOp[], seen: number, message: string, words?: SaveWords) => {
    const ids = ops.flatMap(idsOf);
    const about = `refused:${[...new Set(ops.map((op) => (op.op === 'rename' ? '' : op.id)))].join(' ')}`;
    const mine = refused.get(about) ?? { kept: [] };
    mine.kept = [...leftOf(mine.kept, ops), ...keptOf(ops, seen, message, now(), nameOf(whoChanged(ids, seen)))];
    // Of all that is kept, not only of what was refused just now: the offer saves it all.
    const whose = [...new Set(mine.kept.flatMap((each) => each.whose ?? []))];
    const theirs = `${named.format(whose)} changed the same thing while you did, so yours was not saved.`;
    refused.set(about, mine);
    const saveAfterAll = () => {
      // Once only, and held here: closing the message has let go of it by now.
      const taken = mine.kept;
      if (taken.length === 0) return;
      mine.kept = [];
      forget(about);
      for (const { op, over } of taken) {
        if (op.op === 'add' && op.id !== undefined) lost.delete(op.id);
        // What is typed in the same fields from here on is over theirs too.
        const told = op.op === 'edit' ? typing.get(op.id)?.told : undefined;
        if (told !== undefined && op.op === 'edit') for (const field of fieldsOf(op)) told.set(field, Math.max(over, told.get(field) ?? 0));
      }
      save(taken, stepFor(undefined, taken.map(({ op }) => op)), words);
    };
    say({
      tone: 'error',
      about,
      message: whose.length === 0 ? `Could not save what you drew: ${message}` : isClash(message) ? theirs : `${theirs} Could not save the rest: ${message}`,
      ...(whose.length > 0 ? { useMine: saveAfterAll } : { tryAgain: saveAfterAll }),
      closed: () => refused.delete(about),
    });
  };

  /** What is on the whiteboard, once the daemon can be reached again. */
  const readAgain = async (): Promise<WhiteboardView> => {
    for (let told = false; ; ) {
      try {
        const next = await api.read(id);
        if (told) unsay('away');
        return next;
      } catch (error) {
        // Refused, as it has been deleted: not out of reach.
        if (!isDropped(ipcErrorMessage(error))) {
          if (told) unsay('away');
          throw error;
        }
        if (!told) say({ tone: 'error', about: 'away', message: 'Agent Board’s daemon is out of reach. What you draw is kept here, and saved once it is back.' });
        told = true;
        await pause();
      }
    }
  };
  /**
   * Saves `ops`, across a dropped connection too: what is there then tells whether they were done, and if not they are
   * sent again. `change` is the one it became: null when nothing changed, undefined when that can't be told.
   */
  const change = async (ops: WhiteboardOp[], seen: number): Promise<{ changed?: WhiteboardChanged; change: number | null | undefined }> => {
    for (let sends = 1; ; sends++) {
      const before = Math.max(now(), own);
      try {
        const changed = await api.change(id, ops, seen);
        return { changed, change: changed.change };
      } catch (error) {
        if (!isDropped(ipcErrorMessage(error))) throw error;
        const next = await readAgain();
        const landed = landedAs(ops, before, next);
        if (next.whiteboard.change >= now()) take(next);
        if (landed !== undefined) return { change: landed.change };
        if (sends === MAX_SENDS) throw error;
        await pause();
      }
    }
  };

  const tellOf = ({ kept, putBack, items: changed }: WhiteboardChanged) => {
    if (kept[0] !== undefined) say({ tone: 'info', message: `${nameOf(kept[0].by)} changed ${kept.length === 1 ? 'that' : `${kept.length} of those`} while you deleted ${kept.length === 1 ? 'it, so it was' : 'them, so they were'} kept. Delete again to remove ${kept.length === 1 ? 'it' : 'them'}.` });
    if (putBack[0] !== undefined) say({ tone: 'info', message: `${nameOf(changed.find((item) => item.id === putBack[0])?.mark?.by)} deleted that while you changed it, so it was put back with your change.` });
  };

  const drop = (steps: UndoStep[], step: UndoStep) => {
    const at = steps.indexOf(step);
    if (at >= 0) steps.splice(at, 1);
  };

  const send = (ops: WhiteboardOp[], seen: number, step: UndoStep | undefined, words?: SaveWords) => {
    const saving: Pending = { steps: ops.map((op) => ({ op, made: new WeakMap() })) };
    pending = [...pending, saving];
    draw();
    if (step !== undefined) step.waiting++;
    queue = queue.then(async () => {
      const left = ops.filter((op) => {
        if (!idsOf(op).some((each) => lost.has(each))) return true;
        hold(op, seen);
        return false;
      });
      try {
        if (left.length === 0) return settle(saving);
        const { changed, change: number } = await change(left, seen);
        outdate(left);
        if (number === undefined && step !== undefined) say({ tone: 'info', message: 'That was saved, but the connection dropped as it was, so it can’t be undone.' });
        if (number === null || number === undefined) settle(saving);
        else {
          saving.change = own = number;
          step?.changes.push(number);
          settle();
        }
        if (changed !== undefined && !words?.tell?.(changed)) tellOf(changed);
      } catch (error) {
        for (const op of left) if (op.op === 'add' && op.id !== undefined) lost.add(op.id);
        settle(saving);
        const message = ipcErrorMessage(error);
        if (words?.clash !== undefined && isClash(message)) say({ tone: 'info', message: words.clash(message) });
        else refuse(left, seen, message, words);
      } finally {
        if (step !== undefined && --step.waiting === 0 && step.changes.length === 0) drop(undos, step);
      }
    });
  };

  /** Saves `kept` in as many changes as it takes, undone together. */
  const save = (kept: readonly Kept[], step: UndoStep, words?: SaveWords) => {
    const saves = savesOf(kept);
    for (const [at, { ops, over }] of saves.entries()) send(ops, over, step, at === saves.length - 1 ? words : undefined);
  };

  /** The step `ops` are undone with: the last one when it is the same doing, as one typing. */
  const stepFor = (key: string | undefined, ops: readonly WhiteboardOp[]): UndoStep => {
    redos = [];
    let step = undos.at(-1);
    if (step === undefined || key === undefined || step.key !== key) undos.push((step = { changes: [], key, waiting: 0, added: new Set(), about: new Set() }));
    for (const op of ops) {
      if (op.op === 'add' && op.id !== undefined) step.added.add(op.id);
      for (const each of idsOf(op)) step.about.add(each);
    }
    return step;
  };

  /** Undoes change `number`, across a dropped connection too. Gives the undo's own change, and whether all of it was undone. */
  const undoChange = async (number: number): Promise<{ change: number | null; left: string[] }> => {
    for (let sends = 1; ; sends++) {
      try {
        const undone = await api.undo(id, number);
        return { change: undone.change, left: undone.left.map(({ why }) => why) };
      } catch (error) {
        const message = ipcErrorMessage(error);
        // Asked before: that one got there, and only its answer was lost.
        const by = sends > 1 ? /undone already, by change (\d+)/.exec(message)?.[1] : undefined;
        if (by !== undefined) return { change: Number(by), left: [] };
        if (!isDropped(message) || sends === MAX_SENDS) throw error;
        await readAgain();
        await pause();
      }
    }
  };

  /** Says so when a Mermaid block is still hidden, behind shapes of someone else's, after the ones made from it were undone. */
  const tellHidden = async (blocks: ReadonlySet<string>): Promise<boolean> => {
    if (blocks.size === 0) return false;
    const there = await api.read(id).catch(() => undefined);
    const left = [...blocks].flatMap((block) => standIns(there?.items ?? [], block));
    if (left.length > 0) say({ tone: 'info', message: stillShapes(left) });
    return left.length > 0;
  };

  /** Takes back the last step of `from`, which `to` can then do again. What could not be asked for goes back on `from`. */
  const takeBack = (from: UndoStep[], to: UndoStep[]) => {
    const step = from.pop();
    if (step === undefined) return false;
    const at = from.length;
    const back: UndoStep = { changes: [], waiting: 0, added: step.added, about: step.about };
    to.push(back);
    queue = queue.then(async () => {
      let some = false;
      let apart: string | undefined;
      const mermaid = new Set(items.flatMap((item) => (item.kind === 'mermaid' ? [item.id] : [])));
      const behind = new Set(items.flatMap((item) => (step.added.has(item.id) && item.kind === 'shape' && item.parent !== null && mermaid.has(item.parent) ? [item.parent] : [])));
      while (step.changes.length > 0) {
        try {
          const undone = await undoChange(step.changes.at(-1)!);
          if (undone.change !== null) back.changes.push((own = undone.change));
          some ||= undone.left.length > 0;
          apart ??= stillApart(undone.left);
        } catch (error) {
          const message = ipcErrorMessage(error);
          if (!isUndone(message)) {
            from.splice(Math.min(at, from.length), 0, step);
            say({ tone: 'error', message: `Could not undo: ${message}` });
            some = false;
            break;
          }
          // The step's older changes may still be there to undo.
          some = true;
          apart ??= stillApart([message]);
        }
        step.changes.pop();
      }
      if (back.changes.length > 0 && (await tellHidden(behind))) some = false;
      if (some) say({ tone: 'info', message: apart ?? (back.changes.length > 0 ? 'Not all of that was undone, as some of it has been changed since.' : 'That can’t be undone any more, as it has been changed since.') });
      if (back.changes.length === 0) drop(to, back);
    });
    return true;
  };

  return {
    /** Takes what the daemon now says is on it. */
    take,
    /** What to draw: what the daemon said, with what is being saved on top. Unchanged items stay the same objects. */
    items: () => items,

    /** Once every save and undo asked for so far is done, or refused. */
    settled: (): Promise<void> => queue,
    /** Whether a save of `itemId` was refused, and is still offered. */
    hasRefused: (itemId: string): boolean => [...refused.values()].some(({ kept }) => kept.some(({ op }) => op.op !== 'rename' && op.id === itemId)),

    /** Saves `ops` as one change, drawn at once. Those with the same `key`, one after another, are undone as one. */
    write(ops: WhiteboardOp[], key?: string, words?: SaveWords): void {
      if (ops.length === 0) return;
      const session = ops.flatMap((op) => (op.op === 'edit' ? (typing.get(op.id) ?? []) : []))[0];
      const step = stepFor(session?.key ?? key, ops);
      const seen = session?.seen ?? now();
      save(ops.flatMap((op) => partsOf(op, seen, (field) => (op.op === 'edit' ? typing.get(op.id)?.told.get(field) : undefined))), step, words);
    },
    /**
     * Saves `op`, which the app does of itself to an item added here: it is undone with the adding, wherever that step now
     * is, and what could be redone still can. Nothing when no step added it.
     */
    amend(op: WhiteboardOp & { op: 'edit' }): void {
      const step = undos.find((each) => each.added.has(op.id));
      if (step !== undefined) save(partsOf(op, now(), () => undefined), step);
    },
    /**
     * Takes away `itemId`, left with no words. One that nothing was done to since it was made is as if it never was; any
     * other can be brought back.
     */
    abandon(itemId: string): void {
      const [made, ...more] = undos.filter((step) => step.about.has(itemId));
      const blank = made !== undefined && more.length === 0 && made.added.has(itemId) && made.added.size === 1;
      if (blank) {
        drop(undos, made);
        redos = [];
      }
      const op: WhiteboardOp = { op: 'remove', id: itemId };
      send([op], typing.get(itemId)?.seen ?? now(), blank ? undefined : stepFor(undefined, [op]));
    },
    /** Typing in `itemId` starts: until it ends, what others do to it counts as not seen, and its saves undo as one. */
    startTyping(itemId: string): void {
      if (!typing.has(itemId)) typing.set(itemId, { seen: now(), key: `typing:${++typed}`, told: new Map() });
    },
    stopTyping(itemId: string): void {
      typing.delete(itemId);
    },

    /** Takes back the user's last step; false when there is none. */
    undo: (): boolean => takeBack(undos, redos),
    redo: (): boolean => takeBack(redos, undos),
    /**
     * Undoes change `number` alone, whoever made it: one in the history, which touched `about`. It is a step of the
     * user's, so ⌘Z brings back what it undid. Over once it has been asked for, or could not be.
     */
    undoOne(number: number, about: readonly string[]): Promise<void> {
      redos = [];
      const one: UndoStep = { changes: [number], waiting: 0, added: new Set(), about: new Set(about) };
      takeBack([one], undos);
      queue = queue.then(() => {
        // Still there to undo: it could not be asked for.
        if (one.changes.length > 0) return;
        // ⌘Z has nothing more to take back of the step it was.
        for (const step of [...undos]) {
          if (!step.changes.includes(number)) continue;
          step.changes = step.changes.filter((each) => each !== number);
          if (step.changes.length === 0 && step.waiting === 0) drop(undos, step);
        }
      });
      return queue;
    },
  };
}
export type SheetEditing = ReturnType<typeof createSheetEditing>;
