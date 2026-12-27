// The menus of agents, shells and zones, as data: each row's label, icon, shortcut, enabled rule, danger flag and the
// handler it calls, with a stable id. Any menu of one of them (its tile's or tab's ⋯, a right-click, the menu bar) takes
// its rows from here, so a row reads and does the same wherever it shows. Pure, so it is unit-tested.
import {
  AlignStartVertical,
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Brain,
  Check,
  CheckCheck,
  CircleDot,
  Bell,
  BellOff,
  Clock,
  Coins,
  Copy,
  Expand,
  Eye,
  FileCheck,
  FileSearch,
  FileText,
  FolderCheck,
  FolderGit2,
  FolderPlus,
  FoldVertical,
  GitBranch,
  GitPullRequest,
  Hash,
  LayoutGrid,
  Broom,
  Undo2,
  Link2,
  LocateFixed,
  ListPlus,
  ListTodo,
  Maximize2,
  MessageCircleQuestion,
  Network,
  OctagonX,
  Columns2,
  RotateCcw,
  Route,
  Pause,
  MessageSquareText,
  Palette,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plug,
  Plus,
  Rows3,
  Settings2,
  TimerOff,
  UserRound,
  LayoutTemplate,
  ShieldCheck,
  Sparkles,
  Spline,
  Square,
  SquareArrowOutUpRight,
  Trash2,
  UnfoldVertical,
  Unlink,
  X,
  Smartphone,
  Ticket,
  Users,
  LibraryBig,
  SquareKanban,
  SendHorizontal,
  Workflow,
  AppWindow,
} from 'lucide-react';
import { CrewFaces } from '../crews/icons';
import { prefabWords } from '../crews/prefab-flow';
import { currentPrefabs, prefabGroupHeading, prefabGroups } from '../crews/prefab-store';
import {
  AGENT_ROLES,
  ARRANGE_SPACINGS,
  isOrchestratorRole,
  ORCHESTRATOR_ROLE,
  continuesOnCredits,
  ZONE_COLOR_NAMES,
  ZONE_COLORS,
  ZONE_FILL_OPACITY,
  effortsFor,
  ZONE_LAYOUT_CHOICES,
  zoneLayoutChoiceOf,
  ARRANGE_ITEM_KINDS,
  ARRANGE_PLACEMENTS,
  placementsOf,
  type ArrangeItemKind,
  type ArrangePlacement,
  type Agent,
  type Effort,
  type ArrangeSpacing,
  type ExternalSession,
  type GateRun,
  type LibraryPrefab,
  type ReviewRound,
  type Shell,
  type SimulatorDevice,
  type SimulatorsState,
  type Zone,
  type ZoneBinding,
  type NeedsYouShows,
  type ZoneLayoutChoice,
  waitsForYou,
} from '@agent-board/daemon/protocol';
import { WORKING_STATES } from '@agent-board/daemon/human-status';
import { isClosed, SPACING_GAPS } from '@agent-board/daemon/board-layout';
import { startBlocked } from '@agent-board/daemon/review-doc';
import { plural } from '@agent-board/daemon/text-words';
import type { FlowAsk, FlowOrigin } from '../flowboard/flow-links';
import type { MenuAction, MenuHeading, SliderRow, Submenu, SwatchRow } from '../ui/Menu';
import { currentHarnessModels } from '../harness-models';
import { effortHint, EFFORT_LABELS, ROLE_LABELS, roleText } from './AgentSetup';
import { gated } from '../gate/gate-view';
import { runGateShortcut } from '../session/window-keys';
import { keyText } from '../keys/registry';
import type { ClickOpens } from './click-opens';
import { checksLabel } from './tile-footer';
import { folderLabel } from './folders';
import { asleep, restartsInPlace, wakeAct, wakeLabel } from './paused';
import type { Reorder } from './editing/arrange';
import { sessionControls, type ControlId } from '../session/controls';
import type { TileActions } from './tile';
import { bootedFirst } from './items/simulator-tile';

/** A row of a model menu, with the id the menu bar and tests know it by. Headings and separators carry none. */
export type ModelEntry =
  | (MenuAction & { id: string })
  | (Omit<Submenu, 'entries'> & { id: string; entries: ModelEntry[] })
  | (SwatchRow & { id: string })
  | (SliderRow & { id: string })
  | MenuHeading
  | 'separator';

/** The ids of a menu's rows in order, each submenu's rows, and a row's second action with an id, after it as `row/inner`. */
export function menuIds(entries: readonly ModelEntry[]): string[] {
  return entries.flatMap((entry) => {
    if (entry === 'separator' || 'heading' in entry) return [];
    return 'entries' in entry ? [entry.id, ...menuIds(entry.entries).map((id) => `${entry.id}/${id}`)] : [entry.id, ...('aside' in entry && entry.aside?.id !== undefined ? [`${entry.id}/${entry.aside.id}`] : [])];
  });
}

/**
 * An agent's first open row: under the pop-up setting, Open, which pops it up as a click on its tile does (its pop-up
 * holds Expand and Pop out); under the others, the way a click on the tile doesn't.
 */
export function agentOpen({ nodeId, agent, clickOpens, actions }: { nodeId: string; agent: Agent; clickOpens: ClickOpens; actions: Pick<TileActions, 'expand' | 'openAgent' | 'popUp'> }): ModelEntry {
  if (clickOpens === 'popup') return { id: 'open', label: 'Open', icon: <AppWindow />, onSelect: () => actions.popUp(agent) };
  return otherOpen(clickOpens, () => actions.expand(nodeId), () => actions.openAgent(agent));
}

/** The ⋯ menu's way to do, once, what a click on the tile doesn't: expand it in place, or open its window. */
function otherOpen(clickOpens: ClickOpens, expand: () => void, open: () => void): ModelEntry {
  return clickOpens === 'expand'
    ? { id: 'open-window', label: 'Open window', icon: <Maximize2 />, onSelect: open }
    : { id: 'expand', label: 'Expand in place', icon: <Expand />, onSelect: expand };
}

type AgentMenuActions = Pick<
  TileActions,
  | 'expand'
  | 'openAgent'
  | 'popUp'
  | 'popOutAgent'
  | 'setFolded'
  | 'wakeAgent'
  | 'wakeFresh'
  | 'turnClockOff'
  | 'interruptAgent'
  | 'continueOnCredits'
  | 'pauseAgent'
  | 'restartAgent'
  | 'restartWith'
  | 'stopAgent'
  | 'scheduleAgent'
  | 'linkIssue'
  | 'setMuted'
  | 'setEffort'
  | 'setRole'
  | 'openPullRequest'
  | 'openReview'
  | 'startReview'
  | 'openGate'
  | 'saveAsPrefab'
  | 'setPinnedExpanded'
  | 'deleteAgent'
>;

/** What an agent's menu is drawn from: the agent, its gate and reviews, and its tile where the menu can act on it. */
export interface AgentMenuInput {
  nodeId: string;
  agent: Agent;
  clickOpens: ClickOpens;
  /** Its latest gate run, if it has one. */
  gate: GateRun | undefined;
  /** Its review rounds as the implementer, first to last. */
  rounds: readonly ReviewRound[];
  /** For a reviewer, the round it writes. */
  review: ReviewRound | undefined;
  /** What the needs-you inbox lists, so the menu says Needs you of the agents its tile does. */
  shows: NeedsYouShows;
  /** The flow that started it, and what shows that on its flow board; undefined for one started by hand. */
  started?: { origin: FlowOrigin; show(ask: FlowAsk): void } | undefined;
  /** What Board ▸ does to its tile; undefined where it has no tile on the board shown. */
  board?: TileBoardActions | undefined;
  /** The tiles it is linked to, still on the board, which its own tile's menu shows. */
  related?: readonly RelatedTile[] | undefined;
  /** Starts renaming it in place. */
  rename(): void;
  /** Puts the text on the clipboard, saying what it was. */
  copy(text: string, what: string): void;
  actions: AgentMenuActions;
}

/** How an agent's menu differs by where it is drawn: only in how the agent opens from there, and in what makes no sense there. */
export interface AgentMenuShape {
  /** The rows that open it from here, above Rename. */
  opening: readonly ModelEntry[];
  /** Opens it, from a first row such as Go to its question; undefined where it is what is open. */
  open?: (() => void) | undefined;
  /** On its own tile: with Ask Claude, the rows that take a click on the board, and Delete's key. */
  onTile?: boolean;
  /** The ids of the rows this place leaves out. */
  leavesOut?: readonly string[];
}

/** What an agent's menu does to its tile on the board, rather than to the agent. */
export interface TileBoardActions {
  /** Opens Ask Claude about the tile. */
  askClaude(): void;
  /** Brings the tile forward or to the front, or sends it back. */
  restack(how: Reorder): void;
  /** Waits for a click on what to join the tile to; absent where it can't be joined. */
  connect?: () => void;
  /** For a lead tile in a shelved zone: whether it is pinned top-left, and how to free or pin it. */
  leadPin?: { pinned: boolean; toggle(): void };
  /** For a tile placed by hand in a zone with a layout rule: puts it back under the rule. */
  backUnderRule?: () => void;
  /** For an ended agent in a Spine zone: folds its finished ticket into the zone's Done line. */
  moveToDone?: () => void;
  /** Move to board ▸, where the tile can go to another board. */
  moveToBoard?: ModelEntry;
  /** Selects the tile of the session and flies to it. */
  show(sessionId: string): void;
}

/** A tile the agent's is linked to, to show: its implementer or reviewer, or the orchestrator that started it. */
export interface RelatedTile {
  sessionId: string;
  /** Its row's words, as "Show its reviewer" or "Show checkout-fix". */
  label: string;
}

