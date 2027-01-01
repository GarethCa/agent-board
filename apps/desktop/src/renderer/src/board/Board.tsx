import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyNodeChanges as applyFlowNodeChanges,
  ConnectionMode,
  ReactFlow,
  ReactFlowProvider,
  PanOnScrollMode,
  SelectionMode,
  useNodesState,
  useReactFlow,
  useStoreApi,
  useUpdateNodeInternals,
  type EdgeChange,
  type EdgeTypes,
  type FinalConnectionState,
  type NodeChange,
  type NodeTypes,
  type Rect,
  type Viewport,
  type XYPosition,
} from '@xyflow/react';
import {
  DEFAULT_ZONE_SIZE,
  MIN_ZONE_SIZE,
  ZONE_COLORS,
  type Agent,
  type AgentStart,
  type ArrangeSpacing,
  issueCardData,
  type IssueCardData,
  type TrackerIssue,
  type BoardItem,
  type BoardItemKind,
  DEFAULT_CONNECTOR_LOOK,
  type CleanUpResult,
  type ClusterPlaces,
  type ClusterStyle,
  type Connector,
  type ConnectorEnd,
  type ConnectorSide,
  type FlowEdgeSide,
  type UpdateConnectorParams,
  type ExternalSession,
  type Shell,
  type ShellPlace,
  type ShapeType,
  type Zone,
  type ZoneBinding,
  type TileMove,
  type ZoneLayout,
  isLayoutRule,
  NO_CLUSTER_PLACES,
  TILE_DELETE_UNDO_MS,
  zoneLayoutChoiceFields,
  zoneLayoutChoiceOf,
  zoneSnapshot,
  type LaunchSettings,
  type SimulatorDevice,
  type Whiteboard,
  type WhiteboardObjectData,
} from '@agent-board/daemon/protocol';
import { EFFORT_LABELS } from './AgentSetup';
import { paneIds } from '@agent-board/daemon/pane-layout';
import { repoZoneOf } from '@agent-board/daemon/repo-zone';
import { isLead } from '@agent-board/daemon/work-units';
import { helpersOf } from '@agent-board/daemon/huddles';
import { closeHuddleLines, closeHuddleTeam, stopTeam } from './huddle-chat-menu';
import { BoardChrome } from '../chrome/BoardChrome';
import type { AskedPick } from '../chrome/BoardSpotlight';
import { useChromeFolds } from '../chrome/chrome-folds';
import type { PointerMode } from '../chrome/toolbar-parts';
import type { ZoneSource } from '../chrome/zones';
import { errorMessage } from '../../../shared/errors';
import { inOverlay, ZOOM_KEY } from '../keys';
import { motionDuration, tokenNumber } from '../theme';
import { Button, Checkbox, Dialog, useToast } from '../ui';
import { markSeen } from '../session/mark-seen';
import { canRestartLive } from '../session/RestartAgent';
import { restartsInPlace, wakeAct, wakeBusyText } from './paused';
import { boardMoving, boardSettled } from '../session/terminal-sharpness';
import { handOffWebTabs, SessionWindowsLayer, useMinimiseSaying } from '../windows/SessionWindows';
import type { NavSession } from '../windows/session-nav';
import { requestPopUpReview, requestReviewTab, reviewRoute } from '../review/review-tab';
import { openPopUpOn, requestReviewPage, surfaceOfPage } from '../review/open-review-page';
import { useAllReviewPages, useWrittenReviewPages } from '../review/ReviewPagesProvider';
import { useReviews } from '../review/ReviewsProvider';
import { reviewedPullRequests } from '../review/reviews';
import { requestTab } from '../session/tab-request';
import { useHomeDir } from '../session/use-home-dir';
import { boardOpening, openInHost, type SwitcherBoard } from './switcher-host';
import { forgetViewsExcept } from '../session/session-view';
import {
  agentWorktrees,
  dropKey,
  dropMove,
  dropOver,
  dropTaken,
  ownerAtPoint,
  paneAtPoint,
  placeOf,
  tabDrag,
  tabMover,
  surfaceMoveChanges,
  tabMoveChanges,
  tilesFirst,
  useDragsFromOtherWindows,
  useTabDrag,
  type TabDrag,
  type SurfaceMove,
  type TabMove,
} from '../session/shell-moves';
import { isOwn } from '../session/own-halves';
import { boardDrop, goesBack, isSimulatorDrag, simulatorDrop, whiteboardOfDrag } from '../session/window-drags';
import { surfaceKey } from '@agent-board/daemon/window-layout';
import { documentSurfaceOf, gateSurfaceOf, liveShellCount, planSurfaceOf, pullRequestSurfaceOf, tabSurface } from '../session/tabs';
import { poppedOut as poppedOutSessions, shownWindow, type SessionWindowEntry } from '../windows/session-windows';
import { doBoardAgentAction } from '../windows/pop-out-actions';
import { BoardBackdrop } from './BoardBackdrop';
import { HuddleBoard, useBoardLevel } from './HuddleBoard';
import { ExpandedMember } from './ExpandedTile';
import { moveRequestOf } from './move-to-board';
import { boardRowAt, MoveToBoardContext, useMoveToBoard } from './use-move-to-board';
import { PrefabBoard, type PrefabBoardStart } from '../crews/PrefabBoard';
import { FlowBoard } from '../flowboard/FlowBoard';
import { SaveAsPrefab } from '../crews/SaveAsPrefab';
import { libraryBoard, newPrefab } from '../crews/prefab-board';
import { draftedMessage, openDraft } from '../crews/prefab-drafts';
import { keptFocus, levelOf, memberNodeId, zoomsInto, type HuddleBoardFocus } from './huddle-board';
import { oneAtATime } from './one-at-a-time';
import { installWheelLatch } from './wheel-latch';
import { CanvasLayer } from './items/CanvasLayer';
import { installWholeLines } from './items/whole-line';
import { CONNECTOR_LABEL_PLACES, ConnectorActionsContext, type ConnectorActions } from './connectors/actions';
import { ConnectorEdge, ConnectorMarkers } from './connectors/ConnectorEdge';
import { withConnectorHandles } from './connectors/ConnectorHandles';
import { setNearNode, useFindNear } from './connectors/near';
import {
  connectorEdges,
  CONNECTOR_EDGE_PREFIX,
  connectorIdOf,
  endOfNode,
  isConnectorEdge,
  nearestSide,
  newEndAt,
  nodeIdOf,
  shapeOf,
  withConnector,
  withConnectorParams,
  withoutConnectorsOn,
  createParamsOf,
} from './connectors/endpoints';
import { AddZonePopover } from './AddZonePopover';
import { draggedZoneLayout, popoverPlacement } from './add-zone';
import { AgentFlowEdge, BriefEdge, FlowEdgeActionsContext, type FlowEdgeActions } from './FlowEdge';
import { FlowLinksContext, useFlowLinks, type FlowAsk } from '../flowboard/flow-links';
import { TakenJobsContext, useTakenJobs } from './items/taken-jobs';
import { queueData, type FedCrew } from './items/queue-card';
import { defaultSimulator, simulatorData, simulatorItemData, simulatorOnBoard } from './items/simulator-tile';
import { addToWindow, refreshSimulators, turnOnSimulator } from './items/use-simulators';
import { draggedJob, JOB_DRAG, openHandOn, QueueBoardContext, setJobDropOver, startJobDrag, stopGoingThroughUnless, takesJobFrom, type QueueBoard } from './items/queue-board';
import { HandOnHost } from './items/HandOn';
import { WhiteboardFullHost } from './items/WhiteboardFull';
import { WHITEBOARD_MIN_SIZE } from './items/whiteboard-frame';
import { askStart } from '../whiteboard/sheet-starts';
import { canGoToHuddle, goingTooLine, frameFromTabChange, frameStays, huddleChange, huddleTaking, leftBehind, stillLeftBehind, whiteboardTabDrop } from '../whiteboard/whiteboard-moves';
import { LeftBehindChoice } from '../whiteboard/WhiteboardMoves';
import { useNewWhiteboard, WhiteboardStoreContext } from '../whiteboard/whiteboards';
import { DrainSheetHost } from './items/DrainSheet';
import { FLOW_EDGE_TYPE, flowEdgeIdOf, flowEdgeIdsOf, flowEdges, type FlowRailData, handoffEnds, HandoffsContext, isFlowEdge, NEW_EDGE_LABEL, panClear } from './flow-edges';
import { useFlowEdges } from './use-flow-edges';
import { asDrawn, handoffLinks, withWorkLaidOut } from './drawn-board';
import { CardReadsProvider, useCardReads, type CardActions } from './card-reads';
import { toDone, undoCleanUp } from './done-lines';
import { useSpineJoined } from './use-spine-joined';
import { foldedSessionIds, foldedToast, roomOf, unfoldedToast, unfoldMoves } from './fold-zone';
import { letGoFoldedTerminals } from '../session/TerminalPane';
import { letGoFoldedChats } from '../session/KeptChatView';
import { clusterMoved, clusterPlacesOf, clusterTileDrops, foldedStack, laidOutTile, pinnedLead, withClusterDraft, type ClusterDraft, type LanesDraft } from './shelves';
import { useClusterStyle, useClusterStyleLoaded } from './cluster-style';
import { unpinned } from '@agent-board/daemon/cluster-layout';
import { lanesInside } from '@agent-board/daemon/shelf-layout';
import { newStageBoardPlace, stageBoardDropPlace, stageBoardDrops, stageBoardResizes } from './stage-boards';
import { ShelvesContext } from './ShelvesView';
import { useStageLater } from './use-stage-later';
import { useShelves } from './use-shelves';
import { useIncoming } from './use-incoming';
import { ConnectionLine, HandingOffContext } from './ConnectionLine';
import { HandOffChooser } from './connectors/HandOffChooser';
import { EdgeRules } from './EdgeRules';
import { MasterPanel } from '../master/MasterPanel';
import { masterRails } from '../master/master-view';
import { useMasterPanel } from '../master/use-master-panel';
import { BRIEF_EDGE_TYPE, briefEdges, issueCardFor } from './brief-edges';
import { handlesLost } from './handle-bounds';
import { IssueCardDialog } from './IssueCardDialog';
import { closeBox, openBox, openIfNone, zoneChanged, type NewAgentBox, type NewAgentFor } from './new-agent-box';
import { minimapLook } from './minimap';
import { rebasedReplaces, replaceBases } from './node-replace';
import { runOnceCreated } from './once-created';
import { droppedLayout, withSavedLayout, withZone } from './zone-nodes';
import { fitsToSave } from './zone-fit';
import type { States } from './editing/history';
import { SelectionBox, SnapGuides } from './editing/SelectionOverlays';
import { useAskClaude } from './ask/AskClaude';
import { SuggestionActionsContext, SuggestionGhosts, useSuggestionCommands } from './ask/SuggestionGhosts';
import { useShownDocuments } from '../doc/use-shown-documents';
import { CREW_STOP_LINE, agentDeleteAsk, agentLine, busyDeleteAsk, externalEnded, externalLine, sameDelete, type PendingDelete } from './editing/delete-plan';
import { useEditing } from './editing/use-editing';
import { renameDirect, renameKey, paneLabel, RenameRequestContext, type RenameTarget } from './rename';
import { zoneDeleteText, type ZoneToDelete } from './editing/delete-zones';
import { agentDeleteChanges, deleteChanges, historyKey, itemChange, patched, useHistory, type BoardState, type Change, type DissolvedGroup } from './editing/use-history';
import { cleanUpMessage, layoutChoiceStep, movedToDoneMessage, placedByHandPatch, placementStep, resizeMove, tileMoveStep, tileStepAction, zoneTidy } from './hand-moves';
import { useSnapping } from './editing/use-snapping';
import { createFrameDrag } from './frame-drag';
import type { Size } from './popup-size';
import { keptOnBoard as keptOnBoardOf, tidySize, VIEW_FOLLOW_DELAY_MS } from './expanded';
import { expandedTrace, FIT_NOTED_MS } from './expanded-trace';
import { movingLayer } from './moving-layer';
import { agentOpenRoute, OPEN_TILE_WINDOW_PATH, tileOpenAction } from './click-opens';
import { AgentPopup } from './AgentPopup';
import { BoardWindowsContext } from './agent-view/AgentView';
import { poppedOutOf, popUpEnded, popUpHelpers, popUpPlan, popUpShown, whiteboardTab } from './agent-popup';
import { focusTile, pulseTile } from './tile-attention';
import { crewFrames, crewMoves, frameableTiles, landingRects, withCrewFollowing } from './crews';
import { useControlsAwayKey } from './controls-away';
import { usePart, usePartDrawn } from './board-parts';
import { restoreViewSettings, setViewSetting, useViewSettings } from './view-settings';
import { ConnectionCountsContext, drawnEdges, edgeCounts, nextConnectionsView, shownEdges, typingInTile } from './connections-view';
import { railOf, withRailSelected } from './rails';
import { AgentNoteLookContext } from './items/agent-note-look';
import { agentNoteTethers, isTether, TETHER_EDGE_TYPE } from './items/agent-note-tethers';
import { TetherEdge } from './items/TetherEdge';
import {
  backInPlace,
  boundsOnBoard,
  isItemNode,
  ITEM_NODE_PREFIX,
  ItemActionsContext,
  placeOnBoard,
  SeveralSelectedContext,
  restoredUpdate,
  withItem,
  withoutItem,
  type ItemActions,
  type ItemNodeType,
  UNSAVED_BOARD,
} from './items/items';
import { MIN_SHAPE_SIZE } from './items/ShapeNode';
import { cardOfRunningCrew, crewCardData, fedCrewsOf } from './items/crew-card';
import { SHAPES } from './items/shapes/catalogue';
import { QuickInsert } from './items/shapes/QuickInsert';
import { lastShape, noteShapeUsed } from './items/shapes/recents';
import { newShapeData } from './items/text-style';
import { ITEM_KINDS, ITEM_NODE_TYPES, type ItemKind } from './items/kinds';
import { itemKindLabel } from './items/kind-labels';
import { liveRotations, LiveRotationsContext, withRotation } from './items/Rotatable';
import type { BoardRequest, ScreenPoint, WindowTarget } from '../../../preload/api';
import { VIEW_KEYS } from '../../../shared/view-saver';
import { useProvideBoardCommands, type BoardCommands } from './commands';
import { tileSizeOf, withTileSize } from './tile-size';
import { AGENT_TILE_SIZE, freeItemSpot, freeZoneSpot, inFreeArea, isFolded, laysOutItsTiles, overlaps, TILE_GAP, ZONE_PADDING, zoneGrid, type Point } from '@agent-board/daemon/board-layout';
import { STAGE_BOARD_KIND } from '@agent-board/daemon/stage-board';
import { arrangeBoard as arrangeBoardLayout } from '@agent-board/daemon/arrange-board';
import { tidyLoose as tidyLooseLayout, tidyZone as tidyZoneLayout } from '@agent-board/daemon/board-tidy';
import { rowItemPlan, rowItemsOf, rowObstacles } from '@agent-board/daemon/zone-top-row';
import { LinkIssueDialog } from './LinkIssueDialog';
import { ClockDialog } from './ClockDialog';
import { clockData, clockTethers, type ClockEditing } from './clocks';
import { useClockStatuses } from './use-clocks';
import { GateCommandDialog } from '../gate/GateCommandDialog';
import { ResumeExternalDialog } from './ResumeExternalDialog';
import { NewAgentDialog } from './NewAgentDialog';
import { RestartWithDialog } from './RestartWithDialog';
import { CrewFlow, prefabNamed, type CrewFlowStart } from '../crews/CrewFlow';
import { usePrefabs } from '../crews/prefab-store';
import { RoleTemplatesDialog } from './RoleTemplatesDialog';
import { DefaultRepoDialog } from './DefaultRepoDialog';
import { useRestartBanner } from './RestartBanner';
import { useBoardData, type SavedView } from './use-board-data';
import { showDeleted, showKept } from '../chrome/deleted-toast';
import { agentTitle, shellTitle, useBoardWindows, type KeptOnBoard } from './use-board-windows';
import { useExpandedTiles } from './use-expanded-tiles';
import { clearRooms, coveredView, fitView, followExpanded, topChrome, UNCOVERED } from './view-follow';
import { DEFAULT_REPRESENTATION, RepresentationProvider } from './representations';
import { TileNode } from './TileNode';
import { TileMenuBoardContext } from './tile-menu-board';
import { ClickOpensContext, ShellFoldersContext, HuddleViewsContext, TileActionsContext, type ShellFolders, type TileActions, type TileData, type TileNodeType } from './tile';
import {
  DRAGGED_TILE_Z_INDEX,
  drawnIn,
  isSessionTile,
  boardToArrange,
  isStartTile,
  isZone,
  layoutOf,
  shellWithPane,
  compactSizeOf,
  sizeOfNode,
  subjectOf,
  tileNodeId,
  tileSubject,
  withTiles,
  type BoardNode,
  savedMove,
  savedPlace,
} from './tiles';
import { draggedBox, ToolOverlay, TOOL_DRAG_MIN, type ArmedTool, type TilePlace, type TilePlacing } from './ToolOverlay';
import { inNextZone, landingIn, PLACING_CANCELLED, shiftToShow, startSpot, tileAt, type PlacedTool } from './placing';
import { useAgentStarts } from './use-agent-starts';
import { usePlaceSession } from './use-place-session';
import { dropPlace, issueStartIn } from './place-session';
import type { ZoneBindingActions } from './menu-model';
import {
  ZoneBindingContext,
  DropTargetContext,
  SaveZoneLayoutContext,
  whyNoAgents,
  ZoneLanesContext,
  ZoneResizeContext,
} from './zone-contexts';
import { ZoneNode, type ZoneNodeType } from './ZoneNode';
import { ZoneTrackerDialog } from './ZoneTrackerDialog';
import { droppedOnto } from './displace';
import { DRAG_THRESHOLD, useTileMoves } from './use-tile-moves';
import { useBoardMenu } from './use-board-menu';
import { useBoardShortcuts } from './use-board-shortcuts';
import { useDeleteSelection } from './use-delete-selection';
import { useRenameRequests } from './use-rename-requests';
import { boardKeysBlocked, CONTROLS, leaveIslands, quickInsertAt, SESSION_SURFACES } from './board-shortcuts';
import type { SheetContext } from '../keys/cheat-sheet';
import { selectionSheet } from './selection-sheet';
import { useCheatSheet } from '../keys/CheatSheet';
import { binding, isActive, keyText, pressed } from '../keys/registry';
import { isTyping } from '../keys/typing';
import { useEscStep } from '../keys/esc-ladder';
import { useMenuBarKey, useMenuBarWhen } from '../keys/menu-bar-bridge';
import { centreOf, contains } from '../geometry';
import { useZoneResize } from './use-zone-resize';
import { useMeasuredBoxes } from './measured-boxes';
import { AgentNoteMeasurer } from './items/AgentNoteMeasurer';
import { CAPTURE_FRAME, captureViewport, edgesAmong, nodesInZone, useCaptureReady } from './capture-mode';
import { arrival, boardStartPath, boardToSwitchTo, onBoard, sessionsOnBoard, shownOffBoard } from './current-board';
import { useBoardSwitch, useCurrentBoard } from './use-current-board';
import { useNeedsYouHere } from '../inbox/needs-you-here';
import { useDemoCamera } from '../demo/use-demo-camera';
import { useNeedsYouShows } from '../needs-you-setting';

// Module-level so React Flow never sees a new object and re-mounts every node.
const nodeTypes: NodeTypes = {
  zone: withConnectorHandles(ZoneNode),
  tile: withConnectorHandles(TileNode),
  // An item's connector handles turn with it.
  ...Object.fromEntries(Object.entries(ITEM_NODE_TYPES).map(([type, node]) => [type, withRotation(withConnectorHandles(node))])),
};
/** How long the toast a tidy shows stays up: long enough to reach its Undo. */
const CLEAN_UP_TOAST_MS = 8000;
/** How long the toast that an agent drafted a prefab stays up: long enough to reach its Open on its board. */
const DRAFTED_TOAST_MS = 15000;

/** How long a tile's hidden connections stay shown after the pointer leaves it, to reach one. */
const HOVER_GRACE_MS = 400;
/** What opening an agent from outside its tile opened: nothing, when the pop-up refused or a folded zone was shown instead. */
type AgentOpened = 'popup' | 'window' | 'expand' | 'none';

const edgeTypes: EdgeTypes = { connector: ConnectorEdge, [BRIEF_EDGE_TYPE]: BriefEdge, [FLOW_EDGE_TYPE]: AgentFlowEdge, [TETHER_EDGE_TYPE]: TetherEdge };

/**
 * Where a connector dragged from a handle was let go: on an object, on empty board, or on
 * something else, such as the toolbar, where nothing is made. A zone counts only by its tab (or a handle): its body is
 * where a new note goes.
 */
type ConnectorDrop = { type: 'node'; nodeId: string } | { type: 'board' } | { type: 'nothing' };

function dropAt(point: { x: number; y: number }, zoneIds: ReadonlySet<string>): ConnectorDrop {
  for (const element of document.elementsFromPoint(point.x, point.y)) {
    const node = element.closest<HTMLElement>('.react-flow__node');
    const nodeId = node?.dataset.id;
    if (nodeId !== undefined) {
      if (zoneIds.has(nodeId) && element.closest('.zone-tab') === null) continue;
      return { type: 'node', nodeId };
    }
    if (element.classList.contains('react-flow__pane')) return { type: 'board' };
    if (element.closest('.react-flow__panel, .react-flow__minimap, .react-flow__controls, .connector-bar, .connector-label, .connector-end-label')) {
      return { type: 'nothing' };
    }
  }
  return { type: 'nothing' };
}

/** The zoom ⌘K flies the board in to, at least, to show a tile: its name and state read. */
const READABLE_ZOOM = 1;

/** Where a mouse event is on the screen; undefined for a touch. */
function pointOf(event: unknown): { x: number; y: number } | undefined {
  const { clientX, clientY } = event as { clientX?: unknown; clientY?: unknown };
  return typeof clientX === 'number' && typeof clientY === 'number' ? { x: clientX, y: clientY } : undefined;
}

/**
 * Gives the keyboard to the board once the windows a move changed have settled (a window whose tab went shows another,
 * whose terminal would take it), so ⌘Z takes the move back, as it does any board edit.
 */
function keyboardToBoard(): void {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest(SESSION_SURFACES) !== null) active.blur();
    }),
  );
}

/** After a move, or its undo or redo: the board has the keyboard, and so does no popped-out window's terminal. */
function movesSettled(): void {
  keyboardToBoard();
  window.agentBoard.tabDrags.settled();
}

/**
 * Moves a pull request, web or session tab between windows (slice 4), as the daemon lays both out: a web
 * tab's page handed off first, so the window it goes to takes it as it is, and handed back if the move fails.
 */
async function moveSurface({ surface, from, to }: SurfaceMove) {
  const web = surface.kind === 'web' ? surface.id : undefined;
  if (web !== undefined) await window.agentBoard.webTabs.handOff(web);
  try {
    return await window.agentBoard.shells.moveSurface(surface, from, to);
  } catch (error) {
    if (web !== undefined) await window.agentBoard.webTabs.cancelHandOff(web);
    throw error;
  }
}

/** A tile with a session window (an agent's or a shell's), as the session window's steps see it: an external has none. */
function navSessionOf(node: TileNodeType): NavSession[] {
  const { agent, shell } = node.data;
  const target: WindowTarget | undefined =
    agent !== undefined
      ? { kind: 'session', id: agent.sessionId, title: agentTitle(agent) }
      : shell !== undefined
        ? { kind: 'shell', id: shell.id, title: shellTitle(shell) }
        : undefined;
  return target === undefined ? [] : [{ target, zoneId: node.parentId ?? null, ...node.position }];
}

/** Places sent for a zone's clusters, and whether the daemon has answered them. */
type SentPlaces = { style: ClusterStyle; places: ClusterPlaces; answered?: boolean };

/** The infinite board (ADR-0003): zones from the daemon, tiles drawn by the board's representation. */
export function Board() {
  return (
    <ReactFlowProvider>
      <BoardView />
    </ReactFlowProvider>
  );
}

/** The toast id of the board's one notice: a newer failure replaces it, so they don't pile up. */
const NOTICE = 'board-notice';

/** Closes every confirmation of deleting a session. */
const DELETE_FINAL = "Deleting a session can't be undone.";
/** The keys that delete the selection on the main board, while it is the level shown. */
const DELETE_KEYS = ['Backspace', 'Delete'];

/** The id of the hint shown while a "Connect to…" waits for its other end. */
const CONNECT_HINT = 'connect-to';

