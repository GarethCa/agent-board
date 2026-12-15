// A flow board, drawn: each of its flows a lane in its own colour on one whiteboard, from its sources (pills) through
// its steps (cards) to where its items end, joined by elbow lines. The user adds steps from its toolbar, draws lines
// from one step to the next, and deletes either; each change saves a new version of its flow. A draft an agent made
// shows its card beside its lane, to keep or discard. Mounted over the board while a flow board is shown.
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ArrowUpRight,
  Ban,
  Bot,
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
  Redo2,
  Signpost,
  Siren,
  Sparkles,
  Split,
  SquareFunction,
  Ticket,
  Trash2,
  Undo2,
  Users,
  Webhook,
  Workflow,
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
  type Connection,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import type { Board, IntakeFlow, IntakeGraph, IntakeLogLine, IntakePlace, IntakeSourceKind } from '@agent-board/daemon/protocol';
import { BoardBackdrop } from '../board/BoardBackdrop';
import { fitPadding, fitViewport } from '../crews/prefab-board';
import { historyStep, inOverlay } from '../keys';
import { keyText, pressed, type KeyId } from '../keys/registry';
import { isTyping } from '../keys/typing';
import { Button, EmptyState, IconButton, Island, IslandSeparator, Popover, SectionLabel, Tag } from '../ui';
import { useNeedsYouShows } from '../needs-you-setting';
import { motionDuration, tokenNumber } from '../theme';
import { heldLine, heldNumber, heldTally, useFlowBoard, useLooseSteps, type FlowBoardData, type HeldItems, type HeldTally } from './flow-board-data';
import { destinationOf, type Destination, type FlowWorld } from './flow-board-destinations';
import { addStep, ADD_NAMES, answersOf, joinSteps, removeLine, removeStep, type AddKind, type LooseSteps } from './flow-board-edit';
import { flowBoardLayout, LOOSE_FLOW, type FlowBoardLayout, type FlowBoardLine, type FlowBoardNode, type FlowLane, type Rect } from './flow-board-layout';
import { drawnPlaces, withMove } from './flow-places';
import { functionLine, limitLines, quickAgentAnswers, quickAgentChips, ruleLines, SOURCE_NAMES, sourceLine } from './flow-board-words';
import { opensSheet, StepSheet } from './sheets/StepSheet';
import type { SheetReads } from './sheets/sheet-parts';
import { inSheet } from './sheets/sheet-edits';
import { useFlowEditing, type FlowEditor } from './use-flow-editing';

export interface FlowBoardProps {
  board: Board;
  /** The main board's desk, for the same dots behind it. */
  desk: { gap: number; size: number };
  /** Every board's zones, items and agents, for where its ends land and how they stand. */
  world: Omit<FlowWorld, 'boardId' | 'shows'>;
  /** Shows another board: a destination's Go ↗. */
  onOpenBoard(boardId: string): void;
}

/** A flow board's flows, read from the daemon and kept current, and the user's edits to them saved there. */
export function FlowBoard(props: FlowBoardProps) {
  const data = useFlowBoard(props.board.id);
  const looseData = useLooseSteps(props.board.id);
  const edit = useFlowEditing(props.board.id, data.flows, looseData.loose);
  return <FlowBoardView {...props} {...data} {...looseData} edit={edit} />;
}

