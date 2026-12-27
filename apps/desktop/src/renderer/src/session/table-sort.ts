// How a table in a chat message sorts and copies, by each cell's plain text.

import { oneLine } from '@agent-board/daemon/text-words';

export interface TableSort {
  column: number;
  direction: 'ascending' | 'descending';
}

/** A cell with nothing to sort by: empty, or a dash for "none". */
const EMPTY = /^(?:[-–—]|n\/a)?$/i;
/** A figure: a sign, a currency, digits with thousands commas, and a unit of a few letters or a percent. */
const FIGURE = /^([-+−]?)([$£€]?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)\s?(%|[a-zµ]{1,3})?$/i;

function figureOf(text: string): { value: number; unit: string } | undefined {
  const match = FIGURE.exec(text.trim());
  if (match === null) return undefined;
  const [, sign, currency, digits, unit] = match;
  const value = Number(digits!.replaceAll(',', ''));
  return { value: sign === '-' || sign === '−' ? -value : value, unit: `${currency}${unit ?? ''}` };
}

const isEmpty = (text: string): boolean => EMPTY.test(text.trim());

/** Whether a column holds figures that can be told apart by size: every filled cell one, all in the same unit. */
export function isNumberColumn(rows: readonly (readonly string[])[], column: number): boolean {
  const filled = rows.map((row) => row[column] ?? '').filter((text) => !isEmpty(text));
  const units = new Set(filled.map((text) => figureOf(text)?.unit));
  return units.size === 1 && !units.has(undefined);
}

/** The sort after a press on a heading: words from A, figures from the biggest; then the other way; then the order given. */
export function nextSort(sort: TableSort | undefined, column: number, figures: boolean): TableSort | undefined {
  const first = figures ? 'descending' : 'ascending';
  if (sort?.column !== column) return { column, direction: first };
  if (sort.direction !== first) return undefined;
  return { column, direction: figures ? 'ascending' : 'descending' };
}

const WORDS = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Each row's place in the order given, in the order to show: empty cells last, equal ones as they came. */
export function sortedRows(rows: readonly (readonly string[])[], sort: TableSort | undefined): number[] {
  const order = rows.map((_, index) => index);
  if (sort === undefined) return order;
  const cell = (index: number): string => rows[index]![sort.column] ?? '';
  const figures = isNumberColumn(rows, sort.column);
  const turn = sort.direction === 'ascending' ? 1 : -1;
  return order.sort((one, other) => {
    const [a, b] = [cell(one), cell(other)];
    if (isEmpty(a) || isEmpty(b)) return Number(isEmpty(a)) - Number(isEmpty(b));
    return turn * (figures ? figureOf(a)!.value - figureOf(b)!.value : WORDS.compare(a.trim(), b.trim()));
  });
}

/** The table as tab-separated text, which a spreadsheet pastes into cells. */
export function tableText(head: readonly string[], rows: readonly (readonly string[])[]): string {
  return [head, ...rows].map((cells) => cells.map(oneLine).join('\t')).join('\n');
}

/** How a column lines up: as its separator row marks it in a Markdown table. */
export type ColumnSide = 'right' | 'center' | undefined;

const RULE: Record<NonNullable<ColumnSide> | 'left', (width: number) => string> = {
  left: (width) => '-'.repeat(width),
  right: (width) => `${'-'.repeat(width - 1)}:`,
  center: (width) => `:${'-'.repeat(width - 2)}:`,
};

/** The narrowest a column's rule can be: three dashes, and its colons. */
const NARROWEST = { left: 3, right: 4, center: 5 } as const;

/** Characters drawn two columns wide in a monospaced font: East Asian wide letters and emoji. */
const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]|\p{Extended_Pictographic}/u;

/** How many columns a line of text takes in a monospaced font, a wide letter or an emoji two. */
const columnsOf = (text: string): number => [...text].reduce((sum, character) => sum + (WIDE.test(character) ? 2 : 1), 0);

/**
 * The table as Markdown: a header row, a separator row that marks how each column lines up, and a row a line, each
 * cell padded to its column, so the text reads as a table before it is drawn. The cells come as Markdown already, on
 * one line with their pipes escaped (`cellMarkdown`).
 */
export function markdownTable(head: readonly string[], rows: readonly (readonly string[])[], sides: readonly ColumnSide[]): string {
  const lines = [head, ...rows].map((cells) => head.map((_, column) => cells[column] ?? ''));
  const side = (column: number) => sides[column] ?? 'left';
  const widths = head.map((_, column) => Math.max(NARROWEST[side(column)], ...lines.map((cells) => columnsOf(cells[column]!))));
  const fit = (text: string, column: number): string => {
    const room = widths[column]! - columnsOf(text);
    const [before, after] = side(column) === 'right' ? [room, 0] : side(column) === 'center' ? [Math.floor(room / 2), Math.ceil(room / 2)] : [0, room];
    return `${' '.repeat(before)}${text}${' '.repeat(after)}`;
  };
  const row = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
  const [heads, ...body] = lines;
  return [row(heads!.map(fit)), row(widths.map((width, column) => RULE[side(column)](width))), ...body.map((cells) => row(cells.map(fit)))].join('\n');
}
