import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ClipboardList, FileCheck, FileText, GitPullRequest, Globe, SquareCheckBig } from 'lucide-react';
import type { PaneLayout } from '@agent-board/daemon/pane-layout';
import { OWN_SURFACE, OWN_VIEW_SURFACE } from '@agent-board/daemon/window-layout';
import type { Agent, PullRequest, Shell, ShellOwner } from '@agent-board/daemon/protocol';
import { Button, Dialog, ErrorText, Segmented, Tag, type SegmentedOption } from '../ui';
import { useAction } from '../use-action';
import type { WebTabKey } from '../../../preload/api';
import { errorMessage } from '../../../shared/errors';
import { SessionDetails } from './SessionDetails';
import { DetailsHandle } from './DetailsHandle';
import { LiveShelves } from './LiveShelves';
import type { ShelfViews } from './AgentShelves';
import { showsShelves } from './agent-sidebar';
import { KeptChatView } from './KeptChatView';
import { useChatJump } from './chat-jump';
import { agentOfSurface, agentSurface, rowTabSurface } from './dropped-layout';
import type { SideChoices } from './side-room';
import { Composer } from './Composer';
import { typeIn, typeInSide, useFocusRequest } from './focus-request';
import { watchPastePane } from './paste-pane';
import { StepsWaitBody } from '../inbox/StepsWaitBody';
import { stepsWaitKey } from '../../../shared/needs-you';
import type { RunsChoice } from './chat';
import { useChatStyle } from './chat-style';
import { useChatTheme, type ChatTheme } from './chat-theme';
import type { ChatHead } from './ChatControls';
import type { WidthPlace } from './chat-width';
import { viewKeyOf } from '../board/agent-popup';
import { rowCarriesPanes, rowDropPlacement, rowPaneTabs } from '../board/popup-tab-row';
import { ShellPanes } from './ShellPanes';
import { ShelfShells, ShellTray } from './ShellTray';
import type { ShelfId } from './shelves';
import { useShellTray } from './use-shell-tray';
import { paneAmiss, statusText } from './pane-status';
import { ownPaneShown, saidAtFoot, stripPane, stripShown } from './strip-shown';
import { windowPaneKey } from './window-keys';
import { TerminalPane, type AttachState, type PaneStatus } from './TerminalPane';
import { askInTerminal, composerBlock } from './composer-block';
import { showPromptIn, type PromptSeen } from './prompt-seen';
import { canRestart, exitText, RestartAgent } from './RestartAgent';
import { HARNESS_COMMANDS, isBesideOwn, planSurfaceOf, pullRequestSurfaceOf, shellOwner, tabLiveShells, windowShells, worstState, type TabOwner, type ViewSurface, type WindowSurface } from './tabs';
import { dropKey, foreignFolder, useAgentWorktrees, useDropOver, useTabMover, type TabDrag } from './shell-moves';
import { NOTHING_TO_ADD } from './NewTabMenu';
import { tabName } from './tab-name';
import type { StripTab, TabAdds } from './TabStrip';
import { useWindowPanes, type AgentRow, type PaneView, type RowViews, type WindowPanesControl } from './use-window-panes';
import type { ClosedIn, Reopen } from './use-reopening';
import { PaneDrops, PaneStrip, paneAdds, WindowPanes } from './WindowPanes';
import { isOwnKey, otherView } from './own-halves';
import { GrowthContext } from './side-measure';
import { bodyViewKey, chosenView, paneShows, sideShows, useSessionView, type SessionView } from './session-view';
import { PullRequestTab } from './PullRequestTab';
import { WebTab } from './WebTab';
import { GateTab } from '../gate/GateTab';
import { waits } from '../review/open-review-page';
import { ReviewPageTab } from '../review/ReviewPageTab';
import { ReviewTab } from '../review/ReviewTab';
import { requestDiffJump } from './diff-jump';
import { folderActions } from './folder-actions';
import { PlanTab } from '../plan/PlanTab';
import { SimulatorTab, simulatorStripTab } from './SimulatorTab';
import { TodoTab } from './TodoTab';
import { DocumentTab } from '../doc/DocumentTab';
import { DocTab } from './DocTab';
import { gateDot } from '../gate/gate-view';
import { useGateRuns } from '../gate/GatesProvider';
import { WebLinkContext } from './web-links';
import { useSeenWhileShown } from './mark-seen';
import { UNSAVED_BOARD } from '../board/items/items';

/**
 * What a session window or an expanded tile shows: one session's terminal (with its agent, live, for an agent's
 * controls and composer), or a shell tile's panes, its controls acting on the focused pane. The shell is undefined
 * until it is listed. Or, popped out only, a tab window's tabs (slice 4), which are no session's.
 */
export type WindowContent =
  | { kind: 'session'; sessionId: string; agent?: Agent }
  | { kind: 'shell'; shellId: string; shell: Shell | undefined }
  | { kind: 'tabs'; id: string };

interface SessionBodyProps {
  content: WindowContent;
  /** Where it is, for how wide its chat's words run: on the board, or in full screen. */
  widthPlace: WidthPlace;
  /** Whether the details are collapsed to an icon rail, and how to change that. */
  detailsCollapsed: boolean;
  onDetailsCollapsed(collapsed: boolean): void;
  /** A line about the session shown above its terminal, e.g. why it is not asking yet. */
  notice?: ReactNode;
  /** Hears how the terminal (or a shell's focused pane) is attached. */
  onAttachState?(state: AttachState): void;
  /** Whether the terminal takes the keyboard as it opens. True by default. */
  autoFocus?: boolean;
  /** Whether whichever of its terminal and message box shows takes the keyboard as it opens, `autoFocus` or not. */
  takesKeys?: boolean;
  /**
   * Whether the window shows this body at all: false while another of its tabs shows, its Review or Activity among them.
   * True by default. A `cover` over it hides its view too: `viewSeen` takes both.
   */
  shown?: boolean;
  /**
   * Whether an agent's details are its shelves, on the left and collapsed to their rail, rather than the details
   * strip: in an agent's session window and its expanded tile. Left out, it follows `showsShelves`.
   */
  shelves?: boolean;
  /**
   * The one view an agent's own pane shows, with no switch to another: its live terminal or its chat. A huddle
   * opened in place names one, and shows no details beside it; a split's second pane, its first's; anywhere else the
   * view is the one picked for the session.
   */
  view?: SessionView;
  /**
   * Whether it draws its own strip over its pane, naming the pane and holding its + and Split, and its Terminal | Chat
   * switch: false straight under a pop-up's row of tabs, which holds its shell tabs (`onRow`) and whose header has the
   * one switch, and which then draws a strip only for what is amiss. True by default.
   */
  ownStrip?: boolean;
  /** Its view's row of tabs, drawn over the terminal's column (and any view covering it), beside the shelves. */
  row?: ReactNode;
  /**
   * What its Terminal | Chat pick is kept under: a huddle's pop-up's one for all its agents; unless given, its huddle's
   * for a huddle's chat, else its session's own.
   */
  viewKey?: string;
  /** Hears its shell tabs and what they do, for a pop-up's row to draw them, as they change. */
  onRow?(row: PaneRow): void;
  /** Hears that a tab the user opened is in its panes (from +, a key or the sidebar), for a view covering them to give way. */
  onOpened?(): void;
  /** Hears the chat it shows, for its view's header to hold the chat's controls; undefined while it shows none. One function, kept. */
  onChat?(chat: ChatHead | undefined): void;
  /** A pop-up's views, listed first in its sidebar, each opening as a tab of the pop-up's row. */
  views?: ShelfViews | undefined;
  /**
   * The view on in a pop-up, shown in place of the terminal's column, the sidebar staying beside it; the terminal stays
   * attached under it, out of view, to come back as it was.
   */
  cover?: ReactNode;
  /** The view on, by its tab in the row (`rowTabOf`): it isn't drawn over the panes while one of them has it. */
  coverTab?: string | undefined;
  /** Closes the view on, for ⌘W; undefined for one whose tab has no ×. */
  onCloseCover?: (() => void) | undefined;
  /** The pop-up it is in, whose closed tabs are one list. */
  closedIn?: ClosedIn | undefined;
  /** The row of agents over its panes, whose tabs drag into them. */
  agentRow?: AgentRow | undefined;
  /** The views of its row, which can go in a side of it, and how each is drawn there. */
  rowViews?: SideViews | undefined;
  /** How many times the user has left a view over an agent's screen by hand: its focused side gets the keyboard then. */
  viewsLeft?: number;
  /** Whether its panes draw no other agent: an expanded tile's (`useWindowPanes`). */
  ownAgentOnly?: boolean | undefined;
  /**
   * The side of another agent's split it fills: it keeps no panes of its own, only its agent's terminal or chat, and
   * what it opens goes in those panes. Unset for a body that is a whole screen.
   */
  side?: SplitSide | undefined;
}

