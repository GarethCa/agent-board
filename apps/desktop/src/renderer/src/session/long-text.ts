// How long a message is, guessed from its text: before it is drawn, and for what depends on its length and not its width.

/** Past this many lines a message of the user's own folds, with Show all. */
export const OWN_LINES = 16;

/** About how many characters fill a line of a chat, for a long line to count as the lines it wraps to. */
const LINE_CHARS = 56;

/** A message no longer than this, on one line, can stand as a heading. */
const SHORT_CHARS = 160;

/** Whether `text` runs past `lines`: by its lines, or by one line long enough to wrap past them. */
export function isLong(text: string, lines: number): boolean {
  return text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / LINE_CHARS)), 0) > lines;
}

/** Less than any line is tall, and more than a heading's letters reach below a line set tight. */
const UNDER_A_LINE = 8;

/** Whether a folded message hides a line, and not only the foot of the letters on its last one. */
export function hidesLines(box: { scrollHeight: number; clientHeight: number }): boolean {
  return box.scrollHeight - box.clientHeight > UNDER_A_LINE;
}

/** Whether `text` is a line or two: a question or an instruction, not a page of them. */
export function isShort(text: string): boolean {
  const said = text.trim();
  return said.length <= SHORT_CHARS && !said.includes('\n');
}
