// A line of Markdown as the words it shows, for a name made from it: an agent's tile from its prompt, a whiteboard's
// note or Markdown block in the history.

/** How much of a line is read: a name is far shorter, and the marks' expressions slow badly on a very long line. */
const READ = 1_000;
/** A line that draws no words: a code fence, with or without its language, or a rule. */
const NO_WORDS = /^\s*(?:(?:`{3,}|~{3,})[^`]*|([-*_])(?:\s*\1){2,}\s*)$/;
/** A heading's, quote's or list item's mark; a list item's task box goes with it. */
const BLOCK_MARK = /^\s*(?:#{1,6}(?:\s+|$)|>\s*|(?:[-*+]|\d+[.)])(?:\s+(?:\[[ xX]\]\s+)?|$))/;

/** The marks a sticky note draws as formatting at a line's start: a heading's, which its name drops too, and a list item's. */
const NOTE_MARK = /^\s*(?:#{1,6}|[-*+]|\d+[.)])\s+/;

/**
 * `line` without its Markdown: empty when it shows no words. A code span keeps what is in it, and underscores inside a
 * word (`snake_case`) are the word's own, and kept. Only the start of a very long line is read.
 *
 * A sticky note draws less than Markdown (the app's `sticky-text.ts`): for one, `>`, `~~`, a task box, a lone backtick,
 * a line of marks alone and a link that isn't https are all words, and kept.
 */
export function plainMarkdownLine(whole: string, { note = false } = {}): string {
  // A NUL holds a code span's place below, so one of the line's own would stand for a span too.
  const line = whole.slice(0, READ).replaceAll('\0', '');
  if (!note && NO_WORDS.test(line)) return '';
  const code: string[] = [];
  return line
    .replace(note ? NOTE_MARK : BLOCK_MARK, '')
    .replace(note ? /(`)([^`]+)`/g : /(`+)(.+?)\1/g, (_span, _ticks, inside: string) => `\0${code.push(inside) - 1}\0`)
    .replace(note ? /\[([^\]]+)\]\(https:\/\/[^\s)]+\)/g : /!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+/g, (ticks) => (note ? ticks : ''))
    .replace(note ? /(\*\*|__)(.+?)\1/g : /(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1$2')
    .replace(/(^|[^\w])_(?!\s)([^_]+?)_(?!\w)/g, '$1$2')
    .replace(/\0(\d+)\0/g, (held, n: string) => code[Number(n)] ?? held);
}
