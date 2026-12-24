import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const design = vi.hoisted(() => ({ simplified: false }));
vi.mock('../design', () => ({ useSimplified: () => design.simplified }));

import type { MenuAction } from '../ui';
import { ADD_NAMES } from './flow-board-edit';
import { addEntries, addHint, FlowToolbar, nextEntries, type FlowAdds } from './FlowToolbar';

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
    expect(entries.map(({ label }) => label)).toEqual(['Source', 'Rule', 'Quick agent', 'Router', 'Limit', 'Queue', 'Agent', 'Your approval', 'Drop']);
    expect(entries.every(({ hint }) => hint !== undefined)).toBe(true);
    entries.at(-1)!.onSelect();
    expect(onAdd).toHaveBeenCalledWith('drop');
  });
});

describe('what can come after an answer', () => {
  /** Each entry by its heading, label or a line for a separator. */
  const shown = (entries: ReturnType<typeof nextEntries>) => entries.map((entry) => (entry === 'separator' ? '—' : 'heading' in entry ? `# ${entry.heading}` : (entry as MenuAction).label));

  it('puts the likely next step first, then every other kind but a source, then joining one already there', () => {
    expect(shown(nextEntries('queue', noop, noop))).toEqual([
      '# Likely next',
      ADD_NAMES.queue,
      '# Or add',
      ...(['rule', 'quickAgent', 'router', 'limit', 'agent', 'hold', 'drop'] as const).map((kind) => ADD_NAMES[kind]),
      '—',
      'or join to a step already here',
    ]);
  });

  it('offers no other decider after a router, which the flow could not be saved with', () => {
    const labels = shown(nextEntries('queue', noop, noop, true));
    for (const kind of ['rule', 'quickAgent', 'router'] as const) expect(labels).not.toContain(ADD_NAMES[kind]);
    expect(labels).toContain(ADD_NAMES.limit);
  });

  it('adds the kind picked, or starts a join', () => {
    const onAdd = vi.fn();
    const onJoin = vi.fn();
    const entries = nextEntries('rule', onAdd, onJoin).filter((entry): entry is MenuAction => entry !== 'separator' && !('heading' in entry));
    entries.find((entry) => entry.label === ADD_NAMES.drop)!.onSelect!();
    expect(onAdd).toHaveBeenCalledWith('drop');
    entries.at(-1)!.onSelect!();
    expect(onJoin).toHaveBeenCalledOnce();
  });
});
