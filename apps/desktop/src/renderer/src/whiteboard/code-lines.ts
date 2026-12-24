// A code card's source as the lines it draws. No React here, so it is unit-tested.
import type { ElementContent } from 'hast';
import type { WhiteboardBlockData } from '@agent-board/daemon/protocol';
import { highlighted } from '../session/highlight';

/** The most lines a card draws: a source of nothing but line breaks could be tens of thousands. */
export const MAX_LINES_DRAWN = 2_000;

const sourceLines = (source: string): string[] => source.replace(/\n$/, '').split('\n');

/** The language to highlight in: the one named, or else the one the path ends with. */
const languageOf = ({ language = '', path = '' }: Pick<WhiteboardBlockData, 'language' | 'path'>): string => (language || (/\.(\w+)$/.exec(path)?.[1] ?? '')).toLowerCase();

/** How deep colours go in one another before what is inside is drawn plain: each line repeats all it is in. */
const MAX_DEPTH = 12;

/** The words in `nodes`. No recursion: a source can be written to go thousands deep. */
function wordsOf(nodes: readonly ElementContent[]): string {
  let words = '';
  const left = [...nodes].reverse();
  for (let node = left.pop(); node !== undefined; node = left.pop()) {
    if (node.type === 'text') words += node.value;
    else if (node.type === 'element') for (let at = node.children.length - 1; at >= 0; at--) left.push(node.children[at]!);
  }
  return words;
}

/** `nodes` cut at their line breaks, an element that runs over several lines in each of them. */
function cut(nodes: readonly ElementContent[], depth = 1): ElementContent[][] {
  const lines: ElementContent[][] = [[]];
  for (const node of nodes) {
    const parts: ElementContent[][] =
      node.type === 'text'
        ? node.value.split('\n').map((value) => (value === '' ? [] : [{ type: 'text', value }]))
        : node.type === 'element'
          ? cut(depth < MAX_DEPTH ? node.children : [{ type: 'text', value: wordsOf(node.children) }], depth + 1).map((children) => (children.length === 0 ? [] : [{ ...node, children }]))
          : [[]];
    lines.at(-1)!.push(...parts[0]!);
    lines.push(...parts.slice(1));
  }
  return lines;
}

/** The lines a card draws of its source, highlighted unless that is too much, and how many `more` it has than are drawn. */
export function codeLines(data: WhiteboardBlockData): { lines: ElementContent[][]; more: number } {
  const all = sourceLines(data.source);
  const drawn = all.slice(0, MAX_LINES_DRAWN);
  const text = drawn.join('\n');
  const nodes: ElementContent[] = highlighted(languageOf(data), text) ?? [{ type: 'text', value: text }];
  return { lines: cut(nodes), more: all.length - drawn.length };
}

/** "41–49": where in its file a snippet that starts at line `from` is. */
export function lineRange(source: string, from: number): string {
  const last = from + sourceLines(source).length - 1;
  return last === from ? `${from}` : `${from}–${last}`;
}