interface FlowBoardViewProps extends FlowBoardProps, FlowBoardData {
  /** How the user edits the flows; read-only without. */
  edit?: FlowEditor;
  /** The board's steps in no flow yet, null until read; none without. */
  loose?: LooseSteps | null;
  /** Why they could not be read, if they could not. */
  looseProblem?: string | null;
  /** The gallery's: a step whose sheet is open from the start, and what its sheet reads in place of the daemon. */
  opened?: OpenedStep;
  sheetReads?: SheetReads;
  sheetNow?: number;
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

const SOURCE_ICONS: Record<IntakeSourceKind, LucideIcon> = { webhook: Webhook, github: GitPullRequest, linear: Ticket, slack: MessageSquare, incidentio: Siren, prChangesRequested: MessageSquareDiff, prNewPush: GitCommitHorizontal };
const NO_HELD = heldTally(new Map());
const NO_LOOSE: LooseSteps = { graph: { sources: [], nodes: [] }, places: {} };
/** A loose step's colour: quiet, as it runs nothing. */
const LOOSE_COLOR = 'var(--text-soft)';
/** How far apart steps added one after another in no flow land, so none hides the one before. */
const ADD_STAGGER = 24;

/** The mark on an end that lands somewhere else in the app. */
const END_ICONS = { queue: ListChecks, huddle: Users, agent: Bot } as const;

/** What the legend lists: each kind of thing a lane holds, by its mark. */
const LEGEND: { kind: string; label: string; icon: LucideIcon }[] = [
  { kind: 'source', label: 'Source', icon: Webhook },
  { kind: 'rule', label: 'Rule', icon: Split },
  { kind: 'router', label: 'Router', icon: Signpost },
  { kind: 'function', label: 'Function', icon: SquareFunction },
  { kind: 'quickAgent', label: 'Agent assesses', icon: Sparkles },
  { kind: 'limit', label: 'Limit', icon: Gauge },
  { kind: 'hold', label: 'Your OK', icon: Hand },
  { kind: 'drop', label: 'Drop', icon: Ban },
  { kind: 'queue', label: 'Queue or huddle', icon: ListChecks },
  { kind: 'agent', label: 'Message an agent', icon: Bot },
];

/** What the toolbar adds, in its order, each by the mark the legend gives it. */
const ADDS: { kind: AddKind; icon: LucideIcon }[] = [
  { kind: 'source', icon: Webhook },
  { kind: 'rule', icon: Split },
  { kind: 'quickAgent', icon: Sparkles },
  { kind: 'router', icon: Signpost },
  { kind: 'limit', icon: Gauge },
  { kind: 'queue', icon: ListChecks },
  { kind: 'agent', icon: Bot },
  { kind: 'hold', icon: Hand },
  { kind: 'drop', icon: Ban },
];
/** Where a draft's card sits: this far right of its lane. */
const DRAFT_GAP = 24;
const DRAFT_WIDTH = 300;
/** The board's keys for its selection, which it doesn't hear while a flow board is over it. */
const BOARD_KEYS: readonly KeyId[] = ['edit.selectAll', 'edit.duplicate', 'edit.forward', 'edit.front', 'edit.backward', 'edit.back', 'edit.resetRotation'];
const DELETE_KEYS = new Set(['Backspace', 'Delete']);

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
  /** While the board is edited: whether it is picked, why its last change wasn't saved, and its lines' answers. */
  editing: { picked: boolean; problem: string | undefined } | null;
  /** In no flow: drawn quiet, as it runs nothing until it is joined into one. */
  unwired?: boolean;
}
interface LaneData extends Record<string, unknown> {
  lane: FlowLane;
  /** Whether a draft an agent made, not live yet. */
  draft: boolean;
  /** Whether the toolbar adds to it. */
  target: boolean;
  /** Why its last change wasn't saved, when about no one step. */
  problem: string | undefined;
  /** Its versions, while the board is edited. */
  versions: (() => Promise<IntakeLogLine[]>) | null;
}
interface DraftData extends Record<string, unknown> {
  flow: IntakeFlow;
  onKeep(): void;
  onDiscard(): void;
}
interface LineData extends Record<string, unknown> {
  line: FlowBoardLine;
  color: string;
  picked: boolean;
}
type StepNode = Node<StepData, 'step'>;
type LaneNode = Node<LaneData, 'lane'>;
type DraftNode = Node<DraftData, 'draft'>;
type LineEdge = Edge<LineData, 'line'>;
type FlowBoardNodes = StepNode | LaneNode | DraftNode;

/** Where each dragged step is drawn, by its node's id, until the layout is no longer `until` (null: its save isn't answered). */
const NONE_DRAGGED: ReadonlyMap<string, { at: IntakePlace; until: FlowBoardLayout | null }> = new Map();

/** What the user has picked to delete: a step, or a line by the step it leaves and the answers it carries. */
type Picked = { flowId: string; step: string } | { flowId: string; from: string; answers: string[] };

