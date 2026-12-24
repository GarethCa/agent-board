// A flow board, drawn: each of its flows a lane on one whiteboard, its name above its first step, from its sources (pills)
// through its steps (cards) to where its items end, joined by elbow lines. The user adds steps from its toolbar, draws lines
// from one step to the next, and deletes either; each change saves a new version of its flow. A draft an agent made
// is drawn in an outline with a banner, to keep or discard. Mounted over the board while a flow board is shown.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  ArrowUpRight,
  Ban,
  Bot,
  Clock,
  Gauge,
  GitCommitHorizontal,
  GitPullRequest,
  Hand,
  History,
  ListChecks,
  MessageSquareDiff,
  Maximize,
  MessageSquare,
  Minus,
  Plus,
  Signpost,
  Siren,
  Sparkles,
  Split,
  SquareFunction,
  Ticket,
  Users,
  Webhook,
  type LucideIcon,
} from 'lucide-react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  PanOnScrollMode,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
  useStoreApi,
  useUpdateNodeInternals,
  ViewportPortal,
  type Connection,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import type { Board, IntakeFlow, IntakeGraph, IntakeLogLine, IntakePlace, IntakeSourceKind } from '@agent-board/daemon/protocol';
import { flowHarnesses } from '@agent-board/daemon/usage-pacing';
import { BoardBackdrop } from '../board/BoardBackdrop';
import type { PointerMode } from '../chrome/toolbar-parts';
import { fitPadding, fitViewport } from '../crews/prefab-board';
import { inOverlay } from '../keys';
import { useMenuBarWhen } from '../keys/menu-bar-bridge';
import { pressed, type KeyId } from '../keys/registry';
import { isTyping } from '../keys/typing';
import { ContextMenu, EmptyState, IconButton, Island, IslandSeparator, Popover, SectionLabel, useToast } from '../ui';
import { useNeedsYouShows } from '../needs-you-setting';
import { ipcErrorMessage } from '../../../shared/errors';
import { motionDuration, tokenNumber } from '../theme';
import { usePrefabs } from '../crews/prefab-store';
import { useUsagePause } from '../usage-pause';
import { heldNumber, heldTally, RECOUNT_MS, useFlowBoard, useLooseSteps, type FlowBoardData, type HeldItems, type HeldTally } from './flow-board-data';
import { destinationOf, type Destination, type FlowWorld } from './flow-board-destinations';
import { ADD_NAMES, addAfter, addStep, joinSteps, likelyNext, removeLine, removeStep, type AddKind, type LooseSteps } from './flow-board-edit';
import { flowBoardKey, stillPicked, type Picked } from './flow-board-keys';
import { TrailSheet } from './TrailSheet';
import { trailViewport } from './flow-board-trail';
import { TileActionsContext } from '../board/tile';
import { keyAt, lanePaths, lineKey, litRule, stepKey } from './flow-board-paths';
import { rejoin, takesDrop, takesLineFrom, type LineDrag } from './flow-board-rejoin';
import { joinYourOk, NOT_SAVED, pickLabel, problemLine, type SaveProblem } from './flow-board-problems';
import { flowBoardLayout, inEndOf, labelBox, LOOSE_FLOW, noteHeight, shownName, stepName, type OpenStep, type StepNote as NoteRoom, type FlowBoardLayout, type FlowBoardLine, type FlowBoardNode, type FlowLane, type FlowOut, type Rect } from './flow-board-layout';
import { blanksOf, guideAt, guideOn, type Blank } from './flow-blanks';
import type { FlowStart } from './flow-starters';
import type { TrackerReads } from './flow-trackers';
import { FlowBoardBlank } from './FlowBoardBlank';
import { FlowGuide } from './FlowGuide';
import { DraftBanner, keepBlocked, type Draft } from './DraftBanner';
import { drawnPlaces, withMove } from './flow-places';
import { functionLine, laneStatus, quickAgentChips, ruleLines, SOURCE_NAMES, sourceLine } from './flow-board-words';
import { FlowsMenu, heldPlace, TO_FIX } from './FlowsMenu';
import { LimitLines } from './LimitLines';
import { FlowToolbar, nextEntries, type FlowAdds } from './FlowToolbar';
import { StepProblem, type ShownProblem } from './StepProblem';
import { plusClears, raiseCap } from './flow-board-live';
import { LineCounts, lineCounts, LiveChips } from './LiveChips';
import { LiveNotes, type LiveActions, type StepLive } from './LiveNotes';
import { NOTHING_LIVE, useFlowLive, type FlowLiveData } from './use-flow-live';
import { useLiveNotes, type LiveNote } from './use-live-notes';
import { intakeReads, opensSheet, StepSheet } from './sheets/StepSheet';
import type { FlowAsk } from './flow-links';
import { useMoved, useRead, type SheetReads } from './sheets/sheet-parts';
import { inSheet } from './sheets/sheet-edits';
import { useFlowEditing, type FlowEditor } from './use-flow-editing';

export interface FlowBoardProps {
  board: Board;
  /** The main board's desk, for the same dots behind it. */
  desk: { gap: number; size: number };
  /** Every board's zones, items and agents, for where its ends land and how they stand. */
  world: Omit<FlowWorld, 'boardId' | 'shows'>;
  /** How a drag acts, the main board's own: Hand pans from anywhere, and moves, joins or picks no step. */
  mode: PointerMode;
  onMode(mode: PointerMode): void;
  /** Shows another board: a destination's Go ↗. */
  onOpenBoard(boardId: string): void;
  /** What a link from another board opened it on: a step picked, or an item followed; `onAsked` once it is shown. */
  asked?: FlowAsk;
  onAsked?(): void;
  /** Opens Getting started, where GitHub and Linear are connected. */
  onConnect?(): void;
  /** How many times Getting started has closed, after which what is connected is asked again. */
  setUps?: number;
}

/** A flow board's flows, read from the daemon and kept current, and the user's edits to them saved there. */
export function FlowBoard(props: FlowBoardProps) {
  const data = useFlowBoard(props.board.id);
  const looseData = useLooseSteps(props.board.id);
  const edit = useFlowEditing(props.board.id, data.flows, looseData.loose);
  const live = useFlowLive(props.board.id);
  return <FlowBoardView {...props} {...data} {...looseData} edit={edit} live={live} />;
}

interface FlowBoardViewProps extends FlowBoardProps, FlowBoardData {
  /** How the user edits the flows; read-only without. */
  edit?: FlowEditor;
  /** Its items on the move, its lines' counts and its stuck steps; none without. */
  live?: FlowLiveData;
  /** The board's steps in no flow yet, null until read; none without. */
  loose?: LooseSteps | null;
  /** Why they could not be read, if they could not. */
  looseProblem?: string | null;
  /** The gallery's: a step whose sheet is open from the start, and what its sheet reads in place of the daemon. */
  opened?: OpenedStep;
  /** An item whose trail is open from the start. */
  followed?: Followed;
  sheetReads?: SheetReads;
  sheetNow?: number;
  /** The gallery's: what stands in for the trackers, and a flow whose blanks the guide asks for from the start. */
  trackers?: TrackerReads;
  guided?: IntakeFlow;
}

/** An item whose trail is open; with `whole`, the view stays on the whole board instead of moving to its way. */
interface Followed {
  flowId: string;
  itemId: string;
  whole?: boolean;
}

/** A step whose sheet is open, by its flow. */
interface OpenedStep {
  flowId: string;
  stepId: string;
}

/** A flow board drawn from the flows it is given: the gallery's, or those `FlowBoard` read. */
export function FlowBoardView(props: FlowBoardViewProps) {
  return (
    <ReactFlowProvider>
      <FlowBoardShown {...props} />
    </ReactFlowProvider>
  );
}

const SOURCE_ICONS: Record<IntakeSourceKind, LucideIcon> = { webhook: Webhook, github: GitPullRequest, linear: Ticket, slack: MessageSquare, incidentio: Siren, prChangesRequested: MessageSquareDiff, prNewPush: GitCommitHorizontal, clock: Clock };
const NO_HELD = heldTally(new Map());
const NO_LIVE: FlowLiveData = { board: NOTHING_LIVE, arrived: () => {} };
const NO_LOOSE: LooseSteps = { graph: { sources: [], nodes: [] }, places: {} };
/** A loose step's colour: quiet, as it runs nothing. */
const LOOSE_COLOR = 'var(--text-soft)';
/** How far apart steps added one after another in no flow land, so none hides the one before. */
const ADD_STAGGER = 24;

/** The mark on an end that lands somewhere else in the app. */
const END_ICONS = { queue: ListChecks, huddle: Users, agent: Bot, message: Bot } as const;

