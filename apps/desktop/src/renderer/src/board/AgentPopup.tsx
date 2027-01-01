import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import { useEscStep } from '../keys/esc-ladder';
import { leaveToTile, useLeaveKeys } from '../keys/escape-hatch';
import { pressed } from '../keys/registry';
import { isTyping } from '../keys/typing';
import { escClosesFromBehind } from './agent-popup';
import { usePopupFill } from './popup-fill';
import { popupFrostScrim, usePopupFrost } from './popup-frost';
import { capBites, dragPopup, placePopup, POPUP_EDGES, popupSize, readPopupSize, writePopupSize, type Box, type PopupEdge, type Size } from './popup-size';
import { useBoardCommands } from './commands';
import { AgentView, type PopUpBoard } from './agent-view/AgentView';
import { PopupWideContext } from './agent-view/AgentViewHeader';
import { useOverBoard } from './window-over';
import type { PopUpSplitting } from './agent-view/use-agent-view-row';
import { opensBeside } from '../session/dropped-layout';
import { GrowthContext } from '../session/side-measure';
import { dropKey, useDropOver, useTabDrag } from '../session/shell-moves';
import { keptLayout } from '../session/use-window-panes';
import { becomesTile, isSimulatorDrag } from '../session/window-drags';

/**
 * An agent's pop-up: its session over the dimmed board, which stays where it was under it, opened by a double-click on
 * its tile or ⋯ → Open. Inside the board's window, so nothing takes the focus from the app. Three parts, each its own
 * slot: the header (mark, name and status, then the one action for what it is doing now, Expand, Pop out, More and ×
 * back to the tile) and the body (its session, as its window shows it), with no row of controls at its foot: its pull
 * requests and their checks are in More. It takes the keys as it opens, so the board's behind it act on nothing unseen.
 * ×, Esc, or a click on the dimmed board closes it, the tile selected.
 */
