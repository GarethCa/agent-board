import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tabUnderHandles } from './zone-tab-presses';

/** Where the tab's first button starts, along the window. */
const FIRST_BUTTON = 100;
const strip = { querySelector: () => ({ getBoundingClientRect: () => ({ left: FIRST_BUTTON }) }) };
/** An element in what `parents` has, by selector. */
const inside = (parents: Record<string, unknown>) => ({ closest: (selector: string) => (parents[selector] ?? null) as Element | null });
const handle = inside({ '.item-handles': {} });
const tab = inside({ '.zone-tab-strip': strip });
const other = inside({});

describe('who gets a press where a resize handle crosses a zone tab', () => {
  it('is the tab from its first button on, where it lies straight under the handles', () => {
    expect(tabUnderHandles([handle, tab, other], FIRST_BUTTON)).toBe(true);
    expect(tabUnderHandles([handle, handle, tab], FIRST_BUTTON + 50)).toBe(true);
    // Let through already, the handles are not among what is hit.
    expect(tabUnderHandles([tab, other], FIRST_BUTTON)).toBe(true);
  });

  it('is the handle over what comes before the buttons, the dot and the name', () => {
    expect(tabUnderHandles([handle, tab], FIRST_BUTTON - 1)).toBe(false);
    expect(tabUnderHandles([tab], FIRST_BUTTON - 60)).toBe(false);
  });

  it('is the handle clear of the tab, or where something else is over the tab', () => {
    expect(tabUnderHandles([handle, other], FIRST_BUTTON)).toBe(false);
    expect(tabUnderHandles([handle, other, tab], FIRST_BUTTON)).toBe(false);
    expect(tabUnderHandles([], FIRST_BUTTON)).toBe(false);
  });

  it('is the tab over its tools only while they show, when they have a width', () => {
    const tool = (clientWidth: number) => inside({ '.zone-tab-strip': strip, '.zone-tab-tools': { clientWidth } });
    expect(tabUnderHandles([handle, tool(120)], FIRST_BUTTON + 50)).toBe(true);
    expect(tabUnderHandles([handle, tool(0)], FIRST_BUTTON + 50)).toBe(false);
  });

  it('is settled by the pointer alone: the rule changes nothing that is drawn, and comes after the one it undoes', () => {
    const css = readFileSync(join(import.meta.dirname, '..', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const through = /\.item-handles\[data-over-tab\] \.react-flow__resize-control \{([^}]*)\}/.exec(css);
    expect(through?.[1]!.trim()).toBe('pointer-events: none;');
    expect(through!.index).toBeGreaterThan(css.indexOf('.item-handles .react-flow__resize-control {'));
  });
});
