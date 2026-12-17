import type { Terminal } from '@xterm/xterm';

/** What draws cells in xterm's DOM renderer: rows, and a link's rows as its underline comes and goes. */
interface DomRenderer {
  renderRows(start: number, end: number): void;
  _setCellUnderline(...link: unknown[]): void;
}

/** The fields of xterm's render service the gate reads and wraps. */
interface RenderService {
  _isPaused: boolean;
  _renderer: { value?: object };
  setRenderer(renderer: object): void;
  refreshRows(start: number, end: number): void;
}

/** Only the DOM renderer measures the page. The WebGL one asks for its redraws through the service, which holds them. */
function measuresPage(renderer: Partial<DomRenderer> | undefined): renderer is DomRenderer {
  return typeof renderer?._setCellUnderline === 'function' && typeof renderer.renderRows === 'function';
}

/** The terminal's render service, if all the gate needs of it is there. An open terminal starts on the DOM renderer. */
function knownService(terminal: Terminal): RenderService | undefined {
  const service = (terminal as unknown as { _core?: { _renderService?: Partial<RenderService> } })._core?._renderService;
  const known =
    typeof service?._isPaused === 'boolean' &&
    typeof service.setRenderer === 'function' &&
    typeof service.refreshRows === 'function' &&
    measuresPage(service._renderer?.value);
  return known ? (service as RenderService) : undefined;
}

/**
 * Keeps xterm's DOM renderer from drawing a terminal that doesn't show: in a tab behind another, under an agent's chat
 * view, parked out of the page, or out of view on the board. It draws every row as the terminal shows again.
 *
 * The renderer measures each glyph in the page and keeps only widths above 0. With no box every width is 0, so it lays
 * the page out again for each cell: seconds for one screen of text. xterm pauses a terminal out of view, but hears of it
 * a frame late, and a blur, a focus, a selection change (each scroll is one), a resize and a link's underline reach the
 * renderer paused or not. So the gate is where all of them draw, and asks the page itself whether the terminal has a box.
 *
 * A terminal on WebGL gets here too: giving up its context (another needs it, or the setting is turned off), xterm makes
 * it a DOM renderer and resizes that, which draws every row, hidden or not.
 *
 * Needs the terminal to be open; xterm is pinned, as this reaches into its internals. If any of them has moved, it warns
 * and leaves xterm to draw as it does: slow while hidden, but a terminal all the same.
 */
export function holdRedrawsWhileHidden(terminal: Terminal): void {
  const service = knownService(terminal);
  if (service === undefined) {
    console.warn("hidden-redraw: xterm's render service or DOM renderer has changed; a hidden terminal measures its cells each time it redraws");
    return;
  }
  const held = () => {
    if (!service._isPaused && terminal.element?.checkVisibility() !== false) return false;
    // Paused, xterm keeps this and draws every row as the terminal shows. Not paused yet, it asks again next frame: by then
    // xterm has noticed, or the terminal shows after all and is drawn.
    service.refreshRows(0, terminal.rows - 1);
    return true;
  };
  const gate = (renderer: object | undefined) => {
    if (!measuresPage(renderer)) return;
    const renderRows = renderer.renderRows.bind(renderer);
    const setCellUnderline = renderer._setCellUnderline.bind(renderer);
    renderer.renderRows = (start, end) => {
      if (!held()) renderRows(start, end);
    };
    renderer._setCellUnderline = (...link) => {
      if (!held()) setCellUnderline(...link);
    };
  };
  gate(service._renderer.value);
  // Each time a terminal gives up WebGL it gets a new DOM renderer.
  const setRenderer = service.setRenderer.bind(service);
  service.setRenderer = (renderer) => {
    gate(renderer);
    setRenderer(renderer);
  };
}
