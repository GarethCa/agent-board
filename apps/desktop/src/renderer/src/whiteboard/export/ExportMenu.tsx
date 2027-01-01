import { useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { Download } from 'lucide-react';
import { errorMessage } from '../../../../shared/errors';
import type { WhiteboardItem } from '@agent-board/daemon/protocol';
import type { ExportScope } from '@agent-board/daemon/whiteboard-scope';
import type { Exported } from '../../../../shared/whiteboard-export';
import { Button, ContextMenu, IconButton, Menu, useToast, type MenuEntry } from '../../ui';
import { WhiteboardStoreContext } from '../whiteboards';
import { exportedWords, exportRows, firstScope } from './export-menu';
import { useShownSheet } from './shown-sheets';

const TOAST = 'whiteboard-export';
const NONE: readonly string[] = [];

/** What is on whiteboard `id`, read once while `wanted`; undefined until it is, and if it can't be. */
function useReadItems(id: string, wanted: boolean): readonly WhiteboardItem[] | undefined {
  const [read, setRead] = useState<{ id: string; items: readonly WhiteboardItem[] }>();
  useEffect(() => {
    if (!wanted) return;
    let over = false;
    window.agentBoard.whiteboards.read(id).then(
      ({ items }) => {
        if (!over) setRead({ id, items });
      },
      // It can still be exported whole.
      () => {},
    );
    return () => {
      over = true;
    };
  }, [id, wanted]);
  return read?.id === id ? read.items : undefined;
}

/**
 * The rows of whiteboard `id`'s export menu, which keep how much of it is picked while the selection stays as it is.
 * `reads`: for a menu mounted as it opens, whose whiteboard may not be drawn anywhere: what is on it is read then.
 */
export function useExportEntries(id: string, reads = false): MenuEntry[] {
  const store = useContext(WhiteboardStoreContext);
  const readTitle = () => store.all().get(id)?.title;
  const title = useSyncExternalStore(store.subscribe, readTitle, readTitle) ?? 'Whiteboard';
  const shown = useShownSheet(id);
  const read = useReadItems(id, reads && shown === undefined);
  const items = shown?.items ?? read;
  const selected = shown?.selected ?? NONE;
  const [picked, setPicked] = useState<{ scope: ExportScope; selected: string }>();
  const toast = useToast();
  // A section deleted, or another selection made, since it was picked: it starts again.
  const gone = picked?.scope.kind === 'section' && items?.some((item) => item.id === (picked.scope as { id: string }).id) !== true;
  const scope = picked === undefined || gone || picked.selected !== selected.join() ? firstScope(selected) : picked.scope;

  const run = (work: Promise<Exported>, folder = false) => {
    toast.show({ id: TOAST, message: 'Exporting…', persistent: true });
    work.then(
      (done) => {
        if (done === null) return toast.dismiss(TOAST);
        const { path } = done;
        const { sessions } = window.agentBoard;
        toast.show({ id: TOAST, message: exportedWords(done), ...(path === undefined ? {} : { action: { label: 'Show in Finder', onClick: () => void (folder ? sessions.revealFolder(path) : sessions.revealFile(path)) } }) });
      },
      (error: unknown) => toast.show({ id: TOAST, tone: 'error', message: `Could not export it: ${errorMessage(error)}` }),
    );
  };
  return exportRows(
    { title, items, selected, scope },
    {
      scope: (to) => setPicked({ scope: to, selected: selected.join() }),
      save: (format, name) => run(window.agentBoard.whiteboardExport.save({ id, format, scope, name })),
      source: (ask) => run(window.agentBoard.whiteboardExport.source(ask), ask.files.length > 1),
    },
  );
}

/** The button that opens it: an icon, or with `named`, its word too. */
export function ExportButton({ id, named = false }: { id: string; named?: boolean }) {
  const entries = useExportEntries(id);
  return (
    <Menu entries={entries} align="end">
      {named ? (
        <Button size="sm" icon={<Download />}>
          Export
        </Button>
      ) : (
        <IconButton icon={<Download />} size="sm" aria-label="Export" tooltip="Export" />
      )}
    </Menu>
  );
}

/** It at a right-click on what is picked. */
export function ExportContextMenu({ id, at, onClose, onCloseFocus }: { id: string; at: { x: number; y: number }; onClose(): void; onCloseFocus(): void }) {
  return <ContextMenu at={at} entries={[{ heading: 'Export' }, ...useExportEntries(id)]} label="Export" onClose={onClose} onCloseFocus={onCloseFocus} />;
}
