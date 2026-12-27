/** Shows a file in its folder, copies a folder's path and reveals a folder, for a sidebar's or a review page's actions; `failed` says what could not be done. */
export const folderActions = (failed: (what: string) => (error: unknown) => void) => ({
  revealFile: (path: string) => void window.agentBoard.sessions.revealFile(path).catch(failed('show the file')),
  copyFolder: (path: string) => void navigator.clipboard.writeText(path).catch(failed('copy')),
  revealFolder: (path: string) => void window.agentBoard.sessions.revealFolder(path).catch(failed('reveal the folder')),
});
