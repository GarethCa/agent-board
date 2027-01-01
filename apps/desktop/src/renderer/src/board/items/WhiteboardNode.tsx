import { memo, startTransition, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { NodeToolbar, Position, useStore, useStoreApi, type NodeProps } from '@xyflow/react';
import { Expand, MessagesSquare, Presentation, SquareMinus } from 'lucide-react';
import type { WhiteboardObjectData } from '@agent-board/daemon/protocol';
import { keyText } from '../../keys/registry';
import { Chip, IconButton, Kbd } from '../../ui';
import { askStart, type StartKind } from '../../whiteboard/sheet-starts';
import { SheetStarts } from '../../whiteboard/SheetStarts';
import { WhiteboardSheet } from '../../whiteboard/WhiteboardSheet';
import { ExportButton } from '../../whiteboard/export/ExportMenu';
import { HuddleTabMenu } from '../../whiteboard/WhiteboardMoves';
import { huddleOf } from '../../whiteboard/whiteboard-moves';
import { WhiteboardStoreContext, WritingDot } from '../../whiteboard/whiteboards';
import { TileActionsContext } from '../tile';
import { TileButton } from '../tile-parts';
import { usePartDrawn } from '../board-parts';
import { CardResizer } from './CardSizing';
import { ItemActionsContext, useOnlySelected, type ItemNodeType } from './items';
import { useFullKey } from './ListCardNodeParts';
import { openWhiteboard } from './open-whiteboard';
import { QueueBoardContext } from './queue-board';
import { useOnScreen } from './use-simulators';
import { frameLook, itemsText, onceStill, WHITEBOARD_MIN_SIZE, type FrameLook } from './whiteboard-frame';

interface WhiteboardFrameProps {
  id: string;
  /** The board it is on. */
  boardId?: string;
  look: FrameLook;
  /** Whether what is on it is drawn: not while it is off the screen, or too far out to make out. */
  drawn: boolean;
  /** Whether it says who drew what. */
  marks: boolean;
  /** Opens it, with a card of kind `start` put on it if given. */
  onOpen(start?: StartKind): void;
}

/** Its name at the foot, the same size however far out the board is. The one part drawn again at every step of a zoom. */
function NameBar({ title }: { title: string }) {
  const zoom = useStore((state) => state.transform[2]);
  return (
    <div className="whiteboard-frame-name" style={{ '--whiteboard-unzoom': 1 / zoom } as CSSProperties}>
      <Presentation aria-hidden />
      <span>{title}</span>
    </div>
  );
}

/** A whiteboard framed on the board: its name, how much is on it, and a live picture of it. */
export const WhiteboardFrame = memo(function WhiteboardFrame({ id, boardId, look, drawn, marks, onOpen }: WhiteboardFrameProps) {
  const store = useContext(WhiteboardStoreContext);
  const { agents, openAgent } = useContext(QueueBoardContext);
  const { openWhiteboard: openInHuddle } = useContext(TileActionsContext);
  const read = () => store.all().get(id);
  const whiteboard = useSyncExternalStore(store.subscribe, read, read);
  const title = whiteboard?.title ?? 'Whiteboard';
  const chat = huddleOf(whiteboard, agents);
  const [blank, setBlank] = useState(false);
  return (
    <div className="whiteboard-frame" data-testid="whiteboard-frame" data-look={look} role="group" aria-label={`Whiteboard: ${title}`} title={look === 'icon' ? title : undefined}>
      <div className="whiteboard-frame-head">
        <Presentation aria-hidden />
        <span className="whiteboard-frame-title">{title}</span>
        <WritingDot ids={[id]} />
        {whiteboard !== undefined && <span className="whiteboard-frame-count">{itemsText(whiteboard.items)}</span>}
        {chat !== undefined && (
          <Chip
            className="whiteboard-frame-huddle nodrag"
            data-testid="whiteboard-frame-huddle"
            title={`A tab in ${chat.name}'s huddle: open it there`}
            aria-label={`Open it in ${chat.name}’s huddle`}
            onClick={() => openInHuddle(chat, id)}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <MessagesSquare aria-hidden />
            <span>in {chat.name}’s huddle</span>
          </Chip>
        )}
        <TileButton className="whiteboard-frame-open" icon={<Expand />} aria-label="Open full-size" title="Open full-size" onClick={() => onOpen()} />
      </div>
      <div className="whiteboard-frame-body">
        {/* Inert, so a drag, a double-click and the menu are the object's, not the picture's. */}
        <div className="whiteboard-frame-picture" inert>
          {drawn && <WhiteboardSheet id={id} agents={agents} onOpenAgent={openAgent} onOpen={() => onOpen()} marks={marks} blank={look === 'full' ? null : 'Double-click to draw on it.'} onBlank={setBlank} />}
        </div>
        {drawn && look === 'full' && whiteboard !== undefined && <SheetStarts whiteboard={whiteboard} agents={agents} boardId={boardId} drawn={!blank} onStart={onOpen} />}
      </div>
      {look === 'named' && <NameBar title={title} />}
      {look === 'icon' && (
        <span className="whiteboard-frame-icon">
          <Presentation aria-hidden />
        </span>
      )}
    </div>
  );
});

/**
 * A whiteboard's object on the board: moved, resized and deleted as any item is, and opened with a double-click: in a
 * pop-up of its own, or, for one that is a huddle's tab too, in the huddle's pop-up on that tab. Deleting it
 * leaves the whiteboard, which is then in a huddle or in no place, and can be undone.
 */
export const WhiteboardNode = memo(function WhiteboardNode({ id: nodeId, data, selected: picked, dragging }: NodeProps<ItemNodeType>) {
  const selected = useOnlySelected(picked);
  const { update, remove } = useContext(ItemActionsContext);
  const { item } = data;
  const { whiteboardId: id = '' } = item.data as Partial<WhiteboardObjectData>;
  const marks = usePartDrawn('marks');
  const { agents } = useContext(QueueBoardContext);
  const look = useStore((state) => frameLook(state.transform[2]));
  const element = useRef<HTMLDivElement>(null);
  const wanted = useOnScreen(element) && look !== 'icon';
  const camera = useStoreApi();
  // Once the camera rests, and in the background: many coming into view at once must not hold up the pan that brought them.
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const draw = () => startTransition(() => setDrawn(wanted));
    if (wanted) return onceStill(camera, draw);
    draw();
  }, [wanted, camera]);
  const store = useContext(WhiteboardStoreContext);
  const { openWhiteboard: openInHuddle } = useContext(TileActionsContext);
  const open = useCallback(
    (start?: StartKind) => {
      const chat = huddleOf(store.all().get(id), agents);
      if (chat !== undefined) return openInHuddle(chat, id, start);
      if (start !== undefined) askStart(id, start);
      openWhiteboard({ id, nodeId });
    },
    [store, agents, openInHuddle, id, nodeId],
  );
  useFullKey(selected, false, open);
  return (
    <div ref={element} className="whiteboard-node" onDoubleClick={() => open()}>
      <CardResizer visible={selected} least={WHITEBOARD_MIN_SIZE} onResized={(frame) => update({ id: item.id, ...frame })} />
      {/* Not there while hidden: it would be drawn again at every step of a pan. */}
      {selected && !dragging && (
        <NodeToolbar isVisible position={Position.Top} className="sticky-toolbar">
          <HuddleTabMenu id={id} agents={agents} />
          <ExportButton id={id} />
          <IconButton
            icon={<SquareMinus />}
            size="sm"
            aria-label="Take off the board"
            tooltip={
              <>
                Take off the board
                <Kbd>{keyText('edit.delete')}</Kbd>
              </>
            }
            onClick={() => remove(item.id)}
          />
        </NodeToolbar>
      )}
      <WhiteboardFrame id={id} boardId={item.boardId} look={look} drawn={drawn} marks={marks} onOpen={open} />
    </div>
  );
});