/** The board's keys for its selection, which it doesn't hear while a flow board is over it. */
const BOARD_KEYS: readonly KeyId[] = ['edit.selectAll', 'edit.duplicate', 'edit.forward', 'edit.front', 'edit.backward', 'edit.back', 'edit.resetRotation'];
/** The toast saying why a line wasn't deleted: one, however often Delete is pressed. */
const KEEPS_LINE = 'flow-board-keeps-line';

const KEEP_VIEW = () => {};
const FIT_ZOOM = { min: 0.6, max: 1 } as const;
/** How long the view takes to move: none when motion is reduced. */
const moving = () => motionDuration(tokenNumber('--motion-base'));
const ZOOM_FLOOR = 0.2;

/** What a step's node carries to draw it. */
interface StepData extends Record<string, unknown> {
  node: FlowBoardNode;
  color: string;
  held: HeldTally;
  destination: Destination | undefined;
  onGo(boardId: string): void;
  /** What a limit reads who holds its slots and who waits with. */
  reads: SheetReads;
  /**
   * While the board is edited: whether it is picked, why its last change wasn't saved, what its lines out that go
   * nowhere yet offer (none for a loose step), and whether a line being joined may end on it.
   */
  editing: { picked: boolean; problem: ShownProblem | undefined; ports: Ports | null; joinable: boolean } | null;
  /** What it shows live under what it is, and what the buttons there do; none on a step with a box of its own. */
  live?: StepLive & { actions: LiveActions };
  /** In no flow: drawn quiet, as it runs nothing until it is joined into one. */
  unwired?: boolean;
  /** Opened in place to edit: what its insides need. */
  open?: OpenBody;
  /** The tokens that light it with its path, and the one pointing at it lights. */
  path: string;
  pathKey: string;
}
interface LaneData extends Record<string, unknown> {
  lane: FlowLane;
  /** What its banner needs, for a draft on a board being edited. */
  draft: Draft | null;
  /** Whether the toolbar adds to it. */
  target: boolean;
  /** Why its last change wasn't saved, when about no one step. */
  problem: string | undefined;
  /** Whether its last change wasn't saved: that is what it has to fix. */
  toFix: boolean;
  /** Its versions, while the board is edited. */
  versions: (() => Promise<IntakeLogLine[]>) | null;
  /** Starts the guide at its first blank, while the board is edited. */
  onSetUp: (() => void) | null;
}
interface LineData extends Record<string, unknown> {
  flowId: string;
  graph: IntakeGraph;
  line: FlowBoardLine;
  color: string;
  picked: boolean;
  /** The tokens that light it with its path, and the one pointing at it lights. */
  path: string;
  pathKey: string;
  /** What it is called to a screen reader: its answer, and the steps it goes from and to. */
  name: string;
  /** While it is picked on a board being edited: joins it to the step dropped on instead, by its node's id. */
  onRejoin: ((nodeId: string) => void) | null;
}
/** What a step's line out that goes nowhere yet does from its +: add a step after it, or join it to one already there. */
interface Ports {
  onAdd(answer: string | null, kind: AddKind): void;
  onJoin(answer: string | null): void;
  /** Ends the line being joined on this step, when it may. */
  onJoinHere: (() => void) | null;
}
/** What a step opened in place draws its insides with. */
interface OpenBody {
  flow: IntakeFlow;
  change: FlowEditor['change'];
  onClose(): void;
  onDelete(): void;
  onHeight(height: number): void;
  reads: SheetReads;
  now: number | undefined;
}
/** A line out being joined to a step the user picks next. */
interface Joining {
  flowId: string;
  from: string;
  answer: string | null;
}
/** The toast that says a line is being joined, while it is. */
const JOINING = 'flow-board-joining';
type StepNode = Node<StepData, 'step'>;
/**
 * The line whose end is being dragged. By context, not in the nodes' data: a node drawn again loses its lines until it is
 * measured, and the ring being dragged with them.
 */
const LineDragging = createContext<{ drag: LineDrag | null; onDrag(drag: LineDrag | null): void }>({ drag: null, onDrag: () => {} });

type LaneNode = Node<LaneData, 'lane'>;
type LineEdge = Edge<LineData, 'line'>;
type FlowBoardNodes = StepNode | LaneNode;

/** Where each dragged step is drawn, by its node's id, until the layout is no longer `until` (null: its save isn't answered). */
const NONE_DRAGGED: ReadonlyMap<string, { at: IntakePlace; until: FlowBoardLayout | null }> = new Map();

