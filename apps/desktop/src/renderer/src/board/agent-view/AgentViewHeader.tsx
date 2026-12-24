import { createContext, useContext, useRef, type MouseEvent, type ReactNode } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import { Columns2, FileCheck, GitCommitVertical, GitPullRequest, MessageSquare, Plus, SquareTerminal, UnfoldHorizontal } from 'lucide-react';
import { keyText } from '../../keys/registry';
import type { PaneRow } from '../../session/SessionBody';
import { useSessionView, type SessionView } from '../../session/session-view';
import { backToTerminal } from '../../session/terminal-toggle';
import { useAddEntries, type TabAdds } from '../../session/TabStrip';
import { useSimplified } from '../../design';
import { AgentStatus, IssueChip, WindowHead } from '../../session/WindowHead';
import { IconButton, Kbd, Menu, Segmented, type MenuEntry, type SegmentedOption } from '../../ui';
import { whiteboardOfTab, type PopUpView } from '../agent-popup';
import { setPopupFill, usePopupFill } from '../popup-fill';
import { POPUP_CAP } from '../popup-size';
import type { PopupSplit } from '../popup-split';
import type { BesideChoice } from '../menu-model';
import type { AgentViewTile } from './AgentView';
import type { WhiteboardAdds } from '../../whiteboard/whiteboards';
import { viewIcon } from './view-icon';

const CHAT: SegmentedOption<SessionView> = { id: 'chat', label: 'Chat', icon: <MessageSquare /> };
const TIMELINE: SegmentedOption<SessionView> = { id: 'timeline', label: 'Timeline', icon: <GitCommitVertical /> };
const TERMINAL: SegmentedOption<SessionView> = { id: 'terminal', label: 'Terminal', icon: <SquareTerminal /> };

/** The header switch's views, the chat first: the Simplified design has the Timeline, the chat drawn as its rail, too. */
export function switchViews(simplified: boolean): SegmentedOption<SessionView>[] {
  return simplified ? [CHAT, TIMELINE, TERMINAL] : [CHAT, TERMINAL];
}

const REVIEW: SegmentedOption<'review' | 'pr'>[] = [
  { id: 'review', label: 'Review', icon: <FileCheck /> },
  { id: 'pr', label: 'PR', icon: <GitPullRequest /> },
];

/** The review page of the agent shown, as the header's switch reaches it: which of it and its pull request is on, if either. */
export interface SwitchReview {
  on: 'review' | 'pr' | undefined;
  show(part: 'review' | 'pr'): void;
}

/**
 * The header's one Chat | Terminal switch, for every agent in the pop-up (a shell ignores it), kept for the pop-up the
 * next time it opens, `opensOn` until one is picked. Dimmed while a view or a shell tab is on, which it doesn't change.
 * While the agent shown has a review page it has Review and PR too, the page's tab and its pull request's. `nonePressed`
 * leaves every button up: the panes of a split body show nothing it can name. `leave` brings the agent's own tab forward,
 * for a click on Chat or Terminal from its review page or pull request, or with no button pressed.
 */
export function PopupViewSwitch({ viewKey, agentOn, opensOn = 'terminal', review, nonePressed = false, leave }: { viewKey: string; agentOn: boolean; nonePressed?: boolean; opensOn?: SessionView; review?: SwitchReview | undefined; leave(): void }) {
  const [view, pick] = useSessionView(viewKey, opensOn);
  const simplified = useSimplified();
  const at = useRef<HTMLSpanElement>(null);
  const kept = simplified || view !== 'timeline' ? view : 'chat';
  const applies = agentOn || review?.on !== undefined;
  const onPick = (next: SessionView | 'review' | 'pr') => {
    if (next === 'review' || next === 'pr') return review?.show(next);
    // Its own tab is behind another: picking a view would change nothing on screen.
    const hidden = review?.on !== undefined || nonePressed;
    if (hidden) leave();
    pick(next);
    // Picked here, back from the chat: the terminal, shown on the next frame, takes the keyboard it lost hidden.
    if (backToTerminal(view, next) || (next === 'terminal' && hidden)) requestAnimationFrame(() => focusShownTerminal(at.current));
  };
  return (
    <span ref={at} className="agent-popup-switch-group">
      <span className="agent-popup-switch" data-testid="agent-popup-switch" data-dimmed={!applies || undefined} data-review={review !== undefined || undefined} title={applies ? 'Every agent in this pop-up' : 'Applies when an agent tab is on'}>
        <Segmented<SessionView | 'review' | 'pr'> aria-label="View of every agent in this pop-up" value={nonePressed ? undefined : (review?.on ?? kept)} onChange={onPick} options={review === undefined ? switchViews(simplified) : [...switchViews(simplified), ...REVIEW]} />
      </span>
      <FillButton />
    </span>
  );
}

