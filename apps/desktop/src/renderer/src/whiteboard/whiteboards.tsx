import { createContext, useCallback, useContext, useEffect, useSyncExternalStore } from 'react';
import { FolderOpen, Presentation } from 'lucide-react';
import type { Agent, Whiteboard } from '@agent-board/daemon/protocol';
import { errorMessage } from '../../../shared/errors';
import { whiteboardTab } from '../board/agent-popup';
import { binding, isActive, keyText } from '../keys/registry';
import { Chip, useToast, type MenuEntry } from '../ui';
import { chipOpens, makeWhiteboard, othersToOpen } from './whiteboard-adds';
import { createWhiteboardStore, type WhiteboardStore } from './whiteboard-store';

/** The app's own. The bridge is first reached as something subscribes, never as this is read. */
const APP_STORE = createWhiteboardStore({
  list: () => window.agentBoard.whiteboards.list(),
  read: (id) => window.agentBoard.whiteboards.read(id),
  history: (id, before) => window.agentBoard.whiteboards.history(id, before),
  onChanged: (listener) => window.agentBoard.whiteboards.onChanged(listener),
});
/** Where whiteboards are read from: the app's own, or a gallery's. */
export const WhiteboardStoreContext = createContext<WhiteboardStore>(APP_STORE);

/** The whiteboards that are tabs of the huddle of chat `sessionId`; none for undefined. */
export function useHuddleWhiteboards(sessionId: string | undefined): readonly Whiteboard[] {
  const store = useContext(WhiteboardStoreContext);
  const list = () => store.ofHuddle(sessionId ?? '');
  return useSyncExternalStore(store.subscribe, list, list);
}

/** A dot while an agent is writing on one of the whiteboards `ids`. */
export function WritingDot({ ids }: { ids: readonly string[] }) {
  const store = useContext(WhiteboardStoreContext);
  const writing = () => ids.some(store.writing);
  if (!useSyncExternalStore(store.subscribe, writing, writing)) return null;
  return <span className="whiteboard-writing" data-testid="whiteboard-writing" role="img" aria-label="An agent is writing on it" title="An agent is writing on it" />;
}

/**
 * A tile's chip for `list`, its huddle's whiteboards or one of them: one by its title, several by their count
 * (`compact`: no title either), with a dot while an agent writes.
 */
export function WhiteboardChip({ list, open, foldRank, compact = false }: { list: readonly Whiteboard[]; open(id: string): void; foldRank?: number | undefined; compact?: boolean }) {
  const store = useContext(WhiteboardStoreContext);
  const label = list.length > 1 ? `${list.length}` : compact ? undefined : list[0]?.title;
  return (
    <Chip
      className="whiteboard-chip nodrag"
      data-testid="tile-whiteboard"
      data-fold-rank={foldRank}
      data-icon-only={label === undefined || undefined}
      title={`${list.map((each) => each.title).join('\n')}\nOpen the whiteboard`}
      aria-label={`Open the whiteboard: ${list.map((each) => each.title).join(', ')}`}
      onClick={() => {
        const target = chipOpens(list, store.writing);
        if (target !== undefined) open(target.id);
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <Presentation aria-hidden />
      {label !== undefined && <span className="whiteboard-chip-name">{label}</span>}
      <span className="whiteboard-chip-mark">
        <WritingDot ids={list.map((each) => each.id)} />
      </span>
    </Chip>
  );
}

/** Makes a whiteboard, a tab of `huddle` or in none, and answers its id; undefined once it has said why it could not. */
function useMakeWhiteboard(): (huddle: string | undefined) => Promise<string | undefined> {
  const store = useContext(WhiteboardStoreContext);
  const toast = useToast();
  return useCallback(
    async (huddle) => {
      try {
        const { id, sectionError } = await makeWhiteboard(window.agentBoard.whiteboards, huddle, store.all().values());
        if (sectionError !== undefined) toast.show({ tone: 'error', message: `Made the whiteboard, but could not add its first section: ${errorMessage(sectionError)}` });
        return id;
      } catch (error) {
        toast.show({ tone: 'error', message: `Could not make a whiteboard: ${errorMessage(error)}` });
        return undefined;
      }
    },
    [store, toast],
  );
}

/** Makes a whiteboard for the board, in no huddle. */
export function useNewWhiteboard(): () => Promise<string | undefined> {
  const store = useContext(WhiteboardStoreContext);
  // Kept read, so a new one's title is not another's, without drawing the board again as they change.
  useEffect(() => store.subscribe(() => {}), [store]);
  const make = useMakeWhiteboard();
  return useCallback(() => make(undefined), [make]);
}

/** What a huddle's + offers for whiteboards, `open` going to the tab of the one made or brought in. */
export interface WhiteboardAdds {
  create(): void;
  entries: MenuEntry[];
}

/** The whiteboard rows of the + of the huddle of chat `huddle`, and its ⌥⌘W; undefined for one agent alone. */
export function useWhiteboardAdds(huddle: string | undefined, agents: readonly Agent[], open: (tab: string) => void): WhiteboardAdds | undefined {
  const store = useContext(WhiteboardStoreContext);
  const all = useSyncExternalStore(store.subscribe, store.all, store.all);
  const toast = useToast();
  const make = useMakeWhiteboard();
  if (huddle === undefined) return undefined;
  const create = () => void make(huddle).then((id) => id !== undefined && open(whiteboardTab(id)));
  const bringIn = (id: string) =>
    void window.agentBoard.whiteboards.place({ id, huddle }).then(
      () => open(whiteboardTab(id)),
      (error: unknown) => toast.show({ tone: 'error', message: `Could not open the whiteboard: ${errorMessage(error)}` }),
    );
  const others = othersToOpen(all.values(), huddle, agents);
  return {
    create,
    entries: [
      { heading: 'Whiteboards' },
      { label: 'New whiteboard', icon: <Presentation />, shortcut: isActive(binding('window.newWhiteboard')) ? keyText('window.newWhiteboard') : undefined, onSelect: create },
      ...(others.length === 0
        ? []
        : [
            {
              label: 'Open a whiteboard…',
              icon: <FolderOpen />,
              entries: others.map(({ id, title, from }) => ({
                label: title,
                hint: from === undefined ? undefined : `Moves here from ${from}`,
                onSelect: () => bringIn(id),
              })),
            },
          ]),
    ],
  };
}
