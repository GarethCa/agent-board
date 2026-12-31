// A huddle's own board, zoomed into from its tile: its chat and helpers as tiles, beside the notes and docs on it.
// Which level the user looks at is saved in the daemon's view state and restored on relaunch; each agent's place on
// the huddle's board is its own (`Agent.huddlePlace`), apart from its tile on the main board. Pure, so the rules are
// unit-tested.
import { applyNodeChanges, type Node, type NodeChange } from '@xyflow/react';
import type { Agent, HuddleBoardPlace } from '@agent-board/daemon/protocol';
import { HUDDLE_MEMBER_SIZE, huddleBlockSlot } from '@agent-board/daemon/huddles';
import { opensAsBoard, type HuddlesOpenAs, type HuddleViews } from './huddle-view';
import { overlaps } from '../geometry';
import { rebasedReplaces } from './node-replace';

/** The board level as saved (view state, read back untyped): a huddle chat's session id, or null for the main board. */
export function boardLevelFrom(saved: unknown): string | null {
  if (typeof saved !== 'object' || saved === null) return null;
  const huddle = (saved as { huddle?: unknown }).huddle;
  return typeof huddle === 'string' && huddle !== '' ? huddle : null;
}

/** The level as saved: what `boardLevelFrom` reads back. */
export const savedLevel = (level: string | null) => (level === null ? null : { huddle: level });

/** The level shown: the huddle's board while its chat is on the board as a huddle's chat, else the main board. */
export function shownLevel(level: string | null, agents: readonly Pick<Agent, 'sessionId' | 'huddleChat'>[]): string | null {
  return level !== null && agents.some((agent) => agent.sessionId === level && agent.huddleChat) ? level : null;
}

/**
 * Whether reaching a helper of `huddle` from elsewhere (⌘K, Needs you) zooms into the huddle's board, `level` open:
 * always from a huddle's board, the helper's own or another; from the main board when the huddle opens as its board
 * (`opensAsBoard`: its tile's switch, else the setting). Else the board flies to the huddle.
 */
export const zoomsInto = (huddle: string, level: string | null, views: HuddleViews, openAs: HuddlesOpenAs): boolean => level !== null || opensAsBoard(huddle, views, openAs);

/** Where a member's node id on its huddle's board starts: the session id follows. */
const MEMBER_PREFIX = 'member:';

/** A member's node id on its huddle's board. */
export const memberNodeId = (sessionId: string) => `${MEMBER_PREFIX}${sessionId}`;

/** A tile or item to show on `huddle`'s board, by its node id there; a new `nonce` shows it again. */
export interface HuddleBoardFocus {
  huddle: string;
  nodeId: string;
  nonce: number;
}

/**
 * What a huddle's board was asked to show, while `level` is open: kept only while it is that huddle's board. Leaving
 * it, or opening another, drops it, so zooming into the huddle again later shows the board as it was, not that again.
 */
export const keptFocus = (focus: HuddleBoardFocus | undefined, level: string | null): HuddleBoardFocus | undefined =>
  focus !== undefined && focus.huddle === level ? focus : undefined;

/** Who is on the huddle's board: its chat first, then its helpers in the order the board lists them, as its tile does. */
export function huddleMembers<A extends Pick<Agent, 'sessionId' | 'huddle' | 'huddleChat'>>(chatId: string, agents: readonly A[]): A[] {
  const chat = agents.find((agent) => agent.sessionId === chatId && agent.huddleChat);
  return chat === undefined ? [] : [chat, ...agents.filter((agent) => agent.huddle === chatId)];
}

/** The tiles' sizes on a huddle's board, and how far apart the column of unplaced helpers keeps them: the daemon's arrange lays them out the same. */
export const MEMBER_SIZE = HUDDLE_MEMBER_SIZE;

/** A member dropped on the huddle's board: where, and its place there before, kept until the daemon's place moves on. */
export interface HeldPlace {
  place: HuddleBoardPlace;
  from: HuddleBoardPlace | undefined;
}

const samePlace = (a: HuddleBoardPlace | undefined, b: HuddleBoardPlace | undefined) => a?.x === b?.x && a?.y === b?.y;

/** Whether a drop is still waiting on the daemon: the member's saved place is still the one it had before the drop. */
export const stillHeld = (member: Pick<Agent, 'huddlePlace'>, held: HeldPlace) => samePlace(member.huddlePlace, held.from);

