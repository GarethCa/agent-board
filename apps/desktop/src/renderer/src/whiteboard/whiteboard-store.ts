// The whiteboards as a window follows them: which each huddle has, which an agent is writing on now, and what is on
// an open one. No React here, so it is unit-tested.
import type { Whiteboard, WhiteboardRemovedEvent, WhiteboardView } from '@agent-board/daemon/protocol';
import type { WhiteboardEvent, WhiteboardsApi, WhiteboardsResetEvent } from '../../../preload/api';
import { errorMessage } from '../../../shared/errors';
import { followHistory, type HistoryFollowed, type HistoryState } from './follow-history';

/** How long after an agent's last change to a whiteboard it still counts as writing on it. */
export const WRITING_MS = 8_000;

/** What an open sheet has to show. */
export type SheetState = { state: 'reading' } | { state: 'open'; view: WhiteboardView } | { state: 'gone' } | { state: 'failed'; reason: string };

export type WhiteboardStore = ReturnType<typeof createWhiteboardStore>;

/** An event about one whiteboard. */
type OneEvent = Exclude<WhiteboardEvent, WhiteboardsResetEvent>;
type DrawnEvent = Exclude<OneEvent, WhiteboardRemovedEvent>;

const NONE: readonly Whiteboard[] = [];

/**
 * `view` with a change drawn on it. The items it didn't touch stay the same objects, so only what changed is drawn again,
 * and one it did keeps its place among those as far up, as the daemon reads them.
 */
function withChange(view: WhiteboardView, { whiteboard, items, removed }: Extract<WhiteboardEvent, { type: 'whiteboard.changed' }>): WhiteboardView {
  const gone = new Set(removed);
  const changed = new Map(items.map((item) => [item.id, item]));
  const kept = view.items.filter((item) => !gone.has(item.id)).map((item) => changed.get(item.id) ?? item);
  const had = new Set(kept.map((item) => item.id));
  return { whiteboard, items: [...kept, ...items.filter((item) => !had.has(item.id))].sort((a, b) => a.z - b.z) };
}

