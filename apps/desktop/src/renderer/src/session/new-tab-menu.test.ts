import { describe, expect, it, vi } from 'vitest';
import { afterKey, makeRoomAside, menuItems, OPENED, shownMenu, type MenuState, type NewTabItem, type NewTabOffers, type NewTabRow } from './new-tab-menu';

const choice = (label: string) => ({ key: label, label, open: vi.fn(), besides: true });
const SCRIPTS = ['dev', 'build', 'db:reset', 'storybook', 'release:notes'];

/** An agent's pane in a huddle, with something of everything to offer. */
function offers(over: Partial<NewTabOffers> = {}): NewTabOffers {
  return {
    shell: { here: 'this worktree', shortcut: '⌘T', open: vi.fn(), browse: vi.fn() },
    scripts: { found: { runner: 'pnpm', scripts: SCRIPTS }, lately: ['build', 'gone'] },
    page: vi.fn(),
    sessions: [choice('Refund flow'), choice('Checkout copy')],
    pullRequests: [choice('#209 Reject expired codes')],
    servers: [{ ...choice('localhost:3000'), detail: 'Returns server' }],
    todo: { key: 'todo', label: 'To-do list', open: vi.fn(), besides: true },
    views: [
      { key: 'board', label: 'Board', isOpen: true, open: vi.fn() },
      { key: 'review', label: 'Review · round 2', isOpen: false, open: vi.fn() },
    ],
    whiteboards: { shortcut: '⌥⌘W', create: vi.fn(), others: [{ id: 'w1', title: 'Basket sketch', from: 'Refund flow', open: vi.fn() }] },
    beside: [{ key: 'a2', label: 'Reviewer', open: vi.fn() }],
    ...over,
  };
}

/** A list as it reads: a heading in brackets, a rule as dashes, a row with its detail. */
const read = (items: readonly NewTabItem[]) =>
  items.map((item) => (item === 'separator' ? '---' : 'heading' in item ? `[${item.heading}]` : `${item.label}${item.detail === undefined ? '' : ` (${item.detail})`}`));
const rowOf = (items: readonly NewTabItem[], label: string): NewTabRow => {
  const row = items.find((item): item is NewTabRow => item !== 'separator' && 'label' in item && item.label === label);
  if (row === undefined) throw new Error(`no row ${label}`);
  return row;
};
const listOf = (offered: NewTabOffers, label: string) => rowOf(menuItems(offered, ''), label).list ?? [];
const typed = (query: string, over?: Partial<NewTabOffers>) => read(menuItems(offers(over), query));

describe('the short menu', () => {
  it('lists the kinds of tab, with how many of each', () => {
    expect(typed('')).toEqual([
      'New shell (this worktree)',
      'Web page…',
      '---',
      'Run a script (5)',
      'Show a session (2)',
      'Open a pull request (1)',
      'Open a view (3)',
      '---',
      'Open beside',
      'More',
    ]);
  });

  it('leaves out what there is none of, and what a window with no shells can’t open', () => {
    const none = offers({ shell: undefined, scripts: undefined, sessions: [], pullRequests: [], views: [], whiteboards: undefined, beside: [], todo: undefined });
    expect(read(menuItems(none, ''))).toEqual(['Web page…', '---', 'More']);
    expect(read(listOf(none, 'More'))).toEqual(['Private web page…']);
  });

  it('keeps Run a script, greyed, saying why there are none', () => {
    const scripts = (found: NonNullable<NewTabOffers['scripts']>['found']) => rowOf(menuItems(offers({ scripts: { found, lately: [] } }), ''), 'Run a script');
    expect(scripts({ runner: 'npm', scripts: [] })).toMatchObject({ detail: 'none here', disabled: true });
    expect(scripts('looking')).toMatchObject({ detail: 'looking…', disabled: true });
    expect(scripts('failed')).toMatchObject({ detail: 'can’t read package.json', disabled: true });
  });
});

