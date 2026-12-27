// A whiteboard as agents read it (ADR-0035): an item a line, with its ref, where it is and who wrote it, its text indented
// below so that it can't pass for a line of the answer's own. Pure: the calls are in `whiteboard-ops.ts`.
import { shapeSectionLines } from './board-ops.ts';
import { plural } from './text-words.ts';
import { relationOf, type WhiteboardConnectorData, type WhiteboardItem, type WhiteboardWho } from './protocol.ts';

/** The most of one item's text an answer shows, unless it is read alone, and the most of all it shows. */
const MAX_TEXT = 2_000;
const MAX_ANSWER = 24_000;
const MIN_REF = 8;

/** Whatever a terminal or a model may take for the end of a line. */
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
const INDENT = '    | ';

/** `text` on one line. */
export const unbroken = (text: string) => text.split(LINE_BREAK).join(' ');

/** How an answer names a writer. */
export type WhoText = (who: WhiteboardWho) => string;
/** How an answer names an item. */
export type RefText = (id: string) => string;

/** Each of `ids` by its start: 8 characters, or more where two start the same. */
export function itemRefs(ids: Iterable<string>): RefText {
  const sorted = [...new Set(ids)].sort();
  const shared = (a: string, b = '') => {
    let n = 0;
    while (n < a.length && a[n] === b[n]) n++;
    return n;
  };
  const refs = new Map(sorted.map((id, n) => [id, id.slice(0, Math.max(MIN_REF, shared(id, sorted[n - 1]) + 1, shared(id, sorted[n + 1]) + 1))]));
  return (id) => `[${refs.get(id) ?? id.slice(0, MIN_REF)}]`;
}

