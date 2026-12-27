// The new tab menu as data: its short list, its side lists, what typing finds and what each key does. No React here,
// so it is unit-tested; `NewTabMenu.tsx` draws it.
import type { PackageScripts } from '@agent-board/daemon/protocol';
import { webTabUrl } from '@agent-board/daemon/web-url';
import type { PopUpView } from '../board/agent-popup';

/** Something it can open: `beside` in a pane of its own, where it `besides`. */
export interface NewTabChoice {
  key: string;
  label: string;
  detail?: string;
  besides?: boolean;
  open(beside: boolean): void;
}

/** Where a new shell starts, or the script it runs; neither for a shell where the window's shells start. */
export type NewShell = { cwd?: string; script?: string };

/** What a + has to offer. What is undefined, or empty, has no row. */
export interface NewTabOffers {
  /** `here` is where one starts, as its row says ("this worktree"); `browse` asks for a folder first. */
  shell?: { here: string; shortcut: string; open(options: NewShell, beside: boolean): void; browse(beside: boolean): void } | undefined;
  /** The folder's scripts, looked up as the menu opens, and the ones run last, latest first. */
  scripts?: { found: PackageScripts | 'looking' | 'failed'; lately: readonly string[] } | undefined;
  /** Opens a web tab at `url`, or blank with none. */
  page?: ((options: { url?: string; private?: true }, beside: boolean) => void) | undefined;
  sessions: readonly NewTabChoice[];
  pullRequests: readonly NewTabChoice[];
  /** The dev servers the window's shells run. */
  servers: readonly NewTabChoice[];
  todo?: NewTabChoice | undefined;
  views: readonly { key: PopUpView['key']; label: string; isOpen: boolean; open(): void }[];
  whiteboards?: { shortcut: string | undefined; create(): void; others: readonly { id: string; title: string; from: string | undefined; open(): void }[] } | undefined;
  /** The agents it can open beside the one shown. */
  beside: readonly { key: string; label: string; open(): void }[];
}

export type NewTabIcon = 'shell' | 'folder' | 'page' | 'private' | 'script' | 'session' | 'pull-request' | 'views' | 'whiteboard' | 'todo' | 'beside' | 'more' | { view: PopUpView['key'] };

export interface NewTabRow {
  id: string;
  label: string;
  icon?: NewTabIcon;
  detail?: string | undefined;
  hint?: string | undefined;
  shortcut?: string | undefined;
  disabled?: boolean;
  /** Whether its label is never cut short; its detail gives way instead. */
  whole?: boolean;
  /** Opens it; undefined for a row with a list. */
  open?(beside: boolean): void;
  /** Whether it can open beside. */
  besides?: boolean;
  /** The list it opens at its side. */
  list?: NewTabItem[];
}

export type NewTabItem = 'separator' | { heading: string } | NewTabRow;

const isRow = (item: NewTabItem): item is NewTabRow => item !== 'separator' && 'id' in item;
const rowsIn = (items: readonly NewTabItem[]) => items.filter(isRow);

/** The groups that have anything in them, a rule between each two. */
const ruled = (...groups: NewTabItem[][]): NewTabItem[] => groups.filter((group) => group.length > 0).flatMap((group, index) => (index === 0 ? group : ['separator' as const, ...group]));

const choiceRow = (kind: string, icon: NewTabIcon, { key, label, detail, besides, open }: NewTabChoice): NewTabRow => ({ id: `${kind}:${key}`, label, icon, detail, besides: besides === true, open });

