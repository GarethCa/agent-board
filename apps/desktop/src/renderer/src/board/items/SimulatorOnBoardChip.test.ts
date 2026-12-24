import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Agent, ReviewPage } from '@agent-board/daemon/protocol';
import { GivenReviewPages } from '../../review/ReviewPagesProvider';
import type * as Tooltip from '../../ui/Tooltip';
import { HybridTile } from '../HybridTile';
import { PortholeTile } from '../PortholeTile';
import { ShelfTile } from '../ShelfTile';
import { galleryAgent } from '../TileGallery';
import { QUIET_TILE } from '../tile-shows';
import { restoreViewSettings } from '../view-settings';
import { SimulatorOnBoardChip } from './SimulatorOnBoardChip';
import type * as OnBoard from './simulators-on-board';
import type { SimulatorOnBoard } from './simulators-on-board';

/** The simulators on the board, as every tile drawn here reads them. */
const out = vi.hoisted((): { list: SimulatorOnBoard[] } => ({ list: [] }));
vi.mock('./simulators-on-board', async (original) => ({ ...(await original<typeof OnBoard>()), useSimulatorsOnBoard: (id: string | undefined) => out.list.filter((each) => each.huddle === id) }));
/** A hover card open from the start, its content after the tile: a real one mounts only once the pointer comes. */
vi.mock('../../ui/Tooltip', async (original) => ({
  ...(await original<typeof Tooltip>()),
  HoverCard: ({ content, children }: { content: ReactNode; children: ReactNode }) => createElement(Fragment, null, children, createElement('aside', null, content)),
}));

const huddle = 'chat';
const phone: SimulatorOnBoard = { itemId: 'i1', udid: 'pro', deviceName: 'iPhone 17 Pro', huddle };
const pad: SimulatorOnBoard = { itemId: 'i2', udid: 'pad', deviceName: 'iPad Air', huddle };
const chip = (list: SimulatorOnBoard[], compact = false) => renderToStaticMarkup(createElement(SimulatorOnBoardChip, { list, show: () => {}, compact }));

describe("a huddle tile's simulator chip", () => {
  it('is not there with no simulator on the board', () => {
    expect(chip([])).toBe('');
  });

  it('says one is on the board, or how many are', () => {
    expect(chip([phone])).toContain('Simulator on the board</button>');
    expect(chip([phone, pad])).toContain('2 simulators on the board</button>');
  });

  it('is its icon alone where the tile has little room, its name still told', () => {
    const html = chip([phone], true);
    expect(html).not.toContain('Simulator on the board</button>');
    expect(html).toContain('aria-label="Simulator on the board: iPhone 17 Pro"');
  });

  it('says in its tooltip what it is, then where a click goes', () => {
    expect(chip([phone], true)).toContain('title="Simulator on the board: iPhone 17 Pro\nGo to it"');
    expect(chip([phone, pad], true)).toContain('title="2 simulators on the board: iPhone 17 Pro, iPad Air\nGo to iPad Air"');
  });
});

describe('the chip on its huddle’s tile', () => {
  afterEach(() => {
    out.list = [];
    restoreViewSettings({ tileShows: QUIET_TILE });
  });
  const agent: Agent = galleryAgent('waiting');
  const tile = () => renderToStaticMarkup(createElement(HybridTile, { id: 't1', tile: { label: agent.name, harness: agent.harness, agent } } as never));

  it('shows on the quiet tile, whose other chips are off, and never folds away: only its words do', () => {
    expect(tile()).not.toContain('data-testid="tile-simulator"');
    out.list = [{ ...phone, huddle: agent.sessionId }];
    const html = tile();
    expect(html).not.toContain('data-testid="tile-issue"');
    const drawn = /<button[^>]*data-testid="tile-simulator".*?<\/button>/s.exec(html)?.[0] ?? '';
    expect(drawn).toMatch(/<span data-fold-detail="">Simulator on the board<\/span>/);
    expect(drawn).not.toContain('data-fold-rank');
  });

  it('is its icon alone beside a review’s verdict', () => {
    out.list = [{ ...phone, huddle: agent.sessionId }];
    const page: ReviewPage = { sessionId: agent.sessionId, pr: 'acme/app#7', verdict: 'changes', round: 1, tabs: [], buttons: [], writtenAt: '2026-01-01T09:00:00.000Z', commit: null, presses: [] };
    const html = renderToStaticMarkup(createElement(GivenReviewPages, { pages: [page] }, createElement(HybridTile, { id: 't1', tile: { label: agent.name, harness: agent.harness, agent } } as never)));
    expect(html).toContain('data-testid="tile-verdict"');
    const drawn = /<button[^>]*data-testid="tile-simulator".*?<\/button>/s.exec(html)?.[0] ?? '';
    expect(drawn).toContain('data-icon-only');
    expect(drawn).not.toContain('Simulator on the board</');
  });

  it.each([['Porthole', PortholeTile], ['Shelf', ShelfTile]] as const)('is its icon alone on a huddle’s %s tile, and never folds there, as its whiteboards and pull request do', (_design, Tile) => {
    out.list = [{ ...phone, huddle: agent.sessionId }];
    const chat: Agent = { ...agent, pullRequests: [{ number: 7, title: 'Retry', url: '', state: 'open', checks: 'passing' }] };
    const html = renderToStaticMarkup(createElement(Tile, { id: 't1', selected: false, agent: chat, helpers: [] } as never));
    expect(html).toContain('data-fold-rank');
    const drawn = /<button[^>]*data-testid="tile-simulator".*?<\/button>/s.exec(html)?.[0] ?? '';
    expect(drawn).toContain('data-icon-only');
    expect(drawn).not.toContain('data-fold-rank');
  });

  it('is not a line of the hover card too, which lists the chips that are off', () => {
    out.list = [{ ...phone, huddle: agent.sessionId }];
    const card = /<aside>.*<\/aside>/s.exec(tile())?.[0] ?? '';
    expect(card).toContain(agent.issue!.id);
    expect(card).not.toContain('Simulator on the board');
  });

  it('folds into the "+N" with the rest once chips are on', () => {
    out.list = [{ ...phone, huddle: agent.sessionId }];
    restoreViewSettings({ tileShows: { chips: true } });
    const drawn = /<button[^>]*data-testid="tile-simulator".*?<\/button>/s.exec(tile())?.[0] ?? '';
    expect(drawn).toContain('data-fold-rank');
    expect(drawn).not.toContain('data-fold-detail');
  });
});
