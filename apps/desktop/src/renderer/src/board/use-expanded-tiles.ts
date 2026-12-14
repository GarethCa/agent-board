import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Agent, ExternalSession, Shell } from '@agent-board/daemon/protocol';
import { VIEW_KEYS, viewSaver } from '../../../shared/view-saver';
import type { SessionWindows } from '../windows/session-windows';
import { windowedOf } from './agent-popup';
import {
  allowingOverlap,
  bringToFront,
  collapsedBetween,
  collapseTile,
  expandedRoom,
  expandTile,
  frontToCollapse,
  keepExpanded,
  keepOverlaps,
  keepSizes,
  pinnedToOpen,
  rememberSize,
  resizeExpanded,
  windowedExpanded,
  withoutOverlaps,
  type ExpandedSizes,
  type ExpandedTiles,
  type OverlapsAllowed,
} from './expanded';
import { expandedTrace } from './expanded-trace';
import { keepTileSizes, withTileSize, type TileSize, type TileSizes } from './tile-size';
import { keepUnfolded, withUnfolded, type Unfolded } from './fold';
import { heldInCard, tileNodeId, type BoardNode } from './tiles';
import { keepHuddleViews, liveWhileOpen, restingOver, restsInTerminal, shownHuddleViews, huddleOver, huddlesLeavingTerminal, huddleViewOf, withHuddleTerminals, withHuddleView, type HuddleView, type HuddleViews } from './huddle-view';
import { useViewSettings, useViewSettingsLoaded } from './view-settings';
import type { SavedView } from './use-board-data';
import { useDisplaced } from './use-displaced';
import { keepPutDown, putDownIds, puttingDown, savedPutDown, withoutPutDown, type PutDown } from './put-down';

interface ExpandedTilesOptions {
  nodes: BoardNode[];
  loaded: boolean;
  agents: Agent[];
  /** Undefined until listed. */
  shells: Shell[] | undefined;
  externals: ExternalSession[];
  /** The session windows: a session shown in one is not also expanded. */
  windows: SessionWindows;
  /** Whether the saved session windows have been taken back. */
  windowsRestored: boolean;
  /** Lays the session tiles out again, with the expanded ones and the tile sizes as they are now. */
  relayout(): void;
  /** The tiles of each crew frame, by node id: an expanded tile pushes each crew aside as one. */
  crews: readonly (readonly string[])[];
  /** The agent whose pop-up is up, by session id: as with its session window, its tile is not also expanded. */
  poppedUp?: string;
}

/**
 * The tiles expanded in place and the sizes of compact tiles: which are open, back to front, how big
 * each is, and which two may overlap. Saved with the view as they change and laid out again; an expanded tile
 * collapses when its session goes or shows in its session window. Returns the nodes as drawn with them open.
 */