/** The views in a row of tabs, as the sides of the body under it draw them. */
export interface SideViews extends RowViews {
  /** What a side shows for a view. */
  draw(id: string): ReactNode;
  /** What a view's tab says in a side's strip: its icon, and a whiteboard's mark and name field. */
  tabOf(id: string, on: boolean): Partial<StripTab>;
  /** Hears of the latest round of `implementer` dismissed in a side's Review, whose tab then closes. */
  onReviewDismissed(implementer: string): void;
}

/** What shows a session: a terminal, dark in every theme, or a chat, as the user picked. Every other tab is in the app's theme. */
const SESSION_SURFACES: ReadonlySet<WindowSurface['kind']> = new Set(['tab', 'own-view', 'agent', 'tile']);

/**
 * What dismissing the latest round in a review's tab does: in an agent's screen (`views`) the tab closes, as its row's
 * Review does. In a shell's or a tab window it stays shown, and closes as any tab does.
 */
export const onRoundDismissed = (implementer: string, views: Pick<SideViews, 'onReviewDismissed'> | undefined, close: () => void) => (): void => {
  if (views === undefined) return;
  views.onReviewDismissed(implementer);
  close();
};

/** What a body filling one side of another agent's split is given of it. */
interface SplitSide {
  panes: WindowPanesControl;
  /** Whether the side has the keyboard. */
  focused: boolean;
  /** Hears how its terminal is attached; unset for a side that has no terminal. */
  onStatus?: ((status: PaneStatus) => void) | undefined;
  /** Set for the other half of the agent whose split it is: the one view it draws, and what brings the side of either forward. */
  half?: { view: SessionView; show(view: SessionView): void } | undefined;
}

/**
 * The body shared by the session window and the expanded tile: the details strip
 * on the LEFT, and the dark terminal column, with a strip naming its pane and how it is attached, the terminal or a
 * shell's panes, and for an agent in its chat view a message composer under it. The terminal is attached while this is mounted.
 */
