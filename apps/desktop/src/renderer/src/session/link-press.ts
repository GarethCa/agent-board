import type { IBufferRange, Terminal } from '@xterm/xterm';
import type { FreshLinks } from './link-refresh';

/** Opens a link as the button is let go. False where that click opens nothing. */
type Open = (event: MouseEvent) => boolean | void;

/** How far the pointer may move between a press and its release, in px, and still click rather than drag. */
const CLICK_SLOP = 4;

/** A mouse report (SGR, the only kind sent on as text) of a button, or of a move with one held; never the wheel's. */
// eslint-disable-next-line no-control-regex
const BUTTON_REPORT = /^\x1b\[<(\d+);\d+;\d+([Mm])$/;
const WHEEL = 64;

/** Opens a terminal's links on a click, as it says which is under the pointer. */
export interface LinkPresses {
  /**
   * The pointer is on the link at `range` (buffer cells, 1-based, its end inclusive), which `open` opens. With `plain`,
   * a plain click opens it too: one with no key held, no drag, no text selected before it, and no word selected by it (a
   * double-click).
   */
  hover(range: IBufferRange, open: Open, plain?: boolean): void;
  /** The pointer is on no link. */
  leave(): void;
  /** Whether `data`, which the terminal has for its program, is kept back: a report of a click that may open a link. */
  holds(data: string): boolean;
  dispose(): void;
}

/** A link and the cells of the screen it was found at, counted along the rows from 0. */
interface ShownLink {
  open: Open;
  plain: boolean;
  first: number;
  last: number;
  /** It may not be what is on the screen: some of its rows were drawn again, not all, or it was come upon in a drag. */
  stale: boolean;
}

/** A press on a link a plain click opens. */
interface PlainPress {
  x: number;
  y: number;
  /** Let go now, it is a plain click. */
  click: boolean;
  /** It is the second or later of a double-click whose first opened the link. */
  repeat: boolean;
  /**
   * It is a single press that extends no selection, so what is selected by a release this near it is a slip: xterm
   * selects a character as soon as the pointer crosses the middle of its cell.
   */
  slip: boolean;
  /** Its reports, kept from the program until it is known whether it opens the link. */
  reports: string[];
}

/** Whether a key that changes what a click means is held in `event`: a plain click has none. */
export const keyHeld = (event: MouseEvent): boolean => event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;

/**
 * Opens the link the main button was pressed on as it is let go, still on the cells the link had. Make it once the
 * terminal is open.
 *
 * xterm opens a link only if it finds the same one there at the release. A full-screen program hears the press, as the
 * terminal reports the mouse, and may draw the row again before the release: blanked first, drawn in part or moved up
 * by output, the link is gone or another by then, and xterm opened nothing.
 *
 * A program that has the mouse hears a click on a link too, and might open it as well or act on what is under it. On a
 * link a plain click opens, its reports wait: a click that opens the link is ours alone, and any other press goes to
 * the program whole, through `send`, once it is let go or becomes a drag.
 */
export function linkPresses(
  terminal: Pick<Terminal, 'element' | 'cols' | 'rows' | 'buffer' | 'onRender' | 'hasSelection' | 'clearSelection'>,
  fresh: Pick<FreshLinks, 'look'>,
  send: (data: string) => void,
): LinkPresses {
  const root = terminal.element;
  const screen = root?.querySelector('.xterm-screen');
  if (!root || !screen) return { hover() {}, leave() {}, holds: () => false, dispose() {} };
  const page = root.ownerDocument;
  let under: ShownLink | undefined;
  let pressed: ShownLink | undefined;
  /** A button is held. xterm then answers from the links it had on the row, though the row was drawn again. */
  let held = false;
  let plainPress: PlainPress | undefined;
  /** The last click opened a link on its own, so the rest of a double-click opens nothing more. */
  let clicked = false;
  /** The release being heard is of a click that is ours alone. */
  let dropRelease = false;
  /** The press isn't a click of ours: its program has what was kept from it. */
  const passOn = () => {
    plainPress?.reports.forEach(send);
    plainPress = undefined;
  };
  const cellAt = ({ clientX, clientY }: MouseEvent) => {
    const { left, top, width, height } = screen.getBoundingClientRect();
    const column = Math.min(Math.max(Math.floor(((clientX - left) / width) * terminal.cols), 0), terminal.cols - 1);
    return Math.floor(((clientY - top) / height) * terminal.rows) * terminal.cols + column;
  };
  // xterm looks for the link again itself once it has drawn all its rows, not once it has drawn some of them.
  const rendered = terminal.onRender(({ start, end }) => {
    if (under === undefined) return;
    const top = Math.max(Math.floor(under.first / terminal.cols), 0);
    const bottom = Math.floor(under.last / terminal.cols);
    if (start <= bottom && end >= top && (start > top || end < bottom)) under.stale = true;
  });
  const down = (event: MouseEvent) => {
    pressed = undefined;
    passOn();
    dropRelease = false;
    if (event.composedPath().includes(root)) {
      const shown = under;
      fresh.look(event);
      // Output is read before it is drawn: a link the look finds gone may still be on the screen, where it was pressed.
      if (event.button === 0) pressed = under ?? (shown?.stale ? undefined : shown);
      if (pressed?.plain) {
        const repeat = clicked && event.detail > 1;
        // The terminal hasn't heard the press yet, which clears its selection.
        const selected = terminal.hasSelection();
        const click = !repeat && !keyHeld(event) && !selected;
        const slip = event.detail === 1 && !(event.shiftKey && selected);
        plainPress = { x: event.clientX, y: event.clientY, click, repeat, slip, reports: [] };
      }
    }
    clicked = false;
    held = true;
  };
  const dragged = ({ clientX, clientY }: MouseEvent, { x, y }: PlainPress) => Math.hypot(clientX - x, clientY - y) > CLICK_SLOP;
  const move = (event: MouseEvent) => {
    if (plainPress !== undefined && dragged(event, plainPress)) passOn();
  };
  const up = (event: MouseEvent) => {
    held = event.buttons !== 0;
    if (event.button !== 0 || pressed === undefined) return;
    const { open, plain, first, last } = pressed;
    pressed = undefined;
    const at = cellAt(event);
    const onLink = event.composedPath().includes(root) && at >= first && at <= last;
    if (!plain) {
      if (onLink) open(event);
      return;
    }
    const press = plainPress !== undefined && !dragged(event, plainPress) ? plainPress : undefined;
    const repeat = press?.repeat === true && !keyHeld(event);
    const opens = keyHeld(event) || (press?.click === true && (press.slip || !terminal.hasSelection()));
    const ours = onLink && (repeat || (opens && open(event) !== false));
    clicked = ours && !keyHeld(event);
    // Left there, it would make the next click one that only clears a selection.
    if (press?.slip === true && (ours || !keyHeld(event)) && terminal.hasSelection()) terminal.clearSelection();
    if (ours && press !== undefined) {
      plainPress = undefined;
      dropRelease = true;
    } else passOn();
  };
  // On the page, so that a press let go outside the terminal is over too.
  page.addEventListener('mousedown', down, { capture: true });
  page.addEventListener('mousemove', move, { capture: true });
  page.addEventListener('mouseup', up, { capture: true });
  return {
    hover({ start, end }, open, plain = false) {
      const cell = ({ x, y }: IBufferRange['start']) => (y - 1 - terminal.buffer.active.viewportY) * terminal.cols + x - 1;
      under = { open, plain, first: cell(start), last: cell(end), stale: held };
    },
    leave() {
      under = undefined;
    },
    holds(data) {
      const report = plainPress === undefined && !dropRelease ? null : BUTTON_REPORT.exec(data);
      if (report === null || Number(report[1]) >= WHEEL) return false;
      if (plainPress !== undefined) {
        plainPress.reports.push(data);
        return true;
      }
      if (report[2] !== 'm') return false;
      dropRelease = false;
      return true;
    },
    dispose() {
      rendered.dispose();
      page.removeEventListener('mousedown', down, { capture: true });
      page.removeEventListener('mousemove', move, { capture: true });
      page.removeEventListener('mouseup', up, { capture: true });
    },
  };
}