export function AgentPopup({
  agent,
  helpers,
  on,
  reached = 0,
  popped = [],
  nodeId,
  onClose,
  board: huddleBoard,
  boardHidden = false,
}: {
  agent: Agent;
  /** A huddle's helpers, each a tab after its chat's (`popUpHelpers`); undefined for an agent that is no huddle. */
  helpers?: readonly Agent[] | undefined;
  /** The helper's tab it opens on, as Answer does; else it opens on its chat. */
  on?: string | undefined;
  /** How many times it was reached again while open, and left as it is: it takes the keys back each time. */
  reached?: number | undefined;
  /** Every session popped out into a window of its own: a click on a helper's tab brings its window forward, and no side shows one. */
  popped?: readonly string[] | undefined;
  nodeId: string;
  onClose(): void;
  /** What a huddle's Board tab draws its board from; its agents are the ones its split picks from too. */
  board?: PopUpBoard | undefined;
  /** Whether a huddle's own board or a flow board is what is behind it: neither takes a whiteboard's tab. */
  boardHidden?: boolean | undefined;
}) {
  const root = useRef<HTMLElement>(null);
  const board = useBoardCommands();
  const dropsHere = useDropOver() === dropKey({ kind: 'agent', id: agent.sessionId });
  const leave = () => leaveToTile(root.current, onClose, board.selectNode);
  // Esc from its header, or ⌘Esc from anywhere in it, as a session window's; its terminal keeps its own Esc.
  useLeaveKeys(root, { leave: onClose, select: board.selectNode });
  // The keys are its own once it is up (its session takes them as a window's does, else the pop-up itself).
  useEffect(() => {
    const surface = root.current;
    if (surface && !surface.contains(document.activeElement)) surface.focus();
  }, []);
  // Reached again while open (⌘K), the keys go back to what had them in it.
  const lastFocused = useRef<HTMLElement>(null);
  useEffect(() => {
    const surface = root.current;
    if (reached === 0 || !surface || surface.contains(document.activeElement)) return;
    const last = lastFocused.current;
    (last !== null && surface.contains(last) ? last : surface).focus();
  }, [reached]);
  // Esc with the focus behind it, on the board: the pop-up is in front of all of it.
  useEscStep(
    'surface',
    (event) => escClosesFromBehind({ escape: pressed('window.escape', event), typing: isTyping(event), inPopUp: event.target instanceof Node && root.current?.contains(event.target) === true }),
    leave,
  );
  // Only a click that starts on the dimmed board closes it: a selection dragged out of its terminal ends there too.
  const pressedOnScrim = useRef(false);
  const onScrimDown = (event: PointerEvent) => {
    pressedOnScrim.current = event.target === event.currentTarget;
  };
  const onScrim = (event: MouseEvent) => {
    if (event.target === event.currentTarget && pressedOnScrim.current) leave();
    pressedOnScrim.current = false;
  };
  const scrim = useRef<HTMLDivElement>(null);
  const placed = useRef<HTMLDivElement>(null);
  useOverBoard(placed, 'popup');
  // Another agent beside its own, as its saved layout has it: grown to the board's edges, from the start where this page
  // has had that layout before.
  const [split, setSplit] = useState(() => opensBeside(keptLayout({ kind: 'agent', id: agent.sessionId }), popped));
  // Where it hasn't (the first opening since the app started), it isn't seen until it is read, or it would open small and grow.
  const [sized, setSized] = useState(() => keptLayout({ kind: 'agent', id: agent.sessionId }) !== undefined);
  const { style, edges, wide, splitSize } = usePopupSize(scrim, split);
  const growth = () => {
    const now = root.current;
    return now === null || splitSize === null ? { width: 0, height: 0 } : { width: splitSize.width - now.offsetWidth, height: splitSize.height - now.offsetHeight };
  };
  const onSplit = (now: boolean) => {
    setSplit(now);
    setSized(true);
  };
  const splitting: PopUpSplitting = { onSplit, agents: huddleBoard?.agents ?? [], popped: popped.filter((id) => id !== agent.sessionId) };
  const frost = popupFrostScrim(usePopupFrost());
  // A tab that would be a tile dragged out: the pop-up fades and draws in, so the board it goes on is seen round it. Its
  // phone's from the start; a shell's, which moves among its tabs too, once it is over the dimmed board.
  const drag = useTabDrag();
  const [overBoard, setOverBoard] = useState(false);
  useEffect(() => {
    if (drag === undefined) setOverBoard(false);
  }, [drag]);
  const givesWay = drag !== undefined && becomesTile(drag, boardHidden) && (isSimulatorDrag(drag) ? drag.from.id === agent.sessionId : overBoard);
  return (
    <div ref={scrim} className="agent-popup-scrim" data-testid="agent-popup-scrim" {...frost} data-gives-way={givesWay || undefined} onPointerDown={onScrimDown} onClick={onScrim} onDragOverCapture={(event) => setOverBoard(event.target === event.currentTarget)}>
      <div ref={placed} className="agent-popup-frame" data-unsized={!sized || undefined} style={style}>
        {/* nokey: the board's own keys (Delete, the arrows) leave the tiles behind it be. */}
        <section
          ref={root}
          className="agent-popup nokey"
          data-testid="agent-popup"
          data-session-id={agent.sessionId}
          // A shell tab dropped on it from another window, header too, joins its agent's tabs, as on a popped-out window.
          data-tab-drop={dropKey({ kind: 'agent', id: agent.sessionId })}
          data-drop-over={dropsHere || undefined}
          role="dialog"
          aria-modal="true"
          aria-label={`${agent.name}, pop-up`}
          tabIndex={-1}
          onFocusCapture={(event) => {
            if (event.target instanceof HTMLElement && event.currentTarget.contains(event.target)) lastFocused.current = event.target;
          }}
          data-huddle={helpers !== undefined || undefined}
          data-split={split || undefined}
        >
          <PopupWideContext.Provider value={wide}>
            <GrowthContext.Provider value={growth}>
            {/* A huddle's view is not a lone agent's, even of the same agent: a new one as its helpers come or go. */}
            <AgentView key={helpers === undefined ? 'agent' : 'huddle'} agent={agent} helpers={helpers} on={on} popped={popped} board={huddleBoard} everyHelper nodeId={nodeId} onClose={onClose} root={root} splitting={splitting} />
            </GrowthContext.Provider>
          </PopupWideContext.Provider>
        </section>
        {/* Split, it has all the board: nothing to drag. */}
        {/* Not while a tab is dragged: they fill half the margin, where it is over the board. */}
        {!split && drag === undefined && edges}
      </div>
    </div>
  );
}

