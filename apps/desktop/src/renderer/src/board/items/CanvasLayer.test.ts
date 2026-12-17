import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlow } from '@xyflow/react';
import { expect, it } from 'vitest';
import { layerOf } from './CanvasLayer';

/** An element of rendered markup, found by one class, as the tests have no DOM. */
class Drawn {
  readonly children: Drawn[] = [];
  readonly classes: readonly string[];
  readonly parent: Drawn | undefined;
  constructor(classes: readonly string[], parent?: Drawn) {
    this.classes = classes;
    this.parent = parent;
  }
  querySelectorAll(selector: string): Drawn[] {
    return this.children.flatMap((child) => [...(child.is(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  closest(selector: string): Drawn | null {
    return this.is(selector) ? this : (this.parent?.closest(selector) ?? null);
  }
  private is = (selector: string) => this.classes.includes(selector.slice(1));
}

function drawn(markup: string): Drawn {
  const page = new Drawn([]);
  let at = page;
  for (const [, end, attributes, empty] of markup.matchAll(/<(\/?)\w+([^>]*?)(\/?)>/g)) {
    if (end) {
      at = at.parent!;
      continue;
    }
    const element = new Drawn(/\bclass="([^"]*)"/.exec(attributes!)?.[1]?.split(' ') ?? [], at);
    at.children.push(element);
    if (!empty) at = element;
  }
  return page;
}

it("is the canvas's own layer, not the one of a canvas drawn in one of its nodes", () => {
  const Whiteboard = () => createElement(ReactFlow, { nodes: [], width: 100, height: 100 });
  const tile = { id: 'tile', type: 'tile', position: { x: 0, y: 0 }, data: {}, width: 200, height: 200 };
  const page = drawn(renderToStaticMarkup(createElement(ReactFlow, { nodes: [tile], nodeTypes: { tile: Whiteboard }, width: 800, height: 600 })));
  const [board, whiteboard] = page.querySelectorAll('.react-flow') as [Drawn, Drawn];
  const [first, last] = page.querySelectorAll('.react-flow__viewport-portal') as [Drawn, Drawn];

  // The whiteboard's comes first, so the first one found in the board is not the board's.
  expect(layerOf(whiteboard as unknown as Element) === (first as unknown)).toBe(true);
  expect(layerOf(board as unknown as Element) === (last as unknown)).toBe(true);
  expect(first).not.toBe(last);
});
