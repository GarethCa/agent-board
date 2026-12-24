// A flow board's flows and the items waiting at Your approval, read from the daemon and kept current by its intake events.
import { useEffect, useState } from 'react';
import type { IntakeFlow, IntakeItemSummary, IntakeLoose, IntakeUpdatedEvent } from '@agent-board/daemon/protocol';
import { ipcErrorMessage } from '../../../shared/errors';

/** A flow saved, paused, moved or deleted (`flow` null): an `intake.updated` that tells a flow, not its live state. */
export type FlowChange = Extract<IntakeUpdatedEvent, { flow: IntakeFlow | null }>;

/** Each flow's items held for the user's approval, newest first, by flow id. */
export type HeldItems = ReadonlyMap<string, readonly IntakeItemSummary[]>;

/** The board's flows after a flow is saved, paused, moved or deleted: in place, added last, or taken away. */
export function withFlowChange(flows: readonly IntakeFlow[], boardId: string, change: Pick<FlowChange, 'flowId' | 'flow'>): readonly IntakeFlow[] {
  const at = flows.findIndex((flow) => flow.id === change.flowId);
  const on = change.flow !== null && change.flow.boardId === boardId;
  if (at === -1) return on ? [...flows, change.flow!] : flows;
  return on ? flows.map((flow, index) => (index === at ? change.flow! : flow)) : flows.filter((_, index) => index !== at);
}

/**
 * The held items after one item's change: added while it is held, gone once it moves on. Only for the flows `held`
 * keeps a list for, the board's: an item from a flow on another board leaves it as it is.
 */
export function withItemChange(held: HeldItems, item: IntakeItemSummary): HeldItems {
  const list = held.get(item.flowId);
  if (list === undefined) return held;
  const rest = list.filter((each) => each.id !== item.id);
  if (item.status !== 'held' && rest.length === list.length) return held;
  const next = new Map(held);
  next.set(item.flowId, item.status === 'held' ? [item, ...rest] : rest);
  return next;
}

/** A flow board's flows and their held items, as read. */
export interface BoardRead {
  flows: readonly IntakeFlow[];
  /** A list for each of `flows`, and for no other flow. */
  held: HeldItems;
}

/** One of the daemon's intake events: a flow saved, paused, moved or deleted, or an item's change. */
export type IntakeEvent = { change: Pick<FlowChange, 'flowId' | 'flow'> } | { item: IntakeItemSummary };

/** The board's flows and held items after `event`: a flow that leaves the board takes its held items with it. */
export function withIntakeEvent(read: BoardRead, boardId: string, event: IntakeEvent): BoardRead {
  if ('item' in event) {
    const held = withItemChange(read.held, event.item);
    return held === read.held ? read : { ...read, held };
  }
  const flows = withFlowChange(read.flows, boardId, event.change);
  if (flows === read.flows) return read;
  return { flows, held: new Map(flows.map((flow) => [flow.id, read.held.get(flow.id) ?? []])) };
}

/** The most held items read for a flow: the daemon's own cap on a list. */
export const HELD_LIMIT = 200;

/** How many items wait at Your approval; `more` when a flow held more than were read, so the count is a floor. */
export interface HeldTally {
  count: number;
  more: boolean;
}

export const heldTally = (held: HeldItems): HeldTally => {
  const lists = [...held.values()];
  return { count: lists.reduce((sum, list) => sum + list.length, 0), more: lists.some((list) => list.length >= HELD_LIMIT) };
};

/** A count of held items as the board shows it: `200+` when there may be more. */
export const heldNumber = ({ count, more }: HeldTally): string => `${count}${more ? '+' : ''}`;

/** How many items wait at Your approval, in words; empty for none. */
export const heldLine = (tally: HeldTally): string => (tally.count === 0 ? '' : `${heldNumber(tally)} at Your approval`);

/** What a flow board says needs you, in words: how many items wait at Your approval, or that nothing does. */
export const needsOkLine = (tally: HeldTally): string => (tally.count === 0 ? 'Nothing needs you' : `${heldNumber(tally)} ${tally.count === 1 ? 'needs' : 'need'} your approval`);

/** A flow board's flows, and the items each holds for the user's approval. */
async function loadBoard(boardId: string): Promise<BoardRead> {
  const { flows } = await window.agentBoard.intake.list(boardId);
  const lists = await Promise.all(flows.map((flow) => window.agentBoard.intake.items(flow.id, 'held', HELD_LIMIT)));
  return { flows, held: new Map(flows.map((flow, index) => [flow.id, lists[index]!.items])) };
}

export interface FlowBoardData {
  /** Null until first read. */
  flows: readonly IntakeFlow[] | null;
  held: HeldItems;
  /** Why the flows could not be read, if they could not. */
  problem: string | null;
}

export interface FlowBoardPorts {
  read(boardId: string): Promise<BoardRead>;
  show(data: FlowBoardData): void;
}

/**
 * The flows on `boardId` and their held items: read, kept current by the daemon's intake events, and read again when the
 * daemon is reached again. Events that come while a read is out are kept too, and applied to what it reads in the order
 * they came.
 */
export class FlowBoardReader {
  private data: FlowBoardData = { flows: null, held: new Map(), problem: null };
  /** The events that came while a read is out; null when none is. */
  private early: IntakeEvent[] | null = null;
  private again = false;
  private stopped = false;