/** The rows of an agent a flow started: which flow, on which version, its item's trail, and the flow board. */
export function startedEntries({ started }: Pick<AgentMenuInput, 'started'>): ModelEntry[] {
  if (started === undefined) return [];
  const { origin, show } = started;
  const { boardId, flowId, itemId, version } = origin;
  return [
    { heading: `Started by ${origin.name}${version === null ? '' : ` v${version}`}` },
    { id: 'flow-trail', label: 'Show its trail', icon: <Route />, onSelect: () => show({ boardId, flowId, itemId }) },
    { id: 'flow-board', label: 'Show it on the flow board ↗', icon: <Workflow />, onSelect: () => show({ boardId, flowId, itemId, whole: true }) },
    'separator',
  ];
}

/** An agent's rows. A reviewer opens the review it is writing; an implementer starts its next round, or opens the last. */
function reviewEntries({ agent, rounds, actions }: AgentMenuInput): ModelEntry[] {
  if (agent.reviewOf !== null) return [{ id: 'open-review', label: 'Open review', icon: <FileCheck />, onSelect: () => actions.openReview(agent.reviewOf!) }];
  const latestRound = rounds.at(-1);
  const notStarted = startBlocked(agent, rounds);
  return [
    ...(latestRound === undefined ? [] : [{ id: 'open-review', label: 'Open review', icon: <FileCheck />, onSelect: () => actions.openReview(agent.sessionId) }]),
    {
      id: 'start-review',
      label: latestRound === undefined ? 'Review its work' : `Start review round ${latestRound.round + 1}`,
      icon: <FileSearch />,
      disabled: notStarted !== undefined,
      hint: notStarted,
      onSelect: () => actions.startReview(agent),
    },
  ];
}

/**
 * Wake for the agent, by what it does (`wakeAct`): Wake for one asleep, done or exited, Wake now for one its clock wakes;
 * none for one at work, or a reviewer whose round ended. Wake in a new conversation, when there is one, goes under it.
 */
function wakeEntries(agent: Agent, actions: Pick<AgentMenuActions, 'wakeAgent' | 'wakeFresh'>): ModelEntry[] {
  const act = wakeAct(agent);
  if (act === undefined) return [];
  const { label, hint } = wakeLabel(act);
  return [{ id: act === 'run-now' ? 'wake-now' : 'wake', label, icon: <Play />, hint, onSelect: () => void actions.wakeAgent(agent) }, ...wakeFreshEntries(agent, actions)];
}

/**
 * Wake in a new conversation, under Wake or Wake now on every frozen agent (paused, stopped by a restart, scheduled, done or exited):
 * once, a new conversation in the same tile, worktree and branch, its clock's setting left as it is. In menus only,
 * never on a tile's face; none for a reviewer whose round ended, which gets no Wake either, nor for one in its round on
 * a clock, which a fresh start would end.
 */
function wakeFreshEntries(agent: Agent, actions: Pick<AgentMenuActions, 'wakeFresh'>): ModelEntry[] {
  if (wakeAct(agent) === undefined || (agent.reviewOf !== null && agent.endedAt === null)) return [];
  return [{ id: 'wake-fresh', label: 'Wake in a new conversation', icon: <Play />, onSelect: () => void actions.wakeFresh(agent) }];
}

/** Its clock's rows: Schedule… while it has none, else Edit its clock… and, while the clock is on, Turn its clock off. */
function clockEntries(agent: Agent, actions: Pick<AgentMenuActions, 'scheduleAgent' | 'turnClockOff'>): ModelEntry[] {
  if (agent.schedule === null) return [{ id: 'schedule', label: 'Schedule…', icon: <Clock />, onSelect: () => actions.scheduleAgent(agent) }];
  return [
    { id: 'schedule', label: 'Edit its clock…', icon: <Clock />, onSelect: () => actions.scheduleAgent(agent) },
    ...(agent.schedule.enabled ? [{ id: 'clock-off', label: 'Turn its clock off', icon: <TimerOff />, hint: 'It keeps the clock; turn it on again from Edit its clock…', onSelect: () => actions.turnClockOff(agent) }] : []),
  ];
}

/** How an open agent splits beside another, in its pop-up or window. */
export interface BesideInput {
  /** The agents it can be split beside, each opening the split with that agent on the right; none where it can't be split. */
  openBeside?: readonly BesideChoice[] | undefined;
  /** Opens this agent beside the one shown, on another agent's tab; undefined where it can't. */
  openBesideThis?: (() => void) | undefined;
  /** Ends the split, on the tab of one side of it; undefined outside a split. */
  closeSide?: (() => void) | undefined;
}

/** An agent Open beside… offers, by name. */
export interface BesideChoice {
  id: string;
  label: string;
  onSelect(): void;
}

/** Pop out: the agent in an OS window of its own. */
export const popOutEntry = ({ agent, actions }: Pick<AgentMenuInput, 'agent' | 'actions'>): ModelEntry => ({
  id: 'pop-out',
  label: 'Pop out',
  icon: <SquareArrowOutUpRight />,
  onSelect: () => actions.popOutAgent(agent),
});

/** Open beside… on an agent that is open, Open beside on another's tab, or Close this side in a split. */
export function besideEntries({ openBeside = [], openBesideThis, closeSide }: BesideInput): ModelEntry[] {
  if (closeSide !== undefined) return [{ id: 'close-side', label: 'Close this side', icon: <Columns2 />, hint: 'ends the split', onSelect: closeSide }];
  if (openBesideThis !== undefined) return [{ id: 'open-beside', label: 'Open beside', icon: <Columns2 />, hint: 'splits the pop-up, this agent on the right', onSelect: openBesideThis }];
  if (openBeside.length === 0) return [];
  return [{ id: 'open-beside', label: 'Open beside…', icon: <Columns2 />, detail: 'split', entries: openBeside.map((each) => ({ id: `beside-${each.id}`, label: each.label, onSelect: each.onSelect })) }];
}

/**
 * Its pull requests as rows, the ones it made and then the ones it pushed to, each with its state and checks, opening
 * it in a PR tab: what the tile's PR chips say, for a menu (the pop-up's ⋯).
 */
export function pullRequestEntries(agent: Agent, actions: Pick<TileActions, 'openPullRequest'>): ModelEntry[] {
  const row = (pr: Agent['pullRequests'][number], pushed: boolean): ModelEntry => ({
    id: `pr-${pr.number}`,
    label: `${pushed ? 'Pushed to pull request' : 'Pull request'} #${pr.number}`,
    icon: <GitPullRequest />,
    hint: `${pr.state}, ${checksLabel(pr)}`,
    onSelect: () => actions.openPullRequest(agent, pr),
  });
  return [...agent.pullRequests.map((pr) => row(pr, false)), ...agent.pushedPullRequests.map((pr) => row(pr, true))];
}

/** Its Run gate row, for an agent with a worktree of its own: disabled while a run is under way. */
function gateEntries(agent: Agent, gate: GateRun | undefined, actions: Pick<AgentMenuActions, 'openGate'>): ModelEntry[] {
  if (!gated(agent)) return [];
  const running = gate?.status === 'running';
  return [
    {
      id: 'run-gate',
      label: 'Run gate',
      icon: <ShieldCheck />,
      shortcut: runGateShortcut(),
      disabled: running,
      hint: running ? 'It is running: its Gate tab shows it' : "Run its zone's gate command in its worktree",
      onSelect: () => actions.openGate(agent, true),
    },
  ];
}

/** Whether a live agent waits on the user, by the rule its tile and the needs-you inbox use. */
const needsYou = ({ agent, shows }: Pick<AgentMenuInput, 'agent' | 'shows'>): boolean => agent.endedAt === null && waitsForYou(agent, shows);

/** The rows of `entries`, at its top level, whose id is `id`. */
const rowsWithId = (entries: readonly ModelEntry[], id: string): ModelEntry[] => entries.filter((entry) => entry !== 'separator' && !('heading' in entry) && entry.id === id);

/**
 * The one step that leads an agent's menu, when it has one: the place to answer its question, Wake while it is paused,
 * or a reviewer's review once its doc is in. Each opens where to act, and does nothing for the user there.
 */
function nextStep(input: AgentMenuInput, open: (() => void) | undefined): ModelEntry[] {
  const { agent, review, actions } = input;
  if (needsYou(input)) return open === undefined ? [] : [{ id: 'go-to-question', label: 'Go to its question', icon: <MessageCircleQuestion />, hint: 'Opens it, to answer there', onSelect: open }];
  const wake = wakeEntries(agent, actions);
  // One its clock wakes has its clock's rows under Wake now, in place of Agent's own.
  if (wakeAct(agent) === 'run-now') return [...wake, ...clockEntries(agent, actions)];
  if (wake.length > 0) return wake;
  if (agent.reviewOf !== null && review?.status === 'ready')
    return [{ id: 'open-review', label: 'Open review', icon: <FileCheck />, hint: 'Its doc is in', onSelect: () => actions.openReview(agent.reviewOf!) }];
  return [];
}

/**
 * Run ▸: what gets it going, then what stops it, mildest first (Stop this turn, Pause, Restart), and, kept apart,
 * End session.
 */
