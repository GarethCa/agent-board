import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useToast } from '../ui';
import { paneIds, setSplitRatio, type SplitDirection } from '@agent-board/daemon/pane-layout';
import { isOwnedBy, type PackageScripts, type Shell, type ShellOwner } from '@agent-board/daemon/protocol';
import {
  OWN_SURFACE,
  paneOfSurface,
  placeSurface,
  reconcileWindow,
  removeSurface,
  selectSurface,
  singlePane,
  surfaceKey,
  changeWebTab,
  windowPanes,
  type Placement,
  type Surface,
  type WindowLayout,
} from '@agent-board/daemon/window-layout';
import { errorMessage } from '../../../shared/errors';
import { biggerSide, type Bigger } from './bigger-side';
import { closedShell, openShellAgain } from './closed-shell';
import type { ClosedTab } from './closed-tabs';
import { goneSince, goneWords, returningTo, type Returning } from './coming-back';
import { canShowAgain } from './reopen-tab';
import { couldNotReopen, useReopening, type ClosedIn, type Reopen } from './use-reopening';
import { hasPage } from '../review/review-page';
import { useAllReviewPages } from '../review/ReviewPagesProvider';
import { useSimulatorsAway } from '../board/items/simulators-on-board';
import { useSimulators } from '../board/items/use-simulators';
import { rowDigitTabs } from '../board/popup-tab-row';
import { bySession, nearestInDirection, paneGeometry, type Direction, type Rect } from './pane-geometry';
import { arrivalPlacement, expectArrival, noteDepartures, settleArrival } from './placements';
import { dropKey, dropMove, type TabDrag, type TabMove } from './shell-moves';
import { fullPath } from './folder-path';
import type { NewShell } from './new-tab-menu';
import { placeWhereRoom, splitBeside } from './open-beside';
import { recordScriptRun, scriptsFolderOf } from './recent-scripts';
import { screenRoom, type Growth } from './side-measure';
import { noRoomForSide, NO_SPLIT, ONE_SIDE, placeMade, SIDE_EDGES, WAY_TO, type NoRoom, type SideChoices } from './side-room';
import { noRoomToSplit } from './split-room';
import { chosenFontSize, DEFAULT_FONT_SIZE } from './terminal-size';
import { useTabRequest, type TabRequest } from './tab-request';
import {
  OWN_TAB,
  localServersOf,
  newWebTabs,
  pullRequestChoices,
  todoChoice,
  sessionChoices,
  surfaceAgentIds,
  shellOwner,
  windowOwner,
  tabAtDigit,
  tabKey,
  tabLiveShells,
  windowShells,
  windowSurfaces,
  windowTabs,
  worstState,
  type LocalServer,
  type ShellState,
  type TabOwner,
  type SessionTargets,
  type WindowSurface,
} from './tabs';
import { useDirectoryAgents, useLiveShells } from './use-live-board';
import { agentOfSurface, agentSurface, drawnLayout, droppedLayout, dropWords, keptUndrawn, sameSides, noteShown, opensBeside, rowTabOf, rowTabSurface, settleRow, surfaceOfDrag, surfaceWords, underCover, wholePlacement, type DropWords, type SettledRow, type ShownTabs } from './dropped-layout';
import { AS_OPENED, keysAfter, typeInSide, useKeysAt, type KeysHad } from './focus-request';
import type { SessionView } from './session-view';
import { agentOfDrag, draggedIn, draggedWithin, givesUp, surfaceDrag, surfaceMoveInto } from './window-drags';
import { closeHalf, fillFor, isOwnKey, joinHalves, layoutTabs, otherView, ownHalf, ownShows } from './own-halves';
import { ownTabNotice, windowPaneKey, type WindowPaneKey } from './window-keys';
import { closeTarget, pressOwnTab, useShownWindowClose, type CoveringView } from './close-key';

/** One pane of the window as it is drawn: where it is, and its strip's surfaces, the one it shows among them. */
export interface PaneView {
  id: string;
  /** Where it is in the window, as fractions of it. */
  rect: Rect;
  surfaces: WindowSurface[];
  active: WindowSurface;
  /** Whether another side, made bigger, is drawn over it. */
  behind?: boolean;
}

export interface WindowPanesControl {
  layout: WindowLayout;
  /** Whether its saved layout is read: until then it is laid out as one that has none. */
  read: boolean;
  /** Whether the window has shells of its own to open: not a tab window (slice 4), which holds no shell. */
  holdsShells: boolean;
  panes: PaneView[];
  /** Every surface of the window, each in one pane. */
  surfaces: WindowSurface[];
  /** The pane with the keyboard, and the one the window's keys act on. */
  focusedPane: PaneView;
  /** The tab with the keyboard: undefined once the one typed to has gone by itself, until a side is picked (`keysAfter`). */
  keysIn: string | undefined;
  /** What the split came back without, in a line, until it is read (`coming-back.ts`). */
  missing: string | undefined;
  /** Puts that line away. */
  readMissing(): void;
  /** In an agent's screen, the side made bigger, if one is; `toggle` makes one so, or shows all sides again. */
  bigger?: { side: string | undefined; toggle(paneId: string): void; showAll(): void } | undefined;
  /** What a tab's menu offers to do with the sides of an agent's screen: undefined in any other window, or for a tab it wouldn't draw. */
  sidesFor(surface: Surface): SideChoices | undefined;
  /** The session with the keyboard: in the surface the focused pane shows, its focused pane if it is split. */
  focusedSession: string | undefined;
  /** The session with the keyboard in the surface, kept while it isn't showing: the one last clicked, else its first. */
  focusIn(surface: WindowSurface): string | undefined;
  /** Whether the surface is the one its pane shows. */
  showing(key: string): boolean;
  /** Gives the session the keyboard, in whichever surface it is, and that surface's pane. */
  focus(sessionId: string): void;
  focusPane(paneId: string): void;
  /** Shows the surface in its pane, and gives that pane the keyboard. */
  select(key: string): void;
  /** Whether the surface's tab has a ×: every one but an agent's own while it is whole, and a shell tile's own while it is its only tab. */
  closable(surface: WindowSurface): boolean;
  /**
   * Closes a tab: a shell tab's shells end (once `confirmClose` says so, while one runs); another session's just leaves;
   * a half of the agent's own leaves the other as its whole tab, on the view that shows;
   * a web tab's page goes, and its partition's data with it.
   */
  close(key: string): void;
  /** The tab waiting to be closed until the user says so, as its shells still run. */
  closing: WindowSurface | undefined;
  confirmClose(confirmed: boolean): void;
  /** Its closed tabs, and those of the pop-up it is in: the last one reopens where it was. */
  reopen: Reopen;
  /**
   * Opens a shell tab in the pane (else the focused one), or `beside` it in a pane of its own: where the window's shells
   * start, in `cwd`, or running a script.
   */
  newTab(paneId?: string, options?: NewShell, beside?: boolean): void;
  /** Opens a shell tab in the pane, or `beside` it, in a folder the user browses for. */
  newTabAt(paneId?: string, beside?: boolean): void;
  /** What the window's scripts run last are kept by (`scriptsFolderOf`), once its agent is known. */
  scriptsFolder: string | undefined;
  scripts(): Promise<PackageScripts>;
  /** The other agents and shell tiles the + menu offers to show here as a tab. */
  sessionChoices: WindowSurface[];
  /** Shows another session as a tab of the pane. */
  showSession(paneId: string, surface: Surface): void;
  /** Puts the surface back as a tab of the pane with the window's own, ending a split it was alone in, and shows it. */
  unsplit(surface: Surface): void;
  /**
   * Shows the surface, with the keyboard: where its tab is, or, for anything but its own session or a shell tab of its
   * own not open here (a pull request, a web page, another session, a doc…), in a new tab of the pane (else the focused one).
   */
  open(surface: Surface, paneId?: string): void;
  /**
   * Shows the surface in a pane of its own right of the focused one (⌘↵ in ⌘K), the divider giving a terminal beside a
   * page 120 columns on a wide screen, else half; one already in another pane is only shown there. The window's own
   * session, or a shell tab of its own not open here, is shown as `open` shows it.
   */
  /** Opens `surface` beside the focused pane, or beside `besideOf` once that is shown. */
  openBeside(surface: Surface, besideOf?: Surface): void;
  /** Shows `url` in a web tab: one of the window's already at it, else a new one in the pane (else the focused one). */
  openWeb(url: string, paneId?: string): void;
  /** Keeps where a web tab's page went, to reload it there at the next start. */
  navigated(id: string, url: string): void;
  /** Names web tab `id`, kept as its page moves and at the next start; a blank name goes back to the page's. */
  nameWeb(id: string, name: string): void;
  /**
   * Opens a web tab in the pane, or `beside` it: at `url`, else with no page, its address bar for typing in, over the
   * `localServers` it offers. A `private` one keeps no login past itself, and is always a new one.
   */
  openWebTab(paneId: string, options: { url?: string; private?: boolean }, beside: boolean): void;
  /** The local dev servers the window's running shells listen on, each with the shell that runs it, for a blank web tab to offer. */
  localServers: LocalServer[];
  /** The agent's pull requests the + menu offers to open as a tab. */
  pullRequestChoices: { label: string; surface: Surface }[];
  /** The agent's to-do list, for the + menu to open as a tab: undefined outside an agent's window, or once it is shown. */
  todoChoice: Surface | undefined;
  /** Splits the pane (else the focused one), a new shell tab (as `newTab` opens one) in the new pane, beside it or below it, with the keyboard. */
  split(direction: SplitDirection, paneId?: string, options?: NewShell): void;
  /**
   * The details' Split: a shell tile's own panes split inside its tab, tmux-style, as they always have;
   * anything else splits the window, as ⌘D does. Undefined while the focused pane shows another session.
   */
  splitFromDetails: ((direction: SplitDirection) => void) | undefined;
  /** Saves where a divider between panes was left. */
  resize(splitId: string, ratio: number): Promise<void>;
  /** Whether a tab or pane dragged would land in this window, dropped at a pane's strip or body. */
  accepts(drag: TabDrag): boolean;
  /** Lands a dragged tab or pane at `placement`: moved within the window, or into it from another, in any OS window. */
  drop(drag: TabDrag, placement: Placement): void;
  /** What the halves of a pane say while `drag` is held at `placement`; undefined where it would change nothing. `view` is the one its agents show. */
  dropWords(drag: TabDrag, placement: Placement, view: SessionView): DropWords | undefined;
  /** Why an agent's screen can't take `drag` at `placement`, where that would make a side it has no room for; undefined where it can, and in any other window. */
  noRoomFor(drag: TabDrag, placement: Placement): NoRoom | undefined;
  /** What one of the window's tabs drags as. */
  dragOf(surface: WindowSurface): TabDrag | undefined;
  /** Takes in a tab as a call returned it. */
  apply(shell: Shell): void;
  /** How each shell tab's shells are doing, by surface key: the worst of them. */
  dots: ReadonlyMap<string, ShellState>;
  /** The window's pane keys (`windowPaneKey`), before the terminal or the board sees them. A held key acts once. */
  onKeyDown(event: KeyboardEvent): void;
  /**
   * One of the window's pane keys pressed where the window's page can't hear it, in a web tab's page: it acts on that
   * tab's pane, which takes the keyboard. Returns whether it was one.
   */
  paneKey(paneId: string, key: Parameters<typeof windowPaneKey>[0]): boolean;
}

