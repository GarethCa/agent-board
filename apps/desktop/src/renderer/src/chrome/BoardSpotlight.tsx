import { useEffect, useRef, useState, type Ref } from 'react';
import type { Agent, Board, Shell, Zone } from '@agent-board/daemon/protocol';
import { useBoardCommands, type TileRef } from '../board/commands';
import { useViewSettings } from '../board/view-settings';
import { poppedOut, shownWindow } from '../windows/session-windows';
import { useSessionWindows } from '../windows/SessionWindows';
import { requestTab } from '../session/tab-request';
import { rowKeyOf, Spotlight, surfaceOfSubject, windowTargetOf, type SpotlightHandle, type SpotlightPlace } from './Spotlight';
import { boardOfSubject, type BoardSubject } from './spotlight-results';
import { useHuddleItems } from './huddle-items';

import { useToast } from '../ui';
import { boardPlace, boardToPickOn, expandedPlace, opensOnOtherBoard, pendingPickStep, pickLanding, popUpPick, popUpPlace, SWITCH_WAIT_MS, tabHostOf, takesWindowRow, windowOpensBeside, type BoardContext, type PendingPick } from './board-spotlight';

/** A pick on another board, done as picked once that board is shown. */
interface Pending extends PendingPick {
  boardName: string;
  subject: BoardSubject;
  open: boolean;
  windowedRow: boolean;
  beside: boolean;
}

/** The tile a session row is about, or undefined for a zone. */
const tileOf = (subject: BoardSubject): TileRef | undefined =>
  subject.kind === 'agent' ? { kind: 'agent', id: subject.agent.sessionId } : subject.kind === 'shell' ? { kind: 'shell', id: subject.shell.id } : undefined;

