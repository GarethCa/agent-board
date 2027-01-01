// The board's nodes as drawn, from the nodes as saved: the steps every view of a board takes, in their order.
import type { FlowEdge } from '@agent-board/daemon/protocol';
import { withDoneLines } from './done-lines';
import { withFoldedZones } from './fold-zone';
import { withShelves } from './shelves';
import { withStageBoards } from './stage-boards';
import { tileNodeId, type BoardNode } from './tiles';
import { withTuckedClocks } from './tucked-clocks';
import { withZoneTabsOver } from './zone-tab-layer';

/** The hand-offs as the layout reads them: between tiles, not sessions. */
export const handoffLinks = (edges: readonly Pick<FlowEdge, 'from' | 'to'>[]) => edges.map(({ from, to }) => ({ from: tileNodeId('agent', from), to: tileNodeId('agent', to) }));

/** The shelved zones' work on their shelves, and a stage board's on its block. */
export function withWorkLaidOut(nodes: readonly BoardNode[], { later, ...work }: Parameters<typeof withShelves>[1] & Pick<Parameters<typeof withStageBoards>[1], 'later'>): BoardNode[] {
  const { agents, links, shows } = work;
  return withStageBoards(withShelves(nodes, work), { agents, links, shows, later });
}

/**
 * The laid out nodes as they are drawn: the clocks a Spine zone set aside as its "+N" chip, what a done line holds hidden,
 * a folded zone as a chip with nothing of its inside, and each zone's tab over the tiles at rest on it.
 */
export const asDrawn = (nodes: readonly BoardNode[]): BoardNode[] => withZoneTabsOver(withFoldedZones(withDoneLines(withTuckedClocks(nodes))));
