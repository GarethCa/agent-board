// The rules of a pop-up's one row of tabs: its view, its agents and its shells, in the order they were dragged into,
// folded into "+n ▾" when they don't fit. Pure, so each rule is tested on its own; the pop-up draws what they say.
import { digitPressed, pressed } from '../keys/registry';
import { surfaceKey } from '@agent-board/daemon/window-layout';
import { isOwnKey } from '../session/own-halves';
import { isViewKey, whiteboardOfTab } from './agent-popup';

/** What a tab in the row shows: the pop-up's overview, one of its agents, a simulator its agents drive, or a shell. */
export type RowTabKind = 'view' | 'agent' | 'simulator' | 'shell';

export interface RowTab {
  /** The tab's own key in the row, the one its kept order names. */
  key: string;
  kind: RowTabKind;
}

const KIND_ORDER: Record<RowTabKind, number> = { view: 0, agent: 1, simulator: 2, shell: 3 };

/**
 * What the row's tabs drag as, out of it: its shells as the body showing says (`dragOf`), its agents and simulators as
 * `otherDragOf` does. A tab with neither, a view's, just moves along the row.
 */
export const rowDragOf =
  <Drag>(shellKeys: readonly string[], dragOf: ((key: string) => Drag | undefined) | undefined, otherDragOf: (key: string) => Drag | undefined) =>
  (key: string): Drag | undefined =>
    shellKeys.includes(key) ? dragOf?.(key) : otherDragOf(key);

/**
 * Where a drop at `index` among the row's tabs showing (as its strip counts them, the dragged tab still in place) lands
 * among its shells, which come last in `order` (the whole row, folded tabs included): the place in the whole row of the
 * tab showing there, or after the last showing, less the tabs before the shells, held to the shells. Dropped among the
 * agents and views, it goes before the first shell.
 */
export function rowShellIndex(order: readonly string[], showing: readonly string[], shellCount: number, index: number): number {
  const at = showing[index];
  const last = showing.at(-1);
  const place = at !== undefined ? order.indexOf(at) : last !== undefined ? order.indexOf(last) + 1 : order.length;
  return Math.max(0, Math.min(place - (order.length - shellCount), shellCount));
}

/** What a simulator tab's key starts with, before its device's udid (`surfaceKey`). */
export const SIMULATOR_KEY = 'simulator:';

/**
 * Where a tab dropped on a pop-up's row lands in its body: in the pane the agent's own (`own`) is in. `rowKeys` are the
 * pane tabs the row carries, and `index` the place among them, a tab dragged along the row still in place, less the
 * simulators, which the row shows apart from the shells. It goes before the pane tab there, or after the last one.
 * Split so that the row carries no pane tab, it lands at the pane's end.
 */
export function rowDropPlacement(
  panes: readonly { id: string; surfaces: readonly { key: string }[] }[],
  rowKeys: readonly string[],
  index: number,
  own: string,
): { pane: string; index?: number } {
  const pane = panes.find((each) => each.surfaces.some((surface) => surface.key === own)) ?? panes[0];
  if (pane === undefined) return { pane: '' };
  if (panes.length > 1 && rowKeys.length === 0) return { pane: pane.id };
  const at = rowKeys.filter((key) => !key.startsWith(SIMULATOR_KEY))[index];
  const found = at === undefined ? -1 : pane.surfaces.findIndex((surface) => surface.key === at);
  return { pane: pane.id, index: found === -1 ? pane.surfaces.length : found };
}

/** Where a tab goes by its kind; a huddle's whiteboard is a view, but goes after its agents. */
const rankOf = (tab: RowTab): number => (whiteboardOfTab(tab.key) === undefined ? KIND_ORDER[tab.kind] : KIND_ORDER.agent + 0.5);

/** The row with nothing dragged: the views, then the agents, then a huddle's whiteboards, then its simulators, then the shells, each as listed. */
const plainOrder = <T extends RowTab>(tabs: readonly T[]): T[] => [...tabs].sort((a, b) => rankOf(a) - rankOf(b));

/** Puts `from[index]` into `into` after the nearest one before it in `from` that is there, else first. */
function insertInOrder<T>(into: T[], from: readonly T[], index: number): void {
  const before = from.slice(0, index).findLast((each) => into.includes(each));
  into.splice(before === undefined ? 0 : into.indexOf(before) + 1, 0, from[index]!);
}