describe('the side lists', () => {
  it('puts the scripts run last first, then all of them, leaving out one no longer there', () => {
    expect(read(listOf(offers(), 'Run a script'))).toEqual(['[Run lately]', 'build', '---', '[All 5, with pnpm run]', ...SCRIPTS]);
  });

  it('says which views are open, and where a whiteboard would move from', () => {
    const views = listOf(offers(), 'Open a view');
    expect(read(views)).toEqual(['Board (open)', 'Review · round 2', '---', '[Whiteboards]', 'New whiteboard', 'Basket sketch']);
    expect(rowOf(views, 'Basket sketch').hint).toBe('Moves here from Refund flow');
  });

  it('keeps the rest under More', () => {
    expect(read(listOf(offers(), 'More'))).toEqual(['Shell at a folder…', 'Private web page…', 'To-do list']);
  });
});

describe('typing', () => {
  it('finds what starts a word, in groups, with labels it starts first', () => {
    expect(typed('re')).toEqual([
      '[Scripts]',
      'release:notes',
      'db:reset',
      '[Sessions]',
      'Refund flow',
      '[Pull requests]',
      '#209 Reject expired codes',
      '[Views]',
      'Review · round 2',
      '[Pages]',
      'localhost:3000 (Returns server)',
    ]);
  });

  it('never cuts a dev server’s address short, as its port tells two apart', () => {
    expect(rowOf(menuItems(offers(), 'returns'), 'localhost:3000').whole).toBe(true);
    expect(rowOf(menuItems(offers(), 'refund flow'), 'Refund flow').whole).toBeUndefined();
  });

  it('finds the menu’s own rows last, those under More too', () => {
    expect(typed('priv')).toEqual(['[Actions]', 'Private web page…']);
  });

  it('finds a row that only opens a list by how it starts', () => {
    expect(typed('run')).toEqual(['[Actions]', 'Run a script']);
    expect(typed('script')).toEqual([]);
  });

  it('needs every word typed', () => {
    expect(typed('refund flow')).toEqual(['[Sessions]', 'Refund flow']);
    expect(typed('refund copy')).toEqual([]);
  });

  it('offers a web address as a page, private or not', () => {
    const page = vi.fn();
    const rows = menuItems(offers({ page }), 'localhost:3000/basket');
    expect(read(rows)).toEqual(['Open this page', 'Open as a private page']);
    rowOf(rows, 'Open this page').open?.(false);
    rowOf(rows, 'Open as a private page').open?.(true);
    expect(page.mock.calls).toEqual([
      [{ url: 'http://localhost:3000/basket' }, false],
      [{ url: 'http://localhost:3000/basket', private: true }, true],
    ]);
    expect(typed('example.com')).toEqual(['Open this page', 'Open as a private page']);
    expect(typed('db:reset')).toEqual(['[Scripts]', 'db:reset']);
  });

  it('offers a folder as a shell there, where shells are', () => {
    const shell = { here: '', shortcut: '', open: vi.fn(), browse: vi.fn() };
    const rows = menuItems(offers({ shell }), ' ~/code/shopfront ');
    expect(read(rows)).toEqual(['New shell in this folder']);
    rowOf(rows, 'New shell in this folder').open?.(false);
    expect(shell.open).toHaveBeenCalledWith({ cwd: '~/code/shopfront' }, false);
    expect(typed('/code', { shell: undefined })).toEqual([]);
  });

  it('says when nothing matches, or no folder is there', () => {
    expect(shownMenu(offers(), { query: 'invoices' }).none).toBe('Nothing here matches “invoices”.');
    expect(shownMenu(offers(), { query: '~/nope' }, true)).toMatchObject({ items: [], none: 'There is no folder at this path.' });
  });

  it('has plain words for a menu with nothing to offer, and nothing typed', () => {
    const none = offers({ shell: undefined, scripts: undefined, page: undefined, sessions: [], pullRequests: [], servers: [], todo: undefined, views: [], whiteboards: undefined, beside: [] });
    expect(shownMenu(none, OPENED)).toMatchObject({ items: [], none: 'Nothing to open here yet.' });
    expect(shownMenu(none, { query: '  ' }).none).toBe('Nothing to open here yet.');
  });
});

