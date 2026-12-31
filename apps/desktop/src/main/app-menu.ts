import type { MenuItemConstructorOptions } from 'electron';
import { menuBarItems, NO_MENU_BAR, selectionMenu, type MenuBar } from './menu-bar-items';
import type { MenuBarCommand, MenuBarState } from '../shared/menu-bar';
import { viewMenu } from './view-menu';
import { acceleratorOf } from '../renderer/src/keys/menu-bar';
import { binding, chordsOf, type KeyId } from '../renderer/src/keys/registry';

type MenuBarKeys = ReturnType<typeof menuBarItems>;

/** Where Check for Updates… goes until the app has an updater of its own. */
export const RELEASES_URL = 'https://github.com/GarethCa/agent-board/releases';

/** The accelerator of the key list's chord `at` for one of the app menu's own items, as macOS presses it. */
const appMenuAccelerator = (id: KeyId, at = 0) => acceleratorOf(chordsOf(binding(id), true)[at]!, true)!;

/** Window › Overview's shortcut, from any window: ⌘⇧O, or Ctrl+Shift+O. */
const OVERVIEW_ACCELERATOR = appMenuAccelerator('window.overview');
/** Settings…: ⌘, or Ctrl+,. */
const SETTINGS_ACCELERATOR = appMenuAccelerator('move.settings');
/**
 * File › Close Window, macOS only (so Command, not CommandOrControl, which off macOS is Ctrl+Shift+W, a session window's
 * Close Tab): ⌘⇧W, off ⌘W, which Close Tab owns (as in Safari).
 */
const CLOSE_WINDOW_ACCELERATOR = appMenuAccelerator('move.closeWindow').replace('CommandOrControl', 'Command');
/** With no tab to close (the board, Settings, the Overview), ⌘W closes the window, as in Safari. */
const CLOSE_WINDOW_ACCELERATOR_NO_TABS = appMenuAccelerator('move.closeWindow', 1).replace('CommandOrControl', 'Command');

/** The accelerators main's own items hold, which no registry action may take. */
const MAIN_ACCELERATORS = [SETTINGS_ACCELERATOR, OVERVIEW_ACCELERATOR, CLOSE_WINDOW_ACCELERATOR];

/** What the app menu's own items do. */
export interface AppMenuActions {
  about(): void;
  settings(): void;
  checkForUpdates(): void;
}

/** The macOS app menu: About, Settings… (⌘,), Check for Updates…, then the standard Services, Hide and Quit. */
export function appMenu(name: string, actions: AppMenuActions): MenuItemConstructorOptions {
  return {
    label: name,
    submenu: [
      { label: `About ${name}`, click: actions.about },
      { label: 'Check for Updates…', click: actions.checkForUpdates },
      { type: 'separator' },
      { label: 'Settings…', accelerator: SETTINGS_ACCELERATOR, click: actions.settings },
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' },
    ],
  };
}

/** A window minimised to the board's dock, as the Window menu lists it: picking it restores it. */
export interface MinimisedItem {
  title: string;
  restore(): void;
}

/** File: what makes something on the board, then a session window's tabs, then closing. */
function fileMenu(mac: boolean, keys: MenuBarKeys): MenuItemConstructorOptions {
  const closeTab = keys.key('Close Tab', 'window.closeTab');
  return {
    label: 'File',
    submenu: [
      keys.key('New Agent…', 'make.agent'),
      keys.key('New Shell', 'make.shell'),
      keys.key('New Zone', 'make.zone'),
      keys.key('New Sticky Note', 'make.note'),
      keys.key('New Text', 'make.text'),
      keys.key('New Shape', 'make.shape'),
      keys.key('Find a Shape…', 'make.insert'),
      { type: 'separator' },
      keys.key('New Shell Tab', 'window.newTab'),
      // Its click presses its key, and it has none off macOS: a tab's own menu has it there.
      ...(mac ? [keys.key('Reopen Closed Tab', 'window.reopenTab')] : []),
      keys.key('Save Document', 'window.saveDoc'),
      { type: 'separator' },
      closeTab,
      // Not the close role, whose own ⌘W (Ctrl+W off macOS, a terminal's delete-word) it would bring back.
      { label: 'Close Window', ...(mac ? { accelerator: closeTab.accelerator === undefined ? CLOSE_WINDOW_ACCELERATOR_NO_TABS : CLOSE_WINDOW_ACCELERATOR } : {}), click: (_item, window) => window?.close() },
      ...(mac ? [] : [{ type: 'separator' as const }, { role: 'quit' as const }]),
    ],
  };
}

/**
 * Edit: the roles, so copy and paste work in every field, with the board's own actions beside them. Duplicate
 * owns ⌘D; Window's split item, which has it too, shows it as a grey line. Undo and Redo step the board's history while
 * the focused window says they do (`keyAvailable`), and are the roles, the text's own, while the user types or no board is shown.
 */
