import { describe, expect, test } from 'vitest';
import { composerKey, droppedPath, pastedImages } from './composer-input';

const key = (init: Partial<Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'metaKey' | 'ctrlKey' | 'isComposing'>>) =>
  composerKey({ key: 'Enter', shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, isComposing: false, ...init });

describe("the composer's keys", () => {
  test('Enter sends', () => {
    expect(key({})).toBe('send');
  });

  test('Shift+Enter and Option+Enter make a new line, as in the terminal', () => {
    expect(key({ shiftKey: true })).toBe('newline');
    expect(key({ altKey: true })).toBe('newline');
  });

  test('Enter that ends an input method composition, other keys and other modifiers are left to the box', () => {
    expect(key({ isComposing: true })).toBeUndefined();
    expect(key({ key: 'a' })).toBeUndefined();
    expect(key({ metaKey: true })).toBeUndefined();
    expect(key({ ctrlKey: true })).toBeUndefined();
  });
});

describe("a pasted image's path", () => {
  test('is escaped as a terminal pastes a dropped file, so a space does not split it', () => {
    expect(droppedPath('/data/Library/Application Support/agent-board/pasted-images/ab12.png')).toBe(
      '/data/Library/Application\\ Support/agent-board/pasted-images/ab12.png',
    );
    expect(droppedPath("/tmp/it's (1).png")).toBe("/tmp/it\\'s\\ \\(1\\).png");
    expect(droppedPath('/tmp/plain-name_2.png')).toBe('/tmp/plain-name_2.png');
    expect(droppedPath('/srv/josé/Ünïcode 日本/a.png')).toBe('/srv/josé/Ünïcode\\ 日本/a.png');
  });
});

describe('pastedImages', () => {
  const file = (type: string) => new File(['x'], 'a', { type });
  const clipboard = (files: File[], text = '') => ({ files: files as unknown as FileList, getData: () => text });
  test('keeps only the image files, in order', () => {
    expect(pastedImages(clipboard([file('image/png'), file('text/plain'), file('image/jpeg')])).map((f) => f.type)).toEqual(['image/png', 'image/jpeg']);
  });
  test('none for a paste without data or files', () => {
    expect(pastedImages(null)).toEqual([]);
    expect(pastedImages(clipboard([]))).toEqual([]);
  });
  test('none when the clipboard also has text, as a spreadsheet copy does', () => {
    expect(pastedImages(clipboard([file('image/png')], 'a\tb'))).toEqual([]);
  });
});