describe('the keys', () => {
  /** Where the menu is after the keys, from a state. */
  const press = (keys: string[], from: MenuState = OPENED, offered = offers()) =>
    keys.reduce((state, key) => {
      const did = afterKey(offered, state, key);
      if (typeof did !== 'object' || !('state' in did)) throw new Error(`${key} did not move`);
      return did.state;
    }, from);
  const picked = (state: MenuState, offered = offers()) => shownMenu(offered, state).picked?.label;

  it('picks New shell as it opens, and the first match as one types', () => {
    expect(picked(OPENED)).toBe('New shell');
    expect(picked({ query: 're' })).toBe('release:notes');
  });

  it('moves up and down, round the ends and past a greyed row', () => {
    expect(picked(press(['ArrowUp']))).toBe('More');
    expect(picked(press(['ArrowUp', 'ArrowDown']))).toBe('New shell');
    const bare = offers({ scripts: { found: { runner: 'npm', scripts: [] }, lately: [] } });
    expect(picked(press(['ArrowDown', 'ArrowDown'], OPENED, bare), bare)).toBe('Show a session');
  });

  it('goes into a list with → or ↵, and back to its row with ←', () => {
    const row = press(['ArrowDown', 'ArrowDown']);
    for (const key of ['ArrowRight', 'Enter']) {
      const inside = press([key], row);
      expect(shownMenu(offers(), inside)).toMatchObject({ side: { label: 'Run a script' }, picked: { id: 'lately:build' } });
      expect(press(['ArrowLeft'], inside)).toEqual(row);
    }
  });

  it('leaves ← and → to the caret once something is typed', () => {
    expect(afterKey(offers(), { query: 're' }, 'ArrowRight')).toBeUndefined();
    expect(afterKey(offers(), { query: 're' }, 'ArrowLeft')).toBeUndefined();
  });

  it('still opens lists with → and leaves them with ← when only spaces are typed', () => {
    const row = press(['ArrowDown', 'ArrowDown'], { query: ' ' });
    const inside = press(['ArrowRight'], row);
    expect(shownMenu(offers(), inside)).toMatchObject({ side: { label: 'Run a script' }, inside: true });
    expect(shownMenu(offers(), press(['ArrowLeft'], inside))).toMatchObject({ picked: { label: 'Run a script' }, inside: false });
  });

  it('opens what is picked, beside with ⇧ where it can', () => {
    expect(afterKey(offers(), OPENED, 'Enter', true)).toMatchObject({ open: { label: 'New shell' }, beside: true });
    const board = press(['ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowRight']);
    expect(afterKey(offers(), board, 'Enter')).toMatchObject({ open: { label: 'Board' }, beside: false });
    expect(afterKey(offers(), board, 'Enter', true)).toEqual({ state: board });
  });

  it('shows the list of a matched row in the short menu', () => {
    expect(shownMenu(offers(), press(['Enter'], { query: 'run' }))).toMatchObject({ side: { label: 'Run a script' }, picked: { id: 'lately:build' } });
  });

  it('goes back one step with Esc: out of the list, then the typing, then the menu', () => {
    const inside = press(['ArrowDown', 'ArrowDown', 'ArrowRight']);
    expect(picked(press(['Escape'], inside))).toBe('Run a script');
    expect(press(['Escape'], { query: 're' })).toEqual(OPENED);
    expect(afterKey(offers(), OPENED, 'Escape')).toBe('close');
  });
});

describe('makeRoomAside', () => {
  const sizes = { menu: 264, side: 244 };
  const move = (align: 'start' | 'end', left: number, width: number) => makeRoomAside({ left, right: left + 24 }, align, width, sizes);

  it('leaves the menu at its button where a list fits on either side', () => {
    expect(move('start', 100, 1200)).toBe(0);
    expect(move('start', 900, 1200)).toBe(0);
    expect(move('end', 600, 640)).toBe(0);
  });

  it('moves the menu along just far enough for a list, still over its button', () => {
    // From 200 to 120, so the list ends 8 short of the window's edge: 120 + 264 + 4 + 244 = 632.
    expect(move('start', 200, 640)).toBe(-80);
    // From 160 to 256, so the list starts 8 in: 256 - 4 - 244 = 8.
    expect(move('end', 400, 640)).toBe(-96);
  });

  it('stays put in a window too narrow for both', () => {
    expect(move('start', 200, 520)).toBe(0);
  });
});

it('gives every row under Open beside an icon, as the other lists have', () => {
  expect(listOf(offers(), 'Open beside')).toMatchObject([{ label: 'Reviewer', icon: 'session' }]);
});
