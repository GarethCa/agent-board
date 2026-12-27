import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../ui';
import type { SplitOffers } from './split-menu';

// What each view gives the split icon's menu.
const given = vi.hoisted(() => ({ offers: undefined as SplitOffers | undefined }));
vi.mock('./split-menu', () => ({
  SplitMenu: ({ children, ...offers }: SplitOffers & { children: unknown }) => {
    given.offers = offers;
    return children;
  },
}));

const { TabStrip } = await import('./TabStrip');
const { SplitButton } = await import('../board/agent-view/AgentViewHeader');

type Adds = NonNullable<Parameters<typeof TabStrip>[0]['adds']>;
const openOther = vi.fn();
const split = vi.fn();
const adds = { named: false, shell: vi.fn(), sessions: [{ key: 'b', label: 'Reviewer', open: openOther }], onSplit: split } as unknown as Adds;
const draw = (view: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(createElement(ToastProvider, null, view));

const strip = () => createElement(TabStrip, { tabs: [], active: '', onSelect: () => {}, onClose: () => {}, adds } as unknown as Parameters<typeof TabStrip>[0]);
const showBeside = vi.fn();
const button = (more: Partial<Parameters<typeof SplitButton>[0]> = {}) =>
  createElement(SplitButton, { split: undefined, paneRow: { adds: () => adds, split }, inTile: false, beside: [{ id: 'b', label: 'Reviewer', onSelect: showBeside }] as never, onEnd: () => {}, ...more });

beforeEach(() => {
  vi.clearAllMocks();
  given.offers = undefined;
});

describe("what the split icon opens in a shell's window", () => {
  it('is a new shell in a pane beside this one', () => {
    draw(strip());
    given.offers?.newShell?.();
    expect(split).toHaveBeenCalledOnce();
  });

  it('is another session beside this pane, not in its place', () => {
    draw(strip());
    given.offers?.sessions[0]?.open();
    expect(openOther).toHaveBeenCalledExactlyOnceWith(true);
  });
});

describe("what the split icon opens in an open agent's view", () => {
  it("is a new shell beside the agent's pane, or another session beside it", () => {
    draw(button());
    given.offers?.newShell?.();
    expect(split).toHaveBeenCalledOnce();
    given.offers?.sessions[0]?.open();
    expect(showBeside).toHaveBeenCalledOnce();
  });

  it('is no new shell in an expanded tile, before its pane is up, or where no shell can open', () => {
    for (const more of [{ inTile: true }, { paneRow: undefined }, { paneRow: { adds: () => ({ ...adds, shell: undefined }) as Adds, split } }]) {
      draw(button(more));
      expect(given.offers).toBeDefined();
      expect(given.offers?.newShell).toBeUndefined();
    }
  });

  it('has the same name in both views', () => {
    for (const view of [strip(), button()]) expect(draw(view)).toContain('aria-label="Split"');
  });
});
