// What is on each whiteboard now shown in this window, and what is picked on it, for its export menus: they are in its
// tab, its frame and its pop-up's head, outside the sheet that knows.
import { useCallback, useSyncExternalStore } from 'react';
import type { WhiteboardItem } from '@agent-board/daemon/protocol';

export interface ShownSheet {
  items: readonly WhiteboardItem[];
  /** The ids of what is picked on it. */
  selected: readonly string[];
  /** Whether it is one to draw on, whose selection is the user's, and not a picture of it on the board. */
  drawnOn: boolean;
}

const shown = new Map<string, ShownSheet[]>();
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

/** Says `sheet` is what whiteboard `id` shows, until the function it returns is called. */
export function showSheet(id: string, sheet: ShownSheet): () => void {
  shown.set(id, [...(shown.get(id) ?? []), sheet]);
  tell();
  return () => {
    const left = (shown.get(id) ?? []).filter((each) => each !== sheet);
    if (left.length === 0) shown.delete(id);
    else shown.set(id, left);
    tell();
  };
}

/** What whiteboard `id` shows: the one being drawn on, if it is open twice; undefined while it is not drawn anywhere. */
export function shownSheet(id: string): ShownSheet | undefined {
  const sheets = shown.get(id);
  return sheets?.findLast(({ drawnOn }) => drawnOn) ?? sheets?.at(-1);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useShownSheet(id: string): ShownSheet | undefined {
  const read = useCallback(() => shownSheet(id), [id]);
  return useSyncExternalStore(subscribe, read, read);
}
