// The simulators put on the board from a huddle's pop-up, as that huddle's tab, chip and drops see them: read from the
// board's items by whichever window asks, a popped-out one too, and kept current while one is drawn.
import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import type { BoardItem } from '@agent-board/daemon/protocol';
import type { ItemChange } from '../../../../preload/api';
import { simulatorItemData } from './simulator-tile';

/** A simulator's tile that came from a huddle's pop-up. */
export interface SimulatorOnBoard {
  itemId: string;
  udid: string;
  deviceName: string;
  /** The huddle's chat it came from, by its session id. */
  huddle: string;
}

const NONE: readonly SimulatorOnBoard[] = [];

/** `item` as a simulator put on the board from a huddle; undefined for any other item. */
function fromHuddle(item: Pick<BoardItem, 'id' | 'kind' | 'data'>): SimulatorOnBoard | undefined {
  if (item.kind !== 'simulator') return undefined;
  const { udid, deviceName, huddle } = simulatorItemData(item.data);
  return huddle == null || udid === '' ? undefined : { itemId: item.id, udid, deviceName, huddle: huddle.sessionId };
}

/** The huddle's simulators among `items` that are on the board, each as its tile. */
export const simulatorsFrom = (items: readonly Pick<BoardItem, 'id' | 'kind' | 'data'>[]): SimulatorOnBoard[] => items.flatMap((item) => fromHuddle(item) ?? []);

/** `known` after an item changed or went; the same list when that says nothing new. */
export function afterItemChange(known: readonly SimulatorOnBoard[], change: ItemChange): readonly SimulatorOnBoard[] {
  if (change.type !== 'item.updated' && change.type !== 'item.removed') return known;
  const id = change.type === 'item.updated' ? change.item.id : change.id;
  const was = known.find((each) => each.itemId === id);
  const next = change.type === 'item.updated' ? fromHuddle(change.item) : undefined;
  if (was === undefined) return next === undefined ? known : [...known, next];
  if (next === undefined) return known.filter((each) => each !== was);
  if (was.udid === next.udid && was.deviceName === next.deviceName && was.huddle === next.huddle) return known;
  return known.map((each) => (each === was ? next : each));
}

let onBoard: readonly SimulatorOnBoard[] = NONE;
const byHuddle = new Map<string, readonly SimulatorOnBoard[]>();
const listeners = new Set<() => void>();
let stopHearing: (() => void) | undefined;

function set(next: readonly SimulatorOnBoard[]): void {
  if (next === onBoard) return;
  onBoard = next;
  byHuddle.clear();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (stopHearing === undefined) {
    // What is heard before the list comes is newer than it.
    let early: ItemChange[] | undefined = [];
    let over = false;
    const stop = window.agentBoard.items.onChanged((change) => {
      early?.push(change);
      set(afterItemChange(onBoard, change));
    });
    window.agentBoard.items.list().then(
      (items) => {
        if (!over) set((early ?? []).reduce(afterItemChange, simulatorsFrom(items)));
        early = undefined;
      },
      () => (early = undefined),
    );
    stopHearing = () => {
      over = true;
      stop();
    };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopHearing?.();
    stopHearing = undefined;
    // Nothing is heard from here on, so what is known goes stale: listed again by the next to ask.
    onBoard = NONE;
    byHuddle.clear();
  };
}

const readOut = () => onBoard;

/** One list per huddle until the board's simulators change, so a huddle's tile isn't drawn again for another's. */
function ofHuddle(sessionId: string | undefined): readonly SimulatorOnBoard[] {
  if (sessionId === undefined) return NONE;
  const kept = byHuddle.get(sessionId);
  if (kept !== undefined) return kept;
  const own = onBoard.filter((each) => each.huddle === sessionId);
  const list = own.length === 0 ? NONE : own;
  byHuddle.set(sessionId, list);
  return list;
}

/**
 * Those of `out`, the simulators put on the board, that a window of the agent `owner` shows as away: every one, whichever
 * huddle it came from, as a device is out from one at a time. None in a window that is no agent's, with no huddle to
 * bring one back to.
 */
export const awayFrom = (owner: string | undefined, out: readonly SimulatorOnBoard[]): readonly SimulatorOnBoard[] => (owner === undefined ? NONE : out);

/** The simulators whose tabs are dimmed in a window of the agent `owner`, by its session id. */
export const useSimulatorsAway = (owner: string | undefined): readonly SimulatorOnBoard[] => awayFrom(owner, useSyncExternalStore(subscribe, readOut, readOut));

/** The simulators a huddle's tile says are on the board, in place of the board's own: a gallery's, where there is no board. */
export const GivenSimulatorsOnBoard = createContext<readonly SimulatorOnBoard[] | undefined>(undefined);

/** The simulators the huddle of the chat `sessionId` has on the board; none for no huddle. */
export function useSimulatorsOnBoard(sessionId: string | undefined): readonly SimulatorOnBoard[] {
  const given = useContext(GivenSimulatorsOnBoard);
  const read = useCallback(() => ofHuddle(sessionId), [sessionId]);
  const own = useSyncExternalStore(subscribe, read, read);
  return given?.filter((each) => each.huddle === sessionId) ?? own;
}
