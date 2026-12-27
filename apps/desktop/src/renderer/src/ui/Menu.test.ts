// What an open menu's card does with a right-click, read from the props it hands Radix, and which of its rows scroll.
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type CardProps = { children?: ReactNode; onContextMenu?(event: { preventDefault(): void; stopPropagation(): void }): void };
const plain = vi.hoisted(() => ({ children }: { children?: ReactNode }) => children);
const card = vi.hoisted(() => ({ props: undefined as CardProps | undefined }));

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
