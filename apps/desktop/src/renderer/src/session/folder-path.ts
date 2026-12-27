// A folder's path as a person types it: `~` is their home, which only the daemon knows.

import { saysNotAFolder } from '@agent-board/daemon/folder-words';

const HOME = /^~(?=\/|$)/;

/** `path` with a leading `~` made the home folder. */
export async function fullPath(path: string): Promise<string> {
  return HOME.test(path) ? path.replace(HOME, (await window.agentBoard.daemonHealth()).homeDir) : path;
}

/** Whether there is no folder at `path`, a path as it is typed. */
export async function noFolderAt(path: string): Promise<boolean> {
  const full = await fullPath(path);
  // Another user's home (`~name`) is not looked for.
  if (!full.startsWith('/')) return true;
  const checked = await window.agentBoard.zones.checkFolder(full);
  // The daemon also refuses a folder whose git repo it can't read, and a shell starts in one all the same.
  return checked.status === 'rejected' && saysNotAFolder(checked.message);
}