function FlowBoardShown({ board, desk, world, mode, onMode, onOpenBoard, flows, held, problem, edit, live = NO_LIVE, loose: looseRead = NO_LOOSE, looseProblem = null, opened: openedFirst, followed: followedFirst, sheetReads, sheetNow, trackers = window.agentBoard.trackers, guided, onConnect, setUps = 0, asked, onAsked }: FlowBoardViewProps) {
  // A change that wasn't saved is drawn in place of its flow's graph, with why on the step it is about.
  const shown = useMemo(() => flows?.map((flow) => withUnsaved(flow, edit?.unsaved.get(flow.id)?.graph)) ?? [], [flows, edit?.unsaved]);
  const loose = looseRead ?? NO_LOOSE;
  const saved = useMemo(() => flowBoardLayout(shown, board.color, loose), [shown, board.color, loose]);
  const places = useMemo(() => drawnPlaces(saved), [saved]);
  const savedRef = useRef(saved);
  savedRef.current = saved;
  // Steps dragged, each drawn where it is with its lines and lane while it is dragged and its place saved, then until the
  // layout next changes: the saved place may come just after the save is answered.
  const [dragged, setDragged] = useState(NONE_DRAGGED);
  const dragging = useMemo(() => new Map([...dragged].filter(([, { until }]) => until === null || until === saved)), [dragged, saved]);
  // The step opened in place, drawn wider and as tall as its insides need, its neighbours moved to make room: never
  // saved as their places, which come from the layout with it closed.
  const [opened, setOpened] = useState<OpenedStep | null>(openedFirst ?? null);
  // How tall the open step measured, kept with which step it was, so a step opened next starts unmeasured.
  const [measured, setMeasured] = useState({ key: '', height: 0 });
  const openKey = opened === null ? '' : `${opened.flowId}:${opened.stepId}`;
  const openHeight = measured.key === openKey ? measured.height : 0;
  const setOpenHeight = useCallback((height: number) => setMeasured({ key: openKey, height }), [openKey]);
  const openedFlow = opened === null || edit === undefined ? undefined : shown.find((flow) => flow.id === opened.flowId);
  const closeSheet = useCallback(() => setOpened(null), []);
  const open = useMemo<OpenStep | undefined>(() => (opened === null || openedFlow === undefined ? undefined : { ...opened, height: openHeight }), [opened, openedFlow, openHeight]);
  const shows = useNeedsYouShows();
  const fullWorld = useMemo<FlowWorld>(() => ({ ...world, boardId: board.id, shows }), [world, board.id, shows]);
  const [reads] = useState(() => sheetReads ?? intakeReads());
  const { openHuddleBoard } = useContext(TileActionsContext);
  const liveNotes = useLiveNotes({ live: live.board, flows: shown, held, world: fullWorld, reads, canEdit: edit !== undefined, canConnect: onConnect !== undefined, now: sheetNow });
  // Each shut step whose change wasn't saved, or that is stuck or holds items, drawn with room for what it says: as an
  // open step is, never saved so. While another step is dragged there is none, as its neighbours stand where they are kept.
  const notes = useMemo<NoteRoom[]>(
    () => {
      const unsaved = [...(edit?.unsaved ?? [])].flatMap(([flowId, { problem: { stepId, title, text, fix } }]) =>
        stepId === null ? [] : [{ flowId, stepId, height: noteHeight(title, `${text} ${NOT_SAVED}`, fix === null ? 0 : 2) }],
      );
      const told = new Set(unsaved.map(noteKey));
      return [...unsaved, ...[...liveNotes.values()].filter((note) => !told.has(noteKey(note)))].filter((note) => openKey !== noteKey(note) && ![...dragging.keys()].some((id) => id !== noteKey(note)));
    },
    [edit?.unsaved, liveNotes, openKey, dragging],
  );
  const toFix = useMemo(() => new Set(edit?.unsaved.keys()), [edit?.unsaved]);
  const layout = useMemo(() => {
    const at = stepsIn(saved);
    let moved = { flows: shown, loose };
    for (const [id, { at: place }] of dragging) {
      const step = at.get(id);
      if (step !== undefined) moved = withMove(moved.flows, moved.loose, places, step, place);
    }
    return moved.flows === shown && open === undefined && notes.length === 0 ? saved : flowBoardLayout(moved.flows, board.color, moved.loose, open, notes);
  }, [saved, dragging, shown, loose, places, board.color, open, notes]);
  // A step opened from the start is picked too, as a click on it would.
  const [picked, setPicked] = useState<Picked | null>(openedFirst === undefined ? null : { flowId: openedFirst.flowId, step: openedFirst.stepId });
  // The flow the toolbar adds to: the first until one is picked, none once the canvas or a loose step is.
  const [target, setTarget] = useState<string | null | undefined>(undefined);
  const into = target === undefined ? layout.lanes[0] : layout.lanes.find((lane) => lane.flowId === target);
  // A join lasts while it can finish: the board edited, with Select, and its flow still on it.
  const [joinStarted, setJoining] = useState<Joining | null>(null);
  const [lineDrag, setLineDrag] = useState<LineDrag | null>(null);
  const lineDragging = useMemo(() => ({ drag: lineDrag, onDrag: setLineDrag }), [lineDrag]);
  /** The item whose trail is open beside the board, its way lit. */
  const [followed, setFollowed] = useState<Followed | null>(followedFirst ?? null);
  // Which of an open step's sheet and the trail was opened last: Esc closes that one.
  const [stepLast, setStepLast] = useState(false);
  useEffect(() => {
    if (openKey !== '') setStepLast(true);
  }, [openKey]);
  const follow = useCallback((flowId: string, itemId: string) => {
    setStepLast(false);
    setFollowed({ flowId, itemId });
  }, []);
  const unfollow = useCallback(() => setFollowed(null), []);
  // The followed item's way, until the view has been moved to show it.
  const [way, setWay] = useState<{ flowId: string; stepIds: string[] } | null>(null);
  const showWay = useCallback((flowId: string, stepIds: string[]) => setWay({ flowId, stepIds }), []);
  /** The path pointed at or tabbed to, by its key. */
  const [lit, setLit] = useState<string | null>(null);
  const joining = joinStarted !== null && edit !== undefined && mode !== 'hand' && shown.some((flow) => flow.id === joinStarted.flowId) ? joinStarted : null;
  useEffect(() => {
    if (joining === null && joinStarted !== null) setJoining(null);
  }, [joining, joinStarted]);
  const joinTo = useCallback(
    (to: string) => {
      if (joining === null || to === joining.from) return;
      edit?.change(joining.flowId, (graph) => joinSteps(graph, joining.from, to, joining.answer));
      setJoining(null);
    },
    [joining, edit],
  );
  const addNext = useCallback((flowId: string, from: string, answer: string | null, kind: AddKind) => edit?.change(flowId, (graph) => addAfter(graph, from, answer, kind)?.graph ?? null), [edit]);
  const toasts = useToast();
  // What a live note's buttons do, read as they are pressed so the steps aren't drawn again as it changes.
  const onWay = useRef<LiveActions['onWay']>(() => {});
  const liveActions = useMemo<LiveActions>(() => {
    const went = (going: Promise<unknown>, what: string) =>
      going.then(
        () => undefined,
        (error: unknown) => void toasts.show({ message: `Could not ${what}: ${ipcErrorMessage(error)}`, tone: 'error' }),
      );
    return {
      onFollow: follow,
      onWay: (...way) => onWay.current(...way),
      onLet: (item, { does, heldAt, version }) =>
        does === 'done' ? went(reads.done(item.itemId, heldAt, version), `mark ${item.title} done`) : went(reads.ok(item.itemId, heldAt, version), `let ${item.title} go on`),
      onDrop: (item) => went(reads.drop(item.itemId), `drop ${item.title}`),
    };
  }, [reads, toasts, follow]);
  const openBody = useMemo<OpenBody | undefined>(() => {
    if (edit === undefined || opened === null || openedFlow === undefined) return undefined;
    const { flowId, stepId } = opened;
    return {
      flow: openedFlow,
      change: edit.change,
      onClose: closeSheet,
      onDelete: () => {
        edit.change(flowId, (graph) => removeStep(graph, stepId));
        setOpened(null);
        setPicked(null);
        toasts.show({ message: 'Step deleted.', tone: 'success', action: { label: 'Undo', onClick: () => edit.undo() } });
      },
      onHeight: setOpenHeight,
      reads,
      now: sheetNow,
    };
  }, [edit, opened, openedFlow, closeSheet, toasts, reads, sheetNow, setOpenHeight]);
  // What the guide is on: the flow last made from the blank board, with the blanks it had to ask for until it is closed;
  // or, with `stepId`, a step clicked to change its setting, which goes back to those blanks, if any, as it closes.
  const [guide, setGuide] = useState<{ flowId: string; asked: Blank[] | null; stepId?: string } | null>(guided === undefined ? null : { flowId: guided.id, asked: blanksOf(guided.graph) });
  const setUp = useCallback((flowId: string, graph: IntakeGraph) => setGuide({ flowId, asked: blanksOf(graph) }), []);
  const drawnNodes = useMemo(
    () => drawn(layout, held, fullWorld, onOpenBoard, reads, { notes: liveNotes, actions: liveActions }, edit === undefined ? null : { edit, flows: shown, picked, target: into?.flowId, joining, addNext, joinFrom: setJoining, joinTo, setUp, opened: opened === null ? null : { ...opened, body: openBody } }),
    [layout, held, fullWorld, onOpenBoard, reads, liveNotes, liveActions, edit, shown, picked, into?.flowId, joining, addNext, joinTo, setUp, opened, openBody],
  );
  const { edges } = drawnNodes;
  // What is lit, while it is still drawn: deleted, or gone with an undo, it lights nothing and dims nothing.
  const litKey = lit !== null && drawnNodes.keys.has(lit) ? lit : null;
  // A node drawn again loses its ends, and its lines with them, until it is measured: while one is dragged, or a line's
  // end is, each is as it was.
  const keepEnds = dragging.size > 0 || lineDrag !== null;
  const nodes = useMemo(
    () => (!keepEnds ? drawnNodes.nodes : drawnNodes.nodes.map((node) => (node.type === 'step' ? { ...node, measured: { width: node.width, height: node.height } } : node))),
    [drawnNodes, keepEnds],
  );
  const steps = useMemo(() => stepsIn(layout), [layout]);
  const { setViewport, zoomIn, zoomOut } = useReactFlow();
  const flow = useStoreApi();
  const zoom = useStore((state) => state.transform[2]);
  const paneWidth = useStore((state) => state.width);

  const guideFlow = guide === null ? undefined : shown.find((each) => each.id === guide.flowId);
  const guiding = guide === null || guideFlow === undefined ? null : guide.stepId !== undefined ? guideOn(guideFlow.graph, guide.stepId) : guide.asked === null ? null : guideAt(guide.asked, guideFlow.graph);
  const guideStep = (flowId: string, stepId: string) => {
    // Already asked for: the count of blanks goes on.
    if (guide?.flowId === flowId && guiding !== null && guiding !== 'done' && 'n' in guiding && guiding.blank.stepId === stepId) return;
    const graph = shown.find((each) => each.id === flowId)?.graph;
    if (graph === undefined || guideOn(graph, stepId) === null) leaveStep();
    else setGuide({ flowId, stepId, asked: guide?.flowId === flowId ? guide.asked : null });
  };
  const leaveStep = () => setGuide((now) => (now?.stepId === undefined ? now : now.asked === null ? null : { flowId: now.flowId, asked: now.asked }));
  onWay.current = (flowId, stepId, way) => {
    if (way.does === 'link') void window.agentBoard.trackers.openLink(way.url).catch((error: unknown) => toasts.show({ message: `Could not open the link: ${ipcErrorMessage(error)}`, tone: 'error' }));
    else if (way.does === 'board') onOpenBoard(way.boardId);
    else if (way.does === 'raise') edit?.change(flowId, (graph) => raiseCap(graph, stepId, way.cap, way.to));
    else if (way.does === 'connect') onConnect?.();
    else {
      setTarget(flowId);
      setPicked({ flowId, step: stepId });
      const step = steps.get(`${flowId}:${stepId}`);
      if (way.does === 'open' && step !== undefined && opensSheet(step)) setOpened({ flowId, stepId });
      else guideStep(flowId, stepId);
    }
  };
  const guideBar = useRef<HTMLDivElement>(null);
  // A flow made from the blank board, shown whole once its lane is drawn.
  const [toShow, setToShow] = useState<string | null>(null);
  const start = async ({ name, flowName = name, graph }: FlowStart) => {
    const made = await edit?.addFlow(graph, graph.sources.length === 0 ? undefined : flowName);
    if (made === undefined) return;
    setTarget(made.id);
    setToShow(made.id);
    setGuide({ flowId: made.id, asked: blanksOf(made.graph) });
  };

  const fit = useCallback(
    (rect: Rect | null, duration?: number) => {
      const { width, height } = flow.getState();
      if (rect === null || width === 0 || height === 0) return;
      const bar = tokenNumber('--island-height');
      // Clear of the guide too, which sits over the islands at the foot.
      const foot = bar + (guideBar.current?.offsetHeight ?? 0);
      const room = fitPadding({ inset: tokenNumber('--island-inset'), bar, foot, margin: tokenNumber('--space-6') });
      void setViewport(fitViewport(rect, { width, height }, room, FIT_ZOOM), { duration });
    },
    [flow, setViewport],
  );
  // Fit once, when the canvas has a size and the flows and loose steps are read.
  const read = flows !== null && (looseRead !== null || looseProblem !== null);
  const fitted = useRef(false);
  // A step opened from the start is fitted at its own size, once it has been measured.
  const measuring = openedFirst !== undefined && open !== undefined && openHeight === 0 && layout.lanes.some((lane) => lane.flowId === open.flowId && lane.nodes.some((node) => node.id === open.stepId));
  useEffect(() => {
    if (fitted.current || paneWidth === 0 || !read || measuring) return;
    fitted.current = true;
    fit(layout.bounds);
  }, [paneWidth, read, layout.bounds, fit, measuring]);

  // After the first fit, or that would move the view off the way again.
  useEffect(() => {
    if (way === null || !fitted.current) return;
    setWay(null);
    const steps = layout.lanes.find((lane) => lane.flowId === way.flowId)?.nodes.filter((node) => way.stepIds.includes(node.id)) ?? [];
    const { width, height, transform } = flow.getState();
    const inset = tokenNumber('--island-inset');
    const bar = tokenNumber('--island-height');
    const margin = tokenNumber('--space-6');
    const room = fitPadding({ inset, bar, foot: bar, margin });
    const panel = Math.min(tokenNumber('--size-flow-trail'), width - 2 * inset);
    const [x, y, zoom] = transform;
    const view = trailViewport(steps, { x, y, zoom }, { width, height }, { ...room, right: room.right + inset + panel }, ZOOM_FLOOR);
    if (view !== null) void setViewport(view, { duration: moving() });
  }, [way, paneWidth, read, measuring, layout.lanes, flow, setViewport]);

  useEffect(() => {
    const lane = toShow === null ? undefined : layout.lanes.find((each) => each.flowId === toShow);
    if (lane === undefined) return;
    fit(lane, moving());
    setToShow(null);
  }, [toShow, layout.lanes, fit]);

  // Only while it is drawn, and the board can be edited.
  const current = useMemo(() => (edit === undefined ? null : stillPicked(picked, layout)), [edit, picked, layout]);
  /** Takes the picked step or line out of its flow. */
  const remove = useCallback(() => {
    if (edit === undefined || current === null) return;
    if ('step' in current && current.flowId === LOOSE_FLOW) {
      const step = steps.get(`${LOOSE_FLOW}:${current.step}`);
      if (step !== undefined) edit.removeLoose(step);
    } else if ('step' in current) edit.change(current.flowId, (graph) => removeStep(graph, current.step));
    else edit.change(current.flowId, (graph) => removeLine(graph, current.from, current.answer));
    setPicked(null);
    if ('step' in current) setOpened(null);
  }, [edit, current, steps]);

  // Undo, redo, delete, Select and Hand are this board's while it is shown, not the board's beneath it: its keys, and
  // the Edit menu, which presses them.
  useMenuBarWhen('flowBoard', true);
  useMenuBarWhen('flowPicked', current !== null);
  useMenuBarWhen('history', edit !== undefined);
  const keys = useRef({ edit, remove, current, onMode, toasts });
  keys.current = { edit, remove, current, onMode, toasts };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const now = keys.current;
      const does = flowBoardKey(event, { typing: isTyping(event) || inOverlay(), sheet: inSheet(event.target), picked: now.current });
      if (does === undefined) return;
      if (does === 'undo' || does === 'redo') now.edit?.[does]();
      else if (does === 'remove') now.remove();
      else if (does === 'explain') now.toasts.show({ id: KEEPS_LINE, tone: 'info', message: 'A source or limit keeps its one line: draw it to another step instead' });
      else now.onMode(does);
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  // Asked from another board: shown once its flow is read, and only once, so coming back later shows the board as it was
  // left. A flow since deleted has nothing to show.
  useEffect(() => {
    if (asked === undefined || flows === null) return;
    if (flows.some(({ id }) => id === asked.flowId)) {
      if ('itemId' in asked) {
        setStepLast(false);
        setFollowed({ flowId: asked.flowId, itemId: asked.itemId, ...(asked.whole === true ? { whole: true } : {}) });
      } else {
        setPicked({ flowId: asked.flowId, step: asked.stepId });
        setTarget(asked.flowId);
      }
    }
    onAsked?.();
  }, [asked, flows, onAsked]);

  // While a line is joined, a toast says so with a way out, and Esc stops it before any other key of the board's.
  useEffect(() => {
    if (joining === null) return;
    const stop = () => setJoining(null);
    toasts.show({ id: JOINING, tone: 'info', message: 'Pick the step this line goes to', persistent: true, dismissible: false, action: { label: 'Stop', onClick: stop } });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      stop();
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      toasts.dismiss(JOINING);
    };
  }, [joining, toasts]);

  // The board beneath has keys of its own for what it has selected: none of them reach it while this board is shown. Kept
  // on the way up, not in capture, so a session window, which takes ⌘[ and ⌘] in capture, keeps them.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (BOARD_KEYS.some((id) => pressed(id, event))) event.stopPropagation();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const ends = useCallback(
    (connection: Connection) => {
      const from = steps.get(connection.source);
      const to = steps.get(connection.target);
      if (from === undefined || to === undefined || (from.flowId === to.flowId && from.id === to.id)) return null;
      // Steps join within their flow, or a loose one into the other's; two flows never join.
      return from.flowId === to.flowId || from.flowId === LOOSE_FLOW || to.flowId === LOOSE_FLOW ? { from, to } : null;
    },
    [steps],
  );
  const connect = useCallback(
    (connection: Connection) => {
      const joined = ends(connection);
      if (edit === undefined || joined === null) return;
      const { from, to } = joined;
      const answer = connection.sourceHandle ?? null;
      if (from.flowId !== LOOSE_FLOW && from.flowId === to.flowId) {
        edit.change(from.flowId, (graph) => joinSteps(graph, from.id, to.id, answer));
        return;
      }
      // Two loose steps make a flow of their own, which the toolbar then adds to.
      void edit.join([from, to], answer, places).then((made) => made !== undefined && setTarget(made.id));
    },
    [edit, ends, places],
  );
  const add = (kind: AddKind) => {
    if (edit === undefined) return;
    if (into !== undefined) {
      edit.change(into.flowId, (graph) => addStep(graph, kind).graph);
      return;
    }
    // In no flow: where the user is looking, each a little past the one before.
    const { width, height, transform } = flow.getState();
    const [x, y, scale] = transform;
    const stagger = (layout.loose.length % 5) * ADD_STAGGER;
    edit.addLoose(kind, { x: Math.round((width / 2 - x) / scale) + stagger, y: Math.round((height / 2 - y) / scale) + stagger });
  };
  const adds: FlowAdds | undefined =
    edit === undefined
      ? undefined
      : {
          into: into?.name,
          blocked: !read || (into === undefined && looseRead === null),
          problem: looseProblem,
          onAdd: add,
          onNewFlow: () => void edit.addFlow().then((made) => made !== undefined && setTarget(made.id)),
        };
  // Hand pans from a step or lane too: nothing is dragged, joined or picked.
  const hand = mode === 'hand';
  const editing = edit !== undefined && !hand;
  const drawAt = (id: string, at: IntakePlace) => setDragged((now) => new Map(now).set(id, { at, until: null }));
  /** Saves where a dragged step was left; one that wasn't saved goes back. */
  const placed = (id: string, at: IntakePlace) => {
    const step = stepsIn(saved).get(id);
    if (edit === undefined || step === undefined) return;
    const place = { x: Math.round(at.x), y: Math.round(at.y) };
    drawAt(id, place);
    void edit.move(step, place, places).then((went) =>
      setDragged((now) => {
        // Dragged again since: that drag's save settles it.
        if (now.get(id)?.at !== place) return now;
        const after = new Map(now);
        if (went) after.set(id, { at: place, until: savedRef.current });
        else after.delete(id);
        return after;
      }),
    );
  };

  const counts = useMemo(() => lineCounts(live.board), [live.board]);
  const stuck = layout.lanes.flatMap((lane) => lane.nodes.filter((node) => liveNotes.get(nodeId(node))?.stuck != null));

  return (
    <div
      className="flow-board"
      data-testid="flow-board"
      data-editing={editing || undefined}
      data-joining={joining !== null || lineDrag !== null || undefined}
      data-hand={hand || undefined}
      data-lit={litKey !== null || undefined}
      // Pointing at, or tabbing to, a step, a line or an answer lights its path; leaving clears it.
      onPointerOver={(event) => setLit(keyAt(event.target))}
      onPointerLeave={() => setLit(null)}
      onFocus={(event) => setLit(keyAt(event.target))}
      onBlur={() => setLit(null)}
      // The main board's own handlers (a note on a double-click, drops, its menu) are under this one: nothing here reaches them.
      onDoubleClick={(event) => event.stopPropagation()}
      onDragOver={(event) => event.stopPropagation()}
      onDrop={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      {litKey !== null && <style>{litRule(litKey)}</style>}
      <LineCounts value={counts}>
      <LineDragging value={lineDragging}>
        <ReactFlow<FlowBoardNodes, LineEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          nodesDraggable={editing}
          onNodesChange={(changes) => {
            // The drop's own change is left to onNodeDragStop, which saves it.
            for (const change of changes) if (change.type === 'position' && change.position !== undefined && change.dragging === true) drawAt(change.id, change.position);
          }}
          // Its neighbours stand where the open step pushed them, not where they are kept: one dragged closes it first.
          onNodeDragStart={(_event, node) => opened !== null && node.id !== `${opened.flowId}:${opened.stepId}` && setOpened(null)}
          onNodeDragStop={(_event, node) => node.type === 'step' && placed(node.id, node.position)}
          nodesConnectable={editing}
          // A click on an out end opens what can come next, or does nothing: a line is drawn by dragging from it.
          connectOnClick={false}
          elementsSelectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          deleteKeyCode={null}
          onConnect={connect}
          isValidConnection={(connection) => ends(connection as Connection) !== null}
          onNodeClick={(_event, node) => {
            if (!editing) return;
            if (joining !== null) {
              const to = node.type === 'step' ? (node.data as StepData).node : undefined;
              if (to?.flowId === joining.flowId) joinTo(to.id);
              return;
            }
            const flowId = node.type === 'lane' ? (node.data as LaneData).lane.flowId : (node.data as StepData).node.flowId;
            setTarget(flowId === LOOSE_FLOW ? null : flowId);
            setPicked(node.type === 'step' ? { flowId, step: (node.data as StepData).node.id } : null);
            const step = node.type === 'step' ? (node.data as StepData).node : undefined;
            // A loose step is set up once it is in a flow: its sheet saves to one.
            const inFlow = step !== undefined && flowId !== LOOSE_FLOW;
            setOpened(inFlow && opensSheet(step) ? { flowId, stepId: step.id } : null);
            // A source or an end has no sheet: the guide asks for its one setting.
            if (inFlow && !opensSheet(step)) guideStep(flowId, step.id);
            else leaveStep();
          }}
          onEdgeClick={(_event, edge) => {
            const line = edge.data?.line;
            const from = steps.get(edge.source);
            if (!editing || line === undefined || from === undefined) return;
            setTarget(from.flowId);
            setPicked({ flowId: from.flowId, from: line.from, answer: line.answer });
          }}
          onPaneClick={() => {
            setJoining(null);
            if (hand) return;
            setTarget(null);
            setPicked(null);
            setOpened(null);
            leaveStep();
          }}
          zoomOnDoubleClick={false}
          panOnScroll
          panOnScrollMode={PanOnScrollMode.Free}
          zoomOnScroll={false}
          zoomOnPinch
          panOnDrag
          minZoom={ZOOM_FLOOR}
          proOptions={{ hideAttribution: true }}
        >
          <BoardBackdrop gap={desk.gap} size={desk.size} />
          <LiveChips live={live} layout={layout} onFollow={follow} />
        </ReactFlow>
      </LineDragging>
      </LineCounts>
      {followed !== null && shown.some(({ id }) => id === followed.flowId) && (
        <TrailSheet
          key={`${followed.flowId}:${followed.itemId}`}
          flowId={followed.flowId}
          itemId={followed.itemId}
          onTop={joining === null && (open === undefined || !stepLast)}
          lanes={layout.lanes}
          drafts={shown.filter((each) => each.draft !== null)}
          hasAgent={(sessionId) => world.agents.some((agent) => agent.sessionId === sessionId)}
          onOpenHuddle={openHuddleBoard}
          onClose={unfollow}
          onWay={followed.whole === true ? KEEP_VIEW : showWay}
          reads={reads}
        />
      )}
      <FlowToolbar mode={mode} onMode={onMode} adds={adds} />
      {looseProblem !== null && layout.lanes.length > 0 && (
        <Island className="flow-board-loose-problem" role="alert">
          Could not read the steps in no flow: {looseProblem}
        </Island>
      )}
      {read &&
        layout.lanes.length === 0 &&
        layout.loose.length === 0 &&
        (problem !== null || looseProblem !== null ? (
          <div className="flow-board-empty">
            <EmptyState title={problem !== null ? 'Could not read the flows' : 'Could not read the steps in no flow'}>{problem ?? looseProblem}</EmptyState>
          </div>
        ) : (
          <FlowBoardBlank onStart={edit === undefined ? undefined : start} trackers={trackers} setUps={setUps} onConnect={onConnect} />
        ))}
      {guide !== null && guiding !== null && edit !== undefined && (
        <FlowGuide bar={guideBar} flowId={guide.flowId} at={guiding} world={fullWorld} trackers={trackers} setUps={setUps} change={(make) => edit.change(guide.flowId, make)} onConnect={onConnect} onClose={guide.stepId === undefined ? () => setGuide(null) : leaveStep} />
      )}
      <Island className="island-bottom-left flow-board-foot" data-testid="flow-board-foot" role="group" aria-label="Flows and what needs you">
        <FlowsMenu
          lanes={layout.lanes}
          held={held}
          stuck={stuck.length}
          onStuck={() => fit(stuck[0] ?? null, moving())}
          toFix={toFix}
          onFit={(lane) => fit(lane, moving())}
          onHeld={() => void heldPlace(layout.lanes, held, reads.stoppedAt).then((place) => fit(place, moving()))}
        />
      </Island>
      <Island className="island-bottom-right flow-board-zoom" role="toolbar" aria-label="Zoom">
        <IconButton icon={<Minus />} aria-label="Zoom out" onClick={() => void zoomOut({ duration: moving() })} />
        <span className="flow-board-zoom-level" data-testid="flow-board-zoom">{`${Math.round(zoom * 100)}%`}</span>
        <IconButton icon={<Plus />} aria-label="Zoom in" onClick={() => void zoomIn({ duration: moving() })} />
        <IslandSeparator />
        <IconButton icon={<Maximize />} aria-label="Fit every flow" onClick={() => fit(layout.bounds, moving())} />
      </Island>
    </div>
  );
}

