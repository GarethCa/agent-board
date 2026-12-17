import { useEffect, useRef, type RefObject } from 'react';
import { pressed } from '../../keys/registry';
import { isRunGateKey } from '../../session/window-keys';

type KeyPress = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'code'>;

const mac = navigator.platform.startsWith('Mac');

/** What a key press asks of an open agent's view: ⌘I its details shown or hidden, ⌘⇧G its gate run, for an agent that has one; ⌥⌘W a new whiteboard, in a huddle. */
export function agentViewKey(event: KeyPress, { gated, huddle = false, isMac = mac }: { gated: boolean; huddle?: boolean; isMac?: boolean }): 'details' | 'run-gate' | 'new-whiteboard' | undefined {
  if (pressed('window.details', event, { isMac })) return 'details';
  if (gated && isRunGateKey(event, isMac)) return 'run-gate';
  if (huddle && pressed('window.newWhiteboard', event, { isMac })) return 'new-whiteboard';
  return undefined;
}

/** Whether a view is its window's whole: framed (a session window, or a window of its own), and not an expanded tile. */
export function viewKeysEverywhere({ frame, tile }: { frame: unknown; tile: unknown }): boolean {
  return frame !== undefined && tile === undefined;
}

/** Whether a view takes a key: anywhere in a view that is its window's whole; otherwise only with the focus in it. */
export function takesViewKey(everywhere: boolean, focusInside: boolean): boolean {
  return everywhere || focusInside;
}

/**
 * ⌘I, ⌘⇧G and, where it can make one (`newWhiteboard`), ⌥⌘W in an open agent's view, before the terminal, which would take them otherwise. A view that is its window's
 * whole (`everywhere`) takes them wherever the focus is in it; one among others on the board, only with the focus in it.
 */
export function useAgentViewKeys(root: RefObject<HTMLElement | null>, everywhere: boolean, gated: boolean, on: { details(): void; runGate(): void; newWhiteboard?: (() => void) | undefined }): void {
  const latest = useRef(on);
  latest.current = on;
  const huddle = on.newWhiteboard !== undefined;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!takesViewKey(everywhere, event.target instanceof Node && root.current?.contains(event.target) === true)) return;
      const key = agentViewKey(event, { gated, huddle });
      if (key === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      if (key === 'details') latest.current.details();
      else if (key === 'new-whiteboard') latest.current.newWhiteboard?.();
      else latest.current.runGate();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [root, everywhere, gated, huddle]);
}

interface Holds {
  contains(node: Node | null): boolean;
}

/**
 * Whether a key pressed at `target` is one for the body's panes from outside them: in the view's header or its row, which
 * hold the tabs its own strip used to. The row counts wherever it is drawn, in the body over the terminal's column too.
 * The panes answer their keys themselves, and what is outside the view isn't the view's.
 */
export function keyOutsideBody(target: unknown, root: Holds | null, body: Holds | null, row: Holds | null): boolean {
  if (target === null || target === undefined || root === null) return false;
  const node = target as Node;
  return root.contains(node) && (row?.contains(node) === true || body?.contains(node) !== true);
}

/** A view's row of tabs, in the body or over it (a split window has one a view). */
const ROW = '.agent-popup-tabs';

/**
 * The window's own keys (⌘T, ⌘D, ⌘W, ⌘1–9 and the rest) pressed in the view's header or row (in the body or not), handed to the body's
 * panes (`key`, which says whether it was one), so they work after a click on a tab as they do in the terminal.
 */
export function useRowKeys(root: RefObject<HTMLElement | null>, body: () => HTMLElement | null, key: (event: KeyboardEvent) => boolean): void {
  const latest = useRef({ body, key });
  latest.current = { body, key };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const row = event.target instanceof Element ? event.target.closest(ROW) : null;
      if (!keyOutsideBody(event.target, root.current, latest.current.body(), row)) return;
      if (!latest.current.key(event)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [root]);
}