export function SessionBody({
  content,
  widthPlace,
  detailsCollapsed,
  onDetailsCollapsed,
  notice,
  onAttachState,
  autoFocus = true,
  takesKeys = false,
  shown = true,
  shelves = showsShelves(content),
  view,
  ownStrip = true,
  row,
  viewKey,
  onRow,
  onOpened,
  onChat,
  views,
  cover: covering,
  coverTab,
  onCloseCover,
  closedIn,
  agentRow,
  rowViews,
  ownAgentOnly,
  viewsLeft = 0,
  side,
}: SessionBodyProps) {
  const agent = content.kind === 'session' ? content.agent : undefined;
  const shell = content.kind === 'shell' ? content.shell : undefined;
  const coverRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const growth = useContext(GrowthContext);
  const [single, setSingle] = useState<PaneStatus>({ state: 'attaching' });
  const [problem, setProblem] = useState<string>();
  const [paneStatuses, setPaneStatuses] = useState<Record<string, PaneStatus>>({});
  const onPaneStatus = useCallback(
    (paneId: string, status: PaneStatus) => setPaneStatuses((current) => ({ ...current, [paneId]: status })),
    [],
  );
  const owner: TabOwner | undefined = side !== undefined ? undefined : agent ? { kind: 'agent', agent } : shell ? { kind: 'shell', shell } : content.kind === 'tabs' ? content : undefined;
  // Tabs and panes drag between windows and onto the board, and between OS windows, where the
  // board can move them: a pop-out asks it to.
  const moves = useTabMover();
  // The chat is picked for the agent's own pane: a shell tab stays a terminal, with no message box or chat actions under it.
  // A huddle's chat, in its pop-out or expanded, follows its huddle's pop-up's switch.
  const viewOf = bodyViewKey(viewKey ?? (agent && viewKeyOf(agent, [agent])), agent?.sessionId);
  const [savedView, pickView] = useSessionView(viewOf);
  const pickedView = view ?? savedView;
  const panes = useWindowPanes(owner, { views: agent === undefined || view !== undefined ? undefined : { picked: pickedView, pick: pickView }, onProblem: setProblem, moves, inRow: !ownStrip, waiting: agent !== undefined && waits(agent), onOpened, view: covering === undefined ? undefined : { tab: coverTab, close: onCloseCover }, closedIn, agentRow, rowViews, ownAgentOnly, screen: agentRow === undefined && ownAgentOnly !== true ? undefined : { sides: mainRef, opening: autoFocus || takesKeys, viewsLeft, growth } });
  // Whether its panes have been drawn: a side shown from then on is one the user asked for.
  const settled = useRef(false);
  const readPanes = panes?.read === true;
  useEffect(() => {
    settled.current = readPanes;
  }, [readPanes]);
  // A view a side has just taken is there and nowhere else, before its row hears of it.
  const cover = coverTab !== undefined && panes?.surfaces.some((surface) => surface.key === coverTab) === true ? undefined : covering;
  // Its chat and terminal in two sides: the view the other half has, its own tab then being on the one left.
  const half = panes?.surfaces.find((surface) => surface.kind === 'own-view');
  const ownView = half === undefined ? pickedView : otherView(half.view);
  useCoverFocus(cover !== undefined, panes === undefined || (half === undefined && panes.keysIn === OWN_SURFACE), coverRef, mainRef);
  const gateRuns = useGateRuns();
  const dropOver = useDropOver();
  const worktrees = useAgentWorktrees();
  const from = owner === undefined ? undefined : shellOwner(owner);
  const dragFrom = moves === undefined ? undefined : from;
  // A shell moved in from another agent keeps its folder: say so when it is outside this agent's worktree.
  const astray = agent && panes && foreignFolder(panes.surfaces.flatMap((surface) => (surface.kind === 'tab' && surface.tab.shell ? [surface.tab.shell] : [])), agent.sessionId, agent.worktree, worktrees);
  const panelPrefix = useId();
  const tabPanel = (key: string) => `${panelPrefix}-tab-${key}`;
  // The window's own: its own surface and its shell tabs, not another session shown in it.
  const ownFocused = panes === undefined || panes.focusedPane.active.kind === 'tab' || panes.focusedPane.active.kind === 'own-view';
  // The session with the keyboard, in any pane; and in the window's own surfaces, the one its controls act on: the
  // focused one, else the own surface's.
  const anyFocus = panes?.focusedSession;
  const tabFocus = panes === undefined ? undefined : ownFocused ? anyFocus : panes.focusIn(panes.surfaces[0]!);
  // Whatever way in this session was opened by (⌘K, the inbox, ‹ ›, a restored window...), showing the agent's own pane
  // is seeing its ask: not while a shell tab of its pane, or its Review or Activity tab, covers it.
  const ownShown = ownPaneShown(panes);
  useSeenWhileShown(content.kind === 'session' ? content.sessionId : undefined, shown && ownShown);
  // A shell pane of one of the window's tabs with the keyboard, not an agent's own.
  const tabShellFocused = tabFocus !== undefined && tabFocus !== agent?.sessionId;
  // The session's own pane: a shell tile's focused pane, or the agent's (whose window and controls it is, whichever
  // pane has the keyboard).
  const own = (shell && tabFocus !== undefined && paneStatuses[tabFocus]) || single;
  // What the strip says: the focused pane, a shell pane in an agent's tab or another session shown here too. Split, only
  // the window's own agent, whichever side has the keyboard: a row that came and went with it would move the sides.
  const split = panes !== undefined && panes.panes.length > 1;
  const otherFocused = !split && !ownFocused && anyFocus !== undefined;
  const tabShown = ownFocused ? panes?.focusedPane.active : panes?.surfaces[0];
  const atFoot = saidAtFoot(split, !ownStrip, tabShown?.kind === 'tab' ? tabShown.tab.layout : undefined);
  const shellFocused = !atFoot && tabShellFocused;
  const pane = atFoot ? single : stripPane(own, shellFocused ? paneStatuses[tabFocus] : undefined, otherFocused ? paneStatuses[anyFocus] : undefined, !ownStrip);
  // A shell tile not listed yet has no pane for its controls to act on.
  const controlSession = content.kind === 'session' ? content.sessionId : tabFocus;
  const live = controlSession !== undefined && own.state !== 'exited' && own.state !== 'unavailable';
  const openLink = useCallback(
    (url: string) => void window.agentBoard.trackers.openLink(url).catch((error: unknown) => setProblem(`could not open the link: ${errorMessage(error)}`)),
    [],
  );
  useEffect(() => onAttachState?.(own.state), [own.state, onAttachState]);
  const tellSide = useRef(side?.onStatus);
  tellSide.current = side?.onStatus;
  useEffect(() => tellSide.current?.(single), [single]);
  /** The panes what it opens goes in: its own, or those of the split it is a side of. */
  const opensIn = panes ?? side?.panes;
  /** Opens a pull request in a PR tab, or in the OS browser where it can't be one. */
  const openPullRequest = (pr: Pick<PullRequest, 'url'>) => {
    const surface = pullRequestSurfaceOf(pr);
    if (surface === undefined || opensIn === undefined) openLink(pr.url);
    else opensIn.open(surface);
  };
  // The agent the shelves are of, when its details are its shelves.
  const shelvesAgent = shelves ? agent : undefined;
  const chatPicked = ownView !== 'terminal' && agent !== undefined;
  /** The one view it draws, while the agent's other is in a side of its own. */
  const only = half === undefined ? side?.half?.view : ownView;
  const onShowTerminal = () => switchView('terminal');
  const chat = paneShows(ownView, { own: ownShown, agent: agent !== undefined }) !== 'terminal';
  // A chat can be light; a terminal is dark whatever it says.
  const chatTheme = useChatTheme();
  const look = useChatStyle();
  const [promptSeen, setPromptSeen] = useState<PromptSeen>();
  const [shelf, setShelf] = useState<ShelfId>('page');
  // The Background card, in the sidebar's Now or above the message box: its chat may be in a root of its own, so it is held here.
  const shellTray = useShellTray(agent?.sessionId ?? '', shelvesAgent && { beside: chat && !detailsCollapsed && cover === undefined, shelf, onShelf: setShelf });
  useEffect(watchPastePane, []);
  // Expand all and Collapse all, kept while the window is open, through switches to the terminal and back.
  const [runs, setRuns] = useState<RunsChoice>({ mode: 'auto', at: 0 });
  const terminalView = useRef<HTMLDivElement>(null);
  const wasChat = useRef(chatPicked);
  // Set by a pick made in this body: one heard from another window of the session moves neither tab nor keyboard here.
  const pickedHere = useRef(false);
  const select = panes?.select;
  useEffect(() => {
    // Back from the chat picked here, the terminal takes the keyboard again: it lost it when it was hidden.
    if (pickedHere.current && wasChat.current && !chatPicked) terminalView.current?.querySelector<HTMLElement>('.xterm-helper-textarea')?.focus();
    pickedHere.current = false;
    wasChat.current = chatPicked;
  }, [chatPicked]);
  /** Brings the side of either view forward, while they are in two. */
  const showHalf = half === undefined ? side?.half?.show : (next: SessionView) => panes?.select(next === half.view ? OWN_VIEW_SURFACE : OWN_SURFACE);
  const switchView = (next: SessionView) => {
    if (showHalf !== undefined) {
      showHalf(next);
      return;
    }
    // A pick that changes nothing sets no flag: the next change heard from elsewhere is still not this body's.
    pickedHere.current = chosenView(viewOf) !== next;
    pickView(next);
    // Chat picked while a shell tab shows brings the agent's own tab forward. Only on a pick: a tab asked for as the
    // window opens (a row of the shells chip) still shows.
    if (next !== 'terminal' && ownStrip) select?.(OWN_SURFACE);
  };
  // A message ⌘K found in this agent's conversation, opened there: the chat shows, for it to scroll to the message.
  const jumpAsked = useChatJump(shown && agent !== undefined ? agent.sessionId : undefined) !== undefined;
  const showChat = useRef(() => {});
  showChat.current = () => {
    if (!chatPicked) switchView('chat');
  };
  useEffect(() => {
    if (jumpAsked) showChat.current();
  }, [jumpAsked]);

  // The agent's own tab, or its side, given the keyboard takes it in its message box, as a terminal does by itself.
  const boxFocus = useFocusRequest(
    side !== undefined ? { on: side.focused, split: true } : { on: panes?.keysIn === OWN_SURFACE, split: split || (panes !== undefined && panes.keysIn === undefined) },
    takesKeys || (side !== undefined && autoFocus),
  );
  // A side there as the saved layout is read opens as the screen does; one opened since takes the keyboard.
  const wasRead = useRef(false);
  useEffect(() => {
    wasRead.current = panes?.read === true;
  });
  // What is amiss with its agent, and what it asks: in its own side, or over and under whatever tab covers it.
  // With its chat and terminal in two sides, it is the chat's that has these.
  const tellsIn = half?.view === 'chat' ? OWN_VIEW_SURFACE : OWN_SURFACE;
  const tellsHere = ownShown && tellsIn === OWN_SURFACE && side?.half?.view !== 'terminal';
  const tellsOver = panes !== undefined && !panes.showing(tellsIn);
  const banners = agent && (
    <>
      <BlockedBanner agent={agent} chat={chat} chatTheme={chatTheme} promptSeen={promptSeen} onShowTerminal={onShowTerminal} />
      {canRestart(agent) && (
        <div className="agent-exit-banner" data-page-theme={chat ? chatTheme : undefined} role="status" data-testid="agent-exit-banner">
          {exitText(agent)}
          <RestartAgent agent={agent} />
        </div>
      )}
      {agent.cleanedUp !== undefined && (
        <div className="agent-exit-banner" data-page-theme={chat ? chatTheme : undefined} role="status" data-testid="agent-cleaned-up-banner">
          Done. Its pull request merged, so its worktree was cleaned up. Its branch is kept.
        </div>
      )}
    </>
  );
  // A steps card it waits on: its questions or its to-do, above the composer (or the terminal's foot).
  const stepsStrip = agent && agent.stepsWait !== null && (
    <div className="steps-strip" data-testid="steps-strip">
      <StepsWaitBody key={stepsWaitKey(agent.stepsWait)} wait={agent.stepsWait} agents={[agent]} open />
    </div>
  );
  // An agent's terminal, with its chat view over it when that is picked, and its message box under that: in its own
  // tab, or the whole window.
  const sessionView = content.kind === 'session' && (
    <div className="session-own-view" data-testid="session-own-view">
      {tellsHere && banners}
      {only !== 'chat' && (
      <div ref={terminalView} className="session-terminal-view" hidden={chatPicked}>
        {/* Keyed by when its session started, so a relaunched agent's session is attached afresh; an ended
            agent's pane shows the shell it dropped into, while that runs. */}
        <TerminalPane
          key={`${content.agent?.createdAt}/${content.agent?.shellSessionId}`}
          sessionId={content.agent?.shellSessionId ?? content.sessionId}
          onStatus={setSingle}
          startedAt={content.agent?.createdAt}
          autoFocus={autoFocus}
          // In its tab, it has the keyboard while that tab shows and it is the tab's focused pane.
          focused={side !== undefined ? side.focused : panes === undefined || (panes.keysIn === OWN_SURFACE && anyFocus === agent?.sessionId)}
          // The shell an ended agent dropped into is a plain shell, until the user runs its harness in it.
          harness={content.agent?.shellSessionId ? content.agent.shellHarness : (content.agent?.harness ?? null)}
        />
      </div>
      )}
      {agent && only !== 'terminal' && (
        <div className="session-chat-view" hidden={!chatPicked} data-page-theme={chatTheme}>
          <KeptChatView
            key={agent.sessionId}
            agent={agent}
            widthPlace={widthPlace}
            active={chatPicked}
            onShowTerminal={onShowTerminal}
            runs={runs}
            onOpenLink={openLink}
            onOpenPlan={opensIn && (() => opensIn.open(planSurfaceOf(agent.sessionId)))}
            onPromptSeen={setPromptSeen}
            shellTray={shellTray.chat}
            // Beside another agent, its place there isn't its own screen's, which may be drawn too.
            keeps={keepsPlace(side)}
          />
        </div>
      )}
      {tellsHere && stepsStrip}
      {agent && chat && <ShellTray {...shellTray.tray} chatTheme={chatTheme} />}
      {agent && chat && <Composer agent={agent} chatTheme={chatTheme} look={look} focusRequest={boxFocus} onShowTerminal={onShowTerminal} keeps />}
    </div>
  );

  // How the agent's pane shows it, over the pane it changes: the same in a session window and an expanded tile. Over a
  // shell tab it reads Terminal, which is what shows; pressing Chat brings the agent's own tab forward.
  const viewSwitch = agent && ownStrip && view === undefined && half === undefined && <Segmented<SessionView> className="session-view-switch" aria-label="View" value={chat ? 'chat' : 'terminal'} onChange={switchView} options={VIEW_OPTIONS} />;
  // The chat's controls are in its view's header, while it shows: not while a view covers it, nor while another agent's
  // side has the keyboard, whose controls they are then.
  const headChat = chat && cover === undefined && panes?.focusedPane.active.kind !== 'agent' ? agent?.sessionId : undefined;
  // Before the paint, so the header never draws without them first.
  useLayoutEffect(() => {
    if (onChat === undefined || headChat === undefined) return;
    onChat({ sessionId: headChat, widthPlace, runs: runs.mode, onRuns: (mode) => setRuns((current) => ({ mode, at: current.at + 1 })) });
    return () => onChat(undefined);
  }, [onChat, headChat, widthPlace, runs.mode]);
  // A split window's panes have strips of their own; the switch ends the one holding the agent's own tab.
  const strip = stripShown(split, Boolean(astray), problem !== undefined, pane, agent !== undefined && !shellFocused && !otherFocused, !ownStrip);
  const showsStatus = strip.paneStatus && (content.kind !== 'tabs' || otherFocused);
  const here = agent ? 'this worktree' : 'this folder';
  /** A surface's tab: an agent's own dot is its attachment unless a shell split beside it failed; a shell's, its shells'. */
  const stripTabOf = (surface: WindowSurface): StripTab => {
    const closable = panes?.closable(surface) ?? false;
    const base = { id: surface.key, label: surface.label, closable, rename: tabName(surface, agent) };
    if (surface.kind === 'own-view') return { ...base, dot: single.state, closeHint: HALF_CLOSE_HINT };
    if (surface.kind === 'agent') return { ...base, dot: paneStatuses[surface.agent.sessionId]?.state ?? 'attaching', closeHint: 'Close the tab; the session keeps running' };
    if (surface.kind === 'pr') return { ...base, icon: <GitPullRequest />, title: `${surface.surface.repo}#${surface.surface.number}`, closeHint: 'Close the tab' };
    if (surface.kind === 'web') return { ...base, icon: <Globe />, title: surface.surface.url || 'New tab', closeHint: 'Close the tab and forget its cookies' };
    if (surface.kind === 'plan') return { ...base, icon: <ClipboardList />, title: `${surface.agent.name}'s plans`, closeHint: 'Close the tab; its plans stay in its history' };
    if (surface.kind === 'todo') return { ...base, icon: <SquareCheckBig />, title: `${surface.agent.name}'s to-do list`, closeHint: 'Close the tab; the list stays on the board' };
    if (surface.kind === 'review') return { ...base, icon: <FileCheck />, title: `${surface.agent.name}'s review rounds`, closeHint: 'Close the tab; the rounds stay in its Review tab' };
    if (surface.kind === 'review-page') return { ...base, icon: <FileCheck />, title: `${surface.agent.name}'s review of ${surface.surface.repo}#${surface.surface.number}`, closeHint: 'Close the tab; the review stays with its agent' };
    if (surface.kind === 'doc') return { ...base, icon: <FileText />, title: surface.surface.path, closeHint: 'Close the tab; the doc stays in its sidebar' };
    if (surface.kind === 'document') return { ...base, icon: <FileText />, title: surface.document.path, closeHint: 'Close the tab; the document stays on its agent' };
    if (surface.kind === 'view') return { ...base, closeHint: sideViewCloseHint(surface), ...rowViews?.tabOf(surface.key, panes?.panes.some((pane) => pane.active.key === surface.key) === true) };
    if (surface.kind === 'simulator') return simulatorStripTab(surface.key, surface.label, surface.device, surface.away);
    if (surface.kind === 'gate') return { ...base, dot: gateDot(gateRuns.get(surface.surface.sessionId)), title: `${surface.agent.name}'s merge gate`, closeHint: 'Close the tab; the gate keeps its last run' };
    if (surface.kind === 'tile') return { ...base, dot: worstState(windowShells({ kind: 'shell', shell: surface.shell }, [surface.shell]).map((each) => each.state)) ?? 'idle', closeHint: 'Close the tab; its shells keep running' };
    const dots = panes?.dots.get(surface.key);
    const dot = agent && surface.key === OWN_SURFACE ? (dots === 'failed' ? 'failed' : single.state) : (dots ?? 'idle');
    return { ...base, dot, closeHint: half !== undefined && surface.key === OWN_SURFACE ? HALF_CLOSE_HINT : 'Close the tab, ending its shells' };
  };
  // The pop-up's row keeps every tab while the only pane beside the chat's is a simulator's, so neither draws a strip.
  const inRow = panes !== undefined && !ownStrip && rowCarriesPanes(panes.panes.map((pane) => pane.surfaces.map((surface) => surface.kind)));
  const stripless = panes?.panes.length === 1 || inRow;
  // The strip over a pane is the page's under it: a terminal's stays dark, a chat's is as the user picked, and any other tab's follows the app.
  const pageThemeOf = (pane: PaneView) => (!SESSION_SURFACES.has(pane.active.kind) ? 'match' : agent !== undefined && !ownStrip && sideShows(pane.active, { own: ownView, picked: pickedView }) === 'chat' ? chatTheme : undefined);
  usePaneRow(onRow, content.kind === 'session' ? content.sessionId : '', panes, here, panes === undefined ? [] : rowPaneTabs(panes.panes.map((pane) => pane.surfaces.filter((surface) => !isOwnKey(surface.key)).map(stripTabOf)), stripless));
  const renderSurface = (surface: WindowSurface, visible: boolean) => {
    if (panes === undefined) return null;
    // The other half of the agent: the same body, drawing only that view.
    if (surface.kind === 'own-view') {
      const focused = visible && panes.keysIn === surface.key;
      return (
        <SessionBody
          content={content}
          side={{ panes, focused, onStatus: surface.view === 'terminal' ? setSingle : undefined, half: { view: surface.view, show: switchView } }}
          view={surface.view}
          viewKey={viewOf}
          widthPlace={widthPlace}
          onChat={cover === undefined && panes.focusedPane.active.kind !== 'agent' ? onChat : undefined}
          shown={shown && visible}
          autoFocus={autoFocus || wasRead.current}
          shelves={false}
          ownStrip={false}
          detailsCollapsed
          onDetailsCollapsed={() => {}}
        />
      );
    }
    return (
      <SurfaceView
        surface={surface}
        panes={panes}
        visible={visible}
        shown={shown}
        autoFocus={autoFocus}
        onPaneStatus={onPaneStatus}
        onProblem={setProblem}
        openLink={openLink}
        openPullRequest={openPullRequest}
        agentPane={surface.key === OWN_SURFACE && agent ? { sessionId: agent.sessionId, label: HARNESS_COMMANDS[agent.harness], content: sessionView } : undefined}
        dragFrom={dragFrom}
        views={rowViews}
        opening={!settled.current && !autoFocus}
        ownAgent={agent?.sessionId}
        beside={ownStrip || viewOf === undefined ? undefined : { view: pickedView, viewKey: viewOf, widthPlace, onChat, takesKeys: autoFocus || wasRead.current }}
      />
    );
  };

  return (
    <WebLinkContext.Provider value={opensIn?.openWeb}>
    <div
      className="session-window-body"
      onKeyDownCapture={panes?.onKeyDown}
      data-tab-drop={from === undefined ? undefined : dropKey(from)}
      data-drop-over={(from !== undefined && dropOver === dropKey(from)) || undefined}
    >
      {/* A huddle's tile names its one view, and has its helpers where the details would be. */}
      {content.kind !== 'tabs' && !shelves && view === undefined && (
      <SessionDetails
        sessionId={controlSession}
        shell={panes?.focusedPane.active.kind === 'tab' ? panes.focusedPane.active.tab.shell : undefined}
        focusedPane={tabFocus}
        onFocusPane={panes?.focus}
        onSplit={panes?.splitFromDetails}
        live={live}
        onProblem={setProblem}
        collapsed={detailsCollapsed}
        onCollapsed={onDetailsCollapsed}
      />
      )}
      {content.kind !== 'tabs' && !shelves && view === undefined && <DetailsHandle collapsed={detailsCollapsed} onCollapsed={onDetailsCollapsed} />}
      {shelvesAgent && (
        <>
          <LiveShelves
            agent={shelvesAgent}
            collapsed={detailsCollapsed}
            onCollapsed={onDetailsCollapsed}
            shelf={shelf}
            onShelf={setShelf}
            shells={chat && <ShelfShells {...shellTray.tray} />}
            onProblem={setProblem}
            onOpenLink={openLink}
            onOpenPullRequest={openPullRequest}
            onOpenSurface={panes && ((surface) => panes.open(surface))}
            onOpenWeb={panes?.openWeb ?? openLink}
            views={views}
          />
          <DetailsHandle collapsed={detailsCollapsed} onCollapsed={onDetailsCollapsed} />
        </>
      )}
      {/* The terminal's column, under the view's row of tabs when it has one: the shelves run the body's full height. */}
      <div className="session-window-column">
      {row}
      {cover !== undefined && (
        <div className="session-window-covering">
          <div ref={coverRef} className="session-window-cover" data-testid="session-window-cover" tabIndex={-1}>
            {cover}
          </div>
          {/* The panes are out of view under it: a tab dragged over it lands in them all the same. */}
          {panes && <PaneDrops panes={panes} view={ownStrip ? undefined : pickedView} />}
        </div>
      )}
      <div ref={mainRef} className="session-window-main" data-surface="window" hidden={cover !== undefined}>
        {/* A split window's panes have strips of their own, each tab with its state: this row is only for what is amiss. */}
        {strip.row && (
          <div className="session-window-strip">
            {panes ? (
              ownStrip &&
              panes.panes.length === 1 && (
                <PaneStrip panes={panes} pane={panes.panes[0]!} stripTab={stripTabOf} here={here} panelId={tabPanel} focused={false} />
              )
            ) : (
              side === undefined && (
                <span className="session-window-pane">
                  <span className="session-window-pane-dot" data-state={pane.state} aria-hidden />
                  shell
                </span>
              )
            )}
            {astray && (
              <Tag tone="warning" className="session-window-astray" data-testid="session-window-astray">
                {astray}
              </Tag>
            )}
            <span className="session-window-status" data-testid="session-window-status" data-error={pane.state === 'exited' || problem !== undefined}>
              {/* A tab window has no session of its own to tell of: only another's shown in it, and what went wrong. */}
              {showsStatus ? statusText(pane, shellFocused || otherFocused ? undefined : agent) : null}
              {problem && `${showsStatus ? ' · ' : ''}${problem}`}
            </span>
            {!split && ownStrip && viewSwitch}
          </div>
        )}
        {notice}
        {panes?.missing !== undefined && (
          <div className="session-window-missing" role="status" data-testid="session-window-missing">
            <span>{panes.missing}</span>
            <Button variant="ghost" size="xs" onClick={panes.readMissing}>
              OK
            </Button>
          </div>
        )}
        {tellsOver && banners}
        <div className="session-panes">
          {panes ? (
            <WindowPanes panes={panes} stripTab={stripTabOf} renderSurface={renderSurface} here={here} panelId={tabPanel} inlineStrip={stripless} dropView={ownStrip ? undefined : pickedView} pageThemeOf={pageThemeOf} trailingOf={(pane) => (ownStrip && pane.surfaces.some((surface) => surface.key === OWN_SURFACE) ? viewSwitch : undefined)} />
          ) : content.kind === 'session' ? (
            sessionView
          ) : content.kind === 'tabs' ? null : (
            <p className="session-window-pending">Loading panes…</p>
          )}
        </div>
        {tellsOver && stepsStrip}
      </div>
      </div>
      {panes?.closing && <CloseTabDialog surface={panes.closing} onAnswer={panes.confirmClose} />}
    </div>
    </WebLinkContext.Provider>
  );
}

