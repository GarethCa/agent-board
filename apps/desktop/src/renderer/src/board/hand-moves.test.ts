import { describe, expect, it } from 'vitest';
import { historyPlace, layoutChoiceStep, nudgeMove, placementStep, placedByHandPatch, resizeMove, tileMoveStep, tileStepAction, zoneTidy, cleanUpMessage, movedToDoneMessage } from './hand-moves';
import type { BoardItem, BoardItemKind, Zone } from '@agent-board/daemon/protocol';
import type { BoardState } from './editing/use-history';

describe('the user moving a tile by hand', () => {
  it('counts a nudge as a move by hand', () => {
    expect(nudgeMove('z1', { x: 10, y: 20 })).toEqual({ zoneId: 'z1', x: 10, y: 20, byHand: true });
  });

  it('counts a resize that moved the tile as a move by hand, and one that did not as no move', () => {
    expect(resizeMove({ x: 0, y: 0 }, 'z1', { x: -40, y: 0 })).toEqual({ zoneId: 'z1', x: -40, y: 0, byHand: true });
    expect(resizeMove(null, null, { x: 5, y: 6 })).toEqual({ zoneId: null, x: 5, y: 6, byHand: true });
    expect(resizeMove({ x: 5, y: 6 }, 'z1', { x: 5, y: 6 })).toBeUndefined();
    expect(resizeMove({ x: 5, y: 6 }, 'z1', undefined)).toBeUndefined();
  });
});

describe('the history of a layout rule', () => {
  const places: [string, { zoneId: string; x: number; y: number; byHand?: boolean }][] = [
    ['agent:a', { zoneId: 'z1', x: 1, y: 2, byHand: true }],
    ['shell:b', { zoneId: 'z1', x: 3, y: 4 }],
  ];

  it('keeps a place without the mark of a drag still in flight', () => {
    expect(historyPlace({ zoneId: 'z1', x: 1, y: 2, byHand: true })).toEqual({ zoneId: 'z1', x: 1, y: 2 });
    const plain = { zoneId: null, x: 1, y: 2 };
    expect(historyPlace(plain)).toBe(plain);
  });

  it('records picking a rule as one step: the choice, and each tile put back where it was', () => {
    expect(layoutChoiceStep('z1', 'free', 'lanes', false, places)).toEqual([
      ['zone-layout-choice:z1', { type: 'zoneLayoutChoice', choice: 'free' }, { type: 'zoneLayoutChoice', choice: 'lanes' }],
      ['tile:agent:a', { type: 'tile', move: { zoneId: 'z1', x: 1, y: 2 } }, null],
      ['tile:shell:b', { type: 'tile', move: { zoneId: 'z1', x: 3, y: 4 } }, null],
    ]);
  });

  it("records picking where a zone puts a kind of item as a step that puts the zone's own choice back", () => {
    const zone = { id: 'z1', placements: { notes: 'sidebar' } } as unknown as Zone;
    expect(placementStep(zone, 'notes', 'top')).toEqual([
      ['zone-placement:notes:z1', { type: 'zonePlacement', kind: 'notes', placement: 'sidebar' }, { type: 'zonePlacement', kind: 'notes', placement: 'top' }],
    ]);
    // A kind the zone never chose was where the default put it.
    expect(placementStep(zone, 'todos', 'sidebar')[0]?.[1]).toEqual({ type: 'zonePlacement', kind: 'todos', placement: 'top' });
    // The choice it has already, or the default again: nothing to undo.
    expect(placementStep(zone, 'notes', 'sidebar')).toEqual([]);
    expect(placementStep(zone, 'todos', 'top')).toEqual([]);
  });

  it('records picking Spine the same way: it is a rule too', () => {
    expect(layoutChoiceStep('z1', 'free', 'spine', false, places)).toHaveLength(3);
  });

  it('records leaving a rule too', () => {
    const step = layoutChoiceStep('z1', 'lanes', 'free', true, places);
    expect(step[0]).toEqual(['zone-layout-choice:z1', { type: 'zoneLayoutChoice', choice: 'lanes' }, { type: 'zoneLayoutChoice', choice: 'free' }]);
    expect(step).toHaveLength(3);
  });

  it('records nothing for a view picked over a view, or the same choice again', () => {
    expect(layoutChoiceStep('z1', 'shelves', 'clusters', false, places)).toEqual([]);
    expect(layoutChoiceStep('z1', 'lanes', 'lanes', true, places)).toEqual([]);
  });
});

