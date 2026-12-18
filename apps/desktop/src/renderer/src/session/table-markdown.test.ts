import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Element } from 'hast';
import { describe, expect, test } from 'vitest';
import { tableMarkdownCells } from './table-markdown';
import { markdownTable } from './table-sort';

/** The tree of the first table in some Markdown, as the chat's own parser builds it. */
function tableIn(markdown: string): Element {
  let found: Element | undefined;
  renderToStaticMarkup(
    createElement(ReactMarkdown, {
      remarkPlugins: [remarkGfm],
      components: {
        table: ({ node }) => {
          found ??= node;
          return null;
        },
      },
      children: markdown,
    }),
  );
  return found!;
}

/** A table of one column with these cells, written as Markdown, the copy of it, and that copy's cells as they read again. */
function copied(...cells: string[]): { cells: string[]; markdown: string; again: string[] } {
  const { head, rows } = tableMarkdownCells(tableIn(['| Cell |', '| --- |', ...cells.map((cell) => `| ${cell} |`)].join('\n')));
  const markdown = markdownTable(head, rows, [undefined]);
  const back = tableMarkdownCells(tableIn(markdown));
  return { cells: rows.map(([cell]) => cell!), markdown, again: back.rows.map(([cell]) => cell!) };
}

describe("a table cell's Markdown, for Copy", () => {
  test('keeps inline code, links, emphasis and strikethrough', () => {
    const { cells } = copied('`__init__.py`', '[docs](https://example.com/a)', '**bold** and *slanted*', '~~gone~~', '`**/*.ts`');
    expect(cells).toEqual(['`__init__.py`', '[docs](https://example.com/a)', '**bold** and *slanted*', '~~gone~~', '`**/*.ts`']);
  });

  test("escapes Markdown's punctuation in plain words, so __init__ stays words and not bold", () => {
    const { cells } = copied('\\_\\_init\\_\\_', '<div>', '1 * 2');
    expect(cells).toEqual(['\\_\\_init\\_\\_', '\\<div\\>', '1 \\* 2']);
  });

  test('a pipe stays in its cell, after a backslash too and inside code', () => {
    // Shown as a\|b, and as x | y and a\\|b in code.
    const { cells, again } = copied('a\\\\\\|b', '`x \\| y`', '`a\\\\\\|b`');
    expect(cells).toEqual(['a\\\\\\|b', '`x \\| y`', '`a\\\\\\|b`']);
    expect(again).toEqual(cells);
  });

  test('a footnote mark keeps its words, not a link to a page that will not be there', () => {
    const { head, rows } = tableMarkdownCells(tableIn('| Cell |\n| --- |\n| x[^1] |\n\n[^1]: A note.'));
    expect(head).toEqual(['Cell']);
    expect(rows).toEqual([['x1']]);
  });

  test('a code span with backticks in it is fenced by a longer run', () => {
    expect(copied('`` a`b ``').cells).toEqual(['``a`b``']);
  });

  test('reads back as the same cells, whatever they hold', () => {
    const { cells, again } = copied('`__init__.py`', '[a link](https://example.com/x_y)', 'C:\\\\dir\\\\', '**/*.ts', '<div>', '名前', '');
    expect(again).toEqual(cells);
  });
});
