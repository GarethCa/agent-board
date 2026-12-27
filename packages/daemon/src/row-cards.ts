// The setting that folds the cards in zones' top rows (`foldRowCards`): the cards open in a row fold as it goes on, and
// one an agent adds to a row starts folded. Nothing else folds a card, so one the user opens stays open until they fold it.
import type { Size } from './board-layout.ts';
import { foldTo } from './card-fold.ts';
import {
  CLOCK_FOLDED_SIZE,
  CLOCK_SIZE,
  LIST_CARD_FOLDED_SIZE,
  QUEUE_CARD_SIZE,
  TODO_CARD_SIZE,
  TODO_PILL_SIZE,
  type BoardItem,
  type BoardPlace,
  type DaemonCall,
} from './protocol.ts';
import { inTopRow, rowItemsOf } from './zone-top-row.ts';

export type RowCardKind = 'clock' | 'queue' | 'todo';

/** Each kind's size open, as a new one is, and folded. */
const SIZES: Record<RowCardKind, { open: Size; folded: Size }> = {
  clock: { open: CLOCK_SIZE, folded: CLOCK_FOLDED_SIZE },
  queue: { open: QUEUE_CARD_SIZE, folded: LIST_CARD_FOLDED_SIZE },
  todo: { open: TODO_CARD_SIZE, folded: TODO_PILL_SIZE },
};

/** A new card's place and size, and what its data says of its fold. */
export interface NewRowCard {
  place: BoardPlace;
  size: Size;
  fold: { folded?: true };
}

export interface RowCards {
  /**
   * How a new card of `kind`, made in zone `zoneId` for an agent, starts: folded when the setting is on and it goes in
   * the zone's top row, else open. `place` finds where a card of a size goes.
   */
  starting(kind: RowCardKind, zoneId: string | null, place: (size: Size) => Promise<BoardPlace>): Promise<NewRowCard>;
  /** Folds every card open in a zone's top row, on every board, keeping its open size: once, as the setting goes on. Never rejects: what fails is logged. */
  foldOpen(): Promise<void>;
}

export function createRowCards({ call, on, log }: { call: DaemonCall; on: () => boolean; log: (line: string) => void }): RowCards {
  const joinsRow = async (kind: RowCardKind, zoneId: string): Promise<boolean> => {
    const zone = (await call('zone.list', undefined)).find((each) => each.id === zoneId);
    return zone !== undefined && inTopRow(zone, { id: '', kind, zoneId, rotation: 0, data: {} });
  };
  return {
    starting: async (kind, zoneId, place) => {
      const { open, folded } = SIZES[kind];
      if (on() && zoneId !== null && (await joinsRow(kind, zoneId))) {
        const at = await place(folded);
        // A helper's goes on its huddle's own board, which has no row.
        if (at.zoneId === zoneId) return { place: at, size: folded, fold: { folded: true } };
      }
      return { place: await place(open), size: open, fold: {} };
    },
    foldOpen: async () => {
      const failed = (what: string, error: unknown): void => log(`could not fold ${what}: ${(error as Error).message}`);
      try {
        const [zones, items] = await Promise.all([call('zone.list', undefined), call('item.list', { allBoards: true })]);
        for (const zone of zones) {
          for (const item of rowItemsOf(zone, items)) {
            if (item.data.folded === true) continue;
            // One deleted meanwhile leaves the rest to fold.
            await call('item.update', { id: item.id, ...foldedPatch(item) }).catch((error: unknown) => failed(`${item.kind} ${item.id}`, error));
          }
        }
      } catch (error) {
        failed('the cards in top rows', error);
      }
    },
  };
}

/** What folds `item`: a clock has one size each way; a queue or to-do list keeps the size it had open. */
function foldedPatch(item: BoardItem): Size & { data: Record<string, unknown> } {
  const sizes = SIZES[item.kind as RowCardKind];
  if (item.kind === 'clock') return { ...sizes.folded, data: { folded: true } };
  const { size, kept } = foldTo(item, true, sizes);
  return { ...size, data: { folded: true, ...kept } };
}
