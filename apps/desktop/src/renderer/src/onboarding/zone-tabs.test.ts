import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FinishStep } from './FinishStep';
import { SampleBoard } from './SampleBoard';

/** The names on the zone tabs in `html` that have the colour square the board's tabs have. */
const tabsWithSquare = (html: string) => [...html.matchAll(/<span class="zone-tab-dot"><\/span>(?:<span[^>]*>)?([^<]+)/g)].map(([, name]) => name);

const nothing = () => {};

describe("onboarding's zone tabs", () => {
  it('have the colour square in the pictures of the last step', () => {
    const html = renderToStaticMarkup(createElement(FinishStep, { progress: null, showInMenu: true, onShowInMenu: nothing, onBack: nothing, onEnd: nothing }));
    expect(tabsWithSquare(html)).toEqual(['New zone', 'sample-repo']);
  });

  it("are the board's own tab on the sample board", () => {
    const html = renderToStaticMarkup(createElement(SampleBoard, { onLeave: nothing }));
    expect(tabsWithSquare(html)).toEqual(['sample-repo', 'docs']);
    expect(html.match(/class="zone-tab"/g)).toHaveLength(2);
  });
});
