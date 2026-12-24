// A review page's chip on its agent's tile, in every tile design, and what its click opens.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { Agent, ReviewPage } from '@agent-board/daemon/protocol';
import { GivenReviewPages } from '../review/ReviewPagesProvider';
import { GivenReviews } from '../review/ReviewsProvider';
import { CalmTile } from './CalmTile';
import { HybridTile } from './HybridTile';
import { PortholeTile } from './PortholeTile';
import { ShelfTile } from './ShelfTile';
import { galleryAgent } from './TileGallery';
import { QUIET_TILE } from './tile-shows';
import { restoreViewSettings } from './view-settings';

const agent: Agent = { ...galleryAgent('idle'), subagents: [], lastMessage: null, flag: null, pullRequests: [{ number: 7, title: 'Retry', url: '', state: 'open', checks: 'passing' }] };
const page: ReviewPage = {
  sessionId: agent.sessionId,
  pr: 'acme/app#7',
  verdict: 'changes',
  round: 1,
  tabs: [{ name: 'Findings', icon: 'bug', blocks: [{ kind: 'findings', title: null, icon: null, items: [{ id: 'f1', severity: 'blocker', title: 'Charged twice', file: 'src/charge.ts', line: 88, why: 'Again.', code: null, buttons: [] }] }] }],
  buttons: [],
  writtenAt: '2026-01-01T09:00:00.000Z',
  commit: null,
  presses: [],
};
const DESIGNS: [string, ReactElement][] = [
  ['Classic', createElement(HybridTile, { id: 't1', tile: { label: agent.name, harness: agent.harness, agent } } as never)],
  ['Simplified', createElement(CalmTile, { id: 't1', selected: false, agent } as never)],
  ['Porthole', createElement(PortholeTile, { id: 't1', selected: false, agent } as never)],
  ['Shelf', createElement(ShelfTile, { id: 't1', selected: false, agent } as never)],
];
const draw = (tile: ReactElement, pages: ReviewPage[]) => renderToStaticMarkup(createElement(GivenReviewPages, { pages }, tile));

afterEach(() => restoreViewSettings({ tileShows: QUIET_TILE }));

describe.each(DESIGNS)('a review’s chip on a %s tile', (_design, tile) => {
  it('shows the verdict, in its colour, of a page its agent wrote, one kept from before the app started too', () => {
    const html = draw(tile, [page]);
    const chip = /<button[^>]*data-testid="tile-verdict"[^>]*>/.exec(html)?.[0];
    expect(chip).toContain('data-tone="waiting"');
    expect(html).toContain('aria-label="Review: Changes · 1 blocker"');
    // The count is a part of its own, for a full foot to leave out.
    expect(html).toMatch(/>Changes<span class="hybrid-tile-verdict-detail"[^>]*> · 1 blocker<\/span>/);
  });

  it('shows none without a page, or for another agent’s', () => {
    expect(draw(tile, [])).not.toContain('tile-verdict');
    expect(draw(tile, [{ ...page, sessionId: 'someone-else' }])).not.toContain('tile-verdict');
  });

  it('never marks the tile as needing you by itself', () => {
    const attention = (html: string) => html.match(/data-attention="[^"]*"/g);
    expect(attention(draw(tile, [page]))).toEqual(attention(draw(tile, [])));
  });
});

it.each([DESIGNS[2]!, DESIGNS[3]!])('lets the “+1” of a %s tile give way to it', (_design, tile) => {
  expect(/<[^>]*data-folded-chip[^>]*>/.exec(draw(tile, [page]))?.[0]).toContain('data-fold-plus');
});

it('never lets a Classic tile’s “+N” give way', () => {
  restoreViewSettings({ tileShows: { ...QUIET_TILE, chips: true } });
  expect(draw(DESIGNS[0]![1], [page])).not.toContain('data-fold-plus');
});

