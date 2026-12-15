import { describe, expect, it } from 'vitest';
import { hidUsage, phoneKey } from './simulator-keys';

const MAC = { isMac: true, extended: true, simplified: false };
const press = (key: string, code: string, held: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>> = {}) => ({ key, code, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...held });

describe('a key’s HID usage, as a US keyboard has it', () => {
  it('gives the letters, the digits and the keys that edit a line', () => {
    expect([hidUsage('KeyA'), hidUsage('KeyZ'), hidUsage('Digit1'), hidUsage('Digit9'), hidUsage('Digit0')]).toEqual([0x04, 0x1d, 0x1e, 0x26, 0x27]);
    expect([hidUsage('Enter'), hidUsage('Backspace'), hidUsage('Tab'), hidUsage('Space')]).toEqual([0x28, 0x2a, 0x2b, 0x2c]);
  });

  it('gives the punctuation by where it is on a US keyboard', () => {
    expect([hidUsage('Minus'), hidUsage('Equal'), hidUsage('BracketLeft'), hidUsage('BracketRight'), hidUsage('Backslash')]).toEqual([0x2d, 0x2e, 0x2f, 0x30, 0x31]);
    expect([hidUsage('Semicolon'), hidUsage('Quote'), hidUsage('Backquote'), hidUsage('Comma'), hidUsage('Period'), hidUsage('Slash')]).toEqual([0x33, 0x34, 0x35, 0x36, 0x37, 0x38]);
  });

  it('gives the arrows, Delete and the modifiers', () => {
    expect([hidUsage('ArrowRight'), hidUsage('ArrowLeft'), hidUsage('ArrowDown'), hidUsage('ArrowUp'), hidUsage('Delete')]).toEqual([0x4f, 0x50, 0x51, 0x52, 0x4c]);
    expect([hidUsage('ControlLeft'), hidUsage('ShiftLeft'), hidUsage('AltLeft'), hidUsage('MetaLeft'), hidUsage('ShiftRight')]).toEqual([0xe0, 0xe1, 0xe2, 0xe3, 0xe5]);
  });

  it('gives none for a key the phone has no use for', () => {
    expect([hidUsage('F13'), hidUsage('MediaPlayPause'), hidUsage('')]).toEqual([undefined, undefined, undefined]);
  });
});

describe('what a key does while the phone has the keyboard', () => {
  it('lets go on Esc, whatever the setting for new keys', () => {
    expect(phoneKey(press('Escape', 'Escape'), MAC)).toEqual({ kind: 'letGo' });
    expect(phoneKey(press('Escape', 'Escape'), { ...MAC, extended: false })).toEqual({ kind: 'letGo' });
  });

  it('presses Home on ⌘⇧H, rotates on ⌘→ and takes a screenshot on ⌘S', () => {
    expect(phoneKey(press('H', 'KeyH', { metaKey: true, shiftKey: true }), MAC)).toEqual({ kind: 'home' });
    expect(phoneKey(press('ArrowRight', 'ArrowRight', { metaKey: true }), MAC)).toEqual({ kind: 'rotate' });
    expect(phoneKey(press('s', 'KeyS', { metaKey: true }), MAC)).toEqual({ kind: 'screenshot' });
  });

  it('types the rest on the phone, Shift and all', () => {
    expect(phoneKey(press('a', 'KeyA'), MAC)).toEqual({ kind: 'type', usage: 0x04 });
    expect(phoneKey(press('A', 'KeyA', { shiftKey: true }), MAC)).toEqual({ kind: 'type', usage: 0x04 });
    expect(phoneKey(press('Shift', 'ShiftLeft', { shiftKey: true }), MAC)).toEqual({ kind: 'type', usage: 0xe1 });
  });

  it('leaves the app’s own ⌘ keys, and a key the phone has no use for, to the app', () => {
    expect(phoneKey(press('k', 'KeyK', { metaKey: true }), MAC)).toEqual({ kind: 'app' });
    expect(phoneKey(press('F13', 'F13'), MAC)).toEqual({ kind: 'app' });
  });
});
