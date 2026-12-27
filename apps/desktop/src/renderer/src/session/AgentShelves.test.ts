import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { Agent, AgentPage } from '@agent-board/daemon/protocol';
import { galleryAgent } from '../board/TileGallery';
import { AgentShelves } from './AgentShelves';
import type { ShelfId } from './shelves';

const AGENT = galleryAgent('running');
const PAGE: AgentPage = { name: 'Try it', icon: 'rocket', writtenAt: AGENT.createdAt, blocks: [{ kind: 'note', title: null, icon: null, tone: 'teal', text: 'The export page' }] };
const nothing = () => {};

const draw = ({ agent = AGENT, shelf = 'page', collapsed = false }: { agent?: Agent; shelf?: ShelfId; collapsed?: boolean } = {}) =>
  renderToStaticMarkup(
    createElement(AgentShelves, {
      agent,
      agents: [agent],
      shows: 'explicit',
      folder: agent.cwd,
      home: undefined,
      gate: null,
      now: new Date(AGENT.createdAt),
      records: { fading: new Set<string>(), remove: nothing, restore: nothing },
      actions: { openLink: nothing, openPullRequest: nothing, openWeb: nothing, revealFile: nothing, copyFolder: nothing, revealFolder: nothing },
      width: 316,
      collapsed,
      onCollapsed: nothing,
      shelf,
      onShelf: nothing,
      shells: createElement('i', { id: 'the-shells' }),
    }),
  );

describe("the Background card's place in an agent's sidebar", () => {
  test('is straight under the status line, above everything else on Now', () => {
    expect(draw()).toMatch(/data-testid="page-status-line"[^>]*>[^<]*<\/p><i id="the-shells"><\/i><section[^>]*data-testid="page-now"/);
  });

  test("is there on an agent's own page too, above its blocks", () => {
    const html = draw({ agent: { ...AGENT, page: PAGE } });
    expect(html).toMatch(/data-testid="page-status-line"[^>]*>[^<]*<\/p><i id="the-shells">/);
    expect(html.indexOf('The export page')).toBeGreaterThan(html.indexOf('the-shells'));
  });

  test('is on no other shelf, nor on the rail', () => {
    expect(draw({ shelf: 'setup' })).not.toContain('the-shells');
    expect(draw({ collapsed: true })).not.toContain('the-shells');
  });
});
