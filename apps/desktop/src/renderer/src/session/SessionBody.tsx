import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ClipboardList, FileCheck, FileText, GitPullRequest, Globe, SquareCheckBig } from 'lucide-react';
import type { PaneLayout } from '@agent-board/daemon/pane-layout';
import { OWN_SURFACE } from '@agent-board/daemon/window-layout';
import type { Agent, PullRequest, Shell, ShellOwner } from '@agent-board/daemon/protocol';
import { STATE_LABELS } from '../states';
import { Button, Dialog, ErrorText, Segmented, Tag, type SegmentedOption } from '../ui';
import { useAction } from '../use-action';
import { errorMessage } from '../../../shared/errors';
import { SessionDetails } from './SessionDetails';
import { DetailsHandle } from './DetailsHandle';
import { LiveShelves } from './LiveShelves';
import type { ShelfViews } from './AgentShelves';
import { showsShelves } from './agent-sidebar';
import { KeptChatView } from './KeptChatView';
import { useChatJump } from './chat-jump';
import { useConversationAs, useOpeningView } from './conversation-as';
import { hearsTerminalToggle, terminalToggleTarget, viewSeen } from './terminal-toggle';
import { Composer } from './Composer';
import { watchPastePane } from './paste-pane';
import { PaneDecisions } from './PaneDecision';
import { StepsWaitBody } from '../inbox/StepsWaitBody';
import { stepsWaitKey } from '../../../shared/needs-you';
import { paneAsksFirst, showsStepsStrip, useDeferredDecisions } from './pane-decision';
import type { RunsChoice } from './chat';
import { useChatStyle } from './chat-style';
import { useChatTheme, type ChatTheme } from './chat-theme';
import type { ChatHead } from './ChatControls';
import type { WidthPlace } from './chat-width';
import { viewKeyOf } from '../board/agent-popup';
import { rowCarriesPanes, rowDropPlacement, rowPaneTabs } from '../board/popup-tab-row';
import { ShellPanes } from './ShellPanes';
import { ownPaneShown, stripPane, stripShown } from './strip-shown';
import { windowPaneKey } from './window-keys';
import { TerminalPane, type AttachState, type PaneStatus } from './TerminalPane';
import { askInTerminal, composerBlock } from './composer-block';
import { showPromptIn, type PromptSeen } from './prompt-seen';
import { canRestart, endedShellLabel, exitText, RestartAgent } from './RestartAgent';
import { HARNESS_COMMANDS, isBesideOwn, wordedTabLabel, planSurfaceOf, pullRequestSurfaceOf, shellOwner, tabLiveShells, windowShells, worstState, type TabOwner, type WindowSurface } from './tabs';
import { agentWorktrees, dropKey, dropOver as dropOverValue, foreignFolder, tabMover, type TabDrag } from './shell-moves';
import type { StripTab, TabAdds } from './TabStrip';
import { useWindowPanes, type WindowPanesControl } from './use-window-panes';
import { PaneStrip, paneAdds, WindowPanes } from './WindowPanes';
import { bodyViewKey, chosenView, paneShows, useSessionView, type SessionView } from './session-view';
import { pressed } from '../keys/registry';
import { PullRequestTab } from './PullRequestTab';
import { WebTab } from './WebTab';
import { GateTab } from '../gate/GateTab';
import { waits } from '../review/open-review-page';
import { ReviewPageTab } from '../review/ReviewPageTab';
import { ReviewTab } from '../review/ReviewTab';
import { requestDiffJump } from './diff-jump';
import { PlanTab } from '../plan/PlanTab';
import { SimulatorTab, simulatorStripTab } from './SimulatorTab';
import { TodoTab } from './TodoTab';
import { DocumentTab } from '../doc/DocumentTab';
import { DocTab } from './DocTab';
import { gateDot } from '../gate/gate-view';
import { useGateRuns } from '../gate/GatesProvider';
import { WebLinkContext } from './web-links';
import { useSeenWhileShown } from './mark-seen';
import { useSimplified } from '../design';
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
  /**
   * Whether the window shows this body at all: false while another of its tabs shows, its Review or Activity among them.
   * True by default. A `cover` over it hides its view too: `viewSeen` takes both.
   */
  shown?: boolean;
  /**
   * Whether an agent's details are its shelves, on the left and collapsed to their rail, rather than the details
   * strip: in an agent's session window and its expanded tile, under either design. Left out, it follows `showsShelves`.
   */
  shelves?: boolean;
  /**
   * The one view an agent's own pane shows, with no switch to another: its live terminal, its chat, or its Timeline
   * where `timeline` has it. A huddle opened in place names one, and shows no details beside it; a split's
   * second pane, its first's; anywhere else the view is the one picked for the session.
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
  /** Whether the switch over it, in its view's header, has the Timeline, as the Simplified design's has: the chat drawn as its rail. */
  timeline?: boolean;
  /**
   * Whether it is an agent's own window under the Simplified design, its switch in its view's header: it opens on the
   * view Settings names, and ⌥⌘T goes to its terminal and back.
   */
  agentWindow?: boolean;
  /** Hears its shell tabs and what they do, for a pop-up's row to draw them, as they change. */
  onRow?(row: PaneRow): void;
  /** Hears the chat it shows, for its view's header to hold the chat's controls; undefined while it shows none. One function, kept. */
  onChat?(chat: ChatHead | undefined): void;
  /** A pop-up's views, listed first in its sidebar, each opening as a tab of the pop-up's row. */
  views?: ShelfViews | undefined;
  /**
   * The view on in a pop-up, shown in place of the terminal's column, the sidebar staying beside it; the terminal stays
   * attached under it, out of view, to come back as it was.
   */
  cover?: ReactNode;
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
  shown = true,
  shelves = showsShelves(content),
  view,
  ownStrip = true,
  row,
  viewKey,
  timeline = false,
  agentWindow = false,
  onRow,
  onChat,
  views,
  cover,
}: SessionBodyProps) {
  const agent = content.kind === 'session' ? content.agent : undefined;
  const shell = content.kind === 'shell' ? content.shell : undefined;
  const coverRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  useCoverFocus(cover !== undefined, coverRef, mainRef);
  const [single, setSingle] = useState<PaneStatus>({ state: 'attaching' });
  const [problem, setProblem] = useState<string>();
  const [paneStatuses, setPaneStatuses] = useState<Record<string, PaneStatus>>({});
  const onPaneStatus = useCallback(
    (paneId: string, status: PaneStatus) => setPaneStatuses((current) => ({ ...current, [paneId]: status })),
    [],
  );
  const owner: TabOwner | undefined = agent ? { kind: 'agent', agent } : shell ? { kind: 'shell', shell } : content.kind === 'tabs' ? content : undefined;
  // Tabs and panes drag between windows and onto the board, and between OS windows, where the
  // board can move them: a pop-out asks it to.
  const moves = tabMover.use();
  const panes = useWindowPanes(owner, { onProblem: setProblem, moves, inRow: !ownStrip, waiting: agent !== undefined && waits(agent) });
  const gateRuns = useGateRuns();
  const dropOver = dropOverValue.use();
  const worktrees = agentWorktrees.use();
  const from = owner === undefined ? undefined : shellOwner(owner);
  const dragFrom = moves === undefined ? undefined : from;
  // A shell moved in from another agent keeps its folder: say so when it is outside this agent's worktree.
  const astray = agent && panes && foreignFolder(panes.surfaces.flatMap((surface) => (surface.kind === 'tab' && surface.tab.shell ? [surface.tab.shell] : [])), agent.sessionId, agent.worktree, worktrees);
  const panelPrefix = useId();
  const tabPanel = (key: string) => `${panelPrefix}-tab-${key}`;
  // The window's own: its own surface and its shell tabs, not another session shown in it.
  const ownFocused = panes === undefined || panes.focusedPane.active.kind === 'tab';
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
  // What the strip says: the focused pane, a shell pane in an agent's tab or another session shown here too.
  const otherFocused = !ownFocused && anyFocus !== undefined;
  const pane = stripPane(own, tabShellFocused ? paneStatuses[tabFocus] : undefined, otherFocused ? paneStatuses[anyFocus] : undefined, !ownStrip);
  // A shell tile not listed yet has no pane for its controls to act on.
  const controlSession = content.kind === 'session' ? content.sessionId : tabFocus;
  const live = controlSession !== undefined && own.state !== 'exited' && own.state !== 'unavailable';
  const openLink = useCallback(
    (url: string) => void window.agentBoard.trackers.openLink(url).catch((error: unknown) => setProblem(`could not open the link: ${errorMessage(error)}`)),
    [],
  );
  useEffect(() => onAttachState?.(own.state), [own.state, onAttachState]);
  /** Opens a pull request in a PR tab, or in the OS browser where it can't be one. */
  const openPullRequest = (pr: Pick<PullRequest, 'url'>) => {
    const surface = pullRequestSurfaceOf(pr);
    if (surface === undefined || panes === undefined) openLink(pr.url);
    else panes.open(surface);
  };
  // The agent the shelves are of, when its details are its shelves.
  const shelvesAgent = shelves ? agent : undefined;
  // The chat is picked for the agent's own pane: a shell tab stays a terminal, with no message box or chat actions under it.
  // The Timeline is the chat drawn as its rail, where its view's header has it (`timeline`): anywhere else a Timeline
  // pick shows as the chat, in the chat's own style. An agent's own window under Simplified opens on the view its settings
  // name; anywhere else the terminal shows until a view is picked.
  const simplified = useSimplified();
  const deferredIds = useDeferredDecisions();
  const conversationAs = useConversationAs();
  const windowOpensOn = useOpeningView(agentWindow);
  // A huddle's chat, in its pop-out or expanded, follows its huddle's pop-up's switch.
  const viewOf = bodyViewKey(viewKey ?? (agent && viewKeyOf(agent, [agent])), agent?.sessionId);
  const [savedView, pickView] = useSessionView(viewOf, windowOpensOn);
  const pickedView = view ?? savedView;
  // The Simplified design's Timeline: the chat drawn as its rail.
  const rail = timeline && pickedView === 'timeline';
  const chatPicked = pickedView !== 'terminal' && agent !== undefined;
  const onShowTerminal = () => switchView('terminal');
  const chat = paneShows(pickedView, { own: ownShown, agent: agent !== undefined }) !== 'terminal';
  // A chat can be light; a terminal is dark whatever it says.
  const chatTheme = useChatTheme();
  const look = useChatStyle();
  const [promptSeen, setPromptSeen] = useState<PromptSeen>();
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
  const switchView = (next: SessionView) => {
    // A pick that changes nothing sets no flag: the next change heard from elsewhere is still not this body's.
    pickedHere.current = chosenView(viewOf, windowOpensOn) !== next;
    pickView(next);
    // Chat picked while a shell tab shows brings the agent's own tab forward. Only on a pick: a tab asked for as the
    // window opens (a row of the shells chip) still shows.
    if (next !== 'terminal' && ownStrip) select?.(OWN_SURFACE);
  };
  // ⌥⌘T, in an agent's own window under Simplified: the terminal, and from it back to the chat or timeline last shown.
  const lastConversation = useRef<SessionView | undefined>(undefined);
  if (pickedView !== 'terminal') lastConversation.current = pickedView;
  const toggleTerminal = useRef(() => {});
  toggleTerminal.current = () => switchView(terminalToggleTarget(chat, lastConversation.current, conversationAs));
  // ⌘↵ on a message ⌘K found in this agent's conversation: the chat shows, for it to scroll to the message.
  const jumpAsked = useChatJump(shown && agent !== undefined ? agent.sessionId : undefined) !== undefined;
  const showChat = useRef(() => {});
  showChat.current = () => {
    if (!chatPicked) switchView(terminalToggleTarget(false, lastConversation.current, conversationAs));
  };
  useEffect(() => {
    if (jumpAsked) showChat.current();
  }, [jumpAsked]);
  const listening = hearsTerminalToggle({ agentWindow, hasAgent: agent !== undefined, seen: viewSeen({ shown, covered: cover !== undefined }) });
  useEffect(() => {
    if (!listening) return;
    // Before the terminal, which would otherwise take the key, and wherever the focus is in the window.
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pressed('window.terminalView', event)) return;
      event.preventDefault();
      event.stopPropagation();
      toggleTerminal.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [listening]);

  // An agent's terminal, with its chat view over it when that is picked: in its own tab, or the whole window.
  const sessionView = content.kind === 'session' && (
    <>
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
          focused={panes === undefined || (panes.focusedPane.active.key === OWN_SURFACE && anyFocus === agent?.sessionId)}
          // The shell an ended agent dropped into is a plain shell, until the user runs its harness in it.
          harness={content.agent?.shellSessionId ? content.agent.shellHarness : (content.agent?.harness ?? null)}
        />
      </div>
      {agent && (
        <div className="session-chat-view" hidden={!chatPicked} data-chat-theme={chatTheme}>
          <KeptChatView
            key={agent.sessionId}
            agent={agent}
            widthPlace={widthPlace}
            active={chatPicked}
            onShowTerminal={onShowTerminal}
            runs={runs}
            onOpenLink={openLink}
            onOpenPlan={panes && (() => panes.open(planSurfaceOf(agent.sessionId)))}
            rail={rail}
            onPromptSeen={setPromptSeen}
            asksBelow={simplified}
          />
        </div>
      )}
    </>
  );

  // How the agent's pane shows it, over the pane it changes: the same in a session window and an expanded tile. Over a
  // shell tab it reads Terminal, which is what shows; pressing Chat brings the agent's own tab forward.
  const viewSwitch = agent && ownStrip && view === undefined && <Segmented<SessionView> className="session-view-switch" aria-label="View" value={chat ? 'chat' : 'terminal'} onChange={switchView} options={VIEW_OPTIONS} />;
  // The chat's controls are in its view's header, while it shows: not while a view covers it.
  const headChat = chat && cover === undefined ? agent?.sessionId : undefined;
  // Before the paint, so the header never draws without them first.
  useLayoutEffect(() => {
    if (onChat === undefined || headChat === undefined) return;
    onChat({ sessionId: headChat, widthPlace, runs: runs.mode, rail, onRuns: (mode) => setRuns((current) => ({ mode, at: current.at + 1 })) });
    return () => onChat(undefined);
  }, [onChat, headChat, widthPlace, runs.mode, rail]);
  // A split window's panes have strips of their own; the switch ends the one holding the agent's own tab.
  const split = panes !== undefined && panes.panes.length > 1;
  const strip = stripShown(split, Boolean(astray), problem !== undefined, pane, agent !== undefined && !tabShellFocused && !otherFocused, !ownStrip);
  const showsStatus = strip.paneStatus && (content.kind !== 'tabs' || otherFocused);
  const here = agent ? 'in this worktree' : 'in this folder';
  /** A surface's tab: an agent's own dot is its attachment unless a shell split beside it failed; a shell's, its shells'. */
  const stripTabOf = (surface: WindowSurface): StripTab => {
    const closable = panes?.closable(surface) ?? false;
    // Under the Simplified design a tab is named in words: Chat, not the command the agent runs (`wordedTabLabel`).
    const label = simplified ? wordedTabLabel(surface, agent) : surface.label;
    const base = { id: surface.key, label, closable };
    if (surface.kind === 'agent') return { ...base, dot: paneStatuses[surface.agent.sessionId]?.state ?? 'attaching', closeHint: 'Close the tab; the session keeps running' };
    if (surface.kind === 'pr') return { ...base, icon: <GitPullRequest />, title: `${surface.pr.repo}#${surface.pr.number}`, closeHint: 'Close the tab' };
    if (surface.kind === 'web') return { ...base, icon: <Globe />, title: surface.web.url || 'New tab', closeHint: 'Close the tab and forget its cookies' };
    if (surface.kind === 'plan') return { ...base, icon: <ClipboardList />, title: `${surface.agent.name}'s plans`, closeHint: 'Close the tab; its plans stay in its history' };
    if (surface.kind === 'todo') return { ...base, icon: <SquareCheckBig />, title: `${surface.agent.name}'s to-do list`, closeHint: 'Close the tab; the list stays on the board' };
    if (surface.kind === 'review') return { ...base, icon: <FileCheck />, title: `${surface.agent.name}'s review rounds`, closeHint: 'Close the tab; the rounds stay in its Review tab' };
    if (surface.kind === 'review-page') return { ...base, icon: <FileCheck />, title: `${surface.agent.name}'s review of ${surface.page.repo}#${surface.page.number}`, closeHint: 'Close the tab; the review stays with its agent' };
    if (surface.kind === 'doc') return { ...base, icon: <FileText />, title: surface.doc.path, closeHint: 'Close the tab; the doc stays in its sidebar' };
    if (surface.kind === 'document') return { ...base, icon: <FileText />, title: surface.document.path, closeHint: 'Close the tab; the document stays on its agent' };
    if (surface.kind === 'simulator') return simulatorStripTab(surface.key, surface.label, surface.device, surface.away);
    if (surface.kind === 'gate') return { ...base, dot: gateDot(gateRuns.get(surface.gate.sessionId)), title: `${surface.agent.name}'s merge gate`, closeHint: 'Close the tab; the gate keeps its last run' };
    if (surface.kind === 'tile') return { ...base, dot: worstState(windowShells({ kind: 'shell', shell: surface.shell }, [surface.shell]).map((each) => each.state)) ?? 'idle', closeHint: 'Close the tab; its shells keep running' };
    const dots = panes?.dots.get(surface.key);
    const dot = agent && surface.key === OWN_SURFACE ? (dots === 'failed' ? 'failed' : single.state) : (dots ?? 'idle');
    return { ...base, dot, closeHint: 'Close the tab, ending its shells' };
  };
  // The pop-up's row keeps every tab while the only pane beside the chat's is a simulator's, so neither draws a strip.
  const inRow = panes !== undefined && !ownStrip && rowCarriesPanes(panes.panes.map((pane) => pane.surfaces.map((surface) => surface.kind)));
  const stripless = panes?.panes.length === 1 || inRow;
  usePaneRow(onRow, panes, here, panes === undefined ? [] : rowPaneTabs(panes.panes.map((pane) => pane.surfaces.filter((surface) => surface.key !== OWN_SURFACE).map(stripTabOf)), stripless));
  const renderSurface = (surface: WindowSurface, visible: boolean) =>
    panes === undefined ? null : (
      <SurfaceView
        surface={surface}
        panes={panes}
        visible={visible}
        shown={shown}
        autoFocus={autoFocus}
        onPaneStatus={onPaneStatus}
        onProblem={setProblem}
        agentPane={surface.key === OWN_SURFACE && agent ? { sessionId: agent.sessionId, label: simplified ? 'Chat' : HARNESS_COMMANDS[agent.harness], content: sessionView } : undefined}
        dragFrom={dragFrom}
        ownAgent={agent?.sessionId}
      />
    );

  return (
    <WebLinkContext.Provider value={panes?.openWeb}>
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
        <div ref={coverRef} className="session-window-cover" data-testid="session-window-cover" tabIndex={-1}>
          {cover}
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
              <span className="session-window-pane">
                <span className="session-window-pane-dot" data-state={pane.state} aria-hidden />
                shell
              </span>
            )}
            {astray && (
              <Tag tone="warning" className="session-window-astray" data-testid="session-window-astray">
                {astray}
              </Tag>
            )}
            <span className="session-window-status" data-testid="session-window-status" data-error={pane.state === 'exited' || problem !== undefined}>
              {/* A tab window has no session of its own to tell of: only another's shown in it, and what went wrong. */}
              {showsStatus ? statusText(pane, tabShellFocused || otherFocused ? undefined : agent) : null}
              {problem && `${showsStatus ? ' · ' : ''}${problem}`}
            </span>
            {!split && ownStrip && viewSwitch}
          </div>
        )}
        {notice}
        {agent && !(simplified && chat && paneAsksFirst(agent, deferredIds)) && <BlockedBanner agent={agent} chat={chat} chatTheme={chatTheme} promptSeen={promptSeen} onShowTerminal={onShowTerminal} />}
        {agent && canRestart(agent) && (
          <div className="agent-exit-banner" data-chat-theme={chat ? chatTheme : undefined} role="status" data-testid="agent-exit-banner">
            {exitText(agent)}
            <RestartAgent agent={agent} />
          </div>
        )}
        {agent?.cleanedUp !== undefined && (
          <div className="agent-exit-banner" data-chat-theme={chat ? chatTheme : undefined} role="status" data-testid="agent-cleaned-up-banner">
            Done. Its pull request merged, so its worktree was cleaned up. Its branch is kept.
          </div>
        )}
        <div className="session-panes">
          {panes ? (
            <WindowPanes panes={panes} stripTab={stripTabOf} renderSurface={renderSurface} here={here} panelId={tabPanel} inlineStrip={stripless} trailingOf={(pane) => (ownStrip && pane.surfaces.some((surface) => surface.key === OWN_SURFACE) ? viewSwitch : undefined)} />
          ) : content.kind === 'session' ? (
            sessionView
          ) : content.kind === 'tabs' ? null : (
            <p className="session-window-pending">Loading panes…</p>
          )}
        </div>
        {agent && chat && simplified && <PaneDecisions key={agent.sessionId} agent={agent} onReadPlan={panes && (() => panes.open(planSurfaceOf(agent.sessionId)))} onShowTerminal={onShowTerminal} chatTheme={chatTheme} />}
        {/* A steps card it waits on: its questions or its to-do, above the composer (or the terminal's foot); under the
            Simplified pane, after any decision it shows. */}
        {agent && agent.stepsWait !== null && showsStepsStrip(agent, { simplified, chat }, deferredIds) && (
          <div className="steps-strip" data-testid="steps-strip">
            <StepsWaitBody key={stepsWaitKey(agent.stepsWait)} wait={agent.stepsWait} agents={[agent]} open />
          </div>
        )}
        {agent && chat && <Composer agent={agent} chatTheme={chatTheme} look={simplified && rail ? undefined : look} acrossPanes={split} />}
      </div>
      </div>
      {panes?.closing && <CloseTabDialog surface={panes.closing} onAnswer={panes.confirmClose} />}
    </div>
    </WebLinkContext.Provider>
  );
}

