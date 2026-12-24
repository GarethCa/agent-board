// What a flow board shows live, read from the daemon once and then kept by the changes it tells: each line's count for
// the last hour, where every item is, the stuck steps, and which items just went along which lines. The rules are pure
// or behind ports, so they are unit-tested; FlowBoard draws them.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { IntakeFlowLive, IntakeGraph, IntakeItemSummary, IntakeLiveChange, IntakeLiveItem, IntakeLiveLine, IntakeUpdatedEvent } from '@agent-board/daemon/protocol';
import { motionDuration } from '../theme';

const sameLine = (a: IntakeLiveLine, b: IntakeLiveLine) => a.from === b.from && a.answer === b.answer;

/** `before` with each of `changed` in place of the one it is the `same` as, and the rest added at the end. */
function merged<T>(before: readonly T[], changed: readonly T[] | undefined, same: (a: T, b: T) => boolean): T[] {
  if (changed === undefined) return [...before];
  const kept = before.map((each) => changed.find((next) => same(each, next)) ?? each);
  return [...kept, ...changed.filter((next) => !before.some((each) => same(each, next)))];
}

/** A flow's live state after `change`, which names only what changed. */
export function withLiveChange(before: IntakeFlowLive, change: IntakeLiveChange): IntakeFlowLive {
  const gone = new Set(change.itemsGone);
  const unstuck = new Set(change.unstuck);
  return {
    flowId: before.flowId,
    lines: merged(before.lines, change.lines, sameLine),
    items: merged(before.items, change.items, (a, b) => a.itemId === b.itemId).filter((item) => !gone.has(item.itemId)),
    heldCount: change.heldCount ?? before.heldCount,
    stuck: merged(before.stuck, change.stuck, (a, b) => a.nodeId === b.nodeId).filter((step) => !unstuck.has(step.nodeId)),
  };
}

/** Whether `line` is still in `graph`: a save's live change names no line it took away. */
function inGraph(graph: IntakeGraph, line: IntakeLiveLine): boolean {
  if (graph.sources.some((source) => source.id === line.from)) return true;
  const node = graph.nodes.find((each) => each.id === line.from);
  if (node === undefined || node.kind === 'outcome') return false;
  return node.kind === 'limit' ? line.answer === null : line.answer !== null && Object.hasOwn(node.next, line.answer);
}

/** Whether nothing should move: the user asked for less motion, or the window is hidden. */
export const noMotion = (): boolean => document.hidden || motionDuration(1) === 0;

/** An item's way along the lines of its flow, just gone: one leg a line, in order. */
export interface Travel {
  itemId: string;
  title: string;
  legs: IntakeLiveLine[];
}

/** The most items shown going along a flow's lines after one change: a burst past it only shows in the counts. */
const MOST_TRAVELS = 8;

/**
 * Which items went along which lines between two states of a flow. The lines taken are those whose count rose, each rise
 * by one item: every item that moved is walked along them, from the step it was at (a source, for one just come in) to
 * the step it is at now, or as far as they go for one that ended. `heard` are the items told of since `before`: one that
 * came and went in between is in neither state. A held item now gone was dropped or marked
 * done, or let on and ended at once: it is walked last, along what no other item took.
 */
export function travels(before: IntakeFlowLive, after: IntakeFlowLive, heard: readonly { id: string; title: string }[]): Travel[] {
  const rises = after.lines
    .map((line) => ({ line, left: line.lastHour - (before.lines.find((each) => sameLine(each, line))?.lastHour ?? 0) }))
    .filter((rise) => rise.left > 0);
  if (rises.length === 0) return [];
  const steps = new Set(after.lines.map((line) => line.to));
  const sources = after.lines.filter((line) => !steps.has(line.from)).map((line) => line.from);

  /** The way from `at` to `to` along lines still untaken; to where they stop when `to` is null. */
  const way = (at: string, to: string | null, been: readonly string[] = []): typeof rises | null => {
    if (at === to) return [];
    let longest: typeof rises | null = null;
    for (const rise of rises) {
      if (rise.line.from !== at || rise.left <= 0 || been.includes(rise.line.to)) continue;
      const rest = way(rise.line.to, to, [...been, at]);
      if (rest !== null && (longest === null || rest.length + 1 > longest.length)) longest = [rise, ...rest];
    }
    return longest ?? (to === null ? [] : null);
  };

  const was = new Map(before.items.map((item) => [item.itemId, item]));
  const is = new Map(after.items.map((item) => [item.itemId, item]));
  const moved = (item: IntakeLiveItem, now: IntakeLiveItem | undefined) => now?.nodeId !== item.nodeId || now?.place !== item.place;
  const heldThenGone = (item: IntakeLiveItem) => item.place === 'held' && !is.has(item.itemId);
  const movers = [
    ...before.items.filter((item) => moved(item, is.get(item.itemId)) && !heldThenGone(item)).map((item) => ({ id: item.itemId, title: item.title })),
    ...after.items.filter((item) => !was.has(item.itemId)).map((item) => ({ id: item.itemId, title: item.title })),
    ...heard.filter((item) => !was.has(item.id) && !is.has(item.id)),
    ...before.items.filter(heldThenGone).map((item) => ({ id: item.itemId, title: item.title })),
  ];
  const gone: Travel[] = [];
  for (const { id, title } of movers) {
    const from = was.get(id)?.nodeId ?? null;
    // One held or waiting its turn is at no step the state names: it goes on from wherever a line was taken.
    const starts = from !== null ? [from] : [...sources, ...rises.map((rise) => rise.line.from)];
    const to = is.get(id)?.nodeId ?? null;
    const taken = starts.map((start) => way(start, to)).find((each) => each !== null && each.length > 0);
    if (taken === undefined || taken === null) continue;
    for (const rise of taken) rise.left -= 1;
    gone.push({ itemId: id, title, legs: taken.map((rise) => rise.line) });
  }
  return gone.slice(0, MOST_TRAVELS);
}

