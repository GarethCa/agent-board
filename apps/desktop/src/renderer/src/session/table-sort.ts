// How a table in a chat message sorts and copies, by each cell's plain text.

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
  return [head, ...rows].map((cells) => cells.map((text) => text.replace(/\s+/g, ' ').trim()).join('\t')).join('\n');
}
