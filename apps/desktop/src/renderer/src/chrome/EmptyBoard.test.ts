import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EmptyBoard } from './EmptyBoard';

const drawn = () => renderToStaticMarkup(createElement(EmptyBoard, { onAddZone: () => undefined, onTool: () => undefined }));

/** Each button's words, as drawn. */
const buttons = () => {
  return [...drawn().matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(([, inside]) => inside!.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
};

describe('the empty board', () => {
  it('offers an agent and a zone, and no repo zone', () => {
    expect(buttons()).toEqual(['New agent', 'Zone']);
  });

  it("gives Zone the toolbar's Zone icon", () => {
    expect(drawn()).toContain('lucide-square-dashed-mouse-pointer');
  });
});