/**
 * The row as it shows: in the order its tabs were dragged into (`kept`, by key), else the view, then the agents, then
 * the simulators, then the shells. A kept key whose tab has gone is passed over; a tab the kept order doesn't name goes after the tab before
 * it in the plain order, or first when none of those is kept.
 */
export function rowOrder<T extends RowTab>(tabs: readonly T[], kept: readonly string[] | undefined): T[] {
  const plain = plainOrder(tabs);
  if (kept === undefined) return plain;
  const byKey = new Map(plain.map((tab) => [tab.key, tab]));
  const row = kept.flatMap((key) => {
    const tab = byKey.get(key);
    return tab === undefined ? [] : [tab];
  });
  plain.forEach((tab, index) => {
    if (row.includes(tab)) return;
    insertInOrder(row, plain, index);
  });
  return row;
}

/**
 * The row's keys after a drag let `key` go at `index`: the slot before the tab then at that index (the row's length
 * for its end), as the strip counts it with the dragged tab still in place.
 */
export function movedTab(order: readonly string[], key: string, index: number): string[] {
  const from = order.indexOf(key);
  if (from === -1) return [...order];
  const rest = order.filter((each) => each !== key);
  rest.splice(index > from ? index - 1 : index, 0, key);
  return rest;
}

/** The row's keys with `key` let go at `index`, as `movedTab`, or put in there: a view dragged back out of a side. */
export const placedTab = (order: readonly string[], key: string, index: number): string[] => (order.includes(key) ? movedTab(order, key, index) : order.toSpliced(index, 0, key));

/** A tab measured for the fold: its key and its width on the row. */
export interface MeasuredTab {
  key: string;
  width: number;
}

/**
 * Which tabs show and which fold into "+n ▾", when they don't all fit in `room`: the last first, right to left, until
 * what is left and the "+n" (`more` wide) fit. The tabs that ask (`asks`, the amber ones) fold only once every other has,
 * and the tab that is on (`on`) never does: it shows even if it alone overflows. A row that can't fold would grow wider
 * than its pop-up. `asking` says whether a folded tab asks, for "+n" to show it. Both lists are in the row's order.
 */
export function foldRow(
  tabs: readonly MeasuredTab[],
  { room, more, on, asks }: { room: number; more: number; on: string; asks: ReadonlySet<string> },
): { shown: string[]; folded: string[]; asking: boolean } {
  const width = (list: readonly MeasuredTab[]) => list.reduce((sum, tab) => sum + tab.width, 0);
  const folded = new Set<string>();
  const shownTabs = () => tabs.filter((tab) => !folded.has(tab.key));
  const fits = () => width(shownTabs()) + more <= room;
  if (width(tabs) > room) {
    const rightToLeft = [...tabs].reverse().filter((tab) => tab.key !== on);
    // The plain tabs first, then the ones that ask.
    for (const tab of [...rightToLeft.filter((each) => !asks.has(each.key)), ...rightToLeft.filter((each) => asks.has(each.key))]) {
      if (fits()) break;
      folded.add(tab.key);
    }
  }
  return { shown: shownTabs().map((tab) => tab.key), folded: tabs.filter((tab) => folded.has(tab.key)).map((tab) => tab.key), asking: [...folded].some((key) => asks.has(key)) };
}

/**
 * The tab `step` places on from `on` (⌃Tab one on, ⌃⇧Tab one back), round from the end to the start, passing over the
 * tabs in `skip` (a helper shown in a window of its own); `on` itself when every other tab is skipped.
 */
export function steppedTab(order: readonly string[], on: string, step: 1 | -1, skip: ReadonlySet<string> = new Set()): string | undefined {
  const stops = order.filter((key) => key === on || !skip.has(key));
  if (stops.length === 0) return undefined;
  const at = stops.indexOf(on);
  return stops[(at + step + stops.length) % stops.length];
}

/** What a key press asks of the row: a step along it, back to the tab before, or the tab at a place in it. */
export type RowKey = { kind: 'step'; step: 1 | -1 } | { kind: 'back' } | { kind: 'tab'; digit: number };

type RowKeyPress = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'key' | 'code'>;

