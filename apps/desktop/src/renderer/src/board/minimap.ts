import type { Node } from '@xyflow/react';
import { needsYouNow, type Agent, type NeedsYouShows } from '@agent-board/daemon/protocol';
import { isItemNode } from './items/items';
import { itemKind } from './items/kinds';
import { isZone, type BoardNode } from './tiles';

/** How a board's minimap draws its nodes: the main board's and a huddle's own alike. */
export interface MinimapLook {
  fill(node: Node): string;
  edge(node: Node): string;
  /** Whether the node is a huddle's tile, which has a board of its own. */
  marked(node: Node): boolean;
}

/**
 * The minimap's look: a zone is a wash of its own colour, so the board behind it and the tiles on it show; a note keeps
 * its colour; a tile is a quiet mark, in the needs-you orange while its agent, or a helper its huddle holds, needs the
 * user as the Needs-you pill counts it.
 */
export function minimapLook(shows: NeedsYouShows): MinimapLook {
  const agentsOf = (node: Node): Agent[] => {
    const { agent, helpers = [] } = node.data as { agent?: Agent; helpers?: Agent[] };
    return agent === undefined ? [] : [agent, ...helpers];
  };
  return {
    fill(node) {
      const shown = node as BoardNode;
      if (isZone(shown)) return wash(shown.data.zone.color, '--minimap-zone-fill');
      if (isItemNode(shown)) return itemKind(shown.data.item.kind).minimapColor?.(shown.data.item.data) ?? 'var(--raised)';
      return agentsOf(node).some((agent) => needsYouNow(agent, shows)) ? 'var(--state-waiting)' : 'var(--minimap-tile)';
    },
    edge(node) {
      const shown = node as BoardNode;
      if (isZone(shown)) return wash(shown.data.zone.color, '--minimap-zone-edge');
      return isItemNode(shown) ? 'var(--raised-edge)' : 'transparent';
    },
    marked: (node) => agentsOf(node)[0]?.huddleChat === true && node.type === 'tile',
  };
}

const wash = (color: string, share: string): string => `color-mix(in srgb, ${color} var(${share}), transparent)`;
