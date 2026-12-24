// A whiteboard's change as it is worked out, and what it did to each item, field by field: what the history keeps, and
// what an undo takes back (ADR-0035).
import { isDeepStrictEqual } from 'node:util';
import { plainMarkdownLine } from './markdown-line.ts';
import { BOARD_ERROR, type WhiteboardConnectorData, type WhiteboardItem, type WhiteboardMark, type WhiteboardWho } from './protocol.ts';
import { RpcMethodError } from './rpc.ts';

export type Data = Record<string, unknown>;
export type Items = Map<string, WhiteboardItem>;

/** The whiteboard itself in its edits, for its title. */
export const WHOLE = '';

/** What a change did to an item: no `before` added it or put it back, no `after` removed it (all of it in `before`). */
export interface Edit {
  change: number;
  id: string;
  before: Data | null;
  after: Data | null;
  by: WhiteboardWho;
  at: string;
  undoes: number | null;
}

/** A change being worked out: the whiteboard as it was, and as it will be. */
export interface Draft {
  by: WhiteboardWho;
  number: number;
  at: string;
  was: Items;
  items: Items;
  title: string;
  marks: Map<string, WhiteboardMark>;
}

export const conflict = (message: string) => new RpcMethodError(BOARD_ERROR.conflict, message);
const USER_KEY = 'user';
export const keyOf = (who: WhiteboardWho) => (who.kind === 'user' ? USER_KEY : `agent:${who.sessionId}`);
export const same = (a: WhiteboardWho, b: WhiteboardWho) => keyOf(a) === keyOf(b);
export const whoName = (who: WhiteboardWho) => (who.kind === 'user' ? 'the user' : who.name);
/** An item's id as messages and the CLI say it. */
export const shortId = (id: string) => id.slice(0, 8);

const GEOMETRY = ['x', 'y', 'width', 'height', 'z', 'rotation'] as const;
/** Fields that say one thing together: put back both or neither. */
export const PAIRED: Record<string, string> = Object.fromEntries(
  [
    ['data.fill', 'data.fillSlot'],
    ['data.color', 'data.colorSlot'],
    ['data.stroke', 'data.strokeSlot'],
    ['data.textColor', 'data.textColorSlot'],
  ].flatMap(([a, b]) => [
    [a!, b!],
    [b!, a!],
  ]),
);
/** What conflicts when two writers change it: an item's words and look, what it was made from, the title. Never its place. */
export const isContent = (key: string) => key.startsWith('data.') || key === 'parent' || key === 'title';

/** An item's fields by name, its data's each on its own, as the history keeps them. */
function fieldsOf(item: WhiteboardItem): Data {
  const fields: Data = { parent: item.parent };
  for (const key of GEOMETRY) fields[key] = item[key];
  for (const [key, value] of Object.entries(item.data)) fields[`data.${key}`] = value;
  return fields;
}

/** `item` with `fields` set; one undefined is taken out of its data. */
export function withFields(item: WhiteboardItem, fields: Data): WhiteboardItem {
  const next = { ...item, data: { ...item.data } };
  for (const [key, value] of Object.entries(fields)) {
    if (!key.startsWith('data.')) Object.assign(next, { [key]: value });
    else if (value === undefined) delete next.data[key.slice(5)];
    else next.data[key.slice(5)] = value;
  }
  return next;
}

/** The fields that differ, each as it was and as it is; one that wasn't there is left out of that side. */
export function difference(was: WhiteboardItem, now: WhiteboardItem): { before: Data; after: Data } {
  const [old, next] = [fieldsOf(was), fieldsOf(now)];
  const changed = [...new Set([...Object.keys(old), ...Object.keys(next)])].filter((key) => !isDeepStrictEqual(old[key], next[key]));
  const of = (fields: Data) => Object.fromEntries(changed.filter((key) => key in fields).map((key) => [key, fields[key]]));
  return { before: of(old), after: of(next) };
}

/** The fields an edit touched, its mark left out. */
export const touched = (edit: Edit) => [...new Set([...Object.keys(edit.before ?? {}), ...Object.keys(edit.after ?? {})])].filter((key) => key !== 'mark');
/** Whether an edit changed, added or removed its item, rather than only marked it. */
export const isReal = (edit: Edit) => edit.before === null || edit.after === null || touched(edit).length > 0;

export const endsOf = (item: WhiteboardItem) => {
  const { from, to } = item.data as unknown as WhiteboardConnectorData;
  return [from.id, to.id];
};
export const connectorsOn = (items: Items, id: string) => [...items.values()].filter((item) => item.kind === 'connector' && endsOf(item).includes(id));
export const snapshotOf = (edit: Edit) => edit.before as unknown as WhiteboardItem;
const MAX_NAME = 40;
/** How far into an item's words its name is looked for: a note's own limit. */
const NAMED_WITHIN = 20_000;
/**
 * What an item is called in a line of the history: the first line of its words, cut short; empty when it has none.
 * A note and a Markdown block go by the words they show, without the marks each draws as formatting, or by their first
 * line as written when no line shows any (`2026.`, `---`). Every other kind's words are drawn as written. A Mermaid
 * block has no name: its first line only says what kind of diagram it is.
 */
export function itemName({ kind, data }: Pick<WhiteboardItem, 'kind' | 'data'>): string {
  const words = kind === 'section' ? data.title : kind === 'agent' ? data.name : kind === 'connector' ? data.label : kind === 'code' ? data.path : kind === 'markdown' ? data.source : data.text;
  if (typeof words !== 'string') return '';
  const drawn = kind === 'sticky' || kind === 'markdown';
  // A line at a time, up to the first with words, and only so far in: a block's source may be megabytes of lines with none.
  let line = '';
  let written = '';
  for (const each of words.slice(0, NAMED_WITHIN).split('\n')) {
    written ||= each.trim();
    line = (drawn ? plainMarkdownLine(each, { note: kind === 'sticky' }) : each).trim();
    if (line !== '') break;
  }
  const letters = [...(line || written)];
  return letters.length > MAX_NAME ? `${letters.slice(0, MAX_NAME - 1).join('')}…` : letters.join('');
}
/** Whether a removed item was an image whose picture the history has let go of, to make room for newer ones. */
export const pictureGone = (edit: Edit) => snapshotOf(edit).kind === 'image' && snapshotOf(edit).data.sha256 === undefined;
