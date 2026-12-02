// How a huddle shows: the clean card, the terminal view (its chat's live terminal with its helpers in a strip
// under it), or the board: its card, which a double-click opens into the huddle's own board. Settings picks the
// default; each tile can be switched, and keeps its own view, saved in the daemon's view state. Pure, so the rules are
// unit-tested.
import type { Agent } from '@agent-board/daemon/protocol';
import type { ExpandedSizes, ExpandedTiles } from './expanded';
import { huddlePr } from './huddle';
import { tileNodeId } from './tiles';

/**
 * A huddle's view: the clean card, its chat's live terminal, or the board, which rests as the card and opens into
 * the huddle's own board.
 */
export type HuddleView = 'card' | 'terminal' | 'board';

/** What Settings › Board › Huddles open as names: a view. */
export type HuddlesOpenAs = HuddleView;

const isView = (value: unknown): value is HuddleView => value === 'card' || value === 'terminal' || value === 'board';

/** The setting as saved (view state, read back untyped): the card, as any agent's tile rests, unless another view was saved. */
export function huddlesOpenAsFrom(saved: unknown): HuddlesOpenAs {
  return isView(saved) ? saved : 'card';
}

/** The tiles switched by hand, by node id, and the view each was switched to. */
export type HuddleViews = Readonly<Record<string, HuddleView>>;

/** The switched tiles as saved (view state, read back untyped): only the entries that name a view. */
export function huddleViewsFrom(saved: unknown): HuddleViews {
  if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return {};
  return Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, HuddleView] => isView(entry[1])));
}

/**
 * Whether a huddle is over: its chat ended or done, or its pull request merged. An old huddle rests as its card whatever
 * the default, so a board of them doesn't open a live terminal each.
 */
export function huddleOver(chat: Pick<Agent, 'endedAt' | 'state' | 'workFinishedAt' | 'pullRequests'>, helpers: readonly Pick<Agent, 'pullRequests'>[]): boolean {
  return chat.endedAt !== null || chat.state === 'done' || chat.workFinishedAt !== null || huddlePr([chat, ...helpers])?.state === 'merged';
}

/** The tile's view: the one it was switched to, else the default while its huddle is live, else the card. */
export const huddleViewOf = (views: HuddleViews, id: string, openAs: HuddlesOpenAs, over = false): HuddleView => views[id] ?? (over ? 'card' : openAs);

/**
 * Whether the huddle whose chat is `huddleChatId` opens as its board: what a way into a huddle from elsewhere (⌘K,
 * Needs you) asks before zooming into its board. `views` are the views the tiles show (`huddleViewsShown`, as
 * `HuddleViewsContext` gives them), which already rest an over huddle as its card; else the setting decides.
 */
export function opensAsBoard(huddleChatId: string, views: HuddleViews, openAs: HuddlesOpenAs): boolean {
  return huddleViewOf(views, tileNodeId('agent', huddleChatId), openAs) === 'board';
}

/**
 * The huddles open now that opened while their huddle was live: `held` (the last answer) kept while still open,
 * and every open one not over added. Such a tile keeps its view while it stays open, so a huddle going over (a worker
 * reporting finished, a pull request merging) doesn't swap the terminal under the user; it rests as its card once
 * closed. Returns `held` when nothing changed.
 */
export function liveWhileOpen(held: ReadonlySet<string>, open: readonly string[], over: ReadonlySet<string>): ReadonlySet<string> {
  const next = open.filter((id) => held.has(id) || !over.has(id));
  return next.length === held.size && next.every((id) => held.has(id)) ? held : new Set(next);
}

/** The tiles whose huddle is over and that rest as their card: the over ones, less those still open since they were live. */
export function restingOver(over: ReadonlySet<string>, live: ReadonlySet<string>): ReadonlySet<string> {
  return [...over].some((id) => live.has(id)) ? new Set([...over].filter((id) => !live.has(id))) : over;
}

/** The views the tiles show: the switched ones, and the card for each resting over tile not switched by hand. */
export function shownHuddleViews(views: HuddleViews, resting: ReadonlySet<string>): HuddleViews {
  const added = [...resting].filter((id) => views[id] === undefined);
  return added.length === 0 ? views : { ...views, ...Object.fromEntries(added.map((id) => [id, 'card' as const])) };
}

/** `views` with the tile `id` switched to `view`; the same object when it already was. */
export function withHuddleView(views: HuddleViews, id: string, view: HuddleView): HuddleViews {
  return views[id] === view ? views : { ...views, [id]: view };
}

/** Only the switched tiles still on the board. */
export function keepHuddleViews(views: HuddleViews, present: ReadonlySet<string>): HuddleViews {
  const ids = Object.keys(views);
  return ids.every((id) => present.has(id)) ? views : Object.fromEntries(ids.filter((id) => present.has(id)).map((id) => [id, views[id]!]));
}

/** A huddle's size as it first shows its terminal: room for an 80-column terminal and its helper strip. */
export const HUDDLE_TERMINAL_SIZE = { width: 720, height: 520 };

/**
 * The expanded tiles with every huddle in the terminal view among them: its terminal is drawn by the expanded
 * tile, which makes room for itself on the board. One its session window has is left to the window (one terminal sizes
 * it), and comes back when that closes. Returns the same array when every one is already open.
 */
export function withHuddleTerminals(expanded: ExpandedTiles, terminals: readonly string[], windowed: ReadonlySet<string>, sizes: ExpandedSizes): ExpandedTiles {
  const missing = terminals.filter((id) => !windowed.has(id) && !expanded.some((entry) => entry.id === id));
  return missing.length === 0 ? expanded : [...expanded, ...missing.map((id) => ({ id, ...(sizes[id] ?? HUDDLE_TERMINAL_SIZE) }))];
}

/**
 * Whether the tile rests in the terminal view: a huddle whose view is the terminal. Its tile expanded is how it
 * rests, not a passing look, so a collapse the board makes on its own (another tile opened from ⌘K, a zone shown, a
 * fold) leaves it open; only the user's own way back (the switch, the ⋯ row, Esc) puts it back to its card, and that
 * is a switch by hand, kept.
 */
export function restsInTerminal(huddles: readonly string[], over: ReadonlySet<string>, views: HuddleViews, openAs: HuddlesOpenAs, id: string): boolean {
  return huddles.includes(id) && huddleViewOf(views, id, openAs, over.has(id)) === 'terminal';
}

/** The huddles a change of the default from `before` to `after` takes out of the terminal view: the live ones not switched by hand. */
export function huddlesLeavingTerminal(huddles: readonly string[], over: ReadonlySet<string>, views: HuddleViews, before: HuddlesOpenAs, after: HuddlesOpenAs): string[] {
  return before === 'terminal' && after !== 'terminal' ? huddles.filter((id) => views[id] === undefined && !over.has(id)) : [];
}