/**
 * Gives the keyboard to a terminal shown in the view around the header `from` is in: an agent's before a shell's, whose
 * pane may come first, and of two the first, the left one of a split.
 */
export function focusShownTerminal(from: Element | null): void {
  const view = from?.closest('.session-window-head')?.parentElement;
  const terminals = view?.querySelectorAll<HTMLElement>('.session-window-main .xterm-helper-textarea') ?? [];
  const shown = [...terminals].filter((terminal) => terminal.closest('[hidden]') === null);
  (shown.find((terminal) => terminal.closest('.session-terminal-view') !== null) ?? shown[0])?.focus({ preventScroll: true });
}

/** Whether the board is wide enough for the cap to bite, and so for the fill button to show. */
export const PopupWideContext = createContext(false);

/**
 * The header's fill button, beside the Chat | Terminal switch, on a wide screen only: pressed, every pop-up fills the
 * board; not, it stops at the cap's width. It flips the Settings option, so the next pop-up opens the same way.
 */
function FillButton() {
  const wide = useContext(PopupWideContext);
  const fill = usePopupFill();
  if (!wide) return null;
  return (
    <IconButton
      className="agent-popup-fill"
      data-testid="agent-popup-fill"
      icon={<UnfoldHorizontal />}
      size="sm"
      aria-label="Fill the screen"
      aria-pressed={fill}
      tooltip={fill ? `Back to ${POPUP_CAP} px wide` : 'Fill the screen'}
      onClick={() => setPopupFill(!fill)}
    />
  );
}

/** Open beside…, as a menu's row: each agent it can open beside the one shown. */
const besideMenu = (beside: readonly BesideChoice[]): MenuEntry => ({ label: 'Open beside…', icon: <Columns2 />, detail: 'split', entries: beside.map(({ label, onSelect }) => ({ label, onSelect })) });

/**
 * The header's split button: pressed while split, ending it; else the agents to open beside the one shown, or nothing
 * where there are none.
 */
export function SplitButton({ split, beside, onEnd }: { split: PopupSplit | undefined; beside: readonly BesideChoice[]; onEnd(): void }) {
  if (split !== undefined)
    return <IconButton className="agent-popup-split" data-testid="agent-popup-split" icon={<Columns2 />} size="sm" aria-label="End the split" aria-pressed tooltip="End the split, back to one agent" onClick={onEnd} />;
  if (beside.length === 0) return null;
  return (
    <Menu align="end" entries={[{ heading: 'Open beside' }, ...beside.map(({ label, onSelect }) => ({ label, onSelect }))]}>
      <IconButton className="agent-popup-split" data-testid="agent-popup-split" icon={<Columns2 />} size="sm" aria-label="Open beside…" aria-pressed={false} tooltip="Split: another agent beside this one" />
    </Menu>
  );
}

/**
 * A pop-up's + (its tooltip says ⌘T): what Today's strip's + offered for the agent's pane (shells here or at a
 * folder, web pages, scripts, other sessions, pull requests, the to-do list), then the views, then a huddle's whiteboards, then Open beside….
 * Nothing while it has neither a pane nor a view to offer.
 */
