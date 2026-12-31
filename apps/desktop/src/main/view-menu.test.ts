import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it } from 'vitest';
import { viewMenu } from './view-menu';

const items = (packaged: boolean) => viewMenu(packaged).submenu as MenuItemConstructorOptions[];
const roles = (packaged: boolean) => (items(packaged).find((item) => item.label === 'Developer')!.submenu as MenuItemConstructorOptions[]).map((item) => item.role);

describe('the View menu', () => {
  it('has Reload and Force Reload under Developer in a dev build', () => {
    expect(roles(false)).toEqual(expect.arrayContaining(['reload', 'forceReload', 'toggleDevTools']));
  });

  it('has neither in a packaged build, so ⌘R never reloads the app', () => {
    expect(roles(true)).not.toContain('reload');
    expect(roles(true)).not.toContain('forceReload');
    expect(roles(true)).toContain('toggleDevTools');
  });

  it('has no zoom roles and no keys for board zoom, as ⌘+ ⌘- ⌘0 are the interface’s and a terminal text’s', () => {
    const list = items(true);
    expect(list.map((item) => item.role)).not.toContain('zoomIn');
    for (const label of ['Zoom In', 'Zoom Out', 'Zoom to Fit']) expect(list.find((item) => item.label === label)?.accelerator).toBeUndefined();
  });
});