const byId = (a: WhiteboardItem, b: WhiteboardItem) => (a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
/** Smallest first, and no two alike, so that no section is in itself, or in one that is in it. */
const bySize = (a: WhiteboardItem, b: WhiteboardItem) => a.width * a.height - b.width * b.height || byId(a, b);
const byPlace = (a: WhiteboardItem, b: WhiteboardItem) => a.y - b.y || a.x - b.x || byId(a, b);

/** An item in the order it is read, and the section it is in. */
export interface Placed {
  item: WhiteboardItem;
  section: string | null;
}

/** The items as they are read: top to bottom, each section followed by what is in it, and the connectors last. */
export function inReadingOrder(items: readonly WhiteboardItem[]): Placed[] {
  const sections = items.filter((item) => item.kind === 'section').sort(bySize);
  const sectionOf = (item: WhiteboardItem): string | null => {
    const [x, y] = [item.x + item.width / 2, item.y + item.height / 2];
    const around = sections.find(
      (each) => (item.kind !== 'section' || bySize(each, item) > 0) && x >= each.x && x <= each.x + each.width && y >= each.y && y <= each.y + each.height,
    );
    return around?.id ?? null;
  };
  const within = new Map<string | null, WhiteboardItem[]>();
  for (const item of items.filter((each) => each.kind !== 'connector').sort(byPlace)) {
    const section = sectionOf(item);
    within.set(section, [...(within.get(section) ?? []), item]);
  }
  const inside = (section: string | null): Placed[] =>
    (within.get(section) ?? []).flatMap((item) => [{ item, section }, ...(item.kind === 'section' ? inside(item.id) : [])]);
  return [...inside(null), ...items.filter((item) => item.kind === 'connector').map((item) => ({ item, section: null }))];
}

/** The words an item holds, as they were written. */
function wordsOf({ kind, data }: WhiteboardItem): string {
  if (kind === 'section') return data.title as string;
  if (kind === 'mermaid' || kind === 'markdown' || kind === 'code') return data.source as string;
  if (kind === 'shape') return [data.text as string, ...shapeSectionLines({ kind, data })].filter((line, n) => n > 0 || line !== '').join('\n');
  return typeof data.text === 'string' ? data.text : '';
}

function kindText({ kind, data }: WhiteboardItem, ref: RefText, agentRef: RefText): string {
  switch (kind) {
    case 'shape':
      return `shape ${String(data.shape)}`;
    case 'image':
      return `image ${String(data.ext)}`;
    case 'pen':
      return `pen stroke of ${plural((data.points as unknown[]).length, 'point')}`;
    case 'agent':
      return `agent  ${agentRef(data.sessionId as string)} ${unbroken(data.name as string)}`;
    case 'code': {
      const from = data.path === undefined || data.path === '' ? '' : `  ${unbroken(data.path as string)}${data.startLine === undefined ? '' : `:${String(data.startLine)}`}`;
      return `code${data.language === '' ? '' : ` ${unbroken(data.language as string)}`}${from}`;
    }
    case 'connector': {
      const line = data as unknown as WhiteboardConnectorData;
      const labels = [line.startLabel, line.label, line.endLabel].filter((label) => label !== '').map((label) => `  ${JSON.stringify(unbroken(label))}`);
      return `connector  ${ref(line.from.id)} → ${ref(line.to.id)}  ${relationOf(line) ?? `${line.startEnd}–${line.endEnd}${line.dashed ? ', dashed' : ''}`}${labels.join('')}`;
    }
    default:
      return kind;
  }
}

function markText({ mark }: WhiteboardItem, who: WhoText): string {
  if (mark === null) return '';
  return mark.what === 'removed'
    ? `\n  ! ${who(mark.by)} removed it while it was being edited, so it was put back (change ${mark.change})`
    : `\n  ! ${who(mark.by)} was to remove it, but someone had changed it, so it was kept (change ${mark.change})`;
}

/** How an answer names things. */
export interface Names {
  ref: RefText;
  who: WhoText;
  agentRef: RefText;
  /** How to read the item `id` whole. */
  whole: (id: string) => string;
}

/** An item in an answer, and whether some of its words were left out. */
export interface ItemText {
  text: string;
  cut: boolean;
}

/** An item as an answer gives it: its line, its mark, then its words; `whole`, all of them, and its data. */
export function itemText({ item, section }: Placed, names: Names, whole = false): ItemText {
  const { ref, who } = names;
  const place = item.kind === 'connector' ? '' : `  at ${Math.round(item.x)},${Math.round(item.y)}  ${Math.round(item.width)}×${Math.round(item.height)}`;
  const since = item.changed > 0 && item.changedAt !== item.madeAt ? `, changed by ${who(item.changedBy)} in ${item.changed}` : '';
  const from = item.parent === null ? '' : `  made from ${ref(item.parent)}`;
  const head = `${ref(item.id)} ${kindText(item, ref, names.agentRef)}${place}${section === null ? '' : `  in ${ref(section)}`}${from}  by ${who(item.madeBy)}${since}`;
  const words = wordsOf(item);
  const cut = !whole && words.length > MAX_TEXT;
  // Never half of a character that takes two.
  const shown = cut ? words.slice(0, MAX_TEXT).replace(/[\uD800-\uDBFF]$/, '') : words;
  const lines = shown === '' ? '' : `\n${indented(shown)}`;
  const rest = cut ? `\n  … ${words.length - shown.length} more characters: ${names.whole(item.id)}` : '';
  const data = whole ? `\n  data, with its text left out:\n${indented(JSON.stringify(dataWithoutWords(item)))}` : '';
  return { text: `${head}${markText(item, who)}${lines}${rest}${data}`, cut };
}

const indented = (text: string) =>
  text
    .split(LINE_BREAK)
    .map((line) => `${INDENT}${line}`)
    .join('\n');

const dataWithoutWords = ({ data }: WhiteboardItem) => Object.fromEntries(Object.entries(data).filter(([key]) => !['text', 'source', 'attributes', 'methods'].includes(key)));

/** As many of `texts` as one answer holds, the first always. */
export function fitting(texts: Iterable<ItemText>): ItemText[] {
  const shown: ItemText[] = [];
  let length = 0;
  for (const each of texts) {
    length += each.text.length + 1;
    if (shown.length > 0 && length > MAX_ANSWER) break;
    shown.push(each);
  }
  return shown;
}