function editMenu(keys: MenuBarKeys, mac: boolean, state: MenuBarState): MenuItemConstructorOptions {
  const history = (label: string, id: KeyId, role: 'undo' | 'redo') => (state.keys[id]?.enabled === true ? keys.key(label, id) : { role });
  return {
    label: 'Edit',
    submenu: [
      history('Undo', 'edit.undo', 'undo'),
      history('Redo', 'edit.redo', 'redo'),
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      ...(mac ? [{ role: 'pasteAndMatchStyle' as const }] : []),
      keys.key('Duplicate', 'edit.duplicate'),
      keys.key('Delete', 'edit.delete'),
      { role: 'selectAll' },
      { type: 'separator' },
      {
        label: 'Order',
        submenu: [keys.key('Bring to Front', 'edit.front'), keys.key('Bring Forward', 'edit.forward'), keys.key('Send Backward', 'edit.backward'), keys.key('Send to Back', 'edit.back')],
      },
      keys.key('Swap Arrow Direction', 'edit.swapDirection'),
      keys.key('Reset Rotation', 'edit.resetRotation'),
      { type: 'separator' },
      keys.key('Ask Claude About Selection', 'make.askClaude'),
    ],
  };
}

/**
 * Electron's Window menu: Overview (⌘⇧O) first, then its own items, the board's ways round (Board Menu, Jump to…, Needs
 * You, the Captain) and a session window's, with a Minimised section after its own items (when any window is
 * minimised) so a window that is not in the dock, because the Dock setting leaves it out, is still found. The section's
 * labels are the windows' names.
 */
export function windowMenu(mac: boolean, overview: () => void, minimised: readonly MinimisedItem[], keys: MenuBarKeys = menuBarItems(NO_MENU_BAR)): MenuItemConstructorOptions {
  const items = minimised.map((item): MenuItemConstructorOptions => ({ label: item.title, click: item.restore }));
  const section: MenuItemConstructorOptions[] = items.length === 0 ? [] : [{ type: 'separator' }, { label: 'Minimised', enabled: false }, ...items];
  return {
    role: 'windowMenu',
    submenu: [
      { label: 'Overview', accelerator: OVERVIEW_ACCELERATOR, click: overview },
      { type: 'separator' },
      { role: 'minimize' },
      { role: 'zoom' },
      { type: 'separator' },
      keys.key('Board Menu', 'move.boardMenu'),
      keys.key('Jump to Session, Zone or Setting…', 'move.spotlight'),
      keys.action('Needs You', 'needsYou'),
      keys.key('Open the Captain', 'move.master'),
      { type: 'separator' },
      keys.key('Previous Session in Group', 'window.previous', 'in a session window'),
      keys.key('Next Session in Group', 'window.next', 'in a session window'),
      keys.key('Split Beside', 'window.splitBeside', 'in a session window'),
      keys.key('Split Below', 'window.splitBelow'),
      ...(mac ? [{ type: 'separator' as const }, { role: 'front' as const }] : []),
      ...section,
    ],
  };
}

/** What can undo text typed in it: a page's web contents. */
export interface TextHistory {
  undo(): void;
  redo(): void;
}

/**
 * Undo or Redo picked while a web tab's page, not its window, has the keyboard: the page's text is undone, as the role
 * would. The window can't tell, as the page is another web contents. True when `command` was that, and is done.
 */
export function undoneInPage(command: MenuBarCommand, focused: TextHistory | null, window: TextHistory): boolean {
  if (command.kind !== 'key' || focused === null || focused === window) return false;
  if (command.id === 'edit.undo') focused.undo();
  else if (command.id === 'edit.redo') focused.redo();
  else return false;
  return true;
}

/** What the menu bar's items do. */
export interface MenuActions extends AppMenuActions {
  gettingStarted(): void;
  /** Opens the Overview window, or brings it forward. */
  overview(): void;
}

/**
 * The whole menu bar: File, Edit, View, Agent, Project, Window and Help, and on macOS the app menu first. A
 * key-registry item runs its action in the focused window (`bar`) as if its key were pressed, so it routes by focus as
 * the key does; Agent and Project are the selection's own ⋯ menu. Items given a `role` take Electron's own
 * accelerators, which this template doesn't show, so the roles are trusted not to clash. No zoom roles: ⌘+ ⌘- ⌘0 are
 * the interface size's and a terminal text's, handled in the window, and board zoom has no key.
 */
export function menuTemplate(
  options: { mac: boolean; packaged: boolean; name: string },
  actions: MenuActions,
  minimised: readonly MinimisedItem[] = [],
  bar: MenuBar = NO_MENU_BAR,
): MenuItemConstructorOptions[] {
  const keys = menuBarItems(bar, MAIN_ACCELERATORS);
  // Built in the bar's order, so the first menu to ask for a shared chord holds it.
  const file = fileMenu(options.mac, keys);
  const edit = editMenu(keys, options.mac, bar.state);
  const view = viewMenu(options.packaged, keys);
  const agent: MenuItemConstructorOptions = { label: 'Agent', submenu: selectionMenu(bar, 'agent', 'Select an agent on the board') };
  const project: MenuItemConstructorOptions = {
    label: 'Project',
    submenu: [...selectionMenu(bar, 'project', 'Select a project on the board'), { type: 'separator' }, keys.key('Tidy the Board', 'edit.arrangeBoard')],
  };
  const window = windowMenu(options.mac, actions.overview, minimised, keys);
  const help: MenuItemConstructorOptions = {
    role: 'help',
    submenu: [{ label: 'Getting started', click: actions.gettingStarted }, keys.key('Keyboard Shortcuts', 'move.cheatSheetAnywhere')],
  };
  return [...(options.mac ? [appMenu(options.name, actions)] : []), file, edit, view, agent, project, window, help];
}