function runEntries({ agent, gate, actions }: AgentMenuInput): ModelEntry[] {
  const controls = sessionControls({ agent, live: true });
  const control = (id: ControlId) => controls.find((each) => each.id === id);
  const interrupt = control('interrupt');
  const pause = control('pause');
  const stop = control('stop');
  return [
    ...gateEntries(agent, gate, actions),
    ...(continuesOnCredits(agent) ? [{ id: 'continue-on-credits', label: 'Continue on credits', icon: <Coins />, onSelect: () => void actions.continueOnCredits(agent.sessionId) }] : []),
    'separator',
    ...(agent.endedAt === null && interrupt !== undefined
      ? [{ id: 'interrupt', label: interrupt.label, icon: <Square />, disabled: !interrupt.enabled, hint: interrupt.hint, onSelect: () => actions.interruptAgent(agent.sessionId) }]
      : []),
    ...(pause === undefined ? [] : [{ id: 'pause', label: 'Pause', icon: <Pause />, disabled: !pause.enabled, hint: pause.hint, onSelect: () => void actions.pauseAgent(agent.sessionId) }]),
    ...restartEntries(agent, actions),
    'separator',
    ...(stop?.enabled === true ? [{ id: 'stop', label: stop.label, icon: <OctagonX />, hint: stop.hint, onSelect: () => actions.stopAgent(agent.sessionId) }] : []),
  ];
}

/**
 * Restart, for an agent that restarts in place, with Restart with… as the row's second action. One that has ended has
 * nothing running to restart as it is (Wake starts it), so it has Restart with… alone.
 */
function restartEntries(agent: Agent, actions: Pick<AgentMenuActions, 'restartAgent' | 'restartWith'>): ModelEntry[] {
  if (!restartsInPlace(agent)) return [];
  const restartWith = { id: 'restart-with', label: 'Restart with…', icon: <Settings2 />, onSelect: () => actions.restartWith(agent) };
  if (agent.endedAt !== null) return [{ ...restartWith, hint: 'Env vars it starts with; carries on its conversation' }];
  return [
    {
      id: 'restart',
      label: 'Restart',
      icon: <RotateCcw />,
      hint: 'Stops it and starts it again in its conversation',
      aside: { ...restartWith, shown: true },
      onSelect: () => actions.restartAgent(agent.sessionId),
    },
  ];
}

/** Its own first pull request, to open. */
function openPrEntry({ agent, actions }: AgentMenuInput): ModelEntry[] {
  const [pr] = agent.pullRequests;
  return pr === undefined ? [] : [{ id: 'open-pr', label: `Open pull request #${pr.number}`, icon: <GitPullRequest />, hint: pr.title, onSelect: () => actions.openPullRequest(agent, pr) }];
}

/** Keep open, or Unpin: pinned, it stays open where it is, at its size. A closed agent has none to pin. */
function pinExpandedEntry(agent: Agent, actions: AgentMenuActions): ModelEntry[] {
  if (agent.pinnedExpanded) {
    return [{ id: 'pin-expanded', label: 'Unpin', icon: <PinOff />, hint: 'Then it can be collapsed, moved and resized', onSelect: () => actions.setPinnedExpanded(agent.sessionId, false) }];
  }
  if (isClosed(agent)) return [];
  return [{ id: 'pin-expanded', label: 'Keep open', icon: <Pin />, hint: 'It stays open where it is, at its size', onSelect: () => actions.setPinnedExpanded(agent.sessionId, true) }];
}

/**
 * Board ▸'s Arrange: the tile's z-order (its keys still work), Align, which takes two or more, and its place on the
 * board. Keep open and Connect to… are its tile's alone: an open agent covers what they act on.
 */
function arrangeEntries({ nodeId, agent, actions }: AgentMenuInput, board: TileBoardActions, onTile: boolean): ModelEntry[] {
  const place: ModelEntry[] = [
    ...(onTile ? pinExpandedEntry(agent, actions) : []),
    ...(isClosed(agent) ? [{ id: 'fold', label: 'Fold', icon: <FoldVertical />, onSelect: () => actions.setFolded(nodeId, true) }] : []),
    ...(board.leadPin === undefined
      ? []
      : [
          board.leadPin.pinned
            ? { id: 'lead-pin', label: 'Free from top-left', icon: <PinOff />, hint: 'It goes on the shelves as a stack of its own', onSelect: board.leadPin.toggle }
            : { id: 'lead-pin', label: 'Pin top-left', icon: <Pin />, hint: "Back in the zone's head row, above the shelves", onSelect: board.leadPin.toggle },
        ]),
    ...(board.backUnderRule === undefined ? [] : [{ id: 'follow-rule', label: 'Put back in place', icon: <Rows3 />, hint: "The zone's rule lays it out again", onSelect: board.backUnderRule }]),
    ...(board.moveToDone === undefined ? [] : [{ id: 'move-to-done', label: 'Move to Done', icon: <CheckCheck />, hint: "Folds its finished ticket into the zone's Done line", onSelect: board.moveToDone }]),
    ...(!onTile || board.connect === undefined ? [] : [{ id: 'connect', label: 'Connect to…', icon: <Spline />, hint: 'Then click what to join it to', onSelect: board.connect }]),
    ...(board.moveToBoard === undefined ? [] : [board.moveToBoard]),
  ];
  return [
    { id: 'front', label: 'Bring to front', icon: <ArrowUpToLine />, shortcut: keyText('edit.front'), onSelect: () => board.restack('front') },
    { id: 'forward', label: 'Bring forward', icon: <ArrowUp />, onSelect: () => board.restack('forward') },
    { id: 'backward', label: 'Send backward', icon: <ArrowDown />, onSelect: () => board.restack('backward') },
    { id: 'back', label: 'Send to back', icon: <ArrowDownToLine />, shortcut: keyText('edit.back'), onSelect: () => board.restack('back') },
    // As the selection's Align ▸, which a lone tile has nothing to line up with.
    { id: 'align', label: 'Align', icon: <AlignStartVertical />, disabled: true, hint: 'Select two or more to line them up', entries: [] },
    ...(place.length > 0 ? ['separator' as const, ...place] : []),
  ];
}

/** Agent ▸'s Settings: its schedule, its issue, its notifications, its reasoning and its role. */
function settingsEntries(agent: Agent, actions: AgentMenuActions): ModelEntry[] {
  return [
    ...clockEntries(agent, actions),
    { id: 'link-issue', label: agent.issue === null ? 'Link issue…' : 'Change issue…', icon: <Hash />, onSelect: () => actions.linkIssue(agent) },
    {
      id: 'mute',
      label: agent.muted ? 'Unmute notifications' : 'Mute notifications',
      icon: agent.muted ? <Bell /> : <BellOff />,
      onSelect: () => actions.setMuted(agent.sessionId, !agent.muted),
    },
    reasoningEntry(agent, actions),
    roleEntry(agent, actions),
  ];
}

/** Agent ▸'s Copy: its branch name, worktree path and session id; then Save as prefab…, after Copy as in the right-click menu. */
function copyEntries({ agent, copy, actions }: AgentMenuInput): ModelEntry[] {
  const row = (id: string, label: string, text: string): ModelEntry => ({
    id,
    label,
    icon: <Copy />,
    ...(text === '' ? { disabled: true, hint: 'It has none' } : { detail: text }),
    onSelect: () => copy(text, label),
  });
  return [
    row('branch', 'Branch name', agent.branch),
    row('worktree', 'Worktree path', agent.worktree),
    row('session-id', 'Session id', agent.sessionId),
    // The agent as a crew of one to start again, without its chat, ticket or branch.
    { id: 'save-prefab', label: 'Save as prefab…', icon: <Users />, hint: 'Keeps its role, AI and model, not its chat', onSelect: () => actions.saveAsPrefab(agent) },
  ];
}

/** What an agent's menu is shaped by: the six states, and Failed and Stopped, which lead with their own. */
type TileMenuState = 'thinking' | 'needs-you' | 'waiting' | 'idle' | 'done' | 'paused' | 'failed';

/**
 * What an agent that waits on something other than you waits on: the hint that names it, what shows it (absent, the
 * agent itself opens), and the id of the body row that does the same, which the menu then leaves out.
 */
interface WaitsOn {
  hint: string;
  show?: () => void;
  replaces?: string;
}

/** What the agent waits on, the first that holds; undefined when it waits on nothing. */
function waitsOn({ agent, rounds, related, board, actions }: AgentMenuInput): WaitsOn | undefined {
  if (agent.state === 'rate-limited') return { hint: 'Its usage limit' };
  if (agent.state === 'scheduled') return { hint: 'Its next scheduled run', show: () => actions.scheduleAgent(agent), replaces: 'schedule' };
  const latest = rounds.at(-1);
  const reviewer = latest?.status === 'reviewing' ? related?.find((tile) => tile.sessionId === latest.reviewer) : undefined;
  if (reviewer !== undefined && board !== undefined) return { hint: 'Its review', show: () => board.show(reviewer.sessionId), replaces: `show-${reviewer.sessionId}` };
  const checking = agent.pullRequests.find((pr) => pr.state === 'open' && pr.checks === 'pending');
  if (checking !== undefined) return { hint: `PR #${checking.number}'s checks`, show: () => actions.openPullRequest(agent, checking) };
  const category = agent.workCategory;
  if (category === null || (category.category !== 'waiting-on-others' && category.category !== 'in-review')) return undefined;
  const on = category.waitingOn;
  return { hint: on === null ? (category.label ?? 'Others') : on.ref === null ? on.who : `${on.who} · ${on.ref}` };
}

/** Which of its states an agent's menu is shaped by. */
function tileMenuState(input: AgentMenuInput): TileMenuState {
  const { agent } = input;
  // Stopped by a restart reads as paused: it is frosted, and Wake carries it on.
  if (asleep(agent)) return 'paused';
  if (agent.endedAt !== null) return agent.state === 'failed' ? 'failed' : 'done';
  if (needsYou(input)) return 'needs-you';
  if (WORKING_STATES.has(agent.state)) return 'thinking';
  if (agent.state === 'failed') return 'failed';
  if (agent.workFinishedAt !== null) return 'done';
  return waitsOn(input) === undefined ? 'idle' : 'waiting';
}

/** The mock's words for a row brought up to the top block, while it is enabled: a disabled one keeps its reason. */
const TOP_HINTS: Record<string, string> = {
  wake: 'Starts its session where it left off',
  'open-review': 'Its review doc is in',
};

