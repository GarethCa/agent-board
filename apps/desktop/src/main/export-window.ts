// The hidden window an export is drawn in, apart from Electron: it is handed its sheet, answers once, and is closed
// whatever comes of it, so its rules are tested with a fake.
import type { SheetToDraw } from '../shared/whiteboard-export';

/** How long the window may take to draw a sheet, and more for each Mermaid diagram on it: they are drawn one at a time. */
export const DRAW_MS = 60_000;
export const DIAGRAM_MS = 6_000;

export interface HiddenWindow {
  /** Its contents' id, which its calls come from. */
  id: number;
  /** Calls `gone` if its page's process ends. */
  onGone(gone: () => void): void;
  close(): void;
}

export function createSheetDrawer(open: () => HiddenWindow) {
  const drawing = new Map<number, { sheet: SheetToDraw; answer(drawn: unknown): void }>();
  const own = (id: number) => {
    const found = drawing.get(id);
    if (found === undefined) throw new Error('this window draws no export');
    return found;
  };
  return {
    /** Draws `sheet` in a window of its own, and gives its answer as it came. Rejects, in words for the user, when it can't, and once `signal` says it is not wanted. */
    async draw(sheet: SheetToDraw, signal?: AbortSignal): Promise<unknown> {
      signal?.throwIfAborted();
      const window = open();
      let timer: NodeJS.Timeout | undefined;
      let stop = () => {};
      try {
        return await new Promise((resolve, reject) => {
          drawing.set(window.id, { sheet, answer: resolve });
          stop = () => reject(signal!.reason as Error);
          signal?.addEventListener('abort', stop);
          timer = setTimeout(() => reject(new Error('It took too long to draw. Try one section, or a selection.')), DRAW_MS + DIAGRAM_MS * sheet.view.items.filter(({ kind }) => kind === 'mermaid').length);
          window.onGone(() => reject(new Error('It is too big to draw. Try one section, or a selection.')));
        });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        drawing.delete(window.id);
        window.close();
      }
    },
    /** The sheet window `id` is to draw. */
    sheetOf: (id: number): SheetToDraw => own(id).sheet,
    /** What window `id` drew. */
    answer: (id: number, drawn: unknown): void => own(id).answer(drawn),
  };
}