/** How far, in px, a press on an edge moves before it is a drag: a click with a trackpad's jitter keeps no size. */
const DRAG_SLOP = 3;

/**
 * The pop-up's size on the board under `scrim`: the board's width less its margin, or the size dragged to from its
 * edges and corners, which every pop-up keeps through restarts. A double-click on an edge gives its default size back.
 * It stays centred as it is dragged, out to the board's edges whatever the cap.
 * Split, it grows to the board's edges, and has its size back as the split ends. On a wide screen (`wide`) it stops at
 * the cap's width, centred, unless set to fill it. Centred here, not by the CSS, so each edge is on a whole pixel.
 */
function usePopupSize(scrim: RefObject<HTMLElement | null>, split: boolean): { style: CSSProperties | undefined; edges: ReactNode; wide: boolean; splitSize: Size | null } {
  const fill = usePopupFill();
  const [room, setRoom] = useState<Box | null>(null);
  const [saved, setSaved] = useState(readPopupSize);
  const drag = useRef<{ edge: PopupEdge; x: number; y: number; start: Size; room: Size; moved: boolean; last: Size } | null>(null);
  // The room it has: the board less the scrim's padding, its margin. Before it is painted, and again whenever the scrim
  // or the window is resized: a window resize can move the scrim without changing its size (a sidebar opening as it
  // shrinks), and its place is what the pop-up's whole pixels are rounded against.
  useLayoutEffect(() => {
    const element = scrim.current;
    if (!element) return;
    const measure = () => {
      const pad = getComputedStyle(element);
      const [left, right, top, bottom] = [pad.paddingLeft, pad.paddingRight, pad.paddingTop, pad.paddingBottom].map(Number.parseFloat) as [number, number, number, number];
      // Where it is in the window too, so the pop-up's edges can land on whole pixels of the window.
      const box = element.getBoundingClientRect();
      setRoom({ x: box.left + element.clientLeft + left, y: box.top + element.clientTop + top, width: element.clientWidth - left - right, height: element.clientHeight - top - bottom });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [scrim]);
  const size = room === null ? null : popupSize(room, saved, { split, fill });
  const splitSize = room === null ? null : popupSize(room, saved, { split: true, fill });
  const dragged = (event: PointerEvent, held: NonNullable<typeof drag.current>) => dragPopup(held.start, held.edge, event.clientX - held.x, event.clientY - held.y, held.room);
  const onDown = (edge: PopupEdge) => (event: PointerEvent<HTMLElement>) => {
    if (size === null || room === null || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { edge, x: event.clientX, y: event.clientY, start: size, room, moved: false, last: size };
  };
  const onMove = (event: PointerEvent<HTMLElement>) => {
    const held = drag.current;
    if (held === null) return;
    held.moved ||= Math.abs(event.clientX - held.x) > DRAG_SLOP || Math.abs(event.clientY - held.y) > DRAG_SLOP;
    if (!held.moved) return;
    held.last = dragged(event, held);
    setSaved(held.last);
  };
  const onUp = (event: PointerEvent<HTMLElement>) => {
    const held = drag.current;
    if (held === null) return;
    drag.current = null;
    // A click, or the first of a double-click, keeps no size.
    if (held.moved) writePopupSize(dragged(event, held));
  };
  // A drag the system takes away keeps the size it reached, as a pointer-up there would.
  const onCancel = () => {
    const held = drag.current;
    drag.current = null;
    if (held?.moved) writePopupSize(held.last);
  };
  const onReset = () => {
    setSaved(null);
    writePopupSize(null);
  };
  const edges = POPUP_EDGES.map((edge) => (
    <div
      key={edge}
      className="agent-popup-edge"
      data-edge={edge}
      data-testid={`agent-popup-edge-${edge}`}
      aria-hidden
      title="Drag to resize · double-click for its default size"
      onPointerDown={onDown(edge)}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onCancel}
      onDoubleClick={onReset}
    />
  ));
  const place = size === null || room === null ? null : placePopup(room, size);
  return { style: place === null ? undefined : { width: place.width, height: place.height, marginLeft: place.x, marginTop: place.y }, edges, wide: room !== null && capBites(room), splitSize };
}
