import { useCallback, useContext, useSyncExternalStore } from 'react';
import { Check, LogOut, MessagesSquare, PanelTop, Presentation, SquareMinus } from 'lucide-react';
import type { Agent, Whiteboard } from '@agent-board/daemon/protocol';
import { errorMessage } from '../../../shared/errors';
import { MoreMenu } from '../board/MoreMenu';
import { ContextMenu, Hint, IconButton, Menu, Segmented, useToast, type MenuEntry } from '../ui';
import { huddlesFor, leftBehindLine, tabMoves, type WhiteboardMove } from './whiteboard-moves';
import { WhiteboardStoreContext } from './whiteboards';

function useWhiteboard(id: string): Whiteboard | undefined {
  const store = useContext(WhiteboardStoreContext);
  const read = () => store.all().get(id);
  return useSyncExternalStore(store.subscribe, read, read);
}

/** Moves whiteboard `id`, saying why if it can't be. */
function useMoveWhiteboard(id: string) {
  const toast = useToast();
  return useCallback(
    (to: WhiteboardMove) =>
      void window.agentBoard.whiteboards
        .place({ id, ...to })
        .catch((error: unknown) => toast.show({ tone: 'error', message: `Could not move the whiteboard: ${errorMessage(error)}` })),
    [id, toast],
  );
}

function useTabEntries(id: string): MenuEntry[] {
  const whiteboard = useWhiteboard(id);
  const move = useMoveWhiteboard(id);
  if (whiteboard === undefined) return [];
  const icons = whiteboard.itemId === null ? [<Presentation />, <LogOut />] : [<SquareMinus />, <LogOut />];
  return tabMoves(whiteboard).map(({ label, hint, to }, index) => ({ label, hint, icon: icons[index], onSelect: () => move(to) }));
}

/** ⋯ on a huddle's whiteboard's tab that is on: the same menu as a right-click on its tab. */
export function WhiteboardTabMore({ id, title }: { id: string; title: string }) {
  return (
    <MoreMenu
      align="start"
      entries={useTabEntries(id)}
      className="agent-popup-tab-more"
      data-testid="whiteboard-tab-more"
      size="xs"
      variant="ghost"
      aria-label={`More for ${title}`}
      tooltip="Move this whiteboard…"
    />
  );
}

/** The menu a right-click on a huddle's whiteboard's tab opens, at the pointer. */
export function WhiteboardTabContextMenu({ id, title, at, onClose }: { id: string; title: string; at: { x: number; y: number }; onClose(): void }) {
  return <ContextMenu at={at} entries={useTabEntries(id)} label={`${title}'s menu`} onClose={onClose} />;
}

/** On a whiteboard's toolbar on the board: makes it a tab of a huddle, one at most, while it stays on the board. */
export function HuddleTabMenu({ id, agents }: { id: string; agents: readonly Agent[] }) {
  const whiteboard = useWhiteboard(id);
  const move = useMoveWhiteboard(id);
  if (whiteboard === undefined) return null;
  const huddles = huddlesFor(whiteboard, agents);
  const label = whiteboard.huddle === null ? "Make it a huddle's tab" : 'Change its huddle';
  const entries: MenuEntry[] = [
    { heading: 'A tab in' },
    ...huddles.map(({ sessionId, name, current }) => ({
      label: name,
      icon: current ? <Check /> : <MessagesSquare />,
      disabled: current,
      hint: current ? 'It is a tab here now' : undefined,
      onSelect: () => move({ huddle: sessionId }),
    })),
    ...(huddles.length === 0 ? [{ label: 'No huddles yet', disabled: true, onSelect: () => {} }] : []),
    ...(whiteboard.huddle === null ? [] : (['separator', { label: 'Take out of its huddle', hint: 'Still on the board', icon: <LogOut />, onSelect: () => move({ huddle: null }) }] satisfies MenuEntry[])),
  ];
  return (
    <Menu entries={entries}>
      <IconButton icon={<PanelTop />} size="sm" aria-label={label} tooltip={label} />
    </Menu>
  );
}

/** In the question before a huddle goes: whether the whiteboards that are only its tabs go on the board or with it. */
export function LeftBehindChoice({ list, drop, onDrop }: { list: readonly Whiteboard[]; drop: boolean; onDrop(drop: boolean): void }) {
  return (
    <div className="whiteboard-left-behind">
      <p>{leftBehindLine(list)}</p>
      <Segmented<'board' | 'delete'>
        aria-label={list.length === 1 ? 'The whiteboard' : 'The whiteboards'}
        value={drop ? 'delete' : 'board'}
        onChange={(value) => onDrop(value === 'delete')}
        options={[
          { id: 'board', label: 'Put on the board' },
          { id: 'delete', label: 'Delete' },
        ]}
      />
      <Hint>{drop ? 'Kept for 30 days: any huddle’s + can open it again.' : 'Nothing on it is lost.'}</Hint>
    </div>
  );
}