/** A body's shell tabs and what they do, for a pop-up's row to draw beside its agents' tabs. */
export interface PaneRow {
  /** The session whose body it tells of: a pop-up's changes with the agent shown, and the row hears of it after. */
  of: string;
  /** The other agents with a tab in its panes, by session id. */
  agents: readonly string[];
  /** The views of its row in its panes, as `rowTabOf` names them. */
  views: readonly string[];
  /** Whether the body's saved layout is read: until then it shows its agent alone. */
  read: boolean;
  /** Whether its agent's chat and terminal are in two sides. */
  halved: boolean;
  /** The one of them with the keyboard, while the body is split. */
  agentOn: string | undefined;
  /** Opens another agent in a pane beside. */
  openBeside(agentId: string): void;
  /** Opens another agent in the pane with the focus. */
  openHere(agentId: string): void;
  /** Its tabs other than the agent's own: its shells, then whatever else it opened (a plan, a pull request). */
  tabs: readonly StripTab[];
  /** The one of them on, if one covers the agent's own pane. */
  active: string | undefined;
  /** What each of its panes shows, by key, the one with the focus first; undefined with one pane. */
  showing: readonly string[] | undefined;
  select(key: string): void;
  close(key: string): void;
  /** The closed tabs of the pop-up, its row's and those of every session it shows. */
  reopen: Reopen;
  /** What the menu of the tab `key`, of the row or the body, offers to do with the sides. */
  sidesFor(key: string): SideChoices | undefined;
  /** Names web tab `id`; a blank name goes back to its page's. */
  nameWeb(id: string, name: string): void;
  /** What its + offers, as Today's strip did, acting on the agent's own pane: read as the + is drawn. */
  adds(): TabAdds;
  /** Splits the pane, a new shell beside it. */
  split(): void;
  /** What one of its tabs drags as, onto the board, a tile or another window: undefined for one that stays put. */
  dragOf(key: string): TabDrag | undefined;
  /** Whether a tab or pane dragged, from this window or another, would land in the body, dropped on the row. */
  accepts(drag: TabDrag): boolean;
  /** Lands a dragged tab or pane dropped on the row at `index` among its tabs (as `rowDropPlacement` counts it). */
  drop(drag: TabDrag, index: number): void;
  /** Does what one of the window's own keys asks of the focused pane, pressed in the header or row: false for any other key. */
  key(event: KeyboardEvent): boolean;
}

