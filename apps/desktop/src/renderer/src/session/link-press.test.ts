import { describe, expect, it, vi } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { linkPresses } from './link-press';

/** A terminal of 100 by 20 cells, each 10 by 20 px on the screen, at 0, 0. */
function pane() {
  const page = new EventTarget();
  const screen = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 400 }) };
  const root = { ownerDocument: page, querySelector: () => screen };
  const buffer = { active: { viewportY: 0 } };
  const renders = new Set<(rows: { start: number; end: number }) => void>();
  const onRender = (listener: (rows: { start: number; end: number }) => void) => {
    renders.add(listener);
    return { dispose: () => renders.delete(listener) };
  };
  const selection = { has: false };
  const terminal = { element: root, cols: 100, rows: 20, buffer, onRender, hasSelection: () => selection.has, clearSelection: () => (selection.has = false) } as unknown as Terminal;
  const look = vi.fn();
  const mouse = (type: string, column: number, row: number, more: object = {}) =>
    page.dispatchEvent(Object.assign(new Event(type), { clientX: column * 10 - 5, clientY: row * 20 - 10, button: 0, buttons: type === 'mousedown' ? 1 : 0, composedPath: () => [root, page], ...more }));
  /** Rows of the screen, from 0, are drawn. */
  const render = (start: number, end: number) => renders.forEach((listener) => listener({ start, end }));
  const sent: string[] = [];
  const presses = linkPresses(terminal, { look }, (data) => sent.push(data));
  /** The terminal has `data` for its program. */
  const input = (data: string) => presses.holds(data) || sent.push(data);
  return { presses, mouse, buffer, look, render, selection, sent, input };
}

/** The pointer, off the terminal. */
const outside = { composedPath: () => [] };

/** A link on row 5, columns 1 to 40. */
const range = { start: { x: 1, y: 5 }, end: { x: 40, y: 5 } };

