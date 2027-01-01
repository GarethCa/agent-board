import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import type { Agent, WhiteboardView } from '@agent-board/daemon/protocol';
import { sectionsOf } from '@agent-board/daemon/whiteboard-scope';
import { NO_CONNECTOR_ACTIONS } from '../board/connectors/actions';
import type { ItemActions } from '../board/items/items';
import { SignatureLine } from './Authors';
import { DrawingSheet } from './DrawingSheet';
import { shownItems } from './mermaid-shapes';
import { showSheet } from './export/shown-sheets';
import { SectionNames } from './SectionTabs';
import { authorInks } from './sections';
import { SheetCanvas } from './SheetCanvas';
import { fittedItems, hasDrawing, sheetEdges, sheetNodes, withFit, type Fitted } from './sheet-nodes';
import { FIT_SIGNED, LOOKED_AT } from './sheet-view';
import { useOpenLink } from './use-sheet-editing';
import type { SheetState } from './whiteboard-store';
import { WhiteboardStoreContext } from './whiteboards';

interface WhiteboardSheetProps {
  id: string;
  /** The agents its chips name, and that can be asked to draw. */
  agents: readonly Agent[];
  /** The board it is on, for one in no huddle: only its agents are asked to draw. */
  boardId?: string | undefined;
  onOpenAgent(agent: Agent): void;
  /** A live picture of it, as a tile expanded on the board draws it: it neither pans nor zooms, and a double-click opens it. */
  onOpen?: (() => void) | undefined;
  /** Whether it takes the keyboard as it opens; in a side of an agent's screen the side gives it. */
  takesKeys?: boolean;
  /** For a live picture: whether it says who drew it, and what was kept after it was deleted. */
  marks?: boolean;
  /** For a live picture: how something gets onto it, said while it is blank; null says nothing. */
  blank?: string | null;
  /** For a live picture: hears whether nothing is drawn on it, once it is read and as that changes. */
  onBlank?(blank: boolean): void;
}

/**
 * A whiteboard, as a sheet of paper without end: panned by scrolling or with Space held, zoomed with a pinch or ⌘ and
 * the wheel, and drawn on with the tools at its foot. What anyone draws on it shows as they draw it. The one sheet, wherever a whiteboard is opened.
 */
export function WhiteboardSheet(props: WhiteboardSheetProps) {
  const store = useContext(WhiteboardStoreContext);
  const [sheet, setSheet] = useState<SheetState>({ state: 'reading' });
  useEffect(() => store.follow(props.id, setSheet), [store, props.id]);
  const root = useRef<HTMLDivElement>(null);
  const preview = props.onOpen !== undefined;
  const { takesKeys = true } = props;
  // The keys are the sheet's as it opens, not the tab's or the menu's it was opened from. A preview leaves them be.
  useEffect(() => {
    if (!preview && takesKeys) root.current?.focus({ preventScroll: true });
  }, [props.id, preview, takesKeys]);
  return (
    <div
      ref={root}
      className="whiteboard-sheet"
      data-testid="whiteboard-sheet"
      data-takes-keys
      data-state={sheet.state}
      data-preview={preview || undefined}
      tabIndex={-1}
      // The board's own handlers are under it: a note on a double-click, a drop, its menu.
      onDoubleClick={(event) => {
        event.stopPropagation();
        props.onOpen?.();
      }}
      onDragOver={(event) => event.stopPropagation()}
      onDrop={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      {sheet.state === 'open' && (
        <ReactFlowProvider>
          {preview ? <SheetPreview {...props} view={sheet.view} /> : <DrawingSheet key={props.id} {...props} view={sheet.view} root={root} />}
        </ReactFlowProvider>
      )}
      {sheet.state === 'gone' && <p className="whiteboard-says">This whiteboard has been deleted.</p>}
      {sheet.state === 'failed' && (
        <p className="whiteboard-says" role="alert">
          Could not open this whiteboard: {sheet.reason}
        </p>
      )}
    </div>
  );
}

const NONE: readonly string[] = [];

/** Only looked at, as it is now. */
function SheetPreview({ view, agents, onOpenAgent, marks = true, blank = 'Open it to draw on it, or ask an agent in this huddle to.', onBlank }: WhiteboardSheetProps & { view: WhiteboardView }) {
  const [fitted, setFitted] = useState<Fitted>(new Map());
  const items = useMemo(() => shownItems(fittedItems(view.items, fitted)), [view.items, fitted]);
  const nodes = useMemo(() => sheetNodes(items), [items]);
  const edges = useMemo(() => sheetEdges(items), [items]);
  const openLink = useOpenLink();
  // Read as a shape asks, so the actions stay the same and what has not changed is not drawn again.
  const latest = useRef(view.items);
  latest.current = view.items;
  // The sheet's own, never those of a board it is drawn on: nothing on it is edited, but a shape too short for its text
  // is drawn taller here, and a link opens in the browser.
  const actions = useMemo<ItemActions>(
    () => ({
      drawsOnly: true,
      update: ({ id, x, y, height }) => {
        if (x !== undefined && y !== undefined && height !== undefined) setFitted((now) => withFit(now, latest.current, id, { x, y, height }));
      },
      remove: () => {},
      openLink,
    }),
    [openLink],
  );
  // Fitted again as it grows: nobody moves it by hand.
  const framed = useRef(false);
  useEffect(() => {
    framed.current = false;
  }, [nodes]);
  const inks = useMemo(() => authorInks(view.items), [view.items]);
  const isBlank = !hasDrawing(items);
  useEffect(() => onBlank?.(isBlank), [onBlank, isBlank]);
  const sections = useMemo(() => sectionsOf(view.items), [view.items]);
  useEffect(() => showSheet(view.whiteboard.id, { items: view.items, selected: NONE, drawnOn: false }), [view]);
  return (
    <SheetCanvas
      title={view.whiteboard.title}
      items={items}
      nodes={nodes}
      edges={edges}
      actions={actions}
      lines={NO_CONNECTOR_ACTIONS}
      agents={agents}
      onOpenAgent={onOpenAgent}
      framed={framed}
      flow={LOOKED_AT}
      fit={FIT_SIGNED}
      inks={inks}
      marks={marks}
      blank={blank}
    >
      <SectionNames sections={sections} />
      {marks && <SignatureLine items={view.items} inks={inks} />}
    </SheetCanvas>
  );
}