/** A + with nothing to act on: a body not drawn yet. */
const NO_ADDS: TabAdds = { ...NOTHING_TO_ADD, named: false, onSplit: () => {} };

/**
 * Tells `onRow` of the body's tabs as they change: only when what they say does, so the pop-up redraws once per change
 * and not on every frame of the body.
 */
function usePaneRow(onRow: ((row: PaneRow) => void) | undefined, of: string, panes: WindowPanesControl | undefined, here: string, tabs: readonly StripTab[]): void {
  // The one with the focus. With a phone beside the chat both show, and the chat, focused, is none of these tabs: none
  // is on then, not the phone. With one pane the tab focused is the one showing.
  const active = tabs.find((tab) => tab.id === panes?.focusedPane.active.key)?.id;
  const focusedPane = panes?.focusedPane;
  const showing =
    panes === undefined || focusedPane === undefined || panes.panes.length === 1
      ? undefined
      : [focusedPane, ...panes.panes.filter((pane) => pane.id !== focusedPane.id && pane.behind !== true)].map((pane) => pane.active.key);
  const agents = panes?.surfaces.flatMap((each) => agentOfSurface(each.surface) ?? []) ?? [];
  const views = panes?.surfaces.flatMap((each) => (each.kind === 'view' || each.kind === 'review' ? [each.key] : [])) ?? [];
  const agentOn = showing === undefined || focusedPane === undefined ? undefined : agentOfSurface(focusedPane.active.surface);
  const read = panes?.read === true;
  const halved = panes?.surfaces.some((each) => each.kind === 'own-view') === true;
  const latest = useRef({ panes, tabs, onRow, here });
  latest.current = { panes, tabs, onRow, here };
  const canReopen = panes?.reopen.can === true;
  const said = JSON.stringify([of, read, halved, agents, views, agentOn, active, showing, canReopen, tabs.map((tab) => [tab.id, tab.label, tab.dot, tab.closable, tab.title, tab.live, tab.away, tab.rename])]);
  useEffect(() => {
    const { onRow: tell, tabs: drawn } = latest.current;
    if (tell === undefined) return;
    tell({
      of,
      read,
      halved,
      agents,
      views,
      agentOn,
      openBeside: (id) => latest.current.panes?.openBeside(agentSurface(id)),
      openHere: (id) => {
        const now = latest.current.panes;
        now?.showSession(now.focusedPane.id, agentSurface(id));
      },
      tabs: drawn,
      active,
      showing,
      select: (key) => latest.current.panes?.select(key),
      close: (key) => latest.current.panes?.close(key),
      reopen: { can: canReopen, reopen: () => latest.current.panes?.reopen.reopen() },
      sidesFor: (key) => {
        const now = latest.current.panes;
        const surface = now?.surfaces.find((each) => each.key === (key === of ? OWN_SURFACE : key))?.surface ?? (key === of ? undefined : rowTabSurface(key));
        return surface && now?.sidesFor(surface);
      },
      nameWeb: (id, name) => latest.current.panes?.nameWeb(id, name),
      adds: () => {
        const { panes: now, here: where } = latest.current;
        if (now === undefined) return NO_ADDS;
        return paneAdds(now, now.panes.find((pane) => pane.surfaces.some((surface) => surface.key === OWN_SURFACE)) ?? now.focusedPane, where);
      },
      split: () => latest.current.panes?.split('horizontal'),
      dragOf: (key) => {
        const now = latest.current.panes;
        const surface = now?.panes.flatMap((pane) => pane.surfaces).find((each) => each.key === key);
        return now === undefined || surface === undefined ? undefined : now.dragOf(surface);
      },
      accepts: (drag) => latest.current.panes?.accepts(drag) === true,
      drop: (drag, index) => {
        const { panes: now, tabs: drawn } = latest.current;
        if (now === undefined) return;
        now.drop(drag, rowDropPlacement(now.panes, drawn.map((tab) => tab.id), index, OWN_SURFACE));
      },
      key: (event) => {
        const now = latest.current.panes;
        if (now === undefined) return false;
        // A held key opens one tab or split, as in the body.
        if (event.repeat) return windowPaneKey(event, undefined, now.bigger !== undefined) !== undefined;
        return now.paneKey(now.focusedPane.id, event);
      },
    });
    // `said` is what the row shows; the handlers read the latest panes when they run.
  }, [said]);
}

