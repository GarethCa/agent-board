import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { Agent, AgentState, NeedsYouShows } from '@agent-board/daemon/protocol';
import { HUMAN_STATUS_LABELS, humanStatus } from '@agent-board/daemon/human-status';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { keyText, pressed, type KeyId } from '../keys/registry';
import { STATE_LABELS } from '../states';
import { useNeedsYouShows } from '../needs-you-setting';
import { Button, IconButton, Kbd, Menu, type MenuEntry } from '../ui';
import { tokenNumber } from '../theme';
import { usePopupFill } from '../board/popup-fill';
import { stepsSections } from '../whiteboard/section-keys';
import { capFrame, widestFrame, clampFrame, defaultFrame, fromFractions, maximisedAcross, resizeFrame, toFractions, type Bounds, type Edge, type Frame, type SavedFrame } from '../windows/window-frame';

// A session window's own parts, round what it shows: its place and size on the board, the steps through its zone's
// sessions, and leaving it by a click outside. An agent's window and a shell's or tab window's share them.

/** Where the window's session is among its group's, and how to step to the others. */
export interface WindowNav {
  /** From 0, in board order. */
  index: number;
  count: number;
  /** The zone the sessions share, or undefined for the board's loose sessions. */
  zone?: { name: string; color: string };
  /** The sessions either side: their names, and an agent's state, for the buttons' previews. */
  previous: { name: string; state?: AgentState };
  next: { name: string; state?: AgentState };
  /** Every session of the group, this one too, in board order, and how to show each in this window. */
  members: readonly { id: string; name: string; agent?: Agent; onShow(): void }[];
  /** Shows the previous (-1) or next (1) session in this window. */
  onStep(direction: -1 | 1): void;
}

/** On the board: where the window is and its size, and how to change them (resizing, Maximise and Restore). */
export interface BoardFrame {
  saved: SavedFrame | null;
  onChange(saved: SavedFrame): void;
}

/**
 * A pointer-down on the board outside the window minimises it, and carries on to do its normal job there. Not
 * outside: the window itself, the dock and its list of sessions, the onboarding "Back to setup" pill (that click closes the sign-in window and
 * needs the click to land), and anything portalled out of the board's DOM (menus, dialogs, popovers and toasts opened
 * from the window), which a click on is never inside the board. The listener is on the capture phase and never
 * stops the event, so the board still sees it. A drag that starts inside and ends outside has no pointer-down outside.
 */
