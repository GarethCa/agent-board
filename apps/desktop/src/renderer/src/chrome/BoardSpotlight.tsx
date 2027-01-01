import { useEffect, useRef, useState, type Ref } from 'react';
import type { Agent, Board, Shell, Zone } from '@agent-board/daemon/protocol';
import { useBoardCommands, type TileRef } from '../board/commands';
import { useViewSettings } from '../board/view-settings';
import { poppedOut, shownWindow } from '../windows/session-windows';
import { useSessionWindows } from '../windows/SessionWindows';
import { requestTab } from '../session/tab-request';
import { rowKeyOf, Spotlight, surfaceOfSubject, windowTargetOf, type PickAsks, type SpotlightHandle, type SpotlightPlace } from './Spotlight';
import { boardOfSubject, type BoardSubject } from './spotlight-results';
import { useHuddleItems } from './huddle-items';

import { useToast } from '../ui';
import type { WindowTarget } from '../../../preload/api';
import { boardPlace, boardToPickOn, expandedPlace, opensOnArrival, pendingPickStep, popUpPick, popUpPlace, sessionSubject, SWITCH_WAIT_MS, tabHostOf, tileSubjectOf, windowOpensBeside, type BoardAsks, type BoardContext, type PendingPick, type SessionSubject } from './board-spotlight';

/** A session a popped-out window's ⌘K asked for: its tile, its view, or that the board goes to its tile behind that window. */
export interface AskedPick {
  target: WindowTarget;
  asks: Exclude<BoardAsks, 'beside'>;
}

/** A pick done once its board is shown and its tile is there. */
interface Pending extends PendingPick {
  boardName: string;
  subject: BoardSubject;
  asks: BoardAsks;
}

/** The tile of an agent or a shell. */
const tileOf = (subject: SessionSubject): TileRef =>
  subject.kind === 'agent' ? { kind: 'agent', id: subject.agent.sessionId } : { kind: 'shell', id: subject.shell.id };

/**
 * The board window's ⌘K switcher. ↵ stays where ⌘K was pressed and ⇧↵ goes to the other side. On the board, ↵ flies to
 * the session's tile, pulses and selects it, opening nothing, and ⇧↵ (⌘↵ too) opens it as a double-click on its tile
 * does. In a view, ↵ shows the session there: the session window shown on the board switches to it, as ‹ › do; in the
 * pop-up, the agent picked pops up in its place; from an expanded tile, which stays expanded, it opens as from the board.
 * There ⇧↵ flies to the tile, the view out of its way: the pop-up closes, and the session window is minimised. A session
 * popped out into an OS window of its own comes forward there. A zone, or an item on a huddle's board, is brought into
 * view, out of the session window. A pull request or page opens as a tab of the session window or expanded tile, or
 * from the board in its agent's window, else a window of its own; ⌘↵ opens a session, pull request or page beside the
 * session in view, in a pane of its own. A session with a minimised window is viewed in it, brought back, whatever the
 * click setting: the pop-up it was picked in closes, and the session window switches to it.
 *
 * Whatever a pick opens, the board goes to its tile behind it (`follow`), so closing the view leaves you there: the
 * session's, or that of the agent whose pull request or document it is. On another board, that board is shown, and the
 * session window the pick opened in stays over it. Not for a tab opened in an expanded tile, which is on the board
 * itself: flying off would take it out of view, and the keyboard with it.
 *
 * It finds every board's sessions, zones and items (`zones` is every board's), and the boards. A row of another board
 * switches to that board, and once it is shown, does there what the keys asked for: flies to the tile, zone or item, or
 * opens the session as from the board.
 */