/** `flow` with `graph`, a change to it that wasn't saved, in place of its own. */
const withUnsaved = (flow: IntakeFlow, graph: IntakeGraph | undefined): IntakeFlow => (graph === undefined ? flow : { ...flow, graph });

/** Every step of `layout`, loose ones too, by its node's id. */
const stepsIn = (layout: FlowBoardLayout) => new Map([...layout.lanes.flatMap((lane) => lane.nodes), ...layout.loose].map((node) => [nodeId(node), node] as const));

/** A lane's colour, as the variable its name, steps and lines read. */
const laneStyle = (color: string) => ({ '--lane-color': color }) as CSSProperties;

/** What `drawn` needs to draw a board being edited. */
interface Editing {
  edit: FlowEditor;
  flows: readonly IntakeFlow[];
  picked: Picked | null;
  /** The flow the toolbar adds to. */
  target: string | undefined;
  /** The line out being joined to the step picked next, if one is. */
  joining: Joining | null;
  addNext(flowId: string, from: string, answer: string | null, kind: AddKind): void;
  joinFrom(joining: Joining): void;
  /** Ends the line being joined on `to`. */
  joinTo(to: string): void;
  /** Starts the guide at the first blank of `graph`, the flow's. */
  setUp(flowId: string, graph: IntakeGraph): void;
  /** The step opened in place, with what its insides need. */
  opened: (OpenedStep & { body: OpenBody | undefined }) | null;
}

