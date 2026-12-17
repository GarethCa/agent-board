// A zone's tab over the tiles at its top: its lower half lies inside the zone, where a tile dropped in the corner would
// take the presses meant for its buttons.
import type { CSSProperties } from 'react';
import { isZone, type BoardNode } from './tiles';
import type { ZoneNodeType } from './ZoneNode';

/** Each zone's node as last drawn, so that a redraw with nothing of the zone changed hands React Flow the same one. */
const drawnZones = new WeakMap<ZoneNodeType, ZoneNodeType>();

/**
 * A zone placed by `left` and `top`, not by React Flow's transform and z-index. Either of those would make it a stacking
 * context, with its tab layered only within it and so under every tile. Like this, its body still draws under the tiles
 * and only what has a z-index of its own (`.zone-tab-strip`) comes over them.
 */
function openLayer(node: ZoneNodeType): ZoneNodeType {
  const known = drawnZones.get(node);
  if (known !== undefined) return known;
  const style: CSSProperties = { ...node.style, left: node.position.x, top: node.position.y, transform: 'none', zIndex: 'auto' };
  const drawn = { ...node, style };
  drawnZones.set(node, drawn);
  return drawn;
}

/** `nodes` with each zone drawn so that its tab is over the tiles at rest on it: under a dragged tile and an expanded one. */
export function withZoneTabsOver(nodes: readonly BoardNode[]): BoardNode[] {
  return nodes.map((node): BoardNode => (isZone(node) ? openLayer(node) : node));
}
