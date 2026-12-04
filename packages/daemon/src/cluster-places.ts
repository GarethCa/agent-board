// What the user placed in a zone's clusters (`Zone.clusterPlaces`): read back from its row, and checked as it is set.
import { invalidParams } from './params.ts';
import { CLUSTER_STYLES, NO_CLUSTER_PLACES, type ClusterPlace, type ClusterPlaces, type ClusterSlot, type ZoneClusterPlaces } from './protocol.ts';

/** The most clusters, or tiles in one, that places name: far past any zone's, so a runaway list is refused. */
const MOST = 1000;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Where a cluster was put, if `value` is one. */
function placeOf(value: unknown): ClusterPlace | null {
  if (!isObject(value) || !finite(value.x) || !finite(value.y)) return null;
  if (value.byHand !== undefined && typeof value.byHand !== 'boolean') return null;
  return value.byHand === true ? { x: value.x, y: value.y, byHand: true } : { x: value.x, y: value.y };
}

/** A tile's slot, if `value` is one: across in half steps, down in whole ones. */
function slotOf(value: unknown): ClusterSlot | null {
  if (!isObject(value) || !finite(value.u) || !finite(value.v)) return null;
  if (!Number.isInteger(value.u * 2) || !Number.isInteger(value.v)) return null;
  return { u: value.u, v: value.v };
}

/** `value` as places, or a reason it isn't: a missing part is nothing placed there. */
function placesOf(value: unknown): ClusterPlaces | string {
  if (!isObject(value)) return 'places must be an object of at, slots and order';
  const { at = {}, slots = {}, order = {} } = value;
  if (!isObject(at) || !isObject(slots) || !isObject(order)) return 'at, slots and order must each be an object by cluster';
  if (Object.keys(at).length > MOST || Object.keys(slots).length > MOST || Object.keys(order).length > MOST) return `places name at most ${MOST} clusters`;
  const places: ClusterPlaces = { at: {}, slots: {}, order: {} };
  for (const [key, given] of Object.entries(at)) {
    const place = placeOf(given);
    if (place === null) return `at.${key} must be a place: x and y, and byHand true or not given`;
    places.at[key] = place;
  }
  for (const [key, given] of Object.entries(slots)) {
    if (!isObject(given) || Object.keys(given).length > MOST) return `slots.${key} must be an object of tile to slot`;
    places.slots[key] = {};
    for (const [tile, each] of Object.entries(given)) {
      const slot = slotOf(each);
      if (slot === null) return `slots.${key}.${tile} must be a slot: u in halves, v whole`;
      places.slots[key][tile] = slot;
    }
  }
  for (const [key, given] of Object.entries(order)) {
    if (!Array.isArray(given) || given.length > MOST || !given.every((tile) => typeof tile === 'string')) return `order.${key} must be a list of tiles`;
    places.order[key] = [...new Set(given as string[])];
  }
  return places;
}

/** Field `name`: places as `zone.placeClusters` sets them, or null to clear them. */
export function clusterPlacesParam(fields: Record<string, unknown>, name: string): ClusterPlaces | null {
  const value = fields[name];
  if (value === null) return null;
  const places = placesOf(value);
  if (typeof places === 'string') throw invalidParams(places);
  return places;
}

/** A zone's places as kept in `json`: a style's that is damaged or missing reads as nothing placed. */
export function clusterPlacesFrom(json: string): ZoneClusterPlaces {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    value = {};
  }
  const kept = isObject(value) ? value : {};
  return Object.fromEntries(
    CLUSTER_STYLES.map((style) => {
      const places = kept[style] === undefined ? NO_CLUSTER_PLACES : placesOf(kept[style]);
      return [style, typeof places === 'string' ? NO_CLUSTER_PLACES : places];
    }),
  ) as ZoneClusterPlaces;
}
