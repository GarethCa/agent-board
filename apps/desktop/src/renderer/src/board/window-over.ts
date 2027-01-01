// A window drawn over the board: an agent's pop-up, or the session window the board shows. While one is up the board's
// controls fade out, by a mark of its own on the page, so ⌘. (controls-away.ts) keeps its own state.
import { useLayoutEffect, useSyncExternalStore, type RefObject } from 'react';

/** `popup`: an agent's, over everything, the dock too. `window`: the session window, which the dock stays under. */
export type WindowOverKind = 'popup' | 'window';

export interface WindowOver {
  kind: WindowOverKind;
  element: HTMLElement;
}

let over: readonly WindowOver[] = [];
const listeners = new Set<() => void>();
const change = (next: readonly WindowOver[]) => {
  over = next;
  for (const listener of listeners) listener();
};

/** The window in front: a pop-up is over a session window, whichever came first. */
export const windowOver = (): WindowOver | undefined => over.findLast((each) => each.kind === 'popup') ?? over.at(-1);

/** Says a window is up, until the function it returns is called. */
export function addWindowOver(added: WindowOver): () => void {
  change([...over, added]);
  return () => change(over.filter((each) => each !== added));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The window in front of the board now, if one is. */
export const useWindowOver = (): WindowOver | undefined => useSyncExternalStore(subscribe, windowOver, windowOver);

/** Says the window in `ref` is up over the board, for as long as it is mounted; nothing without a `kind`, as in an OS window of its own. */
export function useOverBoard(ref: RefObject<HTMLElement | null>, kind: WindowOverKind | undefined): void {
  // Before it is painted, so the controls start to fade as it opens.
  useLayoutEffect(() => {
    if (kind !== undefined && ref.current !== null) return addWindowOver({ kind, element: ref.current });
  }, [ref, kind]);
}

/**
 * Fades the board's controls out while a window is over it, by a mark on the page (`data-window-over`, chrome.css). As
 * with ⌘. they stay mounted, so their keys and menu items go on working.
 */
export function followWindowOver(root: Pick<Element, 'setAttribute' | 'removeAttribute'> = document.documentElement): () => void {
  const show = () => {
    const front = windowOver();
    if (front === undefined) root.removeAttribute('data-window-over');
    else root.setAttribute('data-window-over', front.kind);
  };
  show();
  return subscribe(show);
}