/** A body's shell tabs and what they do, for a pop-up's row to draw beside its agents' tabs. */
export interface PaneRow {
  /** Its tabs other than the agent's own: its shells, then whatever else it opened (a plan, a pull request). */
  tabs: readonly StripTab[];
  /** The one of them on, if one covers the agent's own pane. */
  active: string | undefined;
  /** What each of its panes shows, by key, the one with the focus first; undefined with one pane. */
  showing: readonly string[] | undefined;
  select(key: string): void;
  close(key: string): void;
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
const NO_ADDS: TabAdds = { here: '', onNewShell: () => {}, onNewShellAt: () => {}, onRunScript: () => {}, scripts: () => Promise.reject(new Error('no panes')), sessions: [], named: false, shells: false, onSplit: () => {} };

/**
 * Tells `onRow` of the body's tabs as they change: only when what they say does, so the pop-up redraws once per change
 * and not on every frame of the body.
 */
function usePaneRow(onRow: ((row: PaneRow) => void) | undefined, panes: WindowPanesControl | undefined, here: string, tabs: readonly StripTab[]): void {
  // The one with the focus. With a phone beside the chat both show, and the chat, focused, is none of these tabs: none
  // is on then, not the phone. With one pane the tab focused is the one showing.
  const active = tabs.find((tab) => tab.id === panes?.focusedPane.active.key)?.id;
  const focusedPane = panes?.focusedPane;
  const showing =
    panes === undefined || focusedPane === undefined || panes.panes.length === 1
      ? undefined
      : [focusedPane, ...panes.panes.filter((pane) => pane.id !== focusedPane.id)].map((pane) => pane.active.key);
  const latest = useRef({ panes, tabs, onRow, here });
  latest.current = { panes, tabs, onRow, here };
  const said = JSON.stringify([active, showing, tabs.map((tab) => [tab.id, tab.label, tab.dot, tab.closable, tab.title, tab.live, tab.away])]);
  useEffect(() => {
    const { onRow: tell, tabs: drawn } = latest.current;
    if (tell === undefined) return;
    tell({
      tabs: drawn,
      active,
      showing,
      select: (key) => latest.current.panes?.select(key),
      close: (key) => latest.current.panes?.close(key),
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
        if (event.repeat) return windowPaneKey(event) !== undefined;
        return now.paneKey(now.focusedPane.id, event);
      },
    });
    // `said` is what the row shows; the handlers read the latest panes when they run.
  }, [said]);
}

