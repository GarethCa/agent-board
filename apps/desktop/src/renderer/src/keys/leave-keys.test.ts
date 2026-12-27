import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The hook runs as a plain function here: its ref holds what it is given, and its effect runs at once.
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useRef: (value: unknown) => ({ current: value }), useEffect: (effect: () => void) => effect() }));
const esc = vi.hoisted(() => ({ steps: [] as { when: (event: KeyboardEvent) => boolean; run: () => void }[] }));
vi.mock('./esc-ladder', () => ({ useEscStep: (_rung: string, when: (event: KeyboardEvent) => boolean, run: () => void) => esc.steps.push({ when, run }) }));

vi.mock('../board/commands', () => ({ useBoardCommands: () => ({ selectNode: () => {} }) }));

const { followEscapeHatch, leaveToTile, useLeaveKeys } = await import('./escape-hatch');
const { BackToTileButton } = await import('../board/BackToTile');
const { useMinimiseOnClickOutside } = await import('../session/window-chrome');
const { keyText } = await import('./registry');
const mac = keyText('window.leave').startsWith('⌘');

/** Stands in for the elements the keys look at: a window drawn over its tile, with the focus in it. */
class FakeElement {
  isConnected = true;
  dataset: Record<string, string> = {};
  draft: FakeElement | null = null;
  closest(selector: string) {
    return selector.includes('.session-window') ? this : null;
  }
  contains = () => true;
  matches = () => false;
  querySelector = (selector: string) => (selector === '[data-unsaved]' ? this.draft : null);
  querySelectorAll = () => [];
  getClientRects = () => [1];
  getAttribute = () => null;
  hasAttribute = () => true;
  focus = () => {};
}

describe('the keys that leave a session window', () => {
  let press: (event: unknown) => void;
  beforeEach(() => {
    esc.steps.length = 0;
    vi.stubGlobal('Element', FakeElement);
    vi.stubGlobal('Node', FakeElement);
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('requestAnimationFrame', () => 0);
    const listen = (_type: string, listener: (event: unknown) => void) => (press = listener);
    vi.stubGlobal('window', { addEventListener: listen });
    vi.stubGlobal('document', { activeElement: null, body: {}, documentElement: { dataset: {} }, addEventListener: listen, querySelector: () => null, querySelectorAll: () => [] });
    followEscapeHatch();
  });
  afterEach(() => vi.unstubAllGlobals());

  const leaveEvent = (target: FakeElement) => ({ key: 'Escape', code: 'Escape', metaKey: mac, ctrlKey: !mac, shiftKey: !mac, altKey: false, target, preventDefault: () => {}, stopPropagation: () => {}, stopImmediatePropagation: () => {} });

  it('⌘Esc takes the way back, and plain Esc the one of its own', () => {
    const surface = new FakeElement();
    const back = vi.fn();
    const minimise = vi.fn();
    useLeaveKeys({ current: surface as unknown as HTMLElement }, { leave: back }, { leave: minimise });
    esc.steps[0]!.run();
    expect([back.mock.calls.length, minimise.mock.calls.length]).toEqual([0, 1]);
    press(leaveEvent(surface));
    expect([back.mock.calls.length, minimise.mock.calls.length]).toEqual([1, 1]);
  });

  it('both go back with no other way for Esc, as a pop-up and an expanded tile have none', () => {
    const surface = new FakeElement();
    const back = vi.fn();
    useLeaveKeys({ current: surface as unknown as HTMLElement }, { leave: back });
    esc.steps[0]!.run();
    press(leaveEvent(surface));
    expect(back).toHaveBeenCalledTimes(2);
  });

  it('×, ⌘Esc, Esc and Minimise all go back to an unsaved draft instead, and lose nothing', () => {
    const surface = new FakeElement();
    const field = { focus: vi.fn() };
    surface.draft = Object.assign(new FakeElement(), { querySelector: () => field });
    const from = { current: surface as unknown as HTMLElement };
    const back = vi.fn();
    const minimise = vi.fn();
    useLeaveKeys(from, { leave: back }, { leave: minimise });
    const cross = BackToTileButton({ from, leave: back, label: 'Back to its tile' }) as ReactElement<{ onClick(): void }>;
    const ways = [() => cross.props.onClick(), () => press(leaveEvent(surface)), () => esc.steps[0]!.run(), () => leaveToTile(from.current, minimise)];
    ways.forEach((way, index) => {
      way();
      expect(field.focus).toHaveBeenCalledTimes(index + 1);
    });
    expect(back).not.toHaveBeenCalled();
    expect(minimise).not.toHaveBeenCalled();
    // Saved, × leaves again.
    surface.draft = null;
    cross.props.onClick();
    expect(back).toHaveBeenCalledOnce();
  });

  it('neither does anything in a window of its own, which has no tile to go back to', () => {
    const surface = new FakeElement();
    useLeaveKeys({ current: surface as unknown as HTMLElement }, undefined);
    const event = { ...leaveEvent(surface), metaKey: false, ctrlKey: false, shiftKey: false } as unknown as KeyboardEvent;
    expect(esc.steps[0]!.when(event)).toBe(false);
    expect(() => press(leaveEvent(surface))).not.toThrow();
  });

  it('neither leaves a draft not yet saved', () => {
    const surface = new FakeElement();
    surface.draft = new FakeElement();
    const back = vi.fn();
    const minimise = vi.fn();
    useLeaveKeys({ current: surface as unknown as HTMLElement }, { leave: back }, { leave: minimise });
    esc.steps[0]!.run();
    press(leaveEvent(surface));
    expect(back).not.toHaveBeenCalled();
    expect(minimise).not.toHaveBeenCalled();
  });
});

