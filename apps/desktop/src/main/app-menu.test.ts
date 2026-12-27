import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import type { MenuBarKey, MenuBarRow, MenuBarState } from '../shared/menu-bar';
import { appMenu, menuTemplate, undoneInPage, windowMenu } from './app-menu';
import { acceleratorOf } from '../renderer/src/keys/menu-bar';
import { binding, chordsOf, type KeyId } from '../renderer/src/keys/registry';
import type { MenuBar } from './menu-bar-items';

/** Keys as a macOS window reports them: ⌘D is two actions' chord, and Bring Forward and Send Backward have none. */
const KEYS: Record<string, MenuBarKey> = {
  'make.agent': { text: 'A', enabled: true },
  'make.note': { text: 'N', enabled: true },
  'edit.duplicate': { accelerator: 'CommandOrControl+D', text: '⌘D', enabled: true },
  'window.splitBeside': { accelerator: 'CommandOrControl+D', text: '⌘D', enabled: true },
  'edit.forward': { enabled: true },
  'window.next': { accelerator: 'CommandOrControl+]', text: '⌘]', enabled: true },
  'edit.backward': { enabled: true },
  'window.previous': { accelerator: 'CommandOrControl+[', text: '⌘[', enabled: true },
  'window.closeTab': { accelerator: 'CommandOrControl+W', text: '⌘W', enabled: true },
  'move.spotlight': { accelerator: 'CommandOrControl+K', text: '⌘K', enabled: true },
  'move.master': { accelerator: 'CommandOrControl+Shift+M', text: '⇧⌘M', enabled: true },
  'move.boardMenu': { accelerator: 'CommandOrControl+\\', text: '⌘\\', enabled: true },
  'window.newTab': { accelerator: 'CommandOrControl+T', text: '⌘T', enabled: true },
  'window.reopenTab': { accelerator: 'CommandOrControl+Shift+T', text: '⇧⌘T', enabled: true },
  'window.saveDoc': { accelerator: 'CommandOrControl+S', text: '⌘S', enabled: true },
  'window.details': { accelerator: 'CommandOrControl+I', text: '⌘I', enabled: true },
  'make.askClaude': { accelerator: 'CommandOrControl+Shift+A', text: '⇧⌘A', enabled: true },
  'move.cheatSheetAnywhere': { accelerator: 'CommandOrControl+/', text: '⌘/', enabled: true },
  // Overview is main's own item, on the key list's chord.
  'window.overview': { accelerator: 'CommandOrControl+Shift+O', text: '⇧⌘O', enabled: true },
};
const AGENT: MenuBarRow[] = [
  { id: 'rename', label: 'Rename', enabled: true, shortcut: 'F2' },
  'separator',
  { id: 'effort', label: 'Effort', enabled: true, entries: [{ id: 'high', label: 'High', enabled: true, checked: true }] },
  { id: 'delete', label: 'Delete agent', enabled: false, danger: true },
];
const bar = (state: Partial<MenuBarState> = {}, run = vi.fn()): MenuBar & { run: typeof run } => ({
  state: { keys: KEYS, actions: { zoomIn: {}, minimap: { checked: true } }, agent: AGENT, project: null, ...state },
  run,
});
type Item = MenuItemConstructorOptions;
type Click = (item: unknown, window: unknown, event: { triggeredByAccelerator?: boolean }) => void;
/** The item labelled `label` anywhere in the bar's menu `menu`. */
const find = (template: Item[], menu: string, label: string): Item => {
  const all = (list: Item[]): Item[] => list.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? all(item.submenu) : [])]);
  const top = template.find((item) => item.label === menu || (menu === 'Window' && item.role === 'windowMenu') || (menu === 'Help' && item.role === 'help'))!;
  return all(top.submenu as Item[]).find((item) => item.label === label)!;
};
const mac = (b = bar(), a = actions()) => menuTemplate({ mac: true, packaged: true, name: 'agent-board' }, a, [], b);


const actions = () => ({ about: vi.fn(), settings: vi.fn(), checkForUpdates: vi.fn(), gettingStarted: vi.fn(), overview: vi.fn() });
const accelerators = (list: MenuItemConstructorOptions[]): string[] =>
  list.flatMap((item) => [...(item.accelerator === undefined ? [] : [String(item.accelerator)]), ...(Array.isArray(item.submenu) ? accelerators(item.submenu) : [])]);