export function PopupPlus({
  paneRow,
  views,
  open,
  whiteboards,
  beside,
  onSelect,
}: {
  paneRow: PaneRow | undefined;
  views: readonly PopUpView[];
  open: readonly string[];
  whiteboards?: WhiteboardAdds | undefined;
  /** The agents it can open beside the one shown; none while split. */
  beside: readonly BesideChoice[];
  onSelect(key: string): void;
}) {
  const pane = useAddEntries(paneRow?.adds() ?? NOTHING_TO_ADD, { split: false });
  // Its whiteboards are in the row already.
  const offered = views.filter((view) => whiteboardOfTab(view.key) === undefined);
  const viewRows: MenuEntry[] = [
    ...(offered.length === 0 ? [] : [{ heading: 'Views' }]),
    ...offered.map((view) => ({ label: view.label, icon: viewIcon(view.key), hint: open.includes(view.key) ? 'open' : undefined, onSelect: () => onSelect(view.key) })),
    ...(whiteboards === undefined ? [] : [...(offered.length > 0 ? ['separator' as const] : []), ...whiteboards.entries]),
  ];
  const before: MenuEntry[] = [...(paneRow === undefined ? [] : [{ heading: 'New tab' }, ...pane.entries, ...(viewRows.length > 0 ? ['separator' as const] : [])]), ...viewRows];
  const entries: MenuEntry[] = [...before, ...(beside.length === 0 ? [] : [...(before.length > 0 ? ['separator' as const] : []), besideMenu(beside)])];
  if (entries.length === 0) return null;
  return (
    <Menu
      align="end"
      entries={entries}
      open={pane.menuOpen}
      onOpenChange={pane.onOpenChange}
      // This comes a moment after the menu has gone: what was picked may be open by then, with the keys its own.
      onCloseFocus={(event) => document.activeElement !== document.body && event.preventDefault()}
    >
      <IconButton
        className="agent-popup-plus"
        data-testid="agent-popup-plus"
        icon={<Plus />}
        size="xs"
        variant="ghost"
        aria-label="New tab"
        tooltip={
          <>
            New tab: a shell, a page, a view, or one beside<Kbd>{keyText('window.newTab')}</Kbd>
          </>
        }
      />
    </Menu>
  );
}

/** A + before the body has drawn its panes: no shells to offer yet. */
const NOTHING_TO_ADD: TabAdds = { here: '', onNewShell: () => {}, onNewShellAt: () => {}, onRunScript: () => {}, scripts: () => Promise.resolve({ runner: 'npm', scripts: [] }), sessions: [], named: false, shells: false, onSplit: () => {} };

/**
 * The header: the agent's mark, name and status, a huddle's issue id (`issue`) and its other facts (`facts`) after them,
 * then how it is looked at (`views`), and at the end `children`: the work, a thin rule, then the window's own buttons. `renameAsk` going up opens the agent's name field. In a window of its own (`dragsWindow`), it drags the
 * window, as a window's title bar; in its expanded tile, the board drags the tile by it.
 */
export function AgentViewHeader({
  agent,
  issue,
  facts,
  renameAsk,
  other = false,
  dragsWindow,
  tile,
  frost = false,
  start,
  tabIndex,
  onDoubleClick,
  views,
  children,
}: {
  agent: Agent;
  /** A huddle's issue, as its tile's chip names it; none for a huddle with no issue, or one agent alone. */
  issue?: string | undefined;
  /** A huddle's other facts, after its issue: who builds it, the way back to its chat, its watches. */
  facts?: ReactNode;
  renameAsk: number;
  /**
   * It names another agent than its tile's: a huddle's helper on its tab. Its status is then the helper's own, and the
   * board's rename (F2) is not taken for it, as that renames the tile's chat.
   */
  other?: boolean;
  dragsWindow: boolean;
  tile?: AgentViewTile | undefined;
  /** Its status says when a paused, finished or scheduled agent stopped or wakes ("Scheduled · wakes 09:00"), as a session window's does. */
  frost?: boolean;
  /** Before its mark: a session window's steps through its zone. */
  start?: ReactNode;
  /** Its focus, which ⌘J gives it with the extended keys on. */
  tabIndex?: number | undefined;
  onDoubleClick?(event: MouseEvent): void;
  /** Its Chat | Terminal switch, and the split and + beside it, on the left with what it is. */
  views?: ReactNode;
  children: ReactNode;
}) {
  return (
    <WindowHead
      className={tile === undefined ? 'agent-popup-head' : `agent-popup-head ${tile.headClassName}`}
      dragsWindow={dragsWindow}
      tabIndex={tabIndex}
      onDoubleClick={onDoubleClick}
      lead={start}
      identity={{
        kind: 'session',
        harness: agent.harness,
        agent,
        name: agent.name,
        title: agent.name,
        nodeId: other ? undefined : tile?.nodeId,
        renameAsk,
        status: tile !== undefined && !other ? tile.status : <AgentStatus agent={agent} frost={frost || tile !== undefined} />,
      }}
      facts={
        <>
          {issue !== undefined && <IssueChip id={issue} />}
          {facts}
          {views}
        </>
      }
    >
      {children}
    </WindowHead>
  );
}
