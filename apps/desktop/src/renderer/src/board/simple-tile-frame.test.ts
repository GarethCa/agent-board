// What every tile design shows that Classic does: the Captain's badge, a muted agent's bell, and a reviewer's name
// without its round, which its mark says instead.
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { CalmTile } from './CalmTile';
import { PortholeTile } from './PortholeTile';
import { ShelfTile } from './ShelfTile';
import { galleryAgent } from './TileGallery';

type TileProps = { id: string; selected: boolean; agent: Agent; implementer?: Agent };
// Each design, and the row its head draws in: a reviewer's mark is in it on a glance design, which has no reviewer's outline.
const DESIGNS: [string, FunctionComponent<TileProps>, string][] = [
  ['Simplified', CalmTile as FunctionComponent<TileProps>, 'hybrid-tile-head calm-tile-head'],
  ['Porthole', PortholeTile as FunctionComponent<TileProps>, 'porthole-name'],
  ['Shelf', ShelfTile as FunctionComponent<TileProps>, 'shelf-tile-head'],
];
const agent = (more: Partial<Agent> = {}): Agent => ({ ...galleryAgent('running'), subagents: [], pullRequests: [], lastMessage: null, ...more });
const draw = (Tile: FunctionComponent<TileProps>, shown: Agent, implementer?: Agent) =>
  renderToStaticMarkup(createElement(Tile, { id: `agent:${shown.sessionId}`, selected: false, agent: shown, implementer }));

describe.each(DESIGNS)('an agent’s tile in %s', (design, Tile, head) => {
  it('wears the Captain’s badge on the Captain alone', () => {
    expect(draw(Tile, agent({ master: true }))).toContain('data-testid="master-badge"');
    expect(draw(Tile, agent({ master: false }))).not.toContain('data-testid="master-badge"');
  });

  it('shows a muted agent’s bell beside its name, and none otherwise', () => {
    expect(draw(Tile, agent({ muted: true }))).toContain('data-testid="tile-muted"');
    expect(draw(Tile, agent({ muted: false }))).not.toContain('data-testid="tile-muted"');
  });

  it('names a reviewer by its builder’s work, with its round on its mark', () => {
    const builder = agent({ sessionId: 'builder', name: 'Fix login redirect' });
    const html = draw(Tile, agent({ sessionId: 'reviewer', name: 'Fix login redirect · review r2', reviewOf: 'builder' }), builder);
    expect(html).toMatch(/class="[^"]*hybrid-tile-name[^"]*"[^>]*>Fix login redirect</);
    expect(html).not.toMatch(/>Fix login redirect · review r2</);
    expect(html).toContain('data-testid="tile-reviewer-mark"');
    expect(html).toContain('>r2</span>');
  });

  it('puts a reviewer’s mark after its name on a glance design, and in its foot on Simplified', () => {
    const builder = agent({ sessionId: 'builder', name: 'Fix login redirect' });
    const html = draw(Tile, agent({ sessionId: 'reviewer', name: 'Fix login redirect · review r2', reviewOf: 'builder' }), builder);
    // Its head row holds no div of its own, so it ends at the first div that closes after it starts.
    const start = html.indexOf(`class="${head}"`);
    const headRow = html.slice(start, html.indexOf('</div>', start));
    expect(headRow).toContain('>Fix login redirect<');
    expect(headRow.includes('data-testid="tile-reviewer-mark"'), design).toBe(design !== 'Simplified');
    expect(html.match(/data-testid="tile-reviewer-mark"/g)).toHaveLength(1);
  });
});