/**
 * Keeps the keyboard in the window as a view covers the terminal's column and leaves it: hidden, the column lets the
 * focus go, so it goes to the view, and back to the terminal (or the composer) as the view goes; with another tab in the
 * focused pane (`own` false), a shell just opened beside the terminal say, to that tab's terminal, and to no other pane's.
 * A tab with none, a pull request or a web page, takes it itself, so the window's keys still reach the window; one that
 * has it already, a new web page's address, keeps it.
 */
function useCoverFocus(covered: boolean, own: boolean, coverRef: RefObject<HTMLElement | null>, mainRef: RefObject<HTMLElement | null>): void {
  const was = useRef(covered);
  useLayoutEffect(() => {
    if (was.current === covered) return;
    was.current = covered;
    if (covered) coverRef.current?.focus({ preventScroll: true });
    else if (own) typeIn(mainRef.current);
    else typeInSide(mainRef.current);
  }, [covered, own, coverRef, mainRef]);
}

/** Whether a body's chat keeps its reader's place for the one drawn in its stead: its own agent's, whole or in a half, not one in a side of another's. */
export const keepsPlace = (side: Pick<SplitSide, 'half'> | undefined): boolean => side === undefined || side.half !== undefined;

/** What the × of a view's tab in a side says: the Board and a whiteboard only go back to the row. */
const sideViewCloseHint = ({ surface, label }: { surface: ViewSurface; label: string }) => (surface.kind === 'activity' ? `Close ${label}` : `Put ${label} back in the row`);