/** Every row there is to open, by kind, for the lists and for typing to look through. */
function rowsOf({ shell, scripts, page, sessions, pullRequests, servers, todo, views, whiteboards, beside }: NewTabOffers) {
  const found = typeof scripts?.found === 'object' ? scripts.found : undefined;
  const script = (kind: string) => (name: string): NewTabRow => ({ id: `${kind}:${name}`, label: name, icon: 'script', besides: true, open: (aside) => shell?.open({ script: name }, aside) });
  return {
    found,
    newShell: shell && { id: 'shell', label: 'New shell', icon: 'shell' as const, detail: shell.here, shortcut: shell.shortcut, besides: true, open: (aside: boolean) => shell.open({}, aside) },
    folder: shell && { id: 'folder', label: 'Shell at a folder…', icon: 'folder' as const, besides: true, open: shell.browse },
    page: page && { id: 'page', label: 'Web page…', icon: 'page' as const, besides: true, open: (aside: boolean) => page({}, aside) },
    privatePage: page && { id: 'private', label: 'Private web page…', icon: 'private' as const, hint: 'Keeps no login or cookie past the tab', besides: true, open: (aside: boolean) => page({ private: true }, aside) },
    todo: todo && { ...choiceRow('more', 'todo', todo), hint: 'Its reminders for you' },
    scripts: found?.scripts.map(script('script')) ?? [],
    lately: (scripts?.lately ?? []).filter((name) => found?.scripts.includes(name)).map(script('lately')),
    sessions: sessions.map((each) => choiceRow('session', 'session', each)),
    pullRequests: pullRequests.map((each) => choiceRow('pull-request', 'pull-request', each)),
    servers: servers.map((each) => ({ ...choiceRow('server', 'page', each), whole: true })),
    views: views.map(({ key, label, isOpen, open }): NewTabRow => ({ id: `view:${key}`, label, icon: { view: key }, detail: isOpen ? 'open' : undefined, open })),
    newWhiteboard: whiteboards && { id: 'new-whiteboard', label: 'New whiteboard', icon: 'whiteboard' as const, shortcut: whiteboards.shortcut, open: whiteboards.create },
    whiteboards: (whiteboards?.others ?? []).map(({ id, title, from, open }): NewTabRow => ({ id: `whiteboard:${id}`, label: title, icon: 'whiteboard', hint: from === undefined ? undefined : `Moves here from ${from}`, open })),
    beside: beside.map(({ key, label, open }): NewTabRow => ({ id: `beside:${key}`, label, icon: 'session', open })),
  };
}

const present = (...rows: (NewTabRow | undefined)[]): NewTabRow[] => rows.filter((row) => row !== undefined);

function shortMenu(offers: NewTabOffers): NewTabItem[] {
  const rows = rowsOf(offers);
  /** A row for a list, with how many it holds; none for an empty one. */
  const listing = (id: string, label: string, icon: NewTabIcon, list: NewTabItem[], count?: number): NewTabRow | undefined =>
    list.length === 0 ? undefined : { id, label, icon, detail: count === undefined || count === 0 ? undefined : String(count), list };
  const { found } = rows;
  const scripts: NewTabRow | undefined =
    offers.scripts === undefined
      ? undefined
      : found === undefined || found.scripts.length === 0
        ? { id: 'scripts', label: 'Run a script', icon: 'script', disabled: true, detail: found !== undefined ? 'none here' : offers.scripts.found === 'looking' ? 'looking…' : 'can’t read package.json' }
        : listing(
            'scripts',
            'Run a script',
            'script',
            ruled(rows.lately.length === 0 ? [] : [{ heading: 'Run lately' }, ...rows.lately], [
              { heading: found.scripts.length === 1 ? `With ${found.runner} run` : `All ${found.scripts.length}, with ${found.runner} run` },
              ...rows.scripts,
            ]),
            found.scripts.length,
          );
  const views = ruled(rows.views, rows.newWhiteboard === undefined ? [] : [{ heading: 'Whiteboards' }, rows.newWhiteboard, ...rows.whiteboards]);
  return ruled(
    present(rows.newShell, rows.page),
    present(
      scripts,
      listing('sessions', 'Show a session', 'session', rows.sessions, rows.sessions.length),
      listing('pull-requests', 'Open a pull request', 'pull-request', rows.pullRequests, rows.pullRequests.length),
      listing('views', 'Open a view', 'views', views, rows.views.length + rows.whiteboards.length),
    ),
    present(listing('beside', 'Open beside', 'beside', rows.beside), listing('more', 'More', 'more', present(rows.folder, rows.privatePage, rows.todo))),
  );
}

