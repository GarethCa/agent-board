// What an open menu's card does with a right-click, an arrow key and a letter, read from the props it hands Radix, and which of its rows scroll.
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type CardProps = { children?: ReactNode; onContextMenu?(event: { preventDefault(): void; stopPropagation(): void }): void; onKeyDownCapture?(event: object): void; onKeyDown?(event: object): void };
const plain = vi.hoisted(() => ({ children }: { children?: ReactNode }) => children);
const card = vi.hoisted(() => ({ props: undefined as CardProps | undefined, submenu: undefined as CardProps | undefined }));

// The server renderer has no portals: the anchor is left out, and the card is drawn in place.
vi.mock('react-dom', async (original) => ({ ...(await original<object>()), createPortal: () => null }));
vi.stubGlobal('document', { body: null });
vi.mock('@radix-ui/react-dropdown-menu', async (original) => ({
  ...(await original<object>()),
  Portal: ({ children }: { children: ReactNode }) => children,
  Content: (props: CardProps) => {
    card.props = props;
    return props.children;
  },
  Sub: plain,
  SubTrigger: plain,
  SubContent: (props: CardProps) => {
    card.submenu = props;
    return props.children;
  },
  Item: plain,
  Separator: () => '|',
}));

const { ContextMenu, Menu } = await import('./Menu');

const entries = [{ label: 'Rename', onSelect: () => {} }];

/** Right-clicks the card drawn, and says what became of the event. */
function rightClick() {
  const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() };
  card.props?.onContextMenu?.(event);
  return event;
}

describe('a right-click inside an open menu', () => {
  beforeEach(() => {
    card.props = undefined;
  });

  it.each([
    ['a right-click menu', () => createElement(ContextMenu, { at: { x: 1, y: 2 }, label: 'Zone', entries, onClose: () => {} })],
    ["a button's menu", () => createElement(Menu, { entries, open: true, children: createElement('button') })],
  ])('does nothing, and never reaches what drew %s', (_name, menu) => {
    renderToStaticMarkup(menu());
    const event = rightClick();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });
});