/** The × of either half of an agent, its chat or its terminal, while they are in two sides. */
const HALF_CLOSE_HINT = 'Close this side; the agent keeps running';

const VIEW_OPTIONS: SegmentedOption<SessionView>[] = [
  { id: 'terminal', label: 'Terminal' },
  { id: 'chat', label: 'Chat' },
];

/**
 * Asks before closing a shell tab whose shells still run, as deleting a shell tile does: here, in the window, which a
 * pop-out has no board to ask from.
 */
function CloseTabDialog({ surface, onAnswer }: { surface: WindowSurface; onAnswer(confirmed: boolean): void }) {
  const live = surface.kind === 'tab' ? tabLiveShells(surface.tab) : 0;
  return (
    <Dialog
      role="alertdialog"
      title="Close tab?"
      onClose={() => onAnswer(false)}
      footer={
        <>
          <Button variant="ghost" onClick={() => onAnswer(false)}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => onAnswer(true)}>
            Close tab
          </Button>
        </>
      }
    >
      <p>{`${surface.label} ${live === 1 ? 'still has a running shell. Closing the tab ends it.' : `still has ${live} running shells. Closing the tab ends them.`}`}</p>
    </Dialog>
  );
}

/** Gives the keyboard to the terminal in the window around `from`, where a permission prompt waits; whether it could. */
function focusTerminal(from: HTMLElement): boolean {
  const terminal = from.closest('.session-window-main')?.querySelector<HTMLElement>('.xterm-helper-textarea');
  terminal?.focus();
  return terminal !== null && terminal !== undefined;
}

/**
 * The slim banner over the panes (the exit banner's) when an agent can't take a message and something gets it
 * going: Wake after a restart, Show prompt for a permission prompt. An ended agent's Restart is the exit banner's.
 * A prompt only the board asks has Answer in the terminal instead: it lets the harness ask there, then shows it. Over the
 * chat, whose colours it then takes, it is only for a prompt out of sight, and Show prompt scrolls to it; for one the chat
 * doesn't draw, it switches to the hidden terminal.
 */
function BlockedBanner({ agent, chat, chatTheme, promptSeen, onShowTerminal }: { agent: Agent; chat: boolean; chatTheme: ChatTheme; promptSeen: PromptSeen | undefined; onShowTerminal(): void }) {
  const [problem, setProblem] = useState<string>();
  const { busy, error, run } = useAction();
  const blocked = composerBlock(agent);
  if (blocked?.action === undefined || blocked.action === 'restart') return null;
  // Not said yet, the prompt is about to show in a chat that is still being read.
  if (chat && blocked.action !== 'wake' && (promptSeen === undefined || promptSeen === 'in')) return null;
  const scrolls = chat && blocked.action !== 'wake' && promptSeen === 'out';
  const action = scrolls ? 'show-prompt' : blocked.action;
  const showTerminal = (from: HTMLElement) => {
    if (chat) onShowTerminal();
    else if (!focusTerminal(from)) setProblem('the terminal is not attached yet');
  };
  return (
    <div className="agent-exit-banner" data-page-theme={chat ? chatTheme : undefined} role="status" data-testid="agent-blocked-banner">
      {blocked.reason}
      <Button
        type="button"
        size="xs"
        variant="primary"
        loading={busy}
        onClick={({ currentTarget }) => {
          setProblem(undefined);
          if (action === 'wake') run(() => window.agentBoard.agents.resume(agent.sessionId));
          else if (scrolls) showPromptIn(currentTarget);
          else if (action === 'show-prompt') showTerminal(currentTarget);
          else
            run(
              () => askInTerminal(agent.permissions, (promptId) => window.agentBoard.agents.releasePermission(agent.sessionId, promptId)),
              () => showTerminal(currentTarget),
            );
        }}
      >
        {action === 'wake' ? 'Wake' : action === 'show-prompt' ? 'Show prompt' : 'Answer in the terminal'}
      </Button>
      {(error ?? problem) && <ErrorText className="banner-error">{error ?? problem}</ErrorText>}
    </div>
  );
}

