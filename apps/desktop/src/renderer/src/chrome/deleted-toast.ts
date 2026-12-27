import { errorMessage } from '../../../shared/errors';
import type { BoardHistory } from '../board/editing/use-history';
import { keyText } from '../keys/registry';
import type { ToastOptions } from '../ui';

/** What a delete the daemon holds for a while says: `Deleted <name>`, with the Undo that puts it back. */
export interface Deleted {
  /** Its own, so a second delete keeps the first one's Undo. */
  id: string;
  name: string;
  /** How long the daemon holds it, and so how long the Undo shows. */
  heldMs: number;
  /** Puts it back, by the undo its delete returned: its name once it is, if that may have changed. */
  putBack(): Promise<string | void>;
  /** The board's history, when ⌘Z presses this Undo too: the message then shows the key. */
  undoKey?: Pick<BoardHistory, 'holdUndo' | 'dropUndo'> | undefined;
}

/** Says that `deleted` was deleted, with an Undo while there is time, and then what came of the Undo. */
export function showDeleted(toasts: { show(options: ToastOptions): unknown }, { id, name, heldMs, putBack, undoKey }: Deleted): void {
  const press = () => {
    undoKey?.dropUndo(id);
    void putBack().then(
      (back) => toasts.show({ id, tone: 'success', message: `Put back ${back ?? name}` }),
      (error: unknown) => toasts.show({ id, tone: 'error', message: `Could not put back ${name}: ${errorMessage(error)}` }),
    );
  };
  undoKey?.holdUndo({ id, heldMs, press });
  const shortcut = undoKey === undefined ? {} : { shortcut: keyText('edit.undo') };
  toasts.show({ id, tone: 'success', message: `Deleted ${name}`, lingerMs: heldMs, action: { label: 'Undo', onClick: press, ...shortcut } });
}

/** Says that a tile whose Undo had run out was kept after all, and why: in place of the message that said it was deleted. */
export function showKept(toasts: { show(options: ToastOptions): unknown }, { id, name, reason }: { id: string; name: string; reason: string }): void {
  toasts.show({ id, tone: 'error', message: `Kept ${name}: ${reason}` });
}