function withTopHint(entry: ModelEntry): ModelEntry {
  if (entry === 'separator' || 'heading' in entry || !('onSelect' in entry) || entry.disabled === true) return entry;
  const hint = TOP_HINTS[entry.id];
  return hint === undefined ? entry : { ...entry, hint };
}

/**
 * M3's first rows: one to three for what the agent is doing now, with the ids of the body rows they stand for. Each
 * opens where to act or does only what it says: Stop this turn and Pause are Run's own rows brought up, and none
 * answers, approves or nudges the agent. Without `open`, as it is open already, no row only opens it.
 */
function stateRows(input: AgentMenuInput, open: (() => void) | undefined, run: readonly ModelEntry[]): { rows: ModelEntry[]; replaces: string[] } {
  const { agent, review, actions } = input;
  const openRow = (hint?: string): ModelEntry[] =>
    open === undefined ? [] : [{ id: 'open', label: 'Open', icon: <AppWindow />, ...(hint === undefined ? {} : { hint }), onSelect: open }];
  const just = (rows: ModelEntry[], replaces: string[] = []) => ({ rows: rows.map(withTopHint), replaces });
  switch (tileMenuState(input)) {
    case 'thinking':
      return just([...(open === undefined ? [] : [{ id: 'watch', label: 'Open session', icon: <Eye />, hint: 'Opens its session; changes nothing', onSelect: open }]), ...rowsWithId(run, 'interrupt')]);
    case 'needs-you':
      // Pause would put to sleep an agent that waits on you, so its tile's Run has none. Opened, you have seen what it asks.
      return { rows: nextStep(input, open), replaces: open === undefined ? [] : ['pause'] };
    case 'paused':
      return just(nextStep(input, open));
    case 'waiting': {
      // One its clock wakes leads with Wake now and its clock's rows.
      if (wakeAct(agent) === 'run-now') return just(nextStep(input, open));
      const on = waitsOn(input)!;
      const show = on.show ?? open;
      if (show === undefined) return just([]);
      return { rows: [{ id: 'waits-on', label: 'Show what it waits on', icon: <Eye />, hint: on.hint, onSelect: show }], replaces: on.replaces === undefined ? [] : [on.replaces] };
    }
    case 'idle': {
      const docIn = agent.reviewOf !== null && review?.status === 'ready' ? nextStep(input, open) : [];
      return just([...docIn, ...openRow(), ...rowsWithId(run, 'pause')]);
    }
    case 'done': {
      const finished = [...openPrEntry(input), ...rowsWithId(reviewEntries(input), 'open-review')];
      // A done agent's Wake starts it again here, before what it left.
      return just([...wakeEntries(agent, actions), ...(finished.length > 0 ? finished : openRow())], agent.pullRequests.slice(0, 1).map((pr) => `pr-${pr.number}`));
    }
    case 'failed':
      return just([...wakeEntries(agent, actions), ...openRow('Opens it, to see what failed')]);
  }
}

/**
 * An agent tile's menu as the menu bar's Agent menu shows it: its Agent ▸ is "Selected agent" there, not an Agent inside
 * Agent. The tile's own menu keeps Agent ▸.
 */
export function menuBarAgentEntries(entries: readonly ModelEntry[]): ModelEntry[] {
  return entries.map((entry) => (entry !== 'separator' && !('heading' in entry) && entry.id === 'agent' && 'entries' in entry ? { ...entry, label: 'Selected agent' } : entry));
}

/** The rows without those `ids`, in submenus too, tidied of the separators and headings left with nothing. */
export const withoutRows = (entries: readonly ModelEntry[], ids: readonly string[]): ModelEntry[] => without(entries, new Set(ids));

/** The menu without the rows `taken` names, at any depth: no heading left over nothing, no separator left at an end or doubled, no empty group. */
function without(entries: readonly ModelEntry[], taken: ReadonlySet<string>): ModelEntry[] {
  const kept = entries.flatMap((entry): ModelEntry[] => {
    if (entry === 'separator' || 'heading' in entry) return [entry];
    if (taken.has(entry.id)) return [];
    if (!('entries' in entry) || entry.disabled === true) return [entry];
    const rows = without(entry.entries, taken);
    return rows.length === 0 ? [] : [{ ...entry, entries: rows }];
  });
  const tidy: ModelEntry[] = [];
  for (const [index, entry] of kept.entries()) {
    const next = kept[index + 1];
    if (entry !== 'separator' && 'heading' in entry && (next === undefined || next === 'separator' || 'heading' in next)) continue;
    if (entry === 'separator' && (tidy.length === 0 || tidy.at(-1) === 'separator')) continue;
    tidy.push(entry);
  }
  while (tidy.at(-1) === 'separator') tidy.pop();
  return tidy;
}

/**
 * An agent's menu, one shape wherever it is drawn (M3): one to three rows for what it is doing now, then how to open it
 * from there and Rename, then Run ▸, Agent ▸ (Settings, Review and Copy, under headings) and Board ▸ (the tiles it is
 * linked to, and Arrange), Ask Claude, and Delete last, with no row of the first block again. No row answers, approves
 * or nudges the agent: each does only what is pressed.
 */
export function agentMenu(input: AgentMenuInput, { opening, open, onTile = false, leavesOut = [] }: AgentMenuShape): ModelEntry[] {
  const { agent, rename, actions, board, related = [] } = input;
  const run = runEntries(input);
  const first = stateRows(input, open, run);
  const lead = withoutRows(first.rows, leavesOut);
  // The tile's own chips show the rest of its pull requests; an open agent's header has none.
  const prs = open === undefined ? pullRequestEntries(agent, actions) : openPrEntry(input);
  const shows = board === undefined ? [] : related.map((tile): ModelEntry => ({ id: `show-${tile.sessionId}`, label: tile.label, icon: <LocateFixed />, onSelect: () => board.show(tile.sessionId) }));
  const body: ModelEntry[] = [
    ...opening,
    { id: 'rename', label: 'Rename', icon: <Pencil />, shortcut: keyText('tile.rename'), onSelect: rename },
    'separator',
    { id: 'run', label: 'Run', icon: <Play />, entries: run },
    {
      id: 'agent',
      label: 'Agent',
      icon: <UserRound />,
      entries: [{ heading: 'Settings' }, ...settingsEntries(agent, actions), 'separator', { heading: 'Review' }, ...prs, ...reviewEntries(input), 'separator', { heading: 'Copy' }, ...copyEntries(input)],
    },
    ...(board === undefined ? [] : [{ id: 'board', label: 'Board', icon: <LayoutTemplate />, entries: [...shows, 'separator' as const, ...arrangeEntries(input, board, onTile)] }]),
    'separator',
    ...(onTile && board !== undefined
      ? [{ id: 'ask', label: 'Ask Claude about it…', icon: <Sparkles />, shortcut: keyText('make.askClaude'), hint: 'Sends nothing until you press Ask', onSelect: board.askClaude }]
      : []),
    'separator',
    { id: 'delete', label: 'Delete agent', icon: <Trash2 />, danger: true, ...(onTile ? { shortcut: keyText('tile.delete') } : {}), onSelect: () => actions.deleteAgent(agent.sessionId) },
  ];
  return [...lead, ...(lead.length > 0 ? ['separator' as const] : []), ...withoutRows(body, [...menuIds(first.rows), ...first.replaces, ...leavesOut])];
}

/**
 * An agent's Reasoning ▸: Default (its harness's own) and the levels its model takes, its own ticked, the outer ones
 * saying what they cost. A live Claude agent has a level typed at its prompt between turns; anything else, and Default
 * (no harness can be told it live), applies when the agent restarts, which the submenu says.
 */
function reasoningEntry(agent: Agent, actions: Pick<AgentMenuActions, 'setEffort'>): ModelEntry {
  const live = agent.endedAt === null;
  const typed = live && agent.harness === 'claude';
  const levels = effortsFor(currentHarnessModels(), agent.harness, agent.model);
  const row = (id: string, label: string, effort: Effort | null, hint?: string): ModelEntry => ({
    id,
    label,
    icon: agent.effort === effort ? <Check /> : <span className="agent-setup-blank" aria-hidden />,
    ...(hint === undefined ? {} : { hint }),
    onSelect: () => actions.setEffort(agent.sessionId, effort),
  });
  return {
    id: 'reasoning',
    label: 'Reasoning',
    icon: <Brain />,
    detail: agent.effort === null ? 'Default' : EFFORT_LABELS[agent.effort],
    entries: [
      { heading: typed ? 'Typed at its prompt between turns' : 'Applies when the agent restarts' },
      row('default', 'Default', null, typed ? 'Applies when the agent restarts' : undefined),
      ...levels.map((effort) => row(effort, EFFORT_LABELS[effort], effort, effortHint(effort, levels))),
    ],
  };
}

/**
 * An agent's Role ▸: None, Orchestrator and the built-in roles, and its own custom role if it has one, its own ticked.
 * Only the role changes, at once: its badge, and what goes by the role (an orchestrator's place at the top of its zone,
 * the Captain's list), follow; the session is neither restarted nor sent a template. Its last row, With its template ▸,
 * gives the same roles and sends the role's template to the agent as a message too.
 */
