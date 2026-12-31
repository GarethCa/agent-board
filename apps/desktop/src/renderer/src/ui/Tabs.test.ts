import { describe, expect, it, vi } from 'vitest';
import { createElement, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { rovingIndex, Tabs, useRovingTabs } from './Tabs';

// A real tooltip mounts only on hover; this one writes its content on a wrapper, so a test can read it.
vi.mock('./Tooltip', () => ({
  Tooltip: ({ content, children }: { content: ReactNode; children: ReactNode }) => createElement('span', { 'data-tooltip': String(content) }, children),
}));

const html = (props: Partial<Parameters<typeof Tabs<string>>[0]>) =>
  renderToStaticMarkup(
    createElement(Tabs<string>, {
      'aria-label': 'Sources',
      value: 'b',
      onChange: () => undefined,
      tabs: [
        { id: 'a', label: 'Alpha', count: 3 },
        { id: 'b', label: 'Beta' },
      ],
      ...props,
    }),
  );

describe('rovingIndex', () => {
  it('moves along a row with ← →, round the ends, and to the ends with Home and End', () => {
    expect(rovingIndex('ArrowRight', 0, 3)).toBe(1);
    expect(rovingIndex('ArrowRight', 2, 3)).toBe(0);
    expect(rovingIndex('ArrowLeft', 0, 3)).toBe(2);
    expect(rovingIndex('Home', 2, 3)).toBe(0);
    expect(rovingIndex('End', 0, 3)).toBe(2);
  });

  it('moves down a column with ↑ ↓, which a row ignores, and ← → the other way round', () => {
    expect(rovingIndex('ArrowDown', 0, 3, 'vertical')).toBe(1);
    expect(rovingIndex('ArrowUp', 0, 3, 'vertical')).toBe(2);
    expect(rovingIndex('ArrowRight', 0, 3, 'vertical')).toBeUndefined();
    expect(rovingIndex('ArrowDown', 0, 3)).toBeUndefined();
  });

  it('ignores other keys and an empty row; from no pick, → goes to the first', () => {
    expect(rovingIndex('Enter', 0, 3)).toBeUndefined();
    expect(rovingIndex('ArrowRight', 0, 0)).toBeUndefined();
    expect(rovingIndex('ArrowRight', -1, 3)).toBe(0);
  });
});

describe('useRovingTabs', () => {
  const setUp = (orientation?: 'horizontal' | 'vertical') => {
    const focused: number[] = [];
    const tabs = [0, 1, 2].map((index) => ({ focus: () => focused.push(index) }));
    const list = { current: { querySelectorAll: () => tabs } as unknown as HTMLElement };
    const picked: string[] = [];
    let onKeyDown!: (event: KeyboardEvent) => void;
    const Row = () => {
      onKeyDown = useRovingTabs({ list, ids: ['a', 'b', 'c'], value: 'b', onChange: (id) => picked.push(id), orientation });
      return null;
    };
    renderToStaticMarkup(createElement(Row));
    const press = (key: string) => {
      const event = { key, preventDefault: vi.fn() };
      onKeyDown(event as unknown as KeyboardEvent);
      return event.preventDefault;
    };
    return { focused, picked, press };
  };

  it('picks the tab a key moves to and focuses it, keeping the key from the page', () => {
    const { focused, picked, press } = setUp();
    expect(press('ArrowRight')).toHaveBeenCalled();
    expect(picked).toEqual(['c']);
    expect(focused).toEqual([2]);
  });

  it('moves down a column with ↓ and leaves its ← → alone', () => {
    const { focused, picked, press } = setUp('vertical');
    expect(press('ArrowRight')).not.toHaveBeenCalled();
    expect(picked).toEqual([]);
    expect(press('ArrowDown')).toHaveBeenCalled();
    expect(picked).toEqual(['c']);
    expect(focused).toEqual([2]);
  });

  it('leaves other keys alone', () => {
    const { focused, picked, press } = setUp();
    expect(press('a')).not.toHaveBeenCalled();
    expect(picked).toEqual([]);
    expect(focused).toEqual([]);
  });
});

/** The row's key handler, as `Tabs` puts it on its tablist: rendered inside a probe, which keeps the element `Tabs` returns. */
const keysOf = (props: Partial<Parameters<typeof Tabs<string>>[0]>) => {
  let row: ReactElement<{ onKeyDown(event: KeyboardEvent): void }> | undefined;
  const picked: string[] = [];
  const Probe = () => {
    row = Tabs<string>({ 'aria-label': 'Roles', value: 'a', onChange: (id) => picked.push(id), tabs: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], ...props }) as typeof row;
    return row!;
  };
  renderToStaticMarkup(createElement(Probe));
  const press = (key: string) => row!.props.onKeyDown({ key, preventDefault: () => undefined } as unknown as KeyboardEvent);
  return { picked, press };
};

describe('Tabs', () => {
  it('answers a column’s ↑ ↓, not its ← →, and a row’s ← →, not its ↑ ↓', () => {
    const column = keysOf({ orientation: 'vertical' });
    column.press('ArrowRight');
    expect(column.picked).toEqual([]);
    column.press('ArrowDown');
    expect(column.picked).toEqual(['b']);
    const row = keysOf({});
    row.press('ArrowDown');
    expect(row.picked).toEqual([]);
    row.press('ArrowRight');
    expect(row.picked).toEqual(['b']);
  });

  it('draws the shared look, the picked tab the one tab stop', () => {
    expect(html({})).toBe(
      '<div class="ui-tabs" role="tablist" aria-label="Sources">' +
        '<button type="button" role="tab" class="ui-tab" aria-selected="false" tabindex="-1">Alpha<span class="ui-tab-count">3</span></button>' +
        '<button type="button" role="tab" class="ui-tab" aria-selected="true" tabindex="0">Beta</button>' +
        '</div>',
    );
  });

  it('runs down for a column, saying so', () => {
    expect(html({ orientation: 'vertical' })).toContain('aria-orientation="vertical"');
  });

  it('draws with classes of its own: each label, count and slot named after its tab', () => {
    const out = html({ classes: { list: 'shelf-tabs', tab: 'shelf-tab', slot: 'shelf-slot' } });
    expect(out).toContain('<div class="shelf-tabs" role="tablist"');
    expect(out).toContain('<span class="shelf-slot"><button type="button" role="tab" class="shelf-tab"');
    expect(out).toContain('<span class="shelf-tab-label">Alpha</span><span class="shelf-tab-count">3</span>');
    expect(out).not.toContain('ui-tab');
  });

  it('shows only icons when narrow, each name the tab’s tooltip and what it is called', () => {
    const out = html({ iconsOnly: true, tabs: [{ id: 'a', label: 'Made', name: 'Made, 2', icon: createElement('svg') }, { id: 'b', label: 'Crew' }] });
    expect(out).not.toContain('Made<');
    expect(out).toContain('<span data-tooltip="Made, 2"><button');
    expect(out).toContain('aria-label="Made, 2"');
    expect(out).toContain('<span data-tooltip="Crew"><button');
    expect(out).toContain('aria-label="Crew"');
  });

  it('ties each tab to its panel, and puts its marks and data on it', () => {
    const out = html({ ids: { tab: (id) => `tab-${id}`, panel: 'panel' }, tabs: [{ id: 'b', label: 'Beta', marks: ' •', data: { 'data-shelf': 'b' } }] });
    expect(out).toContain('id="tab-b" aria-controls="panel"');
    expect(out).toContain('data-shelf="b"');
    expect(out).toContain('Beta •</button>');
  });
});