const newId = () => crypto.randomUUID();

/** Each window's layout as this page last kept it or heard of it from the daemon, by its owner's drop key. */
const kept = new Map<string, WindowLayout | null>();

/** The owner's window layout as this page last kept it, or heard of it: what a tab window forgets as it closes. */
export const keptLayout = (owner: { kind: string; id: string }): WindowLayout | null | undefined => kept.get(dropKey(owner));

/** How long a window waits to read its layout again after reading it failed. */
const REREAD_MS = 3000;

/** The sessions a surface shows: its panes, or the agent's session. */
function sessionsOf(surface: WindowSurface): string[] {
  switch (surface.kind) {
    case 'tab':
      return paneIds(surface.tab.layout);
    case 'own-view':
      return [surface.sessionId];
    case 'agent':
      return [surface.agent.sessionId];
    case 'tile':
      return paneIds(surface.shell.layout);
    case 'pr':
    case 'web':
    case 'gate':
    case 'plan':
    case 'todo':
    case 'review':
    case 'review-page':
    case 'doc':
    case 'document':
    case 'simulator':
    case 'view':
      return [];
    default: {
      const unknown: never = surface;
      throw new Error(`a surface of no known kind: ${JSON.stringify(unknown)}`);
    }
  }
}

/**
 * The layout the daemon keeps for the window `key` names: `layout` (null for none kept yet) once read, or, while it
 * can't be read, `unread` with why. A window laid out while its layout is unread keeps nothing.
 */
type Stored = { key: string; layout: WindowLayout | null; unread?: string };

/**
 * The row of tabs over an agent's panes, whose agents open in them: `agents` are its others, that may show in the panes,
 * and `popped` the sessions in windows of their own, which aren't drawn here meanwhile.
 */
export interface AgentRow {
  agents: readonly string[];
  popped: readonly string[];
  /** The agent that takes the side the window's own tab leaves, dragged to an edge while it is all the window has. */
  fill: string | undefined;
  /**
   * Shows an agent or a view of the row (`rowTabOf`) in place of what is on, the keyboard going with it (`keys`) if it
   * was typed to. A view over every pane stays over it, unless a tab was dropped under that view (`uncovers`).
   */
  pick(id: string, keys: boolean, uncovers?: boolean): void;
}

/** The views in the row of tabs over an agent's panes, which can go in a side of them. `id`s are as `rowTabOf` names them. */
export interface RowViews {
  /** Those it can draw now. Any other in the kept layout stays in it, undrawn. */
  here: readonly { id: string; label: string }[];
  /** Whether one it can't draw now may only not have been read yet: it has its side meanwhile, so the split is kept whole. */
  unread(id: string): boolean;
  /** Whether one has gone for good, so that it leaves the layout: a whiteboard its huddle no longer has. */
  gone(id: string): boolean;
  /** Puts the tabs that left the panes back in the row. */
  back(ids: readonly string[]): void;
}

const NO_TABS: readonly string[] = [];

/** A tab asked for, and whether it was before the window opened. */
type WindowTabRequest = TabRequest & { opening: boolean };

/**
 * The panes of an agent's or a shell tile's session window, or a tab window's (slice 4):
 * each pane has its own strip of tabs, and the window keeps how they are laid out with the daemon, so it outlives a
 * restart; a tab moved in or out of it from another window is laid out by the daemon, which the window hears of. A window with no layout
 * kept yet shows one pane holding its tabs, as before panes; a tab split inside itself before panes has its split laid
 * out as panes by the daemon as the window reads its layout (`shell.unsplitTabs`). Tabs gone elsewhere leave their
 * pane (which closes when empty), and tabs arriving go where they were dropped, else where they last were here, else
 * the focused pane. Nothing is kept until the layout and every tab and session it might hold have been read.
 * While its agent waits on the user (`waiting`), a review that opens by itself goes behind what the window shows.
 * Undefined for a window with no owner, or a shell tile not listed yet.
 */
