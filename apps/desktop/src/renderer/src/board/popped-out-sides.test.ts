import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../ui';
import type { SessionWindows } from '../windows/session-windows';
import type { AgentViewProps } from './agent-view/AgentView';
import { AgentPopup } from './AgentPopup';
import { ExpandedTile } from './ExpandedTile';
import { galleryAgent } from './TileGallery';

const drawn = vi.hoisted(() => ({ views: [] as unknown[], windows: [] as unknown[] }));
vi.mock('./agent-view/AgentView', async () => {
  const { createContext } = await import('react');
  return {
    AgentView: (props: unknown) => void drawn.views.push(props),
    BoardWindowsContext: createContext(drawn.windows),
  };
});
vi.mock('../keys/extended-shortcuts', async (original) => ({ ...(await original<object>()), useExtendedShortcuts: () => false }));
vi.mock('./view-settings', async (original) => ({ ...(await original<object>()), useViewSettingsLoaded: () => true }));

const agent = { ...galleryAgent('waiting'), sessionId: 'fern' };
const popped = (id: string) => ({ id, placement: 'popped' }) as unknown as SessionWindows[number];
const view = () => drawn.views.at(-1) as AgentViewProps;

beforeEach(() => {
  drawn.views.length = 0;
  drawn.windows.length = 0;
});

describe("a lone agent's screen on the board", () => {
  it('has the agents popped out into windows of their own, so that no side shows one, in its pop-up', () => {
    renderToStaticMarkup(createElement(ToastProvider, null, createElement(AgentPopup, { agent, popped: ['moss', 'fern'], nodeId: 'agent:fern', onClose: () => {} })));
    expect(view().splitting.popped).toEqual(['moss']);
  });

  it('has no split in its expanded tile, whoever is popped out', () => {
    drawn.windows.push(popped('moss'));
    renderToStaticMarkup(createElement(ReactFlowProvider, { children: createElement(ToastProvider, null, createElement(ExpandedTile, { id: 'agent:fern', tile: { label: 'Fern', harness: agent.harness, agent }, parent: 'board' })) }));
    expect(view().splitting).toEqual({ agents: [], popped: undefined, none: true });
  });
});
