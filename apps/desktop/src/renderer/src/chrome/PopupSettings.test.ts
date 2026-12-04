import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Slider } from '../ui';
import { PopupSettings } from './PopupSettings';

// The settings as first drawn (the frost halfway, the fill off), with the frost's setter watched.
const picked = vi.hoisted(() => vi.fn());
vi.mock('../board/popup-frost', async (actual) => ({ ...(await actual<typeof import('../board/popup-frost')>()), usePopupFrost: () => 50, setPopupFrost: picked }));
vi.mock('../board/popup-fill', () => ({ usePopupFill: () => false, setPopupFill: vi.fn() }));

const html = renderToStaticMarkup(createElement(PopupSettings));

/** The first element of a component's type in a tree of elements, without rendering it. */
function find(node: ReactNode, type: unknown): ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) return node.map((child: ReactNode) => find(child, type)).find(Boolean);
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
  if (node.type === type) return node as ReactElement<Record<string, unknown>>;
  return find(node.props.children, type);
}

describe('the pop-up settings', () => {
  it('pick how heavy the frost behind a pop-up is on one slider, halfway at first', () => {
    const slider = /<input[^>]*type="range"[^>]*>/.exec(html)?.[0] ?? '';
    expect(slider).toMatch(/min="0"/);
    expect(slider).toMatch(/max="100"/);
    expect(slider).toMatch(/step="5"/);
    expect(slider).toMatch(/value="50"/);
    expect(slider).toMatch(/aria-valuetext="The frost it always had"/);
    expect(html).toMatch(/<label class="ui-slider[^"]*"><span class="ui-slider-name">Frost behind a pop-up<\/span>/);
    expect(html).toMatch(/Clear<\/span>.*<input[^>]*type="range".*Frosted<\/span>/);
  });

  it('set the level the slider is moved to', () => {
    const slider = find(PopupSettings(), Slider);
    expect(slider).toBeDefined();
    (slider!.props.onChange as (event: { currentTarget: { valueAsNumber: number } }) => void)({ currentTarget: { valueAsNumber: 80 } });
    expect(picked).toHaveBeenCalledWith(80);
  });

  it('have no Frosted switch any more: the slider took its place', () => {
    const switches = [...html.matchAll(/<label class="ui-check[^"]*">(.*?)<\/label>/g)].map(([, inner]) => inner!.replace(/<[^>]*>/g, ''));
    expect(switches).toEqual(['Pop-up fills a wide screen']);
  });
});
