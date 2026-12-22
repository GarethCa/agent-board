import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { MenuAction } from '../ui';
import type { HeldItems } from './flow-board-data';
import type { FlowLane } from './flow-board-layout';
import { flowEntries, FlowsMenu } from './FlowsMenu';

const lane = (flowId: string, name: string, paused = false) => ({ flowId, name, paused, color: 'var(--zone-blue)' }) as FlowLane;
const lanes = [lane('a', 'GitHub issues'), lane('b', 'Deploys', true)];
const held = new Map([['a', [{ waitingAt: null }, { waitingAt: null }]]]) as unknown as HeldItems;
const text = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

describe('a flow board’s flows', () => {
  it('are one button, however many there are, saying how many and what waits', () => {
    const html = renderToStaticMarkup(createElement(FlowsMenu, { lanes, held, onFit: () => undefined }));
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(text(html)).toContain('2 flows');
    expect(text(html)).toContain('2 at Your OK');
    expect(text(html)).not.toContain('Deploys');
  });

  it('say only what waits while there are none', () => {
    const html = renderToStaticMarkup(createElement(FlowsMenu, { lanes: [], held: new Map(), onFit: () => undefined }));
    expect(html).not.toContain('<button');
    expect(text(html)).toContain('Nothing at Your OK');
  });

  it('list each with what it holds or that it is paused, and bring the one picked into view', () => {
    const onFit = vi.fn();
    const entries = flowEntries(lanes, held, onFit) as MenuAction[];
    expect(entries.map(({ label, detail }) => [label, detail])).toEqual([['GitHub issues', '2 at Your OK'], ['Deploys', 'paused']]);
    const toFix = flowEntries(lanes, held, onFit, new Set(['b'])) as MenuAction[];
    expect(toFix.map(({ detail }) => detail)).toEqual(['2 at Your OK', '1 thing to fix · paused']);
    entries[1]!.onSelect();
    expect(onFit).toHaveBeenCalledWith(lanes[1]);
  });
});
