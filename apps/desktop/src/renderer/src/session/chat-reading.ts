// Where a reader is in a chat, for the chat that takes its place: one that changes side is drawn afresh, in another
// width, so the place is the row being read and not how far down it was scrolled. Kept by agent, for as long as one of
// its chats is drawn: a chat opened again later starts at its end.

/** A row of the chat as its place is read, and what holds the rows: elements, in the app. */
interface Row {
  getAttribute(name: string): string | null;
  getBoundingClientRect(): { top: number; height: number };
}
export interface Rows {
  scrollTop: number;
  offsetHeight: number;
  getBoundingClientRect(): { top: number; height: number };
  querySelectorAll(selector: string): Iterable<Row>;
}

/** The row at the top of the chat's box: the times it carries, which of the rows that carry the same it is, and how far into it the box starts. */
export interface Reading {
  at: string;
  nth: number;
  /** The share of the row's height above the box, and the pixels past that: a gap after it, or (negative) before the first row. */
  share: number;
  past: number;
}

/** How many of the window's pixels one of the chat's own takes: a tile expanded on the board is drawn at its zoom. */
export const scaleOf = (log: Pick<Rows, 'offsetHeight'> & { getBoundingClientRect(): { height: number } }) =>
  (log.offsetHeight > 0 && log.getBoundingClientRect().height / log.offsetHeight) || 1;

const timesOf = (row: Row) => row.getAttribute('data-at') ?? '';
/** One that isn't drawn has no height. */
const isDrawn = (row: Row) => row.getBoundingClientRect().height > 0;
const rowsOf = (log: Rows) => [...log.querySelectorAll('[data-at]')];

/** Reads the place. It measures rows from the end of the chat up to the one being read, so not while the chat scrolls. */
export function readingOf(log: Rows): Reading | undefined {
  const edge = log.getBoundingClientRect().top;
  const rows = rowsOf(log);
  // The innermost, as a row comes after the one it is in.
  const row = rows.findLast((each) => each.getBoundingClientRect().top <= edge && isDrawn(each)) ?? rows.find(isDrawn);
  if (row === undefined) return undefined;
  const box = row.getBoundingClientRect();
  const at = timesOf(row);
  const above = edge - box.top;
  const share = Math.min(1, Math.max(0, above / box.height));
  return {
    at,
    nth: rows.filter((each) => timesOf(each) === at && isDrawn(each)).indexOf(row),
    share,
    past: (above - share * box.height) / scaleOf(log),
  };
}

/** Scrolls the chat to where `reading` was. False when it no longer has the row, nor a folded run that stands for it. */
export function backTo(log: Rows, { at, nth, share, past }: Reading): boolean {
  const rows = rowsOf(log);
  const same = rows.filter((row) => timesOf(row) === at && isDrawn(row))[nth];
  const row = same ?? rows.find((other) => timesOf(other).split(' ').includes(at.split(' ')[0]!) && isDrawn(other));
  if (row === undefined) return false;
  const scale = scaleOf(log);
  const box = row.getBoundingClientRect();
  const down = same === undefined ? 0 : share * box.height + past * scale;
  const moved = (box.top + down - log.getBoundingClientRect().top) / scale;
  // Already there, but for rounding.
  if (Math.abs(moved) >= 1) log.scrollTop += moved;
  return true;
}

interface Kept {
  /** How many chats of the agent are drawn in this window. */
  chats: number;
  reading?: Reading;
}
const kept = new Map<string, Kept>();

/** Where the reader of an agent's chat is; undefined at its end, which it follows. */
export interface KeptReading {
  get(): Reading | undefined;
  set(reading: Reading | undefined): void;
}

export const keptReading = (sessionId: string): KeptReading => ({
  get: () => kept.get(sessionId)?.reading,
  set: (reading) => {
    const chat = kept.get(sessionId);
    if (chat) chat.reading = reading;
  },
});

/** Counts a chat of the agent as drawn until the returned call. The place goes with the last, unless another takes over at once. */
export function holdReading(sessionId: string): () => void {
  const chat = kept.get(sessionId) ?? { chats: 0 };
  kept.set(sessionId, chat);
  chat.chats += 1;
  return () => {
    chat.chats -= 1;
    setTimeout(() => {
      if (chat.chats === 0 && kept.get(sessionId) === chat) kept.delete(sessionId);
    });
  };
}