export function BoardSpotlight({
  ref,
  agents,
  shells,
  zones,
  board: shownBoard,
  boards,
  onOpenBoard,
  onNewBoard,
  onPauseBoard,
  pickAsked,
}: {
  ref?: Ref<SpotlightHandle>;
  agents: readonly Agent[];
  shells: readonly Shell[] | undefined;
  zones: readonly Zone[];
  board?: Board;
  boards: readonly Board[];
  /** Shows another board; with `keepWindow`, the session window shown stays over it, not sent to the dock. */
  onOpenBoard(board: Board, options?: { keepWindow: boolean }): void;
  onNewBoard(): void;
  /** Asks to pause the board shown, or resumes it, as the row picked says. */
  onPauseBoard(board: Board, wanted: 'pause' | 'resume'): void;
  /** What a popped-out window's ⌘K asked for, done as one picked on the board: a new one at each ask. */
  pickAsked?: AskedPick;
}) {
  const sessionWindows = useSessionWindows();
  const board = useBoardCommands();
  const { clickOpens } = useViewSettings();
  const [pending, setPending] = useState<Pending>();
  const toasts = useToast();
  const huddleItems = useHuddleItems(agents);

  const placeOf = (at: Element | null): SpotlightPlace<BoardContext> => {
    const popUp = at?.closest<HTMLElement>('[data-testid="agent-popup"]')?.dataset.sessionId;
    if (popUp !== undefined) return popUpPlace(popUp);
    const shown = shownWindow(sessionWindows.windows);
    if (shown !== undefined) return { context: { kind: 'window', id: shown.id }, mode: 'switch', current: rowKeyOf(shown), opensBeside: windowOpensBeside(shown.kind === 'session', [...poppedOut(sessionWindows.windows)]) };
    const expanded = at?.closest<HTMLElement>('.expanded-tile');
    const nodeId = expanded?.closest('.react-flow__node')?.getAttribute('data-id');
    const id = expanded?.dataset.sessionId ?? expanded?.dataset.shellId;
    // On the board, ⌘↵ has something to open a pull request or a page beside only with an agent selected, or for a pull request an agent opened.
    if (nodeId == null || id === undefined) return boardPlace(board.opensBeside);
    return expandedPlace(nodeId, id, expanded?.dataset.sessionId !== undefined);
  };

  /** Where the window of the session a row is about is; undefined for one with none. */
  const placementOf = (subject: BoardSubject) => {
    const target = windowTargetOf(subject);
    return target && sessionWindows.windows.find((entry) => entry.id === target.id)?.placement;
  };

  /** The board the subject is on, when that is another one ⌘K can switch to. */
  const otherBoardOf = (subject: BoardSubject): Board | undefined => {
    const home = boardOfSubject(subject, { zones, board: shownBoard?.id, agents });
    const other = boardToPickOn(home, shownBoard?.id, boards);
    return boards.find((each) => each.id === other);
  };

  /** Does the pick on `on`, shown first if it is another board (`show`), once the tile is there. */
  const pickOn = (on: Board | undefined, subject: BoardSubject, asks: BoardAsks, show = onOpenBoard) => {
    setPending({ boardId: on?.id, boardName: on?.name ?? 'the board', from: shownBoard?.id, until: Date.now() + SWITCH_WAIT_MS, subject, asks });
    if (on !== undefined && on.id !== shownBoard?.id) show(on);
  };

  /** Takes the board to the session's tile, on its own board, leaving the focus and the view open over it alone. */
  const follow = (subject: SessionSubject): boolean => {
    const other = otherBoardOf(subject);
    if (other === undefined) return board.showTile(tileOf(subject));
    pickOn(other, subject, 'follow', (on) => onOpenBoard(on, { keepWindow: true }));
    return true;
  };

  /** Opens what was picked, as its keys ask, where ⌘K was pressed. */
  const open = (context: Exclude<BoardContext, { kind: 'popup' }>, subject: BoardSubject, asks: PickAsks): boolean => {
    if (subject.kind === 'zone') {
      const shown = board.showZone(subject.zone.id);
      if (shown && context.kind === 'window') sessionWindows.close(context.id);
      return shown;
    }
    // An item on a huddle's board: the board shows it there, out of the session window.
    if (subject.kind === 'item') {
      board.showHuddleItem(subject.huddle, subject.item.id);
      if (context.kind === 'window') sessionWindows.close(context.id);
      return true;
    }
    const surface = surfaceOfSubject(subject);
    const beside = asks === 'beside';
    if (surface !== undefined && (beside || (subject.kind !== 'agent' && subject.kind !== 'shell'))) {
      const host = tabHostOf(context);
      if (host !== undefined) {
        requestTab(host, surface, { beside });
        return true;
      }
      // A session with nothing selected to be beside opens on its own.
      if (board.openSurface(surface, beside)) return true;
    }
    if (subject.kind !== 'agent' && subject.kind !== 'shell') return false;
    const target = windowTargetOf(subject)!;
    const placement = placementOf(subject);
    if (context.kind === 'window') {
      // Out in an OS window of its own, it comes forward there, and the view here stays as it was: it can't show it.
      if (placement === 'popped') sessionWindows.show(target);
      else sessionWindows.switchTo(context.id, target);
      return true;
    }
    // Its minimised window comes back, under the pop-up setting too.
    if (placement === 'docked' || (context.kind === 'expanded' && placement === 'popped')) {
      sessionWindows.show(target);
      return true;
    }
    // The tile ⌘K was pressed in, expanded, stays as it is.
    return board.openTile(tileOf(subject));
  };

  const onPick = (context: BoardContext, subject: BoardSubject, asks: PickAsks): boolean => {
    const owner = tileSubjectOf(subject, agents);
    // From the board, a pull request opens in its agent's window, on that agent's board.
    const other = otherBoardOf(context.kind === 'board' && asks === 'view' ? (owner ?? subject) : subject);
    if (other !== undefined) {
      if (asks === 'board') board.uncover();
      else if (context.kind === 'popup') board.closePopUp();
      pickOn(other, subject, asks);
      return true;
    }
    if (asks === 'board' && (subject.kind === 'agent' || subject.kind === 'shell')) {
      const shown = board.showTile(tileOf(subject), { focus: true });
      // The pop-up, or the session window over the board, would hide it.
      if (shown) board.uncover();
      return shown;
    }
    if (context.kind === 'popup') {
      const agent = popUpPick(subject);
      if (agent === undefined || placementOf(subject) === 'docked' || !board.popUpIn({ kind: 'agent', id: agent })) {
        // What the pop-up can't show opens as it does from the board, the pop-up closed: a shell, a zone, a pull
        // request, a session whose window comes back, an agent kept pinned on the board.
        board.closePopUp();
        return onPick({ kind: 'board' }, subject, 'view');
      }
    } else if (!open(context, subject, asks)) return false;
    // Once it is open: a pull request opened beside goes by the agent selected, and the board going to a tile selects it.
    // From the board, a pull request opened beside is a tab of the tile the click setting expands.
    const tabInTile = context.kind === 'expanded' || (context.kind === 'board' && asks === 'beside' && clickOpens === 'expand');
    const inTile = tabInTile && (asks === 'beside' || subject !== owner);
    if (owner !== undefined && !inTile) follow(owner);
    return true;
  };

  // Once the board picked on is shown, and a frame after the switch has moved its view, the pick is done there as
  // picked, tried again each frame while its tiles load. It is dropped if another board is shown first, and given up,
  // with a toast, once its time runs out (the switch failed, or the tile never drew).
  const latest = useRef({ onPick, follow, pickOn, otherBoardOf });
  latest.current = { onPick, follow, pickOn, otherBoardOf };
  // Asked for as the board's window opened, a session may not be listed yet: it is done once it is.
  const askedDone = useRef<AskedPick>(undefined);
  useEffect(() => {
    if (pickAsked === undefined || askedDone.current === pickAsked) return;
    const subject = sessionSubject(pickAsked.target, agents, shells ?? []);
    if (subject === undefined) return;
    askedDone.current = pickAsked;
    latest.current.pickOn(latest.current.otherBoardOf(subject) ?? shownBoard, subject, pickAsked.asks);
  }, [pickAsked, agents, shells, shownBoard]);
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const toastsRef = useRef(toasts);
  toastsRef.current = toasts;
  useEffect(() => {
    if (pending === undefined) return;
    const giveUp = () => {
      setPending(undefined);
      toastsRef.current.show({ id: 'spotlight pick on another board', tone: 'error', message: `Could not show that on ${pending.boardName}` });
    };
    const step = pendingPickStep(pending, shownBoard?.id, Date.now());
    if (step === 'drop') {
      if (Date.now() >= pending.until) giveUp();
      else setPending(undefined);
      return;
    }
    if (step === 'wait') {
      const timer = setTimeout(giveUp, pending.until - Date.now());
      return () => clearTimeout(timer);
    }
    let frame = 0;
    const { subject, asks } = pending;
    const tile = tileSubjectOf(subject, agentsRef.current);
    const done = (late: boolean) => {
      const atTile = asks === 'board' || tile === undefined || latest.current.follow(tile);
      return opensOnArrival(asks, atTile, late) && (asks === 'follow' || latest.current.onPick({ kind: 'board' }, subject, asks));
    };
    const attempt = () => {
      const late = Date.now() >= pending.until;
      if (done(late)) setPending(undefined);
      else if (late) giveUp();
      else frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(() => (frame = requestAnimationFrame(attempt)));
    return () => cancelAnimationFrame(frame);
  }, [pending, shownBoard?.id]);

  /** The zone of the session the view in focus shows, for a new agent named from there. */
  const zoneOf = (context: BoardContext): string | null => {
    if (context.kind === 'board') return null;
    const { id } = context;
    return agents.find((agent) => agent.sessionId === id)?.zoneId ?? shells?.find((shell) => shell.id === id)?.zoneId ?? null;
  };

  return (
    <Spotlight
      ref={ref}
      agents={agents}
      shells={shells}
      zones={zones}
      huddleItems={huddleItems}
      placeOf={placeOf}
      onPick={onPick}
      onPickCurrent={(subject) => {
        const picked = tileSubjectOf(subject, agents);
        if (picked !== undefined) follow(picked);
      }}
      canStartAgent={board.canStartAgent()}
      onNewAgent={(context, name) => board.newAgentNamed(name, zoneOf(context))}
      onCrew={(context, prefab, describe) => board.startCrew(prefab, zoneOf(context), describe)}
      boards={boards}
      board={shownBoard}
      onBoard={onOpenBoard}
      onNewBoard={onNewBoard}
      onNewWhiteboard={board.newWhiteboard}
      onPauseBoard={onPauseBoard}
    />
  );
}
