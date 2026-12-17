import { describe, expect, it } from 'vitest';
import { agentViewKey, keyOutsideBody, takesViewKey, viewKeysEverywhere } from './agent-view-keys';

const press = (code: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>> = {}) => ({ code, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });
const MAC = { isMac: true };

describe("an open agent's view keys", () => {
  it('takes ⌘I for its details, wherever it is drawn', () => {
    expect(agentViewKey(press('KeyI', { metaKey: true }), { gated: false, ...MAC })).toBe('details');
    expect(agentViewKey(press('KeyI', { ctrlKey: true, shiftKey: true }), { gated: false, isMac: false })).toBe('details');
  });

  it('takes ⌘⇧G to run the gate of an agent that has one, and leaves it alone otherwise', () => {
    const gate = press('KeyG', { metaKey: true, shiftKey: true });
    expect(agentViewKey(gate, { gated: true, ...MAC })).toBe('run-gate');
    expect(agentViewKey(gate, { gated: false, ...MAC })).toBeUndefined();
  });

  it('takes ⌥⌘W to make a whiteboard in a huddle, and leaves it alone for one agent', () => {
    const key = press('KeyW', { metaKey: true, altKey: true });
    expect(agentViewKey(key, { gated: false, huddle: true, ...MAC })).toBe('new-whiteboard');
    expect(agentViewKey(key, { gated: false, ...MAC })).toBeUndefined();
    expect(agentViewKey(press('KeyW', { metaKey: true }), { gated: false, huddle: true, ...MAC })).toBeUndefined();
  });

  it('leaves every other key to what has the focus', () => {
    expect(agentViewKey(press('KeyI'), { gated: true, ...MAC })).toBeUndefined();
    expect(agentViewKey(press('KeyG', { metaKey: true }), { gated: true, ...MAC })).toBeUndefined();
  });
});

describe("where an open agent's view takes ⌘I and ⌘⇧G", () => {
  it("anywhere in a window that is its whole: a session window, or a window of its own", () => {
    expect(viewKeysEverywhere({ frame: {}, tile: undefined })).toBe(true);
    expect(takesViewKey(true, false)).toBe(true);
  });

  it('only with the focus in it among others on the board: its pop-up, or its expanded tile', () => {
    expect(viewKeysEverywhere({ frame: undefined, tile: undefined })).toBe(false);
    expect(viewKeysEverywhere({ frame: {}, tile: {} })).toBe(false);
    expect(takesViewKey(false, false)).toBe(false);
    expect(takesViewKey(false, true)).toBe(true);
  });
});

describe("the window's keys pressed in the header or the row", () => {
  // A node is a name here: a box contains the names listed for it.
  const box = (...names: string[]) => ({ contains: (node: unknown) => names.includes(node as string) });
  const root = box('row-tab', 'header', 'terminal');
  const body = box('terminal');
  const row = box('row-tab');
  // Beside the shelves, the row is drawn in the body, over the terminal's column.
  const bodyWithRow = box('row-tab', 'terminal');

  it("go to the body's panes from its header and row, which hold its tabs, as its own strip's did", () => {
    expect(keyOutsideBody('row-tab', root, body, row)).toBe(true);
    expect(keyOutsideBody('header', root, body, row)).toBe(true);
  });

  it('go to them from the row drawn in the body too, and not from the panes beside it', () => {
    expect(keyOutsideBody('row-tab', root, bodyWithRow, row)).toBe(true);
    expect(keyOutsideBody('header', root, bodyWithRow, row)).toBe(true);
    expect(keyOutsideBody('terminal', root, bodyWithRow, row)).toBe(false);
  });

  it('are left to the body inside it, which answers them itself, and to whatever is outside the view', () => {
    expect(keyOutsideBody('terminal', root, body, row)).toBe(false);
    expect(keyOutsideBody('board', root, body, row)).toBe(false);
    expect(keyOutsideBody(null, root, body, row)).toBe(false);
    expect(keyOutsideBody('row-tab', null, body, row)).toBe(false);
  });
});