describe('the history of a tile moved by hand', () => {
  const before = { zoneId: 'z1', x: 0, y: 0, byHand: true };

  it('records whether the tile was placed by hand before a move by hand', () => {
    const move = { zoneId: 'z1', x: 9, y: 9, byHand: true };
    expect(tileMoveStep('agent:a', before, move, undefined)).toEqual([
      'tile:agent:a',
      { type: 'tile', move: { zoneId: 'z1', x: 0, y: 0 }, handPlaced: false, free: false },
      { type: 'tile', move },
    ]);
    expect(tileMoveStep('agent:a', before, move, 'z1')[1]).toEqual({ type: 'tile', move: { zoneId: 'z1', x: 0, y: 0 }, handPlaced: true, free: false });
  });

  it('records whether the tile was free before a move by hand, and puts it back free or not as it was', () => {
    const into = tileMoveStep('agent:a', before, { zoneId: 'z1', x: 900, y: 40, byHand: true }, undefined, false)[1]!;
    const outOf = tileMoveStep('agent:a', before, { zoneId: 'z1', x: 40, y: 40, byHand: true }, undefined, true)[1]!;
    // Undoing a drag into the free area takes the mark off, at whatever place it had; undoing one out of it puts it back.
    expect(tileStepAction(into as Extract<BoardState, { type: 'tile' }>, undefined)).toEqual({ kind: 'move', move: { zoneId: 'z1', x: 0, y: 0, free: false } });
    expect(tileStepAction(outOf as Extract<BoardState, { type: 'tile' }>, undefined)).toEqual({ kind: 'move', move: { zoneId: 'z1', x: 0, y: 0, free: true } });
  });

  it('records the expanded tiles a drop was put down beside with the place it left: a redo puts it down beside them again, an undo does not', () => {
    const move = { zoneId: 'z1', x: 9, y: 700, byHand: true };
    const [, undone, redone] = tileMoveStep('agent:a', before, move, undefined, false, ['agent:open']);

    expect(redone).toEqual({ type: 'tile', move, putDown: ['agent:open'] });
    expect(tileStepAction(redone as Extract<BoardState, { type: 'tile' }>, undefined)).toEqual({ kind: 'move', move, putDownBy: ['agent:open'] });
    expect(tileStepAction(undone as Extract<BoardState, { type: 'tile' }>, undefined)).not.toHaveProperty('putDownBy');
    // Nothing expanded: no mark.
    expect(tileMoveStep('agent:a', before, move, undefined, false, [])[2]).toEqual({ type: 'tile', move });
  });

  it('records no mark for a move not by hand', () => {
    expect(tileMoveStep('agent:a', before, { zoneId: 'z1', x: 9, y: 9 }, 'z1')[1]).toEqual({ type: 'tile', move: { zoneId: 'z1', x: 0, y: 0 } });
  });

  it('puts a tile that was not placed by hand back under its zone\'s rule', () => {
    expect(tileStepAction({ type: 'tile', move: { zoneId: 'z1', x: 0, y: 0 }, handPlaced: false }, 'z1')).toEqual({ kind: 'followRule', zoneId: 'z1' });
  });

  it('moves a tile that was placed by hand back by hand, so it is marked as it was', () => {
    expect(tileStepAction({ type: 'tile', move: { zoneId: 'z2', x: 0, y: 0 }, handPlaced: true }, 'z1')).toEqual({
      kind: 'move',
      move: { zoneId: 'z2', x: 0, y: 0, byHand: true },
    });
  });

  it('moves a tile back plainly otherwise', () => {
    const move = { zoneId: 'z2', x: 0, y: 0 };
    expect(tileStepAction({ type: 'tile', move, handPlaced: false }, 'z1')).toEqual({ kind: 'move', move });
    expect(tileStepAction({ type: 'tile', move }, undefined)).toEqual({ kind: 'move', move });
  });
});

describe('a Clean up of a zone', () => {
  it('has the daemon clean a Spine zone up', () => {
    expect(zoneTidy({ layoutMode: 'free', layoutRule: 'spine' })).toEqual({ kind: 'cleanUp' });
  });

  it('tidies a free zone into rows itself, and leaves one laid out by another rule, shelves or clusters alone', () => {
    expect(zoneTidy({ layoutMode: 'free', layoutRule: 'off' })).toEqual({ kind: 'rows' });
    expect(zoneTidy({ layoutMode: 'free', layoutRule: 'lanes' })).toBeUndefined();
    expect(zoneTidy({ layoutMode: 'shelves', layoutRule: 'spine' })).toBeUndefined();
  });

  it("lays a zone in clusters out afresh, letting go of what the user placed in it", () => {
    expect(zoneTidy({ layoutMode: 'clusters', layoutRule: 'off' })).toEqual({ kind: 'clusters' });
  });

  it('says what it did', () => expect(cleanUpMessage('Crew', 3, 1)).toBe('Cleaned up Crew · 3 moved · 1 to Done'));
  it('says where a ticket moved to Done by hand went', () => expect(movedToDoneMessage('Crew')).toBe("Moved to Crew's Done line"));
});

const itemOf = (kind: BoardItemKind, data: Record<string, unknown> = {}) => ({ id: 'i1', kind, data }) as unknown as BoardItem;

describe('an item the user drags', () => {
  it('is marked placed by hand, of every kind an arrange places, so the next arrange leaves it', () => {
    for (const kind of ['agent-note', 'document', 'plan', 'image', 'link', 'issue', 'clock', 'todo', 'queue', 'steps', 'sticky', 'shape', 'text'] satisfies BoardItemKind[]) {
      expect(placedByHandPatch(itemOf(kind))).toEqual({ data: { placedByHand: true } });
    }
  });

  it('is marked once, and never of a kind an arrange leaves alone', () => {
    expect(placedByHandPatch(itemOf('todo', { placedByHand: true }))).toEqual({});
    expect(placedByHandPatch(itemOf('stages' as BoardItemKind))).toEqual({});
  });
});
