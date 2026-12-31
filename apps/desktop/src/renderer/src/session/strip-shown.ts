import { paneIds, type PaneLayout } from '@agent-board/daemon/pane-layout';
import { OWN_SURFACE } from '@agent-board/daemon/window-layout';
import { paneAmiss } from './pane-status';
import type { PaneStatus } from './TerminalPane';

/**
 * Whether a window's status row is drawn, and whether it says a pane's state. The sides of a split say at their foot
 * that they ended, could not open or lost the daemon, so its row is only for its own agent not opening or losing the
 * daemon, a shell outside the agent's folder, or a problem of the window's own. None of that changes with the side that
 * has the keyboard: a row that came as a side was pressed would push what is pressed from under the pointer. A body
 * drawn straight under a row of tabs of another's (`underTabs`), as a huddle's pop-up draws it, has the row when its
 * focused pane is amiss, a shell that ended too.
 */
export function stripShown(split: boolean, astray: boolean, problem: boolean, pane: Pick<PaneStatus, 'state'>, ownAgent: boolean, underTabs = false): { row: boolean; paneStatus: boolean } {
  const lean = split || underTabs;
  // The window's own agent that ended is told by its exit banner, and its state by the header: only a shell's or another session's exit is not.
  const amiss = paneAmiss(pane) && !(pane.state === 'exited' && ownAgent);
  return { row: !lean || astray || problem || amiss, paneStatus: !lean || amiss };
}

/**
 * Whether the shell panes of a tab say at their own foot what happened to them, not the body's row: where there is
 * another side to press, in the window's split or, drawn under a row of tabs, in the tab's own (its `layout`).
 */
export function saidAtFoot(split: boolean, underTabs: boolean, layout: PaneLayout | undefined): boolean {
  return split || (underTabs && layout !== undefined && paneIds(layout).length > 1);
}

/**
 * Whether a body shows its agent's own pane: while no shell tab or other surface covers it, whether its tabs are on its
 * own strip or in a pop-up's row.
 */
export function ownPaneShown(panes: { showing(key: string): boolean } | undefined): boolean {
  return panes === undefined || panes.showing(OWN_SURFACE);
}

/**
 * Which pane's state a body's status row says: a shell tab's with the keyboard, whether the tabs are on its own strip or
 * in a row above it (so a shell that ended says so there too); another session shown in it, only on its own strip, as a
 * huddle's row tells of its helpers; else the body's own.
 */
export function stripPane<T>(own: T, shellTab: T | undefined, other: T | undefined, underTabs: boolean): T {
  return (!underTabs ? other : undefined) ?? shellTab ?? own;
}
