// What an export of a whiteboard has in it, and what its files are called: the same for the app's menu and for
// an agent's `whiteboard export`. No Node and no React here: the app's window uses it too.
import type { WhiteboardBlockData, WhiteboardItem } from './protocol.ts';

/** How much of a whiteboard is exported: all of it, a section with what is in it, or the things with these ids. */
export type ExportScope = { kind: 'whole' } | { kind: 'section'; id: string } | { kind: 'items'; ids: readonly string[] };

/** The kinds of block that keep their source, with their files' extensions. */
export const SOURCE_KINDS = { mermaid: 'mmd', markdown: 'md' } as const;
export type SourceKind = keyof typeof SOURCE_KINDS;

/** The sections, in the order they were made, whichever is in front; of those made in one change, the furthest back first. */
export const sectionsOf = (items: readonly WhiteboardItem[]): WhiteboardItem[] =>
  items.filter((item) => item.kind === 'section').sort((a, b) => a.madeAt.localeCompare(b.madeAt));

/** What a section is called where it is named. */
export const sectionTitleOf = ({ data }: WhiteboardItem): string => (typeof data.title === 'string' && data.title.trim() !== '' ? data.title : 'Untitled');

/** The ids of the things a connector's `data` joins. */
export const endsOf = (data: WhiteboardItem['data'] | undefined): string[] => [data?.from, data?.to].flatMap((end) => (end as { id?: string } | undefined)?.id ?? []);

type Box = Pick<WhiteboardItem, 'x' | 'y' | 'width' | 'height'>;
/** Whether the middle of `inner` is in `outer`. */
const middleIn = (outer: Box, inner: Box): boolean => {
  const [x, y] = [inner.x + inner.width / 2, inner.y + inner.height / 2];
  return x >= outer.x && x <= outer.x + outer.width && y >= outer.y && y <= outer.y + outer.height;
};

/** What is in `section`, by their middles, a smaller section in it and what is in that too. A line is in with both its ends. */
export function inSection(section: WhiteboardItem, items: readonly WhiteboardItem[]): WhiteboardItem[] {
  const boxes = items.filter((item) => {
    if (item.kind === 'connector' || item.id === section.id || !middleIn(section, item)) return false;
    return item.kind !== 'section' || item.width * item.height < section.width * section.height;
  });
  const ids = new Set(boxes.map((item) => item.id));
  return items.filter((item) => (item.kind === 'connector' ? endsOf(item.data).every((id) => ids.has(id)) : ids.has(item.id)));
}

/** The Mermaid blocks among `items` that shapes stand in for. */
export function convertedIn(items: readonly WhiteboardItem[]): ReadonlySet<string> {
  const parents = new Set(items.flatMap(({ kind, parent }) => (parent === null || kind !== 'shape' ? [] : [parent])));
  return new Set(items.flatMap(({ id, kind }) => (kind === 'mermaid' && parents.has(id) ? [id] : [])));
}

const idsOf = (items: readonly WhiteboardItem[]) => items.map(({ id }) => id);
const isLine = ({ kind }: WhiteboardItem) => kind === 'connector';

/** The ids of what `scope` has of `items`: a section with what is in it, and the lines whose two ends are both in. */
export function idsIn(scope: ExportScope, items: readonly WhiteboardItem[]): ReadonlySet<string> {
  if (scope.kind === 'whole') return new Set(idsOf(items));
  const picked = new Set(scope.kind === 'section' ? [scope.id] : scope.ids);
  const ids = new Set(items.filter(({ id }) => picked.has(id)).flatMap((item) => (item.kind === 'section' ? [item.id, ...idsOf(inSection(item, items))] : [item.id])));
  for (const item of items) if (isLine(item) && endsOf(item.data).every((end) => ids.has(end))) ids.add(item.id);
  return ids;
}

export interface SourceFile {
  name: string;
  text: string;
}

/** What a block of Markdown is called: by its first heading, without its marks. */
const headingOf = (source: string) => /^#{1,6}\s+(.+?)\s*#*$/m.exec(source)?.[1]?.replace(/[*_`~[\]]/g, '');

/** The source of each `kind` of block `scope` has, a Mermaid one that shapes stand in for among them once any of its shapes is in. */
export function sourcesIn(scope: ExportScope, items: readonly WhiteboardItem[], kind: 'mermaid' | 'markdown'): SourceFile[] {
  const hidden = convertedIn(items);
  const ids = idsIn(scope, items.filter(({ id }) => !hidden.has(id)));
  const behind = new Set(items.flatMap(({ id, parent }) => (parent !== null && hidden.has(parent) && ids.has(id) ? [parent] : [])));
  return items.flatMap((item) => {
    if (item.kind !== kind || !(ids.has(item.id) || behind.has(item.id))) return [];
    const text = (item.data as unknown as WhiteboardBlockData).source;
    if (text.trim() === '') return [];
    return [{ name: (kind === 'markdown' ? headingOf(text) : undefined) ?? (kind === 'markdown' ? 'Notes' : 'Diagram'), text }];
  });
}

const MAX_NAME = 80;
/** `title` as a file's name, with nothing in it that is part of a path or that a file system refuses. */
export function fileName(title: string, otherwise = 'Whiteboard'): string {
  const name = title
    .replace(/[\p{C}/\\:*?"<>|]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+/, '');
  return Array.from(name).slice(0, MAX_NAME).join('').trim() || otherwise;
}

/** `names` as files of one folder, each different however a file system reads case and accents. */
export function apart(names: readonly string[]): string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    const read = (text: string) => text.normalize('NFC').toLowerCase();
    let free = name;
    for (let n = 2; taken.has(read(free)); n += 1) free = `${name} ${n}`;
    taken.add(read(free));
    return free;
  });
}
