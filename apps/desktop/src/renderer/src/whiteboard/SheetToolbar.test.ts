// The sheet's tools: all in a row on a wide sheet, the less used behind one button on a narrow one.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
// The recent shapes are read from storage on the client only.
vi.mock('../board/items/shapes/recents', () => ({ useRecentShapes: () => ['rectangle'], noteShapeUsed: () => undefined }));

import type { Agent } from '@agent-board/daemon/protocol';
import type { MenuAction, Submenu } from '../ui';
import { moreRows, SheetToolbar, type SheetTool, type SheetToolbarProps } from './SheetToolbar';

const noop = () => undefined;
const AGENT = { sessionId: 'reviewer', name: 'Reviewer', harness: 'claude' } as Agent;
const props: SheetToolbarProps = { narrow: false, tool: 'select', onTool: noop, onShapePicked: noop, agents: [AGENT], onImages: noop, onAgent: noop, onHistory: undefined };

/** The toolbar's buttons, in order, each with its icon and whether it is pressed. */
const buttons = (more: Partial<SheetToolbarProps>) =>
  [...renderToStaticMarkup(createElement(SheetToolbar, { ...props, ...more })).matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(([, attributes, inside]) => ({
    name: /aria-label="([^"]*)"/.exec(attributes!)?.[1],
    pressed: attributes!.includes('aria-pressed="true"'),
    icon: /<svg.*<\/svg>/.exec(inside!)?.[0],
  }));
const names = (more: Partial<SheetToolbarProps>) => buttons(more).map(({ name }) => name);

describe('the tools of a sheet', () => {
  it('are all in the row of a wide one', () => {
    expect(names({})).toEqual(['Select', 'Shape', 'Sticky note', 'Text', 'Connector', 'Pen', 'Section', 'Mermaid', 'Markdown', 'Code', 'Image', 'Agent chip', 'Pan']);
  });

  it('leave a narrow one’s row to the most used, its history and one button for the rest', () => {
    expect(names({ narrow: true, onHistory: noop })).toEqual(['Select', 'Shape', 'Sticky note', 'Text', 'Connector', 'Pen', 'Section', 'More tools', 'Pan', 'History']);
  });

  it.each([
    ['mermaid', 'Mermaid'],
    ['markdown', 'Markdown'],
    ['code', 'Code'],
  ] satisfies [SheetTool, string][])('show %s in hand on that button, pressed and with its own icon', (tool, label) => {
    const own = buttons({ tool }).find(({ name }) => name === label)!;
    expect(own.icon).toBeDefined();
    expect(buttons({ narrow: true, tool }).filter(({ pressed }) => pressed)).toEqual([{ name: `More tools: ${label}`, pressed: true, icon: own.icon }]);
  });

  it('leave that button unpressed with a tool of the row in hand', () => {
    expect(buttons({ narrow: true, tool: 'pen' }).filter(({ pressed }) => pressed).map(({ name }) => name)).toEqual(['Pen']);
  });
});

describe('the menu of a narrow sheet’s other tools', () => {
  const picked: string[] = [];
  const rowsWith = (agents: Agent[]) =>
    moreRows({ tool: 'code', onTool: (tool) => picked.push(tool), agents, onAgent: ({ name }) => picked.push(name), onImage: () => picked.push('an image') }).filter((row) => row !== 'separator') as (MenuAction | Submenu)[];

  it('says how each is used under its name, and which is in hand', () => {
    expect(rowsWith([AGENT]).map((row) => [row.label, row.hint, 'checked' in row && row.checked])).toEqual([
      ['Mermaid', 'Click, then write or paste a diagram', false],
      ['Markdown', 'Click, then write', false],
      ['Code', 'Click, then paste a snippet', true],
      ['Image', 'Add an image, or drop or paste one', false],
      ['Agent chip', 'A link to an agent', false],
    ]);
  });

  it('takes up each tool, adds an image, and lists the agents a chip can link to', () => {
    for (const row of rowsWith([AGENT])) for (const each of 'entries' in row ? (row.entries as MenuAction[]) : [row]) each.onSelect();
    expect(picked).toEqual(['mermaid', 'markdown', 'code', 'an image', 'Reviewer']);
  });

  it('has no agents to offer where there are none', () => {
    expect(rowsWith([]).at(-1)).toMatchObject({ label: 'Agent chip', disabled: true });
  });
});
