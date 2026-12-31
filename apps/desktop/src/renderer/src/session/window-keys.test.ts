import { describe, expect, it } from 'vitest';
import { closesShownWindow, isRunGateKey, ownTabNotice, runGateShortcut, windowPaneKey } from './window-keys';

const press = (code: string, keys: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>> = {}) => ({
  code,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...keys,
});

describe("a session window's pane keys", () => {
  it('are ⌘T, ⇧⌘T, ⌘W, ⌘D, ⇧⌘D, ⌘1–9 and ⌘⌥ arrows on macOS', () => {
    const mac = (code: string, keys = {}) => windowPaneKey(press(code, { metaKey: true, ...keys }), true);
    expect(mac('KeyT')).toEqual({ kind: 'newTab' });
    expect(mac('KeyT', { shiftKey: true })).toEqual({ kind: 'reopen' });
    expect(mac('KeyW')).toEqual({ kind: 'close' });
    expect(mac('KeyD')).toEqual({ kind: 'split', direction: 'horizontal' });
    expect(mac('KeyD', { shiftKey: true })).toEqual({ kind: 'split', direction: 'vertical' });
    expect(mac('Digit3')).toEqual({ kind: 'tab', digit: 3 });
    expect(mac('ArrowRight', { altKey: true })).toEqual({ kind: 'focus', direction: 'right' });
    expect(mac('KeyX')).toBeUndefined();
    expect(windowPaneKey(press('KeyD', { ctrlKey: true }), true)).toBeUndefined();
    expect(mac('Digit3', { shiftKey: true })).toBeUndefined();
    expect(mac('Digit3', { altKey: true })).toBeUndefined();
  });

  it("leave ⌘- and ⌘_ to the text and interface size, on a French keyboard where they are digits' keys", () => {
    const typed = (key: string, code: string) => windowPaneKey({ ...press(code, { metaKey: true }), key }, true);
    expect(typed('-', 'Digit6')).toBeUndefined();
    expect(typed('_', 'Digit8')).toBeUndefined();
    expect(typed('é', 'Digit2')).toEqual({ kind: 'tab', digit: 2 });
  });

  it('are Ctrl+Shift elsewhere, with Ctrl+Shift+Alt+D below and Ctrl+Shift+Alt arrows, leaving Ctrl alone to the terminal', () => {
    const other = (code: string, keys = {}) => windowPaneKey(press(code, { ctrlKey: true, shiftKey: true, ...keys }), false);
    expect(other('KeyT')).toEqual({ kind: 'newTab' });
    // No key of its own there: Ctrl+Shift+T is New shell tab's.
    expect(other('KeyT', { altKey: true })).toBeUndefined();
    expect(other('KeyW')).toEqual({ kind: 'close' });
    expect(other('KeyD')).toEqual({ kind: 'split', direction: 'horizontal' });
    expect(other('KeyD', { altKey: true })).toEqual({ kind: 'split', direction: 'vertical' });
    expect(other('Digit9')).toEqual({ kind: 'tab', digit: 9 });
    expect(other('ArrowLeft', { altKey: true })).toEqual({ kind: 'focus', direction: 'left' });
    expect(windowPaneKey(press('KeyD', { ctrlKey: true }), false)).toBeUndefined();
    expect(windowPaneKey(press('KeyW', { ctrlKey: true }), false)).toBeUndefined();
  });
});

describe('Run gate', () => {
  const key = (fields: Partial<KeyboardEvent>) => ({ metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, code: 'KeyG', ...fields });

  it('is ⌘⇧G on macOS and Ctrl+Shift+G elsewhere, and nothing else', () => {
    expect(isRunGateKey(key({ metaKey: true, shiftKey: true }), true)).toBe(true);
    expect(isRunGateKey(key({ metaKey: true }), true)).toBe(false);
    expect(isRunGateKey(key({ ctrlKey: true, shiftKey: true }), false)).toBe(true);
    expect(isRunGateKey(key({ ctrlKey: true }), false)).toBe(false);
    expect(isRunGateKey(key({ metaKey: true, shiftKey: true, code: 'KeyD' }), true)).toBe(false);
    expect(runGateShortcut(true)).toBe('⌘⇧G');
    expect(runGateShortcut(false)).toBe('Ctrl+Shift+G');
  });
});