describe('a click on the board outside a session window', () => {
  let listeners: Map<string, Set<(event: unknown) => void>>;
  let surface: FakeElement;
  let field: { focus: ReturnType<typeof vi.fn> };
  const minimise = vi.fn();

  /** Sends an event to the document's listeners as it stands, and says whether it was kept from the board. */
  const send = (type: string, target: FakeElement) => {
    const event = { target, stopPropagation: vi.fn(), preventDefault: vi.fn() };
    for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
    return event.stopPropagation.mock.calls.length > 0 && event.preventDefault.mock.calls.length > 0;
  };
  const outside = (within = '') => Object.assign(new FakeElement(), { closest: (selector: string) => (within !== '' && selector.includes(within) ? {} : null) });

  beforeEach(() => {
    vi.useFakeTimers();
    listeners = new Map();
    minimise.mockClear();
    vi.stubGlobal('Element', FakeElement);
    vi.stubGlobal('Node', FakeElement);
    vi.stubGlobal('document', {
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
      removeEventListener: (type: string, listener: (event: unknown) => void) => listeners.get(type)?.delete(listener),
    });
    field = { focus: vi.fn() };
    surface = Object.assign(new FakeElement(), { contains: (node: unknown) => node === surface, offsetParent: { contains: () => true } });
    useMinimiseOnClickOutside({ current: surface as unknown as HTMLElement }, minimise);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const edit = () => (surface.draft = Object.assign(new FakeElement(), { querySelector: () => field }));

  it('minimises it with no draft, and the press goes on to the board', () => {
    const tile = outside();
    expect(['pointerdown', 'mousedown', 'pointerup', 'click'].map((type) => send(type, tile))).toEqual([false, false, false, false]);
    expect(minimise).toHaveBeenCalledOnce();
  });

  it('minimises it from one of the board’s own buttons, which is not pressed', () => {
    const button = outside('.ui-island');
    expect(['pointerdown', 'mousedown', 'pointerup', 'click'].map((type) => send(type, button))).toEqual([false, false, false, true]);
    expect(minimise).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(send('click', button)).toBe(false);
  });

  it('keeps it open with an unsaved draft, the focus in the draft and nothing on the board pressed', () => {
    edit();
    const tile = outside();
    expect(['pointerdown', 'mousedown', 'contextmenu', 'pointerup', 'click', 'dblclick'].map((type) => send(type, tile))).toEqual([true, true, true, false, true, true]);
    expect(field.focus).toHaveBeenCalledOnce();
    expect(minimise).not.toHaveBeenCalled();
    // Only that press: the next one is heard, and minimises it once the draft is saved.
    vi.runAllTimers();
    expect(send('click', tile)).toBe(false);
    surface.draft = null;
    expect(send('pointerdown', tile)).toBe(false);
    expect(minimise).toHaveBeenCalledOnce();
  });

  it('does not act on a press in the window or on the dock, which has its own action and does not ask about a draft', () => {
    edit();
    expect(send('pointerdown', surface)).toBe(false);
    expect(send('pointerdown', outside('.session-dock'))).toBe(false);
    expect(field.focus).not.toHaveBeenCalled();
    expect(minimise).not.toHaveBeenCalled();
  });
});