describe('an arrow key in an open menu', () => {
  /** Presses `key` on row `at` of a card with `roles`, and says which row took the focus as it was pressed, and whether Radix is left out of it. */
  const press = (key: string, at: number, { roles = ['menuitem', 'menuitem', 'menuitem'], held = {}, inSubmenu = false, of = 'props' }: { roles?: string[]; held?: object; inSubmenu?: boolean; of?: 'props' | 'submenu' } = {}) => {
    renderToStaticMarkup(createElement(Menu, { entries: [{ label: 'Align', entries }], open: true, children: createElement('button') }));
    const focused: number[] = [];
    const own = { querySelectorAll: () => rows };
    const rows = roles.map((role, index) => {
      const each = { role, textContent: '', focus: () => focused.push(index), closest: (what: string): object => (what === '[role="menu"]' ? (inSubmenu ? {} : own) : each) };
      return each;
    });
    const event = { key, timeStamp: 0, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...held, target: rows[at], currentTarget: own, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    card[of]?.onKeyDownCapture?.(event);
    return { focused, taken: event.preventDefault.mock.calls.length > 0 };
  };

  it.each([
    ['a menu', 'props'],
    ['a submenu', 'submenu'],
  ] as const)('moves the focus of %s once, before the next key can come, and keeps Radix from moving it again', (_name, of) => {
    expect(press('ArrowDown', 0, { of })).toEqual({ focused: [1], taken: true });
    expect(press('ArrowUp', 0, { of })).toEqual({ focused: [2], taken: true });
    expect(press('End', 0, { of })).toEqual({ focused: [2], taken: true });
  });

  it('is left alone with a modifier, in a submenu, which has a card of its own, and for any other key', () => {
    const left = { focused: [], taken: false };
    expect(press('ArrowDown', 0, { held: { metaKey: true } })).toEqual(left);
    expect(press('ArrowDown', 0, { inSubmenu: true })).toEqual(left);
    for (const key of ['ArrowRight', 'Enter', ' ', 'Escape']) expect(press(key, 0)).toEqual(left);
  });

  it('leaves Home and End to a slider, and moves off it', () => {
    const roles = ['menuitem', 'slider', 'menuitem'];
    expect(press('Home', 1, { roles })).toEqual({ focused: [], taken: false });
    expect(press('ArrowDown', 1, { roles })).toEqual({ focused: [2], taken: true });
  });
});

describe('typing in an open menu', () => {
  /** An open card with a row for each of `labels`, the focus on the one at `at` (the card itself for -1), and what pressing keys in it does. */
  const open = (labels: string[], at: number, of: 'props' | 'submenu' = 'props') => {
    renderToStaticMarkup(createElement(Menu, { entries: [{ label: 'Align', entries }], open: true, children: createElement('button') }));
    let focused = at;
    const own = { querySelectorAll: () => rows, closest: (what: string): object | null => (what === '[role="menu"]' ? own : null) };
    const rows = labels.map((textContent, index) => {
      const each = { role: 'menuitem', textContent, focus: () => (focused = index), closest: (what: string): object => (what === '[role="menu"]' ? own : each) };
      return each;
    });
    return {
      /** Presses `key` at `timeStamp` where the focus is, no timer having run since the last, and says whether the row it is on is left to act on it. */
      press(key: string, { timeStamp = 0, inSubmenu = false, ...held }: { timeStamp?: number; inSubmenu?: boolean; shiftKey?: boolean; ctrlKey?: boolean } = {}) {
        const preventDefault = vi.fn();
        card[of]?.onKeyDownCapture?.({ key, timeStamp, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...held, target: inSubmenu ? { closest: () => ({}) } : focused === -1 ? own : rows[focused], currentTarget: own, preventDefault });
        return preventDefault.mock.calls.length === 0;
      },
      on: () => labels[focused],
    };
  };
  const labels = ['Ask Claude', 'Duplicate', 'Align', 'Reset rotation', 'Reset size', 'Delete'];

  it.each([
    ['a menu', 'props'],
    ['a submenu', 'submenu'],
  ] as const)('goes to its row before the next key can come, so Enter picks that one (%s)', (_name, of) => {
    const menu = open(labels, 5, of);
    menu.press('a');
    expect(menu.on()).toBe('Ask Claude');
    expect(menu.press('Enter')).toBe(true);
    expect(menu.on()).toBe('Ask Claude');
  });

  it('reads each letter from the row the one before went to, however quick', () => {
    const menu = open(labels, 2);
    menu.press('a');
    menu.press('l');
    expect(menu.on()).toBe('Align');
    const other = open(labels, 0);
    for (const key of ['d', 'e', 'l']) other.press(key);
    expect(other.on()).toBe('Delete');
    other.press('ArrowDown');
    expect(other.on()).toBe('Ask Claude');
  });

  it('works from the card, which has the focus on a right-click, and with a capital', () => {
    const menu = open(labels, -1);
    menu.press('D', { shiftKey: true });
    expect(menu.on()).toBe('Duplicate');
  });

  it('takes a Space inside a name as part of it, and leaves one before any letter to pick the row', () => {
    const menu = open(labels, 0);
    expect(menu.press(' ')).toBe(true);
    for (const key of 'reset') menu.press(key);
    expect(menu.press(' ')).toBe(false);
    menu.press('s');
    expect(menu.on()).toBe('Reset size');
  });

  it('starts again a second after the last letter, when a Space picks the row too', () => {
    const menu = open(labels, 0);
    menu.press('r', { timeStamp: 100 });
    menu.press('e', { timeStamp: 900 });
    expect(menu.on()).toBe('Reset rotation');
    expect(menu.press(' ', { timeStamp: 1900 })).toBe(true);
    menu.press('d', { timeStamp: 1901 });
    expect(menu.on()).toBe('Delete');
  });

  it('starts again after a submenu, however quick', () => {
    const menu = open(labels, 0);
    for (const key of 'al') menu.press(key);
    expect(menu.press('ArrowLeft', { inSubmenu: true })).toBe(true);
    menu.press('d');
    expect(menu.on()).toBe('Delete');
  });

  it('leaves a letter with a modifier alone, and stays put for one no row has', () => {
    const menu = open(labels, 0);
    expect(menu.press('d', { ctrlKey: true })).toBe(true);
    menu.press('x');
    expect(menu.on()).toBe('Ask Claude');
  });
});

describe("an open menu's rows", () => {
  const row = (label: string) => ({ label, onSelect: () => {} });
  /** What each part of the card holds: the parts in order, their rows' words run together. */
  const parts = (menu: ReactNode) =>
    renderToStaticMarkup(menu)
      .split(/<div class="ui-menu-(?=head"|rows"|foot")/)
      .slice(1)
      .map((part) => [part.slice(0, 4), part.slice(part.indexOf('>') + 1).replace(/<[^>]*>/g, '')]);

  it('scroll under its head, which stays, in a menu from a button and one from a right-click', () => {
    const wanted = [['head', 'Zone'], ['rows', 'RenameTidy']];
    const rows = [row('Rename'), row('Tidy')];
    expect(parts(createElement(Menu, { entries: rows, head: 'Zone', open: true, children: createElement('span') }))).toEqual(wanted);
    expect(parts(createElement(ContextMenu, { at: { x: 1, y: 2 }, label: 'Zone', head: 'Zone', entries: rows, onClose: () => {} }))).toEqual(wanted);
  });

  it('scroll over the foot, which stays, after them in the order the arrow keys go', () => {
    const menu = createElement(Menu, { entries: [row('New agent'), row('Huddle')], foot: [row('Make a prefab…'), row('Crew library…')], open: true, children: createElement('span') });
    expect(parts(menu)).toEqual([['rows', 'New agentHuddle'], ['foot', '|Make a prefab…Crew library…']]);
  });
});
