// What an open menu's card does with a right-click, read from the props it hands Radix.
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type CardProps = { onContextMenu?(event: { preventDefault(): void; stopPropagation(): void }): void };
const card = vi.hoisted(() => ({ props: undefined as CardProps | undefined }));

// The server renderer has no portals: the anchor is left out, and the card is drawn in place.
vi.mock('react-dom', async (original) => ({ ...(await original<object>()), createPortal: () => null }));
vi.stubGlobal('document', { body: null });
vi.mock('@radix-ui/react-dropdown-menu', async (original) => ({
  ...(await original<object>()),
  Portal: ({ children }: { children: ReactNode }) => children,
  Content: (props: CardProps) => {
    card.props = props;
    return null;
  },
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