describe("the keys for the sides of an agent's screen", () => {
  it('are ⌃⌘ arrows and ⇧⌘↵ on macOS, Shift+Alt arrows and Ctrl+Shift+Enter elsewhere', () => {
    expect(windowPaneKey(press('ArrowRight', { metaKey: true, ctrlKey: true }), true, true)).toEqual({ kind: 'move', direction: 'right' });
    expect(windowPaneKey(press('ArrowUp', { shiftKey: true, altKey: true }), false, true)).toEqual({ kind: 'move', direction: 'up' });
    const enter = (keys: object) => ({ ...press('Enter', keys), key: 'Enter' });
    expect(windowPaneKey(enter({ metaKey: true, shiftKey: true }), true, true)).toEqual({ kind: 'bigger' });
    expect(windowPaneKey(enter({ ctrlKey: true, shiftKey: true }), false, true)).toEqual({ kind: 'bigger' });
    // ⌘↵ sends, and ⇧↵ is a new line.
    for (const keys of [{ metaKey: true }, { shiftKey: true }]) expect(windowPaneKey(enter(keys), true, true)).toBeUndefined();
  });

  it("are the terminal's in any other window, and leave the other way's modifiers alone", () => {
    expect(windowPaneKey(press('ArrowLeft', { metaKey: true, ctrlKey: true }), true)).toBeUndefined();
    expect(windowPaneKey(press('ArrowLeft', { shiftKey: true, altKey: true }), false)).toBeUndefined();
    expect(windowPaneKey({ ...press('Enter', { ctrlKey: true, shiftKey: true }), key: 'Enter' }, false)).toBeUndefined();
    expect(windowPaneKey(press('ArrowLeft', { shiftKey: true, altKey: true }), true, true)).toBeUndefined();
    expect(windowPaneKey(press('ArrowLeft', { metaKey: true, altKey: true }), true, true)).toEqual({ kind: 'focus', direction: 'left' });
    expect(windowPaneKey(press('ArrowLeft', { ctrlKey: true, shiftKey: true, altKey: true }), false, true)).toEqual({ kind: 'focus', direction: 'left' });
  });
});

describe('the close key on a tab that cannot be closed', () => {
  it('says whose it is: an agent\'s own tab, or a shell\'s only one', () => {
    expect(ownTabNotice('agent')).toBe("An agent's own tab can't be closed.");
    expect(ownTabNotice('shell')).toBe("A shell's only tab can't be closed.");
    expect(ownTabNotice('view')).toBe("This tab can't be closed.");
  });
});

describe('⌘W with a session window shown on the board', () => {
  const heard = (code: string, keys: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>>, more: { defaultPrevented?: boolean; repeat?: boolean } = {}) => ({
    ...press(code, keys),
    defaultPrevented: false,
    repeat: false,
    ...more,
  });

  it('closes it when nothing took the press first: the focus on the board, or in its header', () => {
    expect(closesShownWindow(heard('KeyW', { metaKey: true }), true)).toBe(true);
    expect(closesShownWindow(heard('KeyW', { ctrlKey: true, shiftKey: true }), false)).toBe(true);
  });

  it("leaves a press a tab's close took, a held key, and other keys alone", () => {
    expect(closesShownWindow(heard('KeyW', { metaKey: true }, { defaultPrevented: true }), true)).toBe(false);
    expect(closesShownWindow(heard('KeyW', { metaKey: true }, { repeat: true }), true)).toBe(false);
    expect(closesShownWindow(heard('KeyW', { metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(closesShownWindow(heard('KeyT', { metaKey: true }), true)).toBe(false);
    // Off macOS Ctrl+W is the terminal's (delete a word).
    expect(closesShownWindow(heard('KeyW', { ctrlKey: true }), false)).toBe(false);
  });
});