const items = (a = actions()) => appMenu('agent-board', a).submenu as MenuItemConstructorOptions[];

describe('the app menu', () => {
  it('has About, Check for Updates…, Settings…, Hide, Hide Others, Show All and Quit', () => {
    const list = items();
    expect(list.map((item) => item.label ?? item.role).filter((x) => x !== undefined)).toEqual([
      'About agent-board',
      'Check for Updates…',
      'Settings…',
      'services',
      'hide',
      'hideOthers',
      'unhide',
      'quit',
    ]);
  });

  it('puts Settings… on ⌘,', () => {
    expect(items().find((item) => item.label === 'Settings…')?.accelerator).toBe('CommandOrControl+,');
  });

  it('gives no two items in the whole menu bar the same accelerator, though the window gives several keys one chord', () => {
    for (const mac of [true, false]) {
      for (const packaged of [true, false]) {
        const all = accelerators(menuTemplate({ mac, packaged, name: 'agent-board' }, actions(), [], bar()));
        expect(all.length).toBeGreaterThan(10);
        expect(new Set(all).size).toBe(all.length);
      }
    }
  });

  it('has no accelerator but main’s own and those the window gave its registry keys, and none a bare key', () => {
    const ALLOWED = ['CommandOrControl+,', 'CommandOrControl+Shift+O', 'Command+Shift+W', ...Object.values(KEYS).flatMap((key) => key.accelerator ?? [])];
    for (const mac of [true, false]) {
      for (const packaged of [true, false]) {
        for (const accelerator of accelerators(menuTemplate({ mac, packaged, name: 'agent-board' }, actions(), [], bar()))) {
          expect(accelerator).toContain('+');
          expect(ALLOWED).toContain(accelerator);
        }
      }
    }
  });

  it('has the app menu only on macOS', () => {
    const labels = (mac: boolean) => menuTemplate({ mac, packaged: true, name: 'agent-board' }, actions()).map((menu) => menu.label);
    expect(labels(true)[0]).toBe('agent-board');
    expect(labels(false)[0]).toBe('File');
  });

  it('calls each item’s action', () => {
    const a = actions();
    for (const label of ['About agent-board', 'Settings…', 'Check for Updates…']) {
      (items(a).find((item) => item.label === label)!.click as () => void)();
    }
    expect([a.about, a.settings, a.checkForUpdates].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1]);
  });
});

describe('the Window menu', () => {
  const labels = (list: MenuItemConstructorOptions[]) => list.map((item) => item.label ?? item.role ?? item.type);

  it('is Overview over the standard one, the board’s and a session window’s, while nothing is minimised', () => {
    expect(labels(windowMenu(true, vi.fn(), []).submenu as MenuItemConstructorOptions[])).toEqual([
      'Overview', 'separator', 'minimize', 'zoom', 'separator',
      'Board Menu', 'Jump to Session, Zone or Setting…', 'Needs You', 'Open the Captain', 'separator',
      'Previous Session in Group', 'Next Session in Group', 'Split Beside', 'Split Below', 'separator', 'front',
    ]);
  });

  it('opens the Overview on ⌘⇧O, the key list’s chord for it', () => {
    const a = actions();
    const windowItem = menuTemplate({ mac: true, packaged: true, name: 'agent-board' }, a).find((item) => item.role === 'windowMenu')!;
    const overview = (windowItem.submenu as MenuItemConstructorOptions[]).find((item) => item.label === 'Overview')!;
    expect(overview.accelerator).toBe('CommandOrControl+Shift+O');
    expect(overview.accelerator).toBe(acceleratorOf(chordsOf(binding('window.overview'), true)[0]!, true));
    (overview.click as () => void)();
    expect(a.overview).toHaveBeenCalledOnce();
  });

  it('lists the minimised windows under a Minimised heading, and restores the one picked', () => {
    const restore = vi.fn();
    const list = windowMenu(true, vi.fn(), [{ title: 'API', restore }, { title: 'Docs', restore: vi.fn() }]).submenu as MenuItemConstructorOptions[];
    expect(labels(list).slice(-4)).toEqual(['separator', 'Minimised', 'API', 'Docs']);
    expect(list.find((item) => item.label === 'Minimised')?.enabled).toBe(false);
    (list.find((item) => item.label === 'API')!.click as () => void)();
    expect(restore).toHaveBeenCalledOnce();
  });

  it('is in the menu bar with the minimised windows', () => {
    const template = menuTemplate({ mac: true, packaged: false, name: 'agent-board' }, actions(), [{ title: 'API', restore: vi.fn() }]);
    const windowItem = template.find((item) => item.role === 'windowMenu')!;
    expect((windowItem.submenu as MenuItemConstructorOptions[]).some((item) => item.label === 'API')).toBe(true);
  });
});

