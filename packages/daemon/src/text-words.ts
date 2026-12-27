// The small words the daemon, the app and the CLI all write the same way: a count with its noun, a list of names, how long ago, a
// text cut short, the marks that turn text round, and a path with the home folder as `~`. Pure, no Node APIs, so the app's windows can load it.

/**
 * The bidi controls: unseen characters that turn round what is drawn after them. Real right-to-left writing needs none of
 * them to read properly, and the joiners that make some emoji are not among them.
 */
export const DIRECTION_MARKS = /[\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/gu;

export const withoutDirectionMarks = (text: string): string => text.replace(DIRECTION_MARKS, '');

/** `n` with its noun: `1 task`, `2 tasks`; `many` for an irregular plural (`1 entry`, `2 entries`). */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** `names` as a list in words: `a`, `a and b`, `a, b and c`. */
export function listed(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`;
}

/**
 * The ways a "how long ago" is written today:
 * - `inbox`: `just now`, `4 min ago`, `2 h ago`, `3 d ago`.
 * - `device`: `now`, `4 min ago`, `2 h ago`, `3 days ago`.
 * - `short`: `now`, `4 min`, `2 h`, `3 d`, for a row's corner (a caller shows a date once it is old).
 */
export type AgoStyle = 'inbox' | 'device' | 'short';

/** How long ago `at` was at `now` (ms), whole minutes, hours and days, rounded down. */
export function ago(at: string, now: number, style: AgoStyle): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  const tail = style === 'short' ? '' : ' ago';
  if (minutes < 1) return style === 'inbox' ? 'just now' : 'now';
  if (minutes < 60) return `${minutes} min${tail}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h${tail}`;
  const days = Math.floor(hours / 24);
  return style === 'device' ? `${plural(days, 'day')} ago` : `${days} d${tail}`;
}

// Text cut short for a line, a label or a note: by the characters a reader sees (graphemes), so an emoji is never
// split into half a surrogate pair.

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** `text` as it is if it has at most `length` characters, else its first ones and an ellipsis, `length` in all. */
export function cutText(text: string, length: number): string {
  // A string has at least as many UTF-16 units as characters: one that short fits without segmenting it.
  if (text.length <= length) return text;
  const characters = Array.from(graphemes.segment(text), (segment) => segment.segment);
  if (characters.length <= length) return text;
  return `${characters.slice(0, Math.max(0, length - 1)).join('').trimEnd()}…`;
}

/** `path` with the home folder (`home`) written as `~`; as it is outside it, or with no home known. */
export function tildify(path: string, home: string | undefined): string {
  if (home === undefined) return path;
  if (path === home) return '~';
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** What a caught `error` says: an error's message, or the value thrown in words. */
export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** `text` with only its A to Z lower-cased, as SQLite's NOCASE compares names. */
export const asciiFolded = (text: string): string => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/** `text` on one line: each run of white space in it made one space, and none left at its ends. */
export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The first line of `text` with words on it, trimmed; '' for none. */
export const firstLine = (text: string): string => text.split('\n').find((line) => line.trim() !== '')?.trim() ?? '';

/** The last line of `text` with words on it, trimmed; '' for none. */
export const lastLine = (text: string): string => text.split('\n').findLast((line) => line.trim() !== '')?.trim() ?? '';

/** `text` as it goes in a line of a log or a message: quoted and escaped if it holds a control character, so it can never write a line of its own. */
export function inLine(text: string): string {
  // eslint-disable-next-line no-control-regex -- finding control characters is the point
  if (!/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text)) return text;
  // JSON.stringify leaves DEL, the C1 controls (U+0085 among them) and U+2028/2029 as they are; a log reader may take
  // some of them for a line break.
  return JSON.stringify(text).replace(/[\u007f-\u009f\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