/** Whether what was typed is a folder's path. */
export const isFolderPath = (query: string): boolean => /^[/~]/.test(query.trim());

/** Whether what was typed can only be an address: with a scheme, a port or a path. A bare name may be a match's. */
const saysAddress = (text: string): boolean => /^https?:\/\//i.test(text) || /^[^\s/]+(:\d|\/)/.test(text);

/** How well `text` matches: 0 where it starts with what was typed, 1 where each word typed starts one of its words, else none. */
function rank(text: string, typed: string): 0 | 1 | undefined {
  const lower = text.toLowerCase();
  if (lower.startsWith(typed)) return 0;
  const startsWord = (term: string) => {
    for (let at = lower.indexOf(term); at !== -1; at = lower.indexOf(term, at + 1)) if (at === 0 || !/[\p{L}\p{N}]/u.test(lower[at - 1]!) || !/[\p{L}\p{N}]/u.test(term[0]!)) return true;
    return false;
  };
  return typed.split(/\s+/).every(startsWord) ? 1 : undefined;
}

function matches(offers: NewTabOffers, typed: string): NewTabItem[] {
  const rows = rowsOf(offers);
  const own = rowsIn(shortMenu(offers)).filter((row) => row.disabled !== true && row.id !== 'more');
  const groups: [string, NewTabRow[]][] = [
    ['Scripts', rows.scripts],
    ['Sessions', rows.sessions],
    ['Pull requests', rows.pullRequests],
    ['Views', [...rows.views, ...present(rows.newWhiteboard), ...rows.whiteboards]],
    ['Pages', rows.servers],
    // A list's count and a shell's place say nothing of what was typed.
    ['Actions', [...own, ...present(rows.folder, rows.privatePage, rows.todo)].map((row) => ({ ...row, detail: undefined }))],
  ];
  const query = typed.toLowerCase();
  return groups.flatMap(([heading, all]) => {
    const found = all.flatMap((row) => {
      const at = rank(row.label, query) ?? (row.id.startsWith('server:') ? rank(`${row.label} ${row.detail ?? ''}`, query) : undefined);
      // A row that only opens a list is found by how it starts, so it doesn't trail after what the list holds.
      return at === undefined || (row.list !== undefined && at > 0) ? [] : [{ row, at }];
    });
    return found.length === 0 ? [] : [{ heading }, ...found.sort((a, b) => a.at - b.at).map(({ row }) => row)];
  });
}

/** What the menu lists with `query` typed: the short menu with nothing typed, else what it finds. */
export function menuItems(offers: NewTabOffers, query: string): NewTabItem[] {
  const typed = query.trim();
  if (typed === '') return shortMenu(offers);
  const { shell, page } = offers;
  if (isFolderPath(typed)) return shell === undefined ? [] : [{ id: 'typed-folder', label: 'New shell in this folder', icon: 'folder', besides: true, open: (beside) => shell.open({ cwd: typed }, beside) }];
  const url = page === undefined ? undefined : webTabUrl(typed);
  const address: NewTabItem[] =
    page === undefined || url === undefined
      ? []
      : [
          { id: 'typed-page', label: 'Open this page', icon: 'page', besides: true, open: (beside) => page({ url }, beside) },
          { id: 'typed-private', label: 'Open as a private page', icon: 'private', besides: true, open: (beside) => page({ url, private: true }, beside) },
        ];
  if (address.length > 0 && saysAddress(typed)) return address;
  const found = matches(offers, typed);
  return found.length > 0 ? found : address;
}

/** Where the menu is: what is typed, the row picked (the first with none), and the row whose list is open. */
export interface MenuState {
  query: string;
  pick?: string;
  list?: string;
}

