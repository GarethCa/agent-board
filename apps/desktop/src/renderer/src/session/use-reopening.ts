// The closed tabs a window's panes can open again (⌘⇧T, a tab's menu, a closed shell's Undo), as they note and reopen them.
import { useEffect, useRef, type RefObject } from 'react';
import type { ShellOwner } from '@agent-board/daemon/protocol';
import { errorMessage } from '../../../shared/errors';
import { useMenuBarWhen } from '../keys/menu-bar-bridge';
import { useToast } from '../ui';
import { dismissShellClosed, openShellAgain, showShellClosed, type ClosedShell } from './closed-shell';
import { hasClosedTab, noteClosedTab, takeClosedTab, useClosedTabs, type ClosedTab } from './closed-tabs';
import { expectArrival } from './placements';
import { registerReopener, reopenIn, takeHandedTabs, useHandedTabs } from './reopen-tab';

/** The pop-up some panes are in, which keeps one list for its row and every session it shows. */
export interface ClosedIn {
  window: string;
  /** Whether it can show a tab closed in its row, or in another session's panes. */
  can(tab: ClosedTab): boolean;
  /** Shows such a tab. */
  show(tab: ClosedTab): void;
}

/** What a tab's menu needs of it. */
export interface Reopen {
  /** Whether a closed tab can be reopened. */
  can: boolean;
  /** Reopens the last one closed that can be. */
  reopen(): void;
}

export interface Reopening extends Reopen {
  /** Keeps a tab the user closed. */
  closed(at: ClosedTab['at'], tab: ClosedTab['tab']): void;
  /** Keeps a shell tab the user closed, which ended, and says so with an Undo. */
  shellClosed(of: ShellOwner, at: ClosedTab['at'], shell: ClosedShell, label: string): void;
}

export function useReopening({ own, ready, host, can, show }: {
  /** The panes' own `dropKey`. */
  own: string | undefined;
  /** Whether the panes are laid out from all they hold: nothing is reopened before. */
  ready: boolean;
  host: ClosedIn | undefined;
  /** Whether a tab closed in some panes can be shown there again: its session may have gone. */
  can(tab: ClosedTab): boolean;
  /** Shows a tab closed in these panes. */
  show: RefObject<((tab: ClosedTab) => void) | undefined>;
}): Reopening {
  const toasts = useToast();
  const window = host?.window ?? own;
  // Heard, so that a menu and the menu bar dim as the list empties.
  useClosedTabs(window);
  const isOwn = (tab: ClosedTab) => tab.owner === own && tab.tab.kind !== 'row';
  const reopenable = (tab: ClosedTab) => (isOwn(tab) || host?.can(tab) === true) && can(tab);
  const reopen = (id?: string): boolean => {
    const tab = window === undefined || !ready ? undefined : takeClosedTab(window, reopenable, id);
    if (tab === undefined) return false;
    dismissShellClosed(toasts, tab.id);
    if (isOwn(tab)) show.current?.(tab);
    else host?.show(tab);
    return true;
  };
  const latest = useRef(reopen);
  latest.current = reopen;
  useEffect(() => (window === undefined ? undefined : registerReopener(window, (id) => latest.current(id))), [window]);
  const canReopen = window !== undefined && ready && hasClosedTab(window, reopenable);
  useMenuBarWhen('closedTab', canReopen);
  // Reopened from another session's panes in the same pop-up, which brings these on.
  const handed = useHandedTabs(own);
  useEffect(() => {
    if (!ready || own === undefined || handed === undefined) return;
    for (const tab of takeHandedTabs(own)) show.current?.(tab);
  }, [ready, own, handed, show]);

  const closed: (...tab: Parameters<Reopening['closed']>) => ClosedTab | undefined = (at, tab) =>
    window === undefined || own === undefined ? undefined : noteClosedTab(window, { owner: own, at, tab });
  return {
    can: canReopen,
    reopen: () => void reopen(),
    closed,
    shellClosed(of, at, shell, label) {
      const noted = closed(at, shell);
      if (window === undefined || noted === undefined) return;
      const undo = () => {
        // The window may have closed since, or show another agent: the shell opens there all the same.
        if (reopenIn(window, noted.id) || takeClosedTab(window, () => true, noted.id) === undefined) return;
        openShellAgain(of, shell).then(
          (made) => at !== undefined && expectArrival(made.id, of, at),
          (error: unknown) => toasts.show({ tone: 'error', message: couldNotReopen(label, error) }),
        );
      };
      showShellClosed(toasts, { id: noted.id, label, undo });
    },
  };
}

/** Why a closed tab stays closed. */
export const couldNotReopen = (label: string, error: unknown): string => `Could not reopen ${label}: ${errorMessage(error)}`;