function FlowBoardShown({ board, desk, world, onOpenBoard, flows, held, problem, edit, loose: looseRead = NO_LOOSE, looseProblem = null, opened: openedFirst, sheetReads, sheetNow }: FlowBoardViewProps) {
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
  const layout = useMemo(() => {
    const at = stepsIn(saved);
    let moved = { flows: shown, loose };
    for (const [id, { at: place }] of dragging) {
      const step = at.get(id);
      if (step !== undefined) moved = withMove(moved.flows, moved.loose, places, step, place);
    }
    return moved.flows === shown ? saved : flowBoardLayout(moved.flows, board.color, moved.loose);
  }, [saved, dragging, shown, loose, places, board.color]);
  const shows = useNeedsYouShows();
  const fullWorld = useMemo<FlowWorld>(() => ({ ...world, boardId: board.id, shows }), [world, board.id, shows]);
  // A step opened from the start is picked too, as a click on it would.
  const [picked, setPicked] = useState<Picked | null>(openedFirst === undefined ? null : { flowId: openedFirst.flowId, step: openedFirst.stepId });
  // The flow the toolbar adds to: the first until one is picked, none once the canvas or a loose step is.
  const [target, setTarget] = useState<string | null | undefined>(undefined);
  const [opened, setOpened] = useState<OpenedStep | null>(openedFirst ?? null);
  const openedFlow = opened === null ? undefined : shown.find((flow) => flow.id === opened.flowId);
  const closeSheet = useCallback(() => setOpened(null), []);
  const into = target === undefined ? layout.lanes[0] : layout.lanes.find((lane) => lane.flowId === target);
  const drawnNodes = useMemo(
    () => drawn(layout, held, fullWorld, onOpenBoard, edit === undefined ? null : { edit, flows: shown, picked, target: into?.flowId }),
    [layout, held, fullWorld, onOpenBoard, edit, shown, picked, into?.flowId],
  );
  const { edges } = drawnNodes;
  // A node drawn again loses its ends, and its lines with them, until it is measured: while one is dragged, each is as it was.
  const nodes = useMemo(
    () => (dragging.size === 0 ? drawnNodes.nodes : drawnNodes.nodes.map((node) => (node.type === 'step' ? { ...node, measured: { width: node.width, height: node.height } } : node))),
    [drawnNodes, dragging],
  );
  const steps = useMemo(() => stepsIn(layout), [layout]);
  const waiting = heldTally(held);
  const { setViewport, zoomIn, zoomOut } = useReactFlow();
  const flow = useStoreApi();
  const zoom = useStore((state) => state.transform[2]);
  const paneWidth = useStore((state) => state.width);

  const fit = useCallback(
    (rect: Rect | null, duration?: number) => {
      const { width, height } = flow.getState();
      if (rect === null || width === 0 || height === 0) return;
      const bar = tokenNumber('--island-height');
      const room = fitPadding({ inset: tokenNumber('--island-inset'), bar, foot: bar, margin: tokenNumber('--space-6') });
      void setViewport(fitViewport(rect, { width, height }, room, FIT_ZOOM), { duration });
    },
    [flow, setViewport],
  );
  // Fit once, when the canvas has a size and the flows and loose steps are read.
  const read = flows !== null && (looseRead !== null || looseProblem !== null);
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || paneWidth === 0 || !read) return;
    fitted.current = true;
    fit(layout.bounds);
  }, [paneWidth, read, layout.bounds, fit]);

  /** Takes the picked step or line out of its flow: a line that is a source's or a limit's only one is moved, not deleted. */
  const removable = picked !== null && ('step' in picked || picked.answers.length > 0);
  const remove = useCallback(() => {
    if (edit === undefined || picked === null) return;
    if ('step' in picked && picked.flowId === LOOSE_FLOW) {
      const step = steps.get(`${LOOSE_FLOW}:${picked.step}`);
      if (step !== undefined) edit.removeLoose(step);
    } else if ('step' in picked) edit.change(picked.flowId, (graph) => removeStep(graph, picked.step));
    else if (picked.answers.length > 0) edit.change(picked.flowId, (graph) => picked.answers.reduce<IntakeGraph | null>((was, answer) => was && removeLine(was, picked.from, answer), graph));
    setPicked(null);
  }, [edit, picked, steps]);

  // Undo, redo and delete are this board's while it is shown, not the board's beneath it.
  const keys = useRef({ edit, remove, removable });
  keys.current = { edit, remove, removable };
  const editable = edit !== undefined;
  useEffect(() => {
    if (!editable) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || isTyping(event) || inOverlay()) return;
      const { edit: editor, remove: removing, removable: canRemove } = keys.current;
      const step = historyStep(event);
      if (step !== undefined) editor?.[step]();
      // A step's sheet keeps Backspace and Delete to itself: on its buttons they must not delete the step it is open on.
      else if (DELETE_KEYS.has(event.key) && !event.metaKey && !event.ctrlKey && canRemove && !inSheet(event.target)) removing();
      else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [editable]);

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

  return (
    <div
      className="flow-board"
      data-testid="flow-board"
      data-editing={edit !== undefined || undefined}
      // The main board's own handlers (a note on a double-click, drops, its menu) are under this one: nothing here reaches them.
      onDoubleClick={(event) => event.stopPropagation()}
      onDragOver={(event) => event.stopPropagation()}
      onDrop={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <svg className="flow-board-defs" aria-hidden>
        <defs>
          <marker id="flow-board-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" />
          </marker>
        </defs>
      </svg>
      <ReactFlow<FlowBoardNodes, LineEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        nodesDraggable={edit !== undefined}
        onNodesChange={(changes) => {
          // The drop's own change is left to onNodeDragStop, which saves it.
          for (const change of changes) if (change.type === 'position' && change.position !== undefined && change.dragging === true) drawAt(change.id, change.position);
        }}
        onNodeDragStop={(_event, node) => node.type === 'step' && placed(node.id, node.position)}
        nodesConnectable={edit !== undefined}
        elementsSelectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        deleteKeyCode={null}
        onConnect={connect}
        isValidConnection={(connection) => ends(connection as Connection) !== null}
        onNodeClick={(_event, node) => {
          if (edit === undefined || node.type === 'draft') return;
          const flowId = node.type === 'lane' ? (node.data as LaneData).lane.flowId : (node.data as StepData).node.flowId;
          setTarget(flowId === LOOSE_FLOW ? null : flowId);
          setPicked(node.type === 'step' ? { flowId, step: (node.data as StepData).node.id } : null);
          const step = node.type === 'step' ? (node.data as StepData).node : undefined;
          // A loose step is set up once it is in a flow: its sheet saves to one.
          setOpened(step !== undefined && flowId !== LOOSE_FLOW && opensSheet(step) ? { flowId, stepId: step.id } : null);
        }}
        onEdgeClick={(_event, edge) => {
          const line = edge.data?.line;
          const from = steps.get(edge.source);
          if (edit === undefined || line === undefined || from === undefined) return;
          setTarget(from.flowId);
          setPicked({ flowId: from.flowId, from: line.from, answers: line.answers });
        }}
        onPaneClick={() => {
          setTarget(null);
          setPicked(null);
          setOpened(null);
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
      </ReactFlow>
      <div className="island-top-centre flow-board-bar">
        <Island className="flow-board-head" data-testid="flow-board-head" role="group" aria-label="Flow board">
          <Tag className="flow-board-tag">
            <Workflow aria-hidden />
            Flow board
          </Tag>
          <span className="flow-board-held" data-quiet={waiting.count === 0 || undefined}>
            {heldLine(waiting) || 'Nothing at Your OK'}
          </span>
          {layout.lanes.length > 0 && <IslandSeparator />}
          {layout.lanes.map((lane) => (
            <button key={lane.flowId} type="button" className="flow-board-lane-chip" style={laneStyle(lane.color)} title={`Fit ${lane.name}`} onClick={() => fit(lane, moving())}>
              <span className="flow-board-lane-dot" aria-hidden />
              {lane.name}
              {lane.paused && <span className="flow-board-lane-paused">paused</span>}
            </button>
          ))}
        </Island>
        {edit !== undefined && (
          <Island className="flow-board-tools" data-testid="flow-board-tools" role="toolbar" aria-label="Edit flows">
            <button
              type="button"
              className="flow-board-add"
              onClick={() => void edit.addFlow().then((made) => made !== undefined && setTarget(made.id))}
              title="Add a flow: a lane of its own"
            >
              <Plus aria-hidden />
              Flow
            </button>
            <IslandSeparator />
            {ADDS.map(({ kind, icon: Icon }) => (
              <button
                key={kind}
                type="button"
                className="flow-board-add"
                data-kind={kind}
                disabled={!read || (into === undefined && looseRead === null)}
                onClick={() => add(kind)}
                title={into === undefined && looseProblem !== null ? `Could not read the steps in no flow: ${looseProblem}` : into === undefined ? `Add ${ADD_NAMES[kind]} in no flow, until you join it to one` : `Add ${ADD_NAMES[kind]} to ${into.name}`}
              >
                <Icon aria-hidden />
                {ADD_NAMES[kind]}
              </button>
            ))}
            <IslandSeparator />
            <IconButton icon={<Undo2 />} aria-label="Undo" tooltip={`Undo (${keyText('edit.undo')})`} disabled={!edit.canUndo} onClick={edit.undo} />
            <IconButton icon={<Redo2 />} aria-label="Redo" tooltip={`Redo (${keyText('edit.redo')})`} disabled={!edit.canRedo} onClick={edit.redo} />
            <IconButton
              icon={<Trash2 />}
              aria-label="Delete"
              tooltip={picked !== null && !removable ? 'A source or limit keeps its one line: draw it to another step instead' : 'Delete the picked step or line (⌫)'}
              disabled={!removable}
              onClick={remove}
            />
          </Island>
        )}
      </div>
      {looseProblem !== null && layout.lanes.length > 0 && (
        <Island className="flow-board-loose-problem" role="alert">
          Could not read the steps in no flow: {looseProblem}
        </Island>
      )}
      {read && layout.lanes.length === 0 && layout.loose.length === 0 && (
        <div className="flow-board-empty">
          <EmptyState title={problem !== null ? 'Could not read the flows' : looseProblem !== null ? 'Could not read the steps in no flow' : 'No flows yet'}>
            {problem ?? looseProblem ?? (edit === undefined ? 'A flow sorts what comes in from outside before any agent starts. Ask an agent for one: each shows here as a lane.' : 'A flow sorts what comes in from outside before any agent starts. Add one from the toolbar, or ask an agent for one: each shows here as a lane.')}
          </EmptyState>
        </div>
      )}
      {edit !== undefined && opened !== null && openedFlow !== undefined && (
        <StepSheet key={`${opened.flowId}:${opened.stepId}`} flow={openedFlow} stepId={opened.stepId} change={edit.change} onClose={closeSheet} reads={sheetReads} now={sheetNow} />
      )}
      <Island className="island-bottom-left flow-board-legend" role="list" aria-label="Legend">
        {LEGEND.map(({ kind, label, icon: Icon }) => (
          <span key={kind} role="listitem" className="flow-board-legend-row" data-kind={kind}>
            <span className="flow-board-legend-mark">
              <Icon aria-hidden />
            </span>
            {label}
          </span>
        ))}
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

/** A lane's colour, as the variable its band, chips and lines read. */
const laneStyle = (color: string) => ({ '--lane-color': color }) as CSSProperties;

/** What `drawn` needs to draw a board being edited. */
interface Editing {
  edit: FlowEditor;
  flows: readonly IntakeFlow[];
  picked: Picked | null;
  /** The flow the toolbar adds to. */
  target: string | undefined;
}

/**
 * The lanes as React Flow's nodes and edges: each lane's band beneath its steps, then its lines; while edited, a
 * draft's card beside its lane.
 */
function drawn({ lanes, loose }: FlowBoardLayout, held: HeldItems, world: FlowWorld, onGo: (boardId: string) => void, editing: Editing | null): { nodes: FlowBoardNodes[]; edges: LineEdge[] } {
  const nodes: FlowBoardNodes[] = [];
  const edges: LineEdge[] = [];
  const loosePicked = editing?.picked?.flowId === LOOSE_FLOW ? editing.picked : null;
  for (const node of loose) {
    const stepEditing = editing === null ? null : { picked: loosePicked !== null && 'step' in loosePicked && loosePicked.step === node.id, problem: undefined };
    nodes.push({ id: nodeId(node), type: 'step', position: { x: node.x, y: node.y }, width: node.width, height: node.height, data: { node, color: LOOSE_COLOR, held: NO_HELD, destination: undefined, onGo, editing: stepEditing, unwired: true } });
  }
  for (const lane of lanes) {
    const flow = editing?.flows.find((each) => each.id === lane.flowId);
    const problem = editing?.edit.unsaved.get(lane.flowId)?.problem;
    const picked = editing?.picked?.flowId === lane.flowId ? editing.picked : null;
    nodes.push({
      id: `lane:${lane.flowId}`,
      type: 'lane',
      draggable: false,
      position: { x: lane.x, y: lane.y },
      width: lane.width,
      height: lane.height,
      zIndex: -1,
      data: {
        lane,
        draft: flow?.draft != null,
        target: editing !== null && editing.target === lane.flowId,
        problem: problem?.stepId === null ? problem.text : undefined,
        versions: editing === null ? null : () => editing.edit.versions(lane.flowId),
      },
    });
    if (editing !== null && flow?.draft != null) {
      const { edit } = editing;
      nodes.push({
        id: `draft:${lane.flowId}`,
        type: 'draft',
        draggable: false,
        position: { x: lane.x + lane.width + DRAFT_GAP, y: lane.y },
        width: DRAFT_WIDTH,
        data: { flow, onKeep: () => edit.keep(flow.id), onDiscard: () => edit.discard(flow.id) },
      });
    }
    const waiting = heldTally(new Map([[lane.flowId, held.get(lane.flowId) ?? []]]));
    for (const node of lane.nodes) {
      const destination = 'outcome' in node ? destinationOf(node.outcome, world) : undefined;
      const stepEditing = editing === null ? null : { picked: picked !== null && 'step' in picked && picked.step === node.id, problem: problem?.stepId === node.id ? problem.text : undefined };
      nodes.push({ id: nodeId(node), type: 'step', position: { x: node.x, y: node.y }, width: node.width, height: node.height, data: { node, color: lane.color, held: waiting, destination, onGo, editing: stepEditing } });
    }
    for (const line of lane.lines) {
      const linePicked = picked !== null && 'from' in picked && picked.from === line.from && picked.answers.join() === line.answers.join();
      edges.push({
        id: `${lane.flowId}:${line.id}`,
        type: 'line',
        source: `${lane.flowId}:${line.from}`,
        target: `${lane.flowId}:${line.to}`,
        // While edited, a decider's line leaves from its answer's end, one per answer.
        ...(editing !== null && line.answers.length > 0 ? { sourceHandle: line.answers[0] } : {}),
        data: { line, color: lane.color, picked: linePicked },
      });
    }
  }
  return { nodes, edges };
}

const nodeId = (node: FlowBoardNode) => `${node.flowId}:${node.id}`;

function LaneBand({ data }: NodeProps<LaneNode>) {
  const { lane, draft, target, problem, versions } = data;
  return (
    <div className="flow-board-lane" style={laneStyle(lane.color)} data-paused={lane.paused || undefined} data-draft={draft || undefined} data-target={target || undefined} data-testid="flow-board-lane">
      <span className="flow-board-lane-head">
        <span className="flow-board-lane-name">
          {lane.name}
          {lane.paused && <span className="flow-board-lane-paused">paused</span>}
          {draft && <span className="flow-board-lane-paused">draft</span>}
        </span>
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

/** A draft an agent made, beside its lane: who drafted it, what it assumed, and keep or discard. */
function DraftCard({ data }: NodeProps<DraftNode>) {
  const { flow, onKeep, onDiscard } = data;
  const draft = flow.draft!;
  return (
    <div className="flow-board-draft" data-testid="flow-board-draft" role="group" aria-label={`Draft of ${flow.name}`}>
      <span className="flow-board-draft-head">
        <Sparkles aria-hidden />
        Draft by {draft.drafter.name}
      </span>
      <p className="flow-board-draft-line">Not live yet: nothing comes in until you keep it.</p>
      {draft.assumptions.length > 0 && (
        <>
          <SectionLabel as="h4">It assumed</SectionLabel>
          <ul className="flow-board-draft-assumptions">
            {draft.assumptions.map((assumption, index) => (
              <li key={index}>{assumption.text}</li>
            ))}
          </ul>
        </>
      )}
      <span className="flow-board-draft-actions nodrag">
        <Button variant="ghost" size="sm" onClick={onDiscard}>
          Discard
        </Button>
        <Button variant="primary" size="sm" onClick={onKeep}>
          Keep
        </Button>
      </span>
    </div>
  );
}

/** Whether a step of `kind` has lines out. */
const linesOut = (node: FlowBoardNode) => node.kind === 'source' || 'decider' in node || node.kind === 'limit';

/**
 * The ends a line joins: unseen while the board is read-only. While it is edited a line is drawn from a step's out end
 * to another's in end, and a decider has an out end for each of its answers.
 */
function Ends({ node, editing }: { node: FlowBoardNode; editing: boolean }) {
  const answers = editing && 'decider' in node ? answersOf(node.decider) : [];
  return (
    <>
      {node.kind !== 'source' && <Handle type="target" position={Position.Left} isConnectable={editing} className="flow-board-handle" />}
      {linesOut(node) &&
        (answers.length === 0 ? (
          <Handle type="source" position={Position.Right} isConnectable={editing} className="flow-board-handle" />
        ) : (
          answers.map((answer, index) => (
            <Handle
              key={answer}
              id={answer}
              type="source"
              position={Position.Right}
              isConnectable
              className="flow-board-handle"
              title={`Draw the ${answer} line`}
              style={{ top: `${((index + 1) / (answers.length + 1)) * 100}%` }}
            />
          ))
        ))}
    </>
  );
}

function Step({ data }: NodeProps<StepNode>) {
  const { node, color, editing, unwired } = data;
  return (
    <>
      <div
        className="flow-board-step"
        data-kind={node.kind}
        style={laneStyle(color)}
        data-unwired={unwired || undefined}
        title={unwired ? 'In no flow: it runs nothing until you join it to a step' : undefined} data-picked={editing?.picked || undefined} data-problem={editing?.problem !== undefined || undefined} data-testid="flow-board-step">
        <StepBody data={data} />
      </div>
      <Ends node={node} editing={editing !== null} />
      {editing?.problem !== undefined && (
        <span className="flow-board-step-problem" role="alert" title={editing.problem}>
          {editing.problem}
        </span>
      )}
    </>
  );
}

function CardHead({ icon: Icon, kind, name }: { icon: LucideIcon; kind: string; name: string }) {
  return (
    <span className="flow-board-card-head">
      <Icon aria-hidden />
      <span className="flow-board-card-kind">{kind}</span>
      <span className="flow-board-card-name">{name}</span>
    </span>
  );
}

function StepBody({ data }: { data: StepData }): ReactNode {
  const { node, held, destination, onGo } = data;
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
          <span className="flow-board-rule-lines">
            {ruleLines(node.decider).map((line) => (
              <span key={line.answer} className="flow-board-rule-line">
                <span className="flow-board-answer">{line.answer}</span>
                <code>{line.text}</code>
              </span>
            ))}
          </span>
        </>
      );
    case 'function':
      return (
        <>
          <CardHead icon={SquareFunction} kind="Function" name={node.name} />
          <span className="flow-board-card-line">{functionLine(node.decider)}</span>
        </>
      );
    case 'limit': {
      const { counts, frees } = limitLines(node.limit.config);
      return (
        <>
          <CardHead icon={Gauge} kind="Limit" name={node.name} />
          <span className="flow-board-card-line">{counts}</span>
          <span className="flow-board-pill-line">{frees}</span>
        </>
      );
    }
    case 'quickAgent': {
      const question = typeof node.decider.config.question === 'string' ? node.decider.config.question : '';
      return (
        <>
          <CardHead icon={Sparkles} kind="Agent assesses" name={node.name} />
          {question !== '' && <span className="flow-board-card-line flow-board-question">{question}</span>}
          <span className="flow-board-chips">
            {quickAgentChips(node.decider).map((chip) => (
              <span key={chip} className="flow-board-chip">
                {chip}
              </span>
            ))}
          </span>
          <span className="flow-board-chips">
            {quickAgentAnswers(node.decider).map((answer) => (
              <span key={answer} className="flow-board-answer">
                {answer}
              </span>
            ))}
          </span>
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
            <span className="flow-board-pill-name">Your OK</span>
            <span className="flow-board-pill-line">{node.name !== '' && node.name !== 'Your OK' ? node.name : 'Waits for you'}</span>
          </span>
          {held.count > 0 && (
            <span className="flow-board-held-count" aria-label={`${heldNumber(held)} waiting`}>
              {heldNumber(held)}
            </span>
          )}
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
    case 'agent': {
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
            <span className="flow-board-pill-line" data-problem={destination?.problem != null || undefined}>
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
  const { line, color, picked } = data!;
  return (
    <>
      <BaseEdge path={line.path} className={picked ? 'flow-board-line flow-board-line-picked' : 'flow-board-line'} style={laneStyle(color)} markerEnd="url(#flow-board-arrow)" interactionWidth={16} />
      {line.answer !== null && (
        <EdgeLabelRenderer>
          <span className="flow-board-line-answer" style={{ ...laneStyle(color), transform: `translate(-50%, -50%) translate(${line.label.x}px, ${line.label.y}px)` }}>
            {line.answer}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const NODE_TYPES = { step: Step, lane: LaneBand, draft: DraftCard };
const EDGE_TYPES = { line: Line };
