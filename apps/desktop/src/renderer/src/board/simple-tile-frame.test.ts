// What the glance designs show that Classic does: the Captain's badge, a muted agent's bell, and a reviewer's name
// without its round, which its mark says instead.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { HybridTile } from './HybridTile';
import { PortholeTile } from './PortholeTile';
import { ShelfTile } from './ShelfTile';
import { galleryAgent } from './TileGallery';
import { restoreViewSettings } from './view-settings';

type TileProps = { id: string; selected: boolean; agent: Agent; implementer?: Agent };
// Each design, and the row its head draws in: a reviewer's mark is in it, as these designs have no reviewer's outline.
const DESIGNS: [string, FunctionComponent<TileProps>, string][] = [
  ['Porthole', PortholeTile as FunctionComponent<TileProps>, 'porthole-name'],
  ['Shelf', ShelfTile as FunctionComponent<TileProps>, 'shelf-tile-head'],
];
const agent = (more: Partial<Agent> = {}): Agent => ({ ...galleryAgent('running'), subagents: [], pullRequests: [], lastMessage: null, ...more });
const draw = (Tile: FunctionComponent<TileProps>, shown: Agent, implementer?: Agent) =>
  renderToStaticMarkup(createElement(Tile, { id: `agent:${shown.sessionId}`, selected: false, agent: shown, implementer }));

const css = readFileSync(join(import.meta.dirname, '../app.css'), 'utf8');
const ClassicTile: FunctionComponent<TileProps> = ({ id, agent }) =>
  createElement(HybridTile, { id, tile: { label: agent.name, harness: agent.harness, agent } } as never);

describe.each([...DESIGNS.map(([design, Tile]) => [design, Tile] as const), ['Classic', ClassicTile] as const])('with tile footers off, a tile in %s', (_design, Tile) => {
  /** The marks app.css spares, as the tile's own element carries them. */
  const spared = [.../:root\[data-no-footers\] \.hybrid-tile:not\(([^)]*)\)/.exec(css)![1]!.matchAll(/\[([^\]]*)\]/g)].map(([, mark]) => mark!.replaceAll("'", '"'));
  const keepsFooter = (shown: Agent) => {
    const root = /<div[^>]*data-testid="agent-tile"[^>]*>/.exec(draw(Tile, shown))![0];
    return spared.some((mark) => root.includes(` ${mark}`));
  };
  const { state, permissions } = galleryAgent('needs-permission');
  const asking: Partial<Agent> = { state, permissions };

  it('keeps its footer while the agent needs you, seen or not, and only then', () => {
    expect(keepsFooter(agent({ ...asking, seen: false }))).toBe(true);
    expect(keepsFooter(agent({ ...asking, seen: true }))).toBe(true);
    expect(keepsFooter(agent())).toBe(false);
  });
});

describe.each([...DESIGNS.map(([design, Tile]) => [design, Tile] as const), ['Classic', ClassicTile] as const])('the Captain’s tile in %s', (_design, Tile) => {
  it('is marked as its own', () => {
    expect(draw(Tile, agent({ master: true }))).toContain('data-master="true"');
  });

  it('is like any other agent’s for a Captain that is turned off', () => {
    restoreViewSettings({ captain: false });
    try {
      expect(draw(Tile, agent({ master: true }))).toBe(draw(Tile, agent({ master: false })));
    } finally {
      restoreViewSettings({ captain: true });
    }
  });
});

describe.each(DESIGNS)('an agent’s tile in %s', (design, Tile, head) => {
  it('wears the Captain’s badge on the Captain alone', () => {
    expect(draw(Tile, agent({ master: true }))).toContain('data-testid="master-badge"');
    expect(draw(Tile, agent({ master: false }))).not.toContain('data-testid="master-badge"');
  });

  it('shows a muted agent’s bell beside its name, and none otherwise', () => {
    expect(draw(Tile, agent({ muted: true }))).toContain('data-testid="tile-muted"');
    expect(draw(Tile, agent({ muted: false }))).not.toContain('data-testid="tile-muted"');
  });

  it('names a reviewer by its builder’s work, with its round on its mark after the name', () => {
    const builder = agent({ sessionId: 'builder', name: 'Fix login redirect' });
    const html = draw(Tile, agent({ sessionId: 'reviewer', name: 'Fix login redirect · review r2', reviewOf: 'builder' }), builder);
    // Its head row holds no div of its own, so it ends at the first div that closes after it starts.
    const start = html.indexOf(`class="${head}"`);
    const headRow = html.slice(start, html.indexOf('</div>', start));
    expect(headRow).toContain('>Fix login redirect<');
    expect(html).toMatch(/class="[^"]*hybrid-tile-name[^"]*"[^>]*>Fix login redirect</);
    expect(html).not.toMatch(/>Fix login redirect · review r2</);
    expect(html).toContain('>r2</span>');
    expect(headRow).toContain('data-testid="tile-reviewer-mark"');
    expect(html.match(/data-testid="tile-reviewer-mark"/g)).toHaveLength(1);
  });
});