function roleEntry(agent: Agent, actions: Pick<AgentMenuActions, 'setRole'>): ModelEntry {
  const orchestrator = isOrchestratorRole(agent.roleName);
  const custom = agent.roleName !== null && !orchestrator ? agent.roleName : null;
  const row = (id: string, label: string, role: string | null, ticked: boolean, hint?: string): ModelEntry => ({
    id,
    label,
    icon: ticked ? <Check /> : <span className="agent-setup-blank" aria-hidden />,
    ...(hint === undefined ? {} : { hint }),
    onSelect: () => actions.setRole(agent.sessionId, role),
  });
  const sending = (id: string, label: string, role: string): ModelEntry => ({
    id: `send-${id}`,
    label,
    icon: <span className="agent-setup-blank" aria-hidden />,
    onSelect: () => actions.setRole(agent.sessionId, role, true),
  });
  return {
    id: 'role',
    label: 'Role',
    icon: <UserRound />,
    detail: agent.role === null ? 'None' : roleText(agent.role, agent.roleName),
    entries: [
      { heading: 'Only its role changes; it carries on' },
      row('none', 'None', null, agent.role === null),
      row('orchestrator', 'Orchestrator', ORCHESTRATOR_ROLE, orchestrator),
      ...BUILT_IN_ROLES.map((role) => row(role, ROLE_LABELS[role], role, agent.role === role && agent.roleName === null)),
      ...(custom === null ? [] : [row('custom', custom, custom, true)]),
      'separator',
      {
        id: 'with-template',
        label: 'With its template',
        icon: <SendHorizontal />,
        entries: [
          { heading: "Gives the role and sends the role's template as a message" },
          sending('orchestrator', 'Orchestrator', ORCHESTRATOR_ROLE),
          ...BUILT_IN_ROLES.map((role) => sending(role, ROLE_LABELS[role], role)),
          ...(custom === null ? [] : [sending('custom', custom, custom)]),
        ],
      },
    ],
  };
}

/** The roles a running agent can be given by name from its menu, besides Orchestrator and its own custom one. */
const BUILT_IN_ROLES = AGENT_ROLES.filter((role) => role !== 'custom');

/** What a shell's menu is drawn from. */
export interface ShellMenuInput {
  nodeId: string;
  shell: Shell;
  clickOpens: ClickOpens;
  rename(): void;
  actions: Pick<TileActions, 'expand' | 'openShell' | 'popOutShell' | 'deleteShell'>;
  /** Move to board ▸, where the shell can go to another board. */
  moveToBoard?: ModelEntry;
}

/** A shell's menu: how to open it, Rename and Delete. */
export function shellMenu({ nodeId, shell, clickOpens, rename, actions, moveToBoard }: ShellMenuInput): ModelEntry[] {
  return [
    otherOpen(clickOpens, () => actions.expand(nodeId), () => actions.openShell(shell)),
    { id: 'pop-out', label: 'Pop out', icon: <SquareArrowOutUpRight />, onSelect: () => actions.popOutShell(shell) },
    ...(moveToBoard === undefined ? [] : [moveToBoard]),
    'separator',
    { id: 'rename', label: 'Rename', icon: <Pencil />, shortcut: keyText('tile.rename'), onSelect: rename },
    'separator',
    { id: 'delete', label: 'Delete shell', icon: <Trash2 />, danger: true, onSelect: () => actions.deleteShell(shell.id) },
  ];
}

/** A session started outside the app: resume it here, or take it off the board. */
export function externalMenu(session: ExternalSession, actions: Pick<TileActions, 'resumeExternal' | 'dismissExternal'>): ModelEntry[] {
  return [
    { id: 'resume', label: 'Resume in agent-board…', icon: <Play />, onSelect: () => actions.resumeExternal(session) },
    'separator',
    { id: 'delete', label: 'Remove from board', icon: <Trash2 />, danger: true, onSelect: () => actions.dismissExternal(session.id) },
  ];
}

/** Each spacing's name in a menu. */
export const SPACING_LABELS: Record<ArrangeSpacing, string> = { compact: 'Compact', normal: 'Normal', roomy: 'Roomy' };

/**
 * What a zone's tab can do to the zone: to its binding, unbind it back into a group or set a group's default
 * repo; Tidy it; rename or recolour it, and delete it; turn the board MCP server off or on
 * for its agents.
 */
export interface ZoneBindingActions extends ZoneTabActions {
  unbind(zone: Zone): void;
  /** Makes a group's folder of the user's a git repo, with no commit, and binds the zone to it. */
  initRepo(zone: Zone): void;
  /** Whether the step ⌘Z undoes now is this zone's tidy. */
  cleanUpUndoable(zone: Zone): boolean;
  /** Undoes the board's last step. */
  undo(): void;
  /** Keeps `spacing` as the zone's, for its Tidy and its orchestrators' arrange, and tidies it at once. */
  setSpacing(zone: Zone, spacing: ArrangeSpacing): void;
  /** Opens Settings, where the spacing new zones take is. */
  openSettings(): void;
  /**
   * Lays the zone out as `choice`: free, by a rule it keeps (lanes, which moves its tiles), or drawn on shelves or in
   * clusters (which moves no tile's saved place).
   */
  setLayoutMode(zone: Zone, choice: ZoneLayoutChoice): void;
  /** Keeps `placement` as where the zone's arrange puts its items of `kind`, from its next arrange on. */
  setPlacement(zone: Zone, kind: ArrangeItemKind, placement: ArrangePlacement): void;
  /** Folds it to a chip: its agents that can pause are paused and its terminals let go. */
  fold(zone: Zone): void;
  /** Unfolds it. Its paused agents stay paused unless `wake` is asked for. */
  unfold(zone: Zone, wake: boolean): void;
  /** Renames it; rejects if the daemon refuses. */
  rename(zone: Zone, name: string): Promise<unknown>;
  recolor(zone: Zone, color: string): void;
  /** Shows a fill opacity (a percent) on the zone as the slider is dragged, without saving it. */
  previewFill(zone: Zone, fillOpacity: number): void;
  /** Saves the fill opacity a drag ended on, as one step to undo, back to what the zone had before the drag. */
  setFill(zone: Zone, fillOpacity: number): void;
  /** Takes back a preview that is not to be saved: the zone is drawn as it was before the drag. */
  cancelFill(zone: Zone): void;
  /** Deletes a zone of any kind (after asking), leaving its tiles loose on the board where they are, and its notes and cards. */
  deleteZone(zone: Zone): void;
  /** Whether Claude's trust screen is answered for the agents started in its folder (`Zone.trustsFolder`). */
  setTrustsFolder(zone: Zone, on: boolean): void;
  /** Whether agents started in it get the board MCP server (ADR-0010). */
  setBoardMcp(zone: Zone, on: boolean): void;
  /** Asks for the zone's gate command. */
  editGateCommand(zone: Zone): void;
  /** Opens the zone's role templates. */
  editRoleTemplates(zone: Zone): void;
  /** Opens the prompt box of a crew from the prefab named, in the zone. */
  startCrew(prefab: string, zone: Zone): void;
  /** Opens the app's crew library, one for every board, a crew from it starting in the zone. */
  crewLibrary(zone: Zone): void;
  /** Opens a prefab on its own board to change it (a built-in as its copy), or a new one with `null`. */
  editPrefab(prefab: LibraryPrefab | null): void;
  /** Opens Describe a crew: an agent drafts a prefab, a new one starting in the zone. */
  describeCrew(zone: Zone): void;
  /** Opens the New huddle sheet: one huddle, from a huddle prefab, starting in the zone. */
  newHuddle(zone: Zone): void;
  /** Adds a simulator tile showing `device` in the zone, booting it if it is shut down; or flies to the one showing it. */
  newSimulator(device: SimulatorDevice, zone: Zone): void;
  /** Adds the zone's stage board, which holds the work its agents started (one to a zone). */
  addStageBoard(zone: Zone): void;
}

/** What a zone's menus do to it: the handlers its tab is given, but for renaming, which its menu starts in place. */
type ZoneMenuActions = Omit<ZoneBindingActions, 'rename'>;

/**
 * Add stage board, in a zone that lays its tiles out where they are put or by a rule (one laid out by status says the
 * same on its shelves): there while it has one, but not to choose.
 */
function stageBoardRows(zone: Zone, has: boolean, actions: Pick<ZoneMenuActions, 'addStageBoard'>): ModelEntry[] {
  if (zone.layoutMode !== 'free') return [];
  return [
    {
      id: 'stage-board',
      label: 'Add stage board',
      icon: <SquareKanban />,
      hint: has ? 'It has one already: drag it where you want it' : 'The work its agents started, by stage: To do, Doing, Waiting for review, Done',
      disabled: has,
      onSelect: () => actions.addStageBoard(zone),
    },
  ];
}

/**
 * The rows that fold a zone to a chip while it isn't needed, or unfold it: Fold, or Unfold (its agents stay paused, as
 * nothing wakes an agent by itself) and Unfold and wake, which wakes the agents the fold paused and none paused before
 * it.
 */
function foldRows(zone: Zone, actions: Pick<ZoneMenuActions, 'fold' | 'unfold'>): ModelEntry[] {
  // While it clones it has nothing to fold.
  if (zone.clone !== null) return [];
  if (!zone.folded) {
    return [
      {
        id: 'fold',
        label: 'Fold',
        icon: <FoldVertical />,
        hint: 'Pauses the agents that can pause and lets their terminals go, to free memory. The chip keeps a count and anything that needs you',
        onSelect: () => actions.fold(zone),
      },
    ];
  }
  return [
    { id: 'unfold', label: 'Unfold', icon: <UnfoldVertical />, hint: 'Its agents stay paused until you wake them', onSelect: () => actions.unfold(zone, false) },
    { id: 'unfold-wake', label: 'Unfold and wake agents', icon: <UnfoldVertical />, hint: 'Wakes the agents that folding paused. One paused before the fold stays paused', onSelect: () => actions.unfold(zone, true) },
  ];
}

/** Delete zone…, last in its ⋯ menu and its folded chip's. */
const deleteZoneRow = (zone: ZoneMenuInput['zone'], actions: Pick<ZoneMenuInput['actions'], 'deleteZone'>): ModelEntry => ({
  id: 'delete',
  label: 'Delete zone…',
  icon: <X />,
  danger: true,
  hint: 'Its tiles stay on the board where they are',
  onSelect: () => actions.deleteZone(zone),
});

