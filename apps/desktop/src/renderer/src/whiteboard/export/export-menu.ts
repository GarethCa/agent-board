// What a whiteboard's export menu says: how much of it to export, picked first, and what that can be saved
// as. No React here, so it is unit-tested; ExportMenu.tsx draws it.
import type { WhiteboardItem } from '@agent-board/daemon/protocol';
import { type ExportScope, idsIn, sectionsOf, sectionTitleOf, type SourceKind, sourcesIn } from '@agent-board/daemon/whiteboard-scope';
import type { Exported, ExportFormat, SourceAsk } from '../../../../shared/whiteboard-export';
import type { MenuEntry } from '../../ui';
import { shownItems } from '../mermaid-shapes';
import { pagesOf } from './scope';

/** How many sections are rows of their own; more are a menu of theirs. */
const SECTION_ROWS = 4;

const sameScope = (a: ExportScope, b: ExportScope): boolean => a.kind === b.kind && (a.kind !== 'section' || a.id === (b as typeof a).id);

/** The scope a menu starts at: what is picked on the sheet, or all of it. */
export const firstScope = (selected: readonly string[]): ExportScope => (selected.length > 0 ? { kind: 'items', ids: selected } : { kind: 'whole' });

interface Asks {
  scope(scope: ExportScope): void;
  save(format: ExportFormat, name: string): void;
  source(ask: SourceAsk): void;
}

const SOURCES = { mermaid: { one: 'Mermaid source…', many: 'Mermaid sources…', extension: '.mmd' }, markdown: { one: 'Markdown source…', many: 'Markdown sources…', extension: '.md' } } as const satisfies Record<SourceKind, object>;

/** The rows, for a whiteboard called `title` with `items` on it; `items` is undefined for one not drawn now, which can only be exported whole. */
export function exportRows({ title, items, selected, scope }: { title: string; items: readonly WhiteboardItem[] | undefined; selected: readonly string[]; scope: ExportScope }, asks: Asks): MenuEntry[] {
  const all = items ?? [];
  if (items !== undefined && idsIn(scope, all).size === 0) return [{ label: 'Nothing on it yet', disabled: true, onSelect: () => {} }];
  const radio = (label: string, to: ExportScope, id?: string): MenuEntry => ({ label, ...(id === undefined ? {} : { id }), checked: sameScope(scope, to), keepsOpen: true, onSelect: () => asks.scope(to) });
  const sections = sectionsOf(all);
  const rows = sections.map((section) => radio(`Section: ${sectionTitleOf(section)}`, { kind: 'section', id: section.id }, section.id));
  const on = scope.kind === 'section' ? sections.find(({ id }) => id === scope.id) : undefined;
  const scopes: MenuEntry[] = [
    radio('Whole whiteboard', { kind: 'whole' }),
    ...(sections.length > SECTION_ROWS ? [{ label: 'One section', ...(on === undefined ? {} : { detail: sectionTitleOf(on) }), entries: rows }] : rows),
    ...(selected.length > 0 ? [radio(`Selection (${selected.length})`, { kind: 'items', ids: selected })] : []),
  ];
  const name = on === undefined ? title : `${title} – ${sectionTitleOf(on)}`;
  const pages = scope.kind === 'whole' && sections.length > 0 ? pagesOf(scope, shownItems(all), true).length : 0;
  const sources = (['mermaid', 'markdown'] as const).flatMap((kind): MenuEntry[] => {
    const files = sourcesIn(scope, all, kind);
    if (files.length === 0) return [];
    const { one, many, extension } = SOURCES[kind];
    const only = files.length === 1;
    return [{ label: only ? one : many, detail: only ? extension : `${files.length} files`, onSelect: () => asks.source({ kind, name: only && kind === 'markdown' ? files[0]!.name : name, files }) }];
  });
  return [
    ...(scopes.length > 1 ? [...scopes, 'separator' as const] : []),
    { label: 'Copy as image', onSelect: () => asks.save('copy', name) },
    { label: 'PNG…', onSelect: () => asks.save('png', name) },
    { label: 'SVG…', onSelect: () => asks.save('svg', name) },
    { label: pages > 0 ? 'PDF, a page per section…' : 'PDF…', ...(pages > 0 ? { detail: pages === 1 ? '1 page' : `${pages} pages` } : {}), onSelect: () => asks.save('pdf', name) },
    ...(sources.length > 0 ? ['separator' as const, ...sources] : []),
  ];
}

/** What is said once `done`: its file's name, and what about it is not as asked. */
export function exportedWords(done: NonNullable<Exported>): string {
  const said = done.path === undefined ? 'Copied as an image.' : `Saved ${done.path.split(/[\\/]/).at(-1)}.`;
  const smaller = done.smaller === true ? ' It is drawn smaller, to fit.' : '';
  return said + smaller;
}