describe('linkPresses', () => {
  it('opens the link pressed as the button is let go', () => {
    const { presses, mouse } = pane();
    const open = vi.fn();
    presses.hover(range, open);
    mouse('mousedown', 10, 5);
    expect(open).not.toHaveBeenCalled();
    mouse('mouseup', 10, 5);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]![0]).toMatchObject({ type: 'mouseup' });
  });

  it('opens it though the program blanked its row or drew another link there meanwhile', () => {
    const { presses, mouse } = pane();
    const [open, other] = [vi.fn(), vi.fn()];
    presses.hover(range, open);
    mouse('mousedown', 10, 5);
    presses.leave();
    presses.hover(range, other);
    mouse('mouseup', 11, 5);
    expect(open).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  it('opens nothing let go off the link, or pressed off it', () => {
    const { presses, mouse } = pane();
    const open = vi.fn();
    presses.hover(range, open);
    mouse('mousedown', 10, 5);
    mouse('mouseup', 41, 5);
    mouse('mousedown', 10, 5);
    mouse('mouseup', 10, 6);
    presses.leave();
    mouse('mousedown', 60, 5);
    presses.hover(range, open);
    mouse('mouseup', 10, 5);
    expect(open).not.toHaveBeenCalled();
  });

  it('opens a press once, and only the main button’s', () => {
    const { presses, mouse } = pane();
    const open = vi.fn();
    presses.hover(range, open);
    mouse('mousedown', 10, 5, { button: 2 });
    mouse('mouseup', 10, 5, { button: 2 });
    expect(open).not.toHaveBeenCalled();
    mouse('mousedown', 10, 5);
    mouse('mouseup', 10, 5);
    mouse('mouseup', 10, 5);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('takes a link over several rows from its first cell to its last, wherever the terminal is scrolled', () => {
    const { presses, mouse, buffer } = pane();
    const open = vi.fn();
    buffer.active.viewportY = 100;
    presses.hover({ start: { x: 90, y: 105 }, end: { x: 5, y: 106 } }, open);
    mouse('mousedown', 95, 5);
    // Output scrolls the terminal while the button is held: the pointer is still where the link was pressed.
    buffer.active.viewportY = 103;
    mouse('mouseup', 3, 6);
    expect(open).toHaveBeenCalledTimes(1);
    buffer.active.viewportY = 100;
    mouse('mousedown', 95, 5);
    mouse('mouseup', 6, 6);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('opens a link the output moved just before the press, not drawn yet', () => {
    const { presses, mouse, buffer } = pane();
    const open = vi.fn();
    presses.hover(range, open);
    buffer.active.viewportY = 1;
    mouse('mousedown', 10, 5);
    mouse('mouseup', 10, 5);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('opens the link a look at the press finds, or the one still drawn if it finds none', () => {
    const { presses, mouse, look } = pane();
    const [open, other] = [vi.fn(), vi.fn()];
    presses.hover(range, open);
    look.mockImplementationOnce(() => {
      presses.leave();
      presses.hover(range, other);
    });
    mouse('mousedown', 10, 5);
    mouse('mouseup', 10, 5);
    expect(other).toHaveBeenCalledTimes(1);
    presses.hover(range, open);
    look.mockImplementationOnce(() => presses.leave());
    mouse('mousedown', 10, 5);
    mouse('mouseup', 10, 5);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('opens no link the look at the press finds gone, once one of its rows was drawn again', () => {
    const { presses, mouse, look, render } = pane();
    const open = vi.fn();
    const twoRows = { start: { x: 1, y: 5 }, end: { x: 40, y: 6 } };
    look.mockImplementation(() => presses.leave());
    presses.hover(twoRows, open);
    render(5, 5);
    mouse('mousedown', 10, 6);
    mouse('mouseup', 10, 6);
    expect(open).not.toHaveBeenCalled();
    // Other rows drawn change nothing.
    presses.hover(twoRows, open);
    render(6, 19);
    mouse('mousedown', 10, 6);
    mouse('mouseup', 10, 6);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('opens no link the look at the press finds gone, if it was come upon in a drag', () => {
    const { presses, mouse, look } = pane();
    const open = vi.fn();
    mouse('mousedown', 60, 5);
    // xterm answers a drag from the links it had on the row, which may have been drawn again since.
    presses.hover(range, open);
    mouse('mouseup', 10, 5);
    look.mockImplementation(() => presses.leave());
    mouse('mousedown', 10, 5);
    mouse('mouseup', 10, 5);
    expect(open).not.toHaveBeenCalled();
  });

  it('takes up again after a release the page never heard', () => {
    const { presses, mouse, look } = pane();
    const open = vi.fn();
    mouse('mousedown', 60, 5);
    presses.hover(range, open);
    // A link still there opens at once, and its release is heard.
    mouse('mousedown', 10, 5);
    mouse('mouseup', 10, 5);
    expect(open).toHaveBeenCalledTimes(1);
    // One the look at the press finds gone, but still drawn, opens again from then on.
    presses.hover(range, open);
    look.mockImplementation(() => presses.leave());
    mouse('mousedown', 10, 5);
    mouse('mouseup', 10, 5);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('forgets a press let go outside the terminal', () => {
    const { presses, mouse } = pane();
    const open = vi.fn();
    presses.hover(range, open);
    mouse('mousedown', 10, 5);
    mouse('mouseup', 10, 5, outside);
    mouse('mousedown', 10, 5, outside);
    mouse('mouseup', 10, 5);
    expect(open).not.toHaveBeenCalled();
  });

  it('hears nothing once disposed', () => {
    const { presses, mouse } = pane();
    const open = vi.fn();
    presses.hover(range, open);
    presses.dispose();
    mouse('mousedown', 10, 5);
    mouse('mouseup', 10, 5);
    expect(open).not.toHaveBeenCalled();
  });
});

describe('linkPresses, for a link a plain click opens too', () => {
  /** Reports of the main button, as a program with the mouse on hears them. */
  const PRESS = '\x1b[<0;10;5M';
  const MOVE = '\x1b[<32;11;5M';
  const RELEASE = '\x1b[<0;10;5m';
  /** A pane whose program has the mouse, on the link. `press`, `move` and `release` report after the page has heard them, as xterm does. */
  const onLink = () => {
    const it = pane();
    const open = vi.fn(() => true);
    it.presses.hover(range, open, true);
    const press = (more: object = {}, column = 10) => {
      it.mouse('mousedown', column, 5, { detail: 1, ...more });
      it.input(PRESS);
    };
    const move = (column: number, more: object = {}) => {
      it.mouse('mousemove', column, 5, { buttons: 1, ...more });
      it.input(MOVE);
    };
    const release = (more: object = {}, column = 10) => {
      it.mouse('mouseup', column, 5, more);
      it.input(RELEASE);
    };
    return { ...it, open, press, move, release };
  };

  it('opens on a plain click, which its program never hears', () => {
    const { open, press, release, sent, input } = onLink();
    press();
    release();
    expect(open).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
    input('typed');
    expect(sent).toEqual(['typed']);
  });

  it('keeps a ⌘-click it opens from its program too', () => {
    const { open, press, release, sent } = onLink();
    press({ metaKey: true });
    release({ metaKey: true });
    expect(open).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });

  it('opens nothing on a drag, though it ends where it began, and passes it on whole', () => {
    const { open, press, move, release, sent } = onLink();
    press();
    expect(sent).toEqual([]);
    move(11);
    expect(sent).toEqual([PRESS, MOVE]);
    move(10);
    release();
    expect(open).not.toHaveBeenCalled();
    expect(sent).toEqual([PRESS, MOVE, MOVE, RELEASE]);
  });

  it('takes a tremble of a pixel or two as a click', () => {
    const { open, press, mouse, release } = onLink();
    press();
    mouse('mousemove', 10.2, 5, { buttons: 1 });
    release();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('opens one page on a double-click, and keeps all of it from its program', () => {
    const { open, press, release, sent } = onLink();
    press();
    release();
    press({ detail: 2 });
    release({ detail: 2 });
    expect(open).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });

  it.each([{}, { metaKey: true }])('opens though a tremble selected a character, which it clears so that the next click opens too, with %o held', (keys) => {
    const { open, press, mouse, release, selection } = onLink();
    press(keys);
    mouse('mousemove', 10.2, 5, { buttons: 1, ...keys });
    selection.has = true;
    release(keys, 10.2);
    expect(open).toHaveBeenCalledTimes(1);
    expect(selection.has).toBe(false);
    press();
    release();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('opens on the click after one that cleared a selection, though that one trembled', () => {
    const { open, press, release, selection } = onLink();
    selection.has = true;
    press();
    release({}, 10.2);
    expect(open).not.toHaveBeenCalled();
    expect(selection.has).toBe(false);
    press();
    release();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('keeps the selection a ⇧⌘ click extends', () => {
    const { press, release, selection } = onLink();
    selection.has = true;
    press({ shiftKey: true, metaKey: true });
    release({ shiftKey: true, metaKey: true });
    expect(selection.has).toBe(true);
  });

  it('opens nothing on a click that clears a selection, nor on the double-click after it, which selects a word', () => {
    const { open, press, release, selection, sent } = onLink();
    selection.has = true;
    press();
    selection.has = false;
    release();
    press({ detail: 2 });
    selection.has = true;
    release({ detail: 2 });
    expect(selection.has).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect(sent).toEqual([PRESS, RELEASE, PRESS, RELEASE]);
  });

  it.each([{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: true }])('takes no click with %o held at the press alone as a plain one', (key) => {
    const { open, press, release, sent } = onLink();
    press(key);
    release();
    expect(open).not.toHaveBeenCalled();
    expect(sent).toEqual([PRESS, RELEASE]);
  });

  it('passes on a click let go off the link', () => {
    const { open, press, release, sent } = onLink();
    press({}, 40);
    release({}, 40.6);
    expect(open).not.toHaveBeenCalled();
    expect(sent).toEqual([PRESS, RELEASE]);
  });

  it('passes on a click that opened nothing', () => {
    const { open, press, release, sent } = onLink();
    open.mockReturnValue(false);
    press();
    release();
    expect(sent).toEqual([PRESS, RELEASE]);
  });

  it('passes on the press before, when the page never heard its release', () => {
    const { press, release, sent, open } = onLink();
    press();
    press();
    expect(sent).toEqual([PRESS]);
    release();
    expect(sent).toEqual([PRESS]);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("leaves another link's clicks to its program as well", () => {
    const { presses, mouse, input, sent } = pane();
    presses.hover(range, vi.fn(() => true));
    mouse('mousedown', 10, 5, { metaKey: true });
    input(PRESS);
    mouse('mouseup', 10, 5, { metaKey: true });
    input(RELEASE);
    expect(sent).toEqual([PRESS, RELEASE]);
  });
});
