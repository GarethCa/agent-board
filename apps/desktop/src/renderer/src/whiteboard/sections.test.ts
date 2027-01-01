import { describe, expect, it } from 'vitest';
import type { WhiteboardChange, WhiteboardItem, WhiteboardWho } from '@agent-board/daemon/protocol';
import { inSection, sectionsOf } from '@agent-board/daemon/whiteboard-scope';
import { authorInks, inkOf, nextSectionAt, outlineOf, signaturesOf, steppedSection, stillShown, tabPaint, whenDrawn } from './sections';

const USER: WhiteboardWho = { kind: 'user' };
const agent = (sessionId: string, name: string): WhiteboardWho => ({ kind: 'agent', sessionId, name, harness: 'claude', role: null });
const ADA = agent('a', 'Ada');
const BOB = agent('b', 'Bob');
const at = (minute: number) => new Date(2026, 0, 5, 21, minute).toISOString();
const item = (id: string, [x, y, width, height]: [number, number, number, number], fields: Partial<WhiteboardItem> = {}): WhiteboardItem => ({
  id, kind: 'shape', x, y, width, height, z: 1, rotation: 0, parent: null, data: {}, madeBy: USER, madeAt: at(0), changedBy: USER, changedAt: at(0), changed: 1, mark: null, ...fields,
});
const section = (id: string, box: [number, number, number, number], color: string | null = null) => item(id, box, { kind: 'section', data: { title: id, color } });
const line = (id: string, from: string, to: string) => item(id, [0, 0, 0, 0], { kind: 'connector', data: { from: { id: from, side: 'right' }, to: { id: to, side: 'left' } } });
const ids = (items: readonly WhiteboardItem[]) => items.map((each) => each.id);

describe("a whiteboard's sections", () => {
  const now = section('now', [0, 0, 400, 400]);
  const later = section('later', [500, 0, 400, 400]);
  const small = section('small', [100, 100, 100, 100]);

  it('have in them what has its middle there, smaller sections and what is in those too', () => {
    const all = [now, later, small, item('a', [110, 110, 20, 20]), item('b', [390, 0, 40, 40]), item('c', [370, 0, 40, 40])];
    expect(ids(inSection(now, all))).toEqual(['small', 'a', 'c']);
    expect(ids(inSection(small, all))).toEqual(['a']);
  });

  it('have a line in them only with both its ends', () => {
    const all = [now, item('a', [0, 0, 20, 20]), item('b', [50, 0, 20, 20]), item('out', [600, 0, 20, 20]), line('in', 'a', 'b'), line('across', 'a', 'out')];
    expect(ids(inSection(now, all))).toEqual(['a', 'b', 'in']);
  });

  it('are stepped through in order, from either end, and no further than the last', () => {
    const all = sectionsOf([now, item('a', [0, 0, 1, 1]), later, small]);
    expect(steppedSection(all, undefined, 1)?.id).toBe('now');
    expect(steppedSection(all, undefined, -1)?.id).toBe('small');
    expect(steppedSection(all, 'now', 1)?.id).toBe('later');
    expect(steppedSection(all, 'small', 1)).toBeUndefined();
    expect(steppedSection(all, 'now', -1)).toBeUndefined();
    expect(steppedSection([], undefined, 1)).toBeUndefined();
  });

  it('go in the order they were made, though a later one is behind them', () => {
    const behind = { ...small, z: 0, madeAt: at(5) };
    expect(ids(sectionsOf([behind, now, later]))).toEqual(['now', 'later', 'small']);
    expect(nextSectionAt([{ ...behind, y: 300 }, now, later], { width: 600, height: 400 }).y).toBe(500);
  });

  it('are shown until the sheet is panned off them', () => {
    expect(stillShown(now, { x: 399, y: 10 })).toBe(true);
    expect(stillShown(now, { x: 450, y: 10 })).toBe(false);
    expect(stillShown(undefined, { x: 0, y: 0 })).toBe(false);
  });

  it('have tabs in colours of their own, or in turn', () => {
    expect(tabPaint(now, 0)).not.toEqual(tabPaint(later, 1));
    expect(tabPaint(section('own', [0, 0, 1, 1], '#c92a2a'), 0)).not.toEqual(tabPaint(now, 0));
    expect(tabPaint(now, 6)).toEqual(tabPaint(now, 0));
  });

  it('are added clear of everything, level with the last', () => {
    expect(nextSectionAt([now, item('far', [900, 50, 100, 100])], { width: 600, height: 400 })).toEqual({ x: 1380, y: 200 });
    expect(nextSectionAt([], { width: 600, height: 400 })).toEqual({ x: 0, y: 0 });
  });
});

describe('who drew what', () => {
  const by = (id: string, madeBy: WhiteboardWho, minute: number, kind: WhiteboardItem['kind'] = 'shape') => item(id, [0, 0, 10, 10], { madeBy, madeAt: at(minute), kind });

  it('counts what each drew, agents first, and not the sections', () => {
    const drawn = [by('s', ADA, 0, 'section'), by('1', USER, 0), by('2', USER, 0), by('3', USER, 0), by('4', ADA, 1), by('5', BOB, 1), by('6', BOB, 1)];
    expect(signaturesOf(drawn)).toEqual([
      { key: 'b', name: 'Bob', count: 2 },
      { key: 'a', name: 'Ada', count: 1 },
      { key: 'user', name: 'you', count: 3 },
    ]);
  });

  it('gives each an ink of their own, the same with and without the history', () => {
    const drawn = [by('1', BOB, 5), by('2', ADA, 3), by('3', USER, 1)];
    const changes = [{ by: agent('gone', 'Cat'), at: at(0) }, { by: BOB, at: at(1) }] as WhiteboardChange[];
    const [alone, withHistory] = [authorInks(drawn), authorInks(drawn, changes)];
    expect(new Set(alone.values()).size).toBe(3);
    for (const who of [USER, ADA, BOB]) expect(inkOf(withHistory, who)).toBe(inkOf(alone, who));
    expect(new Set(withHistory.values()).size).toBe(4);
  });

  it('says the time alone for today', () => {
    expect(whenDrawn(at(14), new Date(2026, 0, 5, 22))).toBe('21:14');
    expect(whenDrawn(at(14), new Date(2026, 0, 6, 9))).toBe('Yesterday 21:14');
  });

  it('outlines a line from side to side of what it joins, over neither, and one that joins nothing there not at all', () => {
    const all = [item('a', [0, 0, 20, 20]), item('b', [100, 40, 20, 20])];
    expect(outlineOf(line('l', 'a', 'b'), all)).toMatchObject({ x: 20, y: 10, width: 80, height: 40 });
    expect(outlineOf(line('l', 'b', 'gone'), all)).toBeUndefined();
  });

  it('outlines a line to the side of a turned thing where that side now is', () => {
    const all = [item('a', [0, 0, 40, 20], { rotation: 90 }), item('b', [100, 40, 20, 20])];
    const box = outlineOf(line('l', 'a', 'b'), all)!;
    expect(box.x).toBeCloseTo(20);
    expect(box.y).toBeCloseTo(30);
    expect(box.width).toBeCloseTo(80);
    expect(box.height).toBeCloseTo(20);
  });
});
