import { useContext, useSyncExternalStore } from 'react';
import { Presentation } from 'lucide-react';
import type { Agent } from '@agent-board/daemon/protocol';
import { ExportButton } from '../../whiteboard/export/ExportMenu';
import { WhiteboardSheet } from '../../whiteboard/WhiteboardSheet';
import { WhiteboardStoreContext } from '../../whiteboard/whiteboards';
import { FullScreen } from './FullScreen';
import { nodeElement } from './items';
import { closeWhiteboard, escIsTheSheets, useOpenWhiteboard, type OpenWhiteboard } from './open-whiteboard';
import { itemsText } from './whiteboard-frame';

interface WhiteboardFullProps {
  /** The board it is on, which the breadcrumb starts with; "Board" without one. */
  boardName?: string;
  boardId: string | undefined;
  agents: readonly Agent[];
  onOpenAgent(agent: Agent): void;
}

/** The pop-up of a whiteboard on the board, mounted once beside it: the same sheet as a huddle's tab, to draw on. */
export function WhiteboardFullHost(props: WhiteboardFullProps) {
  const open = useOpenWhiteboard();
  return open === undefined ? null : <WhiteboardFull key={open.id} open={open} {...props} />;
}

const sheetOf = (within: ParentNode) => within.querySelector<HTMLElement>('.whiteboard-sheet');

function WhiteboardFull({ open: { id, nodeId }, boardName = 'Board', boardId, agents, onOpenAgent }: WhiteboardFullProps & { open: OpenWhiteboard }) {
  const store = useContext(WhiteboardStoreContext);
  const read = () => store.all().get(id);
  const whiteboard = useSyncExternalStore(store.subscribe, read, read);
  return (
    <FullScreen
      className="whiteboard-full"
      testId="whiteboard-full"
      title={whiteboard?.title ?? 'Whiteboard'}
      within={boardName}
      face={<Presentation />}
      sub={whiteboard === undefined ? undefined : itemsText(whiteboard.items)}
      headEnd={<ExportButton id={id} named />}
      onClose={closeWhiteboard}
      initialFocus={sheetOf}
      escapeStays={escIsTheSheets}
      object={() => nodeElement(nodeId)}
    >
      <WhiteboardSheet
        id={id}
        boardId={boardId}
        agents={agents}
        onOpenAgent={(agent) => {
          closeWhiteboard();
          onOpenAgent(agent);
        }}
      />
    </FullScreen>
  );
}