/**
 * The ⋯ and right-click menu of a folded zone's chip: unfold it (or unfold and wake), rename it, delete it.
 */
export function chipMenu({ zone, rename, actions }: Pick<ZoneMenuInput, 'zone' | 'rename'> & { actions: ZoneMenuActions }): ModelEntry[] {
  return [
    ...foldRows(zone, actions),
    'separator',
    { id: 'rename', label: 'Rename', icon: <Pencil />, onSelect: rename },
    deleteZoneRow(zone, actions),
  ];
}

/** A zone's spacings to pick from, its own picked, each with its tile and lane gaps. */
function spacingEntries(zone: Zone, actions: Pick<ZoneMenuActions, 'setSpacing'>): ModelEntry[] {
  return ARRANGE_SPACINGS.map((spacing) => ({
    id: `spacing-${spacing}`,
    label: SPACING_LABELS[spacing],
    checked: zone.spacing === spacing,
    detail: `${SPACING_GAPS[spacing].tile} · ${SPACING_GAPS[spacing].lane}`,
    onSelect: () => actions.setSpacing(zone, spacing),
  }));
}

/**
 * A Tidy row's state in a zone with a layout rule, on shelves or in clusters: disabled, saying why, since the zone lays
 * itself out (and on shelves or in clusters, a tidy would move the places its tiles are not drawn at). Nothing for a
 * free zone.
 */
export function tidyBlocked(zone: Pick<Zone, 'layoutMode' | 'layoutRule'>): { disabled: true; hint: string } | Record<string, never> {
  if (zone.layoutRule === 'lanes') return { disabled: true, hint: 'The zone lays its tiles out by its rule' };
  if (zone.layoutMode === 'shelves') return { disabled: true, hint: 'Not on status shelves: it would move the tiles folded into stacks' };
  return {};
}

/**
 * What tidying a zone does, as its row's hint says: a Spine zone gathers and folds; one in clusters lays them out
 * afresh; a free one goes into rows.
 */
export const cleanUpHint = (zone: Pick<Zone, 'layoutRule' | 'layoutMode'>): string =>
  zone.layoutRule === 'spine'
    ? 'Notes to their agents, finished tickets to the Done line'
    : zone.layoutMode === 'clusters'
      ? 'Its clusters laid out afresh, by status, forgetting where you put them'
      : 'Its tiles in rows, in reading order';

/** The row that tidies a zone, `label` as the menu names it, with its key. */
const cleanUpRow = (zone: Zone, actions: Pick<ZoneMenuActions, 'tidy'>, id: string, label = 'Tidy this zone'): ModelEntry => ({
  id,
  label,
  icon: <Broom />,
  shortcut: keyText('edit.cleanUpZone'),
  hint: cleanUpHint(zone),
  ...tidyBlocked(zone),
  onSelect: () => actions.tidy(zone),
});

/** Undo Tidy, while the zone's last tidy is the board's last step; nothing otherwise. */
const undoCleanUpRows = (zone: Zone, actions: Pick<ZoneMenuActions, 'cleanUpUndoable' | 'undo'>): ModelEntry[] =>
  actions.cleanUpUndoable(zone) ? [{ id: 'undo-clean-up', label: 'Undo Tidy', icon: <Undo2 />, shortcut: keyText('edit.undo'), onSelect: actions.undo }] : [];

/** Each zone layout's name and what it draws, as the zone's Layout menu offers them. */
const LAYOUT_MODE_LABELS: Record<ZoneLayoutChoice, { label: string; hint: string }> = {
  free: { label: 'Free', hint: 'Each tile where you put it' },
  spine: { label: 'Spine', hint: 'The lead at the left, a band per ticket in columns beside it' },
  lanes: { label: 'Lanes by ticket', hint: 'A lane per ticket, kept as work comes and goes' },
  shelves: { label: 'Status shelves', hint: 'Shelves by status, a stack per ticket' },
  clusters: { label: 'Clusters', hint: "Each ticket's tiles together, what needs you first" },
};

function layoutModeEntries(zone: Zone, actions: Pick<ZoneMenuActions, 'setLayoutMode'>): ModelEntry[] {
  const current = zoneLayoutChoiceOf(zone);
  return ZONE_LAYOUT_CHOICES.map((mode) => ({
    id: `layout-${mode}`,
    label: LAYOUT_MODE_LABELS[mode].label,
    hint: LAYOUT_MODE_LABELS[mode].hint,
    checked: current === mode,
    onSelect: () => actions.setLayoutMode(zone, mode),
  }));
}

/** Each kind of item an arrange places, as the zone's Where each kind goes menu names it. */
const ITEM_KIND_LABELS: Record<ArrangeItemKind, string> = {
  notes: 'Agent notes',
  files: 'Files and cards',
  clocks: 'Clocks',
  todos: 'To-dos',
  queues: 'Queues',
  steps: 'Steps',
  stickies: 'Stickies',
  shapes: 'Shapes',
  text: 'Text',
};

/** Each place an arrange can put a kind of item, and what it means. */
const PLACEMENT_LABELS: Record<ArrangePlacement, { label: string; hint: string }> = {
  cluster: { label: 'Beside its agent', hint: "In its agent's lane; down the side if no agent here made it" },
  sidebar: { label: 'Down the side', hint: 'One column beside the lanes' },
  top: { label: 'Under the top row', hint: 'Grouped after the top row, before the lanes' },
  stay: { label: 'Where it is', hint: 'Left alone, with the rest laid out round it' },
};

/**
 * Where each kind goes ▸: a row per kind of item, saying where the zone's arrange puts it (its own pick, else where every
 * zone does), and in it the places to pick from, the one in use ticked.
 */
function placementRow(zone: Zone, actions: Pick<ZoneMenuActions, 'setPlacement'>): ModelEntry {
  const placements = placementsOf(zone.placements);
  return {
    id: 'placements',
    label: 'Where each kind goes',
    icon: <LayoutGrid />,
    hint: "Tidy moves clocks, queues and to-dos; an agent's tidy moves every kind",
    entries: ARRANGE_ITEM_KINDS.map((kind) => ({
      id: `place-${kind}`,
      label: ITEM_KIND_LABELS[kind],
      detail: PLACEMENT_LABELS[placements[kind]].label,
      entries: ARRANGE_PLACEMENTS.map((placement) => ({
        id: `place-${kind}-${placement}`,
        label: PLACEMENT_LABELS[placement].label,
        hint: PLACEMENT_LABELS[placement].hint,
        checked: placements[kind] === placement,
        onSelect: () => actions.setPlacement(zone, kind, placement),
      })),
    })),
  };
}

type TidySettingActions = Pick<ZoneMenuActions, 'setSpacing' | 'setLayoutMode' | 'setPlacement'>;

/** How a zone is tidied, in its ⋯ › Tidy settings and its tab's Tidy ▾ alike: its layout, its spacing and where each kind goes. */
const tidySettingEntries = (zone: Zone, actions: TidySettingActions): ModelEntry[] => [
  { heading: 'Layout' },
  ...layoutModeEntries(zone, actions),
  'separator',
  { heading: 'Spacing in this zone' },
  ...spacingEntries(zone, actions),
  'separator',
  placementRow(zone, actions),
];

/**
 * The tab's Tidy ▾ menu: Tidy this zone, its Tidy settings, and where the spacing for new zones is set, named as it is
 * (`newZones`, read as the menu opens).
 */
export function tidyMenu(zone: Zone, newZones: ArrangeSpacing | undefined, actions: TidySettingActions & Pick<ZoneMenuActions, 'tidy' | 'openSettings'>): ModelEntry[] {
  return [
    cleanUpRow(zone, actions, 'tidy'),
    'separator',
    ...tidySettingEntries(zone, actions),
    { id: 'new-zone-spacing', label: 'Spacing for new zones…', icon: <Rows3 />, detail: newZones === undefined ? 'Settings' : `${SPACING_LABELS[newZones]} · Settings`, onSelect: actions.openSettings },
  ];
}

/** A group's ways to be given a folder: a repo's, or a new project's. */
const bindFolderEntries = (zone: Zone, actions: Pick<ZoneTabActions, 'bind'>): ModelEntry[] => [
  { id: 'repo', label: 'Open as repo…', icon: <GitBranch />, onSelect: () => actions.bind(zone, 'repo') },
  { id: 'project', label: 'Open as project…', icon: <FolderPlus />, onSelect: () => actions.bind(zone, 'project') },
];

/** A group's ways to be bound: to a repo, to a new project, or to a tracker. */
export function bindEntries(zone: Zone, actions: Pick<ZoneTabActions, 'bind' | 'pickTracker'>): ModelEntry[] {
  return [
    ...bindFolderEntries(zone, actions),
    { id: 'tracker', label: 'Bind to a Linear team or GitHub repo…', icon: <ListTodo />, onSelect: () => actions.pickTracker(zone) },
  ];
}

/** A chip on a zone's tab that can fold into its ⋯ menu. */
export type ZoneTabChip = 'default-repo' | 'cancel-clone' | 'tracker' | 'issue' | 'bind' | 'agent' | 'shell' | 'tidy';

