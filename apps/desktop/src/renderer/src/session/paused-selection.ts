import type { Terminal } from '@xterm/xterm';

type Point = [number, number] | undefined;

/** The fields of xterm's render service the patch reads and writes. */
interface RenderService {
  _isPaused: boolean;
  _needsFullRefresh: boolean;
  _needsSelectionRefresh: boolean;
  _selectionState: { start: Point; end: Point; columnSelectMode: boolean };
  handleSelectionChanged(start: Point, end: Point, columnSelectMode: boolean): void;
}

/**
 * Holds a terminal's selection redraws while it is out of view, as xterm already holds its row redraws.
 *
 * xterm pauses drawing while its screen doesn't show, and draws every row once it shows again; a selection change still
 * reaches its renderer at once. That fires each time the terminal scrolls, so with output arriving it redraws every row.
 * In a terminal hidden under an agent's chat view, the DOM renderer measures each glyph at no width, keeps none of those
 * measures, and so lays the page out again for every cell: seconds a frame with a few chats open.
 *
 * Paused, the change is kept where xterm keeps it and drawn, with every row, as the terminal shows. Needs the terminal
 * to be open; xterm is pinned, as this reaches into its internals.
 */
export function holdSelectionWhilePaused(terminal: Terminal): void {
  const service = (terminal as unknown as { _core?: { _renderService?: RenderService } })._core?._renderService;
  if (service === undefined) {
    // xterm moved its internals (an upgrade): hidden terminals redraw for every scroll again. paused-selection.test.ts pins the shape.
    console.warn('paused-selection: xterm has no _core._renderService; a hidden terminal redraws its selection as it scrolls');
    return;
  }
  const draw = service.handleSelectionChanged.bind(service);
  service.handleSelectionChanged = (start, end, columnSelectMode) => {
    if (!service._isPaused) {
      draw(start, end, columnSelectMode);
      return;
    }
    // Kept as xterm keeps it, in place, for its own unpause to draw.
    service._selectionState.start = start;
    service._selectionState.end = end;
    service._selectionState.columnSelectMode = columnSelectMode;
    service._needsSelectionRefresh = true;
    service._needsFullRefresh = true;
  };
}
