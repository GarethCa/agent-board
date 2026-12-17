import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const design = vi.hoisted(() => ({ simplified: false }));
vi.mock('../design', () => ({ useSimplified: () => design.simplified }));

import type { MenuAction } from '../ui';
import { addEntries, addHint, FlowToolbar, type FlowAdds } from './FlowToolbar';

const noop = () => undefined;
const adds: FlowAdds = { into: 'GitHub issues', blocked: false, problem: null, onAdd: noop, onNewFlow: noop };
const toolbar = (props: Partial<Parameters<typeof FlowToolbar>[0]> = {}): string => renderToStaticMarkup(createElement(FlowToolbar, { mode: 'select', onMode: noop, adds, ...props }));
/** The names of the buttons drawn, in order. */
const buttons = (html: string) => [...html.matchAll(/<button[^>]*aria-label="([^"]*)"/g)].map(([, label]) => label);

beforeEach(() => void (design.simplified = false));

describe('a flow board’s toolbar', () => {
  it('is the main board’s centre island, with the flow tools in place of New agent and Shell', () => {
    const html = toolbar();
    expect(html).toMatch(/class="ui-island create-toolbar island-top-centre"/);
    const shown = /^(.*?)<span class="create-toolbar-drawing-folded">/.exec(html)![1]!;
    expect(buttons(shown)).toEqual(['Select', 'Hand', 'Source', 'Rule', 'Quick agent', 'Router', 'Limit', 'More to add']);
    const folded = /<span class="create-toolbar-drawing-folded">(.*)/.exec(html)![1]!;
    expect(buttons(folded)).toEqual(['Add', 'New flow']);
  });

  it('holds one Add menu under the Simplified design', () => {
    design.simplified = true;
    expect(buttons(toolbar())).toEqual(['Select', 'Hand', 'Add', 'New flow']);
  });

  it('shows only how a drag acts where the flows can’t be edited', () => {
    expect(buttons(toolbar({ adds: undefined }))).toEqual(['Select', 'Hand']);
  });

  it('shows Select on while the board is in box select, which a flow board has none of', () => {
    expect(toolbar({ mode: 'box' })).toMatch(/aria-label="Select" aria-pressed="true"/);
    expect(toolbar({ mode: 'hand' })).toMatch(/aria-label="Hand" aria-pressed="true"/);
  });

  it('turns the steps off until they can be added, but not New flow', () => {
    const html = toolbar({ adds: { ...adds, blocked: true } });
    expect(html).toMatch(/<button[^>]*aria-label="Router"[^>]*aria-disabled="true"/);
    expect(html).not.toMatch(/<button[^>]*aria-label="New flow"[^>]*disabled/);
    expect(addEntries({ ...adds, blocked: true }).every((entry) => (entry as MenuAction).disabled === true)).toBe(true);
  });

  it('says which flow a step goes to, or why it can’t', () => {
    expect(addHint('router', adds)).toBe('Add Router to GitHub issues. Sends each item to a place by its fields.');
    expect(addHint('router', { ...adds, into: undefined })).toBe('Add Router in no flow, until you join it to one. Sends each item to a place by its fields.');
    expect(addHint('router', { ...adds, into: undefined, problem: 'no daemon' })).toBe('Could not read the steps in no flow: no daemon');
  });

  it('adds each kind from its menu', () => {
    const onAdd = vi.fn();
    const entries = addEntries({ ...adds, onAdd }) as MenuAction[];
    expect(entries.map(({ label }) => label)).toEqual(['Source', 'Rule', 'Quick agent', 'Router', 'Limit', 'Queue', 'Agent', 'Your OK', 'Drop']);
    expect(entries.every(({ hint }) => hint !== undefined)).toBe(true);
    entries.at(-1)!.onSelect();
    expect(onAdd).toHaveBeenCalledWith('drop');
  });
});
