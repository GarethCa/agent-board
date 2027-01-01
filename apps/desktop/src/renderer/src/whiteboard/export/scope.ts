// The pages of an exported whiteboard's PDF. No React here, so it is unit-tested.
import type { WhiteboardItem } from '@agent-board/daemon/protocol';
import { endsOf, idsIn, sectionsOf, type ExportScope } from '@agent-board/daemon/whiteboard-scope';

/**
 * The pages `scope` is drawn on, each the ids of what is on it. `paged`: one a section, if it has any, and a last one of
 * what is on none of those: things outside every section, and the lines from one section to another with what they join.
 */
export function pagesOf(scope: ExportScope, items: readonly WhiteboardItem[], paged: boolean): ReadonlySet<string>[] {
  const ids = idsIn(scope, items);
  const sections = paged && scope.kind === 'whole' ? sectionsOf(items) : [];
  if (sections.length === 0) return ids.size === 0 ? [] : [ids];
  const pages = sections.map(({ id }) => idsIn({ kind: 'section', id }, items));
  const rest = items.filter(({ id }) => !pages.some((page) => page.has(id)));
  return rest.length === 0 ? pages : [...pages, new Set(rest.flatMap((item) => (item.kind === 'connector' ? [item.id, ...endsOf(item.data)] : [item.id])))];
}