function BoardView() {
  const [nodes, setNodes] = useNodesState<BoardNode>([]);
  /** The board this window shows, with its camera (ADR 0030); a capture window shows its zone, whatever board it is on. */
  const currentBoard = useCurrentBoard();
  const boardId = CAPTURE_FRAME === undefined ? currentBoard.board?.id : undefined;
  const toasts = useToast();
  const openBoard = currentBoard.open;
  // The same each time, as a flow board draws every step again when it changes.
  const openFlowBoard = useCallback((id: string) => void openBoard(id), [openBoard]);
  /** Shows why something failed, as the board's one notice; `retry` tries it again. Undefined takes it down. */
  const setNotice = useCallback(
    (notice?: { message: string; retry?: () => void }) => {
      if (notice === undefined) toasts.dismiss(NOTICE);
      else {
        const { message, retry } = notice;
        toasts.show({ id: NOTICE, tone: 'error', message, action: retry && { label: 'Retry', onClick: retry } });
      }
    },
    [toasts],
  );
  /** Shows why `action` failed. */
  const report = useCallback(
    (action: string, retry?: () => void) => (error: unknown) =>
      setNotice({ message: `Could not ${action}: ${errorMessage(error)}`, retry }),
    [setNotice],
  );
  /** The connectors selected, by id. React Flow reports a selection, and the edges are drawn from `connectors`. */
  const [selectedConnectors, setSelectedConnectors] = useState<ReadonlySet<string>>(new Set());
  const selectedConnectorsRef = useRef(selectedConnectors);
  selectedConnectorsRef.current = selectedConnectors;
  /** Whether a drag snaps to the grid rather than to what is near it; kept in the view state. */
  const [grid, setGrid] = useState(false);
  /** What was selected as a Shift-drag on empty board or a zone's bare body began: its marquee adds to that (WbTools). */
  const keptSelection = useRef<{ nodes: ReadonlySet<string>; connectors: ReadonlySet<string> }>(undefined);
  /** The connector label being typed. */
  const [editingConnector, setEditingConnector] = useState<ConnectorActions['editing']>();
  /**
   * The node a connector is being dragged from a handle of, while it is: the object near the pointer shows its handles
   * (`useFindNear`), and the one under it is marked.
   */
  const [connecting, setConnecting] = useState<string>();
  /** Whether the connector being dragged leaves an agent's tile, so could be a hand-off. */
  const connectingFromAgent = useRef(false);
  /** Whether ⌥ is held while it is, so let go on another agent's tile it is a hand-off: only agents' tiles are targets. */
  const [handingOff, setHandingOff] = useState(false);
  /** Whether Escape has called off the hand-off being dragged: letting go then joins nothing. */
  const handOffCancelled = useRef(false);
  /** A connector just dropped from one agent's tile on another's, until the chooser says what it is. */
  const [handOffChoice, setHandOffChoice] = useState<{ connectorId: string; from: string; to: string; toSide: FlowEdgeSide; at: { x: number; y: number } }>();
  /** The zone a new agent is being asked for, with the issue it starts from and where its tile goes, if known. */
  const [newAgent, changeNewAgent] = useState<NewAgentBox>();
  const setNewAgent = useCallback((what: NewAgentFor | undefined) => changeNewAgent(what && openBox(what)), []);
  const setNewAgentZone = useCallback((zone: Zone | undefined) => setNewAgent(zone && { zone }), []);
  const [trackerZone, setTrackerZone] = useState<Zone>();
  /** The group whose default repo is being picked. */
  const [defaultRepoZone, setDefaultRepoZone] = useState<Zone>();
  /** Where Add zone's outline is on the board, and the tab it opened on, while it is open. */
  // The zone last brought into view, from the zones pill, the board menu or ⌘K: the zones pill keeps it in view.
  const [currentZone, setCurrentZone] = useState<string>();
  const [addingZone, setAddingZone] = useState<{ layout: ZoneLayout; source: ZoneSource }>();
  /** The zone whose issue is being picked, for its card or an agent. */
  const [issueZone, setIssueZone] = useState<Zone>();
  /** The zone a dragged tile or note would move into if dropped now. */
  const [dropTarget, setDropTarget] = useState<string>();
  /** The agent whose issue is being picked, and its zone. */
  const [linking, setLinking] = useState<{ agent: Agent; zone: Zone }>();
  /** The clock whose editor is open, or the agent a new one is for. */
  const [clockEditing, setClockEditing] = useState<ClockEditing>();
  const [gateCommandZone, setGateCommandZone] = useState<Zone>();
  const [roleTemplatesZone, setRoleTemplatesZone] = useState<Zone>();
  const [crewFlow, setCrewFlow] = useState<CrewFlowStart>();
  // A board just made from a crew prefab: its prompt box waits for that board to be the one shown, so it lists that
  // board's zones and not the ones of the board it was made from.
  const [crewOnBoard, setCrewOnBoard] = useState<{ prefab: string; zone: Zone | undefined; boardId: string }>();
  useEffect(() => {
    if (crewOnBoard === undefined || crewOnBoard.boardId !== boardId) return;
    setCrewOnBoard(undefined);
    const prefab = prefabNamed(crewOnBoard.prefab);
    if (prefab !== undefined) setCrewFlow({ kind: 'prompt', prefab, zone: crewOnBoard.zone });
  }, [crewOnBoard, boardId]);
  /** A crew prefab open on its own board, zoomed into as a huddle's is. */
  const [prefabLevel, setPrefabLevel] = useState<PrefabBoardStart>();
  // Whether the one open holds changes not saved yet, as it last said.
  const prefabEdited = useRef(false);
  /**
   * Every way in to a prefab's board: one open with changes not saved yet is never swapped for another, which would
   * throw them away. Its own Save or Back does that, asking first.
   */
  // Read through the ref alone, never what was open when it was made, so a command kept from an older render guards too.
  const prefabHeld = useCallback(() => {
    if (prefabEdited.current) toasts.show({ id: 'prefab-open', tone: 'info', message: 'Save or leave the prefab that’s open first: its changes aren’t saved.' });
    return prefabEdited.current;
  }, [toasts]);
  const openPrefab = useCallback(
    (start: PrefabBoardStart) => {
      if (!prefabHeld()) setPrefabLevel(start);
    },
    [prefabHeld],
  );
  const leavePrefab = useCallback(() => {
    prefabEdited.current = false;
    setPrefabLevel(undefined);
  }, []);
  const prefabSaysEdited = useCallback((edited: boolean) => {
    prefabEdited.current = edited;
  }, []);
  /** Opens a draft an agent made on its prefab's board: not while another holds changes, as opening one closes a drafter started for it. */
  const openDraftById = useCallback(
    (id: string) => {
      if (prefabHeld()) return;
      openDraft(id).then(openPrefab, (failure: unknown) => toasts.show({ id: 'prefab-open', tone: 'error', message: `Could not open the draft: ${errorMessage(failure)}` }));
    },
    [openPrefab, prefabHeld, toasts],
  );
  // As an agent drafts a prefab, wherever it was asked: the toast opens it.
  useEffect(
    () =>
      window.agentBoard.orchestrators.onDraft((event) => {
        if (event.type !== 'prefabDraft.added') return;
        toasts.show({ id: `prefab-draft:${event.draft.id}`, message: draftedMessage(event.draft), lingerMs: DRAFTED_TOAST_MS, action: { label: 'Open on its board', onClick: () => openDraftById(event.draft.id) } });
      }),
    [openDraftById, toasts],
  );
  // Save as prefab…, open beside the agent's tile it was asked from.
  const [savingPrefab, setSavingPrefab] = useState<Agent>();
  /** The builder of a crew just started, until its tile is on the board to show. */
  const [crewStarted, setCrewStarted] = useState<string>();
  // Keeps the library followed, and the board's right-click menu current with it; a Classic zone's ⋯ follows it itself.
  usePrefabs();
  /** Set once the expanded tiles are: a pinned expanded agent's tile is shown in place of its session window. */
  const keptOnBoard = useRef<KeptOnBoard>(() => false);
  /** Set once the board's commands are: opens an agent as a double-click on its tile does (`openAgentAsSet`). */
  const openAsSet = useRef<(agent: Agent, then?: (opened: AgentOpened) => void) => AgentOpened>(() => 'none');
  /** The boards and what is drawn, as they are now, for opening an agent on another board (`boardToSwitchTo`). */
  const switchingRef = useRef({ boards: currentBoard.boards, boardId, nodes });
  switchingRef.current = { boards: currentBoard.boards, boardId, nodes };
  /** An agent opened from another board, waiting for its board to be shown, and what to ask of it once it opens. */
  const openOnArrival = useRef<{ sessionId: string; then?: (opened: AgentOpened) => void } | undefined>(undefined);
  const { windows, windowsRestored, windowsRef, showWindow, closeWindow, minimiseWindow, popOut, popOutTabWindow, openShell, openAgent, poppedOut, onShellChange } = useBoardWindows(keptOnBoard);
  const minimiseSaying = useRef<(shown: SessionWindowEntry) => void>(() => {});
  minimiseSaying.current = useMinimiseSaying();
  // Read when ⌘K opens a reviewer beside its pull request.
  const rounds = useReviews();
  /** The view settings every window shares: what a double-click opens, how agent notes look, which connections and tethers are drawn. */
  const { clickOpens, connections, agentNoteLook, huddlesOpenAs } = useViewSettings();
  const tethers = usePartDrawn('tethers');
  const connectionsRef = useRef(connections);
  connectionsRef.current = connections;
  const cycleConnections = useCallback(() => setViewSetting('connections', nextConnectionsView(connectionsRef.current)), []);
  /** The tile the pointer is over, whose own connections show meanwhile, and a moment after it leaves: time to reach one. */
  const [hoveredTile, setHoveredTile] = useState<string>();
  const hoverEnds = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Always followed, but kept in state only while some are hidden: the board redraws for it, and not at all with all drawn.
  const hoveredNow = useRef<string>(undefined);
  /** The tile a field with the keyboard is in, as one clicked into to type: hovering it shows none of its connections. */
  const [typingTile, setTypingTile] = useState<string>();
  // Followed like the hover, in state only while some are hidden: on each focus change, and read again on each hover, as
  // a field that goes with its tile (collapsed, closed) may take the keyboard away without saying so.
  const typingNow = useRef<string>(undefined);
  const followTyping = useCallback((target: EventTarget | null) => {
    typingNow.current = typingInTile(target);
    if (connectionsRef.current !== 'all') setTypingTile(typingNow.current);
  }, []);
  const hoverTile = useCallback((id: string | undefined) => {
    clearTimeout(hoverEnds.current);
    const set = (to: string | undefined) => {
      hoveredNow.current = to;
      if (connectionsRef.current !== 'all') setHoveredTile(to);
    };
    followTyping(document.activeElement);
    if (id !== undefined) set(id);
    else hoverEnds.current = setTimeout(() => set(undefined), HOVER_GRACE_MS);
  }, [followTyping]);
  useEffect(() => setHoveredTile(connections === 'all' ? undefined : hoveredNow.current), [connections]);
  useEffect(() => () => clearTimeout(hoverEnds.current), []);
  useEffect(() => {
    const focusIn = (event: FocusEvent) => followTyping(event.target);
    // Focus leaving the window (another app, a session window) keeps its field: it takes the keyboard back on return.
    const focusOut = (event: FocusEvent) => followTyping(event.relatedTarget ?? (document.hasFocus() ? null : document.activeElement));
    document.addEventListener('focusin', focusIn);
    document.addEventListener('focusout', focusOut);
    return () => {
      document.removeEventListener('focusin', focusIn);
      document.removeEventListener('focusout', focusOut);
    };
  }, [followTyping]);
  useEffect(() => setTypingTile(connections === 'all' ? undefined : typingNow.current), [connections]);
  // Who is in each crew frame, where the tiles are saved: for the tiles, and for an expanded tile to push each crew
  // aside as one; kept while the same so a frame moving with its crew redraws only the zones.
  const savedFrames = useMemo(() => crewFrames(frameableTiles(nodes)), [nodes]);
  const crewsKey = savedFrames.map((frame) => frame.members.join(' ')).join('\n');
  const crewBlocks = useMemo(
    () => (crewsKey === '' ? [] : crewsKey.split('\n').map((members) => members.split(' ').map((id) => tileNodeId('agent', id)))),
    [crewsKey],
  );
  /** Where the changes put each node they moved since the drag began, snapped: ahead of what the board has drawn. */
  const placed = useRef(new Map<string, XYPosition>());
  const flowStore = useStoreApi<BoardNode>();
  // The expanded-tile trace reads the view from here.
  useEffect(
    () =>
      expandedTrace.watchView(() => {
        const [x, y, zoom] = flowStore.getState().transform;
        return { x, y, zoom };
      }),
    [flowStore],
  );
  /**
   * React Flow's node changes applied, with an orchestrator's crew dragged along with it. A replace is laid over the
   * board's node as it is by then, from the copy React Flow made it from (read now, before that copy catches up).
   */
  const applyNodeChanges = useCallback(
    (changes: NodeChange<BoardNode>[]) => {
      const bases = replaceBases(changes, flowStore.getState().nodeLookup);
      for (const change of changes) {
        if (change.type === 'position' && change.position !== undefined) placed.current.set(change.id, change.position);
      }
      setNodes((current) => applyFlowNodeChanges(withCrewFollowing(rebasedReplaces(changes, bases, current), current), current));
    },
    [setNodes, flowStore],
  );
  /** The agent the user asked to open from its notification, until the board has its agents to open it. */
  const [openRequest, setOpenRequest] = useState<string>();
  const [pendingDeletes, setPendingDeletes] = useState<PendingDelete[]>([]);
  const pendingDelete = pendingDeletes[0];
  /** Asks the user to confirm a delete, after any already waiting. */
  const askDelete = useCallback(
    (ask: PendingDelete) => setPendingDeletes((current) => (current.some((known) => sameDelete(known, ask)) ? current : [...current, ask])),
    [],
  );
  /** Drops the delete being asked about: it was confirmed or cancelled. */
  const settleDelete = useCallback(() => {
    setPendingDeletes((current) => current.slice(1));
    setCloneTicked(false);
    setDropTicked(false);
  }, []);
  /** Whether the box a delete offers (`cloneLabel`) is ticked: it starts unticked for each. */
  const [cloneTicked, setCloneTicked] = useState(false);
  /** Whether the whiteboards a delete asks about (`whiteboards`) go with their huddle: they start as going on the board. */
  const [dropTicked, setDropTicked] = useState(false);
  const whiteboardStore = useContext(WhiteboardStoreContext);
  const leftBehindBy = useCallback((agents: readonly Agent[]) => leftBehind(whiteboardStore.all().values(), agents.map((agent) => agent.sessionId)), [whiteboardStore]);
  /** The home directory loose shells start in, for shell tiles' folder chips and `~` in paths; undefined until the daemon says. */
  const home = useHomeDir();
  /** An ended agent to restart once the user says so, as the shell its pane dropped into is running something. */
  const [pendingRestart, setPendingRestart] = useState<{ sessionId: string; message: string }>();
  /** The agent whose ⋯ › Restart with… is open. */
  const [restartingWith, setRestartingWith] = useState<Agent>();
  /** A failed start to start again once the user confirms its warning: its worktree has Codex config of its own. */
  const [confirmingStart, setConfirmingStart] = useState<AgentStart>();
  /** The external session being resumed in agent-board, and where the board draws a tile it slotted into its zone. */
  const [resumingExternal, setResumingExternal] = useState<{ session: ExternalSession; position?: { x: number; y: number } }>();
  const { flowToScreenPosition, getInternalNode, getNodes, getZoom, screenToFlowPosition, setViewport, updateNodeData } = useReactFlow<BoardNode>();

  const container = useRef<HTMLDivElement>(null);
  /** What is drawn over the view: the side panels open over the board (the Captain's pane, Edge rules), and the minimap and the zoom bar in its corner. */
  const coveredNow = useCallback(() => {
    const { domNode } = flowStore.getState();
    return domNode === null || container.current === null ? UNCOVERED : coveredView(domNode, container.current);
  }, [flowStore]);
  /** The parts of the view nothing is drawn over. Everything the board brings into view lands in one. */
  const clearView = useCallback(() => {
    const { width, height } = flowStore.getState();
    return clearRooms({ width, height }, coveredNow());
  }, [flowStore, coveredNow]);
  /**
   * Brings a part of the board into view, zooming out if it must but never in. Not `fitView({ nodes })`: that waits for
   * the node to be measured, and a node off-screen is culled, so never measured, and the view jumps to the board's origin.
   */
  const bringIntoView = useCallback(
    (rect: Rect) => {
      const { minZoom } = flowStore.getState();
      expandedTrace.noteView('bringIntoView');
      void setViewport(fitView(rect, clearView(), minZoom, getZoom()), { duration: motionDuration(tokenNumber('--motion-base')) });
    },
    [flowStore, setViewport, getZoom, clearView],
  );
  /** Where the board is flying to, and until when: a tile expanded meanwhile is followed from there. */
  const flight = useRef<{ view: Viewport; until: number }>(undefined);
  /**
   * Flies the board to a part of it: centred, zoomed in to a size to read if the board is zoomed out past it, or out
   * as far as it must to fit. With reduced motion it jumps there. Returns how long the flight takes, in ms.
   */
  const flyTo = useCallback(
    (rect: Rect) => {
      const { minZoom } = flowStore.getState();
      const duration = motionDuration(tokenNumber('--motion-base'));
      expandedTrace.noteView('flyTo');
      const view = fitView(rect, clearView(), minZoom, Math.max(getZoom(), READABLE_ZOOM));
      flight.current = { view, until: performance.now() + duration };
      void setViewport(view, { duration });
      return duration;
    },
    [flowStore, setViewport, getZoom, clearView],
  );
  /** The part of the board in view. */
  const viewRect = useCallback(() => {
    const { width, height, transform } = flowStore.getState();
    const [x, y, zoom] = transform;
    return { x: -x / zoom, y: -y / zoom, width: width / zoom, height: height / zoom };
  }, [flowStore]);
  /** Where the pointer last was over the board, in screen coordinates: where `N` puts a new note. */
  const pointer = useRef<{ x: number; y: number }>(undefined);
  /** The board's nodes as last rendered, for callbacks that run as a node goes, before React Flow has caught up. */
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  /** Zone `id`'s node, as last rendered. */
  const zoneNodeOf = useCallback((id: string) => nodesRef.current.filter(isZone).find((node) => node.id === id), []);
  /** Changes what zone `id` shows, ahead of the daemon. */
  const patchZone = useCallback(
    (id: string, changes: Partial<Zone>) =>
      setNodes((current) => {
        const known = current.filter(isZone).find((node) => node.id === id);
        return known === undefined ? current : withZone(current, { ...known.data.zone, ...changes });
      }),
    [setNodes],
  );
  /** Shows a zone as the daemon has saved it. */
  const takeZone = useCallback((zone: Zone) => setNodes((current) => withZone(current, zone)), [setNodes]);
  /** Items made here that the daemon hasn't confirmed yet: a change to one waits for it. */
  const pendingCreates = useRef(new Map<string, Promise<unknown>>());
  const createPending = useCallback((id: string, created: Promise<unknown>) => {
    pendingCreates.current.set(id, created);
    // Unless a later create of the same id (a redo) has taken its place.
    void created.catch(() => {}).finally(() => pendingCreates.current.get(id) === created && pendingCreates.current.delete(id));
  }, []);
  /** Tiles moved here whose new place the daemon hasn't saved yet, by node id: they show there meanwhile. */
  const pendingPlaces = useRef(new Map<string, TileMove>());
  /** The zones of agents being started from an issue the New agent dialog picked, by session id, for their issue's card. */
  const issueCardsDue = useRef(new Map<string, Zone>());
  /** The agents being started: each has a tile until its agent is listed. */
  const { starts, drop: dropStart } = useAgentStarts(report);
  const startsRef = useRef(starts);
  startsRef.current = starts;
  /**
   * Spots taken by loose shells being made, until their tiles are on the board (`shellId` once the daemon has made
   * one), so a second made meanwhile goes elsewhere.
   */
  const looseSpots = useRef(new Set<{ rect: ZoneLayout; shellId?: string }>());
  /** Each zone's layout as this window last saved it, for undoing its next move or resize. */
  const savedZoneLayouts = useRef(new Map<string, ZoneLayout>());
  /** The fill opacity each zone had before the slider drag under way on it (null: the theme's own), until it is saved. */
  const fillBeforeDrag = useRef(new Map<string, number | null>());
  /** Puts board objects back as an undo or redo has them; set once the board's actions are. */
  const applyStates = useRef<(states: States<BoardState>) => void>(() => {});
  const history = useHistory((states) => applyStates.current(states));

  /** `nodes` with the session tiles laid out from the agents, shells and external sessions, moves in flight applied. */
  const laidOut = useCallback(
    (nodes: BoardNode[]) =>
      withTiles(nodes, agentsRef.current, shellsRef.current ?? [], externalsRef.current, pendingPlaces.current, expandedRef.current, tileSizesRef.current, new Set(unfoldedRef.current), startsRef.current, roomRef.current),
    [],
  );
  const relayout = useCallback(() => setNodes(laidOut), [setNodes, laidOut]);

  /** Puts back the expanded tiles saved with the view; set once their hook is, below the board's data. */
  const restoreTiles = useRef<(view: SavedView) => void>(() => {});
  /** Puts back the view state read with the board, all in the render that shows its lists. */
  const restoreView = useCallback((view: SavedView) => {
    restoreTiles.current(view);
    restoreViewSettings(view);
  }, []);

  const flow = useFlowEdges(report, history.record, (message) => toasts.show({ tone: 'info', message }));
  const flowEdgesRef = useRef(flow.edges);
  flowEdgesRef.current = flow.edges;
  const {
    loaded: dataLoaded,
    loadedEmpty,
    agents,
    agentsRef,
    agentHeard,
    agentGone,
    agentPlaced,
    externals,
    externalsRef,
    externalGone,
    externalPlaced,
    shells,
    shellsRef,
    shellHeard,
    shellPlaced,
    connectors,
    setConnectors,
    connectorsRef,
    reloadExternals,
    clonesWatched,
  } = useBoardData({
    setNodes,
    report,
    setNotice,
    onShellChange,
    restoreView,
  });
  /** The board's things and the board they are on are both read: the board draws from then on. */
  const loaded = dataLoaded && (currentBoard.ready || CAPTURE_FRAME !== undefined);
  // An agent's delete is one step the user can undo, as their own Delete is. The daemon deletes an item's connectors
  // with it and says nothing of them, so they leave the board's list here: an undo then makes them again.
  useEffect(
    () =>
      window.agentBoard.items.onChanged((change) => {
        if (change.type === 'item.removed') setConnectors((current) => withoutConnectorsOn(current, change.id));
        const changes = agentDeleteChanges(change);
        if (changes.length > 0) history.record(changes);
      }),
    [history, setConnectors],
  );
  /** The huddle's own board the window shows, zoomed into from its tile; null for the main board. */
  const boardLevel = useBoardLevel(loaded, agents);
  const levelRef = useRef(boardLevel.level);
  levelRef.current = boardLevel.level;
  /** What ⌘K or Needs you asked a huddle's board to show, once it is open; dropped once that board is left. */
  const [huddleFocus, setHuddleFocus] = useState<HuddleBoardFocus>();
  const focusNonce = useRef(0);
  useEffect(() => setHuddleFocus((focus) => keptFocus(focus, boardLevel.level)), [boardLevel.level]);
  const showOnHuddle = useCallback(
    (huddle: string, nodeId: string) => {
      if (levelRef.current !== huddle) boardLevel.open(huddle);
      focusNonce.current += 1;
      setHuddleFocus({ huddle, nodeId, nonce: focusNonce.current });
    },
    [boardLevel.open],
  );
  /** Back to the main board, if a huddle's board is open, before showing something there. */
  const toMainBoard = useCallback(() => {
    if (levelRef.current !== null) boardLevel.leave();
  }, [boardLevel.leave]);

  /** An item asked for on another board, waiting for its board to be shown. */
  const showOnArrival = useRef<string | undefined>(undefined);
  /** Shows the board item `itemId` is on when that is another, and the item once it is drawn there. */
  const toBoardOfItem = useCallback(
    (itemId: string) => {
      const { boards: known, boardId: shown, nodes: drawnNodes } = switchingRef.current;
      const item = drawnNodes.filter(isItemNode).find((node) => node.data.item.id === itemId)?.data.item;
      const boardOfItem = item === undefined ? undefined : boardToSwitchTo(item, known, drawnNodes.filter(isZone).map((node) => node.data.zone), shown);
      if (boardOfItem === undefined) return;
      showOnArrival.current = itemId;
      openBoard(boardOfItem).catch((error: unknown) => {
        showOnArrival.current = undefined;
        report('show its board')(error);
      });
    },
    [openBoard, report],
  );

  /**
   * The agent popped up, one at a time, and for a huddle's, the tab it opened on: a helper Answer opened it on, else its
   * chat. Each opening counts, so the pop-up opens afresh on that tab.
   */
  const [poppedUp, setPoppedUp] = useState<{ id: string; on?: string; opening: number; reached: number }>();
  const popUpId = poppedUp?.id;
  /**
   * The current board's nodes (current-board.ts), the one place the board is narrowed: nothing of another board is
   * drawn, moved clear of an expanded tile, or reaches the minimap. The lists of agents, shells and sessions stay whole,
   * so a tile on another board keeps its expanded state and size for when its board is shown again.
   */
  const nodesOnBoard = useMemo(() => onBoard(nodes, boardId), [nodes, boardId]);
  /** The current board's nodes for what lays out, selects or moves them: never another board's, out of sight. */
  const boardNodesRef = useRef(nodesOnBoard);
  boardNodesRef.current = nodesOnBoard;
  const {
    shown,
    shownRef,
    expandedRef,
    roomRef,
    tileSizesRef,
    unfoldedRef,
    pinnedRef,
    restoreExpanded,
    expand,
    bringTileToFront,
    collapse,
    collapseFrontTile,
    setHuddleView,
    huddleViewsShown,
    resizeExpandedTile,
    sizeTile,
    setUnfolded,
    allowOverlap,
    freeOverlaps,
    putDown,
    restored: expandedRestored,
  } = useExpandedTiles({ nodes: nodesOnBoard, loaded, agents, shells, externals, windows, windowsRestored, relayout, crews: crewBlocks, poppedUp: popUpId });
  keptOnBoard.current = (sessionId, path) => {
    const nodeId = tileNodeId('agent', sessionId);
    if (!keptOnBoardOf(nodeId, pinnedRef.current, expandedRef.current, path)) return false;
    expandedTrace.kept(path, [nodeId]);
    bringTileToFront(nodeId);
    return true;
  };
  /** Whether reaching a helper of `huddle` (⌘K, Needs you) zooms into its board, as `zoomsInto` says for the views shown now. */
  const huddleViewsRef = useRef(huddleViewsShown);
  huddleViewsRef.current = huddleViewsShown;
  const openAsRef = useRef(huddlesOpenAs);
  openAsRef.current = huddlesOpenAs;
  const zoomsIn = useCallback((huddle: string) => zoomsInto(huddle, levelRef.current, huddleViewsRef.current, openAsRef.current), []);
  const needsYouShows = useNeedsYouShows();
  const minimap = useMemo(() => minimapLook(needsYouShows), [needsYouShows]);
  // What each reviewer reviews, read from the review docs once each time they or the agents change, not per ⌘K render.
  const reviewed = useMemo(() => reviewedPullRequests(rounds, agents), [rounds, agents]);
  const reviewedRef = useRef(reviewed);
  reviewedRef.current = reviewed;
  restoreTiles.current = restoreExpanded;
  const clockStatuses = useClockStatuses(report, loaded);
  useCaptureReady(loaded);
  useChromeFolds(container, loaded, currentBoard.board?.kind === 'flow' ? currentBoard.board.id : 'main');
  useMeasuredBoxes(nodes, shown, expandedRef.current, agentNoteLook);
  // The shelved zones' work on their shelves, and a stage board's on its block, as drawn only: what the user dragged and
  // saved stays as it was.
  const shelves = useShelves();
  // A zone's lanes area as its corner is dragged: its lanes reflow as it goes.
  const [lanesDraft, setLanesDraft] = useState<LanesDraft | null>(null);
  // How every zone in clusters draws them, and a cluster as it is dragged by its label: it and its tiles move as it goes.
  const clusterStyle = useClusterStyle();
  const clusterStyleLoaded = useClusterStyleLoaded();
  const [clusterDraft, setClusterDraft] = useState<ClusterDraft | null>(null);
  const stageLater = useStageLater(shown);
  const shelfLinks = useMemo(() => handoffLinks(flow.edges), [flow.edges]);
  const shelved = useMemo(
    () => withWorkLaidOut(shown, { agents, links: shelfLinks, shows: needsYouShows, choice: shelves.choice, lanesDraft, clusterStyle, later: stageLater }),
    [shown, agents, shelfLinks, needsYouShows, shelves.choice, stageLater, lanesDraft, clusterStyle],
  );
  const shelvedRef = useRef(shelved);
  shelvedRef.current = shelved;
  const dragFrom = useRef(new Map<string, { position: { x: number; y: number }; zIndex: number | undefined }>());
  const [frameDrag] = useState(createFrameDrag);
  /** Draws the dragged nodes `ids` back where their drag took them from. */
  const putBack = (ids: readonly string[]) => {
    const from = new Map(ids.map((id) => [id, dragFrom.current.get(id)]));
    setNodes((current) => current.map((node) => (from.get(node.id) === undefined ? node : ({ ...node, ...from.get(node.id) } as BoardNode))));
  };
  const { openStack, showDone } = shelves;
  /**
   * An agent folded out of sight in a zone laid out by status, shown: Done shown if that is where it is, its stack fanned
   * out on shelves, and the part of the board it will be drawn in, to bring into view. Undefined for one drawn as a tile.
   */
  const unfoldStack = useCallback(
    (sessionId: string) => {
      const place = foldedStack(shelvedRef.current, sessionId, AGENT_TILE_SIZE.height);
      if (place?.showDone === true) showDone(place.zoneId);
      if (place?.fan === true) openStack(place.zoneId, place.key);
      return place?.rect;
    },
    [openStack, showDone],
  );
  // The places last sent for each zone's clusters, until the daemon's answer is drawn: a drop in the meantime starts
  // from them, not from the zone as drawn, so it keeps what was sent.
  const sentPlaces = useRef(new Map<string, SentPlaces>());
  // The board drawn with the daemon's answers: the places sent for them have caught up, and are let go.
  useEffect(() => {
    for (const [zoneId, sent] of sentPlaces.current) if (sent.answered === true) sentPlaces.current.delete(zoneId);
  }, [shelved]);
  const sentOf = useCallback(
    (zoneId: string) => {
      const sent = sentPlaces.current.get(zoneId);
      return sent?.style === clusterStyle ? sent.places : undefined;
    },
    [clusterStyle],
  );
  /** Keeps what the user placed in zone `zoneId`'s clusters, in the style they are drawn in; null lets it all go. */
  const placeClusters = useCallback(
    (zoneId: string, places: ClusterPlaces | null) => {
      const sent: SentPlaces = { style: clusterStyle, places: places ?? NO_CLUSTER_PLACES };
      sentPlaces.current.set(zoneId, sent);
      const failed = report('place the clusters');
      return window.agentBoard.zones.placeClusters(zoneId, clusterStyle, places).then(
        (saved) => {
          takeZone(saved);
          // Let go once the board is drawn with the answer (the effect above), not before.
          sent.answered = true;
        },
        (error: unknown) => {
          if (sentPlaces.current.get(zoneId) === sent) sentPlaces.current.delete(zoneId);
          failed(error);
        },
      );
    },
    [clusterStyle, report, setNodes],
  );
  const shelvesActions = useMemo(() => {
    const drawnZone = (zoneId: string) => shelvedRef.current.find((node): node is ZoneNodeType => node.id === zoneId && isZone(node));
    return {
      toggleStack: shelves.toggleStack,
      toggleDone: shelves.toggleDone,
      shows: needsYouShows,
      dragCluster: (zoneId: string, key: string, dx: number, dy: number) => setClusterDraft({ zoneId, key, dx, dy }),
      dropCluster(zoneId: string, key: string, dx: number, dy: number) {
        setClusterDraft(null);
        const zone = drawnZone(zoneId);
        const places = zone === undefined || (dx === 0 && dy === 0) ? null : clusterMoved(zone, key, { x: dx, y: dy }, sentOf(zoneId));
        if (places !== null) void placeClusters(zoneId, places);
      },
      unpin(zoneId: string, key: string) {
        const zone = drawnZone(zoneId);
        if (zone !== undefined) void placeClusters(zoneId, unpinned(sentOf(zoneId) ?? clusterPlacesOf(zone.data.zone, clusterStyle), key));
      },
    };
  }, [shelves.toggleStack, shelves.toggleDone, needsYouShows, placeClusters, sentOf, clusterStyle]);
  // The board's nodes as drawn: a shelved zone's work on its shelves, the clocks a Spine zone set aside as its "+N" chip,
  // a folded zone as a chip with nothing of its inside.
  // A cluster dragged by its label is drawn moved over the board as laid out: the board isn't laid out again per move.
  // Each zone's tab is drawn over the tiles at rest on it.
  const drawn = useMemo(
    () => asDrawn(withClusterDraft(shelved, clusterDraft)),
    [shelved, clusterDraft],
  );
  /**
   * Whether the view fits the board as it opens: when the board has no camera saved and something on it. Fixed as it
   * loads, as React Flow reads it once; on an empty board a fit would jump the view to the first note made.
   */
  const [fitOnLoad, setFitOnLoad] = useState<boolean>();
  if (loaded && fitOnLoad === undefined) setFitOnLoad(currentBoard.camera === undefined && drawn.length > 0);
  useBoardSwitch({ boardId, camera: currentBoard.camera, loaded, hasNodes: drawn.length > 0 });
  // A folded zone's terminals and chat views are let go whatever the keep-sessions setting says: that is the memory it frees.
  const foldedSessions = useMemo(
    () => [...foldedSessionIds(nodes.filter(isZone).map((node) => node.data.zone), agents, shells ?? [])].sort().join('\n'),
    [nodes, agents, shells],
  );
  // Every change, to none too: one opened while its zone stays folded goes as it leaves its pane, and none once unfolded.
  useEffect(() => {
    const folded = foldedSessions === '' ? [] : foldedSessions.split('\n');
    letGoFoldedTerminals(folded);
    letGoFoldedChats(folded);
  }, [foldedSessions]);

  // The refs laidOut reads are this render's.
  useEffect(() => {
    if (loaded) relayout();
  }, [loaded, agents, shells, externals, starts, relayout]);

  // A new loose shell's tile is on the board now: its spot needs keeping no longer.
  useEffect(() => {
    for (const spot of looseSpots.current) {
      if (spot.shellId !== undefined && shells?.some((shell) => shell.id === spot.shellId)) looseSpots.current.delete(spot);
    }
  }, [shells]);

  // A wheel gesture stays with the surface it started on, so a pan keeps its momentum across a terminal or a note.
  useEffect(() => (container.current === null ? undefined : installWheelLatch(container.current, ZOOM_KEY)), []);
  /** The board's layer, promoted while the camera moves (`moving-layer.ts`). */
  const [movingBoard] = useState(() => movingLayer(() => container.current));
  useEffect(() => () => movingBoard.dispose(), [movingBoard]);
  // A line cut short on a queue or a steps card shows whole, laid over it, while it is pointed at or focused.
  useEffect(() => (container.current === null ? undefined : installWholeLines(container.current)), []);

  // A notification's click opens its agent as a double-click on its tile does, or brings it forward if it is popped out.
  useEffect(() => window.agentBoard.agents.onOpenRequested(setOpenRequest), []);
  useEffect(() => {
    if (!loaded || openRequest === undefined) return;
    const agent = agents.find((known) => known.sessionId === openRequest);
    if (agent !== undefined) openAsSet.current(agent);
    setOpenRequest(undefined);
  }, [loaded, agents, openRequest]);

  // The resizer reports its last size around when the layout is saved, so a zone left smaller than its tiles is grown
  // again once the resize is over.
  useEffect(() => {
    if (!loaded) return;
    const tooSmall = nodes.some((node) => {
      if (!isZone(node) || node.resizing === true || node.data.covers === undefined) return false;
      const layout = layoutOf(node);
      return layout.x + layout.width < node.data.covers.right || layout.y + layout.height < node.data.covers.bottom;
    });
    if (tooSmall) relayout();
  }, [loaded, nodes, relayout]);

  /** What puts a delete's Undo on ⌘Z: none on a huddle's own board, where ⌘Z does nothing. */
  const undoKeyHere = useCallback(() => (levelRef.current === null ? history : undefined), [history]);
  /**
   * Deletes the agent, keeping its worktree and branch if `keep`; without `force`, the daemon refuses if that would lose
   * work, and the user is asked, as it does an `undoable` one that would end a command in a terminal. `drop` are its
   * huddle's whiteboards that go with it, once it has gone: the daemon puts any others that are only its tabs on the
   * board. `undoable` is for a delete nobody was asked about: its toast has Undo.
   */
  const deleteAgent = useCallback(
    (sessionId: string, force: boolean, keep = false, drop: readonly Whiteboard[] = [], undoable = false) => {
      const ids = drop.map((each) => each.id);
      const agent = agentsRef.current.find((known) => known.sessionId === sessionId);
      window.agentBoard.agents.delete(sessionId, force, keep, ids, undoable).then((result) => {
        if (result.status === 'unsaved') {
          const message = `${result.message}. Deleting the agent removes its worktree and branch, and that work with them.`;
          const going = stillLeftBehind(whiteboardStore.all().values(), sessionId, drop);
          return askDelete({
            title: 'Delete agent?',
            lines: [message, ...(going.length > 0 ? [goingTooLine(going)] : []), DELETE_FINAL],
            confirm: 'Delete anyway',
            keepLabel: 'Keep worktree and branch',
            run: (keepIt) => deleteAgent(sessionId, true, keepIt, going),
          });
        }
        if (result.status === 'busy') {
          const { lines, confirm } = busyDeleteAsk(result.message, agent, agentsRef.current, shellsRef.current ?? []);
          return askDelete({ title: 'Delete agent?', lines: [...lines, DELETE_FINAL], confirm, run: () => deleteAgent(sessionId, force, keep, drop) });
        }
        agentGone(sessionId);
        closeWindow(sessionId);
        const { undo } = result;
        if (undo !== null) showDeleted(toasts, { id: `delete ${sessionId}`, name: agent?.name ?? 'the agent', heldMs: TILE_DELETE_UNDO_MS, putBack: () => window.agentBoard.boards.undoTileDelete(undo), undoKey: undoKeyHere() });
      }, report('delete the agent'));
    },
    [report, agentGone, closeWindow, askDelete, whiteboardStore, toasts, undoKeyHere],
  );
  /** An agent's Restart or Resume, pressed again while one is going: ignored. */
  const lifecycleOnce = useMemo(() => oneAtATime(), []);
  /** Restarts the ended agent; without `force`, the daemon refuses if its shell is running something, and the user is asked. */
  const restartAgent = useCallback(
    (sessionId: string, force: boolean) => {
      setPendingRestart(undefined);
      // One still running (its no-hooks row's Stop and restart) is stopped first, as only an ended agent restarts: never
      // one whose restart the daemon refuses (a reviewer, one run in its shell), which that would only end.
      const agent = agentsRef.current.find((known) => known.sessionId === sessionId);
      const running = agent !== undefined && agent.state !== 'hibernated' && canRestartLive(agent);
      return lifecycleOnce(sessionId, () =>
        (running ? window.agentBoard.agents.stop(sessionId) : Promise.resolve()).then(() => window.agentBoard.agents.restart(sessionId, force)).then((result) => {
          if (result.status === 'busy') return setPendingRestart({ sessionId, message: wakeBusyText(result.message) });
          agentHeard(result.agent);
        }, report('restart the agent')),
      );
    },
    [report, agentHeard, lifecycleOnce, agentsRef],
  );
  /**
   * Restarts the agent with new launch settings, as Restart does: once at a time, and a shell running something asked
   * about first (the settings are kept by then, so its "anyway" is a plain restart). Rejects with why it couldn't.
   */
  const restartWith = useCallback(
    (sessionId: string, launchSettings: LaunchSettings, keepEnv: string[]) =>
      lifecycleOnce(sessionId, () =>
        window.agentBoard.agents.restartWith(sessionId, launchSettings, keepEnv).then((result) => {
          if (result.status === 'busy') return setPendingRestart({ sessionId, message: wakeBusyText(result.message) });
          agentHeard(result.agent);
        }),
      ),
    [agentHeard, lifecycleOnce],
  );
  /** Deletes the shell tile and ends its panes. `undoable` is for a delete nobody was asked about: its toast has Undo. */
  const deleteShell = useCallback(
    (shellId: string, undoable = false) => {
      const shell = shellsRef.current?.find((known) => known.id === shellId);
      window.agentBoard.shells.delete(shellId, undoable).then((held) => {
        closeWindow(shellId);
        if (held !== null) showDeleted(toasts, { id: `delete ${shellId}`, name: shell?.name ?? 'the shell', heldMs: TILE_DELETE_UNDO_MS, putBack: () => window.agentBoard.boards.undoTileDelete(held.undo), undoKey: undoKeyHere() });
      }, report('delete the shell'));
    },
    [report, closeWindow, toasts, undoKeyHere],
  );
  // A delete refused once its Undo ran out: the tile is back, and this takes the place of the toast that said it had gone.
  useEffect(
    () =>
      window.agentBoard.boards.onTileDeleteRefused(({ id, name, reason }) => {
        history.dropUndo(`delete ${id}`);
        showKept(toasts, { id: `delete ${id}`, name, reason });
      }),
    [toasts, history],
  );
  /** Takes the external session's tile off the board, without touching the session. */
  const dismissExternal = useCallback(
    (id: string) =>
      void window.agentBoard.external.dismiss(id).then(
        () => externalGone(id),
        report('remove the session from the board'),
      ),
    [report, externalGone],
  );
  /** `moveTile`, for the tile actions made before it. */
  const moveTileRef = useRef<(nodeId: string, tile: TileData, move: TileMove, coalesce?: string) => void>(() => {});
  /** Where the view will move to show a tile just expanded, once it is laid out. */
  const viewFollow = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(viewFollow.current), []);
  /** The name of what a rename target names now, as the board last heard it: '' for a pane without a label. */
  const nameOf = useCallback((target: RenameTarget): string | undefined => {
    if (target.kind === 'agent') return agentsRef.current.find((agent) => agent.sessionId === target.sessionId)?.name;
    if (target.kind === 'zone') return zoneNodeOf(target.zoneId)?.data.zone.name;
    const shell = shellsRef.current?.find((known) => known.id === target.shellId);
    if (shell === undefined) return undefined;
    return target.kind === 'shell' ? shell.name : (paneLabel(shell, target.sessionId) ?? '');
  }, []);
  /** A zone's new name on the board: the daemon sends no change for it, so the board follows what it saved. */
  const showZoneName = useCallback((target: RenameTarget, name: string) => {
    if (target.kind !== 'zone') return;
    patchZone(target.zoneId, { name });
  }, []);
  // Whom the pop-up shows, if it is up: its agent and the helpers its huddle holds. A tile's Open review asks it for its Review view.
  const popUpHolds = useRef<readonly string[]>([]);
  const reviewPages = useAllReviewPages();
  const reviewPagesRef = useRef(reviewPages);
  reviewPagesRef.current = reviewPages;
  /** Shows `surface` as a tab of the agent's window. Its expanded tile shows its tabs as its window would, and takes the request there. */
  const showTab = useCallback(
    (agent: Agent, surface: Parameters<typeof requestTab>[1]) => {
      if (!poppedOut(agent.sessionId)) requestTab(agent.sessionId, surface);
      if (!expandedRef.current.some((tile) => tile.id === tileNodeId('agent', agent.sessionId))) openAsSet.current(agent);
    },
    [poppedOut],
  );
  const tileActions = useMemo<TileActions>(
    () => ({
      expand(nodeId) {
        const subject = tileSubject(nodeId);
        // Expanding it is opening the session, which reads its alert too. Bringing an expanded tile forward is a touch of
        // what is shown already (a click in it, its terminal too): that reads none, as the alert shows only in the inbox.
        const already = expandedRef.current.some((entry) => entry.id === nodeId);
        if (subject?.kind === 'agent') markSeen(subject.id, !already);
        if (already) return bringTileToFront(nodeId);
        // A chip has nothing to expand: it unfolds first.
        const chip = subject?.kind === 'agent' && agentsRef.current.some((agent) => agent.sessionId === subject.id && isFolded(agent, new Set(unfoldedRef.current)));
        if (chip) setUnfolded(nodeId, true);
        // Already in its own OS window: that comes forward instead.
        const popped = windowsRef.current.find(
          (entry) => subject !== undefined && subject.kind !== 'external' && entry.id === subject.id && entry.placement === 'popped',
        );
        if (popped !== undefined) return showWindow(popped);
        // Opened, it makes room for itself, wherever it was dragged.
        expand(nodeId);
        // It opens rightwards and down from where its tile was: the view follows if it would open past the edge, once
        // it is laid out.
        clearTimeout(viewFollow.current);
        viewFollow.current = setTimeout(() => {
          const node = getInternalNode(nodeId);
          const entry = expandedRef.current.find((known) => known.id === nodeId);
          if (node === undefined || entry === undefined) return;
          const { width, height, minZoom, transform, domNode } = flowStore.getState();
          const [x, y, zoom] = transform;
          const view = flight.current !== undefined && performance.now() < flight.current.until ? flight.current.view : { x, y, zoom };
          const rect = { ...node.internals.positionAbsolute, width: entry.width, height: entry.height };
          // Its footer holds its one ask: it opens clear of the minimap, the zoom bar and the side panels, not under them,
          // nor under the toolbar.
          const top = domNode === null || container.current === null ? 0 : topChrome(domNode, container.current);
          const next = followExpanded(rect, view, { width, height, minZoom }, coveredNow(), top);
          if (next === undefined) return;
          expandedTrace.noteView('followExpand');
          void setViewport(next, { duration: motionDuration(tokenNumber('--motion-base')) });
        }, VIEW_FOLLOW_DELAY_MS);
      },
      // Its session window, maximised: an agent's or a shell tile's (an external session has none).
      maximise(tile, path) {
        if (tile.agent !== undefined) showWindow({ kind: 'session', id: tile.agent.sessionId, title: agentTitle(tile.agent) }, path);
        else if (tile.shell !== undefined) openShell(tile.shell);
      },
      collapse,
      setHuddleView,
      setFolded(nodeId, folded) {
        const open = !folded;
        if (unfoldedRef.current.includes(nodeId) === open) return;
        history.record([[historyKey.unfolded(nodeId), { type: 'unfolded', open: !open }, { type: 'unfolded', open }]]);
        setUnfolded(nodeId, open);
        // Folding a tile that is expanded in place closes that too.
        if (folded) collapse(nodeId, 'fold');
      },
      resizeTile(nodeId, size, place) {
        const node = nodesRef.current.find((known) => known.id === nodeId);
        if (node === undefined || !isSessionTile(node)) return;
        const before = tileSizeOf(tileSizesRef.current, nodeId);
        const next = withTileSize(tileSizesRef.current, nodeId, size);
        const after = tileSizeOf(next, nodeId);
        const saved = pendingPlaces.current.get(nodeId) ?? subjectOf(node.data).position;
        const moved = resizeMove(saved, node.parentId ?? null, place);
        // One drag, one step: the size, and the place when resizing from the left or top moved it.
        if (before.width !== after.width || before.height !== after.height) {
          history.record([[historyKey.tileSize(nodeId), { type: 'tileSize', size: before }, { type: 'tileSize', size: after }]]);
        }
        sizeTile(nodeId, size);
        if (moved !== undefined) moveTileRef.current(nodeId, node.data, moved);
      },
      resizeExpanded(nodeId, size, place) {
        resizeExpandedTile(nodeId, size);
        // Let go anywhere but where its place is saved, it stays there, saved as a drag of it would be: resized from its
        // left or top, which moves its top-left, or only drawn there, moved clear of another tile, which would
        // otherwise be laid out again from its saved place once the resize is over.
        const node = nodesRef.current.find((known) => known.id === nodeId);
        if (node === undefined || !isSessionTile(node)) return;
        const moved = resizeMove(pendingPlaces.current.get(nodeId) ?? subjectOf(node.data).position, node.parentId ?? null, place);
        if (moved !== undefined) moveTileRef.current(nodeId, node.data, moved);
      },
      openAgent,
      // A popped-out agent is brought forward: it is a window of its own already. Its window on the board goes to the
      // dock, and its tile expanded in place collapses; one pinned expanded is taken off the board while the pop-up is
      // up and comes back pinned (`useExpandedTiles`' `poppedUp`), and opening that tile (Enter, ⌘K ↵) shows it instead.
      // A helper its huddle holds pops up as its huddle, on its tab; one popped out is brought forward.
      popUp(agent, path = 'popUp', on) {
        const plan = popUpPlan(agent, on, agentsRef.current, windowsRef.current);
        if (plan === undefined) return false;
        if (plan.kind === 'forward') {
          openAgent(plan.agent);
          return true;
        }
        const { chat } = plan;
        if (keptOnBoard.current(chat.sessionId, path)) return false;
        const team = popUpHelpers(chat, agentsRef.current) ?? [];
        const popped = poppedOutOf(team, windowsRef.current);
        const helpers = team.filter((helper) => !popped.includes(helper.sessionId));
        const shows = openPopUpOn({ chat, helpers, on: plan.on, pages: reviewPagesRef.current, up: popUpHolds.current.includes(chat.sessionId) });
        // One open already, with nothing else to show, is left as it is, its tab, view and split kept: it takes the keys.
        if (shows === 'as-it-is') {
          for (const id of plan.minimise) minimiseWindow(id);
          setPoppedUp((was) => was && { ...was, reached: was.reached + 1 });
          return true;
        }
        const tab = shows.on;
        // A review of a helper's opens the pop-up on that helper's tab, which its window on the board gives way to too.
        const shown = tab === plan.on ? plan : popUpPlan(chat, tab, agentsRef.current, windowsRef.current);
        for (const id of shown?.kind === 'pop-up' ? shown.minimise : plan.minimise) minimiseWindow(id);
        collapse(tileNodeId('agent', chat.sessionId), 'popUp');
        setPoppedUp((was) => ({ id: chat.sessionId, ...(tab === undefined ? {} : { on: tab }), opening: (was?.opening ?? 0) + 1, reached: 0 }));
        return true;
      },
      openShell,
      popOutAgent: (agent) => popOut({ kind: 'session', id: agent.sessionId, title: agentTitle(agent) }),
      saveAsPrefab: (agent) => setSavingPrefab(agent),
      popOutShell: (shell) => popOut({ kind: 'shell', id: shell.id, title: shellTitle(shell) }),
      // Live panes are processes that may be mid-command: ask first.
      deleteShell(shellId) {
        const shell = shellsRef.current?.find((known) => known.id === shellId);
        // Its tabs' shells end with it too.
        if (shell === undefined || liveShellCount({ kind: 'shell', shell }, shellsRef.current ?? []) === 0) return deleteShell(shellId, true);
        askDelete({ title: 'Delete shell?', lines: [`${shell.name} still has running shells. Deleting it ends them.`, DELETE_FINAL], confirm: 'Delete anyway', run: () => deleteShell(shellId) });
      },
      // A live agent is never deleted on one click: it may be mid-task even with nothing to lose yet. One with a worktree
      // of its own, live or ended, asks whether to remove it with its branch or keep them. One that would end a helper or
      // a reviewer with it asks too, and names them.
      deleteAgent(sessionId) {
        const agent = agentsRef.current.find((known) => known.sessionId === sessionId);
        if (agent === undefined) return deleteAgent(sessionId, false, false, [], true);
        const whiteboards = leftBehindBy([agent]);
        const ask = agentDeleteAsk(agent, agentsRef.current, shellsRef.current ?? []);
        if (ask === undefined && whiteboards.length === 0) return deleteAgent(sessionId, false, false, [], true);
        askDelete({
          title: 'Delete agent?',
          lines: [...(ask?.lines ?? [agentLine(agent)]), DELETE_FINAL],
          confirm: ask?.confirm ?? 'Delete agent',
          keepLabel: agent.ownsWorktree ? 'Keep worktree and branch' : undefined,
          whiteboards,
          run: (keep, _clone, drop) => deleteAgent(sessionId, false, keep, drop ? whiteboards : []),
        });
      },
      // A live agent may be mid-task: ask first. Its worktree, branch and conversation stay, for Wake to carry on.
      // A paused one is closed for good as it is, never woken: asked about the same.
      stopAgent(sessionId) {
        const agent = agentsRef.current.find((known) => known.sessionId === sessionId);
        if (agent === undefined || (agent.endedAt !== null && agent.state !== 'hibernated')) return;
        // A reviewer has no Wake once ended.
        const stays = `its worktree, branch and conversation stay${restartsInPlace(agent) ? ', and Wake carries it on' : ''}.`;
        askDelete({
          title: 'End session?',
          lines: [
            agent.state === 'hibernated'
              ? `${agent.name} is paused. This ends it without waking it; ${stays}`
              : `${agent.name} is still running. This ends its session; ${stays}`,
          ],
          confirm: 'End session',
          run: () => void window.agentBoard.agents.stop(sessionId).catch(report('end its session')),
        });
      },
      // A huddle's Close huddle…: asked first, as a stop is. Who it ends is read again at the confirm (`closeHuddleTeam`):
      // helpers first, then the chat, each in turn, with one failure never leaving the rest running. Its whiteboards that
      // are only its tabs go on the board too, beside its tile, or go: only once it has closed, as it may not.
      closeHuddle(chatSessionId) {
        const chat = agentsRef.current.find((known) => known.sessionId === chatSessionId);
        if (chat === undefined || closeHuddleTeam(agentsRef.current, chatSessionId).length === 0) return;
        const whiteboards = leftBehindBy([chat]);
        askDelete({
          title: 'Close huddle?',
          lines: closeHuddleLines(chat, helpersOf(agentsRef.current, chatSessionId)),
          confirm: 'Close huddle',
          whiteboards,
          run: (_keep, _clone, drop) =>
            void stopTeam(closeHuddleTeam(agentsRef.current, chatSessionId), (sessionId) => window.agentBoard.agents.stop(sessionId)).then((failed) => {
              if (failed.length > 0) return report(`close ${failed.map(({ agent }) => agent.name).join(', ')}`)(failed[0]!.error);
              const moving = async () => {
                if (drop) {
                  for (const { id } of whiteboards) await window.agentBoard.whiteboards.place({ id, huddle: null, onlyTabOf: chatSessionId });
                  return;
                }
                for (const { id } of leftBehindBy([chat])) await window.agentBoard.whiteboards.place({ id, place: 'beside' });
              };
              return moving().catch(report(drop ? "delete the huddle's whiteboards" : "put the huddle's whiteboards on the board"));
            }),
        });
      },
      interruptAgent: (sessionId) => void window.agentBoard.agents.interrupt(sessionId).catch(report('stop its turn')),
      // From its own repo's zone, wherever its tile sits, picked as the daemon picks it.
      linkIssue(agent) {
        const zones = getNodes()
          .filter(isZone)
          .map((node) => ({ ...node.data.zone, hasTracker: node.data.zone.tracker !== null }));
        const zone = repoZoneOf(agent, zones);
        if (zone === undefined) return setNotice({ message: `No zone on the board is bound to ${agent.repoRoot}, to take issues from.` });
        if (zone.tracker === null)
          setNotice({ message: `Pick where ${zone.name}'s issues come from first: its tab's "issues" button.` });
        else setLinking({ agent, zone });
      },
      scheduleAgent(agent) {
        const clockId = agent.schedule?.clockId;
        const clock = clockId === undefined ? undefined : nodesRef.current.find((node) => node.id === `${ITEM_NODE_PREFIX}${clockId}`);
        if (clock !== undefined && isItemNode(clock)) return setClockEditing({ clockId: clockId!, data: clock.data.item.data });
        // A daemon from before it could say starts the prompt empty.
        void window.agentBoard.agents.typedTask(agent.sessionId).then(
          (typedTask) => setClockEditing({ agent, typedTask }),
          () => setClockEditing({ agent, typedTask: null }),
        );
      },

      setMuted: (sessionId, muted) =>
        void window.agentBoard.agents.setMuted(sessionId, muted).then(
          agentHeard,
          report(muted ? "mute the agent's notifications" : "unmute the agent's notifications"),
        ),
      setPinnedExpanded(sessionId, pinned) {
        // Pinned while compact, it opens now, not once the daemon says so.
        if (pinned) expand(tileNodeId('agent', sessionId));
        void window.agentBoard.agents.setPinnedExpanded(sessionId, pinned).then(agentHeard, report(pinned ? 'pin the agent expanded' : 'unpin the agent'));
      },
      setEffort: (sessionId, effort) =>
        void window.agentBoard.agents.setEffort(sessionId, effort).then(({ agent, applies }) => {
          agentHeard(agent);
          const when = applies === 'after-turn' ? 'once it is back at its prompt' : applies === 'restart' ? 'when it restarts' : undefined;
          if (when !== undefined) toasts.show({ tone: 'info', message: `${agent.name} takes ${effort === null ? 'its default' : EFFORT_LABELS[effort]} reasoning ${when}.` });
        }, report("change the agent's reasoning")),
      setWatches: (sessionId, change) => void window.agentBoard.agents.setWatches(sessionId, change).then(agentHeard, report("change the huddle's watches")),
      readWatches: (sessionId) => void window.agentBoard.agents.readWatches(sessionId).then(agentHeard, report("mark the huddle's news read")),
      setRole: (sessionId, role, sendTemplate) =>
        void window.agentBoard.agents.setRole(sessionId, role, sendTemplate).then(({ template, ...agent }) => {
          agentHeard(agent);
          if (template === 'none') toasts.show({ tone: 'info', message: `${agent.roleName ?? agent.role ?? 'That role'} has no template, so nothing was sent to ${agent.name}.` });
        }, report(sendTemplate === true ? "give the agent its role's template" : "change the agent's role")),
      openLink: (url) => void window.agentBoard.trackers.openLink(url).catch(report('open the link')),
      // An ended one is forgotten at once; one still running is only taken off the board, which it is told first.
      dismissExternal(id) {
        const session = externalsRef.current.find((known) => known.id === id);
        if (session === undefined || externalEnded(session)) return dismissExternal(id);
        askDelete({ title: 'Remove from board?', lines: [externalLine(session)], confirm: 'Remove from board', run: () => dismissExternal(id) });
      },
      // Recorded for undo once it is saved, as the name the daemon kept. The tile follows the daemon's change event.
      rename: async (target, name) => {
        const before = nameOf(target);
        if (before === undefined) return;
        try {
          const saved = await renameDirect(target, name);
          showZoneName(target, saved);
          history.record([[renameKey(target), { type: 'name', target, name: before }, { type: 'name', target, name: saved }]]);
        } catch (error) {
          report(target.kind === 'pane' ? 'label the pane' : 'rename it')(error);
          throw error;
        }
      },
      // A tile with no place of its own yet (slotted in its zone) is resumed where the board slotted it, relative to
      // its zone. Worked out from the board's own nodes, by hand rather than with `absoluteOf`, to get where it is
      // slotted, not where an expanded tile has pushed it for now.
      resumeExternal(session) {
        const node = nodesRef.current.find((each) => each.id === tileNodeId('external', session.id));
        let position: { x: number; y: number } | undefined;
        if (session.position === null && node !== undefined) position = { x: node.position.x, y: node.position.y };
        setResumingExternal({ session, position });
      },
      resumeAgent: (sessionId) => lifecycleOnce(sessionId, () => window.agentBoard.agents.resume(sessionId).then(agentHeard, report('resume the agent'))),
      continueOnCredits: (sessionId) => window.agentBoard.agents.continueOnCredits(sessionId).then(agentHeard, report('continue it on credits')),
      carryOnAgent: (sessionId) =>
        window.agentBoard.agents.carryOn(sessionId).then(
          (agent) => {
            agentHeard(agent);
            return true;
          },
          (error: unknown) => {
            report('tell it to carry on')(error);
            return false;
          },
        ),
      pauseAgent: (sessionId) => lifecycleOnce(sessionId, () => window.agentBoard.agents.pause(sessionId).then(agentHeard, report('pause the agent'))),
      sendUnsent: (sessionId) => window.agentBoard.agents.sendUnsent(sessionId).then(agentHeard, report('send the message')),
      clearUnsent: (sessionId) => window.agentBoard.agents.clearUnsent(sessionId).then(agentHeard, report('clear the message')),
      typeFirstPrompt: (sessionId) => window.agentBoard.agents.typeFirstPrompt(sessionId).then(agentHeard, report('send its first prompt')),
      trustFolder: (sessionId) => window.agentBoard.agents.trustFolder(sessionId).then(agentHeard, report('trust its folder')),
      resendUndelivered: (sessionId) => window.agentBoard.agents.resendUndelivered(sessionId).then(agentHeard, report('resend what was not delivered')),
      clearUndelivered: (sessionId) => window.agentBoard.agents.clearUndelivered(sessionId).then(agentHeard, report('clear what was not delivered')),
      restartAgent: (sessionId) => void restartAgent(sessionId, false),
      restartWith: setRestartingWith,
      wakeFresh: (agent) => lifecycleOnce(agent.sessionId, () => window.agentBoard.agents.wakeFresh(agent.sessionId).then(agentHeard, report('wake it in a new conversation'))),
      wakeAgent: (agent) => {
        const act = wakeAct(agent);
        if (act === 'resume') return lifecycleOnce(agent.sessionId, () => window.agentBoard.agents.resume(agent.sessionId).then(agentHeard, report('wake the agent')));
        if (act === 'restart') return restartAgent(agent.sessionId, false);
        // A run of its clock now, as its fire time would be: in its history, its mode after it, its next time as it was.
        if (act === 'run-now' && agent.schedule !== null) {
          const { clockId } = agent.schedule;
          return lifecycleOnce(agent.sessionId, () =>
            window.agentBoard.items.runClock(clockId).then((status) => {
              const run = status.runs[0];
              if (run?.outcome === 'skipped') report('wake it now')(new Error(`Its clock skipped: ${run.reason ?? 'no reason given'}`));
            }, report('wake it now')),
          );
        }
        return Promise.resolve();
      },
      turnClockOff: (agent) => {
        if (agent.schedule !== null) void window.agentBoard.items.update({ id: agent.schedule.clockId, data: { enabled: false } }).catch(report('turn its clock off'));
      },
      resumeShell: (shell) =>
        Promise.all(shell.stoppedPanes.map((sessionId) => window.agentBoard.shells.resumePane(shell.id, sessionId))).then(
          () => {},
          report('resume the shell'),
        ),
      startReview: (agent) => void window.agentBoard.reviews.start(agent.sessionId).catch(report('start a review')),
      setHuddleChat: (sessionId, kind) => void window.agentBoard.orchestrators.setHuddleChat(sessionId, kind).catch(report('switch who builds the huddle')),
      setNewAgentsOn: (sessionId, on) => void window.agentBoard.orchestrators.setNewAgentsOn(sessionId, on).catch(report('change where the huddle’s new agents go')),
      openHuddleBoard: boardLevel.open,
      // Shown in the pop-up already, it opens there as a view; popped out, in its own window, which comes forward.
      openReview(implementer) {
        const agent = agentsRef.current.find((known) => known.sessionId === implementer);
        if (agent === undefined) return;
        const route = reviewRoute(implementer, popUpHolds.current, poppedOut(implementer));
        if (route === 'pop-out') return void window.agentBoard.windows.askReview(implementer);
        if (route === 'pop-up') return requestPopUpReview(implementer);
        // Opened as a double-click opens it: the window, the pop-up or the tile expanded goes to its Review once it is
        // up. Nothing opened (a folded zone shown instead), nothing is asked. On another board, it is asked once the
        // agent opens there.
        const askReview = (opened: AgentOpened) => {
          if (opened === 'window') requestReviewTab(implementer);
          else if (opened !== 'none') requestPopUpReview(implementer, { opening: true });
        };
        askReview(openAsSet.current(agent, askReview));
      },
      // In the window it is popped out in, the pop-up that holds it, or else its pop-up, opened on it. The window
      // it is popped out in is told of a start too: it can't hear this one's.
      openWhiteboard(chat, whiteboard, start) {
        const tab = whiteboardTab(whiteboard);
        const route = reviewRoute(chat.sessionId, popUpHolds.current, poppedOut(chat.sessionId));
        if (route === 'pop-out') return void window.agentBoard.windows.askReview(chat.sessionId, tab, start);
        const inPopUp = route === 'pop-up';
        if (!inPopUp && !tileActions.popUp(chat)) return;
        if (start !== undefined) askStart(whiteboard, start);
        requestPopUpReview(tab, inPopUp ? undefined : { opening: true });
      },
      openTab(agent, tab) {
        const show = (tabId: string) => {
          if (!poppedOut(agent.sessionId)) requestTab(agent.sessionId, tabSurface(tabId));
          openAsSet.current(agent);
        };
        if (tab !== undefined) return show(tab);
        window.agentBoard.shells.createTab({ kind: 'agent', id: agent.sessionId }).then((shell) => show(shell.id), report('open a shell'));
      },
      openPullRequest(agent, pr) {
        const surface = pullRequestSurfaceOf(pr);
        // One not on GitHub as gh names it has no tab to open in: it opens in the browser, as it did before PR tabs.
        if (surface === undefined) return void window.agentBoard.trackers.openLink(pr.url).catch(report('open the link'));
        showTab(agent, surface);
      },
      openReviewPage(agent, page) {
        const surface = surfaceOfPage(page);
        if (surface === undefined) return;
        if (poppedOut(agent.sessionId)) return void window.agentBoard.windows.askReview(agent.sessionId, surfaceKey(surface));
        showTab(agent, surface);
      },
      openGate(agent, run) {
        if (run) void window.agentBoard.gates.run(agent.sessionId).catch(report('run the gate'));
        showTab(agent, gateSurfaceOf(agent.sessionId));
      },
      openPlan(agent) {
        showTab(agent, planSurfaceOf(agent.sessionId));
      },
      showItem(itemId) {
        const nodeId = `${ITEM_NODE_PREFIX}${itemId}`;
        if (getInternalNode(nodeId) === undefined) return toBoardOfItem(itemId);
        setPoppedUp(undefined);
        showNode(nodeId);
      },
      openSimulator(agent, device) {
        const surface = { kind: 'simulator' as const, udid: device.udid };
        const show = () => {
          if (poppedOut(agent.sessionId)) void addToWindow({ kind: 'agent', id: agent.sessionId }, surface).catch(report('show the simulator'));
          showTab(agent, surface);
        };
        turnOnSimulator(device, { on: show, failed: report(`boot ${device.name}`) });
      },
      openDoc(agent, document) {
        showTab(agent, documentSurfaceOf(document));
      },
      retryStart(start) {
        if (start.confirm) return setConfirmingStart(start);
        window.agentBoard.agents.retryStart(start.sessionId).catch(report('start the agent again'));
      },
      retryAgentStart: (sessionId) => void window.agentBoard.agents.retryStart(sessionId).catch(report('start the agent again')),
      // Gone from the board here whatever the daemon says, though what went wrong is still said.
      dismissStart: (sessionId) => void window.agentBoard.agents.dismissStart(sessionId).catch(report('remove the agent')).finally(() => dropStart(sessionId)),
      async renameStart(sessionId, name) {
        try {
          await window.agentBoard.agents.updateStart(sessionId, { name });
        } catch (error) {
          report('rename it')(error);
          throw error;
        }
      },
    }),
    [openAgent, minimiseWindow, openShell, showWindow, poppedOut, popOut, deleteAgent, deleteShell, dismissExternal, askDelete, restartAgent, getNodes, getInternalNode, flowStore, coveredNow, setViewport, report, setNotice, history, nameOf, showZoneName, expand, bringTileToFront, collapse, setHuddleView, sizeTile, setUnfolded, resizeExpandedTile, agentHeard, lifecycleOnce, dropStart, boardLevel.open, leftBehindBy, toBoardOfItem, showTab],
  );

  const restartBanner = useRestartBanner(agents, shells, tileActions);
  // A document an agent shows is put in a Document tab of its window, shown as the window opens (or at once, if it is open).
  useShownDocuments(agents, (agent, document) => {
    if (!poppedOut(agent.sessionId)) requestTab(agent.sessionId, documentSurfaceOf(document));
  });
  // A review page an agent writes opens as a tab of its window, beside the pull request it is on.
  useWrittenReviewPages((page) => {
    if (!poppedOut(page.sessionId)) requestReviewPage(page);
  });

  /**
   * The zones as laid out now, bottom one first, for placing an item or a tile. A folded zone is left out: its chip takes
   * no tile, so one dropped on it stays loose on top rather than joining a zone whose tiles are not drawn.
   */
  const zoneLayouts = useCallback(
    (): (ZoneLayout & { id: string })[] =>
      getNodes()
        .filter(isZone)
        .filter((zone) => !zone.data.zone.folded)
        .map((zone) => ({ id: zone.id, ...layoutOf(zone) })),
    [getNodes],
  );
  /** The room each zone takes on the board now, a folded one its chip's: what a tile put loose on the board keeps clear of. */
  const zoneRooms = useCallback((): (Rect & { id: string })[] => getNodes().filter(isZone).map((zone) => ({ id: zone.id, ...roomOf(zone) })), [getNodes]);
  // The camera a recording spec drives, in demo mode only, beside the board's own moves (flyTo, bringIntoView).
  useDemoCamera(useCallback((zoneId: string) => zoneRooms().find((zone) => zone.id === zoneId), [zoneRooms]));

  const placeSession = usePlaceSession({
    zones: () => getNodes().filter(isZone).map((node) => node.data.zone),
    zoneLayouts,
    onShell: (shell) => {
      shellHeard(shell);
      openShell(shell);
    },
    onDialog: (zone, position) => setNewAgent({ zone, position }),
    report,
  });

  /** Asks the daemon to save the move of `tile`'s session, and takes in what it answers. */
  // The answer is taken as far as it is newer than what the board has heard meanwhile (see saved-place.ts). The daemon's
  // events carry everything else, so an answer never adds a session the board hasn't heard of. Where the answer is
  // ignored, the board waits on the event of its own move, which always follows; that is the case too when `asked`,
  // read from what was last rendered, misses an event heard but not yet drawn. One case it gets wrong: moved elsewhere
  // and then back to the very same place before the answer comes, the tile looks unmoved, so the answer's place is
  // shown until the session's next event.
  const saveMove = useCallback(async (tile: TileData, move: TileMove) => {
    if (tile.start !== undefined) {
      // Its agent takes the place once its session runs; the start's change event moves its tile meanwhile.
      await window.agentBoard.agents.updateStart(tile.start.sessionId, { move });
    } else if (tile.agent !== undefined) {
      const { sessionId } = tile.agent;
      const asked = agentsRef.current.find((agent) => agent.sessionId === sessionId) ?? tile.agent;
      const moved = await window.agentBoard.agents.move(sessionId, move);
      agentPlaced(asked, moved);
    } else if (tile.shell !== undefined) {
      const { id } = tile.shell;
      const asked = shellsRef.current?.find((shell) => shell.id === id) ?? tile.shell;
      const moved = await window.agentBoard.shells.move(id, move);
      shellPlaced(asked, moved);
    } else if (tile.external !== undefined) {
      const { id } = tile.external;
      const asked = externalsRef.current.find((session) => session.id === id) ?? tile.external;
      const moved = await window.agentBoard.external.move(id, move);
      externalPlaced(asked, moved);
    }
  }, []);
  // The desk's dot grid, read once: React Flow draws it as an SVG pattern from numbers. A drag snaps to it too.
  const desk = useMemo(() => ({ gap: tokenNumber('--desk-dot-gap'), size: tokenNumber('--desk-dot-size') }), []);
  // What a huddle's pop-up draws its Board tab from.
  const popUpBoard = useMemo(() => ({ agents, desk, onError: report, expandedMember: ExpandedMember }), [agents, desk, report]);
  const snapping = useSnapping({ applyNodeChanges, nodesRef: boardNodesRef, getInternalNode, getZoom, viewRect, grid, gap: desk.gap });
  const tileMoves = useTileMoves({
    loaded,
    nodes,
    shownRef,
    pending: pendingPlaces,
    relayout,
    save: saveMove,
    report,
    applyNodeChanges: snapping.onNodesChange,
    getZoom,
    recordNudge: (nodeId, tile, move) => recordTileMove(nodeId, tile, move, 'nudge'),
    nudgeItem: (node, to) => itemActions.update({ id: node.data.item.id, ...to }, 'nudge'),
    // Moved any way, a tile no longer overlaps by having been dragged there; a drop pairs it again after (`tileDropped`).
    onMove: (nodeId) => freeOverlaps([nodeId]),
  });

  /** The zone with a layout rule that the tile `nodeId` was placed by hand in, which the rule skips; undefined if none. */
  const handPlacedIn = useCallback((nodeId: string) => nodesRef.current.filter(isZone).find((node) => node.data.zone.handPlaced.includes(nodeId))?.id, []);
  const freeNow = useCallback((nodeId: string) => nodesRef.current.filter(isZone).some((node) => inFreeArea(node.data.zone, nodeId)), []);
  const spineJoined = useSpineJoined(nodes, agents.length);
  /** The Spine zone and ended agent of the tile `nodeId`, whose ticket can go to Done by hand; undefined for any other tile. */
  const movableToDone = useCallback((nodeId: string) => toDone(nodesRef.current, nodeId, spineJoined.current), [spineJoined]);
  /** Where the tile `nodeId` (standing for `tile`'s session) is saved now, as a move there; undefined if it has no place. */
  const tilePlace = useCallback((nodeId: string, tile: TileData): TileMove | undefined => {
    const { zoneId, position } = subjectOf(tile);
    return pendingPlaces.current.get(nodeId) ?? (position === null ? undefined : { zoneId, x: position.x, y: position.y, ...(position.z === null ? {} : { z: position.z }) });
  }, []);
  /** Each session tile in the zone `zoneId`, with where it is saved now. */
  const zoneTilePlaces = useCallback(
    (zoneId: string): [string, TileMove][] =>
      nodesRef.current
        .filter((node): node is TileNodeType => node.parentId === zoneId && isSessionTile(node))
        .flatMap((node): [string, TileMove][] => {
          const place = tilePlace(node.id, node.data);
          return place === undefined ? [] : [[node.id, place]];
        }),
    [tilePlace],
  );
  /** Records the move of the tile `nodeId` (standing for `tile`'s session) to `move`, from where it is now. */
  const recordTileMove = useCallback(
    (nodeId: string, tile: TileData, move: TileMove, coalesce?: string, putDownBy?: readonly string[]) => {
      const before = tilePlace(nodeId, tile);
      // A move by hand marks it placed by hand in a zone with a rule: undone, the mark goes back to what it was.
      if (before !== undefined) history.record([tileMoveStep(nodeId, before, move, handPlacedIn(nodeId), freeNow(nodeId), putDownBy)], coalesce);
    },
    [history, tilePlace, handPlacedIn, freeNow],
  );
  /** Moves a tile as the user asked, which can be undone. */
  const moveTile = useCallback(
    (nodeId: string, tile: TileData, drawn: TileMove, coalesce?: string, putDownBy?: readonly string[]) => {
      // A folded chip is drawn below where its tile is saved: saved from where the tile would be.
      const move = savedMove(tile, drawn);
      recordTileMove(nodeId, tile, move, coalesce, putDownBy);
      tileMoves.moveTile(nodeId, tile, move);
    },
    [recordTileMove, tileMoves.moveTile],
  );
  moveTileRef.current = moveTile;

  /** Where the node is on the board now: React Flow's own reckoning, while dragged too. */
  const absoluteOf = (node: BoardNode) => getInternalNode(node.id)?.internals.positionAbsolute ?? node.position;

  /** Moves a dragged tile into the zone it was dropped on, or out onto the board, in front of the others, and saves where it is. */
  const tileDropped = (node: TileNodeType, coalesce?: string) => {
    const at = absoluteOf(node);
    // Dropped onto another tile, one of the two expanded, the two may overlap: after the move, which ends any pair before.
    const shown = getNodes();
    const onto = droppedOnto(shown, node.id, expandedRef.current);
    // Put down by the user: in a zone with a layout rule, it leaves the rule, placed by hand.
    const move = { ...placeOnBoard(at, compactSizeOf(node), zoneLayouts()), toFront: true, byHand: true };
    // Its crew comes along, each where it was beside it, undone with it as one step.
    // Measured from where it is drawn, as its crew is.
    const drawn = shown.find((known): known is TileNodeType => known.id === node.id && isSessionTile(known)) ?? node;
    const crew = crewMoves(shown, drawn, move, landingRects(shown, move.zoneId, drawn));
    const step = coalesce ?? (crew.length === 0 ? undefined : `crew:${node.id}:${Date.now()}`);
    // Put down beside the tiles expanded now: a redo puts it down beside them again.
    const besides = expandedRef.current.map((entry) => entry.id);
    moveTile(node.id, node.data, move, step, besides);
    if (crew.length > 0) {
      const following = new Set(crew.map((member) => member.node.id));
      setNodes((current) => current.map((known) => (following.has(known.id) ? { ...known, dragging: false } : known)));
      for (const member of crew) moveTile(member.node.id, member.node.data, { ...member.move, byHand: true }, step, besides);
    }
    // The one it was dropped onto stays where it was seen, even if only drawn there, moved clear of something.
    const target = shown.find((known): known is TileNodeType => known.id === onto && isSessionTile(known));
    const stored = nodesRef.current.find((known) => known.id === onto);
    // Not one drawn where its zone's layout puts it (shelves, clusters): that is no place of its own to keep.
    if (target !== undefined && stored !== undefined && !laidOutTile(stored, nodesRef.current)) {
      const { x, y } = target.position;
      if (x !== stored.position.x || y !== stored.position.y) moveTile(target.id, target.data, { zoneId: target.parentId ?? null, x, y });
    }
    allowOverlap(node.id, onto);
    // Saved where they were drawn, the expanded tiles' push in it: not pushed with their rows again (`PutDown`).
    putDown([node.id, ...crew.map((member) => member.node.id)], besides);
  };

  /**
   * Makes a move the user dropped, in any window, across OS windows too, and records it for undo: a
   * whole shell, a pane out of its split, or a pull request, web or session tab between windows. Nothing restarts:
   * only a shell's owner or place, or where a tab is, changes. The window it lands in keeps the tab it shows, so the
   * keyboard stays where it was and ⌘Z can take the move back. Resolves with whether it was made (a refusal is said),
   * and the shell moved, for a shell.
   */
  const moveTab = useCallback(
    (move: TabMove): Promise<{ made: boolean; shell?: Shell }> => {
      const before = shellsRef.current ?? [];
      const made =
        move.kind === 'surface'
          ? moveSurface(move).then(({ was }) => {
              history.record(surfaceMoveChanges(move, was));
              return undefined;
            })
          : move.kind === 'tab'
            ? window.agentBoard.shells.moveTab(move.shellId, move.to).then((moved) => {
                shellHeard(...moved);
                history.record(tabMoveChanges(before, moved));
                return moved.find((shell) => shell.id === move.shellId);
              })
            : window.agentBoard.shells.movePane(move.shellId, move.sessionId, move.to).then(({ moved, source, layoutBefore }) => {
                shellHeard(source, moved);
                const to = placeOf(moved);
                if (to !== undefined) {
                  history.record([
                    [historyKey.pane(move.sessionId), { type: 'panePlace', in: { shellId: source.id, layout: layoutBefore } }, { type: 'panePlace', alone: { shellId: moved.id, to } }],
                  ]);
                }
                return moved;
              });
      return made.then(
        (moved) => {
          movesSettled();
          return { made: true, ...(moved === undefined ? {} : { shell: moved }) };
        },
        (error: unknown) => {
          report(move.kind === 'tab' ? 'move the shell' : move.kind === 'pane' ? 'move the pane' : 'move the tab')(error);
          return { made: false };
        },
      );
    },
    [history, report, shellHeard],
  );

  // The windows and tiles make the moves dropped on them through the board, while it is there, and so do popped-out
  // windows, through main, as do their ⌘Z and ⇧⌘Z: one undo history has every move.
  useDragsFromOtherWindows();
  useEffect(() => {
    tabMover.set((move) => void moveTab(move));
    const unsubscribe = [
      window.agentBoard.tabDrags.onMakeMove((move) => void moveTab(move)),
      window.agentBoard.tabDrags.onReplay((action) => (action === 'undo' ? history.undo() : history.redo())),
    ];
    return () => {
      tabMover.set(undefined);
      for (const each of unsubscribe) each();
    };
  }, [moveTab, history]);
  // What a dragged tab, pane or shell tile is over is shown only while one is dragged.
  const draggingTab = useTabDrag();
  useEffect(() => {
    if (draggingTab === undefined) dropOver.set(undefined);
  }, [draggingTab]);

  /** Whether a tab let go at `point` goes back, as `goesBack` says. */
  const goesBackAt = (drag: TabDrag, point: { x: number; y: number }): boolean => {
    const under = document.elementFromPoint(point.x, point.y);
    return goesBack(drag, {
      agentTile: under?.closest('[data-testid="expanded-tile"]') != null && ownerAtPoint(point.x, point.y)?.kind === 'agent',
      dimmed: under?.matches('[data-testid="agent-popup-scrim"]') === true,
      popped: poppedOut(drag.from.id),
    });
  };

  /** The item that shows the whiteboard `id` on this board, if one does. */
  const frameOf = (id: string): BoardItem | undefined =>
    boardNodesRef.current.find((node): node is ItemNodeType => isItemNode(node) && node.data.item.kind === 'whiteboard' && node.data.item.data.whiteboardId === id)?.data.item;

  /** Makes the whiteboard `id` a tab of `huddle`, and of no other: one undo step. Its frame stays where it is. */
  const moveToHuddle = (id: string, huddle: string) => {
    const was = whiteboardStore.all().get(id)?.huddle ?? null;
    window.agentBoard.whiteboards.place({ id, huddle }).then(() => history.record([huddleChange(id, was, huddle)]), report('move the whiteboard'));
  };

  /**
   * A whiteboard's tab let go at `point`: over another huddle's tile or window it is that huddle's tab; on the board its
   * frame is centred there, and it stays a tab too. Not on a huddle's own board or a flow board, which take none.
   */
  const whiteboardDropped = (id: string, point: { x: number; y: number }) => {
    if (zoomedIn) return;
    const whiteboard = whiteboardStore.all().get(id);
    const onWindow = document.elementFromPoint(point.x, point.y)?.closest(`${SESSION_SURFACES}, [data-testid="agent-popup"]`) != null;
    const frame = frameOf(id);
    const drop = whiteboardTabDrop(whiteboard, { owner: ownerAtPoint(point.x, point.y), onWindow, frame: frame?.id }, agents);
    if (drop?.kind === 'huddle') return moveToHuddle(id, drop.huddle);
    if (drop?.kind === 'otherBoard') {
      toasts.show({ message: `“${whiteboard!.title}” is on another board. To put it here, first choose Take off the board in its tab’s ⋯ menu.` });
      return;
    }
    if (drop === undefined) return;
    const centre = screenToFlowPosition(point);
    if (frame === undefined) {
      const itemId = createItem('whiteboard', centre, { data: { whiteboardId: id } satisfies WhiteboardObjectData });
      return history.record([frameFromTabChange(itemId, id)]);
    }
    const { width, height } = frame;
    itemActions.update({ id: frame.id, ...placeOnBoard({ x: centre.x - width / 2, y: centre.y - height / 2 }, { width, height }, zoneLayouts()) });
  };

  /**
   * Where a tab or pane dropped at `point` (on the screen) goes: into the tabs of the window or tile under it, or onto
   * the board as a shell tile centred there. Dropped on a window that won't take it (its own), it stays. A tab that is
   * only a place in a window goes as `boardDrop` says (slice 4).
   */
  const shellDropped = (drag: TabDrag, point: { x: number; y: number }) => {
    if (goesBackAt(drag, point)) return;
    const whiteboard = whiteboardOfDrag(drag);
    if (whiteboard !== undefined) return whiteboardDropped(whiteboard, point);
    if (isSimulatorDrag(drag)) {
      const overWindow = document.elementFromPoint(point.x, point.y)?.closest(`${SESSION_SURFACES}, [data-testid="agent-popup"]`) != null;
      const put = simulatorDrop(drag, overWindow);
      if (put !== undefined) void window.agentBoard.simulators.putOnBoard(put.udid, put.sessionId).catch(report('put the simulator on the board'));
      return;
    }
    const owner = ownerAtPoint(point.x, point.y);
    const onWindow = document.elementFromPoint(point.x, point.y)?.closest(SESSION_SURFACES) != null;
    if (drag.kind === 'surface') {
      if (owner === undefined && onWindow) return;
      const popped = windowsRef.current.some((entry) => entry.id === drag.from.id && entry.placement === 'popped');
      const done = boardDrop(drag, owner, popped);
      if (done?.kind === 'move') void moveTab(done.move);
      else if (done?.kind === 'popIn') {
        // Its web tabs' pages come back with it, as they are.
        const target = windowTargetOf(done.owner);
        void (target === undefined ? Promise.resolve() : handOffWebTabs(target)).then(() => window.agentBoard.windows.popIn(done.owner.id));
      }
      return;
    }
    if (owner !== undefined || onWindow) {
      const move = owner === undefined ? undefined : dropMove(drag, { owner }, paneAtPoint(point.x, point.y));
      if (move !== undefined) void moveTab(move);
      return;
    }
    const at = screenToFlowPosition(point);
    const corner = { x: at.x - AGENT_TILE_SIZE.width / 2, y: at.y - AGENT_TILE_SIZE.height / 2 };
    const move = dropMove(drag, { tile: { ...placeOnBoard(corner, AGENT_TILE_SIZE, zoneLayouts()), toFront: true } });
    if (move !== undefined) void moveTab(move);
  };

  /** Whether a drag held over the board at `point` would land on the tile or window there, which shows it would. */
  const landsOn = (drag: TabDrag, owner: ReturnType<typeof ownerAtPoint>): boolean => {
    const whiteboard = whiteboardOfDrag(drag);
    if (whiteboard !== undefined) return !zoomedIn && huddleTaking(whiteboardStore.all().get(whiteboard), owner, agents) !== undefined;
    return owner !== undefined && (drag.kind === 'surface' ? boardDrop(drag, owner, false) !== undefined : dropMove(drag, { owner }) !== undefined);
  };

  /** The agent a lone shell tile dragged to `point` would become a tab of, dropped now: its tile's or window's under it. */
  const adopterOf = (dragged: BoardNode[], point: { x: number; y: number } | undefined) => {
    const [node] = dragged;
    if (dragged.length !== 1 || node === undefined || point === undefined || !isSessionTile(node) || node.data.shell === undefined) return undefined;
    return ownerAtPoint(point.x, point.y, { skip: node.id, agentsOnly: true });
  };

  /** The huddle a lone simulator tile dragged to `point` goes back into, dropped now: the one it came from, its tile or window under it. */
  const homeOf = (dragged: BoardNode[], point: { x: number; y: number } | undefined) => {
    const [node] = dragged;
    if (dragged.length !== 1 || node === undefined || point === undefined || !isItemNode(node) || node.data.item.kind !== 'simulator') return undefined;
    const { udid, huddle } = simulatorItemData(node.data.item.data);
    if (huddle == null) return undefined;
    const owner = ownerAtPoint(point.x, point.y, { skip: node.id, agentsOnly: true });
    return owner !== undefined && owner.id === huddle.sessionId ? { owner, udid, nodeId: node.id } : undefined;
  };

  /** The huddle a lone whiteboard's frame dragged to `point` becomes a tab of, dropped now, and whose tile or window is there. */
  const huddleOfFrame = (dragged: BoardNode[], point: { x: number; y: number } | undefined) => {
    const [node] = dragged;
    if (dragged.length !== 1 || node === undefined || point === undefined || !isItemNode(node) || node.data.item.kind !== 'whiteboard') return undefined;
    const { whiteboardId } = node.data.item.data as Partial<WhiteboardObjectData>;
    const owner = ownerAtPoint(point.x, point.y, { skip: node.id, agentsOnly: true });
    if (whiteboardId === undefined || owner === undefined) return undefined;
    const huddle = huddleTaking(whiteboardStore.all().get(whiteboardId), owner, agents);
    return huddle === undefined ? undefined : { owner, whiteboardId, huddle, nodeId: node.id };
  };

  /** The zone the dragged node would move into if dropped now, if it would change zone. */
  const dropTargetOf = (node: BoardNode): string | undefined => {
    const absolute = absoluteOf(node);
    let zoneId: string | null | undefined;
    if (isItemNode(node)) {
      const size = { width: node.width ?? node.data.item.width, height: node.height ?? node.data.item.height };
      zoneId = placeOnBoard(absolute, size, zoneLayouts()).zoneId;
    } else if (isSessionTile(node)) zoneId = placeOnBoard(absolute, compactSizeOf(node), zoneLayouts()).zoneId;
    return zoneId != null && zoneId !== node.parentId ? zoneId : undefined;
  };

  /** What the user calls the item `id`, for messages: "sticky note". */
  const itemLabel = useCallback(
    (id: string) => {
      const node = getNodes().find((known) => isItemNode(known) && known.data.item.id === id);
      return node !== undefined && isItemNode(node) ? itemKindLabel(node.data.item.kind) : 'item';
    },
    [getNodes],
  );

  /** Whether the window is going (closed, reloaded, the app quits): no answer comes back to it from then on. */
  const leaving = useRef(false);
  useEffect(() => {
    const leave = () => (leaving.current = true);
    // Capturing, so it is set before the editors' own `pagehide` saves run: their effects, and so their listeners, come
    // before the board's. It is never set back, as Electron keeps no page in a back/forward cache to show again.
    window.addEventListener('pagehide', leave, true);
    return () => window.removeEventListener('pagehide', leave, true);
  }, []);

  /** Runs `call` once the daemon has the item `id` (see `runOnceCreated`). */
  const onceCreated = useCallback(
    <T,>(id: string, call: () => Promise<T>): Promise<T> => runOnceCreated(pendingCreates.current.get(id), leaving.current, call),
    [],
  );

  /**
   * Stops a crew card's crew, the user having said yes, then runs `then`: the daemon checks and logs the stop as any
   * other caller's. A crew that stopped by itself while the question waited is left as it is, and `then` runs at once.
   */
  const stopCrewOf = useCallback(
    (card: BoardItem, then?: () => void) => {
      const now = nodesRef.current.find((node): node is ItemNodeType => isItemNode(node) && node.data.item.id === card.id);
      // A card the board no longer draws says nothing of its crew: the daemon says whether it still runs.
      if (now !== undefined && !cardOfRunningCrew(now.data.item)) return then?.();
      window.agentBoard.orchestrators.stopCrew(crewCardData(card.data).crewId).then(() => then?.(), report('stop the crew'));
    },
    [report],
  );

  /**
   * Asks the user whether to stop a crew card's crew, and stops it on their yes. With `then`, its card is to go as well,
   * and `then` takes it once the crew has stopped. One question a crew: two crews asked the same thing each get theirs.
   */
  const askStopCrew = useCallback(
    (card: BoardItem, then?: () => void) => {
      const { crewId, title } = crewCardData(card.data);
      askDelete({
        key: `crew:${crewId}`,
        title: then === undefined ? 'Stop this crew?' : 'Stop this crew and take its card off the board?',
        lines: [`“${title}”`, CREW_STOP_LINE],
        confirm: then === undefined ? 'Stop crew' : 'Stop and remove',
        run: () => stopCrewOf(card, then),
      });
    },
    [askDelete, stopCrewOf],
  );

  /** Takes an item off the board, undoably, with the connectors joined to it. */
  const takeItem = useCallback(
    (id: string, abandoned: boolean) => {
      const known = nodesRef.current.find((node): node is ItemNodeType => isItemNode(node) && node.data.item.id === id);
      if (known === undefined) return;
      // Its connectors go with it, in the daemon: they come back with it if it is undone.
      const joined = connectorsRef.current.filter((connector) => [connector.from, connector.to].some((end) => end.type === 'item' && end.id === id));
      // One abandoned as it was made (a text item left empty) leaves nothing to undo; any other delete is undoable.
      if (!abandoned || joined.length > 0 || !history.forgetCreation(historyKey.item(id))) {
        history.record(deleteChanges(known.data.item, joined));
      }
      const going = new Set(joined.map((connector) => connector.id));
      if (going.size > 0) setConnectors((current) => current.filter((connector) => !going.has(connector.id)));
      const label = itemLabel(id);
      setNodes((current) => withoutItem(current, id));
      onceCreated(id, () => window.agentBoard.items.delete(id)).catch(report(`delete the ${label}`));
    },
    [setNodes, report, itemLabel, onceCreated, history],
  );

  /** A running crew's card as a delete of the selection takes it (`useDeleteSelection`). */
  const crewCards = useMemo(
    () => ({
      ask: (card: BoardItem) => askStopCrew(card, () => takeItem(card.id, false)),
      take: (card: BoardItem) => stopCrewOf(card, () => takeItem(card.id, false)),
    }),
    [askStopCrew, stopCrewOf, takeItem],
  );

  const itemActions = useMemo<ItemActions>(() => {
    return {
      update(params, coalesce, { silent = false } = {}) {
        // Deleted meanwhile, here or in another window (its editor saves as it goes): nothing left to save.
        const known = nodesRef.current.find((node): node is ItemNodeType => isItemNode(node) && node.data.item.id === params.id);
        if (known === undefined) return;
        const { item } = known.data;
        // The saves of one typing undo together.
        const typing = params.data !== undefined && 'text' in params.data ? `text:${params.id}` : undefined;
        if (!silent) history.record([itemChange(item, params)], coalesce ?? typing);
        const label = itemLabel(params.id);
        setNodes((current) => {
          const node = current.find((known) => isItemNode(known) && known.data.item.id === params.id);
          return node !== undefined && isItemNode(node) ? withItem(current, patched(node.data.item, params)) : current;
        });
        onceCreated(params.id, () => window.agentBoard.items.update(params)).catch(report(`save the ${label}`));
      },
      remove(id, { abandoned = false } = {}) {
        const known = nodesRef.current.find((node): node is ItemNodeType => isItemNode(node) && node.data.item.id === id);
        // The daemon keeps a running crew's card: taking it off stops its crew first, on the user's yes.
        if (known !== undefined && cardOfRunningCrew(known.data.item)) return crewCards.ask(known.data.item);
        takeItem(id, abandoned);
      },
      openLink: (url) => void window.agentBoard.trackers.openLink(url).catch(report('open the link')),
    };
  }, [setNodes, report, itemLabel, onceCreated, history, crewCards, takeItem]);

  // A stage board is as big as its stages: its size is saved as it changes, out of the undo history, so the zone's layout
  // keeps out of its way.
  useEffect(() => {
    for (const size of stageBoardResizes(shelved)) itemActions.update(size, undefined, { silent: true });
  }, [shelved, itemActions]);

  /** The `z` above every item's. */
  const topZ = useCallback(() => Math.max(0, ...nodesRef.current.filter(isItemNode).map((node) => node.data.item.z)), []);

  /**
   * Puts `item` on the board under its own id, as given: a new one, a copy, or one an undo brings back. It shows at
   * once, so what is typed straight away lands in it; the daemon is told meanwhile, and given its `z` if it stacks
   * it elsewhere. `editing` opens it ready to type into.
   */
  const putItem = useCallback(
    (item: BoardItem, { editing = false } = {}) => {
      history.record([[historyKey.item(item.id), null, { type: 'item', item }]]);
      const nodeId = `${ITEM_NODE_PREFIX}${item.id}`;
      setNodes((current) =>
        withItem(current, item).map((node) => (node.id === nodeId && editing ? { ...(node as ItemNodeType), data: { ...(node as ItemNodeType).data, editing } } : node)),
      );
      const { id, kind, zoneId, x, y, width, height, rotation, data, z } = item;
      const created = window.agentBoard.items
        .create({ id, kind, zoneId, x, y, width, height, rotation, data })
        .then((made) => (made.z === z ? made : window.agentBoard.items.update({ id, z })))
        .then(
          (made) => setNodes((current) => withItem(current, made)),
          (error: unknown) => {
            setNodes((current) => withoutItem(current, id));
            report(`add the ${itemKindLabel(kind)}`)(error);
            throw error;
          },
        );
      createPending(id, created);
    },
    [history, setNodes, report, createPending],
  );

  /** Selects the nodes `ids`, and nothing else on the board; then the connectors `connectorIds`, if given. */
  const selectOnly = useCallback(
    (ids: ReadonlySet<string>, connectorIds: ReadonlySet<string> = new Set()) => {
      setNodes((current) => current.map((node) => ((node.selected === true) === ids.has(node.id) ? node : { ...node, selected: ids.has(node.id) })));
      setSelectedConnectors((current) => (current.size === 0 && connectorIds.size === 0 ? current : connectorIds));
    },
    [setNodes],
  );

  /** Selects the node and moves the view to it with `show`, or to `stack`, the folded stack it is in. False if it is not there. */
  const bringNode = useCallback(
    (nodeId: string, show: (rect: Rect) => void, stack?: Rect) => {
      const node = getInternalNode(nodeId);
      const rect = stack ?? (node && { ...node.internals.positionAbsolute, ...sizeOfNode(node) });
      if (rect === undefined) return false;
      selectOnly(new Set([nodeId]));
      show(rect);
      return true;
    },
    [getInternalNode, selectOnly],
  );
  /** Selects the node on the main board and brings it into view. False if it is not there. */
  const showNode = useCallback(
    (nodeId: string) => {
      if (getInternalNode(nodeId) === undefined) return false;
      toMainBoard();
      return bringNode(nodeId, bringIntoView);
    },
    [getInternalNode, toMainBoard, bringNode, bringIntoView],
  );

  /**
   * Adds a new item of `kind` centred on board position `centre`, in the zone there, selected and ready to type into if
   * the kind is typed into. `made` gives its size and data where the kind doesn't make them itself (an image or link
   * card is made from what was pasted).
   */
  const createItem = useCallback(
    (
      kind: BoardItemKind,
      centre: { x: number; y: number },
      made: { size?: ItemKind['size']; data?: Record<string, unknown> } = {},
    ): string => {
      const { newData, editOnCreate } = ITEM_KINDS[kind];
      const size = made.size ?? ITEM_KINDS[kind].size;
      const at = { x: centre.x - size.width / 2, y: centre.y - size.height / 2 };
      const place = placeOnBoard(at, size, zoneLayouts());
      const zone = place.zoneId === null ? undefined : getNodes().find((node) => node.id === place.zoneId);
      const zoneName = zone !== undefined && isZone(zone) ? zone.data.zone.name : undefined;
      const id = crypto.randomUUID();
      putItem(
        { id, kind, huddle: null, boardId: UNSAVED_BOARD, ...place, ...size, z: topZ() + 1, rotation: 0, data: made.data ?? newData?.({ zoneName }) ?? {}, createdAt: '', updatedAt: '' },
        { editing: editOnCreate },
      );
      selectOnly(new Set([`${ITEM_NODE_PREFIX}${id}`]));
      return id;
    },
    [zoneLayouts, getNodes, putItem, topZ, selectOnly],
  );

  const newWhiteboard = useNewWhiteboard();
  /** Makes a whiteboard, in no huddle, and puts it on the board centred on `centre`: at its usual size, unless one was dragged out. */
  const addWhiteboard = useCallback(
    async (centre: Point, size?: ItemKind['size']) => {
      const whiteboardId = await newWhiteboard();
      if (whiteboardId !== undefined) createItem('whiteboard', centre, { ...(size !== undefined && { size }), data: { whiteboardId } satisfies WhiteboardObjectData });
    },
    [newWhiteboard, createItem],
  );

  /** The board's own box on the screen. */
  // The canvas, not its container: the Captain's pane, docked beside it, takes the container's right side.
  const boardOnScreen = useCallback((): Rect => {
    const { left, top, width, height } = (container.current!.querySelector('.react-flow') ?? container.current!).getBoundingClientRect();
    return { x: left, y: top, width, height };
  }, []);
  /** The board position in the middle of the window. */
  const boardCentre = useCallback(() => screenToFlowPosition(centreOf(boardOnScreen())), [screenToFlowPosition, boardOnScreen]);

  const connectorActions = useMemo<ConnectorActions>(
    () => ({
      // Shown at once, and not taken back if the daemon refuses it: the notice says it wasn't saved.
      update(params: UpdateConnectorParams) {
        // Deleted meanwhile, here or in another window: nothing left to save.
        const connector = connectorsRef.current.find((known) => known.id === params.id);
        if (connector === undefined) return;
        // The saves of one label's typing undo together.
        const typed = CONNECTOR_LABEL_PLACES.filter((place) => params[place] !== undefined);
        const typing = typed.length === 1 ? `${typed[0]}:${params.id}` : undefined;
        history.record([[historyKey.connector(params.id), { type: 'connector', connector }, { type: 'connector', connector: withConnectorParams(connector, params) }]], typing);
        setConnectors((current) => {
          const known = current.find((connector) => connector.id === params.id);
          return known === undefined ? current : withConnector(current, withConnectorParams(known, params));
        });
        onceCreated(params.id, () => window.agentBoard.connectors.update(params)).catch(report('save the connector'));
      },
      remove(id) {
        const connector = connectorsRef.current.find((known) => known.id === id);
        if (connector !== undefined) history.record([[historyKey.connector(id), { type: 'connector', connector }, null]]);
        setConnectors((current) => current.filter((connector) => connector.id !== id));
        onceCreated(id, () => window.agentBoard.connectors.delete(id)).catch(report('delete the connector'));
      },
      select(id) {
        selectOnly(new Set(), new Set([id]));
      },
      editing: editingConnector,
      edit: (id, place = 'label') => setEditingConnector(id === undefined ? undefined : { id, place }),
    }),
    [onceCreated, report, editingConnector, selectOnly, history],
  );

  // As a click on its line selects it: alone, with nothing else selected.
  const flowEdgeActions = useMemo<FlowEdgeActions>(
    () => ({
      ...flow.actions,
      select(id) {
        selectOnly(new Set());
        flow.actions.select(id);
      },
    }),
    [flow.actions, selectOnly],
  );

  /**
   * Puts `connector` on the board under its own id, as given: a new one, a copy, or one an undo brings back. It shows at
   * once; the daemon is told once both objects it joins exist there (a note made for it is still on its way).
   */
  const putConnector = useCallback(
    (connector: Connector) => {
      history.record([[historyKey.connector(connector.id), null, { type: 'connector', connector }]]);
      setConnectors((current) => withConnector(current, connector));
      const { id, from, to } = connector;
      const waits = [from, to]
        .flatMap((end) => (end.type === 'item' ? [pendingCreates.current.get(end.id)] : []))
        .filter((p) => p !== undefined);
      const created = Promise.all(waits)
        .then(() => window.agentBoard.connectors.create(createParamsOf(connector)))
        .then(
          // Only the times are the daemon's to add: a look or label changed meanwhile is newer than its answer.
          ({ createdAt, updatedAt }) =>
            setConnectors((current) => current.map((known) => (known.id === id ? { ...known, createdAt, updatedAt } : known))),
          (error: unknown) => {
            setConnectors((current) => current.filter((connector) => connector.id !== id));
            report('connect them')(error);
            throw error;
          },
        );
      createPending(id, created);
    },
    [report, history, createPending],
  );
  /** Joins `from` to `to` with a new connector of the default look; its id. */
  const createConnector = useCallback(
    (from: ConnectorEnd, to: ConnectorEnd) => {
      const id = crypto.randomUUID();
      putConnector({ id, from, to, ...DEFAULT_CONNECTOR_LOOK, points: [], createdAt: '', updatedAt: '' });
      return id;
    },
    [putConnector],
  );

  /** The object near the pointer while a connector is drawn: the one whose handles show, and the one it joins. */
  const findNear = useFindNear();

  /** The board node a "Connect to…" is waiting to be told the other end of, until it is clicked or called off. */
  const [connectingFrom, setConnectingFrom] = useState<string>();

  /** The rectangle of a board node, on the board. */
  const rectOf = useCallback(
    (nodeId: string) => {
      const node = getInternalNode(nodeId);
      if (node === undefined) return undefined;
      const { x, y } = node.internals.positionAbsolute;
      return {
        x,
        y,
        width: node.measured.width ?? node.width ?? 0,
        height: node.measured.height ?? node.height ?? 0,
      };
    },
    [getInternalNode],
  );

  /** Joins two nodes with a connector, each at its side facing the other. */
  const connectNodes = useCallback(
    (fromId: string, toId: string) => {
      const nodes = getNodes();
      const [from, to] = [fromId, toId].map((id) => nodes.find((known) => known.id === id));
      const [fromRect, toRect] = [rectOf(fromId), rectOf(toId)];
      if (from === undefined || to === undefined || fromRect === undefined || toRect === undefined || fromId === toId) return;
      const fromEnd = endOfNode(from, nearestSide(fromRect, centreOf(toRect)));
      const toEnd = endOfNode(to, nearestSide(toRect, centreOf(fromRect)));
      if (fromEnd !== undefined && toEnd !== undefined) createConnector(fromEnd, toEnd);
    },
    [getNodes, rectOf, createConnector],
  );

  // "Connect to…" has picked its first end: the next click on an object is the other, anything else calls it off.
  useEffect(() => {
    if (connectingFrom === undefined) return;
    // Shown for as long as the mode lasts (not for a few seconds), and dismissing it ends the mode: a click is never
    // silently a connector.
    const finish = () => setConnectingFrom(undefined);
    toasts.show({ id: CONNECT_HINT, message: `Click what to connect it to. ${keyText('edit.escape')} cancels.`, tone: 'info', persistent: true, onDismissed: finish });
    const onPointerDown = (event: PointerEvent) => {
      const target = (event.target as Element | null)?.closest?.('.react-flow__node')?.getAttribute('data-id');
      if (target === undefined || target === null || target === connectingFrom) return finish();
      event.preventDefault();
      event.stopPropagation();
      connectNodes(connectingFrom, target);
      finish();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      toasts.dismiss(CONNECT_HINT);
    };
  }, [connectingFrom, connectNodes, toasts, setNotice]);
  // Escape calls it off, before anything else has the press.
  useEscStep('connect', () => connectingFrom !== undefined, () => setConnectingFrom(undefined));

  /**
   * A connector dragged from a handle was let go. On an object (on one of its handles, or on or near it, as its handles
   * showed) it joins the two, at that handle's side or else the side facing the other; on empty board it makes a new
   * sticky note there, joined; anywhere else, nothing happens.
   */
  const connectorDropped = useCallback(
    (event: MouseEvent | TouchEvent, { fromNode, fromHandle, toNode, toHandle }: FinalConnectionState) => {
      setConnecting(undefined);
      setHandingOff(false);
      if (handOffCancelled.current) {
        handOffCancelled.current = false;
        return;
      }
      if (fromNode === null || fromHandle?.id == null) return;
      const touch = 'changedTouches' in event ? event.changedTouches[0] : event;
      if (touch === undefined) return;
      const point = { x: touch.clientX, y: touch.clientY };
      const at = screenToFlowPosition(point);
      const from = endOfNode(fromNode, fromHandle.id as ConnectorSide);
      if (from === undefined) return;
      const nodes = getNodes();
      // `picked` when it was dropped on a handle: dropped anywhere else on an object, a hand-off's end there is automatic.
      let target: { nodeId: string; side: ConnectorSide; picked?: true } | undefined;
      if (toNode !== null && toHandle?.id != null) {
        target = { nodeId: toNode.id, side: toHandle.id as ConnectorSide, picked: true };
      } else {
        const drop = dropAt(point, new Set(nodes.filter(isZone).map((zone) => zone.id)));
        if (drop.type === 'nothing' || (drop.type === 'node' && drop.nodeId === fromNode.id)) return;
        // The object whose handles were lit as it was let go, by the same hit-test: on it, or near it.
        const near = findNear(point, (nodeId) => nodeId !== fromNode.id);
        if (near !== undefined) {
          // It arrives on the side facing where it came from.
          const rect = rectOf(near);
          const source = rectOf(fromNode.id);
          if (rect !== undefined && source !== undefined) {
            target = { nodeId: near, side: nearestSide(rect, { x: source.x + source.width / 2, y: source.y + source.height / 2 }) };
          }
        }
      }
      if (target !== undefined) {
        // Not to itself.
        if (target.nodeId === fromNode.id) return;
        const node = nodes.find((known) => known.id === target.nodeId);
        const to = node && endOfNode(node, target.side);
        if (to === undefined) return;
        // From one agent to another it can be a hand-off: with ⌥ held it is one, and otherwise the chooser
        // asks, the arrow drawn meanwhile.
        const [here, there] = [tileSubject(fromNode.id), tileSubject(target.nodeId)];
        if (here?.kind === 'agent' && there?.kind === 'agent') {
          const toSide = target.picked ? to.side : 'auto';
          if (event.altKey) {
            void flow.actions.create(here.id, there.id, { fromSide: from.side, toSide });
            return;
          }
          setHandOffChoice({ connectorId: createConnector(from, to), from: here.id, to: there.id, toSide, at: point });
          return;
        }
        createConnector(from, to);
        return;
      }
      const source = rectOf(fromNode.id);
      if (source === undefined) return;
      const { centre, side } = newEndAt(source, at, ITEM_KINDS.sticky.size);
      const noteId = createItem('sticky', centre);
      createConnector(from, { type: 'item', id: noteId, side });
    },
    [screenToFlowPosition, getNodes, rectOf, createConnector, createItem, flow.actions, findNear, setNotice],
  );

  /**
   * The chooser picked Hand off for the arrow just drawn between two agents: it becomes a hand-off, from the
   * same sides in the same shape (its end automatic if it wasn't dropped on a handle), its Edge rules open.
   * One undo makes it the arrow again.
   */
  const handOff = useCallback(
    ({ connectorId, from, to, toSide }: { connectorId: string; from: string; to: string; toSide: FlowEdgeSide }) => {
      setHandOffChoice(undefined);
      const connector = connectorsRef.current.find((known) => known.id === connectorId);
      if (connector === undefined) return;
      const shape = { ...shapeOf(connector), toSide };
      const replaced: Change = [historyKey.connector(connectorId), { type: 'connector', connector }, null];
      void flow.actions.create(from, to, shape, [replaced]).then((made) => {
        if (!made) return;
        // Not through connectorActions.remove, which would record it on its own.
        setConnectors((current) => current.filter((known) => known.id !== connectorId));
        onceCreated(connectorId, () => window.agentBoard.connectors.delete(connectorId)).catch(report('delete the connector'));
      });
    },
    [flow.actions, onceCreated, report],
  );

  /** The tool armed for the next click or drag on the board (T, S, or its button), if any. */
  const [tool, setTool] = useState<ArmedTool>();
  /** Where the Agent or Shell tool's tile is as the tool is armed: nowhere, till the pointer is over the board, armed with the pointer. */
  const [toolFrom, setToolFrom] = useState<TilePlace>();
  /** The zone that tile would land in, lit. */
  const [placingOver, setPlacingOver] = useState<string>();
  /** What is read out of that tile as the keyboard moves it. */
  const [placingWords, setPlacingWords] = useState('');
  /** How a drag on the board acts while no tool is armed (V, H, or the toolbar). */
  const [mode, setMode] = useState<PointerMode>('select');
  const pickMode = useCallback((picked: PointerMode) => {
    setTool(undefined);
    setMode(picked);
  }, []);

  // Zoomed into a huddle's board (by the menu or restored on relaunch) or a prefab's, or on a flow board, which draws its
  // flows over the canvas, nothing of the main board's under it stays picked, armed or open, for a key (Backspace, Esc)
  // to act on out of sight.
  const zoomedIn = boardLevel.level !== null || prefabLevel !== undefined || currentBoard.board?.kind === 'flow';
  const foldShelves = shelves.fold;
  const setFlowSelected = flow.setSelected;
  useEffect(() => {
    if (!zoomedIn) return;
    setNodes((current) => (current.some((node) => node.selected === true) ? current.map((node) => (node.selected === true ? { ...node, selected: false } : node)) : current));
    setSelectedConnectors((current) => (current.size === 0 ? current : new Set()));
    setFlowSelected((current) => (current.size === 0 ? current : new Set()));
    setTool(undefined);
    foldShelves();
  }, [zoomedIn, setNodes, setFlowSelected, foldShelves]);

  // While a connector is dragged, the object near the pointer, other than the one it is drawn from, shows its handles.
  useEffect(() => {
    if (connecting === undefined) return;
    const onMove = (event: PointerEvent) => findNear({ x: event.clientX, y: event.clientY }, (nodeId) => nodeId !== connecting);
    window.addEventListener('pointermove', onMove, { capture: true });
    return () => {
      window.removeEventListener('pointermove', onMove, { capture: true });
      setNearNode(undefined);
    };
  }, [connecting, findNear]);

  // While a connector is dragged from an agent's tile, holding ⌥ makes it a hand-off: the line thickens
  // and says what it carries before it is let go.
  useEffect(() => {
    if (connecting === undefined || !connectingFromAgent.current) return;
    const onAlt = (event: KeyboardEvent | PointerEvent) => setHandingOff(event.altKey);
    window.addEventListener('keydown', onAlt, { capture: true });
    window.addEventListener('keyup', onAlt, { capture: true });
    window.addEventListener('pointermove', onAlt, { capture: true });
    return () => {
      window.removeEventListener('keydown', onAlt, { capture: true });
      window.removeEventListener('keyup', onAlt, { capture: true });
      window.removeEventListener('pointermove', onAlt, { capture: true });
    };
  }, [connecting]);

  // Escape calls off a hand-off being dragged: nothing is joined, wherever it is let go. It is the ladder's first step,
  // so the same press puts no tile down.
  useEscStep('handOff', () => handingOff, () => {
    handOffCancelled.current = true;
    flowStore.getState().cancelConnection();
    setConnecting(undefined);
    setHandingOff(false);
  });

  // Escape calls off a whiteboard's frame being dragged: it goes back, and stays there however the pointer moves until it
  // is let go, which then does nothing.
  const endFrameDrag = () => {
    snapping.onDragStop();
    setDropTarget(undefined);
    dropOver.set(undefined);
  };
  useEscStep('frameDrag', frameDrag.isOn, () => {
    const nodeId = frameDrag.callOff();
    endFrameDrag();
    if (nodeId !== undefined) setNodes((current) => backInPlace(current, nodeId));
  });
  // Taken off the board as it is dragged, its drag is over.
  useEffect(() => {
    if (frameDrag.goneFrom(nodesOnBoard)) endFrameDrag();
  }, [nodesOnBoard]);

  /** The armed tool's click or drag, from `from` to `to` on the screen, made into an item. */
  const placeWithTool = useCallback(
    (armed: ArmedTool, from: { x: number; y: number }, to: { x: number; y: number }) => {
      setTool(undefined);
      setPlacingWords('');
      const start = screenToFlowPosition(from);
      const end = screenToFlowPosition(to);
      const click = Math.hypot(to.x - from.x, to.y - from.y) < TOOL_DRAG_MIN;
      if (armed === 'zone') {
        return setAddingZone({ layout: draggedZoneLayout(start, click ? start : end), source: 'empty' });
      }
      if (armed === 'agent' || armed === 'shell') {
        // Where the pointer let go, or the keyboard had it: the tile was centred there.
        return armed === 'agent' ? placeSession.placeAgent(end) : placeSession.placeShell(end);
      }
      if (armed === 'text') {
        // Placed with its top-left where it was clicked, and typed into.
        const size = ITEM_KINDS.text.size;
        return createItem('text', { x: start.x + size.width / 2, y: start.y + size.height / 2 });
      }
      if (armed === 'whiteboard') {
        const { centre, size } = draggedBox(start, end, WHITEBOARD_MIN_SIZE);
        return void addWhiteboard(click ? start : centre, click ? undefined : size);
      }
      // The shape picked last: a click puts it down at its own size.
      const shape = lastShape();
      const data = { ...newShapeData(shape) };
      if (click) return createItem('shape', start, { size: SHAPES[shape].size, data });
      // Never smaller than a shape can be resized to, so a drag just past a click isn't a speck.
      const { centre, size } = draggedBox(start, end, { width: MIN_SHAPE_SIZE, height: MIN_SHAPE_SIZE });
      createItem('shape', centre, { size, data });
    },
    [screenToFlowPosition, createItem, addWhiteboard, placeSession],
  );

  /** The board point under `at` on the screen, or undefined off the board or on one of the islands over it. */
  const dropSpot = useCallback(
    (at: { x: number; y: number }) => {
      if (container.current === null || !contains(boardOnScreen(), at)) return undefined;
      return document.elementFromPoint(at.x, at.y)?.closest('.ui-island') != null ? undefined : screenToFlowPosition(at);
    },
    [screenToFlowPosition, boardOnScreen],
  );

  /**
   * The Agent or Shell tool dragged off the toolbar and let go at `at` on the screen: its tile goes there, unless
   * that is off the board or on one of the islands over it.
   */
  const dropTool = useCallback(
    (dropped: PlacedTool, at: { x: number; y: number }) => {
      setTool(undefined);
      const point = dropSpot(at);
      if (point === undefined) return;
      if (dropped === 'agent') placeSession.placeAgent(point);
      else placeSession.placeShell(point);
    },
    [placeSession, dropSpot],
  );

  /** The part of the board in view that is clear of the islands along its top, and a little in from its edges: where the keyboard keeps the tile. */
  const placingRoom = (): Rect => {
    const view = viewRect();
    const inset = tokenNumber('--island-inset') / getZoom();
    const top = 2 * inset + tokenNumber('--island-height') / getZoom();
    return { x: view.x + inset, y: view.y + top, width: view.width - 2 * inset, height: view.height - top - inset };
  };
  /** The room everything but a zone takes on the board now, for a free place among it. */
  const takenRooms = (): Rect[] =>
    getNodes()
      .filter((node) => !isZone(node) && node.hidden !== true)
      .map((node) => ({ ...absoluteOf(node), width: node.measured?.width ?? AGENT_TILE_SIZE.width, height: node.measured?.height ?? AGENT_TILE_SIZE.height }));
  /** The Agent and Shell tools' tile, as the overlay and the toolbar carry it. */
  const placing: TilePlacing = {
    landing: placeSession.landing,
    onOver: setPlacingOver,
    dropSpot,
    start: (placed) => startSpot(placingRoom(), zoneLayouts(), takenRooms(), currentZone, (zoneId) => landingIn(placed, zones.find((zone) => zone.id === zoneId)).does === 'refuse'),
    nextZone: (from, key) => inNextZone(zoneLayouts(), takenRooms(), from, key),
    show: (at) => {
      const by = shiftToShow(tileAt(at), placingRoom());
      if (by.x === 0 && by.y === 0) return;
      const [x, y, zoom] = flowStore.getState().transform;
      expandedTrace.noteView('placing');
      void setViewport({ x: x - by.x * zoom, y: y - by.y * zoom, zoom });
    },
    say: setPlacingWords,
  };

  /** Arms `next`, or puts it down; `from` is where an Agent or Shell tool's tile shows at once. */
  const armTool = (next: ArmedTool | undefined, from?: TilePlace) => {
    setToolFrom(from);
    setTool(next);
    setPlacingWords((words) => (next === undefined && words !== '' ? PLACING_CANCELLED : ''));
  };
  /**
   * Where `next`'s tile is taken up by keyboard: undefined where it carries none, or the keys that move it are off
   * (Extended keyboard shortcuts) or not the board's, a dialog or a window being open over it.
   */
  const fromKeys = (next: ArmedTool | undefined): TilePlace | undefined =>
    (next === 'agent' || next === 'shell') && isActive(binding('make.putDown')) && !boardKeysBlocked() ? { by: 'keys', at: placing.start(next) } : undefined;
  /** A tool's key: the tile shows under the pointer if it is over the board, else where the keyboard takes it up. */
  const toolKey = (pressedTool: ArmedTool) => {
    if (tool === pressedTool) return armTool(undefined);
    leaveIslands();
    const at = pointer.current;
    armTool(pressedTool, at !== undefined && dropSpot(at) !== undefined ? { by: 'click', at } : fromKeys(pressedTool));
  };

  /** Moves a dragged item into the zone it was dropped on, or out onto the board, and saves where it is. */
  const itemDropped = useCallback(
    (node: ItemNodeType) => {
      const absolute = getInternalNode(node.id)?.internals.positionAbsolute ?? node.position;
      const size = { width: node.width ?? node.data.item.width, height: node.height ?? node.data.item.height };
      // A stage board belongs to its zone: the daemon would refuse it anywhere else, so it stays in it.
      const zone = node.data.item.kind === STAGE_BOARD_KIND ? getNodes().filter(isZone).find((each) => each.id === node.parentId) : undefined;
      const place =
        zone === undefined
          ? placeOnBoard(absolute, size, zoneLayouts())
          : stageBoardDropPlace(absolute, size, { id: zone.id, ...layoutOf(zone) }, zoneGrid(zone.data.zone.spacing).gaps.padding);
      // An item the user drags stays where they put it: an arrange leaves it, and a tidy no longer gathers it.
      const { item } = node.data;
      itemActions.update({ id: item.id, ...place, ...placedByHandPatch(item) });
    },
    [getInternalNode, getNodes, zoneLayouts, itemActions],
  );

  /** Shows a zone's new tracker setting on its node. */
  const zoneSaved = useCallback(
    (zone: Zone) => {
      setNodes((current) =>
        current.map((node) => (isZone(node) && node.id === zone.id ? { ...node, data: { zone } } : node)),
      );
      setTrackerZone(undefined);
    },
    [setNodes],
  );

  const { zoneResize, onNodesChange, finish: finishResize } = useZoneResize({ nodesRef, setNodes, onNodesChange: tileMoves.onNodesChange });

  /**
   * Saves the zone's new layout, which can be undone (unless not `record`ed), and draws it so while its tiles are laid
   * out again. With `move`, draws it at its new place too: nothing dragged it there. `byHand`: the user gave it this size.
   */
  const saveZoneLayout = useCallback(
    (id: string, layout: ZoneLayout, { move = false, record = true, lanes, byHand }: { move?: boolean; record?: boolean; lanes?: ZoneLayout | null; byHand?: true } = {}) => {
      const zone = zoneNodeOf(id)?.data.zone;
      const before = savedZoneLayouts.current.get(id) ?? (zone && { x: zone.x, y: zone.y, width: zone.width, height: zone.height });
      const wasByHand = zone?.sizedByHand ?? false;
      if (record && before !== undefined) {
        history.record([[historyKey.zone(id), { type: 'zone', layout: before, byHand: wasByHand }, { type: 'zone', layout, byHand: byHand ?? wasByHand }]]);
      }
      savedZoneLayouts.current.set(id, layout);
      window.agentBoard.zones.update(id, { ...layout, ...(lanes === undefined ? {} : { lanes }), ...(byHand === undefined ? {} : { byHand }) }).catch(report("save the zone's layout"));
      // The node may still have a dragged size: set this one while the tiles are laid out again.
      const withLanes = (node: ZoneNodeType): ZoneNodeType =>
        lanes === undefined && byHand === undefined
          ? node
          : { ...node, data: { ...node.data, zone: { ...node.data.zone, ...(lanes === undefined ? {} : { lanes }), ...(byHand === undefined ? {} : { sizedByHand: byHand }) } } };
      setNodes((current) =>
        laidOut(current.map((node) => (isZone(node) && node.id === id ? withSavedLayout(withLanes(node), layout, { move }) : node))),
      );
    },
    [report, setNodes, laidOut, history],
  );

  // A zone on shelves or in clusters saved at another size than it draws (an older board's, one grown round places its
  // layout doesn't use, or one a cluster has joined or left) is fitted to it, unless the user sized it by hand. Only once
  // its expanded tiles and huddle views are back, and the clusters style is known, so it fits what it really draws, never
  // a grid fitted first as islands.
  const fitsSent = useRef(new Map<string, string>());
  useEffect(() => {
    if (!loaded || !expandedRestored || !clusterStyleLoaded) return;
    for (const { id, layout } of fitsToSave(shelved, fitsSent.current)) saveZoneLayout(id, layout, { record: false });
  }, [loaded, expandedRestored, clusterStyleLoaded, shelved, saveZoneLayout]);

  const saveLayout = useCallback(
    (id: string, resized: ZoneLayout) => {
      const packed = finishResize(id, resized);
      // Never short of its tiles, whatever the resizer allowed: a resize packed them to fit.
      const shown = zoneNodeOf(id)?.data;
      const covers = packed === undefined ? shown?.covers : undefined;
      const layout = {
        ...resized,
        width: Math.max(resized.width, MIN_ZONE_SIZE.width, (covers?.right ?? -Infinity) - resized.x),
        height: Math.max(resized.height, MIN_ZONE_SIZE.height, (covers?.bottom ?? -Infinity) - resized.y),
      };
      // Resized from its left or top, its lanes area stays where it was on the board, as its free tiles do: never moved
      // over them.
      const before = shown?.zone;
      const lanes = before?.lanes ?? null;
      const shifted =
        lanes === null || before === undefined || (before.x === layout.x && before.y === layout.y)
          ? undefined
          : lanesInside({ ...lanes, x: lanes.x + before.x - layout.x, y: lanes.y + before.y - layout.y }, layout);
      saveZoneLayout(id, layout, { lanes: shifted, byHand: true });
      // Its tiles where the resize packed them; and resized from its left or top, its origin moved and React Flow kept
      // what is in it where it was on the board. Save their places in the zone's new terms.
      const zone = zoneNodeOf(id);
      // On shelves or in clusters, its layout draws its tiles: their saved places stay as they were, but in its free area.
      const laidOut = zone !== undefined && laysOutItsTiles(zone.data.zone);
      for (const node of nodesRef.current) {
        if (node.parentId !== id) continue;
        if (isSessionTile(node)) {
          if (laidOut && !inFreeArea(zone.data.zone, node.id)) continue;
          const stored = subjectOf(node.data).position;
          const at = packed?.get(node.id) ?? node.position;
          if (stored?.x !== at.x || stored?.y !== at.y) moveTile(node.id, node.data, { zoneId: id, ...at });
        } else if (isItemNode(node)) {
          const { item } = node.data;
          if (item.x !== node.position.x || item.y !== node.position.y) itemActions.update({ id: item.id, ...node.position });
        }
      }
    },
    [moveTile, itemActions, finishResize, saveZoneLayout],
  );

  // A zone's lanes area, sized by its own corners, saved. Its tiles stay as they were: those in its lanes are laid out in
  // the new area, and those the user put in its free area (`Zone.free`) stay where they were put, wherever it goes.
  const zoneLanes = useMemo(
    () => ({
      draft: (id: string, lanes: ZoneLayout | null) => setLanesDraft(lanes === null ? null : { zoneId: id, lanes }),
      save: (id: string, lanes: ZoneLayout) => {
        const zone = zoneNodeOf(id)?.data.zone;
        if (zone === undefined) return;
        const width = Math.max(zone.width, lanes.x + lanes.width);
        const height = Math.max(zone.height, lanes.y + lanes.height);
        // Back to filling the zone, it has no lanes area of its own.
        const now = lanes.x <= 0 && lanes.y <= 0 && lanes.width >= width && lanes.height >= height ? null : lanes;
        window.agentBoard.zones.update(id, { x: zone.x, y: zone.y, width, height, lanes: now }).catch(report("save the zone's lanes area"));
        setNodes((current) =>
          current.map((node) => (isZone(node) && node.id === id ? { ...node, data: { ...node.data, zone: { ...node.data.zone, width, height, lanes: now } } } : node)),
        );
      },
    }),
    [report, setNodes],
  );

  /** Moves each of `tiles` that `positions` puts elsewhere there, in `zoneId` (null: loose), as the user asked. */
  const moveTilesTo = useCallback(
    (tiles: readonly TileNodeType[], positions: ReadonlyMap<string, { x: number; y: number }>, zoneId: string | null) => {
      for (const node of tiles) {
        const at = positions.get(node.id)!;
        if (at.x !== node.position.x || at.y !== node.position.y) moveTile(node.id, node.data, { zoneId, ...at });
      }
    },
    [moveTile],
  );

  /**
   * What a tile takes up in a tidy: an expanded tile its expanded size, so the rest are laid out clear of it; one its
   * session window has, or pinned expanded, too, as it opens at that size again.
   */
  const tidySizeOf = useCallback((node: TileNodeType) => tidySize(roomRef.current, node.id, compactSizeOf(node)), [roomRef]);

  /**
   * Adds a new clock, queue or to-do list of `kind` at board position `centre`: in the top row of the zone there, after
   * the ones in it (`rowItemPlan`), in a Free zone what else it holds moved down clear of the row, and the zone grown to
   * hold it where that covers no other zone. Loose, or in a zone its Spine rule lays out, it goes where it was asked.
   */
  const createRowItem = useCallback(
    (kind: 'clock' | 'queue' | 'todo', centre: Point): string => {
      const { size } = ITEM_KINDS[kind];
      const { zoneId } = placeOnBoard({ x: centre.x - size.width / 2, y: centre.y - size.height / 2 }, size, zoneLayouts());
      const zone = zoneId === null ? undefined : zoneNodeOf(zoneId);
      if (zone === undefined) return createItem(kind, centre);
      const layout = layoutOf(zone);
      const children = nodesRef.current.filter((node) => node.parentId === zone.id);
      // A tile with no saved place is slotted under the row as the board draws it: only a saved one moves.
      const tiles = children.filter(isSessionTile).filter((node) => (pendingPlaces.current.get(node.id) ?? subjectOf(node.data).position) !== null);
      const plan = rowItemPlan(
        { ...zone.data.zone, ...layout },
        children.filter(isItemNode).map((node) => node.data.item),
        tiles.map((node) => ({ id: node.id, ...node.position, ...tidySizeOf(node) })),
        size,
      );
      if (plan === undefined) return createItem(kind, centre);
      for (const [id, at] of plan.items) itemActions.update({ id, ...at });
      moveTilesTo(tiles.filter((node) => plan.tiles.has(node.id)), plan.tiles, zone.id);
      const grown = { ...layout, height: plan.height };
      if (plan.height > layout.height && zoneRooms().every((room) => room.id === zone.id || !overlaps(grown, room))) saveZoneLayout(zone.id, grown);
      return createItem(kind, { x: layout.x + plan.at.x + size.width / 2, y: layout.y + plan.at.y + size.height / 2 });
    },
    [createItem, itemActions, moveTilesTo, saveZoneLayout, tidySizeOf, zoneLayouts, zoneRooms],
  );

  /**
   * Puts a simulator tile showing `device` at board position `centre`, or flies to the tile already showing it: a device
   * is shown once on a board. With no device given, it takes the booted one (or the first), and a tile with no device yet
   * when Xcode has none. With `boot`, a shut-down device is booted too, its tile showing the steps.
   */
  const addSimulator = useCallback(
    async (centre: Point, device?: SimulatorDevice, { boot = false }: { boot?: boolean } = {}) => {
      const shown = device ?? defaultSimulator(await refreshSimulators());
      const items = nodesRef.current.filter(isItemNode).map((node) => node.data.item);
      const onBoard = shown === undefined ? undefined : simulatorOnBoard(items, shown.udid);
      if (onBoard !== undefined) {
        showNode(`${ITEM_NODE_PREFIX}${onBoard}`);
        return;
      }
      createItem('simulator', centre, { data: { ...simulatorData(shown) } });
      if (boot && shown !== undefined && shown.state === 'shutdown') {
        window.agentBoard.simulators.boot(shown.udid).catch((error: unknown) => toasts.show({ tone: 'error', id: `simulator-boot-${shown.udid}`, message: `Could not boot ${shown.name}: ${errorMessage(error)}` }));
      }
    },
    [createItem, showNode, toasts],
  );

  /**
   * Tidies the zone: its tiles in rows, in reading order, round its notes and cards, and its height fitted to
   * them, at its spacing (or `spacing`, one just picked). Saved, as one step to undo.
   */
  /**
   * A tidy of `zoneId` done (or a Move to Done of `sessionId`'s ticket): the zone as it left it, one step to undo,
   * and the toast that says so, with its Undo.
   */
  const cleanedUp = useCallback(
    (zoneId: string, result: CleanUpResult, message: string, sessionId?: string) => {
      takeZone(result.zone);
      const again = sessionId === undefined ? {} : { sessionId };
      history.record([[historyKey.cleanUp(zoneId), { type: 'cleanUp', undo: result.undo, ...again }, { type: 'cleanUp', undo: null, ...again }]]);
      toasts.show({
        id: 'clean-up',
        tone: 'info',
        message,
        lingerMs: CLEAN_UP_TOAST_MS,
        dismissible: true,
        action: { label: 'Undo', onClick: () => undoCleanUp(history, zoneId), shortcut: keyText('edit.undo') },
      });
    },
    [history, setNodes, toasts],
  );

  const tidyZone = useCallback(
    (zoneId: string, spacing?: ArrangeSpacing) => {
      const zone = zoneNodeOf(zoneId);
      // On shelves the zone lays itself out: a tidy would move the places its tiles aren't drawn at, and Free would no
      // longer be as it was. Spine keeps the column each band went to, so a Tidy has the daemon lay them out
      // afresh; another rule lays the zone out itself.
      const tidy = zone === undefined ? undefined : zoneTidy(zone.data.zone);
      // In clusters, what the user placed is let go, in the style they are drawn in, and they are laid out afresh.
      if (tidy?.kind === 'clusters') void placeClusters(zoneId, null);
      if (zone !== undefined && tidy?.kind === 'cleanUp') {
        window.agentBoard.zones
          .cleanUp(zoneId)
          .then((result) => cleanedUp(zoneId, result, cleanUpMessage(zone.data.zone.name, result.moved, result.done)), report('tidy the zone'));
      }
      if (zone === undefined || tidy?.kind !== 'rows') return;
      const children = nodesRef.current.filter((node) => node.parentId === zoneId);
      const tiles = children.filter(isSessionTile);
      const items = children.filter(isItemNode).map((node) => node.data.item);
      // Its clocks, queues and to-do lists go back in its top row first, the ones dragged out of it too; the tiles below.
      // The rest stay where they are, the row and the tiles round them.
      const rowItems = rowItemsOf(zone.data.zone, items, { tidy: true });
      const layout = layoutOf(zone);
      const { positions, row, size } = tidyZoneLayout(
        layout,
        tiles.map((node) => ({ id: node.id, ...node.position, ...tidySizeOf(node) })),
        rowObstacles(zone.data.zone, items, { tidy: true }),
        spacing ?? zone.data.zone.spacing,
        rowItems,
      );
      moveTilesTo(tiles, positions, zoneId);
      for (const item of rowItems) {
        const at = row.get(item.id)!;
        const back = item.data.placedByHand === true ? { data: { placedByHand: false } } : {};
        if (at.x !== item.x || at.y !== item.y || 'data' in back) itemActions.update({ id: item.id, ...at, ...back });
      }
      freeOverlaps([...positions.keys()]);
      if (size.width !== layout.width || size.height !== layout.height) saveZoneLayout(zoneId, { ...layout, ...size });
    },
    [cleanedUp, itemActions, moveTilesTo, placeClusters, report, saveZoneLayout, tidySizeOf],
  );

  // ⌥⌘K cleans up the zone under the pointer: the one it is over, or the one the tile or note it is over is in.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pressed('edit.cleanUpZone', event) || isTyping(event) || inOverlay() || pointer.current === undefined) return;
      const over = document.elementFromPoint(pointer.current.x, pointer.current.y)?.closest('.react-flow__node')?.getAttribute('data-id');
      const node = over == null ? undefined : nodesRef.current.find((known) => known.id === over);
      const zoneId = node === undefined ? undefined : isZone(node) ? node.id : node.parentId;
      if (zoneId === undefined) return;
      event.preventDefault();
      tidyZone(zoneId);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tidyZone]);

  /** What deleting `zones` leaves of each: the tiles that stay loose and the connectors that go with it. */
  const zonesToDelete = useCallback(
    (zones: Zone[]): ZoneToDelete[] =>
      zones.map((zone) => ({
        zone,
        tiles: nodesRef.current.filter((node) => node.parentId === zone.id && isSessionTile(node)).length,
        connectors: connectorsRef.current.filter((connector) => [connector.from, connector.to].some((end) => end.type === 'zone' && end.id === zone.id)).length,
      })),
    [],
  );

  /**
   * Deletes zones, after the user has confirmed, then runs `then` as part of the same undo step if
   * they all went (the rest of a mixed selection): for each, the daemon puts its tiles loose where they
   * are drawn and removes it, as one step; its notes, cards and connectors stay where they are, as when a zone goes (the
   * connectors on the zone itself go with it). No session, worktree, branch or repo folder is touched; with
   * `deleteClone`, a managed clone's folder goes too. One step to undo, which makes the zones again, bound to
   * their repos, and puts back what was in them.
   */
  const removeZones = useCallback(
    async (zones: Zone[], deleteClone: boolean, then?: () => void) => {
      setNotice(undefined);
      const recorded: [string, BoardState, null][] = [];
      const removed: { zone: Zone; cloneError: string | null }[] = [];
      for (const zone of zones) {
        const held = nodesRef.current.filter((node) => node.parentId === zone.id);
        const group: DissolvedGroup = {
          zone: zoneSnapshot(zone),
          // Where each is saved, not where it is drawn: a folded chip is drawn lower, and undoing would save that.
          tiles: held.filter(isSessionTile).map((node) => ({ nodeId: node.id, at: savedPlace(node) })),
          items: held.filter(isItemNode).map(({ data: { item } }) => ({ id: item.id, x: item.x, y: item.y })),
          connectors: connectorsRef.current.filter((connector) => [connector.from, connector.to].some((end) => end.type === 'zone' && end.id === zone.id)),
        };
        let cloneError: string | null;
        try {
          ({ cloneError } = await window.agentBoard.zones.dissolve(zone.id, { deleteClone: deleteClone && zone.managedClone }));
        } catch (error) {
          report(`delete ${zone.name}`)(error);
          continue;
        }
        // The daemon deleted the connectors on the zone with it, and doesn't announce that.
        const gone = new Set(group.connectors.map((connector) => connector.id));
        if (gone.size > 0) setConnectors((current) => current.filter((connector) => !gone.has(connector.id)));
        recorded.push([historyKey.zoneGroup(zone.id), { type: 'zoneGroup', group }, null]);
        removed.push({ zone, cloneError });
      }
      history.record(recorded);
      // The rest of a mixed selection goes only if every zone did, and in this step, so one ⌘Z takes it all back.
      if (removed.length === zones.length) then?.();
      const failed = removed.filter((each) => each.cloneError !== null);
      if (removed.length === 0) return;
      toasts.show({
        tone: failed.length > 0 ? 'error' : 'success',
        message:
          failed.length > 0
            ? `${failed.map((each) => each.zone.name).join(', ')} deleted, but its clone could not be removed: ${failed[0]!.cloneError}`
            : removed.length === 1
              ? `${removed[0]!.zone.name} is deleted: its tiles stay where they are`
              : `${removed.length} zones are deleted: their tiles stay where they are`,
      });
    },
    [report, toasts, history],
  );

  /** Asks to delete `zones` in one confirmation that names them, then deletes them. */
  const deleteZones = useCallback(
    (zones: Zone[]) => {
      const { title, lines, cloneLabel } = zoneDeleteText(zonesToDelete(zones), home);
      askDelete({ title, lines, confirm: 'Delete', cloneLabel: cloneLabel, run: (_keep, deleteClone) => void removeZones(zones, deleteClone) });
    },
    [askDelete, removeZones, zonesToDelete, home],
  );

  /** Tidies the tiles loose on the board: in a grid where they are, clear of zones and items. Saved, as one step to undo. */
  const tidyLoose = useCallback(() => {
    const loose = boardNodesRef.current.filter(isSessionTile).filter((node) => node.parentId === undefined);
    const obstacles = boardNodesRef.current.flatMap((node): Rect[] => {
      // A folded zone is in the way only where its chip is.
      if (isZone(node)) return [roomOf(node)];
      if (isItemNode(node) && node.parentId === undefined) return [node.data.item];
      return [];
    });
    const positions = tidyLooseLayout(loose.map((node) => ({ id: node.id, ...node.position, ...tidySizeOf(node) })), obstacles);
    moveTilesTo(loose, positions, null);
    freeOverlaps([...positions.keys()]);
  }, [moveTilesTo, tidySizeOf]);

  /**
   * Puts zones, and agents and shells loose on the board, at `places` (by node id), saved as an arrange saves them but
   * as no step to undo. What it moved, with where each was.
   */
  const placeUnrecorded = useCallback(
    (places: ReadonlyMap<string, Point>) => {
      const from = new Map<string, Point>();
      for (const node of nodesRef.current) {
        const at = places.get(node.id);
        if (at === undefined) continue;
        from.set(node.id, { ...node.position });
        // As the daemon has it now, as an arrange saves it.
        if (isZone(node)) saveZoneLayout(node.id, { ...at, width: node.data.zone.width, height: node.data.zone.height }, { move: true, record: false });
        else if (isSessionTile(node)) tileMoves.moveTile(node.id, node.data, savedMove(node.data, { zoneId: null, ...at }));
      }
      return from;
    },
    [saveZoneLayout, tileMoves.moveTile],
  );

  /**
   * Makes room for the folded zone to open: the zones, and the agents and shells loose on the board, that sit where it
   * will be are moved out of its way, and their new places saved. Not a step to undo: an undo would put them back under
   * the open zone. Returns what puts them all back, for an unfold that then fails.
   */
  const makeRoomToUnfold = useCallback(
    (zoneId: string) => {
      const moved = placeUnrecorded(unfoldMoves(boardNodesRef.current, zoneId, tidySizeOf));
      return () => void placeUnrecorded(moved);
    },
    [placeUnrecorded, tidySizeOf],
  );

  /**
   * Arranges the board as an agent's `arrange` of it does (`arrangeBoard`, the daemon's): whole zones in rows a gap
   * apart, with what is in them, and the agents and shells loose on the board in rows below them, clear of what stays.
   * Never inside a zone. Saved, as one step to undo.
   */
  const arrangeBoard = useCallback(() => {
    const zones = boardNodesRef.current.filter(isZone);
    const tiles = boardNodesRef.current.filter(isSessionTile);
    // Laid out as drawn, so the gaps hold on the screen, but each zone saved at its own size: the room the board makes
    // round an expanded tile, or grows a zone by to hold its tiles, is never saved.
    const arranged = arrangeBoardLayout(boardToArrange(boardNodesRef.current, pinnedRef.current, tidySizeOf));
    for (const node of zones) {
      const at = arranged.zones.get(node.id);
      // As the daemon has it now: a resize from elsewhere (another window, an orchestrator's arrange) included.
      const { width, height } = node.data.zone;
      if (at !== undefined) saveZoneLayout(node.id, { ...at, width, height }, { move: true });
    }
    moveTilesTo(tiles.filter((node) => arranged.tiles.has(node.id)), arranged.tiles, null);
    freeOverlaps(arranged.freed);
  }, [moveTilesTo, saveZoneLayout, tidySizeOf, pinnedRef]);
  // Picked in the menu bar it runs as from the board's menu, with its ⇧L behind Extended shortcuts or not.
  useMenuBarKey('edit.arrangeBoard', arrangeBoard);

  /**
   * Puts board objects back as an undo or redo has them, through the board's own actions: an item or connector made
   * again under its own id, changed back, or deleted; a zone's layout; a tile's place. One whose object has gone
   * meanwhile (deleted in another window, a session ended) is left be.
   */
  applyStates.current = (states: States<BoardState>) => {
    const nodeIds = new Set(nodesRef.current.map((node) => node.id));
    const entries = [...states.values()];
    const coming = new Set(entries.flatMap((state) => (state?.type === 'item' ? [`${ITEM_NODE_PREFIX}${state.item.id}`] : [])));
    // Connectors and flow edges go first and come back last, as they need both their objects.
    for (const [key, state] of states) {
      if (state === null && key.startsWith(historyKey.connector(''))) connectorActions.remove(key.slice(historyKey.connector('').length));
      const flowEdgeId = key.slice(historyKey.flowEdge('').length);
      if (state === null && key.startsWith(historyKey.flowEdge('')) && flowEdgesRef.current.some((edge) => edge.id === flowEdgeId)) {
        flow.actions.remove(flowEdgeId);
      }
    }
    const staying = entries.flatMap((state) => {
      const whiteboard = state?.type === 'whiteboardFrame' ? whiteboardStore.all().get(state.whiteboardId) : undefined;
      return state?.type === 'whiteboardFrame' && whiteboard !== undefined && frameStays(whiteboard) ? [{ itemId: state.itemId, title: whiteboard.title }] : [];
    });
    for (const { title } of staying) toasts.show({ message: `“${title}” stays on the board, as it is in no huddle now` });
    for (const [key, state] of states) {
      const itemId = key.slice(historyKey.item('').length);
      if (state === null && key.startsWith(historyKey.item('')) && !staying.some((each) => each.itemId === itemId)) itemActions.remove(itemId);
    }
    for (const state of entries) {
      if (state?.type === 'item') {
        const { item } = state;
        // A data update merges: `restoredUpdate` says what of the item's data goes back.
        if (nodeIds.has(`${ITEM_NODE_PREFIX}${item.id}`)) itemActions.update(restoredUpdate(item));
        else putItem(item);
      }
    }
    const { zones } = window.agentBoard;
    for (const [key, state] of states) {
      const undoOnZone = (prefix: string, save: (id: string) => Promise<Zone>, doing: string) => {
        const id = key.slice(prefix.length);
        if (nodeIds.has(id)) save(id).then(takeZone, report(doing));
      };
      if (state?.type === 'zone') {
        const id = key.slice(historyKey.zone('').length);
        if (!nodeIds.has(id)) continue;
        const { layout, byHand } = state;
        savedZoneLayouts.current.set(id, layout);
        window.agentBoard.zones.update(id, { ...layout, ...(byHand === undefined ? {} : { byHand }) }).catch(report("save the zone's layout"));
        const withHand = (node: ZoneNodeType): ZoneNodeType =>
          byHand === undefined ? node : { ...node, data: { ...node.data, zone: { ...node.data.zone, sizedByHand: byHand } } };
        setNodes((current) =>
          laidOut(current.map((node) => (isZone(node) && node.id === id ? withSavedLayout(withHand(node), layout) : node))),
        );
      } else if (state?.type === 'zoneGroup') {
        // Undoing a delete: the zone again under its own id, then its tiles and items back in it. This runs after the
        // undo has returned, so it must not record: the tile move is the unrecorded one, and the items go to the daemon,
        // whose word of them updates the board.
        const { zone, tiles, items, connectors } = state.group;
        if (nodeIds.has(zone.id)) continue;
        window.agentBoard.zones.restore(zone).then((restored) => {
          if (zone.repoRoot != null && restored.repoRoot === null) {
            toasts.show({ message: `${restored.name} is back with no repo: its repo is no longer there` });
          }
          takeZone(restored);
          for (const { nodeId, at } of tiles) {
            const node = nodesRef.current.find((known): known is TileNodeType => known.id === nodeId && isSessionTile(known));
            if (node !== undefined) tileMoves.moveTile(nodeId, node.data, { zoneId: zone.id, ...at });
          }
          for (const { id, x, y } of items) {
            if (nodesRef.current.some((known) => known.id === `${ITEM_NODE_PREFIX}${id}`)) window.agentBoard.items.update({ id, zoneId: zone.id, x, y }).catch(report('put a note back in its zone'));
          }
          // The daemon deleted these with the group. Made straight away, not through putConnector, which would record.
          for (const connector of connectors) {
            const { id, from, to } = connector;
            const present = (end: ConnectorEnd) => end.type === 'zone' || nodesRef.current.some((known) => known.id === nodeIdOf(end));
            if (!present(from) || !present(to)) continue;
            setConnectors((current) => withConnector(current, connector));
            window.agentBoard.connectors.create(createParamsOf(connector)).catch((error: unknown) => {
              setConnectors((current) => current.filter((known) => known.id !== id));
              report('put a connector back')(error);
            });
          }
        }, report('bring the zone back'));
      } else if (state === null && key.startsWith(historyKey.zoneGroup(''))) {
        // Redoing a delete.
        const id = key.slice(historyKey.zoneGroup('').length);
        if (nodeIds.has(id)) window.agentBoard.zones.dissolve(id).catch(report('delete the zone'));
      } else if (state?.type === 'zoneLook') {
        undoOnZone(historyKey.zoneLook(''), (id) => zones.setLook(id, state.look), 'undo the zone’s look');
      } else if (state?.type === 'zoneSpacing') {
        undoOnZone(historyKey.zoneSpacing(''), (id) => zones.configure(id, { spacing: state.spacing }), 'undo the zone’s spacing');
      } else if (state?.type === 'cleanUp') {
        const { undo, sessionId } = state;
        const undone = (id: string) => {
          const again = sessionId === undefined ? zones.cleanUp(id) : zones.moveToDone(id, sessionId);
          return undo === null ? again.then((result) => result.zone) : zones.undoCleanUp(id, undo);
        };
        undoOnZone(historyKey.cleanUp(''), undone, undo === null ? 'tidy the zone again' : 'undo the tidy');
      } else if (state?.type === 'zoneLayoutChoice') {
        undoOnZone(historyKey.zoneLayoutChoice(''), (id) => zones.configure(id, zoneLayoutChoiceFields(state.choice)), 'undo the zone’s layout');
      } else if (state?.type === 'zonePlacement') {
        undoOnZone(historyKey.zonePlacement('', state.kind), (id) => zones.configure(id, { placements: { [state.kind]: state.placement } }), 'undo where the zone’s items go');
      } else if (state?.type === 'tile') {
        const nodeId = key.slice(historyKey.tile('').length);
        const node = nodesRef.current.find((known): known is TileNodeType => known.id === nodeId && isSessionTile(known));
        const action = tileStepAction(state, handPlacedIn(nodeId));
        if (action.kind === 'followRule') {
          // Its rule places it now: pushed with its row again, as any other move.
          freeOverlaps([nodeId]);
          window.agentBoard.zones.followRule(action.zoneId, [nodeId]).then(takeZone, report('put it back in place'));
        } else if (node !== undefined) {
          tileMoves.moveTile(nodeId, node.data, action.move);
          // A drop done again: put down beside those of its tiles still open.
          if (action.putDownBy !== undefined) putDown([nodeId], action.putDownBy);
        }
      } else if (state?.type === 'tileSize') {
        const nodeId = key.slice(historyKey.tileSize('').length);
        if (nodeIds.has(nodeId)) sizeTile(nodeId, state.size);
      } else if (state?.type === 'unfolded') {
        const nodeId = key.slice(historyKey.unfolded('').length);
        if (nodeIds.has(nodeId)) setUnfolded(nodeId, state.open);
      } else if (state?.type === 'whiteboardHuddle') {
        const id = key.slice(historyKey.whiteboardHuddle('').length);
        if (canGoToHuddle(whiteboardStore.all().get(id), state, agentsRef.current)) {
          window.agentBoard.whiteboards.place({ id, huddle: state.huddle }).catch(report('move the whiteboard back'));
        }
      } else if (state?.type === 'name') {
        // Not through the tile action, which would record it; and left be if the session or shell has gone.
        if (nameOf(state.target) !== undefined) renameDirect(state.target, state.name).then((saved) => showZoneName(state.target, saved), report('undo the rename'));
      }
    }
    for (const state of entries) {
      if (state?.type !== 'connector') continue;
      const { connector } = state;
      const present = (end: ConnectorEnd) => nodeIds.has(nodeIdOf(end)) || coming.has(nodeIdOf(end));
      if (!present(connector.from) || !present(connector.to)) continue;
      if (connectorsRef.current.some((known) => known.id === connector.id)) {
        connectorActions.update(createParamsOf(connector));
      } else putConnector(connector);
    }
    // Only between agents still on the board: undo never brings back an agent, or the edge with it. One still there is
    // only reshaped: its rules stay as they are now.
    for (const state of entries) {
      if (state?.type !== 'flowEdge') continue;
      const { id, from, to, fromSide, toSide, style, points } = state.edge;
      const agentsHere = nodeIds.has(tileNodeId('agent', from)) && nodeIds.has(tileNodeId('agent', to));
      if (flowEdgesRef.current.some((known) => known.id === id)) {
        // Its ends go back to the agents they were on, if both are still here.
        flow.actions.update(id, { ...(agentsHere && { from, to }), fromSide, toSide, style, points });
      } else if (agentsHere) flow.actions.restore(state.edge);
    }
    // Shells and panes moved between windows and the board, one call after another: a shell tile is back on
    // the board before its tabs go back to it. One gone meanwhile is left be.
    const shellPlaces = tilesFirst(
      [...states].flatMap(([key, state]) => (state?.type === 'shellPlace' ? [{ id: key.slice(historyKey.shell('').length), to: state.to, order: state.order }] : [])),
    );
    const panePlaces = [...states].flatMap(([key, state]) => (state?.type === 'panePlace' ? [{ sessionId: key.slice(historyKey.pane('').length), state }] : []));
    const surfacePlaces = [...states.values()].flatMap((state) => (state?.type === 'surfacePlace' ? [state] : []));
    if (shellPlaces.length === 0 && panePlaces.length === 0 && surfacePlaces.length === 0) return;
    /** Whether the owner or zone a shell would go back to has gone meanwhile (deleted, say): it stays where it is. */
    const placeGone = (to: ShellPlace) =>
      'owner' in to
        ? to.owner.kind === 'agent'
          ? !agentsRef.current.some((agent) => agent.sessionId === to.owner.id)
          : !shellsRef.current?.some((shell) => shell.id === to.owner.id && shell.owner === null)
        : to.tile.zoneId !== null && !nodeIds.has(to.tile.zoneId);
    // One after another, each on its own: one that fails is said, and the rest still go back.
    let moving = Promise.resolve();
    const then = (step: () => Promise<void>) => {
      moving = moving.then(() => step().catch(report('move the shell back')));
    };
    for (const place of shellPlaces) {
      then(async () => {
        if (!shellsRef.current?.some((shell) => shell.id === place.id) || placeGone(place.to)) return;
        shellHeard(...(await window.agentBoard.shells.moveTab(place.id, place.to, place.order)));
      });
    }
    for (const { sessionId, state } of panePlaces) {
      then(async () => {
        if ('in' in state) {
          if (!shellsRef.current?.some((shell) => shell.id === state.in.shellId)) return;
          shellHeard(await window.agentBoard.shells.returnPane(state.in.shellId, sessionId, state.in.layout));
          return;
        }
        const holder = shellsRef.current?.find((shell) => paneIds(shell.layout).includes(sessionId));
        if (holder === undefined || placeGone(state.alone.to)) return;
        const { moved, source } = await window.agentBoard.shells.movePane(holder.id, sessionId, state.alone.to, state.alone.shellId);
        shellHeard(source, moved);
      });
    }
    // Tabs that are only a place in a window, back into the window they were in, out of the one they are in
    // now; a tab window they go back into pops out again. One whose window has gone meanwhile is said, and left be.
    for (const state of surfacePlaces) {
      then(async () => {
        await moveSurface({ kind: 'surface', surface: state.surface, from: state.from, to: state.in });
        popOutTabWindow(state.in?.owner, state.surface);
      });
    }
    // The keyboard stays the board's, so ⌘Z and ⇧⌘Z go on stepping through moves.
    void moving.then(movesSettled);
  };

  /** Moves the zone's top-left corner to `at` on the board, what is in it with it, and saves it. */
  const moveZone = useCallback(
    (id: string, at: { x: number; y: number }) => {
      const zone = zoneNodeOf(id);
      if (zone === undefined) return;
      setNodes((current) => current.map((node) => (node.id === id ? { ...node, position: at } : node)));
      saveLayout(id, { ...layoutOf(zone), ...at });
    },
    [setNodes, saveLayout],
  );

  // What the menu bar enables: the board's keys, the selection's, and Swap Arrow Direction's.
  // Zoomed into a huddle's board, none of the main board's: its edit keys, paste and Delete would act out of sight.
  useMenuBarWhen('board', !zoomedIn);
  useMenuBarWhen('history', !zoomedIn);
  useMenuBarWhen('selection', !zoomedIn && (nodesOnBoard.some((node) => node.selected === true) || selectedConnectors.size > 0));
  useMenuBarWhen('arrows', !zoomedIn && selectedConnectors.size > 0);

  const editing = useEditing({
    loaded: loaded && !zoomedIn,
    nodesRef: boardNodesRef,
    connectorsRef,
    selectedConnectorsRef,
    history,
    rectOf,
    zoneLayouts,
    topZ,
    putItem,
    putConnector,
    updateItem: itemActions.update,
    removeItem: itemActions.remove,
    removeConnector: connectorActions.remove,
    updateConnector: connectorActions.update,
    moveTile,
    moveZone,
    select: selectOnly,
    pasteAt: () => (pointer.current === undefined ? boardCentre() : screenToFlowPosition(pointer.current)),
    duplicateOffset: desk.gap,
    report,
    inform: (message) => toasts.show({ tone: 'info', message }),
  });

  // Whether to snap to the grid is kept in the view state, as the view is.
  useEffect(() => {
    window.agentBoard.view.get(VIEW_KEYS.snapToGrid).then((value) => setGrid(value === true), () => {});
  }, []);
  const toggleGrid = useCallback(() => {
    setGrid((current) => {
      void window.agentBoard.view.set(VIEW_KEYS.snapToGrid, !current).catch(() => {});
      return !current;
    });
  }, []);

  /** Where on the screen the shape palette (`/`) is open, if it is. */
  const [quickInsert, setQuickInsert] = useState<{ x: number; y: number }>();
  const openQuickInsert = useCallback((at: { x: number; y: number } | undefined) => setQuickInsert(quickInsertAt(at, boardOnScreen())), [boardOnScreen]);
  /** The shape picked from the palette, put down at its own size, centred where the palette was opened. */
  const insertShape = useCallback(
    (shape: ShapeType, at: { x: number; y: number }) => {
      setQuickInsert(undefined);
      noteShapeUsed(shape);
      createItem('shape', screenToFlowPosition(at), { size: SHAPES[shape].size, data: { ...newShapeData(shape) } });
    },
    [createItem, screenToFlowPosition],
  );

  const gettingStarted = useRef<(() => void) | null>(null);
  // How many times Getting started has closed: a flow board asks what is connected again after each.
  const [setUps, setSetUps] = useState(0);

  // Where the cheat sheet opens: in a session window or expanded tile, on the one tile or card selected, or on the board.
  useControlsAwayKey();
  const cheatSheet = useCheatSheet(
    useCallback((): SheetContext => {
      if (document.activeElement?.closest('[data-testid="agent-popup"]') != null) return 'pop-up';
      if (document.activeElement?.closest(SESSION_SURFACES) != null) return 'window';
      return selectionSheet(editing.selection().nodes);
    }, [editing.selection]),
  );

  const { renameRequest, renameRequests, requestRename } = useRenameRequests();
  const typeInShape = useCallback((nodeId: string) => updateNodeData(nodeId, { editing: true }), [updateNodeData]);
  useBoardShortcuts({
    openCheatSheet: cheatSheet.open,
    arrangeBoard,
    addSimulator: () => void addSimulator(pointer.current === undefined ? boardCentre() : screenToFlowPosition(pointer.current)),
    typeInShape,
    cycleConnections,
    openQuickInsert,
    // Zoomed into a huddle's board, the main board's keys are off: what they make or change would be out of sight.
    loaded: loaded && !zoomedIn,
    tool,
    setTool,
    toolKey,
    cancelTool: () => armTool(undefined),
    pickMode,
    createItem,
    pointer,
    boardCentre,
    screenToFlowPosition,
    collapseFrontTile,
    selection: editing.selection,
    clickOpens,
    tileActions,
    renameRequest,
    requestRename,
  });

  const { deleteSelected, onBeforeDelete } = useDeleteSelection({
    editing,
    nodesRef: boardNodesRef,
    agentsRef,
    shellsRef,
    selectedConnectorsRef,
    tileActions,
    askDelete,
    remove: { agent: deleteAgent, shell: deleteShell, external: dismissExternal },
    crewCards,
    zonesToDelete,
    removeZones,
    report,
    leftBehindBy,
    home,
  });

  // Ask Claude about the selection (CM): its answer comes back as an agent note, its suggested edits as ghosts.
  const askClaude = useAskClaude({
    loaded,
    zones: () => boardNodesRef.current.filter(isZone).map((node) => node.data.zone),
    connectors: () => connectorsRef.current,
    zoneLayouts,
    onStarted: () => {},
  });
  const suggestionActions = useSuggestionCommands({
    item: (id) => nodesRef.current.find((node): node is ItemNodeType => isItemNode(node) && node.data.item.id === id)?.data.item,
    rectOf: (object) => {
      const node = getInternalNode(nodeIdOf(object));
      return node === undefined ? undefined : boundsOnBoard(node.internals.userNode, { ...node.internals.positionAbsolute, width: node.measured.width ?? 0, height: node.measured.height ?? 0 });
    },
    putItem,
    putConnector,
    updateItem: itemActions.update,
    zoneLayouts,
    topZ,
  });

  /** The zone a crew can start in nearest a point on the board: the one it is in, else the closest. */
  const zoneNearest = (at: { x: number; y: number }): Zone | undefined => {
    const distance = (zone: Zone) => Math.hypot(Math.max(zone.x - at.x, 0, at.x - zone.x - zone.width), Math.max(zone.y - at.y, 0, at.y - zone.y - zone.height));
    const bound = nodes.filter(isZone).map((node) => node.data.zone).filter((zone) => zone.clone === null);
    return bound.reduce<Zone | undefined>((best, zone) => (best === undefined || distance(zone) < distance(best) ? zone : best), undefined);
  };

  const moveToBoardNow = useMoveToBoard({ boards: currentBoard.boards, shown: boardId, agents, open: openBoard });
  // Nothing moves to another board from a frame captured for a picture, which shows no board of its own.
  const moveToBoard = boardId === undefined ? undefined : moveToBoardNow.value;

  const { menu, tileBoard, onNodeContextMenu, onSelectionContextMenu, onPaneContextMenu } = useBoardMenu({
    askClaude: askClaude.open,
    editing,
    deleteSelected,
    selectedConnectors,
    requestRename,
    connectFrom: setConnectingFrom,
    connectNodes,
    grid,
    toggleGrid,
    tidyLoose,
    arrangeBoard,
    selectOnly,
    nodeOf: (nodeId) => nodesRef.current.find((node) => node.id === nodeId),
    addAgent: (at) => placeSession.placeAgent(screenToFlowPosition(at)),
    addShell: (at) => placeSession.placeShell(screenToFlowPosition(at)),
    addNote: (at) => void createItem('sticky', screenToFlowPosition(at)),
    addZone: (at) => {
      const centre = screenToFlowPosition(at);
      setAddingZone({ layout: draggedZoneLayout(centre, centre), source: 'empty' });
    },
    pasteHere: (at) => {
      // Onto the board, never into a field or a terminal that had the focus before the menu.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      // The pointer is on the menu's row by now, so the paste is told where the menu was opened as it lands.
      const here = () => {
        pointer.current = at;
      };
      window.addEventListener('paste', here, { capture: true, once: true });
      window.agentBoard.items.paste().catch((error: unknown) => {
        window.removeEventListener('paste', here, { capture: true });
        report('paste')(error);
      });
    },
    addClock: (at) => {
      const clockId = createRowItem('clock', screenToFlowPosition(at));
      setClockEditing({ clockId, data: { ...clockData({}) } });
    },
    addSteps: (at) => void createItem('steps', screenToFlowPosition(at)),
    addQueue: (at) => void createRowItem('queue', screenToFlowPosition(at)),
    addTodo: (at) => void createRowItem('todo', screenToFlowPosition(at)),
    addWhiteboard: (at) => void addWhiteboard(screenToFlowPosition(at)),
    startCrew: (name, at) => {
      const prefab = prefabNamed(name);
      if (prefab !== undefined) setCrewFlow({ kind: 'prompt', prefab, suggested: zoneNearest(screenToFlowPosition(at)) });
    },
    crewLibrary: (at) => setCrewFlow({ kind: 'library', suggested: zoneNearest(screenToFlowPosition(at)) }),
    leadPinned: (nodeId) => {
      const subject = tileSubject(nodeId);
      const agent = subject?.kind === 'agent' ? agents.find((known) => known.sessionId === subject.id) : undefined;
      const zone = agent?.zoneId === null || agent === undefined ? undefined : nodes.find((node) => node.id === agent.zoneId);
      if (agent === undefined || !isLead(agent, agents) || zone === undefined || !isZone(zone) || zone.data.zone.layoutMode === 'free') return undefined;
      return pinnedLead(agent, agents, shelves.choice.freed);
    },
    setLeadPinned: (nodeId, pinned) => {
      const subject = tileSubject(nodeId);
      if (subject?.kind === 'agent') shelves.setPinned(subject.id, pinned, new Set(agents.map((agent) => agent.sessionId)));
    },
    handPlaced: (nodeId) => handPlacedIn(nodeId) !== undefined,
    followRule: (nodeId) => {
      const zoneId = handPlacedIn(nodeId);
      if (zoneId !== undefined) window.agentBoard.zones.followRule(zoneId, [nodeId]).then(takeZone, report('put it back in place'));
    },
    movableToDone: (nodeId) => movableToDone(nodeId) !== undefined,
    moveToDone: (nodeId) => {
      const to = movableToDone(nodeId);
      if (to === undefined) return;
      window.agentBoard.zones
        .moveToDone(to.zone.id, to.sessionId)
        .then((result) => cleanedUp(to.zone.id, result, movedToDoneMessage(to.zone.name), to.sessionId), report('move it to Done'));
    },
    moveToBoard,
  });

  const { onFilesDropped } = useIncoming({ loaded: loaded && !zoomedIn, createItem, report, pasteItems: editing.paste, pasteDiagram: editing.pasteDiagram, pointer, boardCentre, screenToFlowPosition });

  /** Starts a shell tile in the zone and opens its window. */
  const newShell = useCallback(
    (zone: Zone) => {
      window.agentBoard.shells.create({ zoneId: zone.id }).then((shell) => {
        shellHeard(shell);
        openShell(shell);
      }, report('start a shell'));
    },
    [shellHeard, openShell, report],
  );

  /** Where the tiles loose on the board are. */
  const looseTiles = () => [
    ...getNodes()
      .filter((node) => isSessionTile(node) && node.parentId === undefined)
      .map((node) => ({ ...node.position, ...sizeOfNode(node) })),
    ...[...looseSpots.current].map((spot) => spot.rect),
  ];

  /** The window of the agent or shell tile `owner` names, as the board opens it. */
  const windowTargetOf = (owner: { kind: string; id: string }): WindowTarget | undefined => {
    if (owner.kind === 'agent') {
      const agent = agentsRef.current.find((known) => known.sessionId === owner.id);
      return agent && { kind: 'session', id: agent.sessionId, title: agentTitle(agent) };
    }
    const shell = owner.kind === 'shell' ? shellsRef.current?.find((known) => known.id === owner.id && known.owner === null) : undefined;
    return shell && { kind: 'shell', id: shell.id, title: shellTitle(shell) };
  };

  /**
   * Pops a tab let go outside every window (slice 4) out into an OS window of its own, at `at` on the screen.
   * A shell tab or a pane becomes a shell tile loose on the board, beside the tile of the window it left and clear of
   * everything, and that tile's window pops out; a shell tile's own tab, alone, pops its window out as it is. A
   * window's own tab pops its window out; another session's leaves the window, and that session's window pops out. A
   * pull request or web tab goes into a tab window of its own. Undone, the tab goes back; the windows stay as they are.
   */
  const popOutDragged = (drag: TabDrag, at: ScreenPoint) => {
    if (drag.kind === 'surface') {
      const { surface, from } = drag;
      if (isOwn(surface)) {
        const target = windowTargetOf(from);
        if (target !== undefined) popOut(target, at);
        return;
      }
      if (surface.kind === 'session') {
        const target = windowTargetOf(surface.target);
        if (target === undefined) return;
        // Only once it has left the window: refused, it is still shown there, and nothing pops out.
        void moveTab({ kind: 'surface', surface, from, to: null }).then(({ made }) => made && popOut(target, at));
        return;
      }
      if (surface.kind !== 'pr' && surface.kind !== 'web' && surface.kind !== 'gate') return;
      const owner = { kind: 'tabs', id: crypto.randomUUID() } as const;
      void moveTab({ kind: 'surface', surface, from, to: { owner } }).then(({ made }) => made && popOutTabWindow(owner, surface, at));
      return;
    }
    const shell = shellsRef.current?.find((known) => known.id === drag.shellId);
    if (shell === undefined) return;
    if (drag.kind === 'tab' && shell.owner === null) {
      popOut({ kind: 'shell', id: shell.id, title: shellTitle(shell) }, at);
      return;
    }
    const left = getNodes().find((node) => node.id === tileNodeId(drag.from.kind === 'agent' ? 'agent' : 'shell', drag.from.id));
    const centre = boardCentre();
    const beside =
      left === undefined
        ? { x: centre.x - AGENT_TILE_SIZE.width / 2, y: centre.y - AGENT_TILE_SIZE.height / 2 }
        : { x: absoluteOf(left).x + AGENT_TILE_SIZE.width + TILE_GAP, y: absoluteOf(left).y };
    const position = freeZoneSpot(beside, AGENT_TILE_SIZE, [...zoneRooms(), ...looseTiles()]);
    const move = dropMove(drag, { tile: { zoneId: null, ...position, toFront: true } });
    if (move === undefined) return;
    void moveTab(move).then(({ shell: moved }) => {
      if (moved?.owner === null) popOut({ kind: 'shell', id: moved.id, title: shellTitle(moved) }, at);
    });
  };
  const popOutDraggedRef = useRef(popOutDragged);
  popOutDraggedRef.current = popOutDragged;
  useEffect(() => window.agentBoard.tabDrags.onPopOut((drag, at) => popOutDraggedRef.current(drag, at)), []);
  // Loaded, and listening for them: the moves and pop-outs a popped-out window made while the board was closed come now.
  useEffect(() => {
    if (loaded) window.agentBoard.tabDrags.ready();
  }, [loaded]);

  /**
   * A free spot for a new zone or loose tile of `size`, near the middle of the view, clear of the zones (a folded one by its
   * chip, as an agent's new zone measures it) and loose tiles.
   */
  const spotAtCentre = (size: Size) => {
    const centre = boardCentre();
    const wanted = { x: centre.x - size.width / 2, y: centre.y - size.height / 2 };
    return freeZoneSpot(wanted, size, [...zoneRooms(), ...looseTiles()]);
  };

  /** Where Add zone sits by the outline of `layout`, as the view is now. */
  const addZonePlacement = (layout: ZoneLayout) => {
    const board = boardOnScreen();
    const view = { left: board.x, right: board.x + board.width };
    const left = flowToScreenPosition({ x: layout.x, y: layout.y }).x;
    const right = flowToScreenPosition({ x: layout.x + layout.width, y: layout.y }).x;
    return popoverPlacement({ left, right }, view, tokenNumber('--size-add-zone'));
  };

  /** Opens Add zone on the source's tab, its outline in the middle of the view, clear of the zones and loose tiles. */
  const openAddZone = (source: ZoneSource = 'empty') => {
    setNotice(undefined);
    setAddingZone({ layout: { ...spotAtCentre(DEFAULT_ZONE_SIZE), ...DEFAULT_ZONE_SIZE }, source });
  };

  /** Shows a zone Add zone made, and opens the New agent dialog in it if that is what it was made for. */
  const zoneAdded = (zone: Zone) => {
    setAddingZone(undefined);
    takeZone(zone);
    // It may have been stepped off-screen past other zones: bring it into view without zooming in.
    bringIntoView(zone);
    if (zone.clone !== null) clonesWatched.current.add(zone.id);
    // External sessions in its folder move into it.
    if (zone.repoRoot !== null) void reloadExternals();
  };

  const bindZone = useCallback(
    async (zone: Zone, as: ZoneBinding) => {
      setNotice(undefined);
      try {
        const result = await window.agentBoard.zones.bind(zone.id, as);
        if (result.status === 'rejected') setNotice({ message: result.message });
        if (result.status === 'bound') {
          const bound = result.zone;
          takeZone(bound);
          // External sessions in its folder move into it.
          void reloadExternals();
          toasts.show({ tone: 'success', message: `${bound.name} is bound to ${bound.repoRoot}` });
        }
      } catch (error) {
        report('bind the zone')(error);
      }
    },
    [report, reloadExternals, setNodes, toasts],
  );
  const shellFolders = useMemo<ShellFolders>(
    () => ({
      home,
      recent: () => window.agentBoard.zones.recentFolders(),
      async newPaneIn(shell, cwd) {
        try {
          const folder = cwd ?? (await window.agentBoard.zones.browseFolder('Start a new pane in'));
          const pane = paneIds(shell.layout).at(-1);
          if (folder === undefined || pane === undefined) return;
          const split = await window.agentBoard.shells.split(shell.id, pane, 'horizontal', folder);
          shellHeard(split);
          openShell(split);
        } catch (error) {
          report('open a new pane')(error);
        }
      },
    }),
    [home, openShell, report],
  );
  const cancelClone = useCallback(
    (zone: Zone) => {
      clonesWatched.current.delete(zone.id);
      window.agentBoard.zones.cancelClone(zone.id).catch(report('cancel the clone'));
    },
    [report],
  );
  /** The centre of the first spot of `size` in the zone clear of its tiles and items. */
  const spotInZone = useCallback(
    (zone: Zone, size: Size): Point => {
      const taken = getNodes()
        .filter((node) => node.parentId === zone.id && (isSessionTile(node) || isItemNode(node)))
        .map((node) => (isItemNode(node) ? node.data.item : { ...node.position, ...sizeOfNode(node) }));
      const at = freeItemSpot(zone.width, size, taken);
      return { x: zone.x + at.x + size.width / 2, y: zone.y + at.y + size.height / 2 };
    },
    [getNodes],
  );
  const zoneBinding = useMemo<ZoneBindingActions>(
    () => ({
      newAgent: setNewAgentZone,
      newShell,
      pickTracker: setTrackerZone,
      bind: bindZone,
      cancelClone,
      addIssue: setIssueZone,
      unbind(zone) {
        setNotice(undefined);
        window.agentBoard.zones.unbind(zone.id).then((group) => {
          takeZone(group);
          // External sessions in its folder go to the Unsorted group, or another zone of theirs.
          void reloadExternals();
          toasts.show({ tone: 'success', message: `${group.name} is a zone with no repo again: its agents keep their repos` });
        }, report('unbind the zone'));
      },
      initRepo(zone) {
        setNotice(undefined);
        window.agentBoard.zones.initRepo(zone.id).then((bound) => {
          takeZone(bound);
          toasts.show({ tone: 'success', message: `${bound.name} is a git repo now: new agents get worktrees of their own` });
        }, report('make it a git repo'));
      },
      pickDefaultRepo: setDefaultRepoZone,
      tidy: (zone) => tidyZone(zone.id),
      cleanUpUndoable: (zone) => history.undoKeys().has(historyKey.cleanUp(zone.id)),
      undo: () => history.undoStep(),
      setSpacing(zone, spacing) {
        window.agentBoard.zones.configure(zone.id, { spacing }).then((saved) => {
          takeZone(saved);
          // One step with the tidy it makes: an undo puts the spacing back with the tiles.
          history.record([[historyKey.zoneSpacing(zone.id), { type: 'zoneSpacing', spacing: zone.spacing }, { type: 'zoneSpacing', spacing }]]);
          tidyZone(zone.id, spacing);
        }, report('change the zone’s spacing'));
      },
      openSettings: () => void window.agentBoard.setup.openSettings('board.tidying').catch(report('open Settings')),
      setLayoutMode(zone, choice) {
        const was = zoneLayoutChoiceOf(zone);
        // Shelves and clusters only draw the zone: no tile's saved place changes, so Free again shows it as it was. A rule
        // (spine, lanes) moves its tiles, so picking one, or leaving one, is a step to undo: the layout, and each tile's place.
        const ruledBefore = zone.layoutRule !== 'off';
        const places = isLayoutRule(choice) || ruledBefore ? zoneTilePlaces(zone.id) : [];
        window.agentBoard.zones.configure(zone.id, zoneLayoutChoiceFields(choice)).then((saved) => {
          takeZone(saved);
          const step = layoutChoiceStep(zone.id, was, choice, ruledBefore, places);
          if (step.length > 0) history.record(step);
        }, report('change the zone’s layout'));
      },
      setPlacement(zone, kind, placement) {
        const step = placementStep(zone, kind, placement);
        window.agentBoard.zones.configure(zone.id, { placements: { [kind]: placement } }).then((saved) => {
          takeZone(saved);
          if (step.length > 0) history.record(step);
        }, report('change where the zone’s items go'));
      },
      fold(zone) {
        window.agentBoard.zones.fold(zone.id).then((result) => {
          takeZone(result.zone);
          toasts.show(foldedToast(result));
        }, report('fold the zone'));
      },
      unfold(zone, wake) {
        // First, so the zone opens onto nothing: its chip is unfolded as soon as the daemon says so, before this answers
        // (which waits for each agent to wake).
        const putBack = makeRoomToUnfold(zone.id);
        window.agentBoard.zones.unfold(zone.id, wake).then(
          (result) => {
            takeZone(result.zone);
            const woken = new Set(result.woken);
            const paused = agentsRef.current.filter((agent) => agent.zoneId === zone.id && agent.state === 'hibernated' && !woken.has(agent.sessionId)).length;
            toasts.show(unfoldedToast(result, paused));
          },
          (error: unknown) => {
            // It did not open: what made room for it goes back. A call that failed once the zone was open (it is drawn
            // unfolded as the daemon says so) leaves them clear of it.
            const now = zoneNodeOf(zone.id)?.data.zone;
            if (now?.folded !== false) putBack();
            report('unfold the zone')(error);
          },
        );
      },
      rename: (zone, name) => tileActions.rename({ kind: 'zone', zoneId: zone.id }, name),
      recolor(zone, color) {
        const { fillOpacity } = zone;
        history.record([[historyKey.zoneLook(zone.id), { type: 'zoneLook', look: { color: zone.color, fillOpacity } }, { type: 'zoneLook', look: { color, fillOpacity } }]]);
        window.agentBoard.zones.setLook(zone.id, { color }).then(takeZone, report('recolour the zone'));
      },
      previewFill(zone, fillOpacity) {
        // What the zone had before the drag, for the one step it is undone by.
        if (!fillBeforeDrag.current.has(zone.id)) fillBeforeDrag.current.set(zone.id, zone.fillOpacity);
        patchZone(zone.id, { fillOpacity });
      },
      cancelFill(zone) {
        if (!fillBeforeDrag.current.has(zone.id)) return;
        const before = fillBeforeDrag.current.get(zone.id)!;
        fillBeforeDrag.current.delete(zone.id);
        patchZone(zone.id, { fillOpacity: before });
      },
      setFill(zone, fillOpacity) {
        const before = fillBeforeDrag.current.has(zone.id) ? fillBeforeDrag.current.get(zone.id)! : zone.fillOpacity;
        fillBeforeDrag.current.delete(zone.id);
        history.record([[historyKey.zoneLook(zone.id), { type: 'zoneLook', look: { color: zone.color, fillOpacity: before } }, { type: 'zoneLook', look: { color: zone.color, fillOpacity } }]]);
        window.agentBoard.zones.setLook(zone.id, { fillOpacity }).then(takeZone, report("set the zone's fill opacity"));
      },
      deleteZone: (zone: Zone) => deleteZones([zone]),
      setTrustsFolder(zone, trustsFolder) {
        window.agentBoard.zones.configure(zone.id, { trustsFolder }).then(
          (saved) => {
            takeZone(saved);
            toasts.show({
              tone: 'success',
              message: trustsFolder
                ? `New agents in ${saved.name} start without Claude's trust prompt`
                : `New agents in ${saved.name} show Claude's trust prompt again`,
            });
          },
          report('change whether the zone trusts its folder'),
        );
      },
      setBoardMcp(zone, boardMcp) {
        window.agentBoard.zones.configure(zone.id, { boardMcp }).then(
          (saved) => {
            takeZone(saved);
            toasts.show({ tone: 'success', message: `Agents started in ${saved.name} ${boardMcp ? 'get' : "don't get"} the board MCP server` });
          },
          report('change the zone’s board MCP setting'),
        );
      },
      editGateCommand: setGateCommandZone,
      editRoleTemplates: setRoleTemplatesZone,
      startCrew: (name: string, zone: Zone) => {
        const prefab = prefabNamed(name);
        if (prefab !== undefined) setCrewFlow({ kind: 'prompt', prefab, zone });
      },
      crewLibrary: (zone: Zone) => setCrewFlow({ kind: 'library', zone }),
      editPrefab: (prefab) => openPrefab(prefab === null ? { prefab: newPrefab(), replaces: null } : libraryBoard(prefab)),
      describeCrew: (zone: Zone) => setCrewFlow({ kind: 'describe', zone }),
      newHuddle: (zone: Zone) => setCrewFlow({ kind: 'huddle', zone }),
      // In the first spot clear of what the zone holds, as an issue's card goes.
      newSimulator: (device, zone) => {
        void addSimulator(spotInZone(zone, ITEM_KINDS.simulator.size), device, { boot: true });
      },
      // Under what stays outside it, selected so it can be dragged where it is wanted; the daemon keeps it to one a zone.
      addStageBoard: (zone: Zone) => {
        const { size, newData } = ITEM_KINDS.stages;
        const id = crypto.randomUUID();
        const at = newStageBoardPlace(zone.id, shelvedRef.current, agentsRef.current);
        putItem({ id, kind: 'stages', zoneId: zone.id, huddle: null, boardId: zone.boardId, ...at, ...size, z: topZ() + 1, rotation: 0, data: newData?.({}) ?? {}, createdAt: '', updatedAt: '' });
        selectOnly(new Set([`${ITEM_NODE_PREFIX}${id}`]));
      },
    }),
    [setNodes, reloadExternals, toasts, report, tidyZone, deleteZones, history, makeRoomToUnfold, zoneTilePlaces, putItem, topZ, selectOnly, spotInZone, addSimulator, newShell, bindZone, cancelClone],
  );
  /**
   * Starts a shell tile loose on the board and opens its window, typing `command` into it if given (the PTY holds it
   * until the shell reads it). Resolves with the shell's id, or undefined if it could not start.
   */
  const startLooseShell = useCallback(
    (command?: string): Promise<string | undefined> => {
        const position = spotAtCentre(AGENT_TILE_SIZE);
        const spot: { rect: ZoneLayout; shellId?: string } = { rect: { ...position, ...AGENT_TILE_SIZE } };
        looseSpots.current.add(spot);
        return window.agentBoard.shells.create({ zoneId: null, position }).then(
          (shell) => {
            spot.shellId = shell.id;
            shellHeard(shell);
            openShell(shell);
            const [pane] = paneIds(shell.layout);
            if (command !== undefined && pane !== undefined) window.agentBoard.sessions.write(pane, `${command}\r`);
            return shell.id;
          },
          (error: unknown) => {
            looseSpots.current.delete(spot);
            report('start a shell')(error);
            return undefined;
          },
        );
    },
    [boardCentre, zoneRooms, openShell, report],
  );

  const masterPanel = useMasterPanel();
  const captainShown = usePart('captain');
  const openSettings = () => void window.agentBoard.setup.openSettings().catch(report('open Settings'));
  // The board's items as they are drawn: the master's panel shows its latest digest note.
  const boardItems = useMemo(() => nodes.filter(isItemNode).map((node) => node.data.item), [nodes]);
  /** The zones an agent or crew can start in. */
  const startableZones = () => boardNodesRef.current.filter(isZone).map((node) => node.data.zone).filter((zone) => zone.clone === null);
  /** The startable zone in the middle of the view, if one is. A folded one is a chip, wherever its room was. */
  const zoneInView = () => {
    const centre = boardCentre();
    return startableZones()
      .filter((zone) => !zone.folded)
      .find((zone) => centre.x >= zone.x && centre.x <= zone.x + zone.width && centre.y >= zone.y && centre.y <= zone.y + zone.height);
  };

  /**
   * Takes the user to the chip of the folded zone the tile is in, and says so. A tile in a folded zone is not drawn, so
   * its chip is where it is; unfolding stays the user's to ask for.
   */
  const showFoldedHome = (nodeId: string, show: (rect: Rect) => void) => {
    const parentId = nodesRef.current.find((known) => known.id === nodeId)?.parentId;
    const home = parentId === undefined ? undefined : zoneNodeOf(parentId);
    if (home?.data.zone.folded !== true) return false;
    selectOnly(new Set([home.id]));
    show(roomOf(home));
    return true;
  };

  /** What the board knows when a ⌘K pick lands on it: the agent selected, if one alone is, and what each reviewer reviews. */
  const switcherBoard = useCallback(
    (beside: boolean): SwitcherBoard => {
      const [node, ...rest] = editing.selection().nodes;
      const selected = node !== undefined && rest.length === 0 ? agentsRef.current.find((agent) => tileNodeId('agent', agent.sessionId) === node.id)?.sessionId : undefined;
      return { agents: agentsRef.current, selected, beside, reviewed: reviewedRef.current };
    },
    [editing.selection],
  );
  /**
   * Opens the agent as a double-click on its tile does, where `agentOpenRoute` says: its pop-up by default, else its
   * session window or its tile expanded, as the setting says; a helper on a huddle's board in its window there. Every
   * way into an agent comes here: a notification, Needs you, the running count, the sessions list, the master's panel,
   * ⌘K ⌘↵, a card's Open, a tab asked for. Says what opened. One on another board opens once its board is shown, and
   * `then` is told what opened then, as the caller would be now: 'none' now.
   */
  const openAgentAsSet = useCallback(
    (agent: Agent, then?: (opened: AgentOpened) => void): AgentOpened => {
      // One on another board is opened there: its board is shown first, and it opens once that board is drawn.
      const { boards: known, boardId: shown, nodes: drawnNodes } = switchingRef.current;
      const boardOfAgent = boardToSwitchTo(agent, known, drawnNodes.filter(isZone).map((node) => node.data.zone), shown);
      openOnArrival.current = boardOfAgent === undefined ? undefined : { sessionId: agent.sessionId, ...(then === undefined ? {} : { then }) };
      if (boardOfAgent !== undefined) {
        openBoard(boardOfAgent).catch((error: unknown) => {
          openOnArrival.current = undefined;
          report('show its board')(error);
        });
        return 'none';
      }
      const level = levelOf(agent.sessionId, agentsRef.current, levelRef.current, zoomsIn);
      const route = agentOpenRoute(clickOpens, { onHuddleBoard: level !== null });
      if (route === 'huddle-window' && level !== null) {
        showOnHuddle(level, memberNodeId(agent.sessionId));
        openAgent(agent);
        return 'window';
      }
      toMainBoard();
      if (route === 'window') {
        openAgent(agent);
        return 'window';
      }
      // The pop-up and the tile expanded are on the board, over the tile, selected: a helper its huddle holds is drawn
      // on its huddle, which pops up on its tab.
      const nodeId = tileNodeId('agent', drawnIn(agentsRef.current, agent.sessionId));
      if (getInternalNode(nodeId) !== undefined) selectOnly(new Set([nodeId]));
      if (route === 'popup') return tileActions.popUp(agent, OPEN_TILE_WINDOW_PATH) ? 'popup' : 'none';
      // A tile in a folded zone is not there to expand: its zone is shown.
      if (showFoldedHome(nodeId, flyTo)) return 'none';
      tileActions.expand(nodeId);
      return 'expand';
    },
    [clickOpens, tileActions, openAgent, showOnHuddle, toMainBoard, zoomsIn, getInternalNode, selectOnly, flyTo, openBoard, report],
  );
  openAsSet.current = openAgentAsSet;
  const boardCommands = useMemo<BoardCommands>(
    () => ({
      openSession(sessionId) {
        const shell = shellWithPane(shellsRef.current, sessionId);
        const agent = agentsRef.current.find((known) => known.sessionId === sessionId);
        if (shell !== undefined) openShell(shell);
        else if (agent !== undefined) openAgentAsSet(agent);
        return shell !== undefined || agent !== undefined;
      },
      selectNode(nodeId) {
        if (getInternalNode(nodeId) !== undefined) selectOnly(new Set([nodeId]));
      },
      showItem(itemId) {
        if (!showNode(`${ITEM_NODE_PREFIX}${itemId}`)) toBoardOfItem(itemId);
      },
      focusSession(sessionId) {
        const shell = shellWithPane(shellsRef.current, sessionId);
        const level = shell === undefined ? levelOf(sessionId, agentsRef.current, levelRef.current, zoomsIn) : null;
        if (level !== null) return showOnHuddle(level, memberNodeId(sessionId));
        toMainBoard();
        // A helper its huddle holds is found on its huddle.
        const nodeId = shell !== undefined ? tileNodeId('shell', shell.id) : tileNodeId('agent', drawnIn(agentsRef.current, sessionId));
        if (showFoldedHome(nodeId, bringIntoView)) return;
        bringNode(nodeId, bringIntoView, shell === undefined ? unfoldStack(sessionId) : undefined);
      },
      showTile({ kind, id: shown }, options) {
        const level = kind === 'agent' ? levelOf(shown, agentsRef.current, levelRef.current, zoomsIn) : null;
        if (level !== null) {
          showOnHuddle(level, memberNodeId(shown));
          return true;
        }
        toMainBoard();
        const id = kind === 'agent' ? drawnIn(agentsRef.current, shown) : shown;
        const nodeId = tileNodeId(kind, id);
        if (showFoldedHome(nodeId, flyTo)) return true;
        const flyAndDrawEye = (rect: Rect) => {
          const flightMs = flyTo(rect);
          pulseTile(nodeId, flightMs);
          if (options?.focus === true) focusTile(nodeId, flightMs);
        };
        return bringNode(nodeId, flyAndDrawEye, kind === 'agent' ? unfoldStack(id) : undefined);
      },
      openTile({ kind, id }) {
        const agent = kind === 'agent' ? agentsRef.current.find((known) => known.sessionId === id) : undefined;
        if (agent !== undefined) {
          openAgentAsSet(agent);
          return true;
        }
        toMainBoard();
        const node = nodesRef.current.find((known) => known.id === tileNodeId(kind, id));
        if (node === undefined || !isSessionTile(node)) return false;
        const opens = tileOpenAction(clickOpens, { hasWindow: node.data.external === undefined, agent: node.data.agent !== undefined });
        // Its window or pop-up opens whether its tile is drawn or not; a tile in a folded zone is not there to expand.
        if (opens === 'expand' && showFoldedHome(node.id, flyTo)) return true;
        selectOnly(new Set([node.id]));
        if (opens === 'popup' && node.data.agent !== undefined) tileActions.popUp(node.data.agent, OPEN_TILE_WINDOW_PATH);
        else if (opens === 'window') tileActions.maximise(node.data, OPEN_TILE_WINDOW_PATH);
        else tileActions.expand(node.id);
        return true;
      },
      popUpIn({ kind, id }) {
        const agent = kind === 'agent' ? agentsRef.current.find((known) => known.sessionId === id) : undefined;
        return agent !== undefined && !keptOnBoard.current(id, 'popUp') && tileActions.popUp(agent);
      },
      closePopUp: () => setPoppedUp(undefined),
      uncover() {
        setPoppedUp(undefined);
        const shown = shownWindow(windowsRef.current);
        if (shown !== undefined) minimiseSaying.current(shown);
      },
      openSurface(surface, beside) {
        const opening = boardOpening(surface, switcherBoard(beside), poppedOut);
        if (opening.opens === 'window') {
          openInHost(opening, beside, openAgentAsSet);
          return true;
        }
        if (opening.opens === 'nothing') return false;
        const owner = { kind: 'tabs', id: crypto.randomUUID() } as const;
        void moveTab({ kind: 'surface', surface, from: null, to: { owner } }).then(({ made }) => made && popOutTabWindow(owner, surface));
        return true;
      },
      opensBeside(surface) {
        return boardOpening(surface, switcherBoard(true), poppedOut).opens === 'window';
      },
      showZone(zoneId) {
        // Where it is now: its node may have been moved or resized since the daemon sent it.
        const node = getNodes().filter(isZone).find((known) => known.id === zoneId);
        if (node === undefined) return false;
        toMainBoard();
        bringIntoView(layoutOf(node));
        setCurrentZone(zoneId);
        return true;
      },
      showHuddleItem(huddle, itemId) {
        showOnHuddle(huddle, `${ITEM_NODE_PREFIX}${itemId}`);
      },
      newWhiteboard() {
        toMainBoard();
        void addWhiteboard(boardCentre());
      },
      canStartAgent: () => boardNodesRef.current.some((node) => isZone(node) && node.data.zone.clone === null),
      newAgentNamed(name, zoneId) {
        // The zone asked for, else the one in the middle of the view, else the first.
        const zone = startableZones().find((known) => known.id === zoneId) ?? zoneInView() ?? startableZones()[0];
        if (zone !== undefined) changeNewAgent(openIfNone({ zone, name }));
      },
      startCrew(name, zoneId, describe) {
        // A guess at where, so the prompt box shows it in its Zone, to change: the window's zone, else the one in view.
        const suggested = startableZones().find((known) => known.id === zoneId) ?? zoneInView();
        if (describe === true) return setCrewFlow({ kind: 'describe', suggested });
        if (name === null) return setCrewFlow({ kind: 'library', suggested });
        const prefab = prefabNamed(name);
        if (prefab !== undefined) setCrewFlow({ kind: 'prompt', prefab, suggested });
      },
    }),
    [getNodes, getInternalNode, zoneLayouts, openShell, openAgentAsSet, report, selectOnly, bringIntoView, flyTo, clickOpens, tileActions, collapse, boardCentre, unfoldStack, showOnHuddle, toMainBoard, bringNode, showNode, toBoardOfItem, zoomsIn, switcherBoard, poppedOut, moveTab, popOutTabWindow, windowsRef],
  );
  useProvideBoardCommands(loaded ? boardCommands : undefined);

  // A crew may start in a zone out of view, and its builder's tile is all there is of it yet: shown once it is there.
  useEffect(() => {
    if (crewStarted !== undefined && boardCommands.showTile({ kind: 'agent', id: crewStarted })) setCrewStarted(undefined);
  }, [crewStarted, nodes, boardCommands]);

  // What a popped-out window's ⌘K switcher asked of the board, once it has loaded: a zone, New agent, a session's tile or window.
  const [boardRequest, setBoardRequest] = useState<BoardRequest>();
  useEffect(() => window.agentBoard.windows.onBoardRequested(setBoardRequest), []);
  /** Counts the asks to show the board, or something on it, at each of which the Boards home over it closes. */
  const [boardAsked, setBoardAsked] = useState(0);
  /** What a popped-out window's ⌘K last asked for of a session, which the board's own ⌘K does, as if picked there. */
  const [pickAsked, setPickAsked] = useState<AskedPick>();
  useEffect(() => {
    if (!loaded || boardRequest === undefined) return;
    setBoardRequest(undefined);
    if (['board', 'zone', 'item', 'tile', 'open', 'follow'].includes(boardRequest.kind)) setBoardAsked((count) => count + 1);
    if (boardRequest.kind === 'zone') boardCommands.showZone(boardRequest.zoneId);
    else if (boardRequest.kind === 'item') tileActions.showItem(boardRequest.id);
    else if (boardRequest.kind === 'tile') setPickAsked({ target: boardRequest.target, asks: 'board' });
    else if (boardRequest.kind === 'open') setPickAsked({ target: boardRequest.target, asks: 'view' });
    else if (boardRequest.kind === 'follow') setPickAsked({ target: boardRequest.target, asks: 'follow' });
    else if (boardRequest.kind === 'board') {
      toMainBoard();
      setPoppedUp(undefined);
    }
    else if (boardRequest.kind === 'newAgent') boardCommands.newAgentNamed(boardRequest.name, boardRequest.zoneId);
    // One already open may hold a typed prompt or unsaved edits, which a pop-out's request mustn't throw away.
    else if (boardRequest.kind === 'crew') {
      if (crewFlow === undefined) boardCommands.startCrew(boardRequest.prefab, boardRequest.zoneId, boardRequest.describe);
    }
    // Likewise a prefab's board already open, which may hold changes not saved yet: it says so.
    else if (boardRequest.kind === 'prefab') openPrefab({ prefab: boardRequest.prefab, replaces: boardRequest.replaces });
    else if (boardRequest.kind === 'prefabDraft') openDraftById(boardRequest.id);
    else if (boardRequest.kind === 'agent') {
      const agent = agentsRef.current.find((known) => known.sessionId === boardRequest.sessionId);
      if (agent !== undefined) doBoardAgentAction(tileActions, agent, boardRequest.action);
    }
  }, [loaded, boardRequest, boardCommands, crewFlow, openPrefab, openDraftById, tileActions, toMainBoard]);

  /** How an agent starts from the issue card `item`: the New agent dialog, the repo picker, or not now. */
  const issueStartOf = useCallback((item: BoardItem, card: IssueCardData) => {
    const zones = boardNodesRef.current.filter(isZone).map((node) => node.data.zone);
    return issueStartIn(card, zones.find((zone) => zone.id === item.zoneId), zones);
  }, []);

  /**
   * Puts the issue's card in the zone, unless it has one already: in the first spot clear of the zone's tiles and
   * items, which a tile started for it then keeps clear of, like any new tile.
   */
  const placeIssueCard = useCallback(
    (zone: Zone, issue: IssueCardData) => {
      if (issueCardFor(getNodes(), issue, zone.id) !== undefined) return;
      const { provider, id, title, url, state } = issue;
      createItem('issue', spotInZone(zone, ITEM_KINDS.issue.size), { data: { provider, id, title, url, state } });
    },
    [createItem, getNodes, spotInZone],
  );

  // An agent started from an issue the New agent dialog picked: its card feeds it all the same, in a spot clear of
  // its tile, with the issue as the tracker lists it now, else as the agent has it.
  useEffect(() => {
    for (const [sessionId, zone] of issueCardsDue.current) {
      const linked = agents.find((agent) => agent.sessionId === sessionId)?.issue;
      if (linked === undefined) continue;
      issueCardsDue.current.delete(sessionId);
      if (linked === null) continue;
      const unlisted = { ...linked, state: '' };
      void window.agentBoard.trackers.issues(zone.id, linked.id).then(
        (found) => placeIssueCard(zone, found.find((each) => each.id === linked.id) ?? unlisted),
        () => placeIssueCard(zone, unlisted),
      );
    }
  }, [agents, placeIssueCard]);

  /** Opens the New agent dialog for an agent fed by the issue's card, which goes in once the agent has started: cancelled, it leaves no card. */
  const startFromIssue = useCallback((zone: Zone, issue: TrackerIssue) => setNewAgent({ zone, issue, issueZoneId: zone.id, card: issue }), []);


  /** The Add issue dialog's Start agent: the New agent dialog, with a repo field in a group. */
  const startFromZoneIssue = startFromIssue;

  // As text, so a tile's move, which makes the items anew, redraws no queue.
  const fedCrewsText = useMemo(() => JSON.stringify(fedCrewsOf(boardItems)), [boardItems]);
  /** What clocks draw from: their statuses, the agents' names, and their editor. */
  const queueBoard = useMemo<QueueBoard>(
    () => ({ agents, fedCrews: JSON.parse(fedCrewsText) as FedCrew[], openAgent: openAgentAsSet, openLink: (url) => void window.agentBoard.trackers.openLink(url).catch(report('open the link')) }),
    [agents, fedCrewsText, openAgentAsSet, report],
  );
  const queues = useMemo(() => boardItems.filter((item) => item.kind === 'queue'), [boardItems]);
  // A queue going through its things stops once it is gone from the board, or no longer the user's.
  useEffect(() => stopGoingThroughUnless(queues.filter((item) => queueData(item.data).audience === 'user').map((item) => item.id)), [queues]);
  /** The agent under the pointer that takes a dragged job of a queue in `zoneId`: idle, and in its scope. */
  const jobTakerAt = (x: number, y: number, zoneId: string | null) => {
    const owner = ownerAtPoint(x, y, { agentsOnly: true });
    const agent = owner === undefined ? undefined : agents.find((each) => each.sessionId === owner.id);
    return agent !== undefined && takesJobFrom(agent, zoneId) ? agent : undefined;
  };
  // What the cards' buttons do. Each is kept by itself, so a card is drawn again only when its own changes.
  const openDocument = useCallback<CardActions['openDocument']>((agent, document) => tileActions.openDoc(agent, document), [tileActions]);
  const openPlan = useCallback<CardActions['openPlan']>((agent) => tileActions.openPlan(agent), [tileActions]);
  const openPullRequest = useCallback<CardActions['openPullRequest']>((agent, pr) => tileActions.openPullRequest(agent, pr), [tileActions]);
  const stopCrew = useCallback<CardActions['stopCrew']>((card) => askStopCrew(card), [askStopCrew]);
  const editClock = useCallback<CardActions['editClock']>((clockId) => {
    const node = nodesRef.current.find((known) => known.id === `${ITEM_NODE_PREFIX}${clockId}`);
    if (node !== undefined && isItemNode(node)) setClockEditing({ clockId, data: node.data.item.data });
  }, []);
  const whyNoStart = useCallback<CardActions['whyNoStart']>((item) => {
    const card = issueCardData(item.data);
    const start = card === undefined ? undefined : issueStartOf(item, card);
    return start?.kind === 'refuse' ? start.reason : undefined;
  }, [issueStartOf]);
  const startFromCard = useCallback<CardActions['startFromIssue']>((item) => {
    const card = issueCardData(item.data);
    if (card === undefined) return;
    const start = issueStartOf(item, card);
    if (start.kind === 'refuse') return report('start an agent')(start.reason);
    const { zone, issueZoneId } = start;
    // In a zone the board slots the tile in clear of the card; a card loose on the board puts it beside itself.
    const left = item.x + item.width + ZONE_PADDING;
    const beside = dropPlace({ x: left + AGENT_TILE_SIZE.width / 2, y: item.y + AGENT_TILE_SIZE.height / 2 }, zoneLayouts());
    setNewAgent({ zone, issue: card, issueZoneId, position: zone === undefined ? { x: beside.x, y: beside.y } : undefined });
  }, [issueStartOf, zoneLayouts, report]);
  const cardReads = useCardReads(
    { agents, externals, nodes, frames: savedFrames, clocks: clockStatuses, shows: needsYouShows },
    { openDocument, openPlan, openAgent: openAgentAsSet, openPullRequest, editClock, stopCrew, whyNoStart, startFromIssue: startFromCard },
  );

  const allEdges = useMemo(() => {
    const nodeIds = new Set(nodes.map((node) => node.id));
    const agentNames = new Map(agents.map((agent) => [agent.sessionId, agent.name]));
    // Done with their turn: a manual edge out of one waits for Send.
    const ready = new Map(
      agents.filter((agent) => agent.endedAt === null && (agent.state === 'idle' || agent.state === 'waiting')).map((agent) => [agent.sessionId, agent.finishedAt]),
    );
    return [
      ...connectorEdges(connectors, nodeIds, selectedConnectors),
      ...briefEdges(nodes, agents),
      ...agentNoteTethers(nodes),
      ...masterRails(nodeIds, agents, captainShown),
      ...clockTethers(nodes, clockStatuses),
      // Its tiles as React Flow measured them, as each rail is drawn from (`useLine`): a token's slot is by the side its rail ends on.
      ...flowEdges(flow.edges, nodeIds, flow.selected, { live: flow.live, names: agentNames, ready, rectOf: (sessionId) => rectOf(tileNodeId('agent', sessionId)) }),
    ];
  }, [connectors, nodes, selectedConnectors, agents, flow.edges, flow.selected, flow.live, rectOf, clockStatuses, captainShown]);
  // With some hidden, the hovered tile shows its own, unless it is being typed in; the rest are told how many.
  // What a shelved zone folded into its stacks is hidden, and so are the lines to it.
  const hiddenKey = drawn.flatMap((node) => (node.hidden === true ? [node.id] : [])).join('\n');
  const edges = useMemo(() => {
    const hidden = new Set(hiddenKey.split('\n').filter(Boolean));
    return drawnEdges(allEdges, { tethers, connections, hidden, hovered: hoveredTile, typing: typingTile });
  },[allEdges, tethers, connections, hoveredTile, typingTile, hiddenKey]);
  /** In a capture window, what it draws: its zone and what is in it, and the edges between those (capture-mode.ts). */
  const captured = useMemo(() => {
    if (CAPTURE_FRAME === undefined) return undefined;
    const kept = nodesInZone(drawn, CAPTURE_FRAME.zoneId);
    return { nodes: kept, edges: edgesAmong(edges, kept) };
  }, [drawn, edges]);
  const hiddenCounts = useMemo(() => {
    if (connections === 'all') return new Map<string, number>();
    const drawn = new Set(shownEdges(allEdges, connections, new Set()).map((edge) => edge.id));
    // A note's tether to its agent is no connection to count.
    return edgeCounts(allEdges.filter((edge) => !drawn.has(edge.id) && !isTether(edge)));
  }, [allEdges, connections]);
  // A node that has lost its handles is measured again, or no edge would ever be drawn to it (see handle-bounds.ts).
  // After React Flow's own effects, which take `nodes` and so may have lost them.
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    const lost = handlesLost(flowStore.getState().nodeLookup.values());
    if (lost.length > 0) updateNodeInternals(lost);
  }, [nodes, flowStore, updateNodeInternals]);
  // A connector that goes, however it goes (with its object, or in another window), is no longer selected.
  useEffect(() => {
    setSelectedConnectors((current) => {
      const kept = new Set([...current].filter((id) => connectors.some((connector) => connector.id === id)));
      return kept.size === current.size ? current : kept;
    });
  }, [connectors]);
  const { setSelected: setSelectedFlowEdges } = flow;
  // A rail picked selects the edge its token is from, unless one of its edges is selected already.
  const railsDrawn = useRef(new Map<string, FlowRailData>());
  railsDrawn.current = new Map(allEdges.filter(isFlowEdge).map((edge) => [edge.id, edge.data as FlowRailData]));
  const edgesChanged = useCallback((changes: EdgeChange[]) => {
    const flowChanges = changes.filter((change) => 'id' in change && isFlowEdge(change)) as Exclude<EdgeChange, { type: 'add' }>[];
    if (flowChanges.length > 0) {
      setSelectedFlowEdges((current) =>
        flowChanges.reduce<ReadonlySet<string>>((next, change) => {
          if (change.type !== 'select' && change.type !== 'remove') return next;
          // A rail no longer drawn is its first edge, as its id says.
          const drawn = railsDrawn.current.get(change.id);
          const ids = drawn === undefined ? [flowEdgeIdOf(change)] : flowEdgeIdsOf({ data: drawn });
          return withRailSelected(next, ids, change.type === 'select' && change.selected, drawn?.token.edge.id ?? ids[0]!);
        }, current),
      );
      changes = changes.filter((change) => !flowChanges.includes(change as (typeof flowChanges)[number]));
    }
    const kept = keptSelection.current?.connectors;
    if (kept !== undefined) changes = changes.filter((change) => change.type !== 'select' || change.selected || !kept.has(change.id.slice(CONNECTOR_EDGE_PREFIX.length)));
    setSelectedConnectors((current) => {
      const next = new Set(current);
      for (const change of changes) {
        if (change.type !== 'select' && change.type !== 'remove') continue;
        const id = change.id.slice(CONNECTOR_EDGE_PREFIX.length);
        if (change.type === 'select' && change.selected) next.add(id);
        else next.delete(id);
      }
      return next.size === current.size && [...next].every((id) => current.has(id)) ? current : next;
    });
  }, [setSelectedFlowEdges]);
  const rotations = useMemo(liveRotations, []);
  const severalSelected = useMemo(() => nodes.filter((node) => node.selected === true).length > 1, [nodes]);
  /** The flow edge whose Edge rules are open: the one selected, alone. */
  const shownFlowEdge = flow.selected.size === 1 ? flow.edges.find((edge) => flow.selected.has(edge.id)) : undefined;
  // The edges on its rail: a switch in its rules picks between them.
  const shownRail = shownFlowEdge && railOf(flow.edges, shownFlowEdge);
  const agentName = (sessionId: string) => agents.find((agent) => agent.sessionId === sessionId)?.name ?? 'an agent';
  const shownDirections = shownRail?.edges.map((edge) => ({ edge, name: `${agentName(edge.from)} → ${agentName(edge.to)}` }));
  const shownEnds = shownFlowEdge && {
    from: agents.find((agent) => agent.sessionId === shownFlowEdge.from),
    to: agents.find((agent) => agent.sessionId === shownFlowEdge.to),
  };
  // Opened on an edge whose tiles it would cover, the panel pans the board left until they clear it.
  const shownFlowEdgeId = shownFlowEdge?.id;
  useEffect(() => {
    const edge = flowEdgesRef.current.find((known) => known.id === shownFlowEdgeId);
    const { domNode } = flowStore.getState();
    if (edge === undefined || domNode === null || container.current === null) return;
    const board = domNode.getBoundingClientRect();
    const ends = [edge.from, edge.to].map((id) => getInternalNode(tileNodeId('agent', id)));
    if (ends.some((node) => node === undefined)) return;
    const xs = ends.flatMap((node) => {
      const { x, y } = node!.internals.positionAbsolute;
      return [flowToScreenPosition({ x, y }).x, flowToScreenPosition({ x: x + (node!.measured.width ?? 0), y }).x];
    });
    const inset = tokenNumber('--island-inset');
    const by = panClear({ left: Math.min(...xs) - board.left, right: Math.max(...xs) - board.left }, board.width, coveredView(domNode, container.current).right, inset * 2);
    if (by === 0) return;
    const [x, y, zoom] = flowStore.getState().transform;
    expandedTrace.noteView('revealFlowEdge');
    void setViewport({ x: x - by, y, zoom }, { duration: tokenNumber('--motion-base') });
  }, [shownFlowEdgeId, flowStore, getInternalNode, flowToScreenPosition, setViewport]);
  /** Who is handing off along a live edge, and who is receiving. */
  const handoffs = useMemo(() => handoffEnds(flow.edges, flow.live), [flow.edges, flow.live]);
  const takenJobs = useTakenJobs();
  /** What a link asked a flow board to show, until that board has shown it. */
  const [flowAsked, setFlowAsked] = useState<FlowAsk>();
  const onFlowAsked = useCallback(() => setFlowAsked(undefined), []);
  const showOnFlowBoard = useCallback(
    (ask: FlowAsk) => {
      toMainBoard();
      setPoppedUp(undefined);
      setFlowAsked(ask);
      openBoard(ask.boardId).catch((error: unknown) => {
        setFlowAsked(undefined);
        report('show its flow board')(error);
      });
    },
    [openBoard, report, toMainBoard],
  );
  const flowLinks = useFlowLinks(currentBoard.boards, agents, takenJobs, showOnFlowBoard);
  /** Every zone, on any board: for what lists every board's agents too (the master's panel, session windows). */
  const zones = useMemo(() => nodes.filter(isZone).map((node) => node.data.zone), [nodes]);
  /** Where a flow board's ends land, on any board: what it reads a queue's depth and a huddle zone's agents from. */
  const flowWorld = useMemo(
    () => ({ boards: currentBoard.boards, zones, items: nodes.filter(isItemNode).map((node) => node.data.item), agents }),
    [currentBoard.boards, zones, nodes, agents],
  );
  /** Who needs you here and on the other boards: the Needs-you pill, its inbox and the Boards section count by it. */
  const needsYouHere = useNeedsYouHere(agents, zones, currentBoard.board, currentBoard.boards);
  // An agent opened from another board opens once its board is shown, after the camera has moved there.
  useEffect(() => {
    const pending = openOnArrival.current;
    if (pending === undefined || !loaded) return;
    const next = arrival(pending.sessionId, agents, currentBoard.boards, zones, boardId);
    if (next.kind === 'wait') return;
    openOnArrival.current = undefined;
    if (next.kind === 'open') requestAnimationFrame(() => pending.then?.(openAsSet.current(next.agent)));
  }, [loaded, agents, zones, currentBoard.boards, boardId]);
  // So does an item, once it is drawn there.
  useEffect(() => {
    const itemId = showOnArrival.current;
    if (itemId === undefined || !loaded || !nodesOnBoard.some((node) => node.id === `${ITEM_NODE_PREFIX}${itemId}`)) return;
    showOnArrival.current = undefined;
    requestAnimationFrame(() => tileActions.showItem(itemId));
  }, [loaded, nodesOnBoard, tileActions]);
  // The chrome's zones (the board menu, the zone strip, ⌘K) and what starts there are the current board's.
  const zonesOnBoard = useMemo(() => nodesOnBoard.filter(isZone).map((node) => node.data.zone), [nodesOnBoard]);
  // Each agent's name and worktree: a shell moved into another agent's window says whose worktree it runs in.
  useEffect(() => agentWorktrees.set(agents.map((agent) => ({ name: agent.name, worktree: agent.worktree }))), [agents]);
  // A deleted agent's Terminal / Chat choice goes with it.
  useEffect(() => {
    if (loaded) forgetViewsExcept(agents.map((agent) => agent.sessionId));
  }, [loaded, agents]);
  /** Where each agent's and shell's tile on the board shown sits, for the session window's steps through its zone. */
  const navSessions = useMemo(() => nodesOnBoard.filter(isSessionTile).flatMap(navSessionOf), [nodesOnBoard]);
  // Switched to another board, a session window left shown for the last one's agent or shell goes to the dock: the
  // session keeps running, and the dock or ⌘K brings it back.
  const shownBoard = useRef(boardId);
  // But for a switch ⌘K made behind the window its pick opened in: it stays over the board named here.
  const windowKeptOn = useRef<string>(undefined);
  useEffect(() => {
    const before = shownBoard.current;
    shownBoard.current = boardId;
    if (before === undefined || boardId === undefined || before === boardId) return;
    const kept = windowKeptOn.current === boardId;
    windowKeptOn.current = undefined;
    if (kept) return;
    const away = shownOffBoard(windowsRef.current, sessionsOnBoard({ agents, shells: shells ?? [], zones }, boardId));
    if (away !== undefined) minimiseWindow(away);
    // Only on a switch (`before`): a window opened since for another board's session stays where the user put it.
  }, [boardId, agents, shells, zones, windowsRef, minimiseWindow]);
  const popUpAgent = popUpShown(popUpId, agents, windows, expandedRef.current);
  // Gone, or given way to a session window or its tile expanded, it stays closed: the window going back to the dock brings it back no more.
  // A tile pinned expanded is taken off the board for it instead (`popUpEnded`).
  if (popUpId !== undefined && popUpAgent === undefined && popUpEnded(popUpId, agents, windows, expandedRef.current, pinnedRef.current)) setPoppedUp(undefined);
  const closePopUp = useCallback(() => setPoppedUp(undefined), []);
  const popUpHelpersHeld = popUpAgent === undefined ? undefined : popUpHelpers(popUpAgent, agents);
  popUpHolds.current = popUpAgent === undefined ? [] : [popUpAgent, ...(popUpHelpersHeld ?? [])].map((agent) => agent.sessionId);

  return (
    <FlowLinksContext value={flowLinks}>
    <div
      className={handingOff ? 'board board-connecting board-drawing-flow' : connecting !== undefined ? 'board board-connecting' : 'board'}
      ref={container}
      data-mode={mode}
      data-placing={placingOver !== undefined || undefined}
      data-click-opens={clickOpens}
      onPointerMove={(event) => {
        pointer.current = { x: event.clientX, y: event.clientY };
      }}
      onPointerLeave={() => {
        pointer.current = undefined;
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
        // A queue's job, to hand to the agent it is dropped on: that tile lights up.
        // Only an idle agent in the job's queue's scope takes it: a working one, or one out of scope, takes no drop.
        const job = draggedJob();
        if (job !== undefined && event.dataTransfer.types.includes(JOB_DRAG)) {
          event.preventDefault();
          const taker = jobTakerAt(event.clientX, event.clientY, job.zoneId);
          event.dataTransfer.dropEffect = taker === undefined ? 'none' : 'move';
          setJobDropOver(taker?.sessionId);
          return;
        }
        // A tab dragged in this window or another of the app's: that a drag is on is heard from main, as its data
        // type may not reach a window it didn't start in.
        const drag = tabDrag();
        if (drag === undefined) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const owner = ownerAtPoint(event.clientX, event.clientY);
        dropOver.set(owner !== undefined && landsOn(drag, owner) && !goesBackAt(drag, { x: event.clientX, y: event.clientY }) ? dropKey(owner) : undefined);
      }}
      onDragLeave={(event) => {
        // Off the window, the tile or window it was over is no longer shown.
        if (event.relatedTarget === null) {
          dropOver.set(undefined);
          setJobDropOver(undefined);
        }
      }}
      onDrop={(event) => {
        const job = draggedJob();
        if (job !== undefined && event.dataTransfer.types.includes(JOB_DRAG)) {
          event.preventDefault();
          setJobDropOver(undefined);
          startJobDrag(undefined);
          const taker = jobTakerAt(event.clientX, event.clientY, job.zoneId);
          if (taker !== undefined) openHandOn({ queueId: job.queueId, jobId: job.jobId, sessionId: taker.sessionId });
          return;
        }
        const drag = tabDrag();
        if (drag !== undefined) {
          event.preventDefault();
          dropTaken();
          shellDropped(drag, { x: event.clientX, y: event.clientY });
          return;
        }
        onFilesDropped(event);
      }}
      onPointerDownCapture={(event) => {
        tileMoves.onPressed({ x: event.clientX, y: event.clientY });
        frameDrag.end();
        const classes = (event.target as HTMLElement).classList;
        keptSelection.current =
          event.shiftKey && (classes.contains('react-flow__pane') || classes.contains('zone'))
            ? { nodes: new Set(boardNodesRef.current.filter((node) => node.selected === true).map((node) => node.id)), connectors: selectedConnectorsRef.current }
            : undefined;
      }}
      onDoubleClick={(event) => {
        // Bare board, or a zone's body: a new note there.
        const target = event.target as HTMLElement;
        if (target.classList.contains('react-flow__pane') || target.classList.contains('zone')) {
          createItem('sticky', screenToFlowPosition({ x: event.clientX, y: event.clientY }));
        }
      }}
    >
      {/* Always there, as a screen reader reads only what changes in a status it already knows. */}
      <span role="status" className="visually-hidden" data-testid="placing-words">
        {/* Put down by another key (V, H, /), the tile's words go with it. */}
        {tool === undefined && placingWords !== PLACING_CANCELLED ? '' : placingWords}
      </span>
      {loaded && (
        <MoveToBoardContext value={moveToBoard}>
        <DropTargetContext value={placingOver ?? dropTarget}>
          <SaveZoneLayoutContext value={saveLayout}>
            <ZoneResizeContext value={zoneResize}>
              <ZoneLanesContext value={zoneLanes}>
                      <ZoneBindingContext value={zoneBinding}>
                      <TileActionsContext value={tileActions}>
                      <ClickOpensContext value={clickOpens}>
                      <HuddleViewsContext value={huddleViewsShown}>
                      <BoardWindowsContext value={windows}>
                      <TileMenuBoardContext value={tileBoard}>
                      <ConnectionCountsContext value={hiddenCounts}>
                      <AgentNoteLookContext value={agentNoteLook}>
                      <ShelvesContext value={shelvesActions}>
                      <ShellFoldersContext value={shellFolders}>
                      <RenameRequestContext value={renameRequests}>
                        <ItemActionsContext value={itemActions}>
                          <CardReadsProvider reads={cardReads}>
                          <QueueBoardContext value={queueBoard}>
                          <SuggestionActionsContext value={suggestionActions}>
                          <LiveRotationsContext value={rotations}>
                          <SeveralSelectedContext value={severalSelected}>
                          <ConnectorActionsContext value={connectorActions}>
                          <FlowEdgeActionsContext value={flowEdgeActions}>
                          <HandoffsContext value={handoffs}>
                          <TakenJobsContext value={takenJobs}>
                          <HandingOffContext value={handingOff}>
                            <RepresentationProvider style={DEFAULT_REPRESENTATION}>
                              <ReactFlow
                              nodes={captured?.nodes ?? drawn}
                              edges={captured?.edges ?? edges}
                              edgeTypes={edgeTypes}
                              onEdgesChange={edgesChanged}
                              // A connector can join any two objects, whichever handles: the sides are the user's choice.
                              connectionMode={ConnectionMode.Loose}
                              edgesReconnectable={false}
                              onConnectStart={(event, { nodeId }) => {
                                handOffCancelled.current = false;
                                connectingFromAgent.current = nodeId !== null && tileSubject(nodeId)?.kind === 'agent';
                                setHandingOff(connectingFromAgent.current && event.altKey);
                                setConnecting(nodeId ?? undefined);
                              }}
                              connectionLineComponent={ConnectionLine}
                              onConnectEnd={connectorDropped}
                              onNodesChange={(all) => {
                                const kept = keptSelection.current?.nodes;
                                const changes = frameDrag.kept(all);
                                onNodesChange(kept === undefined ? changes : changes.filter((change) => change.type !== 'select' || change.selected || !kept.has(change.id)));
                              }}
                              onSelectionEnd={() => {
                                // React Flow's marquee unselects its own copy of the kept nodes as it goes, past our
                                // changes: fresh nodes, selected, make it take them again.
                                const kept = keptSelection.current;
                                keptSelection.current = undefined;
                                if (kept === undefined) return;
                                if (kept.nodes.size > 0) setNodes((current) => current.map((node) => (kept.nodes.has(node.id) ? { ...node, selected: true } : node)));
                                // Its connectors too: a new set draws their edges afresh.
                                if (kept.connectors.size > 0) setSelectedConnectors((current) => new Set([...current, ...kept.connectors]));
                              }}
                              nodeTypes={nodeTypes}
                              // A press that moves less than this is a click, and selects what it was on: with no
                              // click distance, a press that wobbled a pixel neither dragged nor selected.
                              nodeDragThreshold={DRAG_THRESHOLD}
                              nodeClickDistance={DRAG_THRESHOLD}
                              onNodeDragStart={(event, _node, dragged) => {
                                // Where each was saved, for a tile dropped on a stage board, which keeps that place.
                                dragFrom.current = new Map(dragged.flatMap((node) => {
                                  const stored = nodesRef.current.find((known) => known.id === node.id);
                                  return stored === undefined ? [] : [[node.id, { position: stored.position, zIndex: stored.zIndex }] as const];
                                }));
                                frameDrag.start(dragged);
                                tileMoves.onDragStart('touches' in event ? event.touches[0] : event, dragged);
                                snapping.onDragStart(dragged);
                                placed.current.clear();
                                // A dragged tile comes to the front, over notes too, until it lands. An expanded one is over them already.
                                const lifted = new Set(dragged.filter((node) => isSessionTile(node) && node.data.expanded !== true).map((node) => node.id));
                                if (lifted.size > 0) {
                                  setNodes((current) => current.map((node) => (lifted.has(node.id) ? { ...node, zIndex: DRAGGED_TILE_Z_INDEX } : node)));
                                }
                              }}
                              // A click on a tile only selects it; opening it is a double-click (the tile's own) or
                              // Enter. An expanded tile comes to the front, and stays expanded until collapsed: a
                              // click elsewhere leaves it. Shift-click only adds to the selection, and a plain
                              // click on one of several selected selects it alone.
                              onNodeMouseEnter={(_event, node) => hoverTile(node.id)}
                              onNodeMouseLeave={() => hoverTile(undefined)}
                              onEdgeMouseEnter={() => hoverTile(hoveredNow.current)}
                              onEdgeMouseLeave={() => hoverTile(undefined)}
                              onNodeClick={(event, node) => {
                                if (event.shiftKey) return;
                                if (node.selected === true && severalSelected) selectOnly(new Set([node.id]));
                                if ((event.target as HTMLElement).closest(CONTROLS) !== null) return;
                                if (isSessionTile(node)) {
                                  if (node.data.expanded === true) tileActions.expand(node.id);
                                }
                              }}
                              onNodeDrag={(event, _node, dragged) => {
                                if (frameDrag.isOff()) return;
                                const taker = huddleOfFrame(dragged, pointOf(event));
                                // A frame a huddle takes goes back where it was, so into no zone.
                                setDropTarget(dragged.length === 1 && taker === undefined ? dropTargetOf(dragged[0]!) : undefined);
                                const adopter = adopterOf(dragged, pointOf(event)) ?? homeOf(dragged, pointOf(event))?.owner ?? taker?.owner;
                                dropOver.set(adopter === undefined ? undefined : dropKey(adopter));
                              }}
                              onNodeDragStop={(event, _node, dragged) => {
                                tileMoves.onDragStop();
                                snapping.onDragStop();
                                setDropTarget(undefined);
                                dropOver.set(undefined);
                                const calledOff = frameDrag.end();
                                if (calledOff !== undefined) {
                                  setNodes((current) => backInPlace(current, calledOff));
                                  return;
                                }
                                // Let go on another board's row in the open board menu, what was dragged goes to that
                                // board: back where it was here until the move takes it.
                                const rowBoard = moveToBoard === undefined ? undefined : boardRowAt(pointOf(event));
                                const toBoard = rowBoard === boardId ? undefined : currentBoard.boards.find((board) => board.id === rowBoard);
                                const moving = toBoard === undefined ? undefined : moveRequestOf(dragged as BoardNode[]);
                                if (moveToBoard !== undefined && toBoard !== undefined && moving !== undefined) {
                                  putBack([...dragFrom.current.keys()]);
                                  moveToBoard.move(moving, toBoard);
                                  return;
                                }
                                // A shell tile dropped on an agent's tile or window becomes one of its tabs,
                                // rather than overlapping it.
                                const adopter = adopterOf(dragged, pointOf(event));
                                if (adopter !== undefined) {
                                  void moveTab({ kind: 'tab', shellId: (dragged[0] as TileNodeType).data.shell!.id, to: { owner: adopter } });
                                  return;
                                }
                                // A simulator dropped on the huddle it came from is a tab of its pop-up again. Back where it was
                                // until its tile goes, and for good if the move fails.
                                const home = homeOf(dragged, pointOf(event));
                                if (home !== undefined) {
                                  putBack([home.nodeId]);
                                  void window.agentBoard.simulators.bringBack(home.udid, home.owner.id).catch(report('bring the simulator back'));
                                  return;
                                }
                                // A whiteboard's frame dropped on a huddle: a tab there, its frame back where it was.
                                const taker = huddleOfFrame(dragged, pointOf(event));
                                if (taker !== undefined) {
                                  setNodes((current) => backInPlace(current, taker.nodeId));
                                  moveToHuddle(taker.whiteboardId, taker.huddle);
                                  return;
                                }
                                // Where the drag last put it: snapped, and under the pointer, which React Flow's own reckoning
                                // isn't. A busy window may not have drawn it there yet, so not where it was last drawn.
                                for (const node of dragged.filter(isZone)) {
                                  const drawnZone = zoneNodeOf(node.id) ?? node;
                                  saveLayout(node.id, droppedLayout(drawnZone, placed.current.get(node.id)));
                                }
                                for (const node of dragged.filter(isItemNode)) itemDropped(node);
                                // Dropped in their own zone's clusters, tiles lay their clusters out by hand (or reorder
                                // them): only the zone's places change, one write for all of a zone's drops, never a
                                // tile's saved place, which it goes back to. Where the drag last put each, as for zones.
                                const inClusters = clusterTileDrops(
                                  shelvedRef.current,
                                  dragged.filter(isSessionTile).map((node) => ({ id: node.id, parentId: node.parentId, position: placed.current.get(node.id) ?? node.position })),
                                  sentOf,
                                );
                                for (const [zoneId, places] of inClusters.places) void placeClusters(zoneId, places);
                                for (const node of dragged.filter(isSessionTile)) {
                                  if (inClusters.back.has(node.id)) {
                                    putBack([node.id]);
                                    continue;
                                  }
                                  // Dropped on a stage board's block, an agent joins it; dragged off the one it was on, it
                                  // leaves. One that stays in its zone's block keeps the place it had, for when it leaves.
                                  const subject = tileSubject(node.id);
                                  const { width, height } = sizeOfNode(node);
                                  const corner = absoluteOf(node);
                                  const drop = subject?.kind === 'agent' ? stageBoardDrops(subject.id, { x: corner.x + width / 2, y: corner.y + height / 2 }, shelvedRef.current, agents) : undefined;
                                  // The block's change and the tile's move undo as one step.
                                  const step = drop === undefined || drop.changes.length === 0 ? undefined : `stage-drop:${node.id}:${Date.now()}`;
                                  for (const change of drop?.changes ?? []) itemActions.update({ id: change.id, data: { ...change.data } }, step);
                                  if (drop?.kept === true && dragFrom.current.has(node.id)) putBack([node.id]);
                                  else tileDropped(node, step);
                                }
                                // A start's tile goes where it was dropped, in a zone or out of one; it has no crew or undo yet.
                                for (const node of dragged.filter(isStartTile)) {
                                  tileMoves.moveTile(node.id, node.data, placeOnBoard(absoluteOf(node), compactSizeOf(node), zoneLayouts()));
                                }
                              }}
                              // Items, connectors, sessions and zones are deleted from the keyboard, sessions and zones behind a
                              // confirmation.
                              deleteKeyCode={zoomedIn ? null : DELETE_KEYS}
                              onBeforeDelete={onBeforeDelete}
                              onEdgesDelete={(deleted) => {
                                for (const edge of deleted.filter(isConnectorEdge)) connectorActions.remove(connectorIdOf(edge));
                                // Of a rail, the edges selected: the direction its Edge rules show.
                                for (const edge of deleted.filter(isFlowEdge)) for (const id of flowEdgeIdsOf(edge as { data?: FlowRailData }).filter((each) => flow.selected.has(each))) flow.actions.remove(id);
                              }}
                              onNodesDelete={(deleted) => {
                                for (const node of deleted.filter(isItemNode)) itemActions.remove(node.data.item.id);
                              }}
                              // A double-click opens a tile; zooming on it too would swallow the event.
                              zoomOnDoubleClick={false}
                              // Two-finger scroll and the wheel pan the board any way; a pinch (the wheel with Ctrl, as
                              // Chromium reports it) or the command key with the wheel zooms about the pointer.
                              panOnScroll
                              panOnScrollMode={PanOnScrollMode.Free}
                              zoomOnScroll={false}
                              zoomOnPinch
                              zoomActivationKeyCode={ZOOM_KEY}
                              // The hand pans the board from anywhere: nothing on it moves or is picked. In select mode a
                              // drag on empty board draws a marquee, and the board pans with Space held, the middle
                              // button or the wheel; Shift adds to the selection, by click or by marquee, and with it held
                              // a marquee starts on anything. Box select is select mode with a zone's body falling
                              // through to the board (app.css), so a drag there draws a marquee too.
                              nodesDraggable={mode !== 'hand'}
                              elementsSelectable={mode !== 'hand'}
                              selectionOnDrag={mode !== 'hand'}
                              panOnDrag={mode === 'hand' ? true : [1]}
                              panActivationKeyCode="Space"
                              multiSelectionKeyCode="Shift"
                              selectionMode={SelectionMode.Full}
                              onNodeContextMenu={onNodeContextMenu}
                              onSelectionContextMenu={onSelectionContextMenu}
                              onPaneContextMenu={onPaneContextMenu}
                              onlyRenderVisibleElements
                              elevateNodesOnSelect={false}
                              minZoom={0.05}
                              // A capture window is framed on its zone, and keeps the user's view as it is.
                              fitView={CAPTURE_FRAME === undefined && fitOnLoad === true}
                              fitViewOptions={{ maxZoom: 1 }}
                              defaultViewport={CAPTURE_FRAME === undefined ? currentBoard.camera : captureViewport(CAPTURE_FRAME)}
                              onInit={() => {
                                if (CAPTURE_FRAME === undefined && fitOnLoad === true) expandedTrace.noteView('fitOnLoad', 'board', FIT_NOTED_MS);
                              }}
                              onMoveStart={(event, viewport) => {
                                boardMoving();
                                movingBoard.started();
                                expandedTrace.moveStarted(event !== null, viewport);
                              }}
                              onMoveEnd={(_event, { x, y, zoom }) => {
                                expandedTrace.moveEnded({ x, y, zoom });
                                movingBoard.ended();
                                boardSettled();
                                if (CAPTURE_FRAME === undefined) currentBoard.saveCamera({ x, y, zoom });
                              }}
                              proOptions={{ hideAttribution: true }}
                            >
                              <BoardBackdrop gap={desk.gap} size={desk.size} />
                              <ConnectorMarkers />
                              <SelectionBox onAsk={askClaude.open} />
                              <SuggestionGhosts />
                              {askClaude.popover}
                              <SnapGuides guides={snapping.guides} />
                              {tool !== undefined && (
                                <ToolOverlay
                                  key={tool}
                                  tool={tool}
                                  from={toolFrom}
                                  placing={placing}
                                  onUse={(from, to) => placeWithTool(tool, from, to)}
                                />
                              )}
                              {quickInsert !== undefined && (
                                <QuickInsert at={quickInsert} onPlace={(shape) => insertShape(shape, quickInsert)} onClose={() => setQuickInsert(undefined)} />
                              )}
                              {addingZone !== undefined && (
                                <CanvasLayer>
                                  <AddZonePopover
                                    key={`${addingZone.layout.x},${addingZone.layout.y}`}
                                    layout={addingZone.layout}
                                    source={addingZone.source}
                                    placement={addZonePlacement(addingZone.layout)}
                                    color={leastUsedColor(zonesOnBoard.map((zone) => zone.color))}
                                    outline={
                                      <div
                                        className="zone-outline"
                                        data-testid="zone-outline"
                                        style={{
                                          transform: `translate(${addingZone.layout.x}px, ${addingZone.layout.y}px)`,
                                          width: addingZone.layout.width,
                                          height: addingZone.layout.height,
                                        }}
                                      />
                                    }
                                    onAdded={zoneAdded}
                                    onCancel={() => setAddingZone(undefined)}
                                  />
                                </CanvasLayer>
                              )}
                            </ReactFlow>
                            {boardLevel.level !== null && (
                              <MoveToBoardContext value={undefined}>
                              <HuddleBoard chatId={boardLevel.level} boardName={currentBoard.board?.name} agents={agents} onLeave={boardLevel.leave} onOpenAgent={openAgent} onError={report} desk={desk} focus={keptFocus(huddleFocus, boardLevel.level)} expandedMember={ExpandedMember} />
                              </MoveToBoardContext>
                            )}
                            {savingPrefab !== undefined && (
                              <SaveAsPrefab
                                agent={savingPrefab}
                                onClose={() => setSavingPrefab(undefined)}
                                onSaved={(start) => {
                                  setSavingPrefab(undefined);
                                  openPrefab(start);
                                }}
                              />
                            )}
                            {prefabLevel !== undefined && (
                              <PrefabBoard
                                key={prefabLevel.replaces ?? prefabLevel.prefab.name}
                                start={prefabLevel}
                                desk={desk}
                                onEdited={prefabSaysEdited}
                                onLeave={leavePrefab}
                                onStart={(prefab, draft) => {
                                  leavePrefab();
                                  // Suggested in its drafter's zone, else the one in view, for the prompt box to show in its Zone.
                                  const drafterZone = agentsRef.current.find((agent) => agent.sessionId === draft.drafterSession)?.zoneId;
                                  const suggested = startableZones().find((zone) => zone.id === drafterZone) ?? zoneInView();
                                  setCrewFlow({ kind: 'prompt', prefab, suggested });
                                }}
                              />
                            )}
                            {currentBoard.board?.kind === 'flow' && (
                              <FlowBoard key={currentBoard.board.id} board={currentBoard.board} desk={desk} world={flowWorld} mode={mode} onMode={pickMode} onOpenBoard={openFlowBoard} onConnect={() => gettingStarted.current?.()} setUps={setUps} asked={flowAsked?.boardId === currentBoard.board.id ? flowAsked : undefined} onAsked={onFlowAsked} />
                            )}
                            {handOffChoice !== undefined && (
                              <HandOffChooser
                                at={handOffChoice.at}
                                payload={NEW_EDGE_LABEL}
                                onArrow={() => setHandOffChoice(undefined)}
                                onHandOff={() => handOff(handOffChoice)}
                              />
                            )}
                          </RepresentationProvider>
                          </HandingOffContext>
                          </TakenJobsContext>
                          </HandoffsContext>
                          </FlowEdgeActionsContext>
                          </ConnectorActionsContext>
                          </SeveralSelectedContext>
                          </LiveRotationsContext>
                          </SuggestionActionsContext>
                          </QueueBoardContext>
                          </CardReadsProvider>
                        </ItemActionsContext>
                      </RenameRequestContext>
                      </ShellFoldersContext>
                      </ShelvesContext>
                      </AgentNoteLookContext>
                      </ConnectionCountsContext>
                      </TileMenuBoardContext>
                      </BoardWindowsContext>
                      </HuddleViewsContext>
                      </ClickOpensContext>
                      </TileActionsContext>
                      </ZoneBindingContext>
              </ZoneLanesContext>
            </ZoneResizeContext>
          </SaveZoneLayoutContext>
        </DropTargetContext>
        </MoveToBoardContext>
      )}
      {/* A capture window draws the canvas alone (capture-mode.ts): no chrome, panel, dialog or session window over the zone. */}
      {CAPTURE_FRAME === undefined && (
        <>
          <AgentNoteMeasurer nodes={nodes} look={agentNoteLook} />
          {cheatSheet.sheet}
          <BoardChrome
            board={currentBoard.board}
            boardAsked={boardAsked}
            pickAsked={pickAsked}
            boards={currentBoard.boards}
            allZones={zones}
            needs={needsYouHere}
            onOpenBoard={(picked, options) => {
              windowKeptOn.current = options?.keepWindow === true ? picked.id : undefined;
              void currentBoard.open(picked.id);
            }}
            onStartCrew={setCrewOnBoard}
            onKeyboardHelp={cheatSheet.open}
            gettingStarted={gettingStarted}
            onGettingStartedEnd={() => setSetUps((count) => count + 1)}
            loaded={loaded}
            zoomedIn={zoomedIn}
            empty={loaded && nodesOnBoard.length === 0 && newAgent === undefined && addingZone === undefined}
            loadedEmpty={loadedEmpty}
            zones={zonesOnBoard}
            agents={agents}
            masterOpen={masterPanel.open}
            onMaster={masterPanel.toggle}
            onSettings={openSettings}
            shells={shells}
            onOpenShell={openShell}
            onAddZone={openAddZone}
            onArrangeBoard={arrangeBoard}
            onCrewLibrary={() => boardCommands.startCrew(null, null)}
            onJump={(zone) => void boardCommands.showZone(zone.id)}
            currentZone={currentZone}
            onOpenAgent={openAgentAsSet}
            onError={report}
            minimap={minimap}
            grid={grid}
            onGrid={toggleGrid}
            mode={mode}
            onMode={pickMode}
            tool={tool}
            onTool={(next, byKeys) => armTool(next, byKeys === true ? fromKeys(next) : undefined)}
            ghostSize={{ width: AGENT_TILE_SIZE.width * getZoom(), height: AGENT_TILE_SIZE.height * getZoom() }}
            placing={placing}
            onDropTool={dropTool}
            onSticky={() => createItem('sticky', boardCentre())}
            onSteps={() => createItem('steps', boardCentre())}
            onQueue={() => createRowItem('queue', boardCentre())}
            onTodo={() => createRowItem('todo', boardCentre())}
            onSimulator={() => void addSimulator(boardCentre())}
            onRunInShell={startLooseShell}
            onCloseWindow={closeWindow}
          />
          {loaded && masterPanel.open && (
            <MasterPanel
              agents={agents}
              zones={zones}
              items={boardItems}
              focusRequest={masterPanel.focusRequest}
              onClose={masterPanel.close}
              onShowAgent={(sessionId) => boardCommands.showTile({ kind: 'agent', id: sessionId })}
              onShowZone={(zoneId) => boardCommands.showZone(zoneId)}
              onOpenAgent={openAgentAsSet}
              onOpenPlan={(agent) => tileActions.openPlan(agent)}
              onOpenLink={(url) => void window.agentBoard.trackers.openLink(url).catch(report('open the link'))}
            />
          )}
          <HandOnHost queues={queues} board={queueBoard} onError={(message) => setNotice({ message })} />
          <WhiteboardFullHost boardName={currentBoard.board?.name} boardId={boardId} agents={queueBoard.agents} onOpenAgent={queueBoard.openAgent} />
          <DrainSheetHost queues={queues} zones={zones} onSave={(id, drain) => itemActions.update({ id, data: { drain: { ...drain } } })} />
          {/* Only while both its agents are on the board: one deleted takes the edge, which may not have been heard yet. */}
          {shownFlowEdge !== undefined && shownEnds?.from !== undefined && shownEnds.to !== undefined && (
            <EdgeRules
              key={shownFlowEdge.id}
              edge={shownFlowEdge}
              fromName={shownEnds.from.name}
              toName={shownEnds.to.name}
              madeByName={agents.find((agent) => agent.sessionId === shownFlowEdge.madeBy)?.name}
              fromRevision={shownEnds.from.lastMessage}
              drawn={flow.drawn === shownFlowEdge.id}
              live={flow.live.has(shownFlowEdge.id)}
              directions={shownDirections}
              actions={flow.actions}
              onDelete={() => flow.actions.remove(shownFlowEdge.id)}
              onClose={() => setSelectedFlowEdges(new Set())}
            />
          )}
          {/* Over the board, or in the session window shown over it, whose title bar it would otherwise cover. */}
          {loaded && shownWindow(windows) === undefined && restartBanner}
          {newAgent !== undefined && (
            <NewAgentDialog
              key={newAgent.id}
              zone={newAgent.zone}
              boardStart={boardStartPath(currentBoard.board)}
              agents={agents}
              issue={newAgent.issue}
              issueZoneId={newAgent.issueZoneId}
              name={newAgent.name}
              position={newAgent.position}
              onStarted={(sessionId, fromIssue) => {
                const zone = newAgent.zone;
                // Started from an issue picked for it: its card goes in first, so the tile's slot is clear of it (R1).
                if (newAgent.card !== undefined && zone !== undefined) placeIssueCard(zone, newAgent.card);
                // Started from an issue another way (the dialog's own picker): its card goes in once its agent is.
                else if (fromIssue && zone !== undefined && newAgent.issue === undefined) issueCardsDue.current.set(sessionId, zone);
                changeNewAgent(closeBox(newAgent.id));
              }}
              onCancel={() => setNewAgent(undefined)}
              onCrew={(prefab) => {
                setCrewFlow({ kind: 'prompt', prefab, zone: newAgent.zone, suggested: newAgent.position && zoneNearest(newAgent.position), fromSheet: { position: newAgent.position } });
                setNewAgent(undefined);
              }}
              onCrewLibrary={() => {
                setCrewFlow({ kind: 'library', zone: newAgent.zone, suggested: newAgent.position && zoneNearest(newAgent.position), fromSheet: { position: newAgent.position } });
                setNewAgent(undefined);
              }}
              onZoneChanged={(zone) => {
                changeNewAgent(zoneChanged(newAgent.id, zone));
                takeZone(zone);
              }}
            />
          )}
          {issueZone !== undefined && (
            <IssueCardDialog
              key={issueZone.id}
              zone={issueZone}
              whyNoStart={issueZone.clone === null ? undefined : whyNoAgents(issueZone)}
              onAddCard={(issue) => {
                placeIssueCard(issueZone, issue);
                setIssueZone(undefined);
              }}
              onStartAgent={(issue) => {
                startFromZoneIssue(issueZone, issue);
                setIssueZone(undefined);
              }}
              onCancel={() => setIssueZone(undefined)}
            />
          )}
          {defaultRepoZone !== undefined && (
            <DefaultRepoDialog
              key={defaultRepoZone.id}
              zone={defaultRepoZone}
              onSaved={(zone) => {
                takeZone(zone);
                setDefaultRepoZone(undefined);
              }}
              onCancel={() => setDefaultRepoZone(undefined)}
            />
          )}
          {trackerZone !== undefined && (
            <ZoneTrackerDialog
              key={trackerZone.id}
              zone={trackerZone}
              onSaved={zoneSaved}
              onCancel={() => setTrackerZone(undefined)}
            />
          )}
          {linking !== undefined && (
            <LinkIssueDialog
              key={linking.agent.sessionId}
              agent={linking.agent}
              zone={linking.zone}
              onLinked={(agent) => {
                agentHeard(agent);
                setLinking(undefined);
              }}
              onCancel={() => setLinking(undefined)}
            />
          )}
          {roleTemplatesZone !== undefined && (
            <RoleTemplatesDialog key={roleTemplatesZone.id} zone={roleTemplatesZone} onClose={() => setRoleTemplatesZone(undefined)} />
          )}
          {crewFlow !== undefined && (
            <CrewFlow
              key={`${crewFlow.kind}:${crewFlow.kind === 'prompt' ? crewFlow.prefab.name : ''}:${crewFlow.zone?.id ?? ''}:${crewFlow.suggested?.id ?? ''}`}
              start={crewFlow}
              zones={zonesOnBoard.filter((zone) => zone.clone === null)}
              queues={queues}
              agents={agentsRef.current.filter((agent) => agent.endedAt === null).map(({ sessionId, name, zoneId }) => ({ sessionId, name, zoneId }))}
              onStarted={(sessionId) => {
                setCrewFlow(undefined);
                setCrewStarted(sessionId);
              }}
              onClose={() => {
                // Back to the sheet it was picked in.
                if (crewFlow.fromSheet !== undefined) setNewAgent({ zone: crewFlow.zone, position: crewFlow.fromSheet.position });
                setCrewFlow(undefined);
              }}
              onAddZone={() => {
                setCrewFlow(undefined);
                openAddZone();
              }}
              onEdit={(start) => {
                setCrewFlow(undefined);
                openPrefab(start);
              }}
            />
          )}
          {gateCommandZone !== undefined && (
            <GateCommandDialog
              key={gateCommandZone.id}
              zone={gateCommandZone}
              onSaved={(saved) => {
                setGateCommandZone(undefined);
                takeZone(saved);
              }}
              onCancel={() => setGateCommandZone(undefined)}
            />
          )}
          {clockEditing !== undefined && (
            <ClockDialog
              key={'clockId' in clockEditing ? clockEditing.clockId : clockEditing.agent.sessionId}
              editing={clockEditing}
              status={'clockId' in clockEditing ? clockStatuses.get(clockEditing.clockId) : undefined}
              agents={agents}
              onUpdate={(id, data) => itemActions.update({ id, data: { ...data } })}
              onDelete={(id) => itemActions.remove(id)}
              onClose={() => setClockEditing(undefined)}
            />
          )}
          <TileActionsContext value={tileActions}>
            <ClickOpensContext value={clickOpens}>
              <TileMenuBoardContext value={tileBoard}>
                <MoveToBoardContext value={moveToBoard}>{menu}</MoveToBoardContext>
              </TileMenuBoardContext>
            </ClickOpensContext>
          </TileActionsContext>
          {moveToBoardNow.dialog}
          {pendingDelete !== undefined && (
            <Dialog
              role="alertdialog"
              title={pendingDelete.title}
              onClose={settleDelete}
              footer={
                <>
                  <Button variant="ghost" onClick={settleDelete}>
                    Cancel
                  </Button>
                  {pendingDelete.keepLabel !== undefined && (
                    <Button
                      variant="secondary"
                      disabled={cloneTicked}
                      title={cloneTicked ? 'A clone can only be deleted with the worktrees it holds' : undefined}
                      onClick={() => {
                        const deleteClone = cloneTicked;
                        settleDelete();
                        pendingDelete.run(true, deleteClone, dropTicked);
                      }}
                    >
                      {pendingDelete.keepLabel}
                    </Button>
                  )}
                  <Button
                    variant="danger"
                    onClick={() => {
                      const deleteClone = cloneTicked;
                      settleDelete();
                      pendingDelete.run(false, deleteClone, dropTicked);
                    }}
                  >
                    {pendingDelete.confirm}
                  </Button>
                </>
              }
            >
              {pendingDelete.lines.map((line, index) => (
                // Lines may repeat (two shells of one name), and the list is fixed for the dialog.
                <p key={index}>{line}</p>
              ))}
              {pendingDelete.whiteboards !== undefined && pendingDelete.whiteboards.length > 0 && <LeftBehindChoice list={pendingDelete.whiteboards} drop={dropTicked} onDrop={setDropTicked} />}
              {pendingDelete.cloneLabel !== undefined && (
                <Checkbox label={pendingDelete.cloneLabel} checked={cloneTicked} onChange={(event) => setCloneTicked(event.target.checked)} />
              )}
            </Dialog>
          )}
          {resumingExternal !== undefined && (
            <ResumeExternalDialog
              key={resumingExternal.session.id}
              session={resumingExternal.session}
              position={resumingExternal.position}
              onResumed={(agent) => {
                const nodeId = tileNodeId('external', resumingExternal.session.id);
                externalGone(resumingExternal.session.id);
                collapse(nodeId, 'externalResumed');
                agentHeard(agent);
                setResumingExternal(undefined);
              }}
              onClose={() => setResumingExternal(undefined)}
            />
          )}
          {confirmingStart !== undefined && (
            <Dialog
              role="alertdialog"
              aria-label="Codex config in this repo"
              title="This repo has its own Codex config"
              onClose={() => setConfirmingStart(undefined)}
              footer={
                <>
                  <Button variant="ghost" onClick={() => setConfirmingStart(undefined)}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    onClick={() => {
                      setConfirmingStart(undefined);
                      window.agentBoard.agents.retryStart(confirmingStart.sessionId, true).catch(report('start the agent'));
                    }}
                  >
                    Start anyway
                  </Button>
                </>
              }
            >
              <p>{confirmingStart.error}</p>
            </Dialog>
          )}
          {restartingWith !== undefined && (
            <RestartWithDialog
              agent={restartingWith}
              onClose={() => setRestartingWith(undefined)}
              onRestart={(launchSettings, keepEnv) => restartWith(restartingWith.sessionId, launchSettings, keepEnv)}
            />
          )}
          {pendingRestart !== undefined && (
            <Dialog
              role="alertdialog"
              title="Wake it?"
              onClose={() => setPendingRestart(undefined)}
              footer={
                <>
                  <Button variant="ghost" onClick={() => setPendingRestart(undefined)}>
                    Cancel
                  </Button>
                  <Button variant="danger" onClick={() => restartAgent(pendingRestart.sessionId, true)}>
                    Wake anyway
                  </Button>
                </>
              }
            >
              <p>{pendingRestart.message}</p>
            </Dialog>
          )}
          <TileActionsContext value={tileActions}>
            <TileMenuBoardContext value={tileBoard}>
              <MoveToBoardContext value={moveToBoard}>
                <SessionWindowsLayer
                  agents={agents}
                  shells={shells}
                  loaded={loaded}
                  notice={loaded ? restartBanner : null}
                  sessions={navSessions}
                  zones={zones}
                  opensMaximised={clickOpens === 'maximised'}
                />
                {popUpAgent && (
                  <AgentPopup
                    key={`${popUpAgent.sessionId} ${poppedUp?.opening}`}
                    agent={popUpAgent}
                    helpers={popUpHelpersHeld}
                    popped={[...poppedOutSessions(windows)]}
                    on={poppedUp?.on}
                    reached={poppedUp?.reached}
                    nodeId={tileNodeId('agent', popUpAgent.sessionId)}
                    onClose={closePopUp}
                    board={popUpBoard}
                    boardHidden={zoomedIn}
                  />
                )}
              </MoveToBoardContext>
            </TileMenuBoardContext>
          </TileActionsContext>
        </>
      )}
    </div>
    </FlowLinksContext>
  );
}

/** The zone tint fewest of `used` have, the first of equals: the daemon's default for a new zone. */
function leastUsedColor(used: string[]): string {
  const uses = (color: string) => used.filter((each) => each === color).length;
  return ZONE_COLORS.reduce((best, color) => (uses(color) < uses(best) ? color : best));
}


/** How long the view must be still before where it is gets saved. */

