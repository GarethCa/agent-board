import { describe, expect, test } from 'vitest';
import { isNumberColumn, nextSort, sortedRows, tableText } from './table-sort';

const rows = [['beta', '12'], ['alpha', '3'], ['Gamma', '—'], ['alpha 10', '1,200'], ['alpha 9', '3']];

describe('sorting a table in a chat message', () => {
  test('a column of figures is one whose filled cells are all numbers in one unit', () => {
    expect(isNumberColumn(rows, 1)).toBe(true);
    expect(isNumberColumn(rows, 0)).toBe(false);
    expect(isNumberColumn([['£1,200.50'], ['-£3'], ['']], 0)).toBe(true);
    expect(isNumberColumn([['12%'], ['+3.5%']], 0)).toBe(true);
    expect(isNumberColumn([['900 KB'], ['1.2 MB']], 0)).toBe(false);
    expect(isNumberColumn([['2026-01-02']], 0)).toBe(false);
    expect(isNumberColumn([['1.2.3']], 0)).toBe(false);
    expect(isNumberColumn([['—'], ['']], 0)).toBe(false);
  });

  test('a heading sorts words from A and figures from the biggest, then the other way, then back to the order given', () => {
    const words = nextSort(undefined, 0, false);
    expect(words).toEqual({ column: 0, direction: 'ascending' });
    expect(nextSort(words, 0, false)).toEqual({ column: 0, direction: 'descending' });
    expect(nextSort({ column: 0, direction: 'descending' }, 0, false)).toBeUndefined();
    const figures = nextSort(undefined, 1, true);
    expect(figures).toEqual({ column: 1, direction: 'descending' });
    expect(nextSort(figures, 1, true)).toEqual({ column: 1, direction: 'ascending' });
    expect(nextSort({ column: 1, direction: 'ascending' }, 1, true)).toBeUndefined();
  });

  test('another heading starts over', () => {
    expect(nextSort({ column: 0, direction: 'descending' }, 1, true)).toEqual({ column: 1, direction: 'descending' });
  });

  test('gives the rows in order, the numbers in words read as numbers', () => {
    expect(sortedRows(rows, undefined)).toEqual([0, 1, 2, 3, 4]);
    expect(sortedRows(rows, { column: 0, direction: 'ascending' })).toEqual([1, 4, 3, 0, 2]);
  });

  test('keeps empty cells last whichever way, and equal ones in the order given', () => {
    expect(sortedRows(rows, { column: 1, direction: 'descending' })).toEqual([3, 0, 1, 4, 2]);
    expect(sortedRows(rows, { column: 1, direction: 'ascending' })).toEqual([1, 4, 0, 3, 2]);
  });
});

describe('copying a table', () => {
  test('is tab-separated, heads first, a cell on one line', () => {
    expect(tableText(['Name', 'Note'], [['a', 'one\ntwo'], ['b', 'x\ty']])).toBe('Name\tNote\na\tone two\nb\tx y');
  });
});
