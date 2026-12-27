import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardNode } from './tiles';
import { useDeleteSelection } from './use-delete-selection';

/** What React Flow may delete of `nodes`, with the focus inside elements matched by these selectors. */
async function deletedWithFocusIn(nodes: BoardNode[], ...within: string[]) {
  return deleted(nodes, { within });
}

/** What React Flow may delete of `nodes`, with the focus inside `within` and something matching `open` on the page. */
async function deleted(nodes: BoardNode[], { within, open }: { within: string[]; open?: string }) {
  vi.stubGlobal('document', {
    activeElement: { closest: (selectors: string) => (selectors.split(',').some((one) => within.includes(one.trim())) ? {} : null) },
    querySelector: (selectors: string) => (open !== undefined && selectors.split(',').some((one) => one.trim() === open) ? {} : null),
  });
  let hook: ReturnType<typeof useDeleteSelection> | undefined;
  const Uses = () => {
    hook = useDeleteSelection({ remove: {} } as Parameters<typeof useDeleteSelection>[0]);
    return null;
  };
  renderToStaticMarkup(createElement(Uses));
  return (await hook!.onBeforeDelete({ nodes, edges: [] })).nodes;
}

const whiteboard = { id: 'item:w', type: 'item', selected: true, position: { x: 0, y: 0 }, data: { item: { id: 'w', kind: 'whiteboard', data: { whiteboardId: 'b' } } } } as unknown as BoardNode;

describe("the board's ⌫", () => {
  afterEach(() => vi.unstubAllGlobals());

  it('deletes the item selected, with the focus on the board', async () => {
    expect(await deletedWithFocusIn([whiteboard], '.react-flow')).toEqual([whiteboard]);
  });

  it('leaves the item behind a dialog, though the dialog has a canvas of its own', async () => {
    expect(await deletedWithFocusIn([whiteboard], '[role="dialog"]')).toEqual([]);
    expect(await deletedWithFocusIn([whiteboard], '[role="dialog"]', '.react-flow')).toEqual([]);
  });

  it('deletes nothing of any kind while a dialog or a session window is open, wherever the focus is', async () => {
    const zone = { id: 'zone:z', type: 'zone', selected: true, position: { x: 0, y: 0 }, data: {} } as unknown as BoardNode;
    for (const open of ['[role="dialog"]', '[role="alertdialog"]', '[data-testid="session-window"]'])
      expect(await deleted([whiteboard, zone], { within: ['.react-flow'], open })).toEqual([]);
  });
});

describe('deleting an ended chat whose helper still runs', () => {
  const chat = { sessionId: 'chat', name: 'Chat', endedAt: '2026-11-20T00:00:00Z', ownsWorktree: false, cwd: '/w', huddle: null, reviewOf: null };
  const builder = { ...chat, sessionId: 'builder', name: 'Builder', endedAt: null, huddle: 'chat' };
  const tile = { id: 'agent:chat', type: 'tile', selected: true, position: { x: 0, y: 0 }, data: { agent: chat } } as unknown as BoardNode;

  function deleting(nodes: BoardNode[], items: string[]) {
    const askDelete = vi.fn();
    const deleteAgent = vi.fn();
    const remove = vi.fn();
    let hook: ReturnType<typeof useDeleteSelection> | undefined;
    const Uses = () => {
      hook = useDeleteSelection({
        editing: { selectedForDelete: () => ({ items, connectors: [] }) },
        nodesRef: { current: nodes },
        agentsRef: { current: [chat, builder] },
        shellsRef: { current: [] },
        selectedConnectorsRef: { current: new Set() },
        tileActions: { deleteAgent },
        askDelete,
        remove: { agent: remove },
        leftBehindBy: () => [],
      } as unknown as Parameters<typeof useDeleteSelection>[0]);
      return null;
    };
    renderToStaticMarkup(createElement(Uses));
    hook!.deleteSelected();
    expect(remove).not.toHaveBeenCalled();
    return { askDelete, deleteAgent };
  }

  it("is left to its tile's own delete when it is all that is selected", () => {
    const { askDelete, deleteAgent } = deleting([tile], []);
    expect(deleteAgent).toHaveBeenCalledWith('chat');
    expect(askDelete).not.toHaveBeenCalled();
  });

  it('names the helper in the question about a selection of several', () => {
    const { askDelete } = deleting([tile, whiteboard], ['w']);
    expect(askDelete.mock.calls[0]![0].lines).toContain('Builder is still running. It is ended too.');
  });
});
