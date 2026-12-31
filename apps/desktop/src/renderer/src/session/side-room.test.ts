import { describe, expect, it } from 'vitest';
import { paneOfSurface, windowPanes, type Surface, type WindowLayout, type WindowPane } from '@agent-board/daemon/window-layout';
import { NO_ROOM, noRoomForSide, placeMade, type ScreenRoom } from './side-room';

const web = (id: string): Surface => ({ kind: 'web', id, url: '' });
const side = (id: string): WindowPane => ({ type: 'pane', id, tabs: [web(id)], active: `web:${id}` });
const across = (first: WindowLayout, second: WindowLayout, ratio = 0.5): WindowLayout => ({ type: 'split', id: `${ratio}-${JSON.stringify(first).length}-${JSON.stringify(second).length}`, direction: 'horizontal', ratio, first, second });
const down = (first: WindowLayout, second: WindowLayout): WindowLayout => ({ ...across(first, second), direction: 'vertical' }) as WindowLayout;
const all = (layout: WindowLayout) => layout;

// 40 columns take 350 px, and ten lines 210.
const room = (width: number, height: number): ScreenRoom => ({ width, height, cell: { width: 7.8, height: 16 }, inset: { width: 38, height: 50 } });
const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map(side) as [WindowPane, WindowPane, WindowPane, WindowPane, WindowPane];

describe('room for a side of an agent’s screen', () => {
  it('needs 40 columns in each side, to the pixel', () => {
    expect(noRoomForSide(a, across(a, b), all, room(700, 800))).toBeUndefined();
    expect(noRoomForSide(a, across(a, b), all, room(699, 800))).toBe(NO_ROOM.columns);
    expect(noRoomForSide(a, across(a, b, 0.7), all, room(1000, 800))).toBe(NO_ROOM.columns);
  });

  it('needs 10 lines in each side', () => {
    expect(noRoomForSide(a, down(a, b), all, room(700, 420))).toBeUndefined();
    expect(noRoomForSide(a, down(a, b), all, room(700, 419))).toBe(NO_ROOM.lines);
  });

  it('is up to four, those not drawn among them', () => {
    const three = across(across(a, b), c);
    const four = across(across(a, b), across(c, d));
    const big = room(5000, 3000);
    expect(noRoomForSide(three, four, all, big)).toBeUndefined();
    expect(noRoomForSide(four, across(four, e), all, big)).toBe(NO_ROOM.sides);
    // Only `a` and what is new are drawn.
    expect(noRoomForSide(four, across(four, e), (layout) => (JSON.stringify(layout) === JSON.stringify(four) ? a : across(a, e)), big)).toBe(NO_ROOM.sides);
    expect(noRoomForSide(four, across(four, e), all, undefined)).toBe(NO_ROOM.sides);
  });

  it('lets a side of four move to another edge', () => {
    const four = across(across(a, b), across(c, d));
    expect(noRoomForSide(four, across(across(a, b), down(c, e)), all, room(5000, 3000))).toBeUndefined();
  });

  it('lets be a split that no longer fits, and every change that makes no side', () => {
    const tight = across(across(a, b), across(c, d));
    expect(noRoomForSide(tight, tight, all, room(300, 100))).toBeUndefined();
    expect(noRoomForSide(tight, across(a, b), all, room(300, 100))).toBeUndefined();
  });

  it('measures only the sides made or cut', () => {
    // `a` has 30 columns already, and stays as it is.
    const before = across(a, b, 0.2);
    expect(noRoomForSide(before, across(a, down(b, c), 0.2), all, room(1300, 800))).toBeUndefined();
    expect(noRoomForSide(before, across(down(a, c), b, 0.2), all, room(1300, 800))).toBe(NO_ROOM.columns);
  });

  it('is only counted while there is nothing to measure', () => {
    expect(noRoomForSide(a, across(a, b), all, undefined)).toBeUndefined();
  });
});

describe('a shell made for a side of its own', () => {
  const shell = (id: string): Surface => ({ kind: 'shell', shellId: id });
  let made = 0;
  const newId = () => `new${++made}`;
  /** Two splits of `a`, each asked for before either shell was made, as they land one after the other. */
  const twice = (layout: WindowLayout, size: ScreenRoom) => {
    const land = (current: WindowLayout, id: string) => placeMade(current, shell(id), { pane: 'a', edge: 'right' }, newId, (after) => noRoomForSide(current, after, all, size));
    const first = land(layout, 'one');
    return { first, second: land(first.layout, 'two') };
  };

  it('is a tab in the side once there are four', () => {
    const { first, second } = twice(across(across(a, b), c), room(9000, 3000));
    expect(first.why).toBeUndefined();
    expect(windowPanes(first.layout)).toHaveLength(4);
    expect(second.why).toBe(NO_ROOM.sides);
    expect(windowPanes(second.layout)).toHaveLength(4);
    expect(paneOfSurface(second.layout, 'shell:two')?.id).toBe('a');
  });

  it('is a tab in the side once that is too narrow to cut again', () => {
    const { first, second } = twice(a, room(800, 800));
    expect(first.why).toBeUndefined();
    expect(second.why).toBe(NO_ROOM.columns);
    expect(windowPanes(second.layout)).toHaveLength(2);
    expect(paneOfSurface(second.layout, 'shell:two')?.id).toBe('a');
  });
});