export const OPENED: MenuState = { query: '' };

/** What a state shows; `inside` is whether the row picked is in the list at the side. `noFolder` says the path typed has no folder. */
export function shownMenu(offers: NewTabOffers, { query, pick, list }: MenuState, noFolder = false): { items: NewTabItem[]; side: NewTabRow | undefined; picked: NewTabRow | undefined; inside: boolean; none: string | undefined } {
  const missing = noFolder && isFolderPath(query);
  const items = missing ? [] : menuItems(offers, query);
  const rows = rowsIn(items).filter((row) => row.disabled !== true);
  const side = rows.find((row) => row.id === list && row.list !== undefined);
  const within = rowsIn(side?.list ?? []).find((row) => row.id === pick);
  const picked = within ?? rows.find((row) => row.id === pick) ?? side ?? rows[0];
  const typed = query.trim();
  const nothing = typed === '' ? 'Nothing to open here yet.' : `Nothing here matches “${typed}”.`;
  return { items, side, picked, inside: within !== undefined, none: missing ? 'There is no folder at this path.' : items.length === 0 ? nothing : undefined };
}

/** Opens `row`'s list with its first row picked: from what was typed too, which gives way to the short menu. */
export const intoList = (row: NewTabRow): MenuState => {
  const first = rowsIn(row.list ?? [])[0];
  return { query: '', list: row.id, ...(first !== undefined && { pick: first.id }) };
};

/** What a key does: moves the menu to a state, opens a row, or closes the menu. Undefined for one left to the field. */
export function afterKey(offers: NewTabOffers, state: MenuState, key: string, shift = false, noFolder = false): { state: MenuState } | { open: NewTabRow; beside: boolean } | 'close' | undefined {
  const { items, side, picked, inside } = shownMenu(offers, state, noFolder);
  // Spaces alone leave the short menu showing, so its lists still open.
  const typing = state.query.trim() !== '';
  switch (key) {
    case 'ArrowDown':
    case 'ArrowUp': {
      const rows = rowsIn(inside ? side!.list! : items).filter((row) => row.disabled !== true);
      if (rows.length === 0) return { state };
      const at = rows.findIndex((row) => row.id === picked?.id) + (key === 'ArrowDown' ? 1 : -1);
      return { state: { query: state.query, pick: rows[(at + rows.length) % rows.length]!.id, ...(inside && { list: side!.id }) } };
    }
    case 'ArrowRight':
      if (typing) return undefined;
      return { state: picked?.list === undefined ? state : intoList(picked) };
    case 'ArrowLeft':
      if (typing) return undefined;
      return { state: side === undefined ? state : { query: '', pick: side.id } };
    case 'Enter':
      if (picked === undefined) return { state };
      if (picked.list !== undefined) return { state: intoList(picked) };
      return shift && picked.besides !== true ? { state } : { open: picked, beside: shift };
    case 'Escape':
      if (side !== undefined) return { state: { query: state.query, pick: side.id } };
      return state.query === '' ? 'close' : { state: OPENED };
    default:
      return undefined;
  }
}

/** How near the window's edge the list at the side goes, and how far from the menu, px. */
export const EDGE = 8;
export const GAP = 4;

/**
 * How far the menu moves along from its button for a list to fit beside it, px, as Radix's `alignOffset`: 0 where one
 * fits on either side already, or never would.
 */
export function makeRoomAside(button: { left: number; right: number }, align: 'start' | 'end', windowWidth: number, { menu, side }: { menu: number; side: number }): number {
  const left = align === 'start' ? button.left : button.right - menu;
  // The nearest it can start with a list on its left, and the furthest along with one on its right.
  const afterList = EDGE + side + GAP;
  const beforeList = windowWidth - EDGE - side - GAP - menu;
  if (left >= afterList || left <= beforeList || beforeList < EDGE) return 0;
  // The way that keeps it over its button; counted back from the end it is aligned to.
  return align === 'start' ? beforeList - left : left - afterList;
}
