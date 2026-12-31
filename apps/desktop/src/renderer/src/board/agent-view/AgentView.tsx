import { createContext, useContext, useEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import type { SessionWindows } from '../../windows/session-windows';
import { Expand, Hammer, Presentation } from 'lucide-react';
import { isOpenPullRequest } from '@agent-board/daemon/gate-rules';
import { chatBuilds } from '@agent-board/daemon/huddles';
import { surfaceKey } from '@agent-board/daemon/window-layout';
import { reviewPageOfKey, surfaceOfPage } from '../../review/open-review-page';
import { chipPageOf } from '../../review/review-chip';
import { pullRequestOfPage } from '../../review/review-page';
import { useAllReviewPages } from '../../review/ReviewPagesProvider';
import { askedAfterDismiss } from '../../review/reviews';
import { useReviewTabAsked, useReviewTabRequests } from '../../review/review-tab';
import { gated } from '../../gate/gate-view';
import { pendingTab, requestTab, useTabRequestCount } from '../../session/tab-request';
import { gateSurfaceOf } from '../../session/tabs';
import { errorMessage } from '../../../../shared/errors';
import { showsShelves } from '../../session/agent-sidebar';
import { rowTabOf } from '../../session/dropped-layout';
import { SessionBody, type PaneRow, type SideViews, type WindowContent } from '../../session/SessionBody';
import { ChatControls, type ChatHead } from '../../session/ChatControls';
import type { AttachState } from '../../session/TerminalPane';
import { adoptChatView, popUpViewKey, useSessionView } from '../../session/session-view';
import { useSidebarCollapsed } from '../../session/use-sidebar-collapsed';
import { viewDrag } from '../../session/window-drags';
import { useNeedsYouShows } from '../../needs-you-setting';
import { Chip, IconButton, IslandSeparator, PopOutButton, useToast, type MenuEntry } from '../../ui';
import { alwaysOpen, isViewKey, leaveView, REVIEW_TAB, viewsOpenAtFirst, viewUnread, whiteboardOfTab, whiteboardTab, type PopUpView } from '../agent-popup';
import { useViewSetting } from '../view-settings';
import { lastSideLeft, rowBesideShelves, soloRow, switchPressed } from '../popup-tab-row';
import { HuddleBoard, type ExpandedMember } from '../HuddleBoard';
import { BackToTileButton } from '../BackToTile';
import { huddleFace } from '../huddle';
import { WatchIcons } from '../HuddleWatches';
import { ClickOpensContext, TileActionsContext } from '../tile';
import { openAgentTile } from '../click-opens';
import { drawnIn, tileNodeId } from '../tiles';
import { PopupViewSwitch, SplitButton, PopupPlus, AgentViewHeader, type SwitchReview } from './AgentViewHeader';
import { WhiteboardSheet } from '../../whiteboard/WhiteboardSheet';
import { useHuddleWhiteboards, useWhiteboardAdds, useWhiteboardsRead } from '../../whiteboard/whiteboards';
import { PANEL_ID, AgentViewTabs, viewTabInSide } from './AgentViewTabs';
import { type PopUpMenuHooks, AgentViewMenu, HuddleMoreMenu } from './AgentViewMenu';
import { closedInPopUp } from './closed-in-popup';
import { usePaneTabs, type PopUpSplitting, usePopUpSplit, useViewKit, usePopUpRow } from './use-agent-view-row';
import { useSimulatorTabs } from './use-simulator-tabs';
import { NowAction } from './NowAction';
import { useAgentViewKeys, useRowKeys, viewKeysEverywhere } from './agent-view-keys';
import { askedAgain, reviewAsksSeenAtOpen } from './window-asks';

/** Where an open agent is drawn when not in its pop-up over the board: an OS window of its own (popped out), or its expanded tile. */
export interface AgentViewFrame {
  /** The work its header has besides Stop, Pause, Wake and Merge, before the thin rule: a session window's or an expanded tile's merge gate. */
  work?: ReactNode;
  /** Its window buttons, after the thin rule and before ⋯, in place of Expand and Pop out: a session window's Pin and Maximise, say. */
  buttons?: ReactNode;
  /** What ends its header, after ⋯, in place of back to its tile: Back to board, say. */
  closer: ReactNode;
  /** Rows its ⋯ adds in a group above its last, Delete agent or Close huddle…: a session window's steps through its zone. */
  menuZone?: MenuEntry[] | undefined;
  /** Rows its ⋯ adds above its last group: Close window, say. */
  menuEnd: MenuEntry[];
  /** The rows of the agent's menu (by id) left out there: a window of its own is out of the board already. */
  drops: readonly string[];
  /** A line over its terminal: why it isn't asking yet, say. */
  notice: ReactNode;
  /** Hears how its terminal is attached. */
  onAttachState(state: AttachState): void;
  /** Before its mark, or a huddle's issue id: a session window's steps through its zone's sessions. */
  start?: ReactNode;
  /** The header's focus, which ⌘J gives it with the extended keys on. */
  headTabIndex?: number | undefined;
  onHeadDoubleClick?(event: MouseEvent): void;
  /** A window drawn on the board, as a session window is: it drags no OS window, and its Stop acts on the board. */
  onBoard?: boolean;
  /** Asked for its Review as a session window is (`requestReviewTab`): as it opens, and whenever asked again. */
  windowAsks?: boolean;
  /** Drawn as its expanded tile on the board rather than a window: tile-sized, with no split. */
  tile?: AgentViewTile | undefined;
}

/** Whether a frame's header drags its OS window, and where the header's Stop acts: on the board, or in a window of its own. */
export function framePlace(frame: AgentViewFrame | undefined): { dragsWindow: boolean; placement: 'board' | 'own-window' } {
  const own = frame !== undefined && frame.tile === undefined && frame.onBoard !== true;
  return { dragsWindow: own, placement: own ? 'own-window' : 'board' };
}

/**
 * A pop-up drawn as an agent's expanded tile: the pop-up's own header, tab row and body, in a node of the board. Its
 * header drags the tile, not a window.
 */
export interface AgentViewTile {
  /** Its tile's node, whose rename asks open the header's name field. */
  nodeId: string;
  /** What its header and body add to the pop-up's classes: the board drags the tile by its header. */
  headClassName: string;
  bodyClassName: string;
  /** In place of the pop-up's status: a paused agent's frost mark, and its frozen chip. */
  status: ReactNode;
  /** Whether it is too narrow for the shelves beside a terminal: they open on the rail, for it alone. */
  narrow(): boolean;
  /** In place of its session, when it shows none: a capture window's stand-in. */
  standIn?: ReactNode;
}

/** What an open agent's view is given: the agent (a huddle's chat with its helpers), and where it sits. */
export interface AgentViewProps {
  /** The agent open, or a huddle's chat when `helpers` is given. */
  agent: Agent;
  /** A huddle's helpers, each a tab after its chat's (`popUpHelpers`); undefined for an agent that is no huddle. */
  helpers?: readonly Agent[] | undefined;
  /** The helper's tab a huddle opens on, as Answer does; else it opens on its chat. */
  on?: string | undefined;
  /** A huddle's helpers popped out into a window of their own: a click on one's tab brings its window forward. */
  popped?: readonly string[] | undefined;
  /** A huddle's full view, as its pop-up and its expanded tile draw it: a tab for each helper from the start. */
  everyHelper?: boolean;
  /** What a huddle's Board tab draws its board from: its pop-up and a window of its own are given it; without it, as in its expanded tile, it has no Board tab. */
  board?: PopUpBoard | undefined;
  nodeId: string;
  /** Leaves it as its frame leaves: back to its tile, collapsed, or its window closed. */
  onClose(): void;
  root: RefObject<HTMLElement | null>;
  splitting: PopUpSplitting;
  /** Where it is drawn, when not in its pop-up over the board: a window of its own, or its expanded tile. */
  frame?: AgentViewFrame | undefined;
}

/**
 * An open agent, wherever it is drawn: its header, its row of tabs and its body. One agent alone has the one Chat |
 * Terminal switch, then its terminal or chat with its sidebar, the views it has listed first there, and no row of tabs
 * until a second tab opens (a view, a shell): its own tab is then named for the view it shows, and the row goes once
 * the last other tab closes. A huddle (`helpers`) is the same, with its issue's id beside its name, Merge once it is
 * ready. Given its `board`, in its pop-up or a window of its own, its Board is first in its row, with no ×: its helpers
 * are on it. In its pop-up or expanded in place (`everyHelper`), each helper has a tab of its own from the start: the
 * live ones with no ×, then the ended ones, which × closes. Expanded in place it has no Board tab; its board is in ⋯. In a
 * window of its own a helper opens a tab of its own from the Board, from Answer or from Needs you, which × closes again.
 * Tabs keep the order they were dragged into. The tab the user came from
 * has a quiet line under it, the open one the accent's, and ⌘[ goes back to it; ⌃Tab and ⌃⇧Tab step along the row, ⌘1–⌘9 pick a place in it; ⌥-click on a
 * tab opens that agent in its own window. No row of controls anywhere: they are in the header's ⋯ (a huddle's has the
 * huddle's own rows first: its pull request with its checks, Watches…, its board) and in the row's +. In a `frame`,
 * a window of its own or its expanded tile, the same, with the frame's own buttons in its header.
 */
export function AgentView({ agent: own, helpers, on, popped = [], board, everyHelper: tabsEveryHelper = false, nodeId, onClose, root, splitting, frame }: AgentViewProps) {
  const tileActions = useContext(TileActionsContext);
  const { expand, popOutAgent, openAgent, openPullRequest, openWhiteboard } = tileActions;
  const clickOpens = useContext(ClickOpensContext);
  const toast = useToast();
  const shows = useNeedsYouShows();
  const team = helpers ?? [];
  // A huddle's face, from its chat and helpers; undefined for one agent alone, which has none of a huddle's.
  const huddle = helpers === undefined ? undefined : huddleFace(own, helpers, shows);
  const isHuddle = huddle !== undefined;
  const tile = frame?.tile;
  const panelId = tile === undefined ? PANEL_ID : `${PANEL_ID}-${tile.nodeId}`;
  const [asked, setAsked] = useState<string>();
  const everyHelper = isHuddle && tabsEveryHelper;
  const whiteboards = useHuddleWhiteboards(isHuddle ? own.sessionId : undefined);
  const [paneRow, setPaneRow] = useState<PaneRow>();
  const whiteboardsRead = useWhiteboardsRead();
  const kit = useViewKit(
    [own, ...team],
    own,
    asked,
    // One agent alone has no Board, though its window is given the board as a huddle's is; an expanded tile is given none.
    isHuddle && board !== undefined
      ? (onOpenAgent, inSide) => (
          <HuddleBoard chatId={own.sessionId} agents={board.agents} desk={board.desk} onError={board.onError} onLeave={() => (inSide ? undefined : row.back())} onOpenAgent={onOpenAgent} inPopUp takesKeys={!inSide} expandedMember={board.expandedMember} />
        )
      : undefined,
    {
      list: whiteboards,
      // In its tile expanded in place, a live picture of it, which opens in the pop-up.
      draw: (id, onOpenAgent, inSide) => <WhiteboardSheet key={id} id={id} takesKeys={!inSide} agents={splitting.agents} onOpenAgent={onOpenAgent} onOpen={tile === undefined ? undefined : () => openWhiteboard(own, id)} />,
    },
  );
  // A huddle's overview, the Board, is open as it opens.
  const [openAtFirst] = useState(() => (isHuddle ? viewsOpenAtFirst(kit.views) : []));
  const aside = paneRow && { of: paneRow.of, keys: paneRow.views.map(kit.keyOf), select: (key: string) => paneRow.select(kit.tabOf(key)) };
  const row = usePopUpRow({ own, helpers: team, views: kit.views, popped: isHuddle ? popped : [], on: isHuddle ? on : undefined, openAtFirst, huddle: isHuddle, everyHelper, onPopped: openAgent, aside, root });
  // Its Review once asked for: opened after the render that has it, as a review dismissed comes back once asked for.
  const [reviewAsks, setReviewAsks] = useState(0);
  const askReview = (id: string) => {
    setAsked(id);
    setReviewAsks((n) => n + 1);
  };
  useEffect(() => {
    if (reviewAsks > 0) row.openReview();
    // Only on an ask: the row is new each render.
  }, [reviewAsks]);
  useReviewTabAsked(
    [own, ...team].map((agent) => agent.sessionId),
    askReview,
  );
  // One of its whiteboards asked for, from its tile's chip.
  useReviewTabAsked(
    whiteboards.map((each) => whiteboardTab(each.id)),
    (tab) => row.pick(tab),
  );
  // A session window's asks, counted from its first (window-asks.ts).
  const windowAsks = useReviewTabRequests(frame?.windowAsks === true ? own.sessionId : undefined);
  const seenWindowAsks = useRef(reviewAsksSeenAtOpen({ tabPending: pendingTab(own.sessionId) !== undefined, asks: windowAsks }));
  useEffect(() => {
    if (askedAgain(windowAsks, seenWindowAsks.current)) askReview(own.sessionId);
    seenWindowAsks.current = windowAsks;
  }, [windowAsks]);
  // A shell tab asked for (a row of its tile's shells chip) shows over a view that is on: its agent's tab comes forward.
  const tabAsks = useTabRequestCount(own.sessionId);
  const seenTabAsks = useRef(tabAsks);
  useEffect(() => {
    // A simulator is asked for by the user, so it shows over a helper too; a document an agent shows waits for the chat.
    const covered = row.view !== undefined || (row.shown.sessionId !== own.sessionId && pendingTab(own.sessionId)?.kind === 'simulator');
    if (tabAsks > seenTabAsks.current && covered) row.pick(own.sessionId);
    seenTabAsks.current = tabAsks;
  }, [tabAsks]);
  const { shown, order } = row;
  // A shell takes a moment to start: the row as it is then says whether a view is still over the agent it opened in.
  const latestRow = useRef(row);
  latestRow.current = row;
  const content: WindowContent = { kind: 'session', sessionId: shown.sessionId, agent: shown };
  const shelves = showsShelves(content);
  const [detailsCollapsed, setDetailsCollapsed] = useSidebarCollapsed(shelves, root, tile?.narrow ?? (() => false));
  const whiteboardAdds = useWhiteboardAdds(isHuddle ? own.sessionId : undefined, splitting.agents, (tab) => row.pick(tab));
  // ⌘I, ⌘⇧G and a huddle's ⌥⌘W: in the whole of a window of its own or a session window; on the board, with the focus in it.
  useAgentViewKeys(root, viewKeysEverywhere({ frame, tile }), gated(shown), {
    details: () => setDetailsCollapsed((collapsed) => !collapsed),
    runGate: () => {
      requestTab(shown.sessionId, gateSurfaceOf(shown.sessionId));
      window.agentBoard.gates.run(shown.sessionId).catch((failure: unknown) => toast.show({ tone: 'error', message: `Could not run the gate: ${errorMessage(failure)}` }));
    },
    newWhiteboard: whiteboardAdds?.create,
  });
  const viewKey = popUpViewKey(own, isHuddle);
  // A huddle's chat's own pick moves into the huddle's the first time its pop-up opens; after that it is the pop-up's.
  useEffect(() => {
    if (isHuddle) adoptChatView(viewKey);
  }, [isHuddle, viewKey]);
  const [picked] = useSessionView(viewKey);
  // The chat its body shows, of several the side's last used: the header's controls are for it.
  const [chatShown, setChatShown] = useState<ChatHead>();
  const runsShow = useViewSetting('chatRunsShow');
  // ⌘T, ⌘D, ⌘W and the rest, pressed in the header or on a tab of the row, go to the body's panes as in the body.
  useRowKeys(root, () => document.getElementById(panelId), (event) => paneRow?.key(event) ?? false);
  const tabs = usePaneTabs(row, paneRow, own.sessionId);
  const paneTabs = useSimulatorTabs(own.sessionId, shown.sessionId, paneRow);
  const split = usePopUpSplit(splitting, row, tabs, paneRow, kit.tabOf);
  // The agent whose side is the last one left has the screen, and the keyboard only as `keysAfter` has it.
  const lastSide = useRef<{ id: string; keys: boolean }>(undefined);
  const pickLastSide = (tab: string, keys: boolean, uncovers = false) => {
    const id = kit.keyOf(tab);
    const left = lastSideLeft(id, { view: row.view, keys, uncovers });
    if (left === undefined) return;
    if ('under' in left) return row.leaveUnder(left.under);
    if (isViewKey(id)) return row.pick(id);
    lastSide.current = { id, keys: left.keys };
    split.agentRow.pick(id, left.keys);
  };
  useEffect(() => {
    if (lastSide.current?.id === shown.sessionId) lastSide.current = undefined;
  }, [shown.sessionId]);
  const swapped = lastSide.current?.id === shown.sessionId ? lastSide.current : undefined;
  const closedIn = closedInPopUp({
    own: own.sessionId,
    helpers: team.map((helper) => helper.sessionId),
    popped: isHuddle ? popped : [],
    views: kit.views.map((view) => view.key),
    shown: split.shown,
    pick: split.select,
  });
  const bodyTabs = [...paneTabs.simulators.map((tab) => ({ key: tab.id, kind: 'simulator' as const })), ...paneTabs.shells.map((tab) => ({ key: tab.id, kind: 'shell' as const }))];
  const solo = soloRow([...row.row, ...bodyTabs], picked === 'terminal' ? 'terminal' : 'chat');
  // Rename from ⋯ opens the header's name field, the one name one agent alone shows.
  const [renameAsk, setRenameAsk] = useState(0);
  // Any other (the one beside, a huddle's) is renamed in place on its tab.
  const [renamingTab, setRenamingTab] = useState<string>();
  // The agent the body shows names the header: one of a huddle's helpers, on its tab, else the chat, as for one agent alone.
  const named = isHuddle && team.some((helper) => helper.sessionId === shown.sessionId) ? shown : own;
  const inHuddle = named !== own;
  // Its chat's Rename: back on the chat's tab first, so the header's name field is the chat's.
  const renameOwn = () => {
    if (inHuddle) row.pick(own.sessionId);
    setRenameAsk((n) => n + 1);
  };
  const menuOf = (of: Agent): PopUpMenuHooks =>
    split.menuOf(of, { rename: of.sessionId === own.sessionId ? renameOwn : () => setRenamingTab(of.sessionId), openBeside: undefined, drops: frame?.drops });
  const instead = (then: () => void) => () => {
    onClose();
    then();
  };
  const pr = huddle?.pr;
  const prOwner = pr === undefined ? undefined : [own, ...team].find((agent) => agent.pullRequests.includes(pr));
  const openPr = pr !== undefined && prOwner !== undefined ? () => openPullRequest(prOwner, pr) : undefined;
  const merge = huddle?.button?.kind === 'merge' ? openPr : undefined;
  // The frame's merge gate merges the window's own agent's open pull request: the huddle's, when that is the one.
  const gateMerges = merge !== undefined && pr === own.pullRequests.find(isOpenPullRequest);
  // After its issue: who builds the huddle (on the chat's own tab) and the watches it has on, the one
  // place they show. Its pull request and its Watches… are in ⋯, as one agent alone's pull requests are.
  const onBoard = whiteboards.some(({ id, itemId }) => itemId !== null && (id === whiteboardOfTab(row.view) || row.aside.includes(whiteboardTab(id))));
  const huddleFacts = huddle !== undefined && (
    <>
      {!inHuddle && chatBuilds(own) && (
        <span className="huddle-builds" data-testid="huddle-builds" title="This chat builds the huddle: it writes the code">
          <Hammer aria-hidden />
          builds
        </span>
      )}
      {/* A helper's tab on: the huddle it is in, the way back to the chat, named as the chat's tab and its card name it. */}
      {inHuddle && (
        <Chip className="agent-view-in-huddle nodrag" data-testid="agent-view-in-huddle" title={`In ${own.name}: back to its chat`} onClick={() => row.pick(own.sessionId)}>
          in {own.name}
        </Chip>
      )}
      {onBoard && (
        <span className="huddle-on-board" data-testid="huddle-on-board" title="This whiteboard is on the board too: what is drawn here shows there">
          <Presentation aria-hidden />
          Also on the board
        </span>
      )}
      <WatchIcons icons={huddle.watches} />
    </>
  );
  const place = framePlace(frame);
  // Its chat or one of its helpers opens on its tab, a helper's added to the row; anything else as a double-click on its
  // tile opens it (a helper another huddle holds, on that huddle).
  const onOpenAgent = (agent: Agent) =>
    order.includes(agent.sessionId) || team.some((helper) => helper.sessionId === agent.sessionId)
      ? split.select(agent.sessionId)
      : openAgentTile(clickOpens, tileActions, tileNodeId('agent', drawnIn(splitting.agents, agent.sessionId)), agent);
  /** The whiteboard renamed in place on its tab in a side, if one is. */
  const [renamingSide, setRenamingSide] = useState<string>();
  const sideViews: SideViews = {
    here: kit.views.map((view) => ({ id: kit.tabOf(view.key), label: view.label })),
    unread: (id) => viewUnread(id, { activity: kit.activityRead, whiteboards: !isHuddle || whiteboardsRead }),
    gone: (id) => whiteboardsRead && isHuddle && whiteboardOfTab(id) !== undefined && !whiteboards.some((each) => whiteboardTab(each.id) === id),
    back: (ids) => row.takeBack(ids.map(kit.keyOf)),
    draw: (id) => kit.render(kit.keyOf(id) as PopUpView['key'], { onOpenAgent, inSide: true }),
    tabOf: (id, on) => viewTabInSide(id, kit.views.find((view) => view.key === id)?.label ?? 'Whiteboard', { on, renaming: renamingSide === id, rename: (to) => setRenamingSide(to ? id : undefined) }),
    // The row's Review may be another agent's, which stays.
    onReviewDismissed: (implementer) => setAsked((before) => askedAfterDismiss(before, implementer)),
  };
  // The newest review page of the agent shown, for the header's switch. An expanded tile's narrow header goes without.
  const page = chipPageOf(useAllReviewPages(), [shown.sessionId]);
  const pagePr = page === undefined ? undefined : pullRequestOfPage(page.pr);
  const pageSurface = page === undefined ? undefined : surfaceOfPage(page);
  const hasReview = tile === undefined && pagePr !== undefined && pageSurface !== undefined;
  const pressed = switchPressed({
    active: tabs.active,
    // A view covers every pane.
    showing: row.view === undefined ? paneRow?.showing : undefined,
    beside: split.live,
    partOf: (key) => (!hasReview ? undefined : reviewPageOfKey(key) !== undefined ? 'review' : key === surfaceKey({ kind: 'pr', ...pagePr }) ? 'pr' : undefined),
  });
  const switchReview: SwitchReview | undefined = !hasReview
    ? undefined
    : {
        on: pressed === 'own' ? undefined : pressed,
        show: (part) => {
          leaveView(row);
          requestTab(shown.sessionId, part === 'review' ? pageSurface : { kind: 'pr', ...pagePr });
        },
      };
  // The row of tabs: in the body, over the terminal's column and beside the shelves, unless split or stood in for.
  const inBody = rowBesideShelves(split.live, tile?.standIn !== undefined);
  const tabRow = solo.shows ? (
    <AgentViewTabs
      row={row.row}
      ownId={own.sessionId}
      simulators={paneTabs.simulators}
      shells={paneTabs.shells}
      active={split.active}
      from={row.from}
      views={kit.views}
      open={row.open}
      whiteboards={whiteboardAdds}
      panelId={panelId}
      ownLabel={split.live ? undefined : solo.ownLabel}
      paneRow={paneRow}
      menuOf={menuOf}
      sides={split.live ? split.shown : undefined}
      rowTabDragOf={split.dragOf}
      viewOfDrag={(drag) => {
        const id = drag.kind === 'surface' && drag.from.kind === 'agent' && drag.from.id === shown.sessionId ? rowTabOf(drag.surface) : undefined;
        const key = id === undefined ? undefined : kit.keyOf(id);
        return isViewKey(key) ? key : undefined;
      }}
      beside={split.beside}
      label={isHuddle ? "The huddle's views, chat, helpers and shells" : 'Its terminal, shells and views'}
      onSelect={split.select}
      onClose={tabs.close}
      onMove={(key, index) => {
        // Out of its side first, so the side goes and the row has it.
        if (row.aside.includes(key)) paneRow?.close(kit.tabOf(key));
        row.move(key, index);
      }}
      renaming={renamingTab}
      onRenamed={() => setRenamingTab(undefined)}
      onOpenWindow={(other) => instead(() => openAgent(other))()}
    />
  ) : undefined;
  return (
    <>
      <AgentViewHeader agent={named} issue={huddle?.ticketId} facts={huddleFacts || undefined} renameAsk={renameAsk} other={inHuddle}
        dragsWindow={place.dragsWindow}
        tile={tile}
        // A session window's says when a stopped agent stopped or wakes; a pop-up's, drawn over its tile, needn't.
        frost={frame !== undefined}
        start={frame?.start}
        tabIndex={frame?.headTabIndex}
        onDoubleClick={frame?.onHeadDoubleClick}
        views={
          <>
            <PopupViewSwitch viewKey={viewKey} agentOn={pressed !== undefined && (tabs.agentOn || split.live)} nonePressed={pressed === undefined} review={switchReview} halved={paneRow?.halved} dragOf={paneRow === undefined ? undefined : (view) => viewDrag(shown.sessionId, view)} leave={() => tabs.select(shown.sessionId)} />
            {chatShown && <ChatControls {...chatShown} runsShow={runsShow} />}
            <SplitButton split={split.live} paneRow={paneRow} inTile={tile !== undefined} beside={split.beside} onEnd={split.end} />
            {/* With no row yet, its + sits in the header: the way to a first shell or view. */}
            {!solo.shows && <PopupPlus paneRow={paneRow} views={kit.views} open={row.open} whiteboards={whiteboardAdds} beside={split.beside} onSelect={split.select} />}
          </>
        }
      >
        <span className="agent-popup-work" data-gate-merges={gateMerges || undefined}>
          <NowAction agent={shown} placement={place.placement} onMerge={merge} />
          {frame?.work}
        </span>
        <IslandSeparator />
        {frame === undefined ? (
          <>
            <IconButton icon={<Expand />} size="sm" aria-label="Expand" tooltip="Expand it here, on its terminal" onClick={instead(() => expand(nodeId))} />
            <PopOutButton
              tooltip={isHuddle ? `Pop out ${shown.name} to its own window` : 'Pop out to its own window'}
              onClick={instead(() => popOutAgent(shown))}
            />
          </>
        ) : (
          frame.buttons
        )}
        {!isHuddle ? (
          <AgentViewMenu agent={own} menu={menuOf(own)} chatShown={chatShown} zone={frame?.menuZone} end={frame?.menuEnd} />
        ) : (
          <HuddleMoreMenu chat={own} helpers={team} nodeId={nodeId} name={huddle.ticketId ?? huddle.title} rename={renameOwn} inTile={frame?.tile !== undefined} helperShown={named !== own} drops={frame?.drops} chatShown={chatShown} zone={frame?.menuZone} end={frame?.menuEnd} />
        )}
        {frame === undefined ? <BackToTileButton from={root} leave={onClose} tooltip="Back to its tile; it keeps running" /> : frame.closer}
      </AgentViewHeader>
      {!inBody && tabRow}
      <div className={tile === undefined ? 'agent-popup-body' : `agent-popup-body ${tile.bodyClassName}`} id={panelId} role={solo.shows ? 'tabpanel' : undefined}>
        {tile?.standIn ?? (
          <SessionBody
            key={shown.sessionId}
            content={content}
            widthPlace={tile === undefined ? 'fullScreen' : 'board'}
            detailsCollapsed={detailsCollapsed}
            onDetailsCollapsed={setDetailsCollapsed}
            shelves={shelves}
            // On the board, a tile takes the keys only once clicked.
            autoFocus={swapped?.keys ?? tile === undefined}
            takesKeys={swapped?.keys ?? false}
            // Straight under the header or the row: no strip of its own over it, unless something is amiss; its shell
            // tabs in the row, the one view switch and its chat's controls in the header.
            ownStrip={false}
            viewKey={viewKey}
            onRow={setPaneRow}
            agentRow={splitting.none ? undefined : { ...split.agentRow, pick: pickLastSide }}
            ownAgentOnly={splitting.none}
            rowViews={sideViews}
            coverTab={row.view === undefined ? undefined : kit.tabOf(row.view)}
            viewsLeft={row.viewsLeft}
            closedIn={closedIn}
            onOpened={() => leaveView(latestRow.current, shown.sessionId)}
            onChat={setChatShown}
            row={inBody ? tabRow : undefined}
            views={row.shelfViews}
            notice={frame?.notice}
            onAttachState={frame?.onAttachState}
            onCloseCover={row.view === undefined || alwaysOpen(row.view) ? undefined : () => tabs.close(row.view!)}
            cover={
              row.view === undefined
                ? undefined
                : kit.render(row.view, {
                    onDismissed: () => {
                      setAsked(undefined);
                      row.close(REVIEW_TAB);
                    },
                    onOpenAgent,
                  })
            }
          />
        )}
      </div>
    </>
  );
}

/** What a huddle's pop-up or window needs from the board to draw its Board tab: the huddle's board as the board itself has it. */
export interface PopUpBoard {
  agents: readonly Agent[];
  /** The board's dots, as the main board draws them. */
  desk: { gap: number; size: number };
  onError(action: string): (error: unknown) => void;
  /** How a member expanded in place on the Board tab is drawn: the board's own expanded tile. */
  expandedMember: ExpandedMember;
}

/** The board's session windows, for an expanded tile to find the agents popped out; none outside the board. */
export const BoardWindowsContext = createContext<SessionWindows>([]);