export function useMinimiseOnClickOutside(root: RefObject<HTMLElement | null>, onMinimise: (() => void) | undefined) {
  const latest = useRef(onMinimise);
  latest.current = onMinimise;
  const active = onMinimise !== undefined;
  useEffect(() => {
    if (!active) return;
    const onPointerDown = (event: PointerEvent) => {
      const element = root.current;
      const target = event.target;
      if (element === null || !(target instanceof Node) || element.contains(target)) return;
      if (!element.offsetParent?.contains(target)) return;
      if (target instanceof Element && target.closest('.session-dock, .onboarding-away') !== null) return;
      // A click on the board's own buttons (the zones, the toolbar) only minimises: the click that follows is dropped.
      if (target instanceof Element && target.closest('.ui-island') !== null) swallowNextClick();
      latest.current?.();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [root, active]);
}

/**
 * Drops the click that ends this press, before it reaches what was pressed. It ends with that click, or just after the
 * press is let go or cancelled without one (a drag off the button), so a later keyboard click is never dropped.
 */
function swallowNextClick() {
  const stop = () => {
    document.removeEventListener('click', swallow, true);
    document.removeEventListener('pointerdown', stop, true);
    document.removeEventListener('pointerup', end, true);
    document.removeEventListener('pointercancel', end, true);
  };
  const swallow = (event: MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
    stop();
  };
  // The click follows the pointer-up in the same task: a timer runs after it.
  const end = () => setTimeout(stop);
  document.addEventListener('click', swallow, true);
  // Added during this pointer-down, so it only hears the next one.
  document.addEventListener('pointerdown', stop, true);
  document.addEventListener('pointerup', end, true);
  document.addEventListener('pointercancel', end, true);
}

/**
 * ‹ and › with ⌘[ and ⌘] (Ctrl+Shift+[ and ] off macOS, where Ctrl+[ is the terminal's Esc): each previews the
 * session it goes to. Disabled when the session is alone in its group.
 */
export function NavButtons({ nav }: { nav: WindowNav }) {
  const { count, onStep } = nav;
  const preview = (label: string, to: { name: string; state?: AgentState }, key: KeyId) => (
    <span className="session-nav-preview">
      <span className="session-nav-preview-muted">{label}</span>
      {to.name}
      {to.state !== undefined && <span className="session-nav-preview-muted">· {STATE_LABELS[to.state]}</span>}
      <Kbd>{keyText(key)}</Kbd>
    </span>
  );
  const alone = count < 2;
  const group = nav.zone?.name ?? 'Loose';
  return (
    <span className="session-nav" role="group" aria-label={`Sessions in ${group}`}>
      <IconButton
        icon={<ChevronLeft />}
        size="sm"
        aria-label="Previous session"
        tooltip={alone ? undefined : preview('Previous', nav.previous, 'window.previous')}
        disabled={alone}
        onClick={() => onStep(-1)}
      />
      <IconButton
        icon={<ChevronRight />}
        size="sm"
        aria-label="Next session"
        tooltip={alone ? undefined : preview('Next', nav.next, 'window.next')}
        disabled={alone}
        onClick={() => onStep(1)}
      />
    </span>
  );
}

/**
 * ⌘[ and ⌘] step through the group's sessions, before the board's own keys (they restack its selection), and wherever
 * the focus is, the terminal too. They are taken even for a session alone in its group: restacking the board's
 * selection behind this window would go unseen.
 */
export function useNavKeys(nav: WindowNav | undefined) {
  // Read through a ref: `nav` is new each render, and the listener need only be added once.
  const navRef = useRef(nav);
  navRef.current = nav;
  const stepping = nav !== undefined;
  useEffect(() => {
    if (!stepping) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const step = pressed('window.previous', event) ? -1 : pressed('window.next', event) ? 1 : undefined;
      if (step === undefined || navRef.current === undefined || stepsSections(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (navRef.current.count > 1) navRef.current.onStep(step);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [stepping]);
}

/** "3 of 7 · Frontend", with the zone's colour; a hollow dot and "Loose" for the board's loose sessions. */
export function NavCount({ nav }: { nav: WindowNav }) {
  return (
    <span className="session-nav-count" data-testid="session-nav-count">
      <b>{nav.index + 1}</b> of {nav.count} ·
      <span
        className="session-nav-dot"
        data-loose={nav.zone === undefined || undefined}
        // A zone's colour is its data, not a theme token.
        style={nav.zone === undefined ? undefined : { background: nav.zone.color }}
        aria-hidden
      />
      <span className="session-nav-count-name">{nav.zone?.name ?? 'Loose'}</span>
    </span>
  );
}

/**
 * How far down from the board's top edge a session window stays: on macOS, windowed, below the row of islands the traffic
 * lights float in, as its stylesheet places it filling the board (`.session-window-board`). Otherwise nothing. That row
 * ends below the lights' safe zone (shared/traffic-lights.ts) by construction: moving the board's lights means checking
 * this again. `board` is what the window is placed in, which inherits the board's `--toolbar-row`.
 */
function clearTop(board: HTMLElement): number {
  const { chrome, fullScreen } = document.documentElement.dataset;
  if (chrome !== 'inset' || fullScreen === 'true') return 0;
  // With the toolbar on a row of its own (chrome-folds.ts), below that row too.
  const toolbarRow = parseFloat(getComputedStyle(board).getPropertyValue('--toolbar-row')) || 0;
  return tokenNumber('--island-inset') + tokenNumber('--island-height') + tokenNumber('--space-2') + toolbarRow;
}

/**
 * The board window's size and place: maximised it fills the board as its stylesheet says; otherwise it is
 * placed at the saved frame, kept inside the board, and resized by dragging any of its edges or corners.
 */
export function useWindowFrame(root: RefObject<HTMLElement | null>, frame: BoardFrame | undefined) {
  const [bounds, setBounds] = useState<Bounds | undefined>();
  const [live, setLive] = useState<Frame | undefined>();
  const saved = frame?.saved ?? null;
  // Fills the board until a frame is kept, as the window always did.
  const maximised = saved === null || saved.maximised;
  const onChange = frame?.onChange;
  useEffect(() => {
    const parent = root.current?.offsetParent;
    if (!(parent instanceof HTMLElement) || onChange === undefined) return;
    const measure = () => setBounds({ width: parent.clientWidth, height: parent.clientHeight, top: clearTop(parent) });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    // Full screen hides the traffic lights, and the room kept for them goes with them.
    const restyled = new MutationObserver(measure);
    restyled.observe(document.documentElement, { attributes: true, attributeFilter: ['data-full-screen'] });
    // The toolbar taking a row of its own, or leaving it, moves the board's `--toolbar-row`, on its style; the board's
    // other properties there (the Captain's, the dock's) change often and move nothing this measures.
    const board = parent.closest<HTMLElement>('.board');
    const toolbarRow = () => board?.style.getPropertyValue('--toolbar-row') ?? '';
    let lastRow = toolbarRow();
    const rowMoved = new MutationObserver(() => {
      if (toolbarRow() === lastRow) return;
      lastRow = toolbarRow();
      measure();
    });
    if (board !== null) rowMoved.observe(board, { attributes: true, attributeFilter: ['style'] });
    return () => {
      observer.disconnect();
      restyled.disconnect();
      rowMoved.disconnect();
    };
  }, [root, onChange]);
  // On a wide screen, unless set to fill it, the window stops at the pop-up's cap, as the pop-up does.
  const fill = usePopupFill();
  const kept = saved === null || bounds === undefined ? undefined : capFrame(clampFrame(fromFractions(saved.frame, bounds), bounds), bounds, fill);
  const shown = live === undefined || bounds === undefined ? kept : capFrame(live, bounds, fill);
  const across = bounds === undefined ? undefined : maximisedAcross(bounds.width, fill);
  const style: CSSProperties | undefined =
    maximised && live === undefined
      ? across === undefined
        ? undefined
        : { left: across.left, right: 'auto', width: across.width }
      : shown === undefined
        ? undefined
        : { inset: 'auto', left: shown.x, top: shown.y, width: shown.width, height: shown.height };
  /** The window as drawn now, in the board's pixels. */
  const current = (): Frame | undefined => {
    const element = root.current;
    return element === null ? undefined : { x: element.offsetLeft, y: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight };
  };
  const toggleMaximised = () => {
    if (frame === undefined) return;
    if (bounds === undefined) return;
    const base = saved === null ? defaultFrame(bounds) : fromFractions(saved.frame, bounds);
    frame.onChange({ frame: toFractions(clampFrame(base, bounds), bounds), maximised: !maximised });
  };
  return {
    maximised: maximised && live === undefined,
    style,
    toggleMaximised,
    onHeaderDoubleClick(event: ReactMouseEvent) {
      // Empty header space only: a name, button or field takes its own double-click.
      const target = event.target as HTMLElement;
      if (target.closest('button, a, input, h2, .editable-name, .session-window-where, .session-nav, .ui-segmented') !== null) return;
      toggleMaximised();
    },
    startResize(event: ReactPointerEvent, edge: Edge) {
      const start = current();
      if (frame === undefined || start === undefined || bounds === undefined || event.button !== 0) return;
      event.preventDefault();
      const handle = event.currentTarget as HTMLElement;
      handle.setPointerCapture(event.pointerId);
      const origin = { x: event.clientX, y: event.clientY };
      let latest = start;
      const move = (next: PointerEvent) => {
        latest = resizeFrame(start, edge, next.clientX - origin.x, next.clientY - origin.y, bounds, widestFrame(bounds, fill));
        setLive(latest);
      };
      const stop = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', stop);
        handle.removeEventListener('pointercancel', stop);
        setLive(undefined);
        frame.onChange({ frame: toFractions(capFrame(latest, bounds, fill), bounds), maximised: false });
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', stop);
      handle.addEventListener('pointercancel', stop);
    },
  };
}


/** The zone's agents and shells as menu rows, each with its status, to show one in this window. */
const memberRows = (nav: WindowNav, sessionId: string, shows: NeedsYouShows): MenuEntry[] =>
  nav.members.map((member) => ({
    label: member.name,
    detail: member.id === sessionId ? 'Here' : member.agent ? HUMAN_STATUS_LABELS[humanStatus(member.agent, shows).status] : 'Shell',
    disabled: member.id === sessionId,
    onSelect: member.onShow,
  }));

/** The steps through the zone as menu rows, with their keys. */
const stepRows = (nav: WindowNav): MenuEntry[] => [
  { label: 'Previous', shortcut: keyText('window.previous'), disabled: nav.count < 2, onSelect: () => nav.onStep(-1) },
  { label: 'Next', shortcut: keyText('window.next'), disabled: nav.count < 2, onSelect: () => nav.onStep(1) },
];

/**
 * What a window's ⋯ has for its zone, since a narrow header drops its own controls for it: Previous and Next, and under
 * the Simplified design, whose header has the zone's pop-up, the zone's list as a submenu. Greyed while the zone has no other.
 */
export const zoneMenuRows = (nav: WindowNav, sessionId: string, simplified: boolean, shows: NeedsYouShows): MenuEntry[] => [
  ...(simplified ? [{ label: nav.zone ? `Go to another in ${nav.zone.name}` : 'Go to another loose session', disabled: nav.count < 2, entries: memberRows(nav, sessionId, shows) }] : []),
  ...stepRows(nav),
];

/** The zone as a pop-up: its agents and shells, each with its status, to show one here, and stepping through them. */
export function ZonePopUp({ nav, sessionId }: { nav: WindowNav; sessionId: string }) {
  const shows = useNeedsYouShows();
  const group = nav.zone?.name ?? 'Loose';
  const entries: MenuEntry[] = [
    { heading: group },
    ...memberRows(nav, sessionId, shows),
    'separator',
    ...stepRows(nav),
  ];
  return (
    <Menu align="start" entries={entries}>
      <Button variant="ghost" size="sm" className="session-window-zone" data-testid="session-window-zone" aria-label={`${group}: its agents`}>
        <span
          className="session-nav-dot"
          data-loose={nav.zone === undefined || undefined}
          // A zone's colour is its data, not a theme token.
          style={nav.zone === undefined ? undefined : { background: nav.zone.color }}
          aria-hidden
        />
        <span className="session-window-zone-name">{group}</span>
        <ChevronDown aria-hidden />
      </Button>
    </Menu>
  );
}
