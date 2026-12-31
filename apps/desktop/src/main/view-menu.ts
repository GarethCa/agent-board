import type { MenuItemConstructorOptions } from 'electron';
import { menuBarItems, NO_MENU_BAR } from './menu-bar-items';

/**
 * The View menu: the board's zoom (with no keys: ⌘+ ⌘- ⌘0 are the interface's and a terminal text's), its tools and what it draws, then
 * a window's views, full screen and Developer. Reload and Force Reload (⌘R, ⇧⌘R) would reload the whole app, not a
 * page, so only a dev build (not `packaged`) has them.
 */
export function viewMenu(packaged: boolean, keys = menuBarItems(NO_MENU_BAR)): MenuItemConstructorOptions {
  const reloads: MenuItemConstructorOptions[] = packaged ? [] : [{ role: 'reload' }, { role: 'forceReload' }];
  return {
    label: 'View',
    submenu: [
      keys.action('Zoom In', 'zoomIn'),
      keys.action('Zoom Out', 'zoomOut'),
      keys.action('Zoom to Fit', 'zoomToFit'),
      { type: 'separator' },
      { label: 'Tool', submenu: [keys.key('Select', 'move.select'), keys.key('Box Select', 'move.box'), keys.key('Hand', 'move.hand')] },
      keys.key('Cycle Connections', 'move.connections'),
      keys.action('Snap to Grid', 'snapToGrid', true),
      {
        label: 'Show',
        submenu: [
          keys.action('Drawing Tools', 'showTools', true),
          keys.action('Captain', 'showCaptain', true),
          { type: 'separator' },
          keys.action('Zone Shortcuts', 'showZones', true),
          keys.action('Help Button', 'showHelp', true),
          keys.action('Dock', 'showDock', true),
          keys.action('Usage', 'showUsage', true),
          keys.action('Zoom Buttons', 'showZoom', true),
          keys.action('Minimap', 'minimap', true),
          { type: 'separator' },
          keys.action('Zone Buttons', 'showZoneButtons', true),
          keys.action('Tile Footers', 'showFooters', true),
          keys.action('Tethers', 'tethers', true),
          keys.action('Whiteboard Marks', 'whiteboardMarks', true),
        ],
      },
      { type: 'separator' },
      keys.key('Show Details', 'window.details'),
      { type: 'separator' },
      { role: 'togglefullscreen' },
      { label: 'Developer', submenu: [...reloads, { role: 'toggleDevTools' }] },
    ],
  };
}
