// Moving a whiteboard between the board and a huddle's tab, and what a huddle that goes would leave behind. No React
// here, so it is unit-tested.
import type { Agent, Whiteboard } from '@agent-board/daemon/protocol';
import type { WhiteboardsApi } from '../../../preload/api';
import { historyKey, type Change } from '../board/editing/use-history';

/** Where a whiteboard goes. */
export type WhiteboardMove = Omit<Parameters<WhiteboardsApi['place']>[0], 'id'>;

/** What the menu on a huddle's whiteboard's tab offers. It never leaves the whiteboard in no place. */
export function tabMoves({ itemId }: Pick<Whiteboard, 'itemId'>): { label: string; hint: string; to: WhiteboardMove }[] {
  return itemId === null
    ? [
        { label: 'Show on the board', hint: "Beside this huddle's tile, and still a tab here", to: { place: 'beside' } },
        { label: 'Move to the board', hint: 'No longer a tab here', to: { place: 'beside', huddle: null } },
      ]
    : [
        { label: 'Take off the board', hint: 'Still a tab here', to: { place: null } },
        { label: 'Take out of this huddle', hint: 'Still on the board', to: { huddle: null } },
      ];
}

/** The huddles `whiteboard` could be a tab of, by name; `current` is the one it is in. */
export const huddlesFor = (whiteboard: Pick<Whiteboard, 'huddle'>, agents: readonly Pick<Agent, 'sessionId' | 'name' | 'huddleChat'>[]) =>
  agents
    .filter((agent) => agent.huddleChat)
    .map(({ sessionId, name }) => ({ sessionId, name, current: sessionId === whiteboard.huddle }))
    .sort((a, b) => a.name.localeCompare(b.name));

/** The whiteboards of the huddles of `chats` that have something on them and are only tabs: what goes from sight with them. */
export const leftBehind = (all: Iterable<Whiteboard>, chats: readonly string[]): Whiteboard[] =>
  [...all].filter((each) => each.huddle !== null && chats.includes(each.huddle) && each.itemId === null && each.items > 0);

type HuddleMember = Pick<Agent, 'sessionId' | 'huddleChat' | 'huddle'>;

/** The huddle whose tile or window `owner` is, by its chat's session: a helper's stands for the huddle it is in. */
function huddleAt(owner: { kind: string; id: string } | undefined, agents: readonly HuddleMember[]): string | undefined {
  const agent = owner?.kind === 'agent' ? agents.find((each) => each.sessionId === owner.id) : undefined;
  const chat = agent === undefined || agent.huddleChat ? agent : agents.find((each) => each.sessionId === agent.huddle && each.huddleChat);
  return chat?.sessionId;
}

/** The huddle `whiteboard` becomes a tab of, let go over `owner`'s tile or window: none over a lone agent's, a shell's, or the huddle it is in. */
export function huddleTaking(whiteboard: Pick<Whiteboard, 'huddle'> | undefined, owner: { kind: string; id: string } | undefined, agents: readonly HuddleMember[]): string | undefined {
  const huddle = huddleAt(owner, agents);
  return whiteboard === undefined || huddle === whiteboard.huddle ? undefined : huddle;
}

/** What a whiteboard's tab let go on the board does. */
export type WhiteboardTabDrop =
  | { kind: 'huddle'; huddle: string }
  /** Its frame goes where it was let go: a new one, or the one the board has (`itemId`). It stays a tab too. */
  | { kind: 'frame'; itemId?: string }
  /** Its frame is on another board, and it has one at most. */
  | { kind: 'otherBoard' };

/**
 * What `whiteboard`'s tab does let go over `owner`'s tile or window, or none; `onWindow`, over a pop-up or a window; with
 * `frame`, the item that shows it on this board, if one does. Undefined, back where it was: over its own huddle, or a
 * window no huddle has.
 */
