// Where a new agent goes as it starts: a huddle of its own on the main board, a helper inside a huddle, or,
// picked solo, a plain tile. Every start is a huddle unless it is solo or a huddle takes it in. Pure, for the app's window too.

import { DEFAULT_NEW_AGENTS_ON, type NewAgentsOn } from './protocol.ts';

export { DEFAULT_NEW_AGENTS_ON, type NewAgentsOn };

/** Where a new agent goes: a huddle of its own, a helper inside the huddle whose chat is `huddle`, or a plain tile. */
export type StartPlace = { kind: 'huddle' } | { kind: 'helper'; huddle: string } | { kind: 'solo' };

/** What the start asks for, as typed. */
export interface StartAsked {
  /** A plain tile: no huddle of its own, and in none. */
  solo?: boolean;
  /** A huddle of its own on the main board, whatever its starter's huddle is set to. */
  onBoard?: boolean;
  /** It starts in a reviewer role. */
  reviewer?: boolean;
}

/**
 * The huddle an agent is in, as far as starts go: the chat of the huddle it is the chat or a helper of (`huddle`), and
 * where that huddle puts its starts; `huddle` null for an agent in no huddle.
 */
export type HuddleOf = { huddle: string; newAgentsOn: NewAgentsOn } | { huddle: null };

/**
 * The mark of a start the board makes itself (a prefab's crew, a drafter, an intake flow's agent): it keeps the place
 * its params name and skips the rule. A symbol, so no caller's params can carry it: every start that comes over the
 * socket, from the CLI, the MCP server or any other client, old or new, goes by the rule.
 */
const KEEPS_PLACE: unique symbol = Symbol('a start the board places itself');

/** A copy of `params` marked as the board's own start (`KEEPS_PLACE`); `params` is left as it was. */
export const keepingPlace = <T extends object>(params: T): T => ({ ...params, [KEEPS_PLACE]: true });

/** Whether `params` carry `KEEPS_PLACE`: set only by the board's own starts. */
export const keepsPlace = (params: unknown): boolean => typeof params === 'object' && params !== null && (params as { [KEEPS_PLACE]?: unknown })[KEEPS_PLACE] === true;

/** Why `asked` can't start, or null when it can. */
export function startAskedError(asked: StartAsked): string | null {
  return asked.solo === true && asked.onBoard === true ? 'a plain agent (solo) is a tile of its own, not a huddle on the board: give solo or on-board, not both' : null;
}

/**
 * Where a start goes (`startAskedError` first: this takes `asked` as valid). `starter` is the agent that starts it,
 * null for the user; `base` the agent whose branch it starts from, when `--base` names one.
 *
 * Solo is always a plain tile. A reviewer of a huddle's agent's branch goes inside that huddle, whoever starts it,
 * unless it is asked onto the board. Otherwise the user's start, an agent's asked onto the board, and the start of an
 * agent in no huddle or in one set to the board, is a huddle of its own; the start of a huddle's chat or helper goes
 * inside that huddle, one level deep: a helper's starts are its huddle's helpers too.
 */
export function startPlace(asked: StartAsked, starter: HuddleOf | null, base?: HuddleOf): StartPlace {
  if (asked.solo === true) return { kind: 'solo' };
  if (asked.onBoard === true) return { kind: 'huddle' };
  if (asked.reviewer === true && base !== undefined && base.huddle !== null) return { kind: 'helper', huddle: base.huddle };
  if (starter === null || starter.huddle === null || starter.newAgentsOn === 'board') return { kind: 'huddle' };
  return { kind: 'helper', huddle: starter.huddle };
}
