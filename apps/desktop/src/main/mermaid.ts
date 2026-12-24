import { ipcMain } from 'electron';
import { MERMAID_IPC } from '../preload/api';
import type { MermaidDrawer } from './mermaid-drawer';

/** The Mermaid IPC the preload's `mermaid` API calls: a source in, the address of its picture or what is wrong with it out. */
export function registerMermaidIpc(drawer: Pick<MermaidDrawer, 'draw' | 'withdraw'>): void {
  ipcMain.handle(MERMAID_IPC.draw, (_event, source: unknown, look: unknown, by: unknown, again: unknown) => {
    if (typeof source !== 'string') throw new Error('Mermaid source is text');
    return drawer.draw(source, look === 'dark' ? 'dark' : 'light', String(by), again === true);
  });
  ipcMain.handle(MERMAID_IPC.withdraw, (_event, by: unknown) => drawer.withdraw(String(by)));
}
