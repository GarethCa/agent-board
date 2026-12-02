import { useEffect, useMemo, useState } from 'react';
import type { Agent, BoardItem } from '@agent-board/daemon/protocol';
import type { ItemChange } from '../../../preload/api';

/** The items on huddles' own boards, by id: `change` applied, kept only while the item is on a huddle's board. */
export function withHuddleItemChange(items: ReadonlyMap<string, BoardItem>, change: ItemChange): ReadonlyMap<string, BoardItem> {
  const id = change.type === 'item.updated' ? change.item.id : change.id;
  const onHuddle = change.type === 'item.updated' && typeof change.item.huddle === 'string';
  if (!onHuddle && !items.has(id)) return items;
  const next = new Map(items);
  if (onHuddle) next.set(id, change.item);
  else next.delete(id);
  return next;
}

/**
 * The items `listed` on the boards of `huddles`, merged into those `known`: an item `changed` since the lists were
 * asked for is as the change left it (deleted, or edited), and an item known on a huddle no longer here is dropped.
 */
export function withListedHuddleItems(known: ReadonlyMap<string, BoardItem>, listed: readonly BoardItem[], huddles: readonly string[], changed: ReadonlySet<string>): ReadonlyMap<string, BoardItem> {
  const kept = [...known].filter(([, item]) => huddles.some((id) => id === item.huddle));
  return new Map([...listed.filter((item) => !changed.has(item.id)).map((item) => [item.id, item] as const), ...kept]);
}

/** The notes, documents and other items on the boards of the huddles among `agents`, for ⌘K to find. */
export function useHuddleItems(agents: readonly Agent[]): readonly BoardItem[] {
  // The huddles as one string, so the lists are asked for again only when a huddle comes or goes.
  const huddles = useMemo(
    () =>
      agents
        .filter((agent) => agent.huddleChat)
        .map((agent) => agent.sessionId)
        .sort()
        .join('\n'),
    [agents],
  );
  const [items, setItems] = useState<ReadonlyMap<string, BoardItem>>(new Map());
  useEffect(() => {
    let current = true;
    const ids = huddles === '' ? [] : huddles.split('\n');
    // What a change says once the lists are asked for is newer than them.
    const changed = new Set<string>();
    const unsubscribe = window.agentBoard.items.onChanged((change) => {
      changed.add(change.type === 'item.updated' ? change.item.id : change.id);
      setItems((known) => withHuddleItemChange(known, change));
    });
    // A huddle's board that won't list leaves its items unfound, the rest still found.
    Promise.all(ids.map((id) => window.agentBoard.items.list(id).catch(() => [] as BoardItem[]))).then(
      (lists) => current && setItems((known) => withListedHuddleItems(known, lists.flat(), ids, changed)),
      () => {},
    );
    return () => {
      current = false;
      unsubscribe();
    };
  }, [huddles]);
  return useMemo(() => [...items.values()], [items]);
}
