import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
// The recent shapes are read from storage on the client only.
vi.mock('../board/items/shapes/recents', () => ({ useRecentShapes: () => ['rectangle'], noteShapeUsed: () => undefined }));

import type { LibraryPrefab } from '@agent-board/daemon/protocol';
import type { Submenu } from '../ui';
import { CreateToolbar, keepEntries, type CreateToolbarProps } from './CreateToolbar';
import { crewMenu } from '../board/menu-model';

const noop = () => undefined;
const props: CreateToolbarProps = {
  mode: 'select',
  onMode: noop,
  tool: undefined,
  onTool: noop,
  onSticky: noop,
  onSteps: noop,
  onQueue: noop,
  onTodo: noop,
  onSimulator: noop,
  ghostSize: { width: 256, height: 120 },
  placing: {
    landing: () => ({ zone: null, does: 'ask' }),
    onOver: noop,
    dropSpot: noop,
    start: () => ({ x: 0, y: 0 }),
    nextZone: noop,
    show: noop,
    say: noop,
  },
  onDropTool: noop,
};

/** Classic's toolbar as first drawn, before the board's folds are read. */
const toolbar = (tool?: CreateToolbarProps['tool']): string => renderToStaticMarkup(createElement(CreateToolbar, { ...props, tool }));

describe('Classic’s creation toolbar at narrow widths', () => {
  it('draws its drawing tools, and the Draw menu they fold into, so the stylesheet can show either at once', () => {
    const html = toolbar();
    const drawing = /<span class="create-toolbar-drawing">(.*?)<\/span><span class="create-toolbar-drawing-folded">/.exec(html)?.[1] ?? '';
    for (const label of ['Sticky note', 'Text', 'Shape', 'Zone', 'More to add']) expect(drawing).toContain(`aria-label="${label}"`);
    const folded = /<span class="create-toolbar-drawing-folded">(.*)/.exec(html)?.[1] ?? '';
    expect(folded).toMatch(/<button[^>]*>.*Draw/);
  });

  it('points the tour at the Zone tool while the row is unfolded, not at the hidden Draw menu', () => {
    const html = toolbar();
    expect(html.match(/data-tour="add-zone"/g)).toHaveLength(1);
    expect(/<button[^>]*aria-label="Zone"[^>]*data-tour="add-zone"|<button[^>]*data-tour="add-zone"[^>]*aria-label="Zone"/.test(html)).toBe(true);
  });
});

describe('the Agent and Shell buttons', () => {
  it('cancel while their tool is armed, one at a time', () => {
    const names = (html: string) => ['New agent', 'Cancel new agent', 'New shell', 'Cancel new shell'].filter((name) => html.includes(`aria-label="${name}"`));
    expect(names(toolbar())).toEqual(['New agent', 'New shell']);
    expect(names(toolbar('agent'))).toEqual(['Cancel new agent', 'New shell']);
    expect(names(toolbar('shell'))).toEqual(['New agent', 'Cancel new shell']);
  });
});

describe('New crew', () => {
  it('lists your prefabs, then the built-ins, each under its heading, then the library', () => {
    const picked: (string | null)[] = [];
    const prefabs = [
      { name: 'Huddle', builtIn: true, members: [] },
      { name: 'Reviewer', builtIn: false, members: [] },
    ] as unknown as LibraryPrefab[];
    const menu = crewMenu(prefabs, (prefab) => picked.push(prefab)) as Submenu;
    expect(menu.label).toBe('New crew');
    expect(menu.entries.map((entry) => (entry === 'separator' ? '—' : 'heading' in entry ? `# ${entry.heading}` : entry.label))).toEqual(['# Your prefabs', 'Reviewer', '—', '# Built in', 'Huddle', '—', 'Crew library…']);
    for (const entry of menu.entries) if (typeof entry === 'object' && 'onSelect' in entry) entry.onSelect();
    expect(picked).toEqual(['Reviewer', 'Huddle', null]);
  });

  it('says how many agents each prefab starts, at its row’s end', () => {
    const one = { id: 'a', name: null, harness: 'claude', starts: 'prompt' };
    const prefabs = [
      { name: 'Mine', builtIn: false, members: [one] },
      { name: 'Pair', builtIn: true, members: [one, { ...one, id: 'b' }] },
    ] as unknown as LibraryPrefab[];
    const menu = crewMenu(prefabs, noop) as Submenu;
    expect(menu.entries.flatMap((entry) => (typeof entry === 'object' && 'detail' in entry ? [[entry.label, entry.detail]] : []))).toEqual([
      ['Mine', '1 agent'],
      ['Pair', '2 agents'],
    ]);
  });
});

describe('More to add', () => {
  it('lists steps, a queue and a to-do list, then a whiteboard and a simulator under a line, with their keys W and I', () => {
    const added: string[] = [];
    const entries = keepEntries({
      onSteps: () => added.push('steps'),
      onQueue: () => added.push('queue'),
      onTodo: () => added.push('todo'),
      onWhiteboard: () => added.push('whiteboard'),
      onSimulator: () => added.push('simulator'),
    });
    expect(entries.map((entry) => (entry === 'separator' ? '—' : 'label' in entry ? entry.label : '?'))).toEqual(['Steps', 'Queue', 'To-do list', '—', 'Whiteboard', 'Simulator']);
    expect(entries.at(-2)).toMatchObject({ shortcut: 'W' });
    const simulator = entries.at(-1);
    expect(simulator).toMatchObject({ hint: 'An iPhone or iPad, live on the board', shortcut: 'I' });
    if (typeof simulator === 'object' && 'onSelect' in simulator) simulator.onSelect();
    expect(added).toEqual(['simulator']);
  });
});