export function useWindowPanes(
  owner: TabOwner | undefined,
  options: {
    onProblem(problem: string | undefined): void;
    moves: ((move: TabMove) => void) | undefined;
    /** Whether a pop-up's row has the tabs, in place of the panes' own strips where it can. */
    inRow?: boolean;
    /** Whether the window's agent waits on the user. */
    waiting: boolean;
    /** Hears that a tab the user opened is in place, new or there already; not of one asked for from outside the window (`useTabRequest`). */
    onOpened?: (() => void) | undefined;
    /** The view drawn over the panes, if one is on: ⌘W acts on it, not on the tab hidden under it. */
    view?: CoveringView | undefined;
    /** The pop-up the panes are in, whose closed tabs are one list. */
    closedIn?: ClosedIn | undefined;
    /** The row of agents over the panes, in an agent's screen. */
    agentRow?: AgentRow | undefined;
    /** The views of an agent's screen. */
    rowViews?: RowViews | undefined;
    /** Whether no other agent is drawn, nor taken in: an expanded tile's. Their sides stay in the saved layout as they are. */
    ownAgentOnly?: boolean | undefined;
    /** An agent's screen: the part its sides are in, and whether it opens with the keyboard, and the views over it left by hand. Unset for a shell's or tabs' window. */
    screen?: { sides: RefObject<HTMLElement | null>; opening: boolean; viewsLeft: number; growth: () => Growth } | undefined;
    /** The view the agent's own session is on, and what picks it: its chat and its terminal can be in two sides. Unset for a shell's or tabs' window. */
    views?: { picked: SessionView; pick(view: SessionView): void } | undefined;
  },
): WindowPanesControl | undefined {
  const { onProblem, moves, inRow = false, waiting, onOpened, view, closedIn, agentRow, rowViews, ownAgentOnly = false, screen, views } = options;
  const named = owner === undefined ? undefined : windowOwner(owner);
  /** Whose shells the window's are: none in a tab window. */
  const shellsOf = owner === undefined ? undefined : shellOwner(owner);
  const key = named === undefined ? undefined : dropKey(named);
  const { shells, problem: shellsProblem, apply } = useLiveShells();
  /** The sessions the window shows, whose every change it renders for: the rest of the agents it knows by name alone. */
  const [watching, setWatching] = useState<readonly string[]>([]);
  const { agents, problem: agentsProblem } = useDirectoryAgents(watching);
  const [stored, setStored] = useState<Stored>();
  const [focusedPaneId, setFocusedPaneId] = useState<string>();
  const [sidesGiven, setSidesGiven] = useState(0);
  /** How many times a side of an agent's screen has been given the keyboard by hand: leaving a view gives it to the focused one. */
  const given = sidesGiven + (screen?.viewsLeft ?? 0);
  const [focused, setFocused] = useState<Record<string, string>>({});
  const [closingKey, setClosingKey] = useState<string>();
  /** A tab asked for (a row of the tile's shells chip) before the layout it is in was read. */
  const [requested, setRequested] = useState<readonly WindowTabRequest[]>([]);
  /** The layout last taken, for the window `key` names. */
  const committed = useRef<{ key: string; layout: WindowLayout | null }>(undefined);
  /** The layout as drawn, or as changed since: what a change, even one made as a call answers later, starts from. */
  const working = useRef<WindowLayout>(undefined);
  const openRef = useRef<(request: WindowTabRequest) => void>(undefined);
  /** Changes asked for before the layout was read (⌘D as the window opens), made once it is. */
  const early = useRef<((current: WindowLayout) => WindowLayout | null)[]>([]);

  useEffect(() => {
    if (named === undefined || key === undefined) return;
    let alive = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const read = () =>
      window.agentBoard.shells.unsplitTabs(named).then(
        ({ layout, tabs }) => {
          if (!alive) return;
          // Tabs the daemon just made are taken in first: a layout settled without them would lose them.
          for (const tab of tabs) apply(tab);
          committed.current = { key, layout };
          kept.set(key, layout);
          setStored({ key, layout });
        },
        // Laid out from its tabs meanwhile, keeping nothing: what the daemon has is kept until it can be read.
        (error: unknown) => {
          if (!alive) return;
          setStored((current) => (current?.key === key && current.unread === undefined ? current : { key, layout: null, unread: errorMessage(error) }));
          retry = setTimeout(read, REREAD_MS);
        },
      );
    void read();
    // A tab moved in or out from another window: the daemon laid it out, and this window takes that as it is.
    const unsubscribe = window.agentBoard.shells.onWindowLayout((change) => {
      if (!alive || dropKey(change.owner) !== key) return;
      clearTimeout(retry);
      committed.current = { key, layout: change.layout };
      kept.set(key, change.layout);
      // What a change made before the next render starts from: never the layout the move outdated.
      if (change.layout !== null) working.current = change.layout;
      setStored({ key, layout: change.layout });
    });
    return () => {
      alive = false;
      clearTimeout(retry);
      unsubscribe();
    };
    // `named` is a new object each render; its key names it.
  }, [key]);

  // Why the window can't be laid out as kept, if it can't: what it shows meanwhile is kept nowhere.
  const unreadable =
    stored !== undefined && stored.key === key && stored.unread !== undefined
      ? `could not read how the window was laid out (${stored.unread}): its saved layout is kept, and nothing here is saved until it can be read`
      : shellsProblem !== undefined
        ? `could not list the shells (${shellsProblem}): trying again`
        : agentsProblem !== undefined
          ? `could not list the agents (${agentsProblem}): trying again`
          : undefined;
  useEffect(() => {
    if (unreadable === undefined) return;
    onProblem(unreadable);
    return () => onProblem(undefined);
  }, [unreadable, onProblem]);

  const owned = shells?.filter((shell) => shellsOf !== undefined && isOwnedBy(shell, shellsOf)) ?? [];
  const read = named !== undefined && stored !== undefined && stored.key === key && shells !== undefined && agents !== undefined;
  const reviewPages = useAllReviewPages();
  const simulators = useSimulators();
  const onBoard = useSimulatorsAway(owner?.kind === 'agent' ? owner.agent.sessionId : undefined).map((each) => each.udid);
  /** The tabs of a layout still there to show: a review page's goes once its agent clears the page, a whiteboard's with it. */
  const tabsOf = (from: WindowLayout) => windowPanes(from).flatMap((pane) => pane.tabs.filter((tab) => (tab.kind !== 'review-page' || hasPage(reviewPages, tab)) && !(tab.kind === 'whiteboard' && rowViews?.gone(surfaceKey(tab)))));
  const shownBefore = read && stored.layout !== null ? tabsOf(stored.layout) : [];
  /** Whether the list that says a tab is still there is read. */
  const isKnown = (surface: Surface) =>
    rowViews?.unread(surfaceKey(surface)) !== true && (surface.kind !== 'review-page' || reviewPages !== undefined) && (surface.kind !== 'simulator' || simulators != null);
  /** A tab window with no tab left to show: it goes, and nothing of it is laid out or kept. */
  const empty = owner?.kind === 'tabs' && (!read || windowSurfaces(owner, [], shownBefore, { agents: agents ?? [], tiles: shells ?? [], simulators, onBoard }).length === 0);
  // Laid out from the lists only once they are all read: a layout settled against half a list would lose what it holds.
  const loaded = read && !empty;
  /** Whether what the window lays out may be kept: not while the layout the daemon has couldn't be read. */
  const keeps = loaded && stored.unread === undefined;
  const saved = loaded ? stored.layout : null;
  const shown = saved === null ? [] : tabsOf(saved);
  const watchingNow = surfaceAgentIds(owner, shown).join('\n');
  useEffect(() => setWatching(watchingNow === '' ? [] : watchingNow.split('\n')), [watchingNow]);
  const viewsHere = rowViews?.here.map((view) => view.id) ?? NO_TABS;
  const targets: SessionTargets = { agents: agents ?? [], tiles: shells ?? [], simulators, onBoard, viewLabels: new Map(rowViews?.here.map((view) => [view.id, view.label])) };
  const surfaces = owner === undefined ? [] : windowSurfaces(owner, owned, shown, targets);
  const shellsById = new Map(owned.map((shell) => [shell.id, shell]));
  const popped = agentRow?.popped ?? NO_TABS;
  const undrawnHere = (surface: Surface) => keptUndrawn(surface, { ownAgentOnly, popped, views: viewsHere, unread: rowViews?.unread });
  /** The agents and views not drawn here, whose tabs the layout keeps. */
  const undrawn = [...popped, ...shown.filter(undrawnHere).flatMap((surface) => rowTabOf(surface) ?? [])];
  /** What each pane of an agent's screen has shown, for the side a tab leaves to go back to. */
  const seen = useRef<ShownTabs>({});
  // A tab that arrives by itself goes where it is seen, never into a pane not drawn.
  const drawnHere = (paneId: string | undefined) => saved !== null && windowPanes(drawnLayout(saved, undrawn)).some((pane) => pane.id === paneId);
  const ownPaneId = saved === null ? undefined : paneOfSurface(saved, OWN_SURFACE)?.id;
  /** The whole layout, as it is kept: every change is made to it. */
  const layout = loaded
    ? reconcileWindow(
        saved,
        surfaces.map((surface) => surface.surface),
        {
          newId,
          into: (agentRow === undefined && undrawn.length === 0) || drawnHere(focusedPaneId) ? focusedPaneId : ownPaneId,
          placement: (surface) => {
            const shell = surface.kind === 'shell' ? shellsById.get(surface.shellId) : undefined;
            return shell === undefined || shellsOf === undefined ? undefined : arrivalPlacement(shellsOf, shell);
          },
        },
      )
    : singlePane(surfaces.length === 0 ? [{ kind: 'own' }] : surfaces.map((surface) => surface.surface));

  /** The layout as drawn. */
  const drawn = drawnLayout(layout, undrawn, seen.current);
  const had = useRef<KeysHad>(undefined);
  const keysAt = useKeysAt(screen?.sides, screen?.opening === true);
  /** The side focused as last drawn, and the tab closed by hand that goes as its shell ends. */
  const lastSide = useRef<string>(undefined);
  const closedByHand = useRef<string>(undefined);
  const keysWere = keysAt.current;
  const inside = keysWere === AS_OPENED || (keysWere !== undefined && keysWere === lastSide.current);
  const { held: gone, swaps } =
    screen === undefined || key === undefined || !loaded
      ? { held: false, swaps: false }
      : keysAfter(had.current, {
          screen: key,
          given,
          tabs: windowPanes(drawn).flatMap((pane) => pane.tabs.map(surfaceKey)),
          inside,
          covered: view !== undefined,
          closed: closedByHand.current,
        });
  const focusedNow = windowPanes(drawn).find((pane) => pane.id === focusedPaneId) ?? paneOfSurface(drawn, OWN_SURFACE) ?? windowPanes(drawn)[0]!;
  useEffect(() => {
    if (screen === undefined) return;
    // The keyboard goes with the side: one read afresh has another id, and one in the place of one gone takes it.
    // Not if the user, or a view just opened, has moved it since.
    if (inside && !gone && keysAt.current === keysWere) keysAt.current = focusedNow.id;
    lastSide.current = focusedNow.id;
    if (!loaded || key === undefined) return;
    const agent = isOwnKey(focusedNow.active) || agentOfSurface(focusedNow.tabs.find((tab) => surfaceKey(tab) === focusedNow.active)!) !== undefined;
    had.current = gone ? { ...had.current!, held: true } : { screen: key, tab: focusedNow.active, given, agent };
  });
  /**
   * The row, for a layout settled now: `keys` is whether an agent it shows in place of this one takes the keyboard, and
   * `uncovers` whether the view over every pane goes.
   */
  const rowNow = (keys: boolean, uncovers = false): SettledRow | undefined =>
    agentRow && {
      tabs: [...agentRow.agents, ...viewsHere],
      popped: undrawn,
      left: rowViews?.back,
      pick: (id) => agentRow.pick(id, keys, uncovers),
      uncovered: uncovers ? onOpened : undefined,
    };

  /** `next`, the agent's chat and terminal one tab again if one side has both, which is then on the view that side showed. */
  const joined = (next: WindowLayout): WindowLayout => {
    const { layout: whole, view: shows } = joinHalves(next);
    if (shows !== undefined) views?.pick(shows);
    return whole;
  };

  /** Takes `next` as the window's layout, noting which tabs left it and which arrived, and keeps it if it may. */
  const commit = (next: WindowLayout) => {
    if (!loaded || named === undefined || key === undefined) return;
    const before = committed.current?.key === key ? committed.current.layout : null;
    if (next === before) return;
    committed.current = { key, layout: next };
    working.current = next;
    if (shellsOf !== undefined) {
      if (before !== null) noteDepartures(shellsOf, before, next);
      for (const pane of windowPanes(next)) {
        for (const tab of pane.tabs) {
          const shell = tab.kind === 'shell' ? shellsById.get(tab.shellId) : undefined;
          if (shell !== undefined && (before === null || paneOfSurface(before, surfaceKey(tab)) === undefined)) settleArrival(shellsOf, shell);
        }
      }
    }
    setStored((current) => ({ key, layout: next, ...(current?.unread === undefined ? {} : { unread: current.unread }) }));
    if (!keeps) return;
    // Kept only over the layout it was made from: one made before a tab moved in or out, the daemon drops, and this
    // window hears of the move. Dropped otherwise, what the daemon has is what the next change starts from.
    const base = kept.get(key);
    kept.set(key, next);
    window.agentBoard.shells.setWindowLayout(named, next, base).then(
      (stored) => {
        if (stored !== next && kept.get(key) === next && JSON.stringify(stored) !== JSON.stringify(next)) kept.set(key, stored);
      },
      (error: unknown) => onProblem(`could not keep the window's layout: ${errorMessage(error)}`),
    );
  };
  working.current = layout;
  // Looked for before the effect below takes the layout they are missing from.
  const returning = useRef<{ key: string; to: Returning }>(undefined);
  const [big, setBig] = useState<Bigger>();
  const [missing, setMissing] = useState<{ key: string; words: string }>();
  useEffect(() => {
    if (screen === undefined || key === undefined || saved === null) return;
    const to = returning.current?.key === key ? returning.current.to : returningTo(saved);
    const { gone: left, next } = goneSince(to, layout, isKnown);
    returning.current = { key, to: next };
    const words = goneWords(left, to.saved, layout, (tab) => surfaces.find((surface) => surface.key === tab)?.label);
    if (words !== undefined) setMissing({ key, words });
  });
  // A layout settled afresh (a tab arrived or went) is taken as it is drawn, with any change asked for before it was read.
  useEffect(() => {
    if (!loaded) return;
    // Drawn from a layout this window has moved on from since (a tab moved in or out, heard of after this render): the
    // next render settles the one it took; this one, kept, would put back what moved.
    if (committed.current?.key === key && committed.current.layout !== saved) return;
    const asked = early.current.splice(0);
    const edited = joined(asked.reduce<WindowLayout>((current, edit) => edit(current) ?? current, layout));
    // One of the row's agents new to the row, or whose side is the last drawn, leaves the panes as it does.
    const row = rowNow(swaps);
    if (row === undefined) commit(edited);
    else settleRow(edited, row, commit, seen.current);
  });
  useEffect(() => {
    if (loaded && agentRow !== undefined) seen.current = noteShown(seen.current, drawn);
  });

  // A row of the tile's shells chip asks for its tab, shown once the layout it is in is read. One each render, so each
  // is placed in the layout the one before it left.
  const opened = useRef(false);
  useTabRequest(named?.id, (asked) => {
    const opening = !opened.current;
    setRequested((queued) => [...queued, ...asked.map((request) => ({ ...request, opening }))]);
  });
  // After the effect above has taken those asked for before the window opened.
  useEffect(() => {
    opened.current = true;
  }, []);
  useEffect(() => {
    const [next] = requested;
    if (!loaded || next === undefined) return;
    // Off the list as it is by then: another may have been added since this render.
    setRequested((queued) => queued.slice(1));
    openRef.current?.(next);
  }, [loaded, requested]);

  const showClosed = useRef<(tab: ClosedTab) => void>(undefined);
  const reopening = useReopening({
    own: key,
    ready: loaded,
    host: closedIn,
    show: showClosed,
    can({ owner: from, tab }) {
      if (tab.kind !== 'surface' || owner === undefined) return true;
      if (undrawnHere(tab.surface)) return false;
      const other = from === key ? undefined : agents?.find((agent) => dropKey({ kind: 'agent', id: agent.sessionId }) === from);
      return canShowAgain(tab.surface, other === undefined ? owner : { kind: 'agent', agent: other }, targets, reviewPages);
    },
  });

  const toasts = useToast();
  const closeWindow = useShownWindowClose();

  if (owner === undefined || named === undefined || empty) return undefined;

  /**
   * Changes the layout as it is now, which an answer arriving later may find moved on, and gives the result. `uncovers`
   * as in `rowNow`, for a drop under a view.
   */
  const change = (edit: (current: WindowLayout) => WindowLayout | null, uncovers = false): WindowLayout => {
    if (!loaded) {
      early.current.push(edit);
      if (uncovers) onOpened?.();
      return working.current!;
    }
    const edited = edit(working.current!);
    if (edited === null) return working.current!;
    const next = joined(edited);
    const row = rowNow(true, uncovers);
    if (row === undefined) {
      commit(next);
      if (uncovers) onOpened?.();
      return next;
    }
    return settleRow(next, row, commit, seen.current);
  };
  /** Gives the pane the keyboard, by hand. */
  const giveKeys = (paneId: string | undefined) => {
    setFocusedPaneId(paneId);
    // Typing goes where it is seen.
    setBig((current) => (current?.pane === paneId ? current : undefined));
    if (screen === undefined) return;
    keysAt.current = paneId;
    setSidesGiven((times) => times + 1);
  };
  /** Puts the surface at `placement`, showing it, and gives its pane the keyboard. */
  const placeAndShow = (surface: Surface, placement: Placement) => {
    const next = change((current) => selectSurface(placeSurface(current, surface, placement, newId), surfaceKey(surface)));
    giveKeys(paneOfSurface(next, surfaceKey(surface))?.id ?? placement.pane);
  };
  const run = (what: string, action: () => Promise<void>) => {
    onProblem(undefined);
    action().catch((error: unknown) => onProblem(`could not ${what}: ${errorMessage(error)}`));
  };

  const geometry = paneGeometry(drawn, (pane) => pane.id);
  /** The surfaces drawn. */
  const here = surfaces.filter((surface) => !undrawn.includes(rowTabOf(surface.surface) ?? ''));
  const byKey = new Map(here.map((surface) => [surface.key, surface]));
  const sideIds = windowPanes(drawn).map((pane) => pane.id);
  const bigger = biggerSide(big, key, sideIds);
  // As it renders, not in an effect: no hook may follow the return above.
  if (big !== undefined && bigger === undefined) setBig(undefined);
  const panes: PaneView[] = windowPanes(drawn).map((pane) => {
    const strip = pane.tabs.flatMap((tab) => byKey.get(surfaceKey(tab)) ?? []);
    return {
      id: pane.id,
      rect: bigger === pane.id ? { x: 0, y: 0, width: 1, height: 1 } : geometry.panes.find((each) => each.id === pane.id)!.rect,
      surfaces: strip,
      active: byKey.get(pane.active) ?? strip[0]!,
      ...(bigger !== undefined && bigger !== pane.id && { behind: true }),
    };
  });
  const focusedPane = panes.find((pane) => pane.id === focusedNow.id)!;
  const focusIn = (surface: WindowSurface) => {
    const sessions = sessionsOf(surface);
    const last = focused[surface.key];
    return last !== undefined && sessions.includes(last) ? last : sessions[0];
  };
  const paneOf = (surfaceKeyOf: string) => panes.find((pane) => pane.surfaces.some((surface) => surface.key === surfaceKeyOf));
  const select = (show: string) => {
    const pane = paneOf(show);
    if (pane === undefined) return;
    giveKeys(pane.id);
    change((current) => selectSurface(current, show));
  };
  /** Puts a shell tab the daemon just made at `placement`, showing it with the keyboard. */
  const showNew = (shell: Shell, placement: Placement) => {
    apply(shell);
    const surface: Surface = { kind: 'shell', shellId: shell.id };
    let why: NoRoom | undefined;
    const next = change((current) => {
      const made = placeMade(current, surface, placement, newId, (after) => noRoomIn(current, after));
      why = made.why;
      return selectSurface(made.layout, surfaceKey(surface));
    });
    if (why !== undefined) refuse(why);
    giveKeys(paneOfSurface(next, surfaceKey(surface))?.id ?? placement.pane);
    onOpened?.();
  };
  const paneOrFocused = (paneId: string | undefined) => (panes.some((pane) => pane.id === paneId) ? paneId! : focusedPane.id);
  const agentOf = agents?.find((each) => owner.kind === 'agent' && each.sessionId === owner.agent.sessionId);
  const scriptsFolder = owner.kind === 'shell' ? scriptsFolderOf({ shell: owner.shell, agents: agents ?? [] }) : agentOf && scriptsFolderOf({ agent: agentOf });
  /** Makes a shell tab, and keeps the script it runs as the one run last. */
  const makeShell = async (of: ShellOwner, { cwd, script }: NewShell) => {
    const shell = await window.agentBoard.shells.createTab(of, { ...(cwd !== undefined && { cwd: await fullPath(cwd) }), ...(script !== undefined && { script }) });
    if (script !== undefined && scriptsFolder !== undefined) recordScriptRun(scriptsFolder, script);
    return shell;
  };
  const newTab = (paneId?: string, options: NewShell = {}, beside = false) => {
    if (shellsOf === undefined) return;
    const pane = paneOrFocused(paneId);
    if (beside) {
      const asked = roomBeside({ kind: 'own' }, surfaceIn(pane)).edge;
      const other = asked === 'right' ? 'bottom' : 'right';
      const edge = noRoomAt(pane, asked) !== undefined && noRoomAt(pane, other) === undefined ? other : asked;
      split(edge === 'right' ? 'horizontal' : 'vertical', pane, options);
    }
    else run('open a shell', async () => showNew(await makeShell(shellsOf, options), { pane }));
  };
  /** What the pane shows, for a tab to open beside. */
  const surfaceIn = (paneId: string) => panes.find((pane) => pane.id === paneId)?.active.surface;
  const tabs = windowTabs(owner, owned);
  /** Ends a shell tab's shells, and with them the tab; or a shell tile's own panes, its next tab taking their place there. */
  const end = (surface: WindowSurface) => {
    if (surface.kind !== 'tab' || surface.tab.shell === undefined) return;
    const { shell } = surface.tab;
    // As they are now: both go with the shell.
    const was = placeOfSurface(working.current!, surface.key)?.placement;
    const kept = closedShell(shell, focusIn(surface));
    const ended = () => shellsOf !== undefined && reopening.shellClosed(shellsOf, was, kept, surface.label);
    if (surface.tab.id !== OWN_TAB) {
      closedByHand.current = surface.key;
      run('close the tab', async () => {
        await window.agentBoard.shells.delete(shell.id);
        ended();
      });
      return;
    }
    // The tab that becomes the tile's own is its next, in their order: the own tab takes its place in the window.
    const next = tabs[1]?.id;
    const at = next === undefined ? undefined : placeOfSurface(working.current!, tabKey(next));
    run('close the tab', async () => {
      const { tile, promoted } = await window.agentBoard.shells.closeOwnPanes(shell.id);
      apply(tile);
      ended();
      if (promoted !== next || at === undefined) return;
      const nextKey = tabKey(promoted);
      change((current) => {
        const without = paneOfSurface(current, nextKey) === undefined ? current : removeSurface(current, nextKey)!;
        const moved = paneOfSurface(without, at.placement.pane) === undefined ? without : placeSurface(without, { kind: 'own' }, at.placement, newId);
        return at.showing ? selectSurface(moved, OWN_SURFACE) : moved;
      });
    });
  };
  const shellStates = windowShells(owner, owned);
  const dots = new Map<string, ShellState>();
  for (const tab of tabs) {
    const worst = worstState(shellStates.filter((shell) => shell.tab === tab.id).map((shell) => shell.state));
    if (worst !== undefined) dots.set(tabKey(tab.id), worst);
  }
  /** The pane `surface` goes beside (the one holding `besideOf`, else the focused one), and how that pane is split for it. */
  const roomBeside = (surface: Surface, besideOf: Surface | undefined) => {
    const from = (besideOf === undefined ? undefined : paneOf(surfaceKey(besideOf))?.id) ?? focusedPane.id;
    // The focused pane's width, from what it shows: a single pane draws no box of its own.
    const box = document.querySelector(`[data-testid="session-tab-view"][data-pane="${CSS.escape(from)}"]:not([hidden])`)?.getBoundingClientRect();
    return { from, ...splitBeside(surface, box?.width ?? 0, chosenFontSize() ?? DEFAULT_FONT_SIZE) };
  };
  /** Why an agent's screen, laid out as `before`, has no room to be laid out as `after`. Any other window's panes have a limit of their own (`noRoom`). */
  const noRoomIn = (before: WindowLayout, after: WindowLayout): NoRoom | undefined => {
    if (screen === undefined) return undefined;
    const next = joinHalves(after).layout;
    // A pop-up grows as another agent comes beside its own: the side is as big as it will be then.
    const growth = opensBeside(next, undrawn) ? screen.growth() : undefined;
    return noRoomForSide(before, next, (each) => drawnLayout(each, undrawn, seen.current), screenRoom(screen.sides.current, growth));
  };
  /** Says why a side asked for isn't made, in place of the last time it was said. */
  const refuse = (why: NoRoom | typeof NO_SPLIT | typeof ONE_SIDE) => toasts.show({ id: 'no-side', tone: 'info', message: why });
  /** Why there is no room for a new shell at the `edge` of a pane of an agent's screen. */
  const noRoomAt = (pane: string, edge: 'right' | 'bottom') => noRoomIn(layout, placeSurface(layout, { kind: 'shell', shellId: 'new' }, { pane, edge }, newId));
  /** Places a tab asked for in the layout, and moves the keyboard to it unless the app opened it behind what is shown. One that wouldn't be drawn isn't. */
  const place = (request: WindowTabRequest) => {
    if (undrawnHere(request.surface)) return;
    const { from, edge, ratioOf } = roomBeside(request.surface, request.besideOf);
    let pane: string | undefined;
    change((current) => {
      const placed = placeWhereRoom(current, request, { paneId: from, newId, ratioOf, edge, waiting, opening: request.opening }, (after) => noRoomIn(current, after) === undefined);
      pane = placed.focused;
      return placed.layout;
    });
    if (pane !== undefined) giveKeys(pane);
  };
  /** Places a surface beside another; one that names the window's own session is shown as its own tab. */
  const placeBeside = (surface: Surface, besideOf?: Surface) => {
    const own = surface.kind === 'session' && owner.kind === 'agent' && surface.target.kind === 'agent' && surface.target.id === owner.agent.sessionId;
    place({ surface: own ? { kind: 'own' } : surface, beside: true, ...(besideOf === undefined ? {} : { besideOf }), opening: false });
  };
  /**
   * ⌘W on a tab that can't be closed. An agent's own tab, or a view that stays, in the session window shown on the board,
   * closes the window instead (its session keeps running); a shell's only tab keeps its window, with a notice; never the app's window.
   */
  const keepOwnTab = (repeat: boolean) => {
    const kind = view !== undefined ? 'view' : owner.kind === 'shell' ? 'shell' : 'agent';
    pressOwnTab(kind, repeat, closeWindow, () => toasts.show({ tone: 'info', message: ownTabNotice(kind) }));
  };
  /** Whether the agent's chat and terminal are in two sides. */
  const halved = here.some((surface) => surface.kind === 'own-view');
  const closable = (surface: WindowSurface) => surface.kind !== 'tab' || surface.tab.id !== OWN_TAB || halved || (owner.kind === 'shell' && tabs.length > 1);
  const close = (closeKey: string) => {
    const surface = byKey.get(closeKey);
    if (surface === undefined || !closable(surface)) return;
    if (halved && isOwnKey(closeKey)) {
      change((current) => {
        const { layout: whole, view: shows } = closeHalf(current, closeKey);
        if (shows !== undefined) views?.pick(shows);
        return whole;
      });
      if (screen !== undefined) setSidesGiven((times) => times + 1);
      return;
    }
    if (surface.kind !== 'tab') {
      // A Board or a whiteboard only goes back to the row.
      if (surface.surface.kind !== 'board' && surface.surface.kind !== 'whiteboard') reopening.closed(placeOfSurface(working.current!, closeKey)?.placement, { kind: 'surface', surface: surface.surface });
      change((current) => removeSurface(current, closeKey));
      // By hand, so the side left takes the keyboard.
      if (screen !== undefined) setSidesGiven((times) => times + 1);
      // A web tab's page goes, and its cookies and storage with it.
      if (surface.kind === 'web') window.agentBoard.webTabs.forget(surface.surface.id).catch(() => {});
      return;
    }
    // Asked first while a shell in it runs, as deleting a shell tile is.
    if (tabLiveShells(surface.tab) > 0) setClosingKey(closeKey);
    else end(surface);
  };
  showClosed.current = ({ at, tab }) => {
    if (tab.kind === 'row') return;
    /** Where it was, or in the focused pane once its own has gone. */
    const place = () => (at !== undefined && windowPanes(working.current!).some((pane) => pane.id === at.pane) ? at : { pane: focusedPane.id });
    if (tab.kind === 'surface') {
      // A web tab's page and logins went with its id: it loads its address afresh.
      const surface = tab.surface.kind === 'web' ? { ...tab.surface, id: newId() } : tab.surface;
      // First, as a view reopened with one side takes the place of the view over it.
      onOpened?.();
      if (paneOf(surfaceKey(surface)) === undefined) placeAndShow(surface, place());
      else select(surfaceKey(surface));
    } else if (shellsOf !== undefined) {
      openShellAgain(shellsOf, tab).then(
        (shell) => showNew(shell, place()),
        (error: unknown) => toasts.show({ tone: 'error', message: couldNotReopen(tab.paneName ?? tab.name, error) }),
      );
    }
  };
  /** Says why, and returns true, when the pane drawn by `selector` is too small to split; a pane not drawn, or not showing, is let be. */
  const noRoom = (selector: string, direction: SplitDirection) => {
    const box = document.querySelector(selector)?.getBoundingClientRect();
    // A pane mounted but hidden (a background tab) has no size to judge by.
    const why = box === undefined || box.width === 0 || box.height === 0 ? undefined : noRoomToSplit(box, direction, chosenFontSize() ?? DEFAULT_FONT_SIZE);
    if (why !== undefined) onProblem(why);
    return why !== undefined;
  };
  const split = (direction: SplitDirection, paneId?: string, options: NewShell = {}) => {
    if (shellsOf === undefined) return;
    const pane = paneOrFocused(paneId);
    const edge = direction === 'horizontal' ? 'right' : 'bottom';
    if (screen !== undefined) {
      const why = noRoomAt(pane, edge);
      if (why !== undefined) return void refuse(why);
    } else if (noRoom(`[data-testid="window-pane"][data-pane="${CSS.escape(pane)}"]`, direction)) return;
    run('split', async () => showNew(await makeShell(shellsOf, options), { pane, edge }));
  };
  /** Splits the shell tile's own panes at its focused one, tmux-style, the new shell after it with the keyboard. */
  const splitTile = (surface: WindowSurface & { kind: 'tab' }, direction: SplitDirection) => {
    const shell = surface.tab.shell;
    const pane = focusIn(surface);
    if (shell === undefined || pane === undefined) return;
    if (noRoom(`[data-testid="shell-pane"][data-session-id="${CSS.escape(pane)}"]`, direction)) return;
    run('split', async () => {
      const before = paneIds(shell.layout);
      const changed = await window.agentBoard.shells.split(shell.id, pane, direction);
      apply(changed);
      const added = paneIds(changed.layout).find((id) => !before.includes(id));
      if (added !== undefined) setFocused((current) => ({ ...current, [surface.key]: added }));
    });
  };
  const shownNow = focusedPane.active;
  const splitFromDetails =
    shownNow.kind !== 'tab'
      ? undefined
      : (direction: SplitDirection) => (owner.kind === 'shell' && shownNow.key === OWN_SURFACE ? splitTile(shownNow, direction) : split(direction));
  const surfaceOf = (surfaceKeyOf: string) => byKey.get(surfaceKeyOf)?.surface;
  // One kept undrawn is in the window too: it isn't taken in twice.
  const shows = (surfaceKeyOf: string) => surfaces.some((surface) => surface.key === surfaceKeyOf);
  /** The move a drag from another window (or a pane of a split from this one) makes, dropped at `placement`; none for a shell into a tab window. */
  const moveOf = (drag: TabDrag, placement: Placement): TabMove | undefined =>
    moves === undefined || (ownAgentOnly && agentOfDrag(drag) !== undefined)
      ? undefined
      : drag.kind === 'surface'
        ? surfaceMoveInto(drag, named, shows, wholePlacement(layout, placement, undrawn))
        : shellsOf === undefined
          ? undefined
          : dropMove(drag, { owner: shellsOf });
  /** The tab a drag from this window places in its panes: one of theirs, or an agent or a view of its row not in them yet. */
  const placedBy = (drag: TabDrag) => draggedWithin(drag, named, surfaceOf, viewsHere) ?? draggedIn(drag, named, agentRow?.agents ?? NO_TABS, shows);
  /** What takes the side `surface` leaves in `current`, dropped at `placement`. */
  const fillOf = (current: WindowLayout, surface: Surface, placement: Placement) =>
    fillFor(drawnLayout(current, undrawn), surface, placement, {
      tab: agentRow?.fill === undefined ? undefined : agentSurface(agentRow.fill),
      view: views && ownShows(layoutTabs(current), views.picked),
    });
  /** Whether it is a view of the agent's own tab put back in that tab, which has both. */
  const putBack = (surface: Surface, placement: Placement) => surface.kind === 'own-view' && !halved && !('edge' in placement) && placement.pane === paneOf(OWN_SURFACE)?.id;
  /** Whether it is the view over the only side, dropped where it is. */
  const inPlace = (surface: Surface, placement: Placement) => view?.tab !== undefined && view.tab === rowTabOf(surface) && !('edge' in placement) && panes.length === 1;
  /** The layout with a tab of this window dropped at `placement`: what was over the panes is in one of them then, or in the row. */
  const dropFrom = (current: WindowLayout, surface: Surface, placement: Placement) => {
    const from = underCover(current, view?.tab, surface, placement.pane, newId);
    return { from, next: droppedLayout(from, surface, placement, fillOf(from, surface, placement), newId, seen.current, undrawn) };
  };
  const droppedAt = (current: WindowLayout, surface: Surface, placement: Placement) => dropFrom(current, surface, placement).next;
  const noRoomFor = (drag: TabDrag, placement: Placement): NoRoom | undefined => {
    if (screen === undefined || !('edge' in placement)) return undefined;
    const surface = placedBy(drag);
    return noRoomIn(layout, surface === undefined ? placeSurface(layout, surfaceOfDrag(drag), wholePlacement(layout, placement, undrawn), newId) : droppedAt(layout, surface, placement));
  };
  /** Puts a tab of this window at `placement`, with the keyboard. */
  const land = (surface: Surface, placement: Placement) => {
    if (putBack(surface, placement) || inPlace(surface, placement)) return;
    setBig(undefined);
    // A view over the panes goes as the drop shows what it said it would.
    const next = change((current) => droppedAt(current, surface, placement), view !== undefined);
    giveKeys(paneOfSurface(next, surfaceKey(surface))?.id ?? placement.pane);
  };
  const toggleBigger = (pane: string) => {
    if (screen === undefined || key === undefined || panes.length < 2) return;
    giveKeys(pane);
    setBig(bigger === pane ? undefined : { key, pane, sides: sideIds });
  };
  /** The side drawn next to the side `from` that way, if any. */
  const sideTowards = (from: string, direction: Direction): string | undefined => {
    const shown = panes.filter((pane) => pane.behind !== true);
    const to = nearestInDirection(shown.map((pane) => pane.rect), shown.findIndex((pane) => pane.id === from), direction);
    return to === undefined ? undefined : shown[to]!.id;
  };
  const sidesFor = (surface: Surface): SideChoices | undefined => {
    if (screen === undefined || undrawnHere(surface)) return undefined;
    const side = paneOf(surfaceKey(surface))?.id;
    const pane = side ?? focusedPane.id;
    const half = surface.kind === 'own' && views !== undefined && !halved ? ownHalf(otherView(ownShows(layoutTabs(layout), views.picked))) : undefined;
    const beside: Placement = { pane, edge: 'right' };
    return {
      splits: SIDE_EDGES.map((edge) => {
        const { from, next } = dropFrom(layout, surface, { pane, edge });
        return { edge, why: sameSides(from, next, undrawn, seen.current) ? 'only' : noRoomIn(layout, next), moves: side !== undefined && sideTowards(side, WAY_TO[edge]) !== undefined, open: () => land(surface, { pane, edge }) };
      }),
      half: half && { why: noRoomIn(layout, droppedAt(layout, half, beside)), open: () => land(half, beside) },
      bigger: side === undefined || panes.length < 2 ? undefined : { on: bigger === side, toggle: () => toggleBigger(side) },
      menuClosed: () => document.activeElement === document.body && typeInSide(screen.sides.current),
    };
  };
  /** What a key press asks of these panes: the keys for sides are an agent's screen's only. */
  const keyOf = (event: Parameters<typeof windowPaneKey>[0]) => windowPaneKey(event, undefined, screen !== undefined);
  const accepts = (drag: TabDrag) => placedBy(drag) !== undefined || moveOf(drag, { pane: focusedPane.id }) !== undefined;

  const control: WindowPanesControl = {
    layout: drawn,
    read: loaded,
    holdsShells: shellsOf !== undefined,
    panes,
    surfaces: here,
    focusedPane,
    keysIn: gone ? undefined : focusedPane.active.key,
    missing: missing !== undefined && missing.key === key ? missing.words : undefined,
    readMissing: () => setMissing(undefined),
    bigger: screen && { side: bigger, toggle: toggleBigger, showAll: () => setBig(undefined) },
    sidesFor,
    focusedSession: focusIn(focusedPane.active),
    focusIn,
    showing: (showKey) => {
      const pane = paneOf(showKey);
      return pane?.active.key === showKey && pane.behind !== true;
    },
    focus(sessionId) {
      const surface = [focusedPane.active, ...panes.map((pane) => pane.active), ...surfaces].find((each) => sessionsOf(each).includes(sessionId));
      if (surface === undefined) return;
      setFocused((current) => ({ ...current, [surface.key]: sessionId }));
      const pane = paneOf(surface.key);
      if (pane !== undefined && pane.active.key === surface.key) giveKeys(pane.id);
    },
    focusPane: giveKeys,
    select,
    closable,
    close,
    // Gone meanwhile (closed elsewhere, moved away), nothing waits.
    closing: closingKey === undefined ? undefined : byKey.get(closingKey),
    confirmClose(confirmed) {
      setClosingKey(undefined);
      const surface = closingKey === undefined ? undefined : byKey.get(closingKey);
      if (confirmed && surface !== undefined) end(surface);
    },
    reopen: reopening,
    newTab,
    newTabAt: (paneId, beside) =>
      run('open a shell', async () => {
        const pane = paneOrFocused(paneId);
        const cwd = await window.agentBoard.zones.browseFolder('Open a shell in');
        if (cwd !== undefined) newTab(pane, { cwd }, beside);
      }),
    scriptsFolder,
    scripts: () => (shellsOf === undefined ? Promise.resolve({ runner: 'npm', scripts: [] }) : window.agentBoard.shells.scripts(shellsOf)),
    sessionChoices: sessionChoices(owner, shown, { agents: ownAgentOnly ? [] : (agents ?? []).filter((agent) => !undrawn.includes(agent.sessionId)), tiles: shells ?? [], simulators, onBoard }),
    showSession(paneId, surface) {
      placeAndShow(surface, { pane: paneId });
      onOpened?.();
    },
    unsplit: (surface) => placeAndShow(surface, { pane: paneOf(OWN_SURFACE)?.id ?? focusedPane.id }),
    open(surface, paneId) {
      const openKey = surfaceKey(surface);
      if (paneOf(openKey) !== undefined) select(openKey);
      else if (surface.kind !== 'own' && surface.kind !== 'shell') placeAndShow(surface, { pane: paneOrFocused(paneId) });
      onOpened?.();
    },
    openBeside(surface, besideOf) {
      placeBeside(surface, besideOf);
      onOpened?.();
    },
    openWeb: (url, paneId) => control.openWebTab(paneOrFocused(paneId), { url }, false),
    openWebTab(paneId, { url = '', private: isPrivate = false }, beside) {
      const open = url === '' || isPrivate ? undefined : surfaces.find((surface) => surface.kind === 'web' && surface.surface.url === url && surface.surface.private !== true);
      const id = newId();
      // A blank one takes the keyboard for its address.
      if (url === '') newWebTabs.add(id);
      const web: Surface = open?.surface ?? { kind: 'web', id, url, ...(isPrivate && { private: true }) };
      if (beside) control.openBeside(web, surfaceIn(paneId));
      else control.open(web, paneId);
    },
    navigated: (id, url) => void change((current) => changeWebTab(current, id, { url })),
    nameWeb: (id, name) => void change((current) => changeWebTab(current, id, { name })),
    localServers: localServersOf(shellStates),
    pullRequestChoices: pullRequestChoices(agentOf?.pullRequests ?? [], shown),
    todoChoice: todoChoice(owner, shown),
    split,
    splitFromDetails,
    resize: async (splitId, ratio) => {
      change((current) => setSplitRatio(current, splitId, ratio));
    },
    accepts,
    drop(drag, placement) {
      const why = noRoomFor(drag, placement);
      if (why !== undefined) return refuse(why);
      const surface = placedBy(drag);
      if (surface !== undefined) return land(surface, placement);
      const target = panes.find((pane) => pane.id === placement.pane);
      if (target !== undefined && givesUp(drag, placement, sessionsOf(target.active))) return;
      const move = moveOf(drag, placement);
      if (move === undefined) return;
      if (view !== undefined) onOpened?.();
      // The daemon moves a shell; this window lays it out where it was dropped once it hears of it. A tab that is only
      // a place in a window, the daemon lays out there itself.
      if (move.kind !== 'surface') expectArrival(move.kind === 'pane' ? move.sessionId : move.shellId, shellsOf!, wholePlacement(layout, placement, undrawn));
      moves!(move);
    },
    dropWords(drag, placement, inView) {
      const surface = placedBy(drag);
      const target = panes.find((pane) => pane.id === placement.pane);
      if (surface === undefined && (moveOf(drag, placement) === undefined || (target !== undefined && givesUp(drag, placement, sessionsOf(target.active))))) return undefined;
      if (surface !== undefined && (putBack(surface, placement) || inPlace(surface, placement))) return undefined;
      const nameOf = (id: string) => agents?.find((agent) => agent.sessionId === id)?.name;
      const ownId = owner.kind === 'agent' ? owner.agent.sessionId : '';
      const dropped = surface ?? surfaceOfDrag(drag);
      const from = surface === undefined ? layout : underCover(layout, view?.tab, dropped, placement.pane, () => 'covering');
      return dropWords(from, dropped, placement, fillOf(from, dropped, placement), (each, tabs) => surfaceWords(each, { ownId, view: inView, tabs, nameOf }), seen.current, undrawn);
    },
    noRoomFor,
    // A simulator drags onto the board, from an agent's window and until it is there.
    dragOf: (surface) => (surface.kind === 'simulator' && (owner.kind !== 'agent' || surface.away || moves === undefined) ? undefined : surfaceDrag(surface.surface, named, { alone: tabs.length === 1, canMove: moves !== undefined })),
    apply,
    dots,
    onKeyDown(event) {
      // The close question's keys are its own: the dialog's events bubble here through its portal.
      if (closingKey !== undefined) return;
      const pressed = keyOf(event.nativeEvent);
      if (pressed === undefined) return;
      // Before the terminal, and the board, whose ⌘D duplicates its selection, and the app menu, whose ⌘W closes the OS window.
      event.preventDefault();
      event.stopPropagation();
      if (pressed.kind === 'close') return closeShown(focusedPane, event.repeat);
      // A held key opens one tab or split, reopens one, and moves one.
      if (event.repeat && pressed.kind !== 'tab' && pressed.kind !== 'focus') return;
      act(pressed, focusedPane);
    },
    paneKey(paneId, key) {
      const pressed = keyOf(key);
      if (pressed === undefined || closingKey !== undefined) return pressed !== undefined;
      const pane = panes.find((each) => each.id === paneId) ?? focusedPane;
      giveKeys(pane.id);
      act(pressed, pane);
      return true;
    },
  };
  openRef.current = (request) => {
    // A request that names a session may name the window's own, which `placeBeside` shows as its own tab.
    if (request.beside && request.besideOf === undefined) placeBeside(request.surface);
    else place(request);
  };

  /** Does what one of the window's own keys asks, of `pane`. */
  function act(pressed: WindowPaneKey, pane: PaneView) {
    if (pressed.kind === 'focus') moveFocus(pressed.direction, pane);
    else if (pressed.kind === 'newTab') newTab(pane.id);
    else if (pressed.kind === 'close') closeShown(pane, false);
    else if (pressed.kind === 'split') split(pressed.direction, pane.id);
    else if (pressed.kind === 'reopen') reopening.reopen();
    else if (pressed.kind === 'move') moveShown(pressed.direction, pane);
    else if (pressed.kind === 'bigger') {
      // A view over the panes is all there is to see, whatever is under it.
      if (panes.length < 2 || view !== undefined) refuse(ONE_SIDE);
      else toggleBigger(pane.id);
    }
    else {
      const surface = tabAtDigit(inRow ? rowDigitTabs(panes, pane, OWN_SURFACE) : pane.surfaces, pressed.digit);
      if (surface !== undefined) select(surface.key);
    }
  }

  /** ⌘W: closes what shows, the view over the panes or `pane`'s tab. One with no × stays, and the window shown on the board closes, never the app's. A held key closes once. */
  function closeShown(pane: PaneView, repeat: boolean) {
    const target = closeTarget(view, closable(pane.active));
    if (target === 'kept') keepOwnTab(repeat);
    else if (repeat) return;
    else if (target === 'view') view?.close?.();
    else close(pane.active.key);
  }

  /**
   * Moves what shows, the view over the panes or `pane`'s tab, to the side that way, or splits it off at that edge where
   * there is none, as its menu would. With no room for that, it says why and moves nothing.
   */
  function moveShown(direction: Direction, pane: PaneView) {
    const surface = view === undefined ? pane.active.surface : view.tab === undefined ? undefined : rowTabSurface(view.tab);
    if (surface === undefined) return;
    const to = view === undefined ? sideTowards(pane.id, direction) : undefined;
    if (to !== undefined) return land(surface, { pane: to });
    const split = sidesFor(surface)?.splits.find((each) => WAY_TO[each.edge] === direction);
    if (split === undefined) return;
    if (split.why === undefined) split.open();
    else refuse(split.why === 'only' ? NO_SPLIT : split.why);
  }

  /**
   * Gives the keyboard to the nearest terminal that way: another pane's, or another pane of a split shell the focused
   * pane shows.
   */
  function moveFocus(direction: Direction, from: PaneView) {
    const slots = panes.flatMap((pane) => {
      if (pane.behind === true) return [];
      const surface = pane.active;
      const inside = surface.kind === 'tab' ? surface.tab.layout : surface.kind === 'tile' ? surface.shell.layout : undefined;
      if (inside === undefined) return [{ pane: pane.id, surface, session: focusIn(surface), rect: pane.rect }];
      return paneGeometry(inside, bySession, pane.rect).panes.map(({ id, rect }) => ({ pane: pane.id, surface, session: id, rect }));
    });
    const at = slots.findIndex((slot) => slot.pane === from.id && (from.id !== focusedPane.id || slot.session === control.focusedSession));
    const to = nearestInDirection(
      slots.map((slot) => slot.rect),
      at,
      direction,
    );
    const slot = to === undefined ? undefined : slots[to];
    // With nobody typed to, the key gives the keyboard even where there is no other side.
    if (slot === undefined && gone) giveKeys(from.id);
    if (slot === undefined) return;
    giveKeys(slot.pane);
    if (slot.session !== undefined) setFocused((current) => ({ ...current, [slot.surface.key]: slot.session! }));
  }

  return control;
}

/** Where the surface is in the layout, as a placement that puts something in its place, and whether its pane shows it. */
function placeOfSurface(layout: WindowLayout, key: string): { placement: { pane: string; index: number }; showing: boolean } | undefined {
  const pane = paneOfSurface(layout, key);
  if (pane === undefined) return undefined;
  return { placement: { pane: pane.id, index: pane.tabs.findIndex((tab) => surfaceKey(tab) === key) }, showing: pane.active === key };
}