/** The handlers a zone's tab chips call. */
export interface ZoneTabActions {
  /** Asks the user for a new agent's task, to start it in the zone. */
  newAgent(zone: Zone): void;
  /** Starts a shell tile in the zone: in its folder, or at home if it is unbound. */
  newShell(zone: Zone): void;
  /** Asks the user which tracker team or repo the zone's issues come from. */
  pickTracker(zone: Zone): void;
  /** Asks the user for a folder to bind an unbound zone to, as a repo or as a new project. */
  bind(zone: Zone, as: ZoneBinding): void;
  /** Stops a zone's clone; the zone goes with it. */
  cancelClone(zone: Zone): void;
  /** Asks the user for an issue from the zone's tracker, to put its card in the zone or start an agent from it. */
  addIssue(zone: Zone): void;
  /** Asks for a group's default repo, to set or clear it. */
  pickDefaultRepo(zone: Zone): void;
  /**
   * Cleans it up: a Spine zone's notes and docs go to their agents' bands and its finished tickets to its Done line; a
   * free zone's tiles are laid out in rows, in reading order, its height fitted to them.
   */
  tidy(zone: Zone): void;
}

/** The tab's chips in the order it draws them. ⋯ comes after them all. */
export const TAB_ORDER: readonly ZoneTabChip[] = ['agent', 'cancel-clone', 'shell', 'default-repo', 'tracker', 'issue', 'bind', 'tidy'];

/** The tab's chips, the first to fold into ⋯ first when the zone is too narrow for them all. */
export const TAB_FOLD_ORDER: readonly ZoneTabChip[] = ['tidy', 'issue', 'tracker', 'bind', 'default-repo', 'shell', 'agent', 'cancel-clone'];

/** The chips a zone's tab shows at rest. The others are its tools: shown on hover, on focus and while it is selected. */
export const TAB_AT_REST: ReadonlySet<ZoneTabChip> = new Set<ZoneTabChip>(['agent', 'cancel-clone']);

/** The rows ⋯ has for the tab's chips, the most needed first: each tool's always, and one shown at rest once it folds. */
export function zoneTabRows(entries: Record<ZoneTabChip, ModelEntry | undefined>, folded: ReadonlySet<ZoneTabChip>): ModelEntry[] {
  return TAB_FOLD_ORDER.toReversed().flatMap((chip) => {
    const entry = folded.has(chip) || !TAB_AT_REST.has(chip) ? entries[chip] : undefined;
    return entry === undefined ? [] : [entry];
  });
}

/**
 * What ⋯ offers for each chip on the zone's tab (`zoneTabRows`): undefined for a chip the tab doesn't show, or
 * whose row ⋯ has already. Each row's id is its chip's with `tab-` before it, so none is mistaken for a row of the
 * zone's own ⋯. `noAgents` is why it can't start agents, if it can't. The tab draws a chip under the same rule.
 */
export function zoneTabEntries(zone: Zone, noAgents: string | undefined, actions: ZoneTabActions): Record<ZoneTabChip, ModelEntry | undefined> {
  const { clone } = zone;
  return {
    // The zone's own ⋯ changes the default repo already, but not while it clones.
    'default-repo':
      zone.defaultRepo === null || clone === null
        ? undefined
        : {
            id: 'tab-default-repo',
            label: folderLabel(zone.defaultRepo, undefined),
            icon: <GitBranch />,
            hint: 'The default repo: new agents here start in it',
            onSelect: () => actions.pickDefaultRepo(zone),
          },
    'cancel-clone': clone === null ? undefined : { id: 'tab-cancel-clone', label: 'Cancel clone', icon: <X />, danger: true, onSelect: () => actions.cancelClone(zone) },
    tracker: {
      id: 'tab-tracker',
      label: zone.tracker === null ? 'Pick where issues come from…' : `Issues from ${zone.tracker.scope}…`,
      icon: <CircleDot />,
      onSelect: () => actions.pickTracker(zone),
    },
    issue: zone.tracker === null ? undefined : { id: 'tab-add-issue', label: 'Add issue…', icon: <ListPlus />, onSelect: () => actions.addIssue(zone) },
    bind: zone.repoRoot === null && clone === null ? { id: 'tab-bind', label: 'Bind…', icon: <Link2 />, entries: bindEntries(zone, actions) } : undefined,
    agent: { id: 'tab-new-agent', label: 'New agent', icon: <Plus />, disabled: noAgents !== undefined, hint: noAgents, onSelect: () => actions.newAgent(zone) },
    shell: { id: 'tab-new-shell', label: 'New shell', icon: <Plus />, onSelect: () => actions.newShell(zone) },
    // The zone's own ⋯ has its Tidy already; while it clones, ⋯ holds only the tab's rows.
    tidy: clone === null ? undefined : cleanUpRow(zone, actions, 'tab-tidy'),
  };
}

/** What a zone's ⋯ menu is drawn from: its tab's rows, the theme's fill when it has none of its own, and rename. */
export interface ZoneMenuInput {
  zone: Zone;
  /** The rows for its tab's chips (`zoneTabRows`), the most needed first. */
  tabRows: readonly ModelEntry[];
  /** The fill opacity the theme gives it while it has none of its own, in percent. */
  themeFill: number;
  /** Starts renaming it in place. */
  rename(): void;
  /** Whether it has its stage board already. */
  stageBoard?: boolean;
  /** Move to board ▸, everything in it going too. */
  moveToBoard?: ModelEntry;
  /** Xcode's simulators as last listed, for New simulator ▸: null till the first list comes. */
  simulators?: SimulatorsState | null;
  actions: ZoneMenuActions & Pick<ZoneTabActions, 'bind'>;
}

/** What a zone's Linked to row says it is: its repo's folder, else the scope its issues come from, its default repo's folder, or its own outside git. */
function linkedToWhat(zone: Zone): string {
  if (zone.repoRoot !== null) return folderLabel(zone.repoRoot, undefined);
  if (zone.tracker) return zone.tracker.scope;
  const folder = zone.defaultRepo ?? (zone.userFolder ? zone.groupFolder : null);
  return folder === null ? 'Nothing yet' : folderLabel(folder, undefined);
}

/** Where in its ⋯ a row of a zone's tab goes: its issues in Linked to ▸, and Bind… nowhere, as each way to bind has a row there. */
const LINKED_ROWS: Record<string, 'issues' | 'bind'> = { 'tab-tracker': 'issues', 'tab-add-issue': 'issues', 'tab-bind': 'bind' };

/**
 * Linked to ▸: the repo a zone is bound to, or the ways to give it one, then where its issues come from (`issues`, its
 * tab's rows for them), the command that checks its work and whether its folder is trusted.
 */
function linkedToEntries(zone: Zone, issues: readonly ModelEntry[], actions: ZoneMenuInput['actions']): ModelEntry[] {
  const unbound = zone.repoRoot === null;
  return [
    ...(unbound
      ? [
          ...bindFolderEntries(zone, actions),
          {
            id: 'default-repo',
            label: zone.defaultRepo === null ? 'Set a default repo…' : 'Change the default repo…',
            icon: <FolderGit2 />,
            hint: 'New agents here start in it without asking',
            onSelect: () => actions.pickDefaultRepo(zone),
          },
        ]
      : [
          { heading: zone.folder === '' ? zone.repoRoot! : `${zone.repoRoot}/${zone.folder}` },
          { id: 'unbind', label: 'Unbind', icon: <Unlink />, hint: 'Its agents keep their repos, and it keeps its issues', onSelect: () => actions.unbind(zone) },
        ]),
    ...(zone.userFolder
      ? [
          {
            id: 'init-repo',
            label: 'Make it a git repo',
            icon: <GitBranch />,
            hint: 'git init, with no commit: new agents then get worktrees of their own',
            onSelect: () => actions.initRepo(zone),
          },
        ]
      : []),
    'separator',
    ...issues,
    'separator',
    {
      id: 'gate-command',
      label: zone.gateCommand === null ? 'Set a gate command…' : 'Change the gate command…',
      icon: <ShieldCheck />,
      hint: zone.gateCommand ?? "What checks an agent's work before it is merged, run when you ask",
      onSelect: () => actions.editGateCommand(zone),
    },
    ...(unbound
      ? []
      : [
          {
            id: 'trust-folder',
            label: zone.trustsFolder ? "Stop trusting this zone's folder" : "Trust this zone's folder for new agents",
            icon: <FolderCheck />,
            hint: zone.trustsFolder
              ? "New agents show Claude's trust prompt again, for you to answer"
              : "Claude's trust prompt is answered for agents started in this folder and its worktrees",
            onSelect: () => actions.setTrustsFolder(zone, !zone.trustsFolder),
          },
        ]),
  ];
}

/**
 * A zone's ⋯ menu: Tidy and its settings, what starts something in it, what it is linked to and what its agents get,
 * then its place and looks, and Delete. While it clones, it holds only its tab's rows.
 */
