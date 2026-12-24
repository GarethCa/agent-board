import { describe, expect, it } from 'vitest';
import type { WhiteboardItem } from '@agent-board/daemon/protocol';
import { backToBlock, backWarning, blockBehind, removalOf, shapesFrom, shownItems } from './mermaid-shapes';

const item = (id: string, fields: Partial<WhiteboardItem> = {}) => ({ id, kind: 'shape', x: 0, y: 0, width: 100, height: 100, parent: null, data: {}, madeAt: '', changedAt: '', changedBy: { kind: 'user' }, ...fields }) as WhiteboardItem;
const line = (id: string, from: string, to: string, parent: string | null = null) => item(id, { kind: 'connector', parent, data: { from: { id: from, side: 'right' }, to: { id: to, side: 'left' } } });
const block = item('m', { kind: 'mermaid', x: 100, y: 100, width: 600, height: 400, data: { source: 'flowchart LR\n A[Start] -->|go| B{Ready}' } });
const converted = [block, item('a', { parent: 'm' }), item('b', { parent: 'm', x: 300, y: 200 }), line('ab', 'a', 'b', 'm'), item('note', { kind: 'sticky' }), line('to-block', 'note', 'm'), line('to-a', 'note', 'a')];
const ids = (items: readonly WhiteboardItem[]) => items.map(({ id }) => id);

describe('Convert to shapes', () => {
  it('makes shapes and the lines between them from the block, in its place', () => {
    const made = shapesFrom(block)!;
    const [start, ready, link] = made.ops;
    expect(made.ops).toHaveLength(3);
    expect(start).toMatchObject({ op: 'add', kind: 'shape', parent: 'm', data: { text: 'Start' } });
    expect(ready).toMatchObject({ kind: 'shape', parent: 'm', data: { text: 'Ready', shape: 'diamond' } });
    expect(link).toMatchObject({ kind: 'connector', parent: 'm', data: { label: 'go', from: { id: start!.id, side: 'right' }, to: { id: ready!.id, side: 'left' } } });
    const [left, right] = [start!.x!, ready!.x! + ready!.width!];
    expect((left + right) / 2).toBeCloseTo(400, 0);
    expect(made.skipped).toEqual([]);
  });

  it('says which lines it left out, and makes nothing of a kind it can’t read', () => {
    const with_ = (source: string) => shapesFrom({ ...block, data: { source } });
    expect(with_('flowchart LR\n A --> B\n click A "https://example.com"')!.skipped).toHaveLength(1);
    expect(with_('sequenceDiagram\n A->>B: Hello')).toBeUndefined();
    expect(with_('')).toBeUndefined();
  });
});

describe('a block turned into shapes', () => {
  it('is not drawn, nor a line to it, while its shapes are there', () => {
    expect(ids(shownItems(converted))).toEqual(['a', 'b', 'ab', 'note', 'to-a']);
    const alone = [block, item('note')];
    expect(shownItems(alone)).toBe(alone);
  });

  it('is drawn in place of its shapes, and the lines to them, while it is typed in', () => {
    expect(ids(shownItems(converted, ['m']))).toEqual(['m', 'note', 'to-block']);
    expect(ids(shownItems(converted, ['note']))).toEqual(['a', 'b', 'ab', 'note', 'to-a']);
  });

  it('is only stood in for by shapes, not by anything else made from it', () => {
    const items = [block, item('s', { kind: 'sticky', parent: 'm' }), line('l', 's', 's', 'm')];
    expect(shownItems(items)).toBe(items);
    expect(blockBehind([...converted, item('s', { kind: 'sticky', parent: 'm' })], ['s'])).toBeUndefined();
    expect(backToBlock(items, 'm')).toEqual([]);
  });

  it('warns how many shapes and lines someone else added or changed since they were made', () => {
    const [at, later] = ['2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z'];
    const ada = { kind: 'agent', sessionId: 'a1', name: 'Ada', harness: 'claude', role: null } as const;
    const warning = (changed: string[], by: WhiteboardItem['changedBy'] = ada) => backWarning(converted.map((each) => ({ ...each, madeAt: at, changedAt: changed.includes(each.id) ? later : at, changedBy: by })), 'm');
    const lost = 'Changes made to the shapes, and lines drawn to them, will be lost.';
    expect(warning([])).toBe(lost);
    expect(warning(['note', 'to-block'])).toBe(lost);
    expect(warning(['a', 'b'], { kind: 'user' })).toBe(lost);
    expect(warning(['b'])).toBe(`${lost} That includes 1 shape others added or changed.`);
    expect(warning(['a', 'b', 'to-a'])).toBe(`${lost} That includes 2 shapes and 1 line others added or changed.`);
    expect(warning(['to-a', 'ab'])).toBe(`${lost} That includes 2 lines others added or changed.`);
  });

  it('leaves a Markdown card where it is, whatever was made from it', () => {
    const items = [item('d', { kind: 'markdown' }), item('a', { parent: 'd' })];
    expect(shownItems(items)).toBe(items);
    expect(blockBehind(items, ['a'])).toBeUndefined();
  });

  it('is found from any of its shapes or lines, unless two blocks’ are picked or it has gone', () => {
    expect(blockBehind(converted, ['a', 'note'])?.id).toBe('m');
    expect(blockBehind(converted, ['ab'])?.id).toBe('m');
    expect(blockBehind(converted, ['note'])).toBeUndefined();
    expect(blockBehind([...converted, item('n', { kind: 'mermaid' }), item('c', { parent: 'n' })], ['a', 'c'])).toBeUndefined();
    expect(blockBehind(converted.slice(1), ['a'])).toBeUndefined();
  });

  it('comes back where its shapes are, in place of them', () => {
    expect(backToBlock(converted, 'm')).toEqual([
      { op: 'remove', id: 'a' },
      { op: 'remove', id: 'b' },
      { op: 'edit', id: 'm', x: -100, y: -50 },
    ]);
  });

  it('is left when its shapes are deleted, and named once the last of them goes', () => {
    expect(removalOf(converted, ['a'])).toEqual({ ops: [{ op: 'remove', id: 'a' }], emptied: [] });
    expect(removalOf(converted, ['a', 'ab', 'b'])).toEqual({ ops: ['ab', 'a', 'b'].map((id) => ({ op: 'remove', id })), emptied: ['m'] });
    expect(removalOf([block, item('note')], ['m', 'note'])).toEqual({ ops: ['m', 'note'].map((id) => ({ op: 'remove', id })), emptied: [] });
  });
});