/**
 * The board window's ⌘K switcher. On the board, ↵ opens the session as a double-click on its tile does (⌘↵ too), and
 * ⇧↵ flies to the tile, pulses and selects it, opening nothing. In an expanded tile with the focus, ↵ flies to the
 * tile and ⌘↵ opens it; the expanded tile stays expanded. In the session window shown on
 * the board, ↵ switches it to the session, as ‹ › do; in the pop-up, the agent picked pops up in its place. A session
 * popped out into an OS window of its own comes forward there. A zone, or an item on a huddle's board, is brought into
 * view, out of the session window. A pull request or page opens as a tab of the session window or expanded tile, or
 * from the board in its agent's window, else a window of its own; ⇧↵ opens a session, pull request or page beside the
 * session in view, in a pane of its own. Under the pop-up setting (the default) a Windows group row of an agent is its
 * own row, so a pick off a session window never opens the agent's window; in a session window, a pick switches it.
 *
 * It finds every board's sessions, zones and items (`zones` is every board's), and the boards. A row of another board
 * switches to that board, and once it is shown, does there what the same keys do on the board: ↵ opens the session (⇧↵ too, from a session window),
 * or flies to the zone or item, and from an expanded tile flies to the tile. A Windows group row of another board's session
 * switches nothing: its window comes back over the board shown, or forward in its OS window.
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
}: {
  ref?: Ref<SpotlightHandle>;
  agents: readonly Agent[];
  shells: readonly Shell[] | undefined;
  zones: readonly Zone[];
  board?: Board;
  boards: readonly Board[];
  onOpenBoard(board: Board): void;
  onNewBoard(): void;
  /** Asks to pause the board shown, or resumes it, as the row picked says. */
  onPauseBoard(board: Board, wanted: 'pause' | 'resume'): void;
}) {
  const sessionWindows = useSessionWindows();
  const board = useBoardCommands();
  const [pending, setPending] = useState<Pending>();
  const toasts = useToast();
  const { clickOpens } = useViewSettings();
  const huddleItems = useHuddleItems(agents);

  const placeOf = (at: Element | null): SpotlightPlace<BoardContext> => {
    const popUp = at?.closest<HTMLElement>('[data-testid="agent-popup"]')?.dataset.sessionId;
    if (popUp !== undefined) return popUpPlace(popUp);
    const shown = shownWindow(sessionWindows.windows);
    if (shown !== undefined) return { context: { kind: 'window', id: shown.id }, mode: 'switch', current: rowKeyOf(shown), opensBeside: windowOpensBeside(shown.kind === 'session', [...poppedOut(sessionWindows.windows)]) };
    const expanded = at?.closest<HTMLElement>('.expanded-tile');
    const nodeId = expanded?.closest('.react-flow__node')?.getAttribute('data-id');
    const id = expanded?.dataset.sessionId ?? expanded?.dataset.shellId;
    // On the board, ⇧↵ has something to open a pull request or a page beside only with an agent selected, or for a pull request an agent opened.
    if (nodeId == null || id === undefined) return boardPlace(board.opensBeside);
    return expandedPlace(nodeId, id, expanded?.dataset.sessionId !== undefined);
  };

  /** Whether the session a row is about is out in an OS window of its own. */
  const popped = (subject: BoardSubject): boolean => {
    const target = windowTargetOf(subject);
    return target !== undefined && sessionWindows.windows.some((entry) => entry.id === target.id && entry.placement === 'popped');
  };

  const onPick = (context: BoardContext, subject: BoardSubject, open: boolean, windowedRow: boolean, beside: boolean): boolean => {
    const { windowed } = pickLanding(clickOpens, context.kind, { agent: subject.kind === 'agent', windowedRow: takesWindowRow(context.kind, windowedRow, open) });
    const home = boardOfSubject(subject, { zones, board: shownBoard?.id, agents });
    const other = boards.find((each) => each.id === boardToPickOn(home, shownBoard?.id, boards, windowed));
    if (other !== undefined) {
      if (context.kind === 'popup') board.closePopUp();
      setPending({ boardId: other.id, boardName: other.name, from: shownBoard?.id, until: Date.now() + SWITCH_WAIT_MS, subject, open: opensOnOtherBoard(context.kind, open), windowedRow, beside });
      onOpenBoard(other);
      return true;
    }
    if (context.kind === 'popup') {
      const agent = popUpPick(subject, windowed);
      if (agent !== undefined && board.popUpIn({ kind: 'agent', id: agent })) return true;
      // What the pop-up can't show opens as ⌘↵ opens it from the board, the pop-up closed: a shell, a zone, a pull
      // request, a row of the Windows group, an agent kept pinned on the board.
      board.closePopUp();
      return onPick({ kind: 'board' }, subject, true, windowed, false);
    }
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
    if (surface !== undefined && (beside || subject.kind === 'pr' || subject.kind === 'web' || subject.kind === 'document')) {
      const host = tabHostOf(context);
      if (host !== undefined) {
        requestTab(host, surface, { beside });
        return true;
      }
      // A session with nothing selected to be beside opens as ↵ opens it.
      if (board.openSurface(surface, beside)) return true;
    }
    const tile = tileOf(subject)!;
    // A row of the Windows group brings its window back, minimised or not, wherever ⌘K was pressed, and flies the board
    // to its tile behind it. ⌘↵ asks for what ↵ does: the window is the open form already. ⇧↵ on the board is not here
    // (`takesWindowRow`): it shows the tile alone.
    if (windowed) {
      board.showTile(tile);
      sessionWindows.show(windowTargetOf(subject)!);
      return true;
    }
    // Off a session window, as on the board: the tile ⌘K was pressed in, expanded, stays as it is.
    if (context.kind !== 'window') return open ? board.openTile(tile) : board.showTile(tile, { focus: true });
    // Out in an OS window of its own, it comes forward there, and the view here stays as it was: it can't show it.
    const target = windowTargetOf(subject)!;
    if (popped(subject)) {
      sessionWindows.show(target);
      return true;
    }
    sessionWindows.switchTo(context.id, target);
    return true;
  };

  // Once the board picked on is shown, and a frame after the switch has moved its view, the pick is done there as
  // picked, tried again each frame while its tiles load. It is dropped if another board is shown first, and given up,
  // with a toast, once its time runs out (the switch failed, or the tile never drew).
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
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
    const attempt = () => {
      if (pickRef.current({ kind: 'board' }, pending.subject, pending.open, pending.windowedRow, pending.beside)) setPending(undefined);
      else if (Date.now() >= pending.until) giveUp();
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
      windows={sessionWindows.windows}
      huddleItems={huddleItems}
      placeOf={placeOf}
      onPick={onPick}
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
