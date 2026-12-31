import { describe, expect, it } from 'vitest';
import { sizeKey, sizePress } from './size-press';

describe('the size keys', () => {
  const key = (code: string, key: string, held: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>>) => ({ code, key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...held });

  it('reads + (or =, the same key unshifted), - and 0', () => {
    expect(sizeKey('+')).toBe('bigger');
    expect(sizeKey('=')).toBe('bigger');
    expect(sizeKey('-')).toBe('smaller');
    expect(sizeKey('0')).toBe('reset');
    expect(sizeKey('a')).toBeUndefined();
  });

  it('are ⌘+ ⌘- ⌘0 on macOS', () => {
    expect(sizePress(key('Equal', '=', { metaKey: true }), true)).toBe('bigger');
    expect(sizePress(key('Minus', '-', { metaKey: true }), true)).toBe('smaller');
    expect(sizePress(key('Digit0', '0', { metaKey: true }), true)).toBe('reset');
    expect(sizePress(key('Minus', '-', { ctrlKey: true }), true)).toBeUndefined();
  });

  it('are Ctrl+Shift elsewhere, so plain Ctrl+- stays undo', () => {
    expect(sizePress(key('Equal', '+', { ctrlKey: true, shiftKey: true }), false)).toBe('bigger');
    expect(sizePress(key('Minus', '_', { ctrlKey: true, shiftKey: true }), false)).toBe('smaller');
    expect(sizePress(key('Digit0', ')', { ctrlKey: true, shiftKey: true }), false)).toBe('reset');
    expect(sizePress(key('Minus', '-', { ctrlKey: true }), false)).toBeUndefined();
    expect(sizePress(key('Equal', '=', { ctrlKey: true }), false)).toBeUndefined();
    expect(sizePress(key('Digit0', '0', { ctrlKey: true }), false)).toBeUndefined();
    expect(sizePress(key('Minus', '_', { ctrlKey: true, shiftKey: true, altKey: true }), false)).toBeUndefined();
  });
});