/** The row's keys: ⌃Tab on, ⌃⇧Tab back, ⌘[ to the tab you came from, ⌘1–⌘9 a place (`tabAtDigit`); undefined for any other. */
export function popUpRowKey(event: RowKeyPress, options: { isMac?: boolean; extended?: boolean } = {}): RowKey | undefined {
  if (pressed('window.nextTab', event, options)) return { kind: 'step', step: 1 };
  if (pressed('window.previousTab', event, options)) return { kind: 'step', step: -1 };
  if (pressed('window.backTab', event, options)) return { kind: 'back' };
  const digit = digitPressed('window', event, options);
  return digit === undefined ? undefined : { kind: 'tab', digit };
}

/** Each owner's kept order, by owner key (`huddle:<chat's session id>`), as the view state holds them. */
export type KeptOrders = Readonly<Record<string, readonly string[]>>;

/** The kept orders in a saved value, passing over anything that is not a list of keys. */
export function keptOrders(saved: unknown): KeptOrders {
  if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return {};
  return Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, string[]] => Array.isArray(entry[1]) && entry[1].every((key) => typeof key === 'string')));
}

/** The most owners whose orders are kept; past it, the one dragged longest ago is let go. */
const KEPT_OWNERS = 50;

/** The kept orders with `owner`'s new one, as the latest: the owners dragged longest ago are let go past `most`. */
export function withKeptOrder(orders: KeptOrders, owner: string, order: readonly string[], most = KEPT_OWNERS): KeptOrders {
  const entries = [...Object.entries(orders).filter(([key]) => key !== owner), [owner, order] as const];
  return Object.fromEntries(entries.slice(Math.max(0, entries.length - most)));
}

/**
 * A row's new kept order (`next`), with each of `keys` it has no tab for kept where the order before (`before`) had it:
 * after the nearest tab before it there that is still in the row, else first. A huddle's pop-up and its tile expanded
 * in place keep one order, and only the pop-up has a Board, so a drag in the tile leaves the Board where it was.
 */
export function keptBeside(before: readonly string[] | undefined, next: readonly string[], keys: readonly string[]): string[] {
  const order = [...next];
  if (before === undefined) return order;
  before.forEach((key, index) => {
    if (!keys.includes(key) || order.includes(key)) return;
    insertInOrder(order, before, index);
  });
  return order;
}

/**
 * The views open after a click on `key`'s row in the sidebar: its tab opens at the end of the views open, or, open
 * already, is gone to, never opened twice.
 */
export function openedView(open: readonly string[], key: string): string[] {
  return open.includes(key) ? [...open] : [...open, key];
}

/** The views open after `key`'s × closes its tab. */
export const closedView = (open: readonly string[], key: string): string[] => open.filter((each) => each !== key);

/**
 * The tab on once the tab `key` closes: unchanged unless it was the one on; then the one it came from, while that is still
 * in the row, else the agent tab on last (`under`, the one shown under the views), so its terminal comes back as it was.
 */
export function afterClose(key: string, { active, from, order, under }: { active: string; from: string | undefined; order: readonly string[]; under: string }): string {
  if (key !== active) return active;
  return from !== undefined && from !== key && order.includes(from) ? from : under;
}

/**
 * What the row does with `id`, the tab the last side left was showing: shows it, or, with a view on, has an agent under
 * that view until it goes, and a view only in the row. A tab dropped under the view that is on takes its place (`uncovers`).
 */
export function lastSideLeft(id: string, { view, keys, uncovers = false }: { view: string | undefined; keys: boolean; uncovers?: boolean }): { keys: boolean } | { under: string } | undefined {
  if (view === undefined || uncovers) return { keys };
  return isViewKey(id) ? undefined : { under: id };
}

/**
 * What a view that is on leaves as it goes, once `id` has the screen under it in place of `shown` (the last side left):
 * that agent, also where the view was opened from `shown`. The view stays on.
 */
export const leftUnder = (id: string, { from, shown }: { from: string | undefined; shown: string }): { under: string; from: string | undefined } => ({
  under: id,
  from: from === shown ? id : from,
});

/** How a view's row reads in the sidebar: `on` while its tab is on, `open` (the small dot) while it is a tab not on, else `closed`. */
export function viewRow(key: string, open: readonly string[], on: string): 'on' | 'open' | 'closed' {
  return key === on ? 'on' : open.includes(key) ? 'open' : 'closed';
}

/**
 * One agent's row: none while its own tab is its only one, the header naming it; once a view or a shell opens a second,
 * the row shows, and its own tab is named for the view it shows ("Chat" or "Terminal"), as the header already names the
 * agent. Once another agent has a tab beside it (a huddle's helper), its own is drawn as an agent too, named.
 */