type Box = HuddleBoardPlace & { width: number; height: number };

/**
 * Where each member's tile is: where it was just dropped, until the daemon has saved it (`held`); where it was placed
 * on this board; else the chat at the origin, and each unplaced helper in a column on the chat's right (wherever the chat is), at its own row (the
 * nth helper's, placed or not), or the next row down that no other tile covers. So nothing starts on top of anything
 * else. Placing a helper clear of the column moves no other; put on an unplaced one's row, it moves that one down a row,
 * and so on down the column, each one only as far as the next free row.
 */
export function memberPlaces(members: readonly Pick<Agent, 'sessionId' | 'huddleChat' | 'huddlePlace'>[], held: ReadonlyMap<string, HeldPlace> = new Map()): Map<string, HuddleBoardPlace> {
  const places = new Map<string, HuddleBoardPlace>();
  const taken: Box[] = [];
  const sizeOf = (member: Pick<Agent, 'huddleChat'>) => (member.huddleChat ? MEMBER_SIZE.chat : MEMBER_SIZE.helper);
  // First the tiles with a place of their own, so the column can keep clear of them.
  for (const member of members) {
    const drop = held.get(member.sessionId);
    const place = drop !== undefined && stillHeld(member, drop) ? drop.place : member.huddlePlace;
    if (place === undefined) continue;
    places.set(member.sessionId, place);
    taken.push({ ...place, ...sizeOf(member) });
  }
  // The column hangs off the chat's place, so a helper added after an arrange joins the arranged block.
  const chat = members.find((member) => member.huddleChat);
  const origin = (chat && places.get(chat.sessionId)) ?? { x: 0, y: 0 };
  const rowHeight = MEMBER_SIZE.helper.height + MEMBER_SIZE.apart;
  let nth = 0;
  for (const member of members) {
    const row = member.huddleChat ? 'chat' : nth++;
    if (places.has(member.sessionId)) continue;
    let slot: Box = { ...huddleBlockSlot(origin, row), ...sizeOf(member) };
    while (!member.huddleChat && taken.some((box) => overlaps(box, slot))) slot = { ...slot, y: slot.y + rowHeight };
    places.set(member.sessionId, { x: slot.x, y: slot.y });
    taken.push(slot);
  }
  return places;
}

/**
 * The level `sessionId`'s agent is found on, looked for from `current`: the huddle's board shown, for its chat or a
 * helper of it; else its huddle's board, for a helper whose huddle `zoomsIn` (reaching it zooms into that board); else
 * the main board (null), for any other agent, a huddle's chat (its tile is there), a helper found on its huddle
 * and an agent not on the board.
 */
export function levelOf(
  sessionId: string,
  agents: readonly Pick<Agent, 'sessionId' | 'huddle' | 'huddleChat'>[],
  current: string | null,
  zoomsIn: (huddleChatId: string) => boolean,
): string | null {
  if (current !== null && huddleMembers(current, agents).some((member) => member.sessionId === sessionId)) return current;
  const huddle = agents.find((agent) => agent.sessionId === sessionId)?.huddle ?? null;
  return huddle !== null && agents.some((agent) => agent.sessionId === huddle && agent.huddleChat) && zoomsIn(huddle) ? huddle : null;
}

/**
 * `nodes`, the board's members or its items, after React Flow's `changes`. What is on the board is the daemon's to say,
 * so none is added or removed here. An item is replaced: that is how it opens for typing. A member is made from its
 * agent alone, so of its replace only whether it is selected is taken: a card that selects itself deselects the rest so.
 * `bases` is what each replace was made from (`replaceBases`).
 */
export function withHuddleNodeChanges<N extends Node>(nodes: N[], changes: NodeChange<N>[], bases: ReadonlyMap<string, N>): N[] {
  const kept = rebasedReplaces(changes, bases, nodes).flatMap((change): NodeChange<N>[] => {
    if (change.type === 'remove' || change.type === 'add') return [];
    if (change.type !== 'replace' || !change.id.startsWith(MEMBER_PREFIX)) return [change];
    const selected = change.item.selected === true;
    const now = nodes.find((node) => node.id === change.id);
    return now === undefined || (now.selected === true) === selected ? [] : [{ id: change.id, type: 'select', selected }];
  });
  return applyNodeChanges(kept, nodes);
}