describe('the menu bar', () => {
  it('runs a registry action in the focused window, saying whether its key was pressed', () => {
    const b = bar();
    (find(mac(b), 'Edit', 'Duplicate').click as Click)(undefined, undefined, { triggeredByAccelerator: true });
    (find(mac(b), 'Project', 'Tidy the Board').click as Click)(undefined, undefined, {});
    expect(b.run.mock.calls).toEqual([[{ kind: 'key', id: 'edit.duplicate', viaKey: true }], [{ kind: 'key', id: 'edit.arrangeBoard', viaKey: false }]]);
  });

  it('gives a shared chord to the first item only, and shows it on the other as a grey line', () => {
    const template = mac();
    expect(find(template, 'Edit', 'Duplicate').accelerator).toBe('CommandOrControl+D');
    const split = find(template, 'Window', 'Split Beside');
    expect(split.accelerator).toBeUndefined();
    expect(split.sublabel).toBe('⌘D in a session window');
  });

  it('gives ⌘[ and ⌘] to the sessions alone: Bring Forward and Send Backward show no key, and still run', () => {
    const b = bar();
    const template = mac(b);
    for (const [label, id] of [['Bring Forward', 'edit.forward'], ['Send Backward', 'edit.backward']] as const) {
      const item = find(template, 'Edit', label);
      expect([item.accelerator, item.sublabel], label).toEqual([undefined, undefined]);
      (item.click as Click)(undefined, undefined, {});
      expect(b.run).toHaveBeenLastCalledWith({ kind: 'key', id, viaKey: false });
    }
    expect(find(template, 'Window', 'Next Session in Group').accelerator).toBe('CommandOrControl+]');
    expect(find(template, 'Window', 'Previous Session in Group').accelerator).toBe('CommandOrControl+[');
  });

  it('has Reopen Closed Tab after New Shell Tab on macOS, and not elsewhere, where it has no key for a click to press', () => {
    const file = (template: Item[]) => (template.find((item) => item.label === 'File')!.submenu as Item[]).map((item) => item.label);
    expect(file(mac())).toEqual(expect.arrayContaining(['New Shell Tab', 'Reopen Closed Tab']));
    expect(file(mac()).indexOf('Reopen Closed Tab')).toBe(file(mac()).indexOf('New Shell Tab') + 1);
    expect(find(mac(), 'File', 'Reopen Closed Tab')).toMatchObject({ accelerator: 'CommandOrControl+Shift+T', enabled: true });
    expect(file(menuTemplate({ mac: false, packaged: true, name: 'agent-board' }, actions(), [], bar()))).not.toContain('Reopen Closed Tab');
  });

  it('never makes a bare board key an accelerator: it shows as “Board key”', () => {
    const item = find(mac(), 'File', 'New Agent…');
    expect(item.accelerator).toBeUndefined();
    expect(item.sublabel).toBe('Board key: A');
  });

  it('greys an action that is off in the focused window', () => {
    const off = bar({ keys: { ...KEYS, 'window.details': { ...KEYS['window.details']!, enabled: false } } });
    expect(find(mac(off), 'View', 'Show Details').enabled).toBe(false);
    expect(find(mac(), 'View', 'Show Details').enabled).toBe(true);
  });

  it('puts Close Tab on ⌘W and Close Window on ⇧⌘W, never the close role', () => {
    const template = mac();
    expect(find(template, 'File', 'Close Tab').accelerator).toBe('CommandOrControl+W');
    const close = find(template, 'File', 'Close Window');
    expect(close.accelerator).toBe('Command+Shift+W');
    expect(close.role).toBeUndefined();
    const window = { close: vi.fn() };
    (close.click as (item: unknown, window: unknown) => void)(undefined, window);
    expect(window.close).toHaveBeenCalledOnce();
  });

  it('takes every accelerator of its own items from the key list: Settings, the Overview and Close Window', () => {
    const of = (id: KeyId, at = 0) => acceleratorOf(chordsOf(binding(id), true)[at]!, true)!;
    expect(items().find((item) => item.label === 'Settings…')?.accelerator).toBe(of('move.settings'));
    const template = mac();
    const windowItem = template.find((item) => item.role === 'windowMenu')!;
    expect((windowItem.submenu as MenuItemConstructorOptions[]).find((item) => item.label === 'Overview')?.accelerator).toBe(of('window.overview'));
    // macOS only, so Command rather than CommandOrControl.
    expect(find(template, 'File', 'Close Window').accelerator).toBe(of('move.closeWindow').replace('CommandOrControl', 'Command'));
    const noTabs = mac(bar({ keys: { ...KEYS, 'window.closeTab': { ...KEYS['window.closeTab']!, enabled: false } } }));
    expect(find(noTabs, 'File', 'Close Window').accelerator).toBe(of('move.closeWindow', 1).replace('CommandOrControl', 'Command'));
  });

  it('closes a window that has no tab to close on ⌘W, as Safari does', () => {
    const template = mac(bar({ keys: { ...KEYS, 'window.closeTab': { ...KEYS['window.closeTab']!, enabled: false } } }));
    expect(find(template, 'File', 'Close Tab').accelerator).toBeUndefined();
    expect(find(template, 'File', 'Close Window').accelerator).toBe('Command+W');
  });

  it('gives a shared chord to the item that can run, so ⌘D on the board is Duplicate and in a session window Split Beside', () => {
    const off = (id: string) => ({ [id]: { ...KEYS[id]!, enabled: false } });
    const board = mac(bar({ keys: { ...KEYS, ...off('window.splitBeside'), ...off('window.next'), ...off('window.previous') } }));
    expect(find(board, 'Edit', 'Duplicate').accelerator).toBe('CommandOrControl+D');
    expect(find(board, 'Window', 'Split Beside').accelerator).toBeUndefined();
    const session = mac(bar({ keys: { ...KEYS, ...off('edit.duplicate') } }));
    expect(find(session, 'Edit', 'Duplicate').accelerator).toBeUndefined();
    expect(find(session, 'Edit', 'Duplicate').sublabel).toBe('⌘D');
    expect(find(session, 'Window', 'Split Beside').accelerator).toBe('CommandOrControl+D');
    expect(find(session, 'Window', 'Next Session in Group').accelerator).toBe('CommandOrControl+]');
    expect(find(session, 'Window', 'Previous Session in Group').accelerator).toBe('CommandOrControl+[');
  });

  it('steps the board’s history from Undo and Redo, and the text’s own while the window says they are not the board’s', () => {
    const keys = (enabled: boolean) => ({
      ...KEYS,
      'edit.undo': { accelerator: 'CommandOrControl+Z', text: '⌘Z', enabled },
      'edit.redo': { accelerator: 'CommandOrControl+Shift+Z', text: '⇧⌘Z', enabled },
    });
    const first = (b: ReturnType<typeof bar>) => (mac(b).find((menu) => menu.label === 'Edit')!.submenu as Item[]).slice(0, 2);
    const board = bar({ keys: keys(true) });
    expect(first(board).map(({ label, accelerator, role }) => [label, accelerator, role])).toEqual([
      ['Undo', 'CommandOrControl+Z', undefined],
      ['Redo', 'CommandOrControl+Shift+Z', undefined],
    ]);
    for (const item of first(board)) (item.click as Click)(undefined, undefined, {});
    expect(board.run.mock.calls).toEqual([[{ kind: 'key', id: 'edit.undo', viaKey: false }], [{ kind: 'key', id: 'edit.redo', viaKey: false }]]);
    // Typing, and a window that has said nothing yet.
    for (const b of [bar({ keys: keys(false) }), bar({ keys: {} })]) expect(first(b)).toEqual([{ role: 'undo' }, { role: 'redo' }]);
  });

  it('undoes a web tab’s page’s text while the page has the keyboard, not the board', () => {
    const contents = () => ({ undo: vi.fn(), redo: vi.fn() });
    const [window, page] = [contents(), contents()];
    const key = (id: string) => ({ kind: 'key' as const, id, viaKey: true });
    expect(undoneInPage(key('edit.undo'), page, window)).toBe(true);
    expect(undoneInPage(key('edit.redo'), page, window)).toBe(true);
    expect([page.undo, page.redo].map((each) => each.mock.calls.length)).toEqual([1, 1]);
    expect(undoneInPage(key('edit.duplicate'), page, window)).toBe(false);
    for (const focused of [window, null]) expect(undoneInPage(key('edit.undo'), focused, window)).toBe(false);
    expect(window.undo).not.toHaveBeenCalled();
  });

  it('quits from File off macOS, and keeps Paste and Match Style on macOS', () => {
    const roles = (template: Item[], menu: string) => (template.find((each) => each.label === menu)!.submenu as Item[]).map((item) => item.role);
    const other = menuTemplate({ mac: false, packaged: true, name: 'agent-board' }, actions(), [], bar());
    expect(roles(other, 'File').at(-1)).toBe('quit');
    expect(roles(mac(), 'File')).not.toContain('quit');
    expect(roles(mac(), 'Edit')).toContain('pasteAndMatchStyle');
    expect(roles(other, 'Edit')).not.toContain('pasteAndMatchStyle');
  });

  it('draws the selected agent’s menu as its ⋯ has it, and sends back the row picked', () => {
    const b = bar();
    const agent = mac(b).find((menu) => menu.label === 'Agent')!.submenu as Item[];
    expect(agent.map((item) => item.label ?? item.type)).toEqual(['Rename', 'separator', 'Effort', 'Delete agent']);
    expect(agent[0]!.sublabel).toBe('Board key: F2');
    expect(agent[3]!.enabled).toBe(false);
    const high = (agent[2]!.submenu as Item[])[0]!;
    expect([high.type, high.checked]).toEqual(['checkbox', true]);
    (agent[0]!.click as Click)(undefined, undefined, {});
    expect(b.run).toHaveBeenCalledWith({ kind: 'row', section: 'agent', id: 'rename' });
  });

  it('greys Agent and Project with nothing selected, and keeps Tidy the Board', () => {
    const template = mac(bar({ agent: null }));
    expect(template.find((menu) => menu.label === 'Agent')!.submenu).toEqual([{ label: 'Select an agent on the board', enabled: false }]);
    const project = (template.find((menu) => menu.label === 'Project')!.submenu as Item[]).map((item) => item.label ?? item.type);
    expect(project).toEqual(['Select a project on the board', 'separator', 'Tidy the Board']);
  });

  it('greys a window command the focused window has nothing to run, and ticks a toggle that is on', () => {
    const b = bar();
    const template = mac(b);
    expect(find(template, 'View', 'Zoom In').enabled).toBe(true);
    expect(find(template, 'View', 'Zoom Out').enabled).toBe(false);
    expect(find(template, 'View', 'Show Minimap').checked).toBe(true);
    // Tethers are off until turned on, and the window here says nothing of them.
    expect(find(template, 'View', 'Show Tethers').enabled).toBe(false);
    expect(find(template, 'View', 'Show Marks').enabled).toBe(false);
    expect(find(template, 'Window', 'Needs You').enabled).toBe(false);
    (find(template, 'View', 'Zoom In').click as Click)(undefined, undefined, {});
    expect(b.run).toHaveBeenCalledWith({ kind: 'action', id: 'zoomIn' });
  });

  it('has an action for every item', () => {
    const check = (list: Item[]) => {
      for (const item of list) {
        if (item.type === 'separator' || item.enabled === false) continue;
        expect(item.click !== undefined || item.role !== undefined || Array.isArray(item.submenu), String(item.label)).toBe(true);
        if (Array.isArray(item.submenu)) check(item.submenu);
      }
    };
    for (const isMac of [true, false]) check(menuTemplate({ mac: isMac, packaged: false, name: 'agent-board' }, actions(), [], bar()));
  });

  it('is File, Edit, View, Agent, Project, Window and Help after the app menu', () => {
    expect(mac().map((menu) => menu.label ?? menu.role)).toEqual(['agent-board', 'File', 'Edit', 'View', 'Agent', 'Project', 'windowMenu', 'help']);
  });

  it('never has the zoom roles', () => {
    const roles = (list: Item[]): string[] => list.flatMap((item) => [...(item.role === undefined ? [] : [item.role]), ...(Array.isArray(item.submenu) ? roles(item.submenu) : [])]);
    for (const role of ['zoomIn', 'zoomOut', 'resetZoom', 'close', 'fileMenu', 'editMenu']) expect(roles(mac())).not.toContain(role);
  });
});
