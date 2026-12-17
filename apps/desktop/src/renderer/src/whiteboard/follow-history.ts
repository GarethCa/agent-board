// A whiteboard's history as an open sheet follows it. No React here, so it is unit-tested.
import { WHITEBOARD_HISTORY_PAGE, type WhiteboardChange } from '@agent-board/daemon/protocol';
import type { WhiteboardsApi } from '../../../preload/api';

export interface HistoryState {
  /** Oldest first, as far back as was asked for. */
  changes: readonly WhiteboardChange[];
  /** Whether there are older ones still to ask for. */
  earlier: boolean;
  /** It could not be read: `changes` are those it last had. The next change reads it again. */
  failed: boolean;
}

export interface HistoryFollowed {
  /** Reads one more page of older changes. */
  more(): void;
  stop(): void;
}

/**
 * Reads the latest page of what was changed on whiteboard `id`, and again after each change: a change also says which
 * older ones can still be undone. What comes while it is being read waits for one more read, however many they are.
 */
export function followHistory(api: Pick<WhiteboardsApi, 'history' | 'onChanged'>, id: string, show: (history: HistoryState) => void): HistoryFollowed {
  let pages = 1;
  let reading = false;
  let again = false;
  let over = false;
  let last: HistoryState = { changes: [], earlier: false, failed: false };

  const pagesNow = async (): Promise<HistoryState> => {
    const newest: WhiteboardChange[] = [];
    let full = true;
    for (let page = 0; full && page < pages; page += 1) {
      const next = await api.history(id, newest.at(-1)?.change);
      newest.push(...next);
      full = next.length >= WHITEBOARD_HISTORY_PAGE;
    }
    return { changes: newest.reverse(), earlier: full, failed: false };
  };
  const read = async () => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    do {
      again = false;
      last = await pagesNow().catch(() => ({ ...last, failed: true }));
      if (!over) show(last);
    } while (again && !over);
    reading = false;
  };

  const off = api.onChanged((event) => {
    if (event.type === 'whiteboard.reset' || (event.type === 'whiteboard.changed' && event.whiteboard.id === id)) void read();
  });
  void read();
  return {
    more() {
      if (!last.earlier) return;
      pages += 1;
      void read();
    },
    stop() {
      over = true;
      off();
    },
  };
}
