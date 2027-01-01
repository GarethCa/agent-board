import { useCallback, useContext, useSyncExternalStore } from 'react';
import { Check, Download, LogOut, MessagesSquare, PanelTop, Pencil, Presentation, SquareMinus } from 'lucide-react';
import { MAX_WHITEBOARD_TITLE, type Agent, type Whiteboard } from '@agent-board/daemon/protocol';
import { errorMessage } from '../../../shared/errors';
import { MoreMenu } from '../board/MoreMenu';
import { useSideEntries } from '../session/side-entries';
import { aboveLastGroup, useReopenEntry } from '../session/reopen-entry';
import { TabNameField } from '../session/TabRename';
import { ContextMenu, Hint, IconButton, Menu, Segmented, useToast, type MenuEntry } from '../ui';
import { useExportEntries } from './export/ExportMenu';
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

/** A whiteboard's tab's rows: Rename, which opens its name field, then where it can move. */
function useTabEntries(id: string, onRename: () => void): MenuEntry[] {
  const whiteboard = useWhiteboard(id);
  const move = useMoveWhiteboard(id);
  const exports = useExportEntries(id, true);
  if (whiteboard === undefined) return [];
  const icons = whiteboard.itemId === null ? [<Presentation />, <LogOut />] : [<SquareMinus />, <LogOut />];
  return [{ label: 'Rename', icon: <Pencil />, onSelect: onRename }, { label: 'Export', icon: <Download />, entries: exports }, 'separator', ...tabMoves(whiteboard).map(({ label, hint, to }, index) => ({ label, hint, icon: icons[index], onSelect: () => move(to) }))];
}

/** ⋯ on a huddle's whiteboard's tab that is on: the same menu as a right-click on its tab. */
export function WhiteboardTabMore({ id, title, onRename }: { id: string; title: string; onRename(): void }) {
  return (
    <MoreMenu
      align="start"
      entries={useTabEntries(id, onRename)}
      className="agent-popup-tab-more"
      data-testid="whiteboard-tab-more"
      size="xs"
      variant="ghost"
      aria-label={`More for ${title}`}
      tooltip="Rename or move this whiteboard…"
    />
  );
}

/** The menu a right-click on a huddle's whiteboard's tab opens, at the pointer. */
export function WhiteboardTabContextMenu({ tab, id, title, at, onRename, onClose }: { tab: string; id: string; title: string; at: { x: number; y: number }; onRename(): void; onClose(): void }) {
  const sides = useSideEntries(tab);
  return <ContextMenu at={at} entries={aboveLastGroup(aboveLastGroup(useTabEntries(id, onRename), ...sides.entries), useReopenEntry())} label={`${title}'s menu`} onClose={onClose} onCloseFocus={sides.onCloseFocus} />;
}

/** A whiteboard's title, in place of its tab's label while it is renamed: the same title everywhere it shows. */
export function WhiteboardTabRename({ id, title, onDone }: { id: string; title: string; onDone(): void }) {
  const whiteboard = useWhiteboard(id);
  const toast = useToast();
  const save = async (next: string) => {
    if (whiteboard === undefined) return toast.show({ tone: 'error', message: 'Could not rename the whiteboard: it is still loading. Try again.' });
    try {
      await window.agentBoard.whiteboards.change(id, [{ op: 'rename', title: next }], whiteboard.change);
    } catch (error) {
      toast.show({ tone: 'error', message: `Could not rename the whiteboard: ${errorMessage(error)}` });
    }
  };
  return <TabNameField name={{ field: 'Whiteboard title', value: whiteboard?.title ?? title }} maxLength={MAX_WHITEBOARD_TITLE} save={save} onDone={onDone} />;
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
