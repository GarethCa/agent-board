// The ⋯ menu and double-click every agent tile design shares: a huddle's chat offers the views it can switch to, and its
// double-click takes the user into its board while it shows as one; a plain agent's opens as the click setting says.
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import type { ModelEntry } from './menu-model';
import { ClickOpensContext, NO_TILE_ACTIONS, HuddleViewsContext, TileActionsContext } from './tile';
import type { ClickOpens } from './click-opens';
import type { HuddleView, HuddleViews } from './huddle-view';
import { galleryAgent } from './TileGallery';
import { useHuddleTileMenu } from './use-huddle-chat-menu';

const chat: Agent = { ...galleryAgent('running'), sessionId: 'chat', name: 'Fix login redirect', subagents: [], pullRequests: [], lastMessage: null };

function menuOf({ helpers, view, setting = 'popup' }: { helpers: readonly Agent[] | undefined; view?: HuddleView; setting?: ClickOpens }) {
  const calls: string[] = [];
  const actions = {
    ...NO_TILE_ACTIONS,
    popUp: (agent: Agent) => {
      calls.push(`popUp ${agent.sessionId}`);
      return true;
    },
    openAgent: (agent: Agent) => void calls.push(`openAgent ${agent.sessionId}`),
    expand: (nodeId: string) => void calls.push(`expand ${nodeId}`),
    openHuddleBoard: (sessionId: string) => void calls.push(`board ${sessionId}`),
  };
  let menu: ReturnType<typeof useHuddleTileMenu> | undefined;
  function Probe(): ReactNode {
    menu = useHuddleTileMenu('agent:chat', chat, helpers, [], 'Fix login redirect', false);
    return null;
  }
  const views: HuddleViews = view === undefined ? {} : { 'agent:chat': view };
  renderToStaticMarkup(
    createElement(
      TileActionsContext.Provider,
      { value: actions },
      createElement(ClickOpensContext.Provider, { value: setting }, createElement(HuddleViewsContext.Provider, { value: views }, createElement(Probe))),
    ),
  );
  if (menu === undefined) throw new Error('the probe never rendered');
  return { menu, calls };
}

/** Every row's id, in submenus too. */
const ids = (entries: readonly ModelEntry[]): string[] =>
  entries.flatMap((entry) => (entry === 'separator' || 'heading' in entry ? [] : [entry.id, ...('entries' in entry ? ids(entry.entries) : [])]));

describe("an agent tile's ⋯ menu and double-click", () => {
  it("offers a huddle's chat the views it does not show", () => {
    const { menu } = menuOf({ helpers: [], view: 'board' });
    expect(menu.view).toBe('board');
    expect(ids(menu.entries)).toEqual(expect.arrayContaining(['huddle-view-card', 'huddle-view-terminal']));
    expect(ids(menu.entries)).not.toContain('huddle-view-board');
  });

  it('offers a plain agent no huddle views', () => {
    expect(ids(menuOf({ helpers: undefined }).menu.entries).filter((id) => id.startsWith('huddle-view-'))).toEqual([]);
  });

  it("takes the user into a huddle's board while it shows as one", () => {
    const { menu, calls } = menuOf({ helpers: [], view: 'board' });
    menu.onDoubleClick();
    expect(calls).toEqual(['board chat']);
  });

  it('opens a huddle shown as a card, and a plain agent, as the click setting says', () => {
    const card = menuOf({ helpers: [], view: 'card', setting: 'expand' });
    card.menu.onDoubleClick();
    expect(card.calls).toEqual(['expand agent:chat']);
    const plain = menuOf({ helpers: undefined, view: 'board', setting: 'popup' });
    plain.menu.onDoubleClick();
    expect(plain.calls).toEqual(['popUp chat']);
  });
});