  private readonly boardId: string;
  private readonly ports: FlowBoardPorts;

  constructor(boardId: string, ports: FlowBoardPorts) {
    this.boardId = boardId;
    this.ports = ports;
  }

  /** Reads the board, once more after the read that is out if there is one. What is shown stays until then. */
  read(): void {
    if (this.early !== null) {
      this.again = true;
      return;
    }
    this.early = [];
    this.again = false;
    this.ports.read(this.boardId).then(
      (read) => this.done({ ...this.early!.reduce((each, event) => withIntakeEvent(each, this.boardId, event), read), problem: null }),
      // A board read before keeps what it shows.
      (error: unknown) => this.done(this.data.flows === null ? { flows: [], held: new Map(), problem: error instanceof Error ? error.message : String(error) } : this.data),
    );
  }

  private done(data: FlowBoardData): void {
    this.early = null;
    if (this.stopped) return;
    this.set(data);
    if (this.again) this.read();
  }

  hear(event: IntakeEvent): void {
    this.early?.push(event);
    const { flows, held } = this.data;
    if (flows !== null) this.set({ ...this.data, ...withIntakeEvent({ flows, held }, this.boardId, event) });
  }

  stop(): void {
    this.stopped = true;
  }

  private set(data: FlowBoardData): void {
    this.data = data;
    this.ports.show(data);
  }
}

/** Flow board `boardId`'s flows and held items, for as long as it is shown. */
export function useFlowBoard(boardId: string): FlowBoardData {
  const [data, setData] = useState<FlowBoardData>({ flows: null, held: new Map(), problem: null });
  useEffect(() => {
    const reader = new FlowBoardReader(boardId, { read: loadBoard, show: setData });
    setData({ flows: null, held: new Map(), problem: null });
    const offFlows = window.agentBoard.intake.onChanged((change) => {
      // A flow's live state is told apart; this list keeps only the flows.
      if (change.live === undefined) reader.hear({ change });
    });
    const offItems = window.agentBoard.intake.onItem(({ item }) => reader.hear({ item }));
    const offReset = window.agentBoard.intake.onReset(() => reader.read());
    reader.read();
    return () => {
      reader.stop();
      offFlows();
      offItems();
      offReset();
    };
  }, [boardId]);
  return data;
}

export interface LooseStepsData {
  /** Null until read: not the same as none, as a change saves them whole. */
  loose: Pick<IntakeLoose, 'graph' | 'places'> | null;
  /** Why they could not be read, if they could not. */
  looseProblem: string | null;
}
const UNREAD: LooseStepsData = { loose: null, looseProblem: null };

/**
 * Flow board `boardId`'s loose steps, read once and then kept current by the daemon's events: each tells them whole, so
 * one that comes while the read is out wins over the read.
 */
export function useLooseSteps(boardId: string): LooseStepsData {
  const [data, setData] = useState(UNREAD);
  useEffect(() => {
    let live = true;
    let heard = false;
    setData(UNREAD);
    const off = window.agentBoard.intake.onLoose((event) => {
      if (event.loose.boardId !== boardId) return;
      heard = true;
      setData({ loose: event.loose, looseProblem: null });
    });
    window.agentBoard.intake.loose(boardId).then(
      (read) => live && !heard && setData({ loose: read, looseProblem: null }),
      (error: unknown) => live && !heard && setData({ loose: null, looseProblem: ipcErrorMessage(error) }),
    );
    return () => {
      live = false;
      off();
    };
  }, [boardId]);
  return data;
}

/** How long a burst of intake events waits before what is counted from them is read again. */
export const RECOUNT_MS = 400;

/** What the board menu and the Boards home say of a flow board: its flows, and what waits at its Your OK. */
export interface FlowBoardSummary {
  flows: readonly IntakeFlow[];
  held: HeldTally;
}

/** Each of `boardIds`, flow boards, summed up by board id: read again a moment after any change, the latest read winning. */
export function useFlowBoardSummaries(boardIds: readonly string[]): ReadonlyMap<string, FlowBoardSummary> {
  const [summaries, setSummaries] = useState<ReadonlyMap<string, FlowBoardSummary>>(new Map());
  const key = boardIds.join(' ');
  useEffect(() => {
    if (key === '') {
      setSummaries(new Map());
      return undefined;
    }
    const ids = key.split(' ');
    let live = true;
    let asked = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      // A slow read that comes back after a later one is dropped: only the last asked is shown.
      const ask = ++asked;
      Promise.all(ids.map((id) => loadBoard(id).then((board) => [id, { flows: board.flows, held: heldTally(board.held) }] as const))).then(
        (pairs) => live && ask === asked && setSummaries(new Map(pairs)),
        () => undefined,
      );
    };
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(read, RECOUNT_MS);
    };
    const offFlows = window.agentBoard.intake.onChanged((change) => {
      if (change.live === undefined) soon();
    });
    const offItems = window.agentBoard.intake.onItem(soon);
    const offReset = window.agentBoard.intake.onReset(soon);
    read();
    return () => {
      live = false;
      clearTimeout(timer);
      offFlows();
      offItems();
      offReset();
    };
  }, [key]);
  return summaries;
}
