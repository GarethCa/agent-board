import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FullScreen } from './FullScreen';

const head = (within?: string) => {
  vi.stubGlobal('document', { activeElement: null });
  vi.stubGlobal('HTMLElement', class {});
  return renderToStaticMarkup(createElement(FullScreen, { className: 'x', testId: 'x', title: 'Plan', face: null, sub: '3 items', within, inline: true, onClose: () => {} }));
};

describe("a full screen's head", () => {
  afterEach(() => vi.unstubAllGlobals());

  it('starts with what it is in, then its title', () => {
    expect(head('My board').replace(/<svg.*?<\/svg>/g, ' › ').replace(/<[^>]+>/g, '')).toContain('My board › Plan3 items');
  });

  it('has no breadcrumb without', () => {
    expect(head()).not.toContain('full-screen-crumb');
  });

  it("keeps React Flow's keys out of it", () => {
    expect(head()).toMatch(/class="[^"]*\bnokey\b/);
  });
});
