import { createContext, useContext, useRef, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import { Columns2, FileCheck, GitPullRequest, MessageSquare, Plus, SquareTerminal, UnfoldHorizontal } from 'lucide-react';
import type { PaneRow } from '../../session/SessionBody';
import { useSessionView, type SessionView } from '../../session/session-view';
import { endDrag, startDrag, type TabDrag } from '../../session/shell-moves';
import { NewTabMenu, NewTabTooltip, NOTHING_TO_ADD } from '../../session/NewTabMenu';
import { SplitMenu } from '../../session/split-menu';
import { AgentStatus, IssueChip, WindowHead } from '../../session/WindowHead';
import { IconButton, Segmented, type SegmentedOption } from '../../ui';
import { whiteboardOfTab, type PopUpView } from '../agent-popup';
import { setPopupFill, usePopupFill } from '../popup-fill';
import { POPUP_CAP } from '../popup-size';
import type { BesideChoice } from '../menu-model';
import type { AgentViewTile } from './AgentView';
import type { WhiteboardAdds } from '../../whiteboard/whiteboards';

const CHAT: SegmentedOption<SessionView> = { id: 'chat', label: 'Chat', icon: <MessageSquare /> };
const TERMINAL: SegmentedOption<SessionView> = { id: 'terminal', label: 'Terminal', icon: <SquareTerminal /> };

/** The header switch's views, the chat first. */
export const SWITCH_VIEWS: SegmentedOption<SessionView>[] = [CHAT, TERMINAL];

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
 * next time it opens. Dimmed while a view or a shell tab is on, which it doesn't change.
 * While the agent shown has a review page it has Review and PR too, the page's tab and its pull request's. `nonePressed`
 * leaves every button up: the panes of a split body show nothing it can name. `leave` brings the agent's own tab forward,
 * for a click on Chat or Terminal from its review page or pull request, or with no button pressed. Chat and Terminal drag
 * to an edge of its panes as `dragOf` says, for a side of their own; with the two in two sides (`halved`), each has a tab
 * there, and the switch has neither.
 */
export function PopupViewSwitch({
  viewKey,
  agentOn,
  review,
  nonePressed = false,
  halved = false,
  dragOf,
  leave,
}: {
  viewKey: string;
  agentOn: boolean;
  nonePressed?: boolean;
  review?: SwitchReview | undefined;
  halved?: boolean;
  dragOf?: ((view: SessionView) => TabDrag) | undefined;
  leave(): void;
}) {
  const [view, pick] = useSessionView(viewKey);
  const at = useRef<HTMLSpanElement>(null);
  const applies = agentOn || review?.on !== undefined;
  const onPick = (next: SessionView | 'review' | 'pr') => {
    if (next === 'review' || next === 'pr') return review?.show(next);
    // Its own tab is behind another: picking a view would change nothing on screen.
    const hidden = review?.on !== undefined || nonePressed;
    if (hidden) leave();
    pick(next);
    // Picked here, back from the chat: the terminal, shown on the next frame, takes the keyboard it lost hidden.
    if (next === 'terminal' && (view === 'chat' || hidden)) requestAnimationFrame(() => focusShownTerminal(at.current));
  };
  const views = SWITCH_VIEWS.map((option) => {
    const drag = dragOf?.(option.id);
    return drag === undefined ? option : { ...option, drag: { start: (event: DragEvent) => startDrag(event, drag, option.label), end: (event: DragEvent) => endDrag(event, drag) } };
  });
  const options = [...(halved ? [] : views), ...(review === undefined ? [] : REVIEW)];
  return (
    <span ref={at} className="agent-popup-switch-group">
      {options.length > 0 && (
        <span className="agent-popup-switch" data-testid="agent-popup-switch" data-dimmed={!applies || undefined} data-review={review !== undefined || undefined} title={applies ? 'Every agent in this pop-up' : 'Applies when an agent tab is on'}>
          <Segmented<SessionView | 'review' | 'pr'> aria-label="View of every agent in this pop-up" value={nonePressed ? undefined : (review?.on ?? view)} onChange={onPick} options={options} />
        </span>
      )}
      <FillButton />
    </span>
  );
}

/**
 * Gives the keyboard to a terminal shown in the view around the header `from` is in: an agent's before a shell's, whose
 * pane may come first, and of several the first.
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

/**
 * The header's split button: pressed while split, ending it; else a session window's split menu, a new shell or
 * another agent beside the one shown, or nothing where there is neither. An expanded tile (`inTile`) has no new shell beside.
 */
export function SplitButton({ split, paneRow, inTile, beside, onEnd }: { split: boolean; paneRow: Pick<PaneRow, 'adds' | 'split'> | undefined; inTile: boolean; beside: readonly BesideChoice[]; onEnd(): void }) {
  if (split)
    return <IconButton className="agent-popup-split" data-testid="agent-popup-split" icon={<Columns2 />} size="sm" aria-label="End the split" aria-pressed tooltip="End the split, back to one agent" onClick={onEnd} />;
  const newShell = !inTile && paneRow?.adds().shell !== undefined ? paneRow.split : undefined;
  return (
    <SplitMenu newShell={newShell} sessions={beside.map(({ id, label, onSelect }) => ({ key: id, label, open: onSelect }))}>
      <IconButton className="agent-popup-split" data-testid="agent-popup-split" icon={<Columns2 />} size="sm" aria-label="Split" aria-pressed={false} tooltip="Split: a new shell or another session beside this one" />
    </SplitMenu>
  );
}

/**
 * A pop-up's +: the new tab menu for the agent's pane, with the views, a huddle's whiteboards and the agents to open
 * beside the one shown. Nothing while it has neither a pane nor a view to offer.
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
  // Its whiteboards are in the row already.
  const offered = views.filter((view) => whiteboardOfTab(view.key) === undefined);
  if (paneRow === undefined && offered.length === 0 && whiteboards === undefined && beside.length === 0) return null;
  const offers = () => ({
    ...(paneRow?.adds() ?? NOTHING_TO_ADD),
    views: offered.map(({ key, label }) => ({ key, label, isOpen: open.includes(key), open: () => onSelect(key) })),
    whiteboards,
    beside: beside.map(({ id, label, onSelect: show }) => ({ key: id, label, open: show })),
  });
  return (
    <NewTabMenu align="end" offers={offers}>
      <IconButton className="agent-popup-plus" data-testid="agent-popup-plus" icon={<Plus />} size="xs" variant="ghost" aria-label="New tab" tooltip={<NewTabTooltip />} />
    </NewTabMenu>
  );
}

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
