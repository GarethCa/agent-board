import { describe, expect, it } from 'vitest';
import { TILE_GAP } from '@agent-board/daemon/board-layout';
import type { Rect } from '../geometry';
import { memberEsc, withMemberExpanded } from './huddle-expand';

const OPEN = { width: 960, height: 600 };

// A huddle's board as it is laid out: the chat on the left, its helpers in a column beside it, a note under the chat.
const BOARD = [
  { id: 'member:chat', position: { x: 0, y: 0 }, width: 280, height: 176 },
  { id: 'member:builder', position: { x: 304, y: 0 }, width: 240, height: 64 },
  { id: 'member:reviewer', position: { x: 304, y: 88 }, width: 240, height: 64 },
  { id: 'item:note', position: { x: 0, y: 200 }, width: 200, height: 100 },
];

const rectOf = (node: (typeof BOARD)[number]): Rect => ({ ...node.position, width: node.width, height: node.height });
const byId = (nodes: readonly (typeof BOARD)[number][], id: string) => nodes.find((node) => node.id === id)!;
const apart = (a: Rect, b: Rect) => a.x + a.width + TILE_GAP <= b.x || b.x + b.width + TILE_GAP <= a.x || a.y + a.height + TILE_GAP <= b.y || b.y + b.height + TILE_GAP <= a.y;

describe("a member expanded on a huddle's board", () => {
  it('grows where it stands, its top-left kept', () => {
    const builder = byId(withMemberExpanded(BOARD, 'member:builder', OPEN), 'member:builder');
    expect(rectOf(builder)).toEqual({ x: 304, y: 0, width: 960, height: 600 });
  });

  it('pushes what is in its way aside, clear of it, and leaves the rest where it was', () => {
    const shown = withMemberExpanded(BOARD, 'member:builder', OPEN);
    const open = rectOf(byId(shown, 'member:builder'));
    for (const id of ['member:chat', 'member:reviewer', 'item:note']) expect(apart(open, rectOf(byId(shown, id))), id).toBe(true);
    expect(byId(shown, 'member:chat').position).toEqual({ x: 0, y: 0 });
    expect(byId(shown, 'member:reviewer').position).not.toEqual({ x: 304, y: 88 });
  });

  it('grows only the member asked for: another expanded leaves the first at its own size and place (the board holds one)', () => {
    const shown = withMemberExpanded(BOARD, 'member:reviewer', OPEN);
    expect(rectOf(byId(shown, 'member:builder'))).toEqual({ x: 304, y: 0, width: 240, height: 64 });
    expect(rectOf(byId(shown, 'member:reviewer'))).toEqual({ x: 304, y: 88, width: 960, height: 600 });
  });

  it('leaves a tile being dragged under the pointer, even over it: it is moved aside once it is let go there', () => {
    const held = { id: 'item:note', position: { x: 400, y: 100 }, width: 200, height: 100, dragging: true };
    const board = [...BOARD.filter((node) => node.id !== 'item:note'), held];
    expect(byId(withMemberExpanded(board, 'member:builder', OPEN), 'item:note').position).toEqual({ x: 400, y: 100 });
    const dropped = withMemberExpanded([...board.slice(0, -1), { ...held, dragging: false }], 'member:builder', OPEN);
    expect(apart(rectOf(byId(dropped, 'member:builder')), rectOf(byId(dropped, 'item:note')))).toBe(true);
  });

  it('leaves the board as it is with none expanded, or one no longer on it', () => {
    expect(withMemberExpanded(BOARD, undefined, OPEN)).toEqual(BOARD);
    expect(withMemberExpanded(BOARD, 'member:gone', OPEN)).toEqual(BOARD);
  });
});

describe("Esc on a huddle's board with a member expanded", () => {
  it('leaves a message box that holds text first, keeping the text', () => {
    expect(memberEsc(true, { in: 'message-box', text: 'half a thought' })).toBe('leave-box');
  });

  it('then collapses the member: from an empty message box, or anywhere else on the board or its pop-up', () => {
    expect(memberEsc(true, { in: 'message-box', text: '' })).toBe('collapse');
    expect(memberEsc(true, { in: 'board' })).toBe('collapse');
  });

  it('leaves a terminal or any other field its own Esc', () => {
    expect(memberEsc(true, { in: 'field' })).toBeUndefined();
  });

  it('does nothing with none expanded, so the next Esc closes the pop-up or leaves the board', () => {
    expect(memberEsc(false, { in: 'board' })).toBeUndefined();
    expect(memberEsc(false, { in: 'message-box', text: '' })).toBeUndefined();
  });
});
