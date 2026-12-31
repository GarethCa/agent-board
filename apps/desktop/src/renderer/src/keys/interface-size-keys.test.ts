import { describe, expect, it, vi } from 'vitest';
import type { InterfaceSize } from '../../../shared/interface-size';
import { interfaceSizeKeys } from './interface-size-keys';
import { interfaceSizePress, pressed } from './registry';

type Held = Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'repeat', boolean>>;
const press = (key: string, code: string, held: Held = {}) => ({ key, code, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, repeat: false, ...held });

describe('the interface size keys', () => {
  it('are ⌘+ ⌘- ⌘0 on macOS, and Ctrl+Shift with them elsewhere, never plain Ctrl+-', () => {
    const mac = { isMac: true, extended: true };
    const other = { isMac: false, extended: true };
    expect(interfaceSizePress(press('=', 'Equal', { metaKey: true }), mac)).toBe('bigger');
    expect(interfaceSizePress(press('-', 'Minus', { metaKey: true }), mac)).toBe('smaller');
    expect(interfaceSizePress(press('0', 'Digit0', { metaKey: true }), mac)).toBe('reset');
    expect(interfaceSizePress(press('_', 'Minus', { ctrlKey: true, shiftKey: true }), other)).toBe('smaller');
    expect(interfaceSizePress(press('-', 'Minus', { ctrlKey: true }), other)).toBeUndefined();
  });

  it('do nothing with Extended keyboard shortcuts off', () => {
    expect(interfaceSizePress(press('=', 'Equal', { metaKey: true }), { isMac: true, extended: false })).toBeUndefined();
  });
});

/** A German Mac keyboard's - and + are where a US one has / and ]. */
const GERMAN = [
  { event: press('-', 'Slash', { metaKey: true }), other: 'move.cheatSheetAnywhere' },
  { event: press('+', 'BracketRight', { metaKey: true }), other: 'window.next' },
] as const;

describe('a size key in the place of another key', () => {
  it('is the size key only, and the other key again with the size keys off', () => {
    for (const { event, other } of GERMAN) {
      expect(interfaceSizePress(event, { isMac: true, extended: true }), other).toBeDefined();
      expect(pressed(other, event, { isMac: true, extended: true }), other).toBe(false);
    }
    expect(interfaceSizePress(GERMAN[1].event, { isMac: true, extended: false })).toBeUndefined();
    expect(pressed('window.next', GERMAN[1].event, { isMac: true, extended: false })).toBe(true);
  });

  it('leaves the other key alone where it types its own sign', () => {
    expect(pressed('move.cheatSheetAnywhere', press('/', 'Slash', { metaKey: true }), { isMac: true, extended: true })).toBe(true);
    expect(pressed('window.next', press(']', 'BracketRight', { metaKey: true }), { isMac: true, extended: true })).toBe(true);
  });
});

describe('a window that answers them', () => {
  /** A window over a main that has `start` saved, and answers each call a turn later. */
  function answering(start: InterfaceSize) {
    let saved = start;
    const api = {
      get: vi.fn(async () => saved),
      set: vi.fn(async (size: InterfaceSize) => void (saved = size)),
    };
    const failed = vi.fn();
    const onKeyDown = interfaceSizeKeys(api, failed, { isMac: true, extended: true });
    const key = (key: string, code: string, { inTerminal = false, ...held }: Held & { inTerminal?: boolean } = {}) => {
      const event = {
        ...press(key, code, { metaKey: true, ...held }),
        target: { closest: (selector: string) => (inTerminal && selector === '.xterm' ? {} : null) },
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      };
      onKeyDown(event as unknown as KeyboardEvent);
      return event;
    };
    const settled = () => new Promise((resolve) => setTimeout(resolve));
    return { api, failed, key, settled, pick: (size: InterfaceSize) => void (saved = size) };
  }

  it('steps the setting from what is saved, quick presses each counting, and resets it', async () => {
    const { api, key, settled } = answering(100);
    key('=', 'Equal');
    key('=', 'Equal');
    key('=', 'Equal');
    key('-', 'Minus');
    await settled();
    expect(api.set.mock.calls).toEqual([[125], [150], [175], [150]]);
    key('0', 'Digit0');
    await settled();
    expect(api.set).toHaveBeenLastCalledWith(100);
  });

  it('steps from the saved size at once, and from one picked elsewhere since', async () => {
    const { api, key, settled, pick } = answering(175);
    key('=', 'Equal');
    await settled();
    pick(125);
    key('=', 'Equal');
    await settled();
    expect(api.set.mock.calls).toEqual([[200], [150]]);
  });

  it('leaves a press in a terminal, and any other key, alone', async () => {
    const { api, key, settled } = answering(100);
    for (const event of [key('=', 'Equal', { inTerminal: true }), key('k', 'KeyK')]) {
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(event.stopPropagation).not.toHaveBeenCalled();
    }
    await settled();
    expect(api.set).not.toHaveBeenCalled();
  });

  it('takes a held key once, and saves nothing at the end of the sizes', async () => {
    const { api, key, settled } = answering(200);
    expect(key('=', 'Equal').preventDefault).toHaveBeenCalled();
    expect(key('-', 'Minus', { repeat: true }).preventDefault).toHaveBeenCalled();
    await settled();
    expect(api.set).not.toHaveBeenCalled();
  });

  it('says when a size could not be saved, and goes on answering', async () => {
    const { api, failed, key, settled } = answering(100);
    api.set.mockRejectedValueOnce(new Error('disk full'));
    key('=', 'Equal');
    key('=', 'Equal');
    await settled();
    expect(failed.mock.calls).toEqual([[new Error('disk full')]]);
    expect(api.set.mock.calls).toEqual([[125], [125]]);
  });
});
