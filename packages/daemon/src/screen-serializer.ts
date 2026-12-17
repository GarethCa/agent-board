import type xtermHeadless from '@xterm/headless';
import xtermSerialize from '@xterm/addon-serialize';

/** The longest address kept behind a link, in characters. A longer one opens until its pane is filled again. */
const MAX_LINK_CHARS = 2048;

/** The most characters one row's addresses may add to a saved screen. */
const MAX_ROW_LINK_CHARS = 16_384;

/**
 * The most characters a whole saved screen's addresses may add to it. Each row of a link repeats its address, so a
 * little output can link thousands of rows, and the daemon writes the screen out again and again as a session works.
 */
export const MAX_SCREEN_LINK_CHARS = 1_000_000;

type Line = xtermHeadless.IBufferLine;
type Cell = xtermHeadless.IBufferCell;
type SerializeOptions = Parameters<xtermSerialize.SerializeAddon['serialize']>[0];

/** A terminal's screen as the data that draws it again. */
export interface ScreenSerializer {
  serialize(options?: SerializeOptions): string;
}

/** A row's links: the address opened at a cell, and the cells a link ends on. */
interface RowLinks {
  opens: Map<number, string>;
  closes: Set<number>;
  /** How many characters its addresses take. */
  chars: number;
}

/** What xterm keeps behind its public types: a cell's link, and the address of each link. */
interface LinkedCell {
  hasExtendedAttrs(): number | boolean;
  extended: { urlId: number };
}
interface LinkStore {
  _core?: { _oscLinkService?: { getLinkData(id: number): { uri: string } | undefined } };
}

/**
 * The serializer for `terminal`'s screen, which keeps the address behind each link. The addon alone drops them (OSC 8),
 * so a pane filled from a saved screen showed a link's label with nothing to open.
 *
 * The addon reads the screen through the terminal it is given, so it is given one whose linked cells carry their OSC 8
 * sequences: one link for each run of cells on a row, as Claude Code writes them.
 */
export function serializerOf(terminal: xtermHeadless.Terminal): ScreenSerializer {
  const store = terminal as unknown as LinkStore;
  // The address of each link met in this save: the same one is often on every row.
  const addresses = new Map<number, string | undefined>();
  const addressOf = (id: number): string | undefined => {
    if (!addresses.has(id)) {
      const uri = store._core?._oscLinkService?.getLinkData(id)?.uri;
      // A control character could end the sequence early.
      addresses.set(id, uri === undefined || uri.length > MAX_LINK_CHARS || /\p{Cc}/u.test(uri) ? undefined : uri);
    }
    return addresses.get(id);
  };
  // The links of each linked row read in this pass, in the order read: the scrollback's oldest first, what shows last.
  const rows = new Map<string, RowLinks>();
  let chars = 0;
  // The rows that keep their links, once there are too many to keep them all.
  let kept: Set<string> | undefined;
  // The cells carrying a link's sequence: the addon reads into the same few cells again and again.
  const marked = new WeakSet<Cell>();

  const linksAt = (key: string, line: Line, nullCell: () => Cell): RowLinks | undefined => {
    if (kept !== undefined && !kept.has(key)) return undefined;
    let links = rows.get(key);
    if (links === undefined) {
      links = rowLinks(line, nullCell(), addressOf);
      rows.set(key, links);
      chars += links.chars;
    }
    // Past the limit this pass only counts: its text is thrown away.
    return kept === undefined && chars > MAX_SCREEN_LINK_CHARS ? undefined : links;
  };
  const withLinks = (buffer: xtermHeadless.IBuffer): xtermHeadless.IBuffer =>
    Object.create(buffer, {
      getLine: {
        value: (y: number): Line | undefined => {
          const line = buffer.getLine(y);
          if (line === undefined) return undefined;
          let links: RowLinks | undefined | 'unread' = 'unread';
          return {
            isWrapped: line.isWrapped,
            length: line.length,
            translateToString: (...args) => line.translateToString(...args),
            getCell(x, into) {
              // Set back rather than deleted, which would leave the cell slow to read for the rest of the screen.
              if (into !== undefined && marked.delete(into)) into.getChars = (Object.getPrototypeOf(into) as Cell).getChars;
              const cell = line.getCell(x, into);
              if (cell === undefined || linkOf(cell) === 0) return cell;
              if (links === 'unread') links = linksAt(`${buffer.type} ${y}`, line, () => buffer.getNullCell());
              const address = links?.opens.get(x);
              const closes = links?.closes.has(x) === true;
              if (address === undefined && !closes) return cell;
              const text = `${address === undefined ? '' : `\x1b]8;;${address}\x1b\\`}${cell.getChars()}${closes ? '\x1b]8;;\x1b\\' : ''}`;
              cell.getChars = () => text;
              marked.add(cell);
              return cell;
            },
          };
        },
      },
    }) as xtermHeadless.IBuffer;
  const view = Object.create(terminal, {
    buffer: {
      get: () => {
        const { normal, alternate, active } = terminal.buffer;
        return { normal: withLinks(normal), alternate: withLinks(alternate), active };
      },
    },
  }) as xtermHeadless.Terminal;
  const addon = new xtermSerialize.SerializeAddon();
  addon.activate(view as unknown as Parameters<typeof addon.activate>[0]);

  return {
    serialize(options) {
      try {
        const screen = addon.serialize(options);
        if (chars <= MAX_SCREEN_LINK_CHARS) return screen;
        kept = newestWithin(rows, MAX_SCREEN_LINK_CHARS);
        return addon.serialize(options);
      } finally {
        addresses.clear();
        rows.clear();
        chars = 0;
        kept = undefined;
      }
    },
  };
}

/** The last of `rows` whose addresses fit in `limit` together. */
function newestWithin(rows: Map<string, RowLinks>, limit: number): Set<string> {
  const kept = new Set<string>();
  let chars = 0;
  for (const [key, links] of [...rows].reverse()) {
    chars += links.chars;
    if (chars > limit) break;
    kept.add(key);
  }
  return kept;
}

/** The link a cell is part of, or 0. */
function linkOf(cell: Cell | undefined): number {
  const linked = cell as unknown as LinkedCell | undefined;
  return linked !== undefined && linked.hasExtendedAttrs() ? linked.extended.urlId : 0;
}

/** Where the links on `line` start and end, read with `cell`. */
function rowLinks(line: Line, cell: Cell, addressOf: (id: number) => string | undefined): RowLinks {
  const links: RowLinks = { opens: new Map(), closes: new Set(), chars: 0 };
  let run: { id: number; first: number; last: number } | undefined;
  const close = () => {
    if (run === undefined) return;
    const { id, first, last } = run;
    run = undefined;
    const address = addressOf(id);
    if (address === undefined || links.chars + address.length > MAX_ROW_LINK_CHARS) return;
    links.chars += address.length;
    links.opens.set(first, address);
    links.closes.add(last);
  };
  for (let x = 0; x < line.length; x++) {
    const read = line.getCell(x, cell);
    const id = linkOf(read);
    // The second half of a wide character is part of the first.
    if (read?.getWidth() === 0 && run?.id === id) continue;
    if (run !== undefined && run.id !== id) close();
    if (id === 0 || read?.getChars() === '') close();
    else if (run === undefined) run = { id, first: x, last: x };
    else run.last = x;
  }
  close();
  return links;
}