const ISSUE = { provider: 'linear', id: 'ACME-726', title: 'Watch settings for a zone', url: '' } as const;
const PULL: Agent['pullRequests'][number] = { number: 648, title: 'Watch settings', url: '', state: 'open', checks: 'passing' };

describe.each(DESIGNS)('a %s tile’s foot', (_design, Tile) => {
  it('leaves out the ticket its name already is, and keeps its pull request', () => {
    const html = draw(Tile, agent({ name: 'ACME-726', issue: ISSUE, pullRequests: [PULL] }));
    expect(html).not.toContain('data-testid="tile-issue"');
    expect(html).toContain('data-testid="tile-pr"');
  });

  it('shows the ticket of a tile named anything else, the ticket’s id in its name too', () => {
    expect(draw(Tile, agent({ name: 'Fix login redirect', issue: ISSUE }))).toContain('data-testid="tile-issue"');
    expect(draw(Tile, agent({ name: 'ACME-726 builder', issue: ISSUE }))).toContain('data-testid="tile-issue"');
  });

  it('leaves out the ticket of a reviewer named after it, whose name shows without its round', () => {
    const builder = agent({ sessionId: 'builder', name: 'ACME-726' });
    const reviewer = agent({ sessionId: 'reviewer', name: 'ACME-726 · review r2', reviewOf: 'builder', issue: ISSUE });
    expect(draw(Tile, reviewer, builder)).not.toContain('data-testid="tile-issue"');
  });

  it('keeps its age apart from its next run, so only the next run gives way', () => {
    const stateSince = new Date(Date.now() - 3 * 60_000).toISOString();
    const nextRunAt = new Date(Date.now() + 8 * 3_600_000).toISOString();
    const schedule = { cron: '0 9 * * 2', prompt: 'Go', enabled: true, nextRunAt, lastRun: null } as unknown as Agent['schedule'];
    const html = draw(Tile, agent({ stateSince, schedule }));
    expect(html).toContain('<span class="glance-age">3 min</span>');
    expect(html).toMatch(/<span class="glance-next-run"> · next run in [^<]+<\/span>/);
    expect(html).toMatch(/title="3 min · next run in [^"]+"/);
    expect(draw(Tile, agent({ stateSince, schedule: null }))).not.toContain('glance-next-run');
  });

  it('carries Expand and ⋯ in its name’s row', () => {
    const html = draw(Tile, agent());
    const head = html.slice(html.search(/class="(porthole-name|shelf-tile-head)"/));
    const row = head.slice(0, head.indexOf('</div>'));
    expect(row).toContain('data-testid="tile-controls"');
    expect(row).toContain('aria-label="Expand"');
    expect(html.match(/data-testid="tile-controls"/g)).toHaveLength(1);
  });
});

it('shortens a full Porthole or Shelf foot’s repo first, then its ticket, so its pull request keeps its number', () => {
  const repo = Number(/\.glance-tile \.glance-tile-repo \{\s*flex: 0 (\d+) auto;/.exec(css)?.[1]);
  const ticket = Number(/:is\(\.porthole-meta, \.shelf-tile-band\) \.ui-chip\.glance-tile-ticket \{\s*flex-shrink: (\d+);/.exec(css)?.[1]);
  expect(ticket).toBeGreaterThan(1);
  expect(repo).toBeGreaterThan(ticket);
  const issue: Agent['issue'] = { provider: 'linear', id: 'ACME-18', title: 'Fix the login redirect', url: '' };
  expect(draw(PortholeTile as FunctionComponent<TileProps>, agent({ issue }))).toContain('glance-tile-ticket');
});

it('ends a Porthole or Shelf tile’s next run in an ellipsis while there is useful room, and keeps its age whole', () => {
  expect(/^\.glance-age \{([^}]*)\}/m.exec(css)?.[1]).toMatch(/flex: none;\s*white-space: nowrap;/);
  const nextRun = /^\.glance-next-run \{([^}]*)\}/m.exec(css)?.[1];
  // The room it needs to stay on the age's line, and its one line, cut short with an ellipsis.
  expect(nextRun).toMatch(/flex: 1 1 \d+ch;/);
  expect(nextRun).toContain('max-width: max-content;');
  expect(nextRun).toContain('-webkit-line-clamp: 1;');
});

it('lines the marks after a Porthole or Shelf tile’s name up with its hover buttons', () => {
  const read = (file: string) => readFileSync(join(import.meta.dirname, file), 'utf8');
  expect(/^\.porthole-name \{([^}]*)\}/m.exec(read('../app.css'))?.[1]).toContain('align-items: center;');
  expect(/^\.shelf-tile-head \{([^}]*)\}/m.exec(read('shelf-tile.css'))?.[1]).toContain('align-items: center;');
});
