import type { ZoneLayout } from '@agent-board/daemon/protocol';
import { laysOutItsTiles } from '@agent-board/daemon/board-layout';
import { isZone, type BoardNode } from './tiles';

/**
 * The zones on shelves or in clusters saved at another size than they draw (`fit`, from `withShelves`), each with the
 * size to save it at. A zone the user sized by hand keeps its size, and so does a folded one, which draws as a chip.
 *
 * In clusters it fits both ways, grown as well as shrunk: `withShelves` lays its clusters out at a width worked out from
 * them (`clusterWidth`), not at its saved width, so no empty strip is left beside them and a fit never wraps them
 * narrower. On shelves, which span the width they are saved at, only its height fits, and only shrinks.
 */
export function unfittedZones(nodes: readonly BoardNode[]): { id: string; layout: ZoneLayout }[] {
  return nodes.filter(isZone).flatMap((node) => {
    const { zone, fit } = node.data;
    if (fit === undefined || !laysOutItsTiles(zone) || zone.sizedByHand || zone.folded) return [];
    // Whole pixels, so the size saved is the size it fits at again.
    const [width, height] = zone.layoutMode === 'clusters' ? [Math.ceil(fit.width), Math.ceil(fit.height)] : [zone.width, Math.min(zone.height, Math.ceil(fit.height))];
    if (width === zone.width && height === zone.height) return [];
    return [{ id: node.id, layout: { x: zone.x, y: zone.y, width, height } }];
  });
}

/**
 * The fits of `unfittedZones` to save now, none while anything is dragged. `sent` (zone id → the layout last sent, kept
 * by the caller from call to call) holds back a fit already sent while its save is on its way, and forgets a zone that
 * fits again: so the same fit is sent anew when it is too big once more (a hand size cleared by a layout change, say).
 */
export function fitsToSave(nodes: readonly BoardNode[], sent: Map<string, string>): { id: string; layout: ZoneLayout }[] {
  if (nodes.some((node) => node.dragging === true)) return [];
  const fits = unfittedZones(nodes);
  for (const id of [...sent.keys()]) if (!fits.some((fit) => fit.id === id)) sent.delete(id);
  return fits.filter(({ id, layout }) => {
    const key = JSON.stringify(layout);
    if (sent.get(id) === key) return false;
    sent.set(id, key);
    return true;
  });
}
