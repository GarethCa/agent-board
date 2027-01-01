import { useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { errorMessage } from '../../../../shared/errors';
import { EXPORT_QUERY, NOTHING_TO_EXPORT, type DrawnSheet, type SheetToDraw } from '../../../../shared/whiteboard-export';
import { NO_CONNECTOR_ACTIONS } from '../../board/connectors/actions';
import { quietCounter } from '../../board/capture-mode';
import type { ItemActions } from '../../board/items/items';
import { shownItems } from '../mermaid-shapes';
import { SheetCanvas } from '../SheetCanvas';
import { fittedItems, nodeIdOf, sheetEdges, sheetNodes, withFit, type Fitted } from '../sheet-nodes';
import { FIT_SIGNED, LOOKED_AT } from '../sheet-view';
import { appFonts } from './fonts';
import { createSheetReader, type TextUsed } from './read-sheet';
import { pagesOf } from './scope';
import { facesFor } from './svg-parts';

/** Whether this is the hidden window an export is drawn in (main/whiteboard-export.ts). */
export const EXPORTING = typeof location !== 'undefined' && new URLSearchParams(location.search).has(EXPORT_QUERY);

/** The sheet at its own size, where its (0, 0) is the window's. */
const AS_IT_IS = { ...LOOKED_AT, fitView: false, defaultViewport: { x: 0, y: 0, zoom: 1 } } as const;
const NO_INKS = new Map<string, string>();

/** Whether everything `nodes` show has been drawn: each image loaded or failed, each diagram drawn or refused. */
const isDrawn = (nodes: readonly Element[]): boolean =>
  nodes.every(
    (node) =>
      [...node.querySelectorAll('img')].every((image) => image.complete) &&
      [...node.querySelectorAll('.whiteboard-mermaid')].every((diagram) => diagram.querySelector('img, .whiteboard-mermaid-error, .whiteboard-card-blank') !== null),
  );

/** Resolves once the sheet under `root` has all of `ids` on it, drawn, and has stopped changing. Main gives up on one that never does. */
async function settled(root: HTMLElement, ids: ReadonlySet<string>): Promise<void> {
  const quiet = quietCounter();
  const changes = new MutationObserver(quiet.changed);
  changes.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  try {
    for (;;) {
      await frame();
      const nodes = [...root.querySelectorAll('.react-flow__node')].filter((node) => ids.has((node as HTMLElement).dataset.id!));
      if (nodes.length < ids.size || !isDrawn(nodes)) quiet.changed();
      else if (quiet.frame()) {
        // The text may have asked for a font only now.
        if (document.fonts.status === 'loaded') return;
        await document.fonts.ready;
        quiet.changed();
      }
    }
  } finally {
    changes.disconnect();
  }
}

/** The page of the hidden window that draws an export: the sheet main hands it, read off the page once it is drawn. */
export function ExportSheet() {
  const [task, setTask] = useState<SheetToDraw>();
  useEffect(() => {
    window.agentBoard.whiteboardExport.task().then(setTask, (error: unknown) => void window.agentBoard.whiteboardExport.drawn({ error: errorMessage(error) }));
  }, []);
  return (
    task && (
      <ReactFlowProvider>
        <Drawn task={task} />
      </ReactFlowProvider>
    )
  );
}

function Drawn({ task: { view, agents, scope, paged } }: { task: SheetToDraw }) {
  const root = useRef<HTMLDivElement>(null);
  const [fitted, setFitted] = useState<Fitted>(new Map());
  const items = useMemo(() => shownItems(fittedItems(view.items, fitted)), [view.items, fitted]);
  const nodes = useMemo(() => sheetNodes(items), [items]);
  const edges = useMemo(() => sheetEdges(items), [items]);
  // As a sheet only looked at: a shape too short for its text is drawn taller, and nothing else changes.
  const actions = useMemo<ItemActions>(
    () => ({
      drawsOnly: true,
      update: ({ id, x, y, height }) => {
        if (x !== undefined && y !== undefined && height !== undefined) setFitted((now) => withFit(now, view.items, id, { x, y, height }));
      },
      remove: () => {},
      openLink: () => {},
    }),
    [view.items],
  );
  // Never moved to fit: it is read, not looked at.
  const framed = useRef(true);
  const latest = useRef(items);
  latest.current = items;

  useEffect(() => {
    let gone = false;
    const read = async (): Promise<DrawnSheet> => {
      const planned = pagesOf(scope, latest.current, paged);
      if (planned.length === 0) return { error: NOTHING_TO_EXPORT };
      const boxes = new Set(latest.current.filter(({ id, kind }) => kind !== 'connector' && planned.some((page) => page.has(id))).map(({ id }) => nodeIdOf(id)));
      await settled(root.current!, boxes);
      const used: TextUsed = new Map();
      const page = createSheetReader(root.current!, used);
      const paper = getComputedStyle(root.current!).backgroundColor;
      const pages = planned.flatMap((ids) => page(ids, paper) ?? []);
      return pages.length === 0 ? { error: NOTHING_TO_EXPORT } : { pages, fonts: facesFor(used, appFonts()) };
    };
    void read()
      .catch((error: unknown): DrawnSheet => ({ error: `It could not be drawn: ${errorMessage(error)}` }))
      .then((drawn) => (gone ? undefined : window.agentBoard.whiteboardExport.drawn(drawn)));
    return () => void (gone = true);
  }, [scope, paged]);

  return (
    <div ref={root} className="whiteboard-sheet whiteboard-export">
      <SheetCanvas title={view.whiteboard.title} items={items} nodes={nodes} edges={edges} actions={actions} lines={NO_CONNECTOR_ACTIONS} agents={agents} onOpenAgent={() => {}} framed={framed} flow={AS_IT_IS} fit={FIT_SIGNED} inks={NO_INKS} marks={false} blank={null} />
    </div>
  );
}
