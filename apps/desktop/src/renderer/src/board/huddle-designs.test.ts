// A huddle in Simplified, Porthole and Shelf, drawn from the gallery's data: the huddle's own ask in Classic's
// word and button, in its own colour.
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CalmTile } from './CalmTile';
import { PortholeTile } from './PortholeTile';
import { ShelfTile } from './ShelfTile';
import { CREW_STATES, HUDDLES, WATCHED } from './HuddleGallery';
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
    expect(draw(Tile, HUDDLES['needs-you']!)).toContain('Builder needs you');
  });
});

describe.each(DESIGNS.slice(1))('a huddle’s band in %s', (_, Tile) => {
  it('folds its pull request last, into a "+1" that lists and opens it, drawn for the fold to measure', () => {
    const html = draw(Tile, HUDDLES['ready-to-merge']!);
    expect(html).toMatch(/data-testid="tile-pr"[^>]*data-fold-rank="2"/);
    expect(html).toMatch(/data-folded-chip=""[^>]*aria-label="1 more: #647 [^"]*: open, /);
  });

  it('never folds its age, which shares its cell with Merge: the chips fold around it', () => {
    const html = draw(Tile, HUDDLES['ready-to-merge']!);
    expect(act(html)).toBe('Merge');
    expect(html).toMatch(/class="(porthole|shelf-tile)-corner">/);
    expect(html).toMatch(/class="glance-age">[^<]+</);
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

describe.each(DESIGNS)('a huddle’s card by its crew in %s', (_, Tile) => {
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  it('works while its reviewer does, its chat paused, with the reviewer’s line, unfrosted', () => {
    const html = draw(Tile, CREW_STATES['builder-rests']!);
    expect(text(html)).toContain('Reviewer working');
    expect(text(html)).toContain('Reading the diff: 4 of 9 files');
    expect(html).not.toContain('tile-frosted');
  });

  it('counts both at work, with the line of the one that started last', () => {
    const html = text(draw(Tile, CREW_STATES['both-work']!));
    expect(html).toContain('2 working');
    expect(html).toContain('Reviewer: Re-checking the retry logic');
  });

  it('is Paused, and frosted, only with its whole crew paused', () => {
    const html = draw(Tile, CREW_STATES['all-paused']!);
    expect(text(html)).toContain('Paused');
    expect(html).toContain('tile-frosted');
  });

  it('keeps its paused chat’s Wake while its reviewer works', () => {
    const html = draw(Tile, CREW_STATES['builder-rests']!);
    expect(/data-testid="tile-action"[^>]*>(?:<[^>]+>)*([^<]+)/.exec(html)?.[1]).toBe('Wake');
  });

  it('never shows its paused chat’s line under a reviewer that has said nothing yet', () => {
    const { chat, helpers } = CREW_STATES['builder-rests']!;
    const html = text(draw(Tile, { chat, helpers: helpers.map((helper) => ({ ...helper, status: null })) }));
    expect(html).toContain('Reviewer working');
    expect(html).toContain('Just started.');
    expect(html).not.toContain('Wake starts it where it left off.');
  });

  it('says its reviewer needs you, and what it asks', () => {
    const html = text(draw(Tile, CREW_STATES['reviewer-asks']!));
    expect(html).toContain('Reviewer needs you');
    expect(html).toContain('Retry the flaky check for two minutes or five?');
  });
});