/**
 * The lanes as React Flow's nodes and edges: each lane's name, or its outline and banner for a draft, beneath its steps,
 * then its lines.
 */
function drawn({ lanes, loose }: FlowBoardLayout, held: HeldItems, world: FlowWorld, onGo: (boardId: string) => void, reads: SheetReads, live: { notes: ReadonlyMap<string, LiveNote>; actions: LiveActions }, editing: Editing | null): { nodes: FlowBoardNodes[]; edges: LineEdge[]; keys: Set<string> } {
  const nodes: FlowBoardNodes[] = [];
  const edges: LineEdge[] = [];
  const loosePicked = editing?.picked?.flowId === LOOSE_FLOW ? editing.picked : null;
  for (const node of loose) {
    const stepEditing = editing === null ? null : { picked: loosePicked !== null && 'step' in loosePicked && loosePicked.step === node.id, problem: undefined, ports: null, joinable: false };
    nodes.push({ id: nodeId(node), type: 'step', position: { x: node.x, y: node.y }, width: node.width, height: node.height, data: { node, color: LOOSE_COLOR, held: NO_HELD, destination: undefined, onGo, reads, editing: stepEditing, unwired: true, path: stepKey(LOOSE_FLOW, node.id), pathKey: stepKey(LOOSE_FLOW, node.id) } });
  }
  for (const lane of lanes) {
    const flow = editing?.flows.find((each) => each.id === lane.flowId);
    const problem = editing?.edit.unsaved.get(lane.flowId)?.problem;
    const picked = editing?.picked?.flowId === lane.flowId ? editing.picked : null;
    const at = lane.draft ? lane : lane.head;
    nodes.push({
      id: `lane:${lane.flowId}`,
      type: 'lane',
      draggable: false,
      position: { x: at.x, y: at.y },
      width: at.width,
      height: at.height,
      zIndex: -1,
      // Only what it draws takes a click: the rest is empty board.
      style: { pointerEvents: 'none' },
      data: {
        lane,
        draft: editing === null || flow?.draft == null ? null : { flow, blocked: keepBlocked(problem), onKeep: () => editing.edit.keep(flow.id), onDiscard: () => editing.edit.discard(flow.id) },
        target: editing !== null && editing.target === lane.flowId,
        problem: problem?.stepId === null ? problemLine(problem) : undefined,
        toFix: problem !== undefined,
        versions: editing === null ? null : () => editing.edit.versions(lane.flowId),
        onSetUp: editing === null ? null : () => editing.setUp(lane.flowId, lane.graph),
      },
    });
    const waiting = heldTally(new Map([[lane.flowId, held.get(lane.flowId) ?? []]]));
    const paths = lanePaths(lane);
    for (const node of lane.nodes) {
      const destination = 'outcome' in node ? destinationOf(node.outcome, world) : undefined;
      const joinable = editing?.joining?.flowId === lane.flowId && takesLineFrom(node, editing.joining.from, lane.graph);
      const ports: Ports | null =
        editing === null
          ? null
          : {
              onAdd: (answer, kind) => editing.addNext(lane.flowId, node.id, answer, kind),
              onJoin: (answer) => editing.joinFrom({ flowId: lane.flowId, from: node.id, answer }),
              onJoinHere: joinable ? () => editing.joinTo(node.id) : null,
            };
      const stepEditing = editing === null ? null : { picked: picked !== null && 'step' in picked && picked.step === node.id, problem: problem?.stepId === node.id && ports !== null ? shownProblem(problem, node, ports, () => editing!.edit.change(lane.flowId, (graph) => problem.fix && joinYourOk(graph, problem.fix))) : undefined, ports, joinable };
      const open = editing?.opened?.flowId === lane.flowId && editing.opened.stepId === node.id ? editing.opened.body : undefined;
      const note = live.notes.get(nodeId(node));
      const stepLive = note === undefined || stepEditing?.problem !== undefined ? undefined : { stuck: note.stuck, held: note.held, gone: note.gone, actions: live.actions };
      nodes.push({ id: nodeId(node), type: 'step', position: { x: node.x, y: node.y }, width: node.width, height: node.height, data: { node, live: stepLive, color: lane.color, held: waiting, destination, onGo, reads, editing: stepEditing, open, path: paths.steps.get(node.id) ?? '', pathKey: stepKey(lane.flowId, node.id) } });
    }
    for (const line of lane.lines) {
      const linePicked = picked !== null && 'from' in picked && picked.from === line.from && picked.answer === line.answer;
      const named = (id: string) => {
        const step = lane.nodes.find((node) => node.id === id);
        return step === undefined ? id : shownName(step);
      };
      edges.push({
        id: `${lane.flowId}:${line.id}`,
        type: 'line',
        source: `${lane.flowId}:${line.from}`,
        target: `${lane.flowId}:${line.to}`,
        // A decider's line leaves from its own answer's end, one line per answer.
        ...(line.answer !== null ? { sourceHandle: line.answer } : {}),
        data: { flowId: lane.flowId, graph: lane.graph, line, color: lane.color, picked: linePicked, path: paths.lines.get(line.id) ?? '', pathKey: lineKey(lane.flowId, line.from, line.answer), name: `${line.answer === null ? 'The line' : `The ${line.answer} line`} from ${named(line.from)} to ${named(line.to)}`, onRejoin: linePicked && editing !== null ? (id) => rejoin(editing.edit, lane, line, id) : null },
      });
    }
  }
  // What pointing at or tabbing to may light: each step and line drawn, by its token.
  const keys = new Set([...nodes.flatMap((node) => (node.type === 'step' ? [node.data.pathKey] : [])), ...edges.map((edge) => edge.data!.pathKey)]);
  return { nodes, edges, keys };
}

