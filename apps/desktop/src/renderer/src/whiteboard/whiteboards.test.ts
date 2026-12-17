// A huddle's whiteboards on its tile, from what the daemon lists to the chip, as the board draws it.
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Agent, Whiteboard } from '@agent-board/daemon/protocol';
import { PortholeTile } from '../board/PortholeTile';
import { ShelfTile } from '../board/ShelfTile';
import type { SimpleTileProps } from '../board/SimpleTileFrame';
import { galleryAgent } from '../board/TileGallery';
import { withTiles } from '../board/tiles';
import { createWhiteboardStore } from './whiteboard-store';
import { WhiteboardStoreContext } from './whiteboards';

const AT = '2026-01-01T00:00:00.000Z';
const agent = (sessionId: string, huddleChat: boolean): Agent => ({ ...galleryAgent('running'), sessionId, name: sessionId, huddleChat, huddle: null, zoneId: null, subagents: [], pullRequests: [] });
const listed = (id: string, title: string, huddle: string | null): Whiteboard => ({
  id, title, huddle, itemId: null, items: 0, change: 0, madeBy: { kind: 'user' }, createdAt: AT, updatedAt: AT, unplacedAt: null,
});

/** The tile of `of` on a board, drawn by `Tile` once the daemon has answered with `whiteboards`. */
async function draw(Tile: FunctionComponent<SimpleTileProps>, of: Agent, whiteboards: Whiteboard[]): Promise<string> {
  const store = createWhiteboardStore({ list: () => Promise.resolve(whiteboards), read: () => Promise.reject(new Error('not read')), history: () => Promise.resolve([]), onChanged: () => () => {} });
  await new Promise<void>((heard) => void store.subscribe(heard));
  const node = withTiles([], [of], [], []).find((each) => each.id === `agent:${of.sessionId}`);
  if (node?.type !== 'tile' || node.data.agent === undefined) throw new Error('no tile');
  const tile = createElement(Tile, { id: node.id, selected: false, agent: node.data.agent, helpers: node.data.helpers });
  return renderToStaticMarkup(createElement(WhiteboardStoreContext, { value: store }, tile));
}

describe.each([['Porthole', PortholeTile], ['Shelf', ShelfTile]] as const)('a whiteboard on a tile on the board, in %s', (_, Tile) => {
  it('is a chip on its huddle’s tile, with no helper in the huddle', async () => {
    const html = await draw(Tile, agent('chat', true), [listed('w1', 'Checkout flow', 'chat')]);
    expect(html).toContain('data-testid="tile-whiteboard"');
    expect(html).toContain('Open the whiteboard: Checkout flow');
  });

  it('is on no other huddle’s tile, nor on a plain agent’s', async () => {
    expect(await draw(Tile, agent('other', true), [listed('w1', 'Checkout flow', 'chat')])).not.toContain('tile-whiteboard');
    expect(await draw(Tile, agent('chat', false), [listed('w1', 'Checkout flow', 'chat')])).not.toContain('tile-whiteboard');
  });
});
