import type { Element, ElementContent } from 'hast';

/** Markdown's punctuation that could start a span, a link or an HTML tag in a cell, and `|`, which would end it: each written with a backslash. */
const PUNCTUATION = /[\\`*_[\]<>|~&!]/g;

/** Words as Markdown text: on one line, every character that means something to Markdown escaped. */
export const escapedText = (text: string): string => text.replace(/\s+/g, ' ').replace(PUNCTUATION, '\\$&');

/**
 * A table cell's Markdown, from the HTML tree it was drawn from: inline code, links, emphasis, strikethrough and images
 * written back as Markdown, the words between them escaped, all on one line. A `|` anywhere, inside a code span too, is
 * written `\|`, so the cell stays one cell.
 */
function cellMarkdown(cell: Element): string {
  return inline(cell.children).trim();
}

/** The cells of a table as Markdown, its head row and its body's rows, in the order they were written. */
export function tableMarkdownCells(table: Element): { head: string[]; rows: string[][] } {
  const [head, body] = elementsIn(table.children);
  const cellsOf = (row: Element): string[] => elementsIn(row.children).map(cellMarkdown);
  const headRow = head === undefined ? undefined : elementsIn(head.children)[0];
  return { head: headRow === undefined ? [] : cellsOf(headRow), rows: body === undefined ? [] : elementsIn(body.children).map(cellsOf) };
}

const elementsIn = (nodes: readonly ElementContent[]): Element[] => nodes.filter((node): node is Element => node.type === 'element');

function inline(nodes: readonly ElementContent[]): string {
  return nodes.map(written).join('');
}

function written(node: ElementContent): string {
  if (node.type === 'text') return escapedText(node.value);
  if (node.type !== 'element') return '';
  const inner = inline(node.children);
  switch (node.tagName) {
    case 'code':
      return codeSpan(textOf(node));
    case 'a': {
      const href = String(node.properties.href ?? '');
      // A link within the page (a footnote's mark) leads nowhere once pasted: its words alone.
      return href.startsWith('#') ? inner : `[${inner}](${destination(href)})`;
    }
    case 'strong':
      return `**${inner}**`;
    case 'em':
      return `*${inner}*`;
    case 'del':
      return `~~${inner}~~`;
    case 'img':
      return `![${escapedText(String(node.properties.alt ?? ''))}](${destination(String(node.properties.src ?? ''))})`;
    case 'br':
      return ' ';
    case 'input':
      return '';
    default:
      return inner;
  }
}

const textOf = (node: ElementContent): string => (node.type === 'text' ? node.value : node.type === 'element' ? node.children.map(textOf).join('') : '');

/** A code span: fenced by one more backtick than its longest run, padded if it starts or ends with one, its pipes escaped. */
function codeSpan(code: string): string {
  const text = code.replace(/\s+/g, ' ');
  const fence = '`'.repeat(Math.max(0, ...[...text.matchAll(/`+/g)].map(([run]) => run.length)) + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text.replaceAll('|', '\\|')}${pad}${fence}`;
}

/** A link's address: in angle brackets when it holds a space or a bracket, its pipes escaped. */
function destination(url: string): string {
  const escaped = url.replaceAll('|', '%7C');
  return /[\s()<>]/.test(escaped) ? `<${escaped.replace(/[<>]/g, (bracket) => encodeURIComponent(bracket))}>` : escaped;
}