/** `problem` as the box on `node` shows it: its fix joins the lines it is about, or offers what the first one's + would. */
const shownProblem = ({ title, text, fix }: SaveProblem, node: FlowBoardNode, ports: Ports, onYourOk: () => void): ShownProblem => {
  const answer = fix?.answers[0] ?? null;
  return { title, text, fix: fix === null ? null : { onYourOk, entries: entriesAfter(node, answer, ports), label: nextLabel(node, answer), pick: pickLabel(fix) } };
};

const noteKey = ({ flowId, stepId }: NoteRoom) => `${flowId}:${stepId}`;
const nodeId = (node: FlowBoardNode) => `${node.flowId}:${node.id}`;

/** A flow's name and how it stands, above its first step; a draft's in the banner of the outline round its steps. */
function LaneHead({ data }: NodeProps<LaneNode>) {
  const { lane, draft, target, problem, toFix, versions, onSetUp } = data;
  const status = laneStatus(lane, useUsagePause(lane.boardId, flowHarnesses(lane.graph, usePrefabs())));
  const head = (
    <div className="flow-board-lane" style={laneStyle(lane.color)} data-target={target || undefined} data-testid="flow-board-lane">
      <span className="flow-board-lane-head">
        <span className="flow-board-lane-name" title={lane.name}>
          {lane.name}
        </span>
        {status.state === 'unset' && onSetUp !== null ? (
          <button
            type="button"
            className="flow-board-lane-status nodrag nopan"
            data-status={status.state}
            title="Fill in what this flow still needs"
            onClick={(event) => {
              // The guide's field takes focus only from no one.
              event.currentTarget.blur();
              onSetUp();
            }}
          >
            {status.text}
          </button>
        ) : (
          <span className="flow-board-lane-status" data-status={status.state}>
            {status.text}
          </span>
        )}
        {toFix && <span className="flow-board-lane-to-fix">{TO_FIX}</span>}
        {versions !== null && (
          <Popover aria-label={`${lane.name}'s versions`} content={<VersionList versions={versions} />}>
            <IconButton icon={<History />} size="xs" className="flow-board-versions nodrag" aria-label={`${lane.name}'s versions`} />
          </Popover>
        )}
      </span>
      {problem !== undefined && (
        <span className="flow-board-lane-problem" role="alert">
          Not saved: {problem}
        </span>
      )}
    </div>
  );
  if (!lane.draft) return head;
  return (
    <div className="flow-board-draft" data-testid="flow-board-draft">
      {draft === null ? head : <DraftBanner draft={draft}>{head}</DraftBanner>}
      {/* The banner grows up from the steps, which stay where they are. */}
      <span style={{ height: lane.height - lane.room }} />
    </div>
  );
}

