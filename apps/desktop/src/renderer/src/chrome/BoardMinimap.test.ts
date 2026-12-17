import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import { expect, it } from 'vitest';
import { BoardMinimap } from './ZoomControls';

const token = (name: string) => Number(new RegExp(`--${name}: (\\d+)px`).exec(readFileSync(new URL('../tokens.css', import.meta.url), 'utf8'))![1]);

it('is worked out at the size it is drawn, so the edge of what it outlines the view in stays outside its frame', () => {
  const look = { fill: () => '', edge: () => '', marked: () => false };
  const html = renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(BoardMinimap, { look, label: 'Minimap' })));
  const [, width, height] = /<svg width="(\d+)" height="(\d+)"/.exec(html)!;
  expect([Number(width), Number(height)]).toEqual([token('size-minimap-width'), token('size-minimap-height')]);
});