export function useExpandedTiles({ nodes, loaded, agents, shells, externals, windows, windowsRestored, relayout, crews, poppedUp }: ExpandedTilesOptions) {
  /**
   * The tiles expanded in place, back to front, with their sizes: the one place the board keeps
   * which are open.
   */
  const [expanded, setExpanded] = useState<ExpandedTiles>([]);
  /** The size each tile was last let go at once resized while expanded: it opens at that size again. */
  const [expandedSizes, setExpandedSizes] = useState<ExpandedSizes>({});
  const expandedSizesRef = useRef(expandedSizes);
  expandedSizesRef.current = expandedSizes;
  /** The size each compact tile was resized to, by node id: saved with the view, so it is the same after a restart. */
  const [tileSizes, setTileSizes] = useState<TileSizes>({});
  const tileSizesRef = useRef(tileSizes);
  tileSizesRef.current = tileSizes;
  /** The closed agents the user unfolded from their chips: the other closed agents are drawn as chips. */
  const [unfolded, setUnfolded] = useState<Unfolded>([]);
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const unfoldedRef = useRef(unfolded);
  unfoldedRef.current = unfolded;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const isExpanded = (nodeId: string) => expandedRef.current.some((entry) => entry.id === nodeId);
  /** The tiles pinned expanded, by node id: nothing but the user's Unpin, then Collapse, folds one. */
  const pinnedKey = agents.flatMap((agent) => (agent.pinnedExpanded ? [tileNodeId('agent', agent.sessionId)] : [])).join('\n');
  const pinned = useMemo<ReadonlySet<string>>(() => new Set(pinnedKey === '' ? [] : pinnedKey.split('\n')), [pinnedKey]);
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  /** `tiles` less the pinned ones, which `path` would have collapsed: traced as kept. */
  const unpinned = (path: string, tiles: readonly string[], trigger?: string) => {
    expandedTrace.kept(path, tiles.filter((id) => pinnedRef.current.has(id) && isExpanded(id)), trigger);
    return tiles.filter((id) => !pinnedRef.current.has(id));
  };
  /** The tiles that were expanded when their session window opened, to be expanded again when it closes (saved with the view). */
  const [hidden, setHidden] = useState<ExpandedTiles>([]);
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  /** Where the sessions' windows and the pop-up are: what `windowHolds` reads to keep a tile off the board or give it back. */
  const windowed = useMemo(() => windowedOf(windows, poppedUp), [windows, poppedUp]);
  /** The expanded tiles a tidy keeps room for: open, hidden by their session window, or pinned (`expandedRoom`). */
  const room = useMemo(() => expandedRoom(expanded, hidden, expandedSizes, pinned), [expanded, hidden, expandedSizes, pinned]);
  const roomRef = useRef(room);
  roomRef.current = room;
  /** Which tile the user dragged onto which, one of the two expanded: the two may overlap. */
  const [overlapsAllowed, setOverlapsAllowed] = useState<OverlapsAllowed>(new Map());
  /** The tiles the user put down while tiles were expanded: not pushed with their rows again while those stay open. */
  const [putDown, setPutDown] = useState<PutDown>(new Map());
  const putDownShown = useMemo(() => putDownIds(putDown), [putDown]);
  /** The huddles switched by hand to the card, the terminal or the board: the rest show as Settings says. */
  const [huddleViews, setHuddleViews] = useState<HuddleViews>({});
  const huddleViewsRef = useRef(huddleViews);
  huddleViewsRef.current = huddleViews;
  const openAs = useViewSettings().huddlesOpenAs;
  const openAsRef = useRef(openAs);
  openAsRef.current = openAs;
  const settingsLoaded = useViewSettingsLoaded();
  /** The node ids of the huddle chats drawn as their huddle, and of those whose huddle is over (`huddleOver`). */
  const { huddles, over: overNow } = useMemo(() => huddlesOf(agents), [agents]);
  /** The open huddles that opened while their huddle was live (`liveWhileOpen`): they keep their view until closed. */
  const liveOpenRef = useRef<ReadonlySet<string>>(new Set());
  const liveOpen = useMemo(() => {
    const open = [...expanded, ...hidden].map((entry) => entry.id);
    liveOpenRef.current = liveWhileOpen(liveOpenRef.current, open, overNow);
    return liveOpenRef.current;
  }, [expanded, hidden, overNow]);
  /** The over huddles that rest as their card: all but those still open since they were live. */
  const over = useMemo(() => restingOver(overNow, liveOpen), [overNow, liveOpen]);
  /** The views the tiles show: the switched ones, and the card for each over huddle resting. */
  const huddleViewsShown = useMemo(() => shownHuddleViews(huddleViews, over), [huddleViews, over]);
  const huddlesRef = useRef(huddles);
  huddlesRef.current = huddles;
  const overRef = useRef(over);
  overRef.current = over;
  /** Whether the tile is a huddle in the terminal view now. */
  const inTerminal = (nodeId: string) => restsInTerminal(huddlesRef.current, overRef.current, huddleViewsRef.current, openAsRef.current, nodeId);
  const inTerminalRef = useRef(inTerminal);
  inTerminalRef.current = inTerminal;
  /**
   * The nodes as drawn: the expanded tiles kept apart and what they would cover moved clear of them until they collapse
   *, a crew as one, never saved.
   */
  const shown = useDisplaced(nodes, expanded, overlapsAllowed, crews, tileSizes, pinned, putDownShown);
  const shownRef = useRef(shown);
  shownRef.current = shown;

  /** Puts back the expanded tiles and sizes saved with the view, in the render that shows the board's lists. */
  const restoreExpanded = useCallback((view: SavedView) => {
    setExpanded(view.expanded);
    setHidden(view.hiddenExpanded);
    setExpandedSizes(view.expandedSizes);
    setTileSizes(view.tileSizes);
    setUnfolded(view.unfolded);
    setOverlapsAllowed(view.overlapsAllowed);
    setPutDown(view.putDown);
    setHuddleViews(view.huddleViews);
  }, []);

  /** What the board does to its expanded tiles and tile sizes. */
  const actions = useMemo(
    () => ({
      /** Expands the tile at its last size, in front; opened, it makes room for itself, wherever it was dragged. */
      expand(nodeId: string) {
        setExpanded((current) => expandTile(current, nodeId, expandedSizesRef.current));
        setOverlapsAllowed((current) => withoutOverlaps(current, [nodeId]));
      },
      bringTileToFront: (nodeId: string) => setExpanded((current) => bringToFront(current, nodeId)),
      /**
       * Collapses the tile; not a huddle in the terminal view, which rests open (`restsInTerminal`): only the user's
       * own way back, `setHuddleView`, puts that back to its card.
       */
      collapse(nodeId: string, via?: string) {
        const path = via === undefined ? 'collapse' : `collapse.${via}`;
        if (unpinned(path, [nodeId]).length === 0) return;
        if (inTerminalRef.current(nodeId)) return;
        if (isExpanded(nodeId)) expandedTrace.noteCollapse(path, [nodeId]);
        setExpanded((current) => collapseTile(current, nodeId));
      },
      /**
       * Collapses the expanded tile in front, if any, from the user's Esc: a huddle in the terminal view is switched
       * to its card, and stays one. Those pinned expanded stay open: it collapses the one in front of the rest.
       */
      collapseFrontTile() {
        const { front, kept } = frontToCollapse(expandedRef.current, pinnedRef.current);
        expandedTrace.kept('collapseFront', kept);
        if (front === undefined) return;
        expandedTrace.noteCollapse('collapseFront', [front]);
        if (inTerminalRef.current(front)) setHuddleViews((current) => withHuddleView(current, front, 'card'));
        setExpanded((current) => collapseTile(current, front));
      },
      /**
       * Switches a huddle to the card, the terminal or the board, and it keeps that view: the terminal expands it in
       * place; the card, and the board (which rests as the card), collapse it to the card at rest.
       */
      setHuddleView(nodeId: string, view: HuddleView) {
        if (view !== 'terminal' && unpinned(`huddleView.${view}`, [nodeId]).length === 0) return;
        setHuddleViews((current) => withHuddleView(current, nodeId, view));
        if (view !== 'terminal') {
          if (isExpanded(nodeId)) expandedTrace.noteCollapse(`huddleView.${view}`, [nodeId]);
          setExpanded((current) => collapseTile(current, nodeId));
        } else {
          setExpanded((current) => expandTile(current, nodeId, expandedSizesRef.current));
          setOverlapsAllowed((current) => withoutOverlaps(current, [nodeId]));
        }
      },
      /** Resizes the expanded tile, and remembers the size it opens at again. */
      resizeExpandedTile(nodeId: string, size: TileSize) {
        setExpanded((current) => resizeExpanded(current, nodeId, size));
        setExpandedSizes((current) => rememberSize(current, nodeId, size));
      },
      /** Sets the compact tile's size, or puts it back to the default for undefined. */
      sizeTile: (nodeId: string, size: TileSize | undefined) => setTileSizes((current) => withTileSize(current, nodeId, size)),
      /** Unfolds a closed agent's chip to its tile, or folds it back to its chip. */
      setUnfolded: (nodeId: string, open: boolean) => setUnfolded((current) => withUnfolded(current, nodeId, open, agentsRef.current)),
      /** Lets the two tiles overlap, `nodeId` dropped onto `onto`, one of them expanded; any pair `nodeId` was in ends. */
      allowOverlap: (nodeId: string, onto: string | undefined) => setOverlapsAllowed((current) => allowingOverlap(current, nodeId, onto)),
      /** Ends the pairs the tiles are in, and forgets they were put down: they make room, and move with their rows, again. */
      freeOverlaps(nodeIds: readonly string[]) {
        setOverlapsAllowed((current) => withoutOverlaps(current, nodeIds));
        setPutDown((current) => withoutPutDown(current, nodeIds));
      },
      /**
       * The user put the tiles down, saved where they were drawn, beside the expanded tiles `besides` (`PutDown`): those
       * of them still open, for a drop done again.
       */
      putDown(nodeIds: readonly string[], besides: readonly string[]) {
        const open = new Set([...expandedRef.current, ...hiddenRef.current].map((entry) => entry.id).concat([...pinnedRef.current]));
        setPutDown((current) => puttingDown(current, nodeIds, besides.filter((id) => open.has(id))));
      },
    }),
    [],
  );

  // An agent's arrange moved these tiles and ended their overlaps in the saved view: they end here too, so this copy
  // never saves them back.
  useEffect(() => window.agentBoard.view.onFreed((ids) => actions.freeOverlaps(ids)), [actions]);
  // A tile expanded, collapsed, brought to the front or resized is laid out again.
  useEffect(() => {
    if (loaded) relayout();
  }, [loaded, expanded, tileSizes, unfolded, relayout]);
  // An expanded tile collapses when it goes: its agent or shell deleted, its external session dismissed.
  useEffect(() => {
    if (!loaded || shells === undefined) return;
    const present = presentTiles(agents, shells, externals);
    expandedTrace.noteCollapse('keepExpanded', expandedRef.current.flatMap((entry) => (present.has(entry.id) ? [] : [entry.id])), 'tile-gone');
    setExpanded((current) => keepExpanded(current, present));
    setExpandedSizes((current) => keepSizes(current, present));
    setTileSizes((current) => keepTileSizes(current, present));
    setOverlapsAllowed((current) => keepOverlaps(current, present));
    setPutDown((current) => withoutPutDown(current, [...current.keys()].filter((id) => !present.has(id))));
    setUnfolded((current) => keepUnfolded(current, agents));
    setHuddleViews((current) => keepHuddleViews(current, present));
  }, [loaded, agents, shells, externals]);
  // A tile pinned expanded is open whenever it is on the board: pinned while compact, or back after a restart of the app
  // or its agent, a reconnect or its session window left, closed or docked. Not while its session window or pop-up
  // holds it (`windowHolds`), nor before the saved windows are back.
  useEffect(() => {
    if (!loaded || !windowsRestored || shells === undefined || pinned.size === 0) return;
    const present = presentTiles(agents, shells, externals);
    const opening = pinnedToOpen(pinned, expanded, present, windowed, hidden);
    if (opening.length === 0) return;
    setExpanded((current) => opening.reduce((open, id) => expandTile(open, id, expandedSizesRef.current), current));
    setOverlapsAllowed((current) => withoutOverlaps(current, opening));
  }, [loaded, windowsRestored, pinned, agents, shells, externals, windowed, hidden, expanded]);
  // A huddle in the terminal view is expanded in place, its terminal drawn by the expanded tile; not while its
  // session window has it, nor before the setting that says which view it opens in is read.
  useEffect(() => {
    if (!loaded || !settingsLoaded || !windowsRestored) return;
    const terminals = huddles.filter((id) => huddleViewOf(huddleViews, id, openAs, over.has(id)) === 'terminal');
    const inWindows = new Set([...windows.map((entry) => tileNodeId(entry.kind === 'shell' ? 'shell' : 'agent', entry.id)), ...hidden.map((entry) => entry.id)]);
    const opening = terminals.filter((id) => !inWindows.has(id) && !expandedRef.current.some((entry) => entry.id === id));
    if (opening.length === 0) return;
    setExpanded((current) => withHuddleTerminals(current, terminals, inWindows, expandedSizesRef.current));
    // Opened as `expand` opens a tile: it makes room for itself again.
    setOverlapsAllowed((current) => withoutOverlaps(current, opening));
  }, [loaded, settingsLoaded, windowsRestored, huddles, over, huddleViews, openAs, windows, hidden]);
  // Whether the tiles pinned expanded and the huddles in the terminal view are open again: set after the effects above
  // open them, so it turns true in the same render as they do.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    if (loaded && settingsLoaded && windowsRestored && shells !== undefined) setRestored(true);
  }, [loaded, settingsLoaded, windowsRestored, shells]);
  // The default turned from Terminal to Card or Board: the huddles not switched by hand go back to their card.
  // Not the saved setting being read, which is no change.
  const openAsBefore = useRef<typeof openAs | undefined>(undefined);
  useEffect(() => {
    if (!settingsLoaded) return;
    const before = openAsBefore.current;
    openAsBefore.current = openAs;
    const leaving = before === undefined ? [] : unpinned('huddlesLeavingTerminal', huddlesLeavingTerminal(huddlesRef.current, overRef.current, huddleViewsRef.current, before, openAs), 'open-as-changed');
    if (leaving.length === 0) return;
    expandedTrace.noteCollapse('huddlesLeavingTerminal', leaving.filter(isExpanded), 'open-as-changed');
    setExpanded((current) => leaving.reduce(collapseTile, current));
  }, [settingsLoaded, openAs]);
  // Saved as they change, to open again after a restart.
  const saveExpanded = useMemo(() => viewSaver((value) => window.agentBoard.view.set(VIEW_KEYS.expanded, value), SAVE_EXPANDED_DELAY_MS), []);
  useEffect(() => {
    if (loaded) saveExpanded(expanded);
  }, [loaded, expanded, saveExpanded]);
  const saveExpandedSizes = useMemo(
    () => viewSaver((value) => window.agentBoard.view.set(VIEW_KEYS.expandedSizes, value), SAVE_EXPANDED_DELAY_MS),
    [],
  );
  useEffect(() => {
    if (loaded) saveExpandedSizes(expandedSizes);
  }, [loaded, expandedSizes, saveExpandedSizes]);
  const saveTileSizes = useMemo(() => viewSaver((value) => window.agentBoard.view.set(VIEW_KEYS.tileSizes, value), SAVE_EXPANDED_DELAY_MS), []);
  useEffect(() => {
    if (loaded) saveTileSizes(tileSizes);
  }, [loaded, tileSizes, saveTileSizes]);
  const saveUnfolded = useMemo(() => viewSaver((value) => window.agentBoard.view.set(VIEW_KEYS.unfolded, value), SAVE_EXPANDED_DELAY_MS), []);
  useEffect(() => {
    if (loaded) saveUnfolded(unfolded);
  }, [loaded, unfolded, saveUnfolded]);
  const saveHidden = useMemo(() => viewSaver((value) => window.agentBoard.view.set(VIEW_KEYS.hiddenExpanded, value), SAVE_EXPANDED_DELAY_MS), []);
  useEffect(() => {
    if (loaded) saveHidden(hidden);
  }, [loaded, hidden, saveHidden]);
  const saveHuddleViews = useMemo(() => viewSaver((value) => window.agentBoard.view.set(VIEW_KEYS.huddleViews, value), SAVE_EXPANDED_DELAY_MS), []);
  useEffect(() => {
    if (loaded) saveHuddleViews(huddleViews);
  }, [loaded, huddleViews, saveHuddleViews]);
  const saveOverlaps = useMemo(
    () => viewSaver((value) => window.agentBoard.view.set(VIEW_KEYS.expandedOverlaps, value), SAVE_EXPANDED_DELAY_MS),
    [],
  );
  useEffect(() => {
    if (loaded) saveOverlaps([...overlapsAllowed].toSorted());
  }, [loaded, overlapsAllowed, saveOverlaps]);
  const savePutDown = useMemo(() => viewSaver((value) => window.agentBoard.view.set(VIEW_KEYS.putDown, value), SAVE_EXPANDED_DELAY_MS), []);
  useEffect(() => {
    if (loaded) savePutDown(savedPutDown(putDown));
  }, [loaded, putDown, savePutDown]);
  // A tile put down stops being kept where it was put once every tile open then has closed: drawn where it is saved.
  // Hidden behind its session window, or pinned, a tile still counts as open: it comes back.
  useEffect(() => {
    if (!loaded) return;
    const open = new Set([...expanded, ...hidden].map((entry) => entry.id).concat([...pinned]));
    setPutDown((current) => keepPutDown(current, open));
  }, [loaded, expanded, hidden, pinned]);
  // A pair ends when either of the two collapses: by its button, Esc, maximise, pop out or a window opened for it.
  const lastExpanded = useRef(expanded);
  useEffect(() => {
    const collapsed = collapsedBetween(lastExpanded.current, expanded);
    lastExpanded.current = expanded;
    if (collapsed.length === 0) return;
    expandedTrace.collapsed(collapsed);
    setOverlapsAllowed((current) => withoutOverlaps(current, collapsed));
  }, [expanded]);
  // A session shown in its session window, on the board or popped out, or in its pop-up, is not also expanded: one
  // terminal sizes it. It is expanded again, at that size, once its window or pop-up is closed; docked, it stays
  // compact, unless pinned expanded (`windowHolds`).
  useEffect(() => {
    // Once the saved windows are back, else a tile whose window is still on its way would look closed.
    if (!loaded || !windowsRestored || shells === undefined) return;
    const present = presentTiles(agents, shells, externals);
    const next = windowedExpanded(expanded, hidden, windowed, present, pinned);
    if (next.hidden !== hidden) setHidden(next.hidden);
    if (next.expanded !== expanded) {
      expandedTrace.noteCollapse('windowedExpanded', collapsedBetween(expanded, next.expanded), 'session-window');
      setExpanded(next.expanded);
    }
  }, [loaded, windowsRestored, windowed, pinned, expanded, hidden, agents, shells, externals]);

  return { shown, shownRef, expandedRef, roomRef, tileSizesRef, unfoldedRef, pinnedRef, restoreExpanded, huddleViewsShown, restored, ...actions };
}

/** The node ids of the session tiles on the board. */
function presentTiles(agents: Agent[], shells: Shell[], externals: ExternalSession[]): Set<string> {
  return new Set([
    ...agents.map((agent) => tileNodeId('agent', agent.sessionId)),
    ...shells.map((shell) => tileNodeId('shell', shell.id)),
    ...externals.map((session) => tileNodeId('external', session.id)),
  ]);
}

/** The huddle chats, each its huddle's tile, by node id, and those whose huddle is over: helpers counted as its card holds them. */
function huddlesOf(agents: readonly Agent[]): { huddles: string[]; over: ReadonlySet<string> } {
  const chats = agents.filter((agent) => agent.huddleChat);
  const held = agents.filter((agent) => agent.huddle !== null && heldInCard(agent, agents));
  const over = chats.filter((chat) => huddleOver(chat, held.filter((helper) => helper.huddle === chat.sessionId)));
  return { huddles: chats.map((chat) => tileNodeId('agent', chat.sessionId)), over: new Set(over.map((chat) => tileNodeId('agent', chat.sessionId))) };
}

/** How long the expanded tiles must stay as they are before they are saved. */
const SAVE_EXPANDED_DELAY_MS = 200;
