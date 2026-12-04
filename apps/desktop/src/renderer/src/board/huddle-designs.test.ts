// A huddle in Simplified, Porthole and Shelf, drawn from the gallery's data: the huddle's own ask in Classic's
// word and button, in its own colour.
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CalmTile } from './CalmTile';
import { PortholeTile } from './PortholeTile';
import { ShelfTile } from './ShelfTile';
import { HUDDLES, WATCHED } from './HuddleGallery';
import type { Agent } from '@agent-board/daemon/protocol';

type TileProps = { id: string; agent: Agent; helpers: Agent[] };
const DESIGNS: [string, FunctionComponent<TileProps>, string][] = [
  ['Simplified', CalmTile as FunctionComponent<TileProps>, 'status-mark'],
  ['Porthole', PortholeTile as FunctionComponent<TileProps>, 'porthole-word'],
  ['Shelf', ShelfTile as FunctionComponent<TileProps>, 'shelf-tile-word'],
];
const draw = (Tile: FunctionComponent<TileProps>, { chat, helpers }: { chat: Agent; helpers: Agent[] }) =>
  renderToStaticMarkup(createElement(Tile, { id: `agent:${chat.sessionId}`, agent: chat, helpers }));
const act = (html: string) => /data-testid="tile-act"[^>]*>(?:<[^>]+>)*([^<]+)/.exec(html)?.[1];

describe.each(DESIGNS)('a huddle’s tile in %s', (_, Tile, wordClass) => {
  it('says Ready to merge in green, with Merge, and never Needs you', () => {
    const html = draw(Tile, HUDDLES['ready-to-merge']!);
    expect(html).toContain('Ready to merge');
    expect(html).toMatch(new RegExp(`class="${wordClass}[^"]*"[^>]*data-ask="merge"|data-ask="merge"[^>]*class="${wordClass}`));
    expect(act(html)).toBe('Merge');
    expect(html).not.toContain('Needs you');
  });

  it('says New review in blue, with Read', () => {
    const html = draw(Tile, WATCHED['new-review']!);
    expect(html).toContain('New review');
    expect(html).toContain('data-ask="new"');
    expect(act(html)).toBe('Read');
  });

  it('says Done once merged, with no button and no ask colour', () => {
    const html = draw(Tile, HUDDLES['merged']!);
    expect(html).toContain('Done');
    expect(html).toContain('Merged as #645.');
    expect(html).not.toContain('data-testid="tile-act"');
    expect(html).not.toContain('data-ask=');
  });

  it('still speaks for a helper that asks', () => {
    expect(draw(Tile, HUDDLES['needs-you']!)).toContain('Its builder asks: ');
  });
});

describe.each(DESIGNS.slice(1))('a huddle’s band in %s', (_, Tile) => {
  it('folds its pull request last, into a "+1" that lists and opens it, drawn for the fold to measure', () => {
    const html = draw(Tile, HUDDLES['ready-to-merge']!);
    expect(html).toMatch(/data-testid="tile-pr"[^>]*data-fold-rank="2"/);
    expect(html).toMatch(/data-folded-chip=""[^>]*aria-label="1 more: #647 [^"]*: open, /);
  });

  it('folds its age even where it shares its cell with Merge, so the "+1" never squeezes it to a stub', () => {
    const html = draw(Tile, HUDDLES['ready-to-merge']!);
    expect(act(html)).toBe('Merge');
    expect(html).toMatch(/class="(porthole|shelf-tile)-corner" data-fold-rank="1"/);
  });

  it('keeps its corner whole while selected shows Merge in it, so the band folds the rest around Merge’s full width', () => {
    const { chat, helpers } = HUDDLES['ready-to-merge']!;
    const html = renderToStaticMarkup(createElement(Tile as FunctionComponent<TileProps & { selected: boolean }>, { id: `agent:${chat.sessionId}`, agent: chat, helpers, selected: true }));
    expect(act(html)).toBe('Merge');
    expect(html).toMatch(/class="(porthole|shelf-tile)-corner">/);
    expect(html).toMatch(/data-testid="tile-pr"[^>]*data-fold-rank="2"/);
  });

  it('draws no "+1" on a tile with no helpers, whose band never folds', () => {
    const { chat } = HUDDLES['ready-to-merge']!;
    const html = renderToStaticMarkup(createElement(Tile as FunctionComponent<Omit<TileProps, 'helpers'>>, { id: `agent:${chat.sessionId}`, agent: chat }));
    expect(html).toContain('data-testid="tile-pr"');
    expect(html).not.toContain('data-folded-chip');
  });
});
