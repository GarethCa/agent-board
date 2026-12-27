import { BrowserWindow, dialog, type IpcMainInvokeEvent, type OpenDialogOptions } from 'electron';

/** Asks the user for a file or folder, over the window that asked; undefined if they cancel. */
export async function pickPath(event: IpcMainInvokeEvent, options: OpenDialogOptions): Promise<string | undefined> {
  const window = BrowserWindow.fromWebContents(event.sender);
  const picked = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
  return picked.canceled ? undefined : picked.filePaths[0];
}
