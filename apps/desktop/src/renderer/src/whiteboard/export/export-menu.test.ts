import { describe, expect, it, vi } from 'vitest';
import type { WhiteboardItem } from '@agent-board/daemon/protocol';
import type { ExportScope } from '@agent-board/daemon/whiteboard-scope';
import type { MenuAction, MenuEntry } from '../../ui';
import { exportedWords, exportRows, firstScope } from './export-menu';
import { shownSheet, showSheet } from './shown-sheets';

const item = (id: string, kind: string, x = 0, data: object = {}) => ({ id, kind, x, y: 0, width: kind === 'section' ? 100 : 10, height: kind === 'section' ? 100 : 10, data, parent: null, madeAt: `2026-01-01T00:00:00.${id.padStart(3, '0')}Z` }) as unknown as WhiteboardItem;
const ITEMS = [item('1', 'section', 0, { title: 'Today' }), item('2', 'markdown', 10, { source: '# Why\n' }), item('3', 'mermaid', 500, { source: 'pie' }), item('4', 'mermaid', 600, { source: 'graph TD' })];

function menu(items: readonly WhiteboardItem[] | undefined, scope: ExportScope = { kind: 'whole' }, selected: string[] = []) {
  const asks = { scope: vi.fn(), save: vi.fn(), source: vi.fn() };
  const entries = exportRows({ title: 'Plan', items, selected, scope }, asks);
  const row = (label: string) => entries.find((entry): entry is MenuAction => typeof entry === 'object' && 'label' in entry && entry.label === label)!;
  return { asks, entries, row, said: entries.map(words) };
}
const words = (entry: MenuEntry): string => (typeof entry === 'string' ? '—' : 'label' in entry ? [entry.label, 'detail' in entry ? entry.detail : undefined].filter(Boolean).join(' · ') : '');

describe('the export menu', () => {
  it('has how much of it first, then what it can be, then the source in it', () => {
    expect(menu(ITEMS, { kind: 'whole' }, ['2', '3']).said).toEqual([
      'Whole whiteboard', 'Section: Today', 'Selection (2)', '—', 'Copy as image', 'PNG…', 'SVG…', 'PDF, a page per section… · 2 pages', '—', 'Mermaid sources… · 2 files', 'Markdown source… · .md',
    ]);
  });

  it('follows what is picked, with the menu left open', () => {
    const { row, said, asks } = menu(ITEMS, { kind: 'section', id: '1' });
    expect(row('Section: Today')).toMatchObject({ checked: true, keepsOpen: true });
    expect(row('Whole whiteboard').checked).toBe(false);
    expect(said.slice(-3)).toEqual(['PDF…', '—', 'Markdown source… · .md']);
    row('PNG…').onSelect();
    expect(asks.save).toHaveBeenCalledWith('png', 'Plan – Today');
    row('Markdown source…').onSelect();
    expect(asks.source).toHaveBeenCalledWith({ kind: 'markdown', name: 'Why', files: [{ name: 'Why', text: '# Why\n' }] });
    row('Whole whiteboard').onSelect();
    expect(asks.scope).toHaveBeenCalledWith({ kind: 'whole' });
  });

  it('has no choice of how much where there is none', () => {
    expect(menu([item('2', 'sticky')]).said).toEqual(['Copy as image', 'PNG…', 'SVG…', 'PDF…']);
    expect(menu(undefined).said).toEqual(['Copy as image', 'PNG…', 'SVG…', 'PDF…']);
  });

  it('keeps many sections in a menu of their own', () => {
    const many = Array.from({ length: 5 }, (_, at) => item(String(at + 1), 'section', at * 200, { title: `S${at + 1}` }));
    expect(menu(many, { kind: 'section', id: '3' }).said.slice(0, 3)).toEqual(['Whole whiteboard', 'One section · S3', '—']);
  });

  it('says so when there is nothing on it', () => expect(menu([]).entries).toMatchObject([{ label: 'Nothing on it yet', disabled: true }]));

  it('starts at what is selected', () => {
    expect(firstScope(['2'])).toEqual({ kind: 'items', ids: ['2'] });
    expect(firstScope([])).toEqual({ kind: 'whole' });
  });
});

it('says what came of it, in a line', () => {
  expect(exportedWords({})).toBe('Copied as an image.');
  expect(exportedWords({ path: '/out/Plan.png', smaller: true })).toBe('Saved Plan.png. It is drawn smaller, to fit.');
  expect(exportedWords({ path: '/out/Plan.pdf' })).toBe('Saved Plan.pdf.');
});

it('offers what is on the sheet being drawn on, over its picture on the board', () => {
  const picture = { items: ITEMS, selected: [], drawnOn: false };
  const sheet = { items: ITEMS, selected: ['2'], drawnOn: true };
  const stop = showSheet('w', sheet);
  const stopPicture = showSheet('w', picture);
  expect(shownSheet('w')).toBe(sheet);
  stop();
  expect(shownSheet('w')).toBe(picture);
  stopPicture();
  expect(shownSheet('w')).toBeUndefined();
});