export function soloRow(tabs: readonly RowTab[], view: 'chat' | 'terminal' = 'terminal'): { shows: boolean; ownLabel: 'Chat' | 'Terminal' | undefined } {
  const shows = tabs.length > 1;
  const alone = tabs.filter((tab) => tab.kind === 'agent').length <= 1;
  return { shows, ownLabel: shows && alone ? (view === 'chat' ? 'Chat' : 'Terminal') : undefined };
}

/** Where a shell's tab key starts, as against a gate's, a pull request's or a page's. */
const SHELL_KEY = surfaceKey({ kind: 'shell', shellId: '' });

/**
 * The one of a lone agent's pane tabs its row names "Shell": its only shell, when it has just one. A gate, a pull
 * request or a page keeps its own name, and so do two shells, which only their names tell apart.
 */
export function loneShell(keys: readonly string[]): string | undefined {
  const shells = keys.filter((key) => key.startsWith(SHELL_KEY));
  return shells.length === 1 ? shells[0] : undefined;
}

/**
 * Whether a pop-up's row stands in for its panes' own strips, given the kinds of surface in each: with one pane, and
 * with a lone simulator split beside the chat, whose one tab needs no strip over the phone.
 */
export function rowCarriesPanes(panes: readonly (readonly string[])[]): boolean {
  return panes.length === 1 || (panes.length === 2 && panes.some((kinds) => kinds.length === 1 && kinds[0] === 'simulator'));
}

/**
 * The pane tabs a pop-up's row carries beside its agents, given each pane's strip and whether the row stands in for them
 * (`rowCarriesPanes`): all of them, in their strips' order (as their tabs were dragged); else
 * none, as each pane then has a strip of its own and a tab in both would show twice.
 */
export function rowPaneTabs<T>(strips: readonly (readonly T[])[], carried: boolean): readonly T[] {
  return carried ? strips.flat() : [];
}

/** What the header's switch has buttons for: the agent's own tab (Chat or Terminal, its view), its review page and its pull request. */
export type SwitchPart = 'own' | 'review' | 'pr';

/**
 * Which of the header switch's buttons is pressed: with one pane, its tab's (`partOf`), or the agent's own view under any
 * other tab. Split (`showing`, what each pane shows, the one last used first), the row's tab on (`active`) can't tell, so
 * it is the button of the pane last used; else the agent's own view where a pane shows it, or another agent's (`beside`); else the review page or pull request, if only one shows. None is pressed otherwise, as it would name
 * something not on screen.
 */
export function switchPressed({ active, showing, beside, partOf }: { active: string; showing: readonly string[] | undefined; beside: boolean; partOf(key: string): 'review' | 'pr' | undefined }): SwitchPart | undefined {
  if (showing === undefined) return partOf(active) ?? 'own';
  const [last, ...others] = showing.map((key) => (isOwnKey(key) ? 'own' : partOf(key)));
  if (last !== undefined) return last;
  if (beside || others.includes('own')) return 'own';
  const parts = new Set(others.filter((part) => part !== undefined));
  return parts.size === 1 ? [...parts][0] : undefined;
}

/**
 * The tabs ⌘1–9 count with the keyboard in a pop-up's body: where the row stands in for the panes' strips, all of them as
 * it shows them, the agent's own (`own`) first and then the simulators; else those of the pane with the keyboard, `focused`.
 */
export function rowDigitTabs<T extends { key: string; kind: string }>(panes: readonly { surfaces: readonly T[] }[], focused: { surfaces: readonly T[] }, own: string): readonly T[] {
  if (!rowCarriesPanes(panes.map((pane) => pane.surfaces.map((surface) => surface.kind)))) return focused.surfaces;
  const all = panes.flatMap((pane) => pane.surfaces);
  const place = ({ key, kind }: T) => (key === own ? 0 : kind === 'simulator' ? 1 : 2);
  return all.toSorted((a, b) => place(a) - place(b));
}

/**
 * Whether a view's tab row is drawn in its body, over the terminal's column and beside the shelves, which then run the
 * body's full height: not while it is split with another agent (the row has both agents' tabs, over both panes), nor over
 * a body that stands in for one.
 */
export const rowBesideShelves = (split: boolean, standIn: boolean): boolean => !split && !standIn;