/**
 * Keeps the keyboard in the window as a view covers the terminal's column and leaves it: hidden, the column lets the
 * focus go, so it goes to the view, and back to the terminal (or the composer) as the view goes.
 */
function useCoverFocus(covered: boolean, coverRef: RefObject<HTMLElement | null>, mainRef: RefObject<HTMLElement | null>): void {
  const was = useRef(covered);
  useLayoutEffect(() => {
    if (was.current === covered) return;
    was.current = covered;
    if (covered) coverRef.current?.focus({ preventScroll: true });
    else mainRef.current?.querySelector<HTMLElement>('.xterm-helper-textarea, textarea')?.focus({ preventScroll: true });
  }, [covered, coverRef, mainRef]);
}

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
    <div className="agent-exit-banner" data-chat-theme={chat ? chatTheme : undefined} role="status" data-testid="agent-blocked-banner">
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
  agentPane,
  dragFrom,
  ownAgent,
}: {
  surface: WindowSurface;
  panes: WindowPanesControl;
  visible: boolean;
  /** Whether the window shows its body at all. */
  shown: boolean;
  autoFocus: boolean;
  onPaneStatus(sessionId: string, status: PaneStatus): void;
  onProblem(problem: string): void;
  agentPane?: { sessionId: string; label: string; content: ReactNode };
  dragFrom: ShellOwner | undefined;
  /** The agent whose window it is, by its session id, if it is one's. */
  ownAgent: string | undefined;
}) {
  const keyboard = visible && panes.focusedPane.active.key === surface.key;
  const focused = panes.focusIn(surface) ?? '';
  // Showing another agent's session is seeing its ask, as its own window would be.
  useSeenWhileShown(surface.kind === 'agent' ? surface.agent.sessionId : undefined, shown && visible);
  const resize = (shellId: string) => (splitId: string, ratio: number) =>
    window.agentBoard.shells.resizeSplit(shellId, splitId, ratio).then(
      (resized) => panes.apply(resized),
      (error: unknown) => onProblem(`could not resize: ${errorMessage(error)}`),
    );
  if (surface.kind === 'agent') {
    const { agent } = surface;
    return (
      <TerminalPane
        key={`${agent.createdAt}/${agent.shellSessionId}`}
        sessionId={agent.shellSessionId ?? agent.sessionId}
        onStatus={(status) => onPaneStatus(agent.sessionId, status)}
        startedAt={agent.createdAt}
        focused={keyboard}
        autoFocus={autoFocus}
        harness={agent.shellSessionId ? agent.shellHarness : agent.harness}
      />
    );
  }
  if (surface.kind === 'pr') return <PullRequestTab pr={surface.pr} visible={shown && visible} />;
  if (surface.kind === 'todo') return <TodoTab agent={surface.agent} />;
  if (surface.kind === 'review') return <ReviewTab implementer={surface.agent} />;
  if (surface.kind === 'review-page') {
    const { page, agent } = surface;
    const failed = (what: string) => (error: unknown) => onProblem(`could not ${what}: ${errorMessage(error)}`);
    const openLink = (url: string) => void window.agentBoard.trackers.openLink(url).catch(failed('open the link'));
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
          openPullRequest: (pr) => {
            const own = pullRequestSurfaceOf(pr);
            if (own === undefined) openLink(pr.url);
            else panes.open(own);
          },
          openSurface: (other) => panes.open(other),
          openWeb: (url) => panes.openWeb(url),
          revealFile: (path) => void window.agentBoard.sessions.revealFile(path).catch(failed('show the file')),
          copyFolder: (path) => void navigator.clipboard.writeText(path).catch(failed('copy')),
          revealFolder: (path) => void window.agentBoard.sessions.revealFolder(path).catch(failed('reveal the folder')),
        }}
      />
    );
  }
  if (surface.kind === 'gate') return <GateTab sessionId={surface.gate.sessionId} agent={surface.agent} visible={shown && visible} />;
  if (surface.kind === 'doc') {
    const paneId = panes.panes.find((pane) => pane.surfaces.includes(surface))?.id;
    return (
      <DocTab
        doc={surface.doc}
        agent={surface.agent}
        visible={shown && visible}
        onFocus={() => paneId !== undefined && panes.focusPane(paneId)}
        onPaneKey={(key) => paneId !== undefined && panes.paneKey(paneId, key)}
      />
    );
  }
  if (surface.kind === 'plan') {
    const paneId = panes.panes.find((pane) => pane.surfaces.includes(surface))?.id;
    return (
      <PlanTab
        agent={surface.agent}
        visible={shown && visible}
        onFocus={() => paneId !== undefined && panes.focusPane(paneId)}
        onPaneKey={(key) => paneId !== undefined && panes.paneKey(paneId, key)}
      />
    );
  }
  if (surface.kind === 'document') {
    const paneId = panes.panes.find((pane) => pane.surfaces.includes(surface))?.id;
    return (
      <DocumentTab
        agent={surface.agent}
        document={surface.document}
        visible={shown && visible}
        onFocus={() => paneId !== undefined && panes.focusPane(paneId)}
        onPaneKey={(key) => paneId !== undefined && panes.paneKey(paneId, key)}
      />
    );
  }
  if (surface.kind === 'web') {
    const paneId = panes.panes.find((pane) => pane.surfaces.includes(surface))?.id;
    return (
      <WebTab
        web={surface.web}
        visible={shown && visible}
        servers={panes.localServers}
        keyboard={keyboard}
        autoFocus={autoFocus}
        onNavigate={(url) => panes.navigated({ ...surface.web, url })}
        onFocus={() => paneId !== undefined && panes.focusPane(paneId)}
        onPaneKey={(key) => paneId !== undefined && panes.paneKey(paneId, key)}
      />
    );
  }
  if (surface.kind === 'simulator') {
    return (
      <SimulatorTab
        udid={surface.simulator.udid}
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
    return <ShellPanes shell={surface.shell} focused={focused} onFocus={panes.focus} onStatus={onPaneStatus} autoFocus={autoFocus} active={keyboard} onResize={resize(surface.shell.id)} />;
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

function statusText({ state, ended, problem }: PaneStatus, agent: Agent | undefined): string {
  switch (state) {
    case 'attaching':
      return 'attaching…';
    case 'attached':
      if (agent?.shellSessionId != null) return endedShellLabel(agent);
      return agent ? STATE_LABELS[agent.state] : 'running';
    case 'exited':
      // An agent's own state says how it went: a stop and a clean exit are both just ended.
      if (agent?.state === 'hibernated') return 'paused';
      if (agent?.state === 'done') return 'ended';
      if (agent?.state === 'stopped-by-restart' || ended?.stoppedByRestart) return 'stopped by a restart';
      return `exited${ended?.exitCode == null ? '' : ` (${ended.exitCode})`}`;
    case 'detached':
      return 'lost connection to the daemon';
    case 'unavailable':
      return `could not open the session: ${problem}`;
  }
}