export function whiteboardTabDrop(
  whiteboard: Pick<Whiteboard, 'huddle' | 'itemId'> | undefined,
  over: { owner: { kind: string; id: string } | undefined; onWindow: boolean; frame: string | undefined },
  agents: readonly HuddleMember[],
): WhiteboardTabDrop | undefined {
  if (whiteboard === undefined) return undefined;
  const huddle = huddleTaking(whiteboard, over.owner, agents);
  if (huddle !== undefined) return { kind: 'huddle', huddle };
  if (over.onWindow || huddleAt(over.owner, agents) !== undefined) return undefined;
  if (over.frame !== undefined) return { kind: 'frame', itemId: over.frame };
  return whiteboard.itemId === null ? { kind: 'frame' } : { kind: 'otherBoard' };
}

/** The undo history's change for the whiteboard `id` gone from the huddle `was` to `now`; null is none. */
export const huddleChange = (id: string, was: string | null, now: string | null): Change => [
  historyKey.whiteboardHuddle(id),
  { type: 'whiteboardHuddle', huddle: was, from: now },
  { type: 'whiteboardHuddle', huddle: now, from: was },
];

/** Recorded beside the making of the frame `itemId` from the tab of `whiteboardId`, so its undo can tell it from any other item's. */
export const frameFromTabChange = (itemId: string, whiteboardId: string): Change => [historyKey.whiteboardFrame(itemId), { type: 'whiteboardFrame', itemId, whiteboardId }, null];

/** Whether undoing a drop of its tab leaves `whiteboard`'s frame on the board, if it is there still: it is in no huddle since, so would be in no place. */
export const frameStays = (whiteboard: Pick<Whiteboard, 'huddle' | 'itemId'> | undefined): boolean => whiteboard !== undefined && whiteboard.huddle === null && whiteboard.itemId !== null;

/**
 * Whether an undo or a redo can put `whiteboard` in `huddle`, from the one that step left it in (`from`): not if it has
 * been moved to another since, nor once either has gone, nor out of its huddle while its frame is off the board, which
 * would leave it in no place.
 */
export const canGoToHuddle = (
  whiteboard: Pick<Whiteboard, 'huddle' | 'itemId'> | undefined,
  { huddle, from }: { huddle: string | null; from: string | null },
  agents: readonly HuddleMember[],
): boolean =>
  whiteboard !== undefined && whiteboard.huddle === from && (huddle === null ? whiteboard.itemId !== null : agents.some((agent) => agent.sessionId === huddle && agent.huddleChat));

const names = new Intl.ListFormat('en-GB', { type: 'conjunction' });

/** The line that asks about them. */
export function leftBehindLine(list: readonly Whiteboard[]): string {
  const titles = names.format(list.map((each) => `“${each.title}”`));
  if (list.length === 1) return `The whiteboard ${titles} is only in this huddle. Where should it go?`;
  return `The whiteboards ${titles} are only in ${new Set(list.map((each) => each.huddle)).size > 1 ? 'these huddles' : 'this huddle'}. Where should they go?`;
}

/** The agent whose huddle `whiteboard` is a tab of, with `agents` the board's; undefined for one in no huddle. */
export const huddleOf = (whiteboard: Whiteboard | undefined, agents: readonly Agent[]): Agent | undefined =>
  whiteboard?.huddle == null ? undefined : agents.find((agent) => agent.sessionId === whiteboard.huddle);

/** The line that says `list`, chosen to be deleted, go with their agent, when it is asked about once more. */
export const goingTooLine = (list: readonly Whiteboard[]): string =>
  `The whiteboard${list.length === 1 ? '' : 's'} ${names.format(list.map((each) => `“${each.title}”`))} go${list.length === 1 ? 'es' : ''} too, kept for 30 days.`;

/** Those of `asked`, whiteboards the user was asked about, that are still only tabs of `chat`'s huddle: one may have moved since. */
export const stillLeftBehind = (all: Iterable<Whiteboard>, chat: string, asked: readonly Whiteboard[]): Whiteboard[] =>
  leftBehind(all, [chat]).filter(({ id }) => asked.some((each) => each.id === id));
