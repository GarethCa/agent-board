// Moving a whiteboard between the board and a huddle's tab, and what a huddle that goes would leave behind. No React
// here, so it is unit-tested.
import type { Agent, Whiteboard } from '@agent-board/daemon/protocol';
import type { WhiteboardsApi } from '../../../preload/api';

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