/** Who made, saved and kept each of a flow's versions, newest first, read as it opens. */
function VersionList({ versions }: { versions: () => Promise<IntakeLogLine[]> }) {
  const [lines, setLines] = useState<IntakeLogLine[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    versions().then(
      (read) => live && setLines(read),
      (error: unknown) => live && setFailed(error instanceof Error ? error.message : String(error)),
    );
    return () => {
      live = false;
    };
  }, [versions]);
  return (
    <div className="flow-board-version-list">
      <SectionLabel>Versions</SectionLabel>
      {failed !== null ? (
        <p className="flow-board-version-quiet">Could not read them: {failed}</p>
      ) : lines === null ? (
        <p className="flow-board-version-quiet">Reading…</p>
      ) : lines.length === 0 ? (
        <p className="flow-board-version-quiet">None saved yet</p>
      ) : (
        <ol>
          {lines.map((line) => (
            <li key={line.id}>
              <span>{line.detail.charAt(0).toUpperCase() + line.detail.slice(1)}</span>
              <time dateTime={line.at}>{new Date(line.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * The ends a line joins: unseen while the board is read-only. While it is edited each line out has its end, level with
 * its answer's row, to drag a line from; one that goes nowhere yet is a +, which opens what can come next.
 */
function Ends({ node, color, editing }: { node: FlowBoardNode; color: string; editing: StepData['editing'] }) {
  return (
    <>
      {node.kind !== 'source' && <Handle type="target" position={Position.Left} isConnectable={editing !== null} className="flow-board-handle flow-board-handle-in" style={{ top: inEndOf(node) }} />}
      {node.outs.map((out) =>
        editing?.ports != null && out.to === null ? (
          <PlusEnd key={out.answer ?? ''} node={node} out={out} color={color} ports={editing.ports} />
        ) : (
          <Handle
            key={out.answer ?? ''}
            id={out.answer ?? undefined}
            type="source"
            position={Position.Right}
            isConnectable={editing !== null}
            className="flow-board-handle"
            data-path-key={lineKey(node.flowId, node.id, out.answer)}
            tabIndex={editing === null ? undefined : 0}
            aria-label={editing === null ? undefined : `${out.answer ?? shownName(node)}: draw its line, or press Enter to join it to a step`}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || editing?.ports == null) return;
              event.preventDefault();
              event.stopPropagation();
              editing.ports.onJoin(out.answer);
            }}
            title={out.answer === null ? undefined : `Draw the ${out.answer} line`}
            style={{ ...laneStyle(color), top: out.y }}
          />
        ),
      )}
    </>
  );
}

/** The kind of step `node` is, as the next one after it is picked by. */
const stepKind = (node: FlowBoardNode) => (node.kind === 'source' ? node.source.kind : 'decider' in node ? node.decider.kind : 'limit');

/** What can come after `node`'s line for `answer`, as a menu's rows, and what that menu is called. */
const entriesAfter = (node: FlowBoardNode, answer: string | null, ports: Ports) =>
  nextEntries(likelyNext(stepKind(node)), (kind) => ports.onAdd(answer, kind), () => ports.onJoin(answer), node.kind === 'router');
const nextLabel = (node: FlowBoardNode, answer: string | null) => `${answer ?? shownName(node)}: what next?`;

/** A line out that goes nowhere yet: a + on a short dashed stub, to drag a line from or to open what can come next. */
function PlusEnd({ node, out, color, ports }: { node: FlowBoardNode; out: FlowOut; color: string; ports: Ports }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const open = () => {
    const box = end.current?.getBoundingClientRect();
    if (box !== undefined) setAt({ x: box.right, y: box.top + box.height / 2 });
  };
  const close = () => {
    setAt(null);
    end.current?.focus({ preventScroll: true });
  };
  const label = out.answer ?? shownName(node);
  const counts = useContext(LineCounts);
  const clears = plusClears(node.outs.map(({ answer }) => answer), out.answer, (answer) => counts.get(lineKey(node.flowId, node.id, answer)) ?? 0);
  return (
    <>
      <Handle
        ref={end}
        id={out.answer ?? undefined}
        type="source"
        position={Position.Right}
        isConnectable
        className="flow-board-handle flow-board-plus nodrag"
        role="button"
        tabIndex={0}
        aria-label={`${label}: add the next step`}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        data-open={at !== null || undefined}
        data-clears={clears ?? undefined}
        title="Add the next step, or drag to a step"
        style={{ ...laneStyle(color), top: out.y }}
        onClick={(event) => {
          event.stopPropagation();
          open();
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          open();
        }}
      >
        <Plus aria-hidden />
      </Handle>
      {at !== null && (
        // A pick is the menu's own: kept from the step, which a click would open.
        <span onClick={(event) => event.stopPropagation()}>
          <ContextMenu
            at={at}
            label={nextLabel(node, out.answer)}
            head={nextLabel(node, out.answer)}
            entries={entriesAfter(node, out.answer, ports)}
            onClose={close}
          />
        </span>
      )}
    </>
  );
}

function Step({ data, id }: NodeProps<StepNode>) {
  const { node, color, editing, unwired, open, live } = data;
  // With no room made for it (another step is being dragged), a live note is not drawn.
  const noted = live !== undefined && open === undefined && node.note !== undefined;
  // Its ends move as its answer rows do: React Flow measures them again. Not as it is first drawn, when React Flow
  // measures it anyway: each call restyles the whole page, and a board of steps would hold the window still for seconds.
  const updateEnds = useUpdateNodeInternals();
  const edited = editing !== null;
  const ends = `${edited}:${node.outs.map((out) => `${out.answer}:${out.y}:${out.to === null}`).join()}`;
  const measuredEnds = useRef(ends);
  const problem = editing?.problem;
  useEffect(() => {
    if (measuredEnds.current === ends) return;
    measuredEnds.current = ends;
    updateEnds(id);
  }, [updateEnds, id, ends]);
  // While a line is joined, a step it may end on takes Enter as a click would.
  const joinHere = editing?.ports?.onJoinHere ?? null;
  const { drag } = useContext(LineDragging);
  const takes = drag !== null && takesDrop(node, drag);
  return (
    <>
      <div
        className="flow-board-step"
        data-kind={node.kind}
        data-path={data.path}
        data-path-key={data.pathKey}
        style={{ ...laneStyle(color), '--note': `${node.note ?? 0}px` } as CSSProperties}
        data-unwired={unwired || undefined}
        title={unwired ? 'In no flow: it runs nothing until you join it to a step' : undefined}
        data-picked={editing?.picked || undefined}
        data-open={open !== undefined || undefined}
        data-problem={problem !== undefined || undefined}
        data-stuck={(live !== undefined && live.stuck !== null) || undefined}
        // Your OK's rows are in its own card; on any other step what is live goes under it.
        data-noted={noted ? (node.kind === 'hold' ? 'inside' : 'under') : undefined}
        data-joinable={editing?.joinable || takes || undefined}
        data-drop={(takes && drag.over === id) || undefined}
        data-testid="flow-board-step"
        // Tabbed to, as pointed at, it lights its path; while a line is joined, Enter joins it here.
        role={joinHere === null ? 'group' : 'button'}
        tabIndex={0}
        aria-label={joinHere === null ? shownName(node) : `Join the line to ${shownName(node)}`}
        onKeyDown={
          joinHere === null
            ? undefined
            : (event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                event.stopPropagation();
                joinHere();
              }
        }
      >
        {open === undefined ? <StepBody data={data} /> : <StepSheet flow={open.flow} stepId={node.id} outs={node.outs} change={open.change} onClose={open.onClose} onDelete={open.onDelete} reads={open.reads} now={open.now} onHeight={open.onHeight} problem={problem && <StepProblem problem={problem} />} />}
      </div>
      {node.kind === 'hold' && data.held.count > 0 && (
        <span className="flow-board-held-count" data-path={data.path} role="img" aria-label={`${heldNumber(data.held)} waiting for your approval`}>
          {heldNumber(data.held)}
        </span>
      )}
      <Ends node={node} color={color} editing={editing} />
      {problem !== undefined && open === undefined && <StepProblem problem={problem} className="flow-board-step-note" style={{ top: 2 * inEndOf(node) }} />}
      {noted && <LiveNotes flowId={node.flowId} stepId={node.id} live={live} actions={live.actions} top={2 * inEndOf(node)} inside={node.kind === 'hold'} />}
    </>
  );
}

/** A card's kind with its mark, and its name under it, wrapped onto as many lines as it needs. */
function CardHead({ icon: Icon, kind, name }: { icon: LucideIcon; kind: string; name: string }) {
  return (
    <span className="flow-board-card-title">
      <span className="flow-board-card-head">
        <Icon aria-hidden />
        <span className="flow-board-card-kind">{kind}</span>
      </span>
      <span className="flow-board-card-name">{name}</span>
    </span>
  );
}

/** A decider's answers, a row each, kept to its card's bottom: each line out leaves level with its row. */
function AnswerRows({ node, texts }: { node: FlowBoardNode; texts?: ReadonlyMap<string | null, string> }) {
  return (
    <span className="flow-board-answer-rows">
      {node.outs.map((out) => {
        const text = texts?.get(out.answer);
        return (
          <span key={out.answer} className="flow-board-answer-row" data-loose={out.to === null || undefined} data-path-key={out.to === null ? undefined : lineKey(node.flowId, node.id, out.answer)}>
            <span className="flow-board-answer">{out.answer}</span>
            {text !== undefined && <code>{text}</code>}
          </span>
        );
      })}
    </span>
  );
}

/** A limit's card, read again a moment after its flow's items move. */
function LimitBody({ node, reads }: { node: Extract<FlowBoardNode, { kind: 'limit' }>; reads: SheetReads }) {
  const [moved] = useMoved(reads, node.flowId, RECOUNT_MS);
  // A loose limit is in no flow, so it holds nothing.
  const { value: limits } = useRead(`${node.flowId}:${moved}`, () => (node.flowId === LOOSE_FLOW ? Promise.resolve([]) : reads.limits(node.flowId)));
  return (
    <>
      <CardHead icon={Gauge} kind="Limit" name={node.name} />
      <LimitLines config={node.limit.config} state={limits?.find((limit) => limit.nodeId === node.id)} />
    </>
  );
}

export function StepBody({ data }: { data: StepData }): ReactNode {
  const { node, destination, onGo } = data;
  switch (node.kind) {
    case 'source': {
      const Icon = SOURCE_ICONS[node.source.kind];
      return (
        <>
          <span className="flow-board-pill-mark">
            <Icon aria-hidden />
          </span>
          <span className="flow-board-pill-text">
            <span className="flow-board-pill-name">{node.name || SOURCE_NAMES[node.source.kind]}</span>
            <span className="flow-board-pill-line">{sourceLine(node.source)}</span>
          </span>
        </>
      );
    }
    case 'rule':
    case 'router':
      return (
        <>
          <CardHead icon={node.kind === 'rule' ? Split : Signpost} kind={node.kind === 'rule' ? 'Rule' : 'Router'} name={node.name} />
          <AnswerRows node={node} texts={new Map(ruleLines(node.decider).map((line) => [line.answer, line.text]))} />
        </>
      );
    case 'function':
      return (
        <>
          <CardHead icon={SquareFunction} kind="Function" name={node.name} />
          <span className="flow-board-card-line">{functionLine(node.decider)}</span>
          <AnswerRows node={node} />
        </>
      );
    case 'limit':
      return <LimitBody node={node} reads={data.reads} />;
    case 'quickAgent': {
      const question = typeof node.decider.config.question === 'string' ? node.decider.config.question : '';
      return (
        <>
          <CardHead icon={Sparkles} kind={ADD_NAMES.quickAgent} name={node.name} />
          {question !== '' && <span className="flow-board-card-line flow-board-question">{question}</span>}
          <span className="flow-board-chips">
            {quickAgentChips(node.decider).map((chip) => (
              <span key={chip} className="flow-board-chip">
                {chip}
              </span>
            ))}
          </span>
          <AnswerRows node={node} />
        </>
      );
    }
    case 'hold':
      return (
        <>
          <span className="flow-board-pill-mark">
            <Hand aria-hidden />
          </span>
          <span className="flow-board-pill-text">
            <span className="flow-board-pill-name">Your approval</span>
            <span className="flow-board-pill-line">{!['', 'Your approval'].includes(stepName(node.name)) ? node.name : 'Waits for you'}</span>
          </span>
        </>
      );
    case 'drop':
      return (
        <>
          <Ban aria-hidden />
          <span className="flow-board-pill-name">{node.name || 'Drop'}</span>
        </>
      );
    case 'queue':
    case 'huddle':
    case 'agent':
    case 'message': {
      const Icon = END_ICONS[node.kind];
      const where = destination?.problem ?? [destination?.where, destination?.line].filter(Boolean).join(' · ');
      const go = destination?.boardId ?? null;
      return (
        <>
          <span className="flow-board-pill-mark">
            <Icon aria-hidden />
          </span>
          <span className="flow-board-pill-text">
            <span className="flow-board-pill-name">{destination?.name ?? node.name}</span>
            <span className="flow-board-pill-line" title={where || undefined} data-problem={destination?.problem != null || undefined}>
              {where}
            </span>
          </span>
          {go !== null && (
            <button type="button" className="flow-board-go nodrag" onClick={() => onGo(go)} aria-label={`Go to ${destination?.where ?? 'its board'}`}>
              Go
              <ArrowUpRight aria-hidden />
            </button>
          )}
        </>
      );
    }
  }
}

function Line({ data }: EdgeProps<LineEdge>) {
  const { flowId, graph, line, color, picked, path, pathKey, name, onRejoin } = data!;
  const count = useContext(LineCounts).get(pathKey) ?? 0;
  const label = labelBox(line, count);
  return (
    // Tabbed to, as pointed at, it lights its path.
    <g data-path={path} data-path-key={pathKey} style={laneStyle(color)} className="flow-board-line-group" tabIndex={0} role="img" aria-label={count === 0 ? name : `${name}, ${count} in the last hour`}>
      <BaseEdge path={line.path} className={picked ? 'flow-board-line flow-board-line-picked' : 'flow-board-line'} interactionWidth={16} />
      {/* Its own arrowhead, not a marker, so it takes the line's colour, lit or dimmed with it. */}
      <path d={line.arrow} className="flow-board-line-arrow" />
      {onRejoin !== null && <GrabRing flowId={flowId} graph={graph} line={line} color={color} onRejoin={onRejoin} />}
      {label !== null && (
        <EdgeLabelRenderer>
          <span className="flow-board-line-answer" data-path={path} style={{ ...laneStyle(color), transform: `translate(-50%, -50%) translate(${label.x + label.width / 2}px, ${line.label.y}px)` }}>
            {line.answer !== null && <span>{line.answer}</span>}
            {count > 0 && <span className="flow-board-line-count">{count}/h</span>}
          </span>
        </EdgeLabelRenderer>
      )}
    </g>
  );
}

/** The node id of the step under the pointer, through whatever is drawn over it. */
function stepUnder({ clientX, clientY }: ReactPointerEvent): string | null {
  for (const each of document.elementsFromPoint(clientX, clientY)) {
    const id = each.closest('.react-flow__node-step')?.getAttribute('data-id');
    if (id != null) return id;
  }
  return null;
}

/**
 * The ring at a picked line's end. Dragged, a dashed line follows it from the line's start; let go on another step, the
 * line joins that step instead, and let go anywhere else, it stays as it was. While it is dragged, the steps that would
 * take the line say so.
 */
function GrabRing({ flowId, graph, line, color, onRejoin }: { flowId: string; graph: IntakeGraph; line: FlowBoardLine; color: string; onRejoin: (nodeId: string) => void }) {
  const { screenToFlowPosition } = useReactFlow();
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const { drag, onDrag } = useContext(LineDragging);
  // Undone, unpicked or deleted mid-drag, its marks go with it.
  useEffect(() => () => onDrag(null), [onDrag]);
  const end = () => {
    setAt(null);
    onDrag(null);
  };
  const where = (event: ReactPointerEvent) => screenToFlowPosition({ x: event.clientX, y: event.clientY });
  const shown = at ?? line.end;
  const bend = (line.start.x + shown.x) / 2;
  return (
    <>
      {at !== null && <path className="flow-board-line-ghost" d={`M${line.start.x},${line.start.y} H${bend} V${at.y} H${at.x}`} />}
      <ViewportPortal>
        <div
          className="flow-board-grab nodrag nopan"
          data-dragging={at !== null || undefined}
          title={line.answer === null ? 'Drag onto another step to join this line to it' : `Drag onto another step to join the ${line.answer} line to it`}
          style={{ ...laneStyle(color), transform: `translate(-50%, -50%) translate(${shown.x}px, ${shown.y}px)` }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.stopPropagation();
            event.currentTarget.setPointerCapture(event.pointerId);
            setAt(where(event));
            onDrag({ flowId, graph, line, over: null });
          }}
          onPointerMove={(event) => {
            if (at === null) return;
            setAt(where(event));
            const over = stepUnder(event);
            if (drag === null || drag.over !== over || drag.graph !== graph) onDrag({ flowId, graph, line, over });
          }}
          onPointerUp={(event) => {
            if (at === null) return;
            end();
            const id = stepUnder(event);
            if (id !== null) onRejoin(id);
          }}
          onPointerCancel={end}
        />
      </ViewportPortal>
    </>
  );
}

const NODE_TYPES = { step: Step, lane: LaneHead };
const EDGE_TYPES = { line: Line };