/** A travel on the board now, by an id of its own: an item may make several. */
export interface ShownTravel extends Travel {
  id: number;
  flowId: string;
}

export interface LiveBoard {
  /** Each flow's live state, by flow id. */
  flows: ReadonlyMap<string, IntakeFlowLive>;
  /** The items on their way along lines now, until they arrive. */
  travels: readonly ShownTravel[];
}

export const NOTHING_LIVE: LiveBoard = { flows: new Map(), travels: [] };

export interface FlowLivePorts {
  read(boardId: string): Promise<{ flows: IntakeFlowLive[] }>;
  show(board: LiveBoard): void;
  /** Whether nothing should move now: items are then only shown where they are. */
  still(): boolean;
}

/** Board `boardId`'s flows live: read, then kept by each change heard, and read again when the daemon is reached again. */
export class FlowLive {
  private board = NOTHING_LIVE;
  private reading = false;
  private again = false;
  private stopped = false;
  private lastTravel = 0;
  /** The items told of since their flow's last change, by flow id. */
  private heard = new Map<string, Map<string, string>>();

  private readonly boardId: string;
  private readonly ports: FlowLivePorts;

  constructor(boardId: string, ports: FlowLivePorts) {
    this.boardId = boardId;
    this.ports = ports;
  }

  /**
   * Reads every flow on the board. A change that comes while a read is out may be older or newer than what it reads, so
   * the board is then read once more.
   */
  read(): void {
    if (this.reading) {
      this.again = true;
      return;
    }
    this.reading = true;
    this.again = false;
    this.ports.read(this.boardId).then(
      ({ flows }) => this.done(new Map(flows.map((flow) => [flow.flowId, flow]))),
      // A board that can't be read says so where its flows are listed: this only leaves it without its live state.
      () => this.done(null),
    );
  }

  private done(flows: LiveBoard['flows'] | null): void {
    this.reading = false;
    if (this.stopped) return;
    if (flows !== null) this.set({ flows });
    if (this.again) this.read();
  }

  changed(event: IntakeUpdatedEvent): void {
    const { flowId } = event;
    const flow = this.board.flows.get(flowId);
    if (event.live === undefined) {
      const on = event.flow?.boardId === this.boardId ? event.flow : null;
      if (on !== null && flow === undefined) this.read();
      if (on !== null && flow !== undefined) this.saved(flow, on.graph);
      if (on === null && flow !== undefined) this.set({ flows: new Map([...this.board.flows].filter(([id]) => id !== flowId)) });
      return;
    }
    if (this.reading) this.again = true;
    if (flow === undefined) return;
    const after = withLiveChange(flow, event.live);
    const heard = [...(this.heard.get(flowId) ?? [])].map(([id, title]) => ({ id, title }));
    this.heard.delete(flowId);
    const gone = travels(flow, after, heard).map((travel): ShownTravel => ({ ...travel, flowId, id: ++this.lastTravel }));
    this.set({ flows: new Map(this.board.flows).set(flowId, after), travels: this.ports.still() ? this.board.travels : [...this.board.travels, ...gone] });
  }

  /** `flow` was saved as `graph`: the lines it no longer has go. A read that is out may still hold them. */
  private saved(flow: IntakeFlowLive, graph: IntakeGraph): void {
    if (this.reading) this.again = true;
    const lines = flow.lines.filter((line) => inGraph(graph, line));
    if (lines.length < flow.lines.length) this.set({ flows: new Map(this.board.flows).set(flow.flowId, { ...flow, lines }) });
  }

  /** An item came, started or ended: kept by name until its flow's next change, which may no longer hold it. */
  item(item: Pick<IntakeItemSummary, 'id' | 'flowId' | 'title'>): void {
    if (!this.board.flows.has(item.flowId)) return;
    this.heard.set(item.flowId, (this.heard.get(item.flowId) ?? new Map<string, string>()).set(item.id, item.title));
  }

  /** Travel `id` came to the end of its way. */
  arrived(id: number): void {
    this.set({ travels: this.board.travels.filter((travel) => travel.id !== id) });
  }

  stop(): void {
    this.stopped = true;
  }

  private set(next: Partial<LiveBoard>): void {
    this.board = { ...this.board, ...next };
    this.ports.show(this.board);
  }
}

export interface FlowLiveData {
  board: LiveBoard;
  /** Called as a travel's chip comes to the end of its way. */
  arrived(id: number): void;
}

/** Flow board `boardId` live, for as long as it is shown. */
export function useFlowLive(boardId: string): FlowLiveData {
  const [board, setBoard] = useState(NOTHING_LIVE);
  const shown = useRef<FlowLive | null>(null);
  useEffect(() => {
    const live = new FlowLive(boardId, { read: (id) => window.agentBoard.intake.live(id), show: setBoard, still: noMotion });
    shown.current = live;
    setBoard(NOTHING_LIVE);
    const offFlows = window.agentBoard.intake.onChanged((event) => live.changed(event));
    const offItems = window.agentBoard.intake.onItem(({ item }) => live.item(item));
    const offReset = window.agentBoard.intake.onReset(() => live.read());
    live.read();
    return () => {
      live.stop();
      offFlows();
      offItems();
      offReset();
    };
  }, [boardId]);
  const arrived = useCallback((id: number) => shown.current?.arrived(id), []);
  return useMemo(() => ({ board, arrived }), [board, arrived]);
}
