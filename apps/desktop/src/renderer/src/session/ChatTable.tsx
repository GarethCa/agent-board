import { Children, isValidElement, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import type { Element } from 'hast';
import { CopyText } from './CopyText';
import { escapedText, tableMarkdownCells } from './table-markdown';
import { isNumberColumn, markdownTable, nextSort, sortedRows, tableText, type ColumnSide, type TableSort } from './table-sort';
import { useEdges } from './use-edges';

/** A cell as react-markdown drew it: its words with their markup, and as plain text to sort and copy by. */
interface Cell {
  content: ReactNode;
  text: string;
  align: string | undefined;
}

type Drawn = ReactElement<{ children?: ReactNode; alt?: string; href?: string; style?: { textAlign?: string } }>;

/** From this many columns the caption counts them too. */
const MANY_COLUMNS = 6;
/** Longer than this, a cell wraps rather than push the rest out of reach. */
const LONG_CELL = 44;
/** Longer than this, a row's name wraps in a narrow chat, so that the held column leaves room for the rest. */
const LONG_NAME = 16;

/**
 * A table in a message. A press on a heading sorts by it, again the other way, and again back to the agent's order. Copy
 * takes it as it is sorted, as a Markdown table; Copy for spreadsheet, as tab-separated text. One wider than the words
 * may grow past them up to the pane's width (each look's CSS), and one wider still scrolls in its own box, which the
 * keyboard reaches, with its first column held.
 */
export function ChatTable({ node, children }: { node?: Element; children?: ReactNode }) {
  const { head, rows } = useMemo(() => tableCells(children), [children]);
  const texts = useMemo(() => rows.map((cells) => cells.map(({ text }) => text)), [rows]);
  const [sort, setSort] = useState<TableSort>();
  const [said, setSaid] = useState('');
  const order = useMemo(() => sortedRows(texts, sort), [texts, sort]);
  const figures = useMemo(() => head.map((_, column) => isNumberColumn(texts, column)), [head, texts]);
  const box = useRef<HTMLDivElement>(null);
  useEdges(box);

  const names = head.map(({ text }, column) => text.trim() || `column ${column + 1}`);
  const wide = head.length >= MANY_COLUMNS;
  const counted = `${rows.length} ${rows.length === 1 ? 'row' : 'rows'}${wide ? `, ${head.length} columns` : ''}`;
  const sortBy = (column: number): void => {
    const next = nextSort(sort, column, figures[column]!);
    setSort(next);
    setSaid(next === undefined ? "Back to the agent's order" : `Sorted by ${names[column]}, ${next.direction}`);
  };
  const side = (column: number): ColumnSide => (figures[column] || head[column]?.align === 'right' ? 'right' : head[column]?.align === 'center' ? 'center' : undefined);

  return (
    <div className="chat-table" data-testid="chat-table" data-wide={wide || undefined}>
      <div className="chat-table-bar">
        <span>{counted}</span>
        <span className="visually-hidden" role="status">
          {said}
        </span>
        <span className="chat-table-copy">
          <CopyText
            name="table"
            text={() => {
              // Each cell's own Markdown, from the tree it was drawn from; without one, its words escaped.
              const source = node === undefined ? undefined : tableMarkdownCells(node);
              const heads = source?.head ?? head.map(({ text }) => escapedText(text).trim());
              const cells = order.map((row) => source?.rows[row] ?? texts[row]!.map((text) => escapedText(text).trim()));
              return markdownTable(heads, cells, heads.map((_, column) => side(column)));
            }}
          />
          <CopyText
            label="Copy for spreadsheet"
            text={() => tableText(head.map(({ text }) => text), order.map((row) => texts[row]!))}
          />
        </span>
      </div>
      {/* Focusable, so the keyboard can scroll it. */}
      <div ref={box} className="chat-table-box" role="region" aria-label={`Table: ${names.join(', ')}`} tabIndex={0}>
        <table>
          <thead>
            <tr>
              {head.map(({ content, text }, column) => {
                const direction = sort?.column === column ? sort.direction : undefined;
                return (
                  <th key={column} scope="col" data-name={longName(column, text)} data-align={side(column)} aria-sort={rows.length > 1 ? (direction ?? 'none') : undefined}>
                    {rows.length > 1 ? (
                      <SortHeading name={names[column]!} direction={direction} onSort={() => sortBy(column)}>
                        {content}
                      </SortHeading>
                    ) : (
                      <span className="chat-table-heading">
                        <span>{content}</span>
                      </span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {order.map((row) => (
              <tr key={row}>
                {rows[row]!.map(({ content, text }, column) => {
                  const long = text.length > LONG_CELL || undefined;
                  return column === 0 ? (
                    <th key={column} scope="row" data-long={long} data-name={longName(column, text)} data-align={side(column)}>
                      {content}
                    </th>
                  ) : (
                    <td key={column} data-long={long} data-align={side(column)}>
                      {content}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Marks the first column's longer names (`LONG_NAME`). */
const longName = (column: number, text: string): 'long' | undefined => (column === 0 && text.length > LONG_NAME ? 'long' : undefined);

/** A heading that sorts by its column: all of it the button, or with a link in it, the link and a button beside it. */
function SortHeading({ name, direction, onSort, children }: { name: string; direction: TableSort['direction'] | undefined; onSort(): void; children: ReactNode }) {
  const linked = hasLink(children);
  const button = (
    <button type="button" aria-label={`Sort by ${name}`} data-sorted={direction} onClick={onSort}>
      {!linked && children}
      {direction === undefined ? <ChevronsUpDown aria-hidden /> : direction === 'ascending' ? <ArrowUp aria-hidden /> : <ArrowDown aria-hidden />}
    </button>
  );
  if (!linked) return button;
  return (
    <span className="chat-table-heading">
      <span>{children}</span>
      {button}
    </span>
  );
}

/** The heads and rows react-markdown drew inside its table. */
function tableCells(children: ReactNode): { head: Cell[]; rows: Cell[][] } {
  const [head, body] = drawnIn(children);
  const cellsOf = (row: Drawn): Cell[] =>
    drawnIn(row.props.children).map(({ props }) => ({
      content: props.children,
      text: plainText(props.children),
      align: props.style?.textAlign,
    }));
  const headRow = head === undefined ? undefined : drawnIn(head.props.children)[0];
  return { head: headRow === undefined ? [] : cellsOf(headRow), rows: body === undefined ? [] : drawnIn(body.props.children).map(cellsOf) };
}

const drawnIn = (children: ReactNode): Drawn[] => Children.toArray(children).filter((child): child is Drawn => isValidElement(child));

const hasLink = (content: ReactNode): boolean => drawnIn(content).some(({ props }) => props.href !== undefined || hasLink(props.children));

/** The words in what react-markdown drew, an image by its alt text. */
function plainText(content: ReactNode): string {
  return Children.toArray(content)
    .map((child) => (isValidElement(child) ? ((child as Drawn).props.alt ?? plainText((child as Drawn).props.children)) : String(child)))
    .join('');
}
