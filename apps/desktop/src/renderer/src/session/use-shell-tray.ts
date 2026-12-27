import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CLOSED_CARD, closeCard, heardShells, openShellOf, pressBadge, pressBar, pressRow, type ShellCardState, type ToldShells } from './shell-card';
import type { Shell } from './shells';
import type { ShelfId } from './shelves';
import type { ShellTrayProps } from './ShellTray';
import { useShellFocus } from './use-shell-focus';
import { RUNS_EVERY_MS, ShellReads } from './use-shell-output';

/** A command to show in the chat: a new one for each ask, so asking again shows it again. */
export interface ShowCall {
  callId: string;
}

/** What a session view knows of its agent's shells, as its chat tells them, and its Background card. */
export interface Tray {
  shells: Shell[];
  card: ShellCardState;
  show?: ShowCall;
}

/** A press of the bar or a badge says whether the open card was `unseen`, on a shelf turned away from: it shows it then, and closes nothing. */
export type TrayStep =
  | { kind: 'heard'; told: ToldShells }
  | { kind: 'bar'; unseen?: boolean }
  | { kind: 'badge'; id: string; unseen?: boolean }
  | { kind: 'close' }
  | { kind: 'shown' }
  | { kind: 'row' | 'show'; id: string };

/** The sidebar of the session's view: open `beside` the chat or not, and the shelf it is on or opens on. */
export interface CardSidebar {
  beside: boolean;
  shelf: ShelfId;
  /** Must be stable. */
  onShelf(shelf: ShelfId): void;
}

/** Where an open card is: just above the bar, in the sidebar's Now, or there with another shelf on and so out of sight. */
export type CardPlace = 'above-bar' | 'now' | 'other-shelf';

export function cardPlace(sidebar: Pick<CardSidebar, 'beside' | 'shelf'> | undefined): CardPlace {
  if (!sidebar?.beside) return 'above-bar';
  return sidebar.shelf === 'page' ? 'now' : 'other-shelf';
}

/** The cards left open, by session, while the window lives: a view of one that comes back has it open again. */
const openCards = new Map<string, ShellCardState>();

export function keepCard(sessionId: string, card: ShellCardState): void {
  if (card.open) openCards.set(sessionId, card);
  else openCards.delete(sessionId);
}

export const trayOf = (sessionId: string): Tray => ({ shells: [], card: openCards.get(sessionId) ?? CLOSED_CARD });

export function nextTray(tray: Tray, step: TrayStep): Tray {
  const { shells, card } = tray;
  switch (step.kind) {
    case 'heard': {
      const heard = heardShells(card, step.told);
      return heard === card && step.told.list === shells ? tray : { ...tray, shells: step.told.list, card: heard };
    }
    case 'bar':
      return step.unseen && card.open ? tray : { ...tray, card: pressBar(card, shells) };
    case 'badge':
      return step.unseen && openShellOf(card, shells) === step.id ? tray : { ...tray, card: pressBadge(card, step.id, shells) };
    case 'row':
      return { ...tray, card: pressRow(card, step.id, shells) };
    case 'close':
      return { ...tray, card: closeCard(card) };
    case 'show':
      return { ...tray, show: { callId: step.id } };
    case 'shown':
      return { ...tray, show: undefined };
  }
}

/** What the chat view tells of its shells and is told of the card, which is drawn outside it. */
export interface ChatShellTray {
  /** The shell the card is open at, while it is in sight. */
  at?: string;
  show?: ShowCall;
  onShown(): void;
  onBadge(id: string): void;
  onHeard(told: ToldShells): void;
}

/**
 * The Background card of one session view: what its chat needs (`chat`) and what `ShellTray` draws (`tray`). It is held here,
 * above both, as the chat may be drawn in a root of its own. With a `sidebar` beside the chat the card is in its Now, and a
 * press that opens it turns the sidebar there: a collapsed one stays collapsed, and is on Now when next opened. A press
 * that closes it leaves the sidebar on the shelf that was picked.
 */
export function useShellTray(sessionId: string, sidebar?: CardSidebar): { chat: ChatShellTray; tray: Omit<ShellTrayProps, 'chatTheme'> } {
  const [held, setHeld] = useState(() => ({ sessionId, tray: trayOf(sessionId) }));
  const ofSession = (current: typeof held) => (current.sessionId === sessionId ? current : { sessionId, tray: trayOf(sessionId) });
  const { tray } = ofSession(held);
  const step = useCallback(
    (next: TrayStep) =>
      setHeld((current) => {
        const own = ofSession(current);
        const after = nextTray(own.tray, next);
        return after === own.tray ? own : { sessionId, tray: after };
      }),
    [sessionId],
  );
  useEffect(() => {
    if (held.sessionId === sessionId) keepCard(sessionId, held.tray.card);
  }, [sessionId, held]);

  // Here and not in the card, so that opening the card or a row again starts no read of its own.
  const outputs = useMemo(() => new ShellReads((toolUseId) => window.agentBoard.agents.shellOutput(sessionId, toolUseId)), [sessionId]);
  const runs = useMemo(() => new ShellReads((toolUseId) => window.agentBoard.agents.workflow(sessionId, toolUseId), RUNS_EVERY_MS), [sessionId]);
  const place = cardPlace(sidebar);
  const unseen = place === 'other-shelf';
  const onShelf = sidebar?.onShelf;
  const { focus, follow } = useShellFocus();
  // Read by a press, and no dependency of it, or the chat would be handed new callbacks each time it tells of its shells.
  const shown = useRef(tray);
  useLayoutEffect(() => {
    shown.current = tray;
  });
  const press = useCallback(
    (next: { kind: 'bar' } | { kind: 'badge'; id: string }) => {
      follow(next.kind);
      const pressed: TrayStep = { ...next, unseen };
      step(pressed);
      if (nextTray(shown.current, pressed).card.open) onShelf?.('page');
    },
    [follow, step, unseen, onShelf],
  );
  const at = unseen ? undefined : openShellOf(tray.card, tray.shells);
  const chat = useMemo<ChatShellTray>(
    () => ({
      at,
      show: tray.show,
      onShown: () => step({ kind: 'shown' }),
      onBadge: (id) => press({ kind: 'badge', id }),
      onHeard: (told) => step({ kind: 'heard', told }),
    }),
    [at, tray.show, step, press],
  );
  return {
    chat,
    tray: {
      outputs,
      runs,
      shells: tray.shells,
      card: tray.card,
      place,
      focus,
      onBar: () => press({ kind: 'bar' }),
      onRow: (id) => step({ kind: 'row', id }),
      onClose: () => step({ kind: 'close' }),
      onShow: (id) => step({ kind: 'show', id }),
    },
  };
}