export function createWhiteboardStore(api: Pick<WhiteboardsApi, 'list' | 'read' | 'history' | 'onChanged'>) {
  let all: ReadonlyMap<string, Whiteboard> = new Map();
  let huddles: ReadonlyMap<string, readonly Whiteboard[]> = new Map();
  const writing = new Map<string, ReturnType<typeof setTimeout>>();
  const followers = new Set<() => void>();
  let stop: (() => void) | undefined;

  const tell = () => followers.forEach((follower) => follower());

  /** Takes `next` as what there is, keeping the list of each huddle whose whiteboards are the same. */
  const set = (next: ReadonlyMap<string, Whiteboard>) => {
    all = next;
    const lists = Map.groupBy([...next.values()].filter((each) => each.huddle !== null).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)), (each) => each.huddle!);
    for (const [huddle, list] of lists) {
      const before = huddles.get(huddle);
      if (before?.length === list.length && before.every((each, at) => each === list[at])) lists.set(huddle, before as Whiteboard[]);
    }
    huddles = lists;
  };

  const apply = (event: OneEvent) => {
    const next = new Map(all);
    if (event.type === 'whiteboard.removed') next.delete(event.id);
    else next.set(event.whiteboard.id, event.whiteboard);
    set(next);
  };

  const unmark = (id: string) => {
    clearTimeout(writing.get(id));
    return writing.delete(id);
  };
  const mark = (event: OneEvent) => {
    if (event.type === 'whiteboard.removed') unmark(event.id);
    if (event.type !== 'whiteboard.changed' || event.change.by.kind !== 'agent') return;
    const { id } = event.whiteboard;
    unmark(id);
    writing.set(id, setTimeout(() => unmark(id) && tell(), WRITING_MS));
  };

  let read = false;

  const start = () => {
    // Heard since the list was last asked for: applied again on top of it. Undefined when none is on its way.
    let early: OneEvent[] | undefined;
    let failed = false;
    let stopped = false;
    const list = () => {
      const heard: OneEvent[] = [];
      early = heard;
      failed = false;
      api.list().then(
        (answer) => {
          if (stopped || early !== heard) return;
          early = undefined;
          read = true;
          set(new Map(answer.map((each) => [each.id, each])));
          heard.forEach(apply);
          tell();
        },
        () => {
          if (early !== heard) return;
          early = undefined;
          failed = true;
        },
      );
    };
    const off = api.onChanged((event) => {
      if (event.type === 'whiteboard.reset') return list();
      // Without the list the ones that change still show, and each change asks for it again.
      if (failed) list();
      early?.push(event);
      apply(event);
      mark(event);
      tell();
    });
    list();
    return () => {
      stopped = true;
      off();
      [...writing.keys()].forEach(unmark);
    };
  };

  return {
    subscribe(follower: () => void): () => void {
      followers.add(follower);
      stop ??= start();
      return () => {
        followers.delete(follower);
        if (followers.size > 0) return;
        stop?.();
        stop = undefined;
      };
    },
    /** Every whiteboard there is; the same map until one changes. */
    all: () => all,
    /** Whether the list has been read: until then, one it doesn't have may only not have come in. */
    read: (): boolean => read,
    /** The whiteboards that are tabs of the huddle of chat `sessionId`, oldest first; the same list until one changes. */
    ofHuddle: (sessionId: string): readonly Whiteboard[] => huddles.get(sessionId) ?? NONE,
    /** Whether an agent is writing on it now. */
    writing: (id: string): boolean => writing.has(id),

    /** Keeps what was changed on whiteboard `id` as it is drawn on, telling `show` each time. */
    history: (id: string, show: (history: HistoryState) => void): HistoryFollowed => followHistory(api, id, show),

    /**
     * Reads whiteboard `id` and keeps it as it is drawn on, telling `show` each time, until the function returned is
     * called. What it last had stays on show while it is read again, and if that fails.
     */
    follow(id: string, show: (sheet: SheetState) => void): () => void {
      let view: WhiteboardView | undefined;
      // Heard since it was last asked for, to draw on the answer. Undefined when none is on its way.
      let early: DrawnEvent[] | undefined;
      let failed = false;
      let over = false;

      const gone = () => {
        over = true;
        show({ state: 'gone' });
      };
      const read = (...missed: DrawnEvent[]) => {
        const heard = missed;
        early = heard;
        failed = false;
        const stale = () => over || early !== heard;
        api.read(id).then(
          (answer) => {
            if (stale()) return;
            early = undefined;
            view = answer;
            heard.forEach(draw);
            show({ state: 'open', view });
          },
          (error: unknown) => {
            if (stale()) return;
            early = undefined;
            failed = true;
            if (view === undefined) show({ state: 'failed', reason: errorMessage(error) });
            // Deleted while the daemon was out of reach, it was never heard to go.
            api.list().then(
              (all) => {
                if (!over && failed && !all.some((each) => each.id === id)) gone();
              },
              () => {},
            );
          },
        );
      };
      const draw = (event: DrawnEvent): void => {
        if (early !== undefined) return void early.push(event);
        if (failed || view === undefined) return read(event);
        const at = view.whiteboard.change;
        const { change } = event.whiteboard;
        if (event.type === 'whiteboard.updated') {
          // Ahead of what is drawn, its changes are still to be read: taking its number would hide them for good.
          if (change > at) return read(event);
          if (change === at) view = { ...view, whiteboard: event.whiteboard };
          return;
        }
        if (change <= at) return;
        // One was missed, as while the daemon was away.
        if (change > at + 1) return read(event);
        view = withChange(view, event);
      };
      const off = api.onChanged((event) => {
        if (over) return;
        if (event.type === 'whiteboard.reset') return read();
        if ((event.type === 'whiteboard.removed' ? event.id : event.whiteboard.id) !== id) return;
        if (event.type === 'whiteboard.removed') return gone();
        const before = view;
        draw(event);
        if (view !== undefined && view !== before) show({ state: 'open', view });
      });
      show({ state: 'reading' });
      read();
      return () => {
        over = true;
        off();
      };
    },
  };
}
