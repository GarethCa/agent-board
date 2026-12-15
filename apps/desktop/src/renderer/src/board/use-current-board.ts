import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { Board } from '@agent-board/daemon/protocol';
import { useReactFlow, useStoreApi, type Viewport } from '@xyflow/react';
import { viewSaver, type ViewSaver } from '../../../shared/view-saver';
import type { AgentBoardApi } from '../../../preload/api';
import { motionDuration, tokenNumber } from '../theme';
import { cameraKey, currentBoardOf, LAST_BOARD_KEY, viewportFrom } from './current-board';
import { fitBelowChrome } from './view-follow';

/** How long the camera waits after the view stops before it is saved. */
const SAVE_CAMERA_DELAY_MS = 300;

/** The board the window shows, with where its camera was, from the daemon. */
export interface CurrentBoard {
  /** Every board, in the user's order. */
  boards: readonly Board[];
  /** The board shown; undefined until the boards are listed. */
  board?: Board;
  /** Where the view was on `board` when it was last left; undefined to fit it. */
  camera?: Viewport;
  /** Whether the boards, the current one and its camera are read: the board loads once they are. */
  ready: boolean;
}

type Api = Pick<AgentBoardApi, 'boards' | 'view'>;

/**
 * The current board, kept by the daemon's `lastBoard`: the app switches when it changes, whoever opened the board, so
 * every window shows the same one. Switching saves the old board's camera at once and reads the new one's, and the
 * board, its camera and the list change together, in one step.
 */
export function currentBoardStore(api: Api) {
  let state: CurrentBoard = { boards: [], ready: false };
  const listeners = new Set<() => void>();
  const savers = new Map<string, ViewSaver>();
  /** Counts the reads, so an older read finishing late never undoes a newer one. */
  let reads = 0;

  const set = (next: CurrentBoard) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const saverOf = (boardId: string): ViewSaver => {
    let saver = savers.get(boardId);
    if (saver === undefined) {
      saver = viewSaver((value) => api.view.set(cameraKey(boardId), value), SAVE_CAMERA_DELAY_MS);
      savers.set(boardId, saver);
    }
    return saver;
  };

  /** Takes in the list, and switches if the board last opened is another. */
  const take = async (boards: readonly Board[]): Promise<void> => {
    const read = ++reads;
    const lastBoard = await api.view.get(LAST_BOARD_KEY).catch(() => null);
    const board = currentBoardOf(boards, lastBoard);
    if (read !== reads) return;
    if (board === undefined || board.id === state.board?.id) {
      set({ ...state, boards, board, ready: true });
      return;
    }
    if (state.board !== undefined) await saverOf(state.board.id).flush();
    // A view that can't be read fits the board.
    const camera = viewportFrom(await api.view.get(cameraKey(board.id)).catch(() => null));
    if (read !== reads) return;
    set({ boards, board, camera, ready: true });
  };

  return {
    get: (): CurrentBoard => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Lists the boards and follows their changes; returns the unsubscribe. A list that fails shows every board's things. */
    start(): () => void {
      const unsubscribe = api.boards.onChanged((change) => void take(change.boards));
      api.boards.list().then(
        (boards) => take(boards),
        () => set({ ...state, ready: true }),
      );
      return unsubscribe;
    },
    /** Shows board `id`: the daemon records it as the last board, and the change it sends switches every window. */
    open: (id: string): Promise<Board> => api.boards.open(id),
    /** Saves where the view is on the board shown, a little after it stops. */
    saveCamera(viewport: Viewport): void {
      if (state.board !== undefined) saverOf(state.board.id)(viewport);
    },
  };
}

export type CurrentBoardStore = ReturnType<typeof currentBoardStore>;

/** The current board for this window (`currentBoardStore`), with the store's `open` and `saveCamera`. */
export function useCurrentBoard(): CurrentBoard & Pick<CurrentBoardStore, 'open' | 'saveCamera'> {
  const store = useMemo(() => currentBoardStore(window.agentBoard), []);
  useEffect(() => store.start(), [store]);
  const current = useSyncExternalStore(store.subscribe, store.get);
  return { ...current, open: store.open, saveCamera: store.saveCamera };
}

/** Where the view goes on a board with no camera saved and nothing on it. */
const ORIGIN: Viewport = { x: 0, y: 0, zoom: 1 };

/**
 * Moves the view to the board switched to: to its camera, else fitted to what is on it. Jumps there, with no flight or
 * zoom, as the board fades in (`--motion-fast`; at once with reduced motion). Does nothing as the board first loads:
 * React Flow opens on the camera itself.
 */
export function useBoardSwitch({ boardId, camera, loaded, hasNodes }: { boardId?: string; camera?: Viewport; loaded: boolean; hasNodes: boolean }): void {
  const flow = useReactFlow();
  const { setViewport } = flow;
  const store = useStoreApi();
  const shown = useRef<string>(undefined);
  useEffect(() => {
    if (!loaded || boardId === undefined) return;
    const was = shown.current;
    shown.current = boardId;
    if (was === undefined || was === boardId) return;
    if (camera !== undefined) void setViewport(camera);
    // Fitted a frame on, once React Flow has the board's nodes.
    else if (hasNodes) requestAnimationFrame(() => void fitBelowChrome(flow, store.getState(), { maxZoom: 1 }));
    else void setViewport(ORIGIN);
    const duration = motionDuration(tokenNumber('--motion-fast'));
    if (duration > 0) document.querySelector('.board .react-flow__viewport')?.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing: 'ease-out' });
  }, [boardId, camera, loaded, hasNodes, setViewport, flow, store]);
}
