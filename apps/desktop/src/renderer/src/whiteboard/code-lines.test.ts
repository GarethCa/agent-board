import type { ElementContent } from 'hast';
import { describe, expect, it } from 'vitest';
import { codeLines, lineRange, MAX_LINES_DRAWN } from './code-lines';

const wordsOf = (nodes: readonly ElementContent[]): string => nodes.map((node) => (node.type === 'text' ? node.value : node.type === 'element' ? wordsOf(node.children) : '')).join('');
const classesOf = (nodes: readonly ElementContent[]): string[] => nodes.flatMap((node) => (node.type === 'element' ? [String(node.properties.className), ...classesOf(node.children)] : []));

describe('a snippet as its lines', () => {
  it('is highlighted in its language, or else in the one its path ends with', () => {
    expect(classesOf(codeLines({ source: 'const a = 1;', language: 'ts' }).lines[0]!)).toContain('hljs-keyword');
    expect(classesOf(codeLines({ source: 'const a = 1;', language: 'TypeScript' }).lines[0]!)).toContain('hljs-keyword');
    expect(classesOf(codeLines({ source: 'const a = 1;', language: '', path: 'src/pay.ts' }).lines[0]!)).toContain('hljs-keyword');
  });

  it('is plain in a language the app does not know', () => {
    expect(codeLines({ source: 'DISPLAY "HI".', language: 'cobol' }).lines).toEqual([[{ type: 'text', value: 'DISPLAY "HI".' }]]);
    expect(codeLines({ source: 'x', path: 'constructor' }).lines).toEqual([[{ type: 'text', value: 'x' }]]);
  });

  it('keeps every line whole, with its colour, when a comment runs over several', () => {
    const source = '/* one\n\n  three */ const a = 1;\n';
    const { lines } = codeLines({ source, language: 'ts' });
    expect(lines.map(wordsOf)).toEqual(['/* one', '', '  three */ const a = 1;']);
    expect(classesOf(lines[0]!)).toEqual(['hljs-comment']);
    expect(classesOf(lines[2]!)).toEqual(['hljs-comment', 'hljs-keyword', 'hljs-number']);
  });

  it('draws colours a few deep, and what is deeper plain, with every word there', () => {
    const source = '`${`${`${\n'.repeat(1_500);
    const { lines } = codeLines({ source, language: 'bash' });
    const depth = (nodes: readonly ElementContent[]): number => Math.max(0, ...nodes.map((node) => (node.type === 'element' ? 1 + depth(node.children) : 0)));
    expect(Math.max(...lines.map(depth))).toBe(12);
    expect(lines.map(wordsOf).join('\n')).toBe(source.slice(0, -1));
  });

  it('is plain when colouring it could hold up the window: a very long line, or a great deal of it', () => {
    const plain = (source: string, language: string) => codeLines({ source, language }).lines.flatMap(classesOf).length === 0;
    expect(plain('a'.repeat(64_000), 'ts')).toBe(true);
    expect(plain('"a '.repeat(21_000), 'bash')).toBe(true);
    expect(plain('`${'.repeat(20_000), 'ts')).toBe(true);
    expect(plain('const a = 1;\n'.repeat(1_300), 'ts')).toBe(true);
    expect(plain('$ echo ${a}\n'.repeat(400), 'shell')).toBe(true);
    expect(plain(`const a = '${'a'.repeat(500)}';`, 'ts')).toBe(true);
    expect(plain('<p>a</p>\n'.repeat(900), 'html')).toBe(true);
    expect(plain('<p>a</p>\n'.repeat(850), 'html')).toBe(false);
    expect(plain('<script>\n'.repeat(11), 'html')).toBe(true);
    expect(plain('<script>let a;</script>\n'.repeat(10), 'html')).toBe(false);
    expect(plain('const a = 1;\n'.repeat(1_200), 'ts')).toBe(false);
    expect(codeLines({ source: 'a'.repeat(64_000), language: 'ts' }).lines.map(wordsOf)).toEqual(['a'.repeat(64_000)]);
  });

  it('draws only so many lines of one that has more, and counts the rest', () => {
    const { lines, more } = codeLines({ source: 'x\n'.repeat(MAX_LINES_DRAWN + 5), language: 'ts' });
    expect(lines).toHaveLength(MAX_LINES_DRAWN);
    expect(more).toBe(5);
    expect(codeLines({ source: 'x' }).more).toBe(0);
  });
});

describe('the lines a snippet is of its file', () => {
  it('names the first and the last, or the one', () => {
    expect(lineRange('a\nb\nc', 41)).toBe('41–43');
    expect(lineRange('a\nb\n', 41)).toBe('41–42');
    expect(lineRange('a', 7)).toBe('7');
  });
});