export function zoneMenu({ zone, tabRows, themeFill, rename, stageBoard = false, moveToBoard, simulators = null, actions }: ZoneMenuInput): ModelEntry[] {
  if (zone.clone !== null) return [...tabRows];
  const linked = (entry: ModelEntry) => (typeof entry === 'object' && 'id' in entry ? LINKED_ROWS[entry.id] : undefined);
  return [
    cleanUpRow(zone, actions, 'tidy'),
    ...undoCleanUpRows(zone, actions),
    { id: 'tidy-settings', label: 'Tidy settings', icon: <Rows3 />, entries: tidySettingEntries(zone, actions) },
    'separator',
    ...tabRows.filter((entry) => linked(entry) === undefined),
    crewRow(zone, actions, 'New crew'),
    simulatorRow(zone, simulators, actions),
    ...stageBoardRows(zone, stageBoard, actions),
    'separator',
    { id: 'linked-to', label: 'Linked to', icon: <Link2 />, detail: linkedToWhat(zone), entries: linkedToEntries(zone, tabRows.filter((entry) => linked(entry) === 'issues'), actions) },
    {
      id: 'agents',
      label: 'Agents in this zone',
      icon: <Network />,
      entries: [
        {
          id: 'board-mcp',
          label: zone.boardMcp ? 'Turn off board MCP' : 'Turn on board MCP',
          icon: <Plug />,
          hint: zone.boardMcp ? 'Agents started here stop getting the agent-board MCP server; the CLI stays' : 'Agents started here get the agent-board MCP server again',
          onSelect: () => actions.setBoardMcp(zone, !zone.boardMcp),
        },
        {
          id: 'role-templates',
          label: 'Role templates…',
          icon: <FileText />,
          hint: 'What agents started here in a role begin with',
          onSelect: () => actions.editRoleTemplates(zone),
        },
      ],
    },
    'separator',
    ...foldRows(zone, actions),
    ...(moveToBoard === undefined ? [] : [moveToBoard]),
    { id: 'rename', label: 'Rename', icon: <Pencil />, onSelect: rename },
    {
      id: 'colour-menu',
      label: 'Colour and fill',
      icon: <Palette />,
      entries: [
        {
          id: 'colour',
          label: 'Colour',
          swatches: ZONE_COLORS.map((color) => ({ name: ZONE_COLOR_NAMES[color] ?? color, value: color, pressed: zone.color === color })),
          onPick: (color: string) => actions.recolor(zone, color),
        },
        {
          id: 'fill-opacity',
          label: 'Fill opacity',
          value: zone.fillOpacity ?? themeFill,
          ...ZONE_FILL_OPACITY,
          format: (value: number) => `${value}%`,
          onChange: (value: number) => actions.previewFill(zone, value),
          onCommit: (value: number) => actions.setFill(zone, value),
          onCancel: () => actions.cancelFill(zone),
        },
      ],
    },
    'separator',
    deleteZoneRow(zone, actions),
  ];
}

/**
 * Where a New crew's rows go: `start` opens the prompt box of a crew from the prefab named, `library` the library itself.
 * With `edit`, each prefab's row has ✎ (a built-in's, duplicate) to open it on its own board, `edit(null)` a new one.
 */
interface CrewPicks {
  start(prefab: string): void;
  library(): void;
  edit?(prefab: LibraryPrefab | null): void;
  /** Opens Describe a crew, for an agent to draft one. */
  describe?(): void;
}

/** How long a prefab saved is marked new in the menus. */
const NEW_FOR_MS = 24 * 60 * 60 * 1000;

/** A prefab of your own saved in the last day. */
export const isNewPrefab = (prefab: LibraryPrefab, now: number): boolean =>
  !prefab.builtIn && prefab.editedAt !== null && now - Date.parse(prefab.editedAt) < NEW_FOR_MS;

/** Whether New agent's card starts the same: a built-in of one agent is the card's Plain agent, or its Huddle. */
const startsFromCard = ({ builtIn, members }: LibraryPrefab): boolean => builtIn && members.length === 1;

/**
 * A crew from each prefab, each group under its heading (yours first) and after a line of its own.
 * Each has its faces, its name and how many agents it starts, over a few words on what you get. The built-ins of one agent
 * are left out: New agent's card starts those. `why`, if set, says why no crew can start here, on each prefab's row in
 * place of the count and the words. With `picks.edit`, yours are newest first and marked new for a day.
 */
const crewEntries = (prefabs: readonly LibraryPrefab[], picks: CrewPicks, why?: string, now = Date.now()): ModelEntry[] => {
  const { edit } = picks;
  const newest = (group: LibraryPrefab[]) =>
    edit === undefined || group[0]?.builtIn !== false ? group : [...group].sort((a, b) => (b.editedAt ?? '').localeCompare(a.editedAt ?? ''));
  return prefabGroups(prefabs.filter((prefab) => !startsFromCard(prefab))).flatMap((group): ModelEntry[] => [
    'separator',
    { heading: prefabGroupHeading(group) },
    ...newest(group).map(
      (prefab): ModelEntry => ({
        id: `crew-${prefab.name}`,
        label: prefab.name,
        icon: <CrewFaces members={prefab.members} />,
        ...(why === undefined ? { detail: plural(prefab.members.length, 'agent'), hint: prefabWords(prefab) } : { disabled: true, hint: why }),
        ...(edit !== undefined && isNewPrefab(prefab, now) ? { badge: 'new' } : {}),
        ...(edit === undefined
          ? {}
          : {
              aside: prefab.builtIn
                ? { label: `Duplicate ${prefab.name} to change it`, icon: <Copy />, onSelect: () => edit(prefab) }
                : { label: `Change ${prefab.name}`, icon: <Pencil />, onSelect: () => edit(prefab) },
            }),
        onSelect: () => picks.start(prefab.name),
      }),
    ),
  ]);
};

/** What follows the crews: the library itself, after the ways to make a crew of your own where `picks` has them. */
const libraryEntries = ({ edit, describe, library }: CrewPicks): ModelEntry[] => [
  ...(edit === undefined ? [] : [{ id: 'make-prefab', label: 'Make a prefab…', icon: <Pencil />, onSelect: () => edit(null) }]),
  ...(describe === undefined ? [] : [{ id: 'describe-crew', label: 'Describe a crew…', icon: <MessageSquareText />, onSelect: describe }]),
  { id: 'crew-library', label: 'Crew library…', icon: <LibraryBig />, onSelect: library },
];

/** Every New crew's rows: a crew from each prefab, then the library after a line. The line they would start with is left out. */
const prefabEntries = (prefabs: readonly LibraryPrefab[], picks: CrewPicks): ModelEntry[] =>
  [...crewEntries(prefabs, picks), 'separator' as const, ...libraryEntries(picks)].slice(1);

/** New crew where no zone is picked yet: the prompt box that follows asks for one. `onCrew(null)` opens the library. */
export const crewMenu = (prefabs: readonly LibraryPrefab[], onCrew: (prefab: string | null) => void): ModelEntry => ({
  id: 'crew',
  label: 'New crew',
  icon: <Users />,
  entries: prefabEntries(prefabs, { start: onCrew, library: () => onCrew(null) }),
});

/** `prefabEntries` for the library as last known, each crew to start in `zone`. */
const zonePrefabEntries = (zone: Zone, actions: Pick<ZoneMenuActions, 'startCrew' | 'crewLibrary'>): ModelEntry[] =>
  prefabEntries(currentPrefabs(), { start: (prefab) => actions.startCrew(prefab, zone), library: () => actions.crewLibrary(zone) });

/** A crew to start in the zone, from the library (`zonePrefabEntries`). */
const crewRow = (zone: Zone, actions: Pick<ZoneMenuActions, 'startCrew' | 'crewLibrary' | 'newHuddle'>, label: string): ModelEntry => ({
  id: 'crew',
  label,
  icon: <Users />,
  entries: [{ id: 'new-huddle', label: 'New huddle…', icon: <Ticket />, onSelect: () => actions.newHuddle(zone) }, 'separator', ...zonePrefabEntries(zone, actions)],
});

/**
 * The ▾ beside a zone's + agent: New agent first, as + agent itself does, then a crew from each prefab in the
 * library as last known (yours first, each group under its heading). Its `foot`, which stays in view as those scroll, is
 * the ways to make a crew and the library itself. `noAgents` says why the zone can start none, on every row that would.
 */
export function newAgentMenu(
  zone: Zone,
  noAgents: string | undefined,
  actions: Pick<ZoneMenuActions, 'newAgent' | 'startCrew' | 'crewLibrary' | 'editPrefab' | 'describeCrew'>,
  now = Date.now(),
): { entries: ModelEntry[]; foot: ModelEntry[] } {
  const picks: CrewPicks = {
    start: (prefab) => actions.startCrew(prefab, zone),
    library: () => actions.crewLibrary(zone),
    edit: actions.editPrefab,
    describe: () => actions.describeCrew(zone),
  };
  return {
    entries: [
      { id: 'new-agent', label: 'New agent', icon: <Plus />, shortcut: '⏎', ...(noAgents === undefined ? {} : { disabled: true, hint: noAgents }), onSelect: () => actions.newAgent(zone) },
      ...crewEntries(currentPrefabs(), picks, noAgents, now),
    ],
    foot: libraryEntries(picks),
  };
}

/** The word after a device's runtime in New simulator ▸, while it is booted or booting. */
const SIMULATOR_STATE_WORD: Partial<Record<SimulatorDevice['state'], string>> = { booted: 'Booted', booting: 'Booting' };

/**
 * New simulator ▸'s rows: Xcode's devices, the booted ones first, each named with its runtime; or one row, greyed, saying
 * why there is none to pick (no list yet, no Xcode, or no devices in it).
 */
export function simulatorEntries(simulators: SimulatorsState | null, pick: (device: SimulatorDevice) => void): ModelEntry[] {
  const none = (id: string, label: string): ModelEntry[] => [{ id, label, disabled: true, onSelect: () => {} }];
  if (simulators === null) return none('simulators-loading', 'Looking for Xcode…');
  if (simulators.xcode === 'missing') return none('no-xcode', 'Xcode isn’t installed');
  if (simulators.devices.length === 0) return none('no-devices', 'No devices in Xcode');
  return bootedFirst(simulators.devices).map((device) => {
    const word = SIMULATOR_STATE_WORD[device.state];
    return { id: `simulator-${device.udid}`, label: device.name, icon: <Smartphone />, detail: word === undefined ? device.runtime : `${device.runtime} · ${word}`, onSelect: () => pick(device) };
  });
}

/** New simulator ▸: a device's live screen as a tile in the zone (`simulatorEntries`). */
const simulatorRow = (zone: Zone, simulators: SimulatorsState | null, actions: Pick<ZoneMenuActions, 'newSimulator'>): ModelEntry => ({
  id: 'simulator',
  label: 'New simulator',
  icon: <Smartphone />,
  entries: simulatorEntries(simulators, (device) => actions.newSimulator(device, zone)),
});
