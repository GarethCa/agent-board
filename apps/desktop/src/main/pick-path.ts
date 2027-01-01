import { BrowserWindow, dialog, type IpcMainInvokeEvent, type OpenDialogOptions, type SaveDialogOptions } from 'electron';

/** Asks the user for a file or folder, over the window that asked; undefined if they cancel. */
export async function pickPath(event: IpcMainInvokeEvent, options: OpenDialogOptions): Promise<string | undefined> {
  const window = BrowserWindow.fromWebContents(event.sender);
  const picked = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
  return picked.canceled ? undefined : picked.filePaths[0];
}

/**
 * Asks the user where a file goes, over the window that asked; undefined if they cancel. It asks before one is replaced:
 * Linux does so only when told to, macOS and Windows always.
 */
export async function pickSavePath(event: IpcMainInvokeEvent, options: Omit<SaveDialogOptions, 'properties'>): Promise<string | undefined> {
  const asked: SaveDialogOptions = { ...options, properties: ['createDirectory', 'showOverwriteConfirmation'] };
  const window = BrowserWindow.fromWebContents(event.sender);
  const picked = await (window ? dialog.showSaveDialog(window, asked) : dialog.showSaveDialog(asked));
  return picked.canceled || picked.filePath === '' ? undefined : picked.filePath;
}
