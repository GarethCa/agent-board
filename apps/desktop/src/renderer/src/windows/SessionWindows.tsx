import { createContext, use, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { needsYouNow, type Agent, type Shell, type WindowOwner, type Zone } from '@agent-board/daemon/protocol';
import { windowPanes } from '@agent-board/daemon/window-layout';
import { tabWindowTitle } from '../session/tabs';
import { WINDOW_QUERY, windowTargetFrom, type ScreenPoint, type WindowTarget } from '../../../preload/api';
import { VIEW_KEYS, viewSaver } from '../../../shared/view-saver';
import { markSeen } from '../session/mark-seen';
import { agentPill } from '../states';
import { useNeedsYouShows } from '../needs-you-setting';
import { tokenNumber } from '../theme';
import { HeldPromptsNotice } from '../inbox/Inbox';
import { Pin, SquareArrowOutUpRight } from 'lucide-react';
import { useDock } from '../dock';
import { HarnessMark } from '../board/HarnessMark';
import { TileActionsContext } from '../board/tile';
import { Button, CloseButton, IconButton, Island, StatusPill, scrollIntoTrack, useSidewaysScroll, useToast } from '../ui';
import { SessionWindow } from '../session/SessionWindow';
import { AgentSessionWindow } from '../session/AgentSessionWindow';
import type { WindowNav } from '../session/window-chrome';
import type { WindowContent } from '../session/SessionBody';
import {
  closeWindow,
  inDock,
  minimiseWindow,
  minimisedWindows,
  pinWindow,
  popInWindow,
  popOutWindow,
  poppedOut,
  restoreWindows,
  showWindow,
  shownWindow,
  switchPoppedWindow,
  switchWindow,
  type SessionWindowEntry,
  type SessionWindows as Windows,
} from './session-windows';
import { sessionNav, type NavSession } from './session-nav';
import { frameFrom, openedMaximised, type SavedFrame } from './window-frame';

interface SessionWindowsValue {
  windows: Windows;
  /** Whether the windows saved from the last run have been taken back yet. */
  restored: boolean;
  /** Shows the target's window, opening it; a popped-out one is brought forward instead. */
  show(target: WindowTarget): void;
  minimise(id: string): void;
  /** Pins the window to the dock, or takes it off (Dock: Only what I pin). */
  pin(id: string, pinned: boolean): void;
  close(id: string): void;
  /** Pops the target's window out into an OS window of its own: at `at` on the screen, if given (a tab dragged out there). */
  popOut(target: WindowTarget, at?: ScreenPoint): void;
  /** Shows the target in the window `fromId` instead; a popped-out target is left where it is. */
  switchTo(fromId: string, target: WindowTarget): void;
}

const SessionWindowsContext = createContext<SessionWindowsValue | null>(null);

/** The board's session windows, for anything that opens one. */
export function useSessionWindows(): SessionWindowsValue {
  const value = use(SessionWindowsContext);
  if (value === null) throw new Error('useSessionWindows needs a SessionWindowsProvider');
  return value;
}

/** The board's windows when it opens: one shown if main opened the board for it (a pop-in with the board closed). */
function initialWindows(): Windows {
  const target = windowTargetFrom(new URLSearchParams(location.search), WINDOW_QUERY.show);
  return target === undefined ? [] : showWindow([], target);
}

/** The owner whose window layout the target's window shows. */
const windowOwnerOf = ({ kind, id }: WindowTarget): WindowOwner => (kind === 'session' ? { kind: 'agent', id } : { kind, id });

/**
 * Hands off the web tabs of the target's window (slice 4) as the window moves to another OS window, popped
 * out or back in: their pages wait for the window to open there and take them as they are, with no reload.
 */
export async function handOffWebTabs(target: WindowTarget): Promise<void> {
  const layout = await window.agentBoard.shells.windowLayout(windowOwnerOf(target)).catch(() => null);
  const webIds = layout === null ? [] : windowPanes(layout).flatMap((pane) => pane.tabs.flatMap((tab) => (tab.kind === 'web' ? [tab.id] : [])));
  await Promise.all(webIds.map((id) => window.agentBoard.webTabs.handOff(id).catch(() => {})));
}

/** Opening an agent's session counts as seeing what it asks, and reading its alert. */
function markTargetSeen(target: WindowTarget) {
  if (target.kind === 'session') markSeen(target.id, true);
}

/** How long the windows must stay put before where they are gets saved. */
const SAVE_WINDOWS_DELAY_MS = 200;

/**
 * Holds where every session window is, and hears when a popped-out one comes back or is closed. The windows are saved
 * as they change, and taken back when the board opens: popped-out ones are popped out again.
 */
export function SessionWindowsProvider({ children }: { children: ReactNode }) {
  const [windows, setWindows] = useState<Windows>(initialWindows);
  /** Whether the saved windows have been taken back, after which every change is saved. */
  const [restored, setRestored] = useState(false);
  /** The windows as last rendered, for what runs later: the restore, and the actions below. */
  const windowsRef = useRef(windows);
  windowsRef.current = windows;
  const saveWindows = useMemo(() => viewSaver((value) => window.agentBoard.view.set(VIEW_KEYS.windows, value), SAVE_WINDOWS_DELAY_MS), []);
  useEffect(() => {
    let cancelled = false;
    window.agentBoard.view
      .get(VIEW_KEYS.windows)
      .catch(() => null)
      .then((saved) => {
        if (cancelled) return;
        // On top of what is open now: a window may have been shown while the saved list was on its way.
        const before = windowsRef.current;
        const windows = restoreWindows(saved, before);
        setWindows((current) => restoreWindows(saved, current));
        // Those saved as popped out open again; one still out (the board was closed, not the app) is left where it is.
        for (const entry of windows) {
          if (entry.placement === 'popped' && !before.some((known) => known.id === entry.id)) {
            void window.agentBoard.windows.popOut(entry, { reveal: false });
          }
        }
        // A tab window the board lost track of still holds its tabs (the app quit as it popped out, say): out again.
        void window.agentBoard.shells.tabWindows().then(
          (kept) => {
            if (cancelled) return;
            for (const { owner, layout } of kept) {
              if (windows.some((entry) => entry.id === owner.id)) continue;
              const first = windowPanes(layout)[0]!.tabs[0]!;
              const target: WindowTarget = { kind: 'tabs', id: owner.id, title: tabWindowTitle(first) };
              setWindows((current) => popOutWindow(current, target));
              void window.agentBoard.windows.popOut(target, { reveal: false });
            }
          },
          () => {},
        );
        setRestored(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (restored) saveWindows(windows);
  }, [restored, saveWindows, windows]);
  useEffect(
    () =>
      // A tab window forgets its own tabs as it closes.
      window.agentBoard.windows.onReturned((target, how) =>
        setWindows((current) => (how === 'popIn' ? popInWindow(current, target) : closeWindow(current, target.id))),
      ),
    [],
  );
  // A popped-out window's ⌘K switcher showed another session in it.
  useEffect(() => window.agentBoard.windows.onSwitched((from, to) => setWindows((current) => switchPoppedWindow(current, from.id, to))), []);
  // The Window menu lists the minimised windows, and a pick of one restores it.
  // Reported only when the minimised ones change: main rebuilds the menu bar on each report, which closes a menu that is open.
  const minimised = JSON.stringify(minimisedWindows(windows).map(({ kind, id, title }) => ({ kind, id, title })));
  useEffect(() => {
    if (restored) window.agentBoard.minimised.report(JSON.parse(minimised));
  }, [restored, minimised]);
  // Stable, so what opens windows (every tile) doesn't re-render each time one moves.
  const actions = useMemo<Omit<SessionWindowsValue, 'windows' | 'restored'>>(
    () => ({
      show(target) {
        markTargetSeen(target);
        // Already out: bring its OS window forward.
        const popped = windowsRef.current.some((entry) => entry.id === target.id && entry.placement === 'popped');
        if (popped) void window.agentBoard.windows.popOut(target);
        else setWindows((current) => showWindow(current, target));
      },
      minimise: (id) => setWindows((current) => minimiseWindow(current, id)),
      pin: (id, pinned) => setWindows((current) => pinWindow(current, id, pinned)),
      close(id) {
        // A popped-out one closes its OS window, and hears back that it went.
        const popped = windowsRef.current.some((entry) => entry.id === id && entry.placement === 'popped');
        if (popped) void window.agentBoard.windows.close(id);
        setWindows((current) => closeWindow(current, id));
      },
      popOut(target, at) {
        markTargetSeen(target);
        const options = at === undefined ? undefined : { at };
        // Out already: moved to where it was let go, its web tabs where they are.
        if (windowsRef.current.some((entry) => entry.id === target.id && entry.placement === 'popped')) {
          void window.agentBoard.windows.popOut(target, options);
          return;
        }
        // Its web tabs' pages go with it, as they are, before its window here goes.
        void handOffWebTabs(target).then(() => {
          setWindows((current) => popOutWindow(current, target));
          void window.agentBoard.windows.popOut(target, options);
        });
      },
      switchTo(fromId, target) {
        markTargetSeen(target);
        setWindows((current) => switchWindow(current, fromId, target));
      },
    }),
    [],
  );
  // The Window menu's pick of a minimised window.
  useEffect(
    () =>
      window.agentBoard.minimised.onRestore((id) => {
        const entry = windowsRef.current.find((known) => known.id === id);
        if (entry !== undefined) actions.show(entry);
      }),
    [actions],
  );
  const value = useMemo(() => ({ windows, restored, ...actions }), [windows, restored, actions]);
  return <SessionWindowsContext value={value}>{children}</SessionWindowsContext>;
}

/** Which session or shell tile an element is about, for tests and styling. */
const idAttributes = ({ kind, id }: WindowTarget) =>
  kind === 'shell' ? { 'data-shell-id': id } : kind === 'tabs' ? { 'data-tab-window-id': id } : { 'data-session-id': id };

/** What the dock keeps clear of, on the bottom of the board. */
const DOCK_AVOIDS = '.island-bottom-left, .island-bottom-right, .board-minimap';

/** What mounting or unmounting makes the dock measure again: what it avoids, and the Edge rules panel that moves the zoom bar. */
const DOCK_CHROME = `${DOCK_AVOIDS}, .edge-rules, .master-panel`;

/**
 * Keeps the dock on the bottom row between the zones pill (bottom left) and the zoom bar (bottom right), centred in the
 * room between them and scrolling sideways when its pills do not fit (`useSidewaysScroll`). It sets `--dock-left` and
 * `--dock-right` on the board (and `--dock-lift`, how far a docked panel's bottom is raised to end above the dock), the room the dock leaves each side: what shows in its row at that side of the board, plus a gap,
 * measured again whenever the window, the board or any of them changes size, or the board's chrome mounts or unmounts
 * (the zones pill when the first zone is added, the Edge rules panel moving the zoom bar). The zones pill is capped, and gives
 * way to the dock's minimum width (`.zone-jump`), so the dock keeps it however many zones there are; it never collapses or moves up a row. Also scrolls
 * the pill that arrived in the dock last into view.
 */
function useDockScroll(ids: readonly string[]): RefObject<HTMLDivElement | null> {
  const track = useRef<HTMLDivElement | null>(null);
  const known = useRef<ReadonlySet<string>>(new Set());
  const key = ids.join('\n');
  const drawn = ids.length > 0;
  useSidewaysScroll(track, drawn);
  useEffect(() => {
    const element = track.current;
    if (element === null) return;
    const dock = element.parentElement!;
    const container = (dock.offsetParent ?? dock.parentElement!) as HTMLElement;
    const avoided = () => [...container.querySelectorAll<HTMLElement>(DOCK_AVOIDS)];
    // The most of the board's width, from one side, that what shows in the dock's row takes, and a gap.
    const taken = (side: 'left' | 'right') => {
      const edge = container.getBoundingClientRect();
      const row = dock.getBoundingClientRect();
      let most = 0;
      for (const thing of avoided()) {
        const box = thing.getBoundingClientRect();
        if (box.width === 0 || box.bottom <= row.top || box.top >= row.bottom) continue;
        // The zones pill is the left's, the zoom bar and minimap the right's, even where docked panels push them past the middle.
        if ((thing.matches('.island-bottom-left') ? 'left' : 'right') !== side) continue;
        most = Math.max(most, side === 'left' ? box.right - edge.left : edge.right - box.left);
      }
      return `${Math.round(most + tokenNumber('--size-dock-gap'))}px`;
    };
    // Set on the board, where the zones pill reads the right one too: it gives way to the dock's minimum, so the right is
    // measured first, and the left after the zones pill has settled to it.
    const clear = () => {
      container.style.setProperty('--dock-right', taken('right'));
      container.style.setProperty('--dock-left', taken('left'));
      // The docked panels (the Captain's) end at the dock's top edge, a gap above it.
      container.style.setProperty('--dock-lift', `${Math.round(container.getBoundingClientRect().bottom - dock.getBoundingClientRect().top + tokenNumber('--size-dock-gap') - tokenNumber('--island-inset'))}px`);
    };
    clear();
    const observer = new ResizeObserver(clear);
    const watched = new Set<Element>([dock]);
    observer.observe(dock);
    // The islands and the minimap come and go, so what is watched is looked at again whenever the page's markup changes.
    const watch = () => {
      // The docked panels move the zoom bar and minimap as they are resized, so they are watched too.
      for (const thing of [container, ...avoided(), ...container.querySelectorAll('.edge-rules, .master-panel')]) {
        if (watched.has(thing)) continue;
        watched.add(thing);
        observer.observe(thing);
      }
      clear();
    };
    watch();
    let frame = 0;
    const relevant = (node: Node) => node instanceof Element && (node.matches(DOCK_CHROME) || node.querySelector(DOCK_CHROME) !== null);
    const changed = new MutationObserver((records) => {
      if (!records.some((record) => [...record.addedNodes, ...record.removedNodes].some(relevant))) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(watch);
    });
    changed.observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener('resize', clear);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', clear);
      changed.disconnect();
      observer.disconnect();
      container.style.removeProperty('--dock-left');
      container.style.removeProperty('--dock-right');
      container.style.removeProperty('--dock-lift');
    };
  }, [drawn]);
  // The newest arrival, else (nothing new) nothing moves.
  useEffect(() => {
    const element = track.current;
    const arrived = ids.filter((id) => !known.current.has(id)).at(-1);
    known.current = new Set(ids);
    if (element === null || arrived === undefined) return;
    const pill = [...element.children].find((child) => (child as HTMLElement).dataset.dockId === arrived);
    // In the track only: scrollIntoView would scroll the boxes round it too, `overflow: hidden` ones (the app's) as well.
    scrollIntoTrack(element, pill);
  }, [key]);
  return track;
}

/**
 * The session window shown on the board, and the dock along the board's bottom edge with every other one: minimised
 * windows to restore, and popped-out ones to bring forward. `agents` gives an agent's window its live controls, and
 * `shells` (undefined until listed) a shell tile's window its panes. Once the board has `loaded` them, a window whose
 * agent or shell is gone (deleted while the board was closed, or since) is closed. `sessions`, where every agent's and shell's
 * tile sits, and `zones` let the shown window step through the other sessions of its tile's zone.
 */
export function SessionWindowsLayer({
  agents,
  shells,
  loaded,
  notice,
  sessions,
  zones,
  opensMaximised = false,
}: {
  agents: readonly Agent[];
  shells: readonly Shell[] | undefined;
  loaded: boolean;
  sessions: readonly NavSession[];
  zones: readonly Zone[];
  /** The double-click setting is Maximised session window: a window that opens fills the board, whatever size it was left at. */
  opensMaximised?: boolean;
  /** Shown at the top of the window shown on the board, such as the restart banner. */
  notice?: ReactNode;
}) {
  const { windows, restored, show, minimise, pin, close, popOut, switchTo } = useSessionWindows();
  const dock = useDock();
  const shows = useNeedsYouShows();
  const toasts = useToast();
  const { deleteAgent, deleteShell } = useContext(TileActionsContext);
  // undefined until the saved frame has been read, so the window never draws maximised and then jumps to its size.
  const [frame, setFrame] = useState<SavedFrame | null | undefined>(undefined);
  const saveFrame = useMemo(() => viewSaver((value) => window.agentBoard.view.set(VIEW_KEYS.windowFrame, value), SAVE_WINDOWS_DELAY_MS), []);
  useEffect(() => {
    window.agentBoard.view.get(VIEW_KEYS.windowFrame).then(
      (saved) => setFrame((current) => current ?? frameFrom(saved) ?? null),
      () => setFrame((current) => current ?? null),
    );
  }, []);
  const shown = shownWindow(windows);
  // Under the Maximised setting, a window that opens on the board fills it, even when another was shown (from the dock
  // or a tile). Stepping with ‹ › and the windows brought back at launch keep the size they had. In a layout effect,
  // so the change lands before the window is first painted.
  const shownBefore = useRef<{ id: string | undefined } | undefined>(undefined);
  const steppedTo = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    // The saved frame and the windows of the last run are still being read.
    if (frame === undefined || !restored) return;
    const previous = shownBefore.current ?? { id: shown?.id };
    shownBefore.current = { id: shown?.id };
    const next = openedMaximised({ previousId: previous.id, shownId: shown?.id, steppedTo: steppedTo.current, maximisedSetting: opensMaximised, kept: frame });
    steppedTo.current = undefined;
    if (next === undefined) return;
    setFrame(next);
    saveFrame({ ...next.frame, maximised: true });
  }, [shown, restored, opensMaximised, frame, saveFrame]);
  const step = (fromId: string, target: WindowTarget) => {
    steppedTo.current = target.id;
    switchTo(fromId, target);
  };
  const docked = windows.filter((entry) => inDock(entry, dock));
  const dockTrack = useDockScroll(docked.map((entry) => entry.id));
  const contentOf = ({ kind, id }: WindowTarget): WindowContent | undefined =>
    kind === 'shell'
      ? { kind, shellId: id, shell: shells?.find((shell) => shell.id === id) }
      : kind === 'session'
        ? { kind, sessionId: id, agent: agents.find((agent) => agent.sessionId === id) }
        : undefined;
  // A docked or popped-out session's pill: its name and state, to restore it, and a close for a docked one.
  const dockItem = (entry: SessionWindowEntry) => {
    const subject = contentOf(entry);
    const agent = subject?.kind === 'session' ? subject.agent : undefined;
    // The live name, so a rename shows in the dock.
    const name = agent?.name ?? (subject?.kind === 'shell' ? subject.shell?.name : undefined) ?? entry.title;
    return (
      <span key={entry.id} className="session-dock-item" data-testid="dock-item" data-dock-id={entry.id} {...idAttributes(entry)} data-placement={entry.placement} data-attention={agent !== undefined && needsYouNow(agent, shows)}>
        <Button
          size="sm"
          variant="ghost"
          className="session-dock-open"
          icon={entry.placement === 'popped' ? <SquareArrowOutUpRight /> : <HarnessMark harness={agent?.harness ?? 'shell'} />}
          tooltip={`${name}: ${entry.placement === 'popped' ? 'in its own window, bring it forward' : 'restore it'}`}
          onClick={() => show(entry)}
        >
          <span className="session-dock-name">{name}</span>
        </Button>
        {agent && <StatusPill {...agentPill(agent, shows)} />}
        {dock === 'pinned' && (
          <IconButton icon={<Pin />} size="xs" className="session-dock-pin" aria-label={`Unpin ${name}`} tooltip="Unpin from the dock" onClick={() => pin(entry.id, false)} />
        )}
        {entry.placement === 'docked' && (
          <CloseButton size="xs" aria-label={`Close ${name}`} tooltip="Close; the session keeps running" onClick={() => close(entry.id)} />
        )}
      </span>
    );
  };
  // A window the dock leaves out goes from the board with nothing to show where: the first time, a toast says.
  const goesToDock = shown === undefined || inDock({ ...shown, placement: 'docked' }, dock);
  const toldWhere = useRef(false);
  const minimiseShown = () => {
    if (shown === undefined) return;
    minimise(shown.id);
    if (goesToDock || toldWhere.current) return;
    toldWhere.current = true;
    toasts.show({
      id: 'minimised-away',
      message: 'Minimised: ⌘K or Window › Minimised brings it back',
      action: dock === 'pinned' ? { label: 'Pin to dock', onClick: () => pin(shown.id, true) } : undefined,
    });
  };
  const content = shown && contentOf(shown);
  const shownAgent = content?.kind === 'session' ? content.agent : undefined;
  const nav = shown && navOf(shown);
  function navOf(from: SessionWindowEntry): WindowNav | undefined {
    // Stepping goes past sessions popped out into their own OS windows: this window can't show them.
    const where = sessionNav(sessions, from.id, poppedOut(windows));
    if (where === undefined) return undefined;
    const zone = where.zoneId === null ? undefined : zones.find((known) => known.id === where.zoneId);
    const side = (target: WindowTarget) => {
      const subject = contentOf(target);
      const agent = subject?.kind === 'session' ? subject.agent : undefined;
      return { name: agent?.name ?? (subject?.kind === 'shell' ? subject.shell?.name : undefined) ?? target.title, state: agent?.state };
    };
    return {
      index: where.index,
      count: where.count,
      zone: zone && { name: zone.name, color: zone.color },
      previous: side(where.previous.target),
      next: side(where.next.target),
      members: where.group.map((target) => {
        const subject = contentOf(target);
        const agent = subject?.kind === 'session' ? subject.agent : undefined;
        return { id: target.id, ...side(target), agent, onShow: () => target.id !== from.id && step(from.id, target) };
      }),
      onStep(direction) {
        const to = direction === 1 ? where.next : where.previous;
        step(from.id, to.target);
        if (to.wrapped) toasts.show({ id: 'session-nav-wrapped', message: direction === 1 ? 'Back to the first' : 'Back to the last' });
      },
    };
  }
  // A window whose agent or shell has gone has nothing left to show: shown, docked or popped out. Once the board has
  // its agents and shells, windows taken back from the last run whose tile was deleted meanwhile go. After that, a
  // window goes when its tile does, but only one that was listed first: a session window may open a moment before
  // its tile is.
  const listed = useRef<Set<string> | undefined>(undefined);
  useEffect(() => {
    if (!loaded || !restored || shells === undefined) return;
    const known = new Set([...agents.map((agent) => agent.sessionId), ...shells.map((shell) => shell.id)]);
    const before = listed.current;
    listed.current = known;
    // A tab window is no session's: it goes when its last tab does.
    for (const entry of windows) if (entry.kind !== 'tabs' && !known.has(entry.id) && (before === undefined || before.has(entry.id))) close(entry.id);
  }, [loaded, restored, agents, shells, windows, close]);
  return (
    <>
      {shown && content && frame !== undefined && (
        <>
          <div className="session-window-scrim" aria-hidden />
          {shownAgent ? (
            // An agent's is its view's: Pop out and Delete are in its ⋯.
            <AgentSessionWindow
              key={shown.id}
              agent={shownAgent}
              agents={agents}
              popped={[...poppedOut(windows)]}
              onClose={() => close(shown.id)}
              onMinimise={minimiseShown}
              minimiseTip={goesToDock ? undefined : 'Minimise; it keeps running. Find it in ⌘K or Window › Minimised'}
              pin={dock === 'pinned' ? { pinned: shown.pinned === true, onToggle: () => pin(shown.id, shown.pinned !== true) } : undefined}
              nav={nav}
              frame={{
                saved: frame,
                onChange(next) {
                  setFrame(next);
                  saveFrame({ ...next.frame, maximised: next.maximised });
                },
              }}
              notice={
                <>
                  {notice}
                  <HeldPromptsNotice agent={shownAgent} />
                </>
              }
            />
          ) : (
          <SessionWindow
            key={shown.id}
            content={content}
            title={shown.title}
            placement="board"
            onClose={() => close(shown.id)}
            onDelete={() => (content.kind === 'session' ? deleteAgent(content.sessionId) : content.kind === 'shell' ? deleteShell(content.shellId) : undefined)}
            onMinimise={minimiseShown}
            minimiseTip={goesToDock ? undefined : 'Minimise; it keeps running. Find it in ⌘K or Window › Minimised'}
            pin={dock === 'pinned' ? { pinned: shown.pinned === true, onToggle: () => pin(shown.id, shown.pinned !== true) } : undefined}
            onPopOut={() => popOut(shown)}
            nav={nav}
            frame={{
              saved: frame,
              onChange(next) {
                setFrame(next);
                saveFrame({ ...next.frame, maximised: next.maximised });
              },
            }}
            notice={notice}
          />
          )}
        </>
      )}
      {docked.length > 0 && (
        <Island className="session-dock" role="navigation" aria-label="Dock" data-testid="session-dock">
          <span className="session-dock-label" aria-hidden>
            Dock
          </span>
          <div className="session-dock-track" ref={dockTrack} data-testid="session-dock-track">
            {docked.map(dockItem)}
          </div>
        </Island>
      )}
    </>
  );
}