it('leaves a long answer’s text out of a full Classic foot, unless the whole chip can fold there', () => {
  expect(draw(DESIGNS[0]![1], [page])).toContain('data-fold-detail');
  restoreViewSettings({ tileShows: { ...QUIET_TILE, chips: true } });
  expect(draw(DESIGNS[0]![1], [page])).not.toContain('data-fold-detail');
});

it.each([DESIGNS[0]!, DESIGNS[2]!, DESIGNS[3]!])('comes before the pull request’s chip on a %s tile', (_design, tile) => {
  restoreViewSettings({ tileShows: { ...QUIET_TILE, chips: true } });
  const html = draw(tile, [page]);
  expect(html.indexOf('data-testid="tile-verdict"')).toBeGreaterThan(-1);
  expect(html.indexOf('data-testid="tile-verdict"')).toBeLessThan(html.indexOf('data-testid="tile-pr"'));
});

it.each([DESIGNS[2]!, DESIGNS[3]!])('keeps its place on a %s tile, whose pull request gives way to it, and only to it', (_design, tile) => {
  const chips = (html: string) => ['tile-verdict', 'tile-pr'].map((chip) => new RegExp(`<[^>]*data-testid="${chip}"[^>]*>`).exec(html)?.[0].includes('data-fold-rank'));
  expect(chips(draw(tile, [page]))).toEqual([false, true]);
  expect(chips(draw(tile, []))).toEqual([undefined, false]);
});

it.each([DESIGNS[2]!, DESIGNS[3]!])('leaves a "+1" for the pull request it folds on a %s tile', (_design, tile) => {
  expect(draw(tile, [page])).toMatch(/data-testid="tile-folded"[^>]*aria-label="1 more: #7 Retry/);
  expect(draw(tile, [])).not.toContain('data-testid="tile-folded"');
});

describe('on a Simplified tile', () => {
  const foot = (html: string) => html.slice(html.indexOf('class="calm-tile-foot"'), html.indexOf('data-testid="tile-technical"'));

  it('has a line of its own above the foot, which says what it said without one', () => {
    for (const each of [agent, { ...agent, state: 'needs-permission' as const }]) {
      const tile = createElement(CalmTile, { id: 't1', selected: false, agent: each } as never);
      const html = draw(tile, [page]);
      expect(html.indexOf('data-testid="tile-verdict"')).toBeGreaterThan(-1);
      expect(html.indexOf('data-testid="tile-verdict"')).toBeLessThan(html.indexOf('class="calm-tile-foot"'));
      expect(foot(html)).toBe(foot(draw(tile, [])));
    }
  });
});

it('sits beside the round of its agent’s own review on a Classic tile, which folds first', () => {
  restoreViewSettings({ tileShows: { ...QUIET_TILE, chips: true } });
  const round = { id: 'r', implementer: agent.sessionId, round: 2, reviewer: null, head: null, status: 'ready' as const, doc: 'Verdict: Approve', failedBecause: null, createdAt: page.writtenAt, finishedAt: page.writtenAt, sentAt: null, dismissedAt: null };
  const html = renderToStaticMarkup(createElement(GivenReviews, { rounds: [round] }, createElement(GivenReviewPages, { pages: [page] }, DESIGNS[0]![1])));
  const rank = (chip: string) => Number(new RegExp(`<[^>]*data-testid="${chip}"[^>]*>`).exec(html)?.[0].match(/data-fold-rank="(\d+)"/)?.[1]);
  expect(html).toContain('Changes · 1 blocker');
  expect(html).toContain('title="Review round 2: open it"');
  expect(rank('tile-review')).toBeLessThan(rank('tile-verdict'));
});

it('sets the “+1” after it on the same line height, so both sit level in a full band', () => {
  const css = readFileSync(join(import.meta.dirname, '..', 'app.css'), 'utf8');
  expect(css).toMatch(/:is\(\.porthole-meta, \.shelf-tile-band\) > \.ui-chip\.hybrid-tile-folded \{[^}]*line-height: var\(--leading-snug\)/);
});