/** A view of the row in a side. The keyboard goes to it, or to the part of it that takes keys, as its side is given it. */
function SideView({ keyboard, opening, children }: { keyboard: boolean; opening: boolean; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const leaveBe = useRef(opening);
  useEffect(() => {
    const view = root.current;
    if (keyboard && !leaveBe.current && view?.contains(document.activeElement) === false) (view.querySelector<HTMLElement>('[data-takes-keys]') ?? view).focus({ preventScroll: true });
    leaveBe.current = false;
  }, [keyboard]);
  return (
    <div ref={root} className="session-side-view" data-page-theme="match" data-testid="session-side-view" tabIndex={-1}>
      {children}
    </div>
  );
}

/** Another agent's terminal, in a shell's or a tab window. In a split its side says at its foot that it ended, as a shell's does. */
function AgentTerminal({ agent, split, onStatus, focused, autoFocus }: { agent: Agent; split: boolean; onStatus(status: PaneStatus): void; focused: boolean; autoFocus: boolean }) {
  const [status, setStatus] = useState<PaneStatus>({ state: 'attaching' });
  return (
    <>
      <TerminalPane
        sessionId={agent.shellSessionId ?? agent.sessionId}
        onStatus={(next) => {
          setStatus(next);
          onStatus(next);
        }}
        startedAt={agent.createdAt}
        focused={focused}
        autoFocus={autoFocus}
        harness={agent.shellSessionId ? agent.shellHarness : agent.harness}
      />
      {split && paneAmiss(status) && (
        <div className="shell-pane-banner" role="status">
          {statusText(status, agent)}
        </div>
      )}
    </>
  );
}

/**
 * What one tab of a window shows, by its kind: a shell tab's panes (the window's own, with the agent's
 * pane in an agent's), another agent's terminal, or a shell tile's panes. The keyboard goes to it while its pane has it.
 */
function SurfaceView({
  surface,
  panes,
  visible,
  shown,
  autoFocus,
  onPaneStatus,
  onProblem,
  openLink,
  openPullRequest,
  agentPane,
  dragFrom,
  views,
  opening,
  ownAgent,
  beside,
}: {
  surface: Exclude<WindowSurface, { kind: 'own-view' }>;
  panes: WindowPanesControl;
  visible: boolean;
  /** Whether the window shows its body at all. */
  shown: boolean;
  autoFocus: boolean;
  onPaneStatus(sessionId: string, status: PaneStatus): void;
  onProblem(problem: string): void;
  openLink(url: string): void;
  openPullRequest(pr: Pick<PullRequest, 'url'>): void;
  agentPane?: { sessionId: string; label: string; content: ReactNode };
  dragFrom: ShellOwner | undefined;
  /** Draws the views of the row in their sides. */
  views: SideViews | undefined;
  /** Whether the window is opening without the keyboard: a view shown now leaves it be. */
  opening: boolean;
  /** The agent whose window it is, by its session id, if it is one's. */
  ownAgent: string | undefined;
  /**
   * How an agent's screen shows another agent in a side: its terminal or chat, as the header's switch has it, with its
   * own message box. Unset in a shell's or a tab window, which shows its terminal.
   */
  beside:
    | {
        view: SessionView;
        viewKey: string;
        widthPlace: WidthPlace;
        onChat: SessionBodyProps['onChat'];
        /** Whether a side opened now takes the keyboard. */
        takesKeys: boolean;
      }
    | undefined;
}) {
  const keyboard = visible && panes.keysIn === surface.key;
  const split = panes.panes.length > 1;
  const focused = panes.focusIn(surface) ?? '';
  // Showing another agent's session is seeing its ask, as its own window would be.
  useSeenWhileShown(surface.kind === 'agent' && beside === undefined ? surface.agent.sessionId : undefined, shown && visible);
  const resize = (shellId: string) => (splitId: string, ratio: number) =>
    window.agentBoard.shells.resizeSplit(shellId, splitId, ratio).then(
      (resized) => panes.apply(resized),
      (error: unknown) => onProblem(`could not resize: ${errorMessage(error)}`),
    );
  if (surface.kind === 'agent') {
    const { agent } = surface;
    if (beside !== undefined) {
      return (
        <SessionBody
          content={{ kind: 'session', sessionId: agent.sessionId, agent }}
          side={{ panes, focused: keyboard, onStatus: (status) => onPaneStatus(agent.sessionId, status) }}
          view={beside.view}
          viewKey={beside.viewKey}
          widthPlace={beside.widthPlace}
          onChat={keyboard ? beside.onChat : undefined}
          shown={shown && visible}
          autoFocus={beside.takesKeys}
          shelves={false}
          ownStrip={false}
          detailsCollapsed
          onDetailsCollapsed={() => {}}
        />
      );
    }
    return (
      <AgentTerminal
        key={`${agent.createdAt}/${agent.shellSessionId}`}
        agent={agent}
        split={split}
        onStatus={(status) => onPaneStatus(agent.sessionId, status)}
        focused={keyboard}
        autoFocus={autoFocus}
      />
    );
  }
  if (surface.kind === 'pr') return <PullRequestTab pr={surface.surface} visible={shown && visible} />;
  if (surface.kind === 'todo') return <TodoTab agent={surface.agent} />;
  // Only while it shows: what is typed in one is saved as it goes, and it is never drawn twice.
  if (surface.kind === 'view') return visible ? <SideView keyboard={keyboard} opening={opening}>{views?.draw(surface.key)}</SideView> : null;
  if (surface.kind === 'review') {
    const review = (
      <ReviewTab
        implementer={surface.agent}
        onDismissed={onRoundDismissed(surface.agent.sessionId, views, () => panes.close(surface.key))}
      />
    );
    return views === undefined ? review : visible ? <SideView keyboard={keyboard} opening={opening}>{review}</SideView> : null;
  }
  if (surface.kind === 'review-page') {
    const { surface: page, agent } = surface;
    const failed = (what: string) => (error: unknown) => onProblem(`could not ${what}: ${errorMessage(error)}`);
    return (
      <ReviewPageTab
        surface={page}
        agent={agent}
        visible={shown && visible}
        onJump={(place) => {
          requestDiffJump(page, place);
          panes.openBeside({ kind: 'pr', repo: page.repo, number: page.number }, page);
        }}
        actions={{
          openLink,
          openPullRequest,
          openSurface: (other) => panes.open(other),
          openWeb: (url) => panes.openWeb(url),
          ...folderActions(failed),
        }}
      />
    );
  }
  if (surface.kind === 'gate') return <GateTab sessionId={surface.surface.sessionId} agent={surface.agent} visible={shown && visible} />;
  const paneId = panes.panes.find((pane) => pane.surfaces.includes(surface))?.id;
  const paneProps = {
    visible: shown && visible,
    onFocus: () => paneId !== undefined && panes.focusPane(paneId),
    onPaneKey: (key: WebTabKey) => paneId !== undefined && panes.paneKey(paneId, key),
  };
  if (surface.kind === 'doc') {
    return (
      <DocTab
        doc={surface.surface}
        agent={surface.agent}
        {...paneProps}
      />
    );
  }
  if (surface.kind === 'plan') {
    return (
      <PlanTab
        agent={surface.agent}
        {...paneProps}
      />
    );
  }
  if (surface.kind === 'document') {
    return (
      <DocumentTab
        agent={surface.agent}
        document={surface.document}
        {...paneProps}
      />
    );
  }
  if (surface.kind === 'web') {
    return (
      <WebTab
        web={surface.surface}
        {...paneProps}
        servers={panes.localServers}
        keyboard={keyboard}
        autoFocus={autoFocus}
        sides={panes.bigger !== undefined}
        onNavigate={(url) => panes.navigated(surface.surface.id, url)}
      />
    );
  }
  if (surface.kind === 'simulator') {
    return (
      <SimulatorTab
        udid={surface.surface.udid}
        owner={ownAgent}
        label={surface.label}
        driver={surface.device?.lastDriver?.name}
        visible={shown && visible}
        split={isBesideOwn(panes.panes, surface.key)}
        focused={keyboard}
        onSplit={() => panes.openBeside(surface.surface, { kind: 'own' })}
        onUnsplit={() => panes.unsplit(surface.surface)}
      />
    );
  }
  if (surface.kind === 'tile') {
    return <ShellPanes shell={surface.shell} focused={focused} onFocus={panes.focus} onStatus={onPaneStatus} autoFocus={autoFocus} active={keyboard} split={split} onResize={resize(surface.shell.id)} />;
  }
  const { tab } = surface;
  return (
    <ShellPanes
      shell={tab.shell ?? untabbedShell(tab.layout)}
      focused={focused}
      onFocus={panes.focus}
      onStatus={onPaneStatus}
      autoFocus={autoFocus}
      active={keyboard}
      split={saidAtFoot(split, beside !== undefined, tab.layout)}
      onResize={tab.shell === undefined ? () => Promise.resolve() : resize(tab.shell.id)}
      agentPane={agentPane}
      dragFrom={dragFrom}
    />
  );
}

/**
 * The agent's own tab before the daemon keeps it (it is first split): the agent's pane alone, which no shell call
 * acts on.
 */
const untabbedShell = (layout: PaneLayout): Shell => ({
  id: '',
  boardId: UNSAVED_BOARD,
  zoneId: null,
  position: null,
  name: '',
  cwd: '',
  layout,
  paneFolders: {},
  endedPanes: [],
  stoppedPanes: [],
  exitCodes: {},
  busyPanes: [],
  panePorts: {},
  failedCommands: {},
  owner: null,
  tabOrder: null,
  createdAt: '',
});
