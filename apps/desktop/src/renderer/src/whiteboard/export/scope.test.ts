import { describe, expect, it } from 'vitest';
import type { WhiteboardItem } from '@agent-board/daemon/protocol';
import { idsIn, sourcesIn } from '@agent-board/daemon/whiteboard-scope';
import { pagesOf } from './scope';

const item = (id: string, kind: string, [x, y, width, height]: number[], data: object = {}, parent: string | null = null) =>
  ({ id, kind, x, y, width, height, data, parent, madeAt: `2026-01-01T00:00:0${id.length}.000Z` }) as unknown as WhiteboardItem;
const line = (id: string, from: string, to: string) => item(id, 'connector', [0, 0, 0, 0], { from: { id: from }, to: { id: to } });

const ITEMS = [
  item('s', 'section', [0, 0, 400, 400], { title: 'Today' }),
  item('a', 'sticky', [10, 10, 50, 50]),
  item('b', 'sticky', [100, 10, 50, 50]),
  item('ss', 'section', [500, 0, 400, 400]),
  item('c', 'sticky', [510, 10, 50, 50]),
  item('out', 'sticky', [2_000, 0, 50, 50]),
  line('ab', 'a', 'b'),
  line('ac', 'a', 'c'),
];
const sorted = (ids: ReadonlySet<string>) => [...ids].sort();

describe('what an export has in it', () => {
  it('is everything, for the whole whiteboard', () => expect(idsIn({ kind: 'whole' }, ITEMS).size).toBe(ITEMS.length));

  it('is a section, what is in it, and only the lines with both ends in it', () => expect(sorted(idsIn({ kind: 'section', id: 's' }, ITEMS))).toEqual(['a', 'ab', 'b', 's']));

  it('is what is selected, with the lines between, and what is in a selected section', () => {
    expect(sorted(idsIn({ kind: 'items', ids: ['a', 'c'] }, ITEMS))).toEqual(['a', 'ac', 'c']);
    expect(sorted(idsIn({ kind: 'items', ids: ['ab'] }, ITEMS))).toEqual(['ab']);
    expect(sorted(idsIn({ kind: 'items', ids: ['ss', 'out'] }, ITEMS))).toEqual(['c', 'out', 'ss']);
  });

  it('is nothing once what was picked has gone', () => expect(pagesOf({ kind: 'items', ids: ['gone'] }, ITEMS, false)).toEqual([]));
});

describe('the pages of a PDF', () => {
  it('are one a section, in order, then one of what is on none, with what its lines join', () => {
    expect(pagesOf({ kind: 'whole' }, ITEMS, true).map(sorted)).toEqual([['a', 'ab', 'b', 's'], ['c', 'ss'], ['a', 'ac', 'c', 'out']]);
  });

  it('are only the sections when everything is in one', () => {
    expect(pagesOf({ kind: 'whole' }, ITEMS.filter(({ id }) => id !== 'out' && id !== 'ac'), true)).toHaveLength(2);
  });

  it('are one for a whiteboard with no sections, and for a part of one', () => {
    expect(pagesOf({ kind: 'whole' }, [item('a', 'sticky', [0, 0, 1, 1])], true)).toEqual([new Set(['a'])]);
    expect(pagesOf({ kind: 'section', id: 's' }, ITEMS, true)).toHaveLength(1);
  });
});

describe('the source of its blocks', () => {
  const BLOCKS = [
    ITEMS[0]!,
    item('m', 'mermaid', [10, 10, 50, 50], { source: 'graph TD' }),
    item('far', 'mermaid', [2_000, 10, 50, 50], { source: 'pie' }),
    item('blank', 'mermaid', [2_000, 10, 50, 50], { source: ' \n' }),
    item('n', 'markdown', [10, 100, 50, 50], { source: 'Hi\n\n## Why **now**?\n\ntext' }),
    // Turned into shapes: the block is kept, hidden, where it was.
    item('turned', 'mermaid', [2_000, 500, 50, 50], { source: 'flowchart LR' }),
    item('shape', 'shape', [20, 200, 50, 50], {}, 'turned'),
  ];

  it('is that of each block in the scope that has any', () => {
    expect(sourcesIn({ kind: 'whole' }, BLOCKS, 'mermaid').map(({ text }) => text)).toEqual(['graph TD', 'pie', 'flowchart LR']);
    expect(sourcesIn({ kind: 'items', ids: ['far'] }, BLOCKS, 'mermaid').map(({ text }) => text)).toEqual(['pie']);
  });

  it('has a block that shapes stand in for, where its shapes are', () => {
    expect(sourcesIn({ kind: 'section', id: 's' }, BLOCKS, 'mermaid').map(({ text }) => text)).toEqual(['graph TD', 'flowchart LR']);
  });

  it('is named by its first heading, for Markdown', () => expect(sourcesIn({ kind: 'whole' }, BLOCKS, 'markdown')[0]!.name).toBe('Why now?'));
});
