import { constants, type Stats } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';

// Files Claude Code writes beside a session, which its agents can write to too: opened only when each is plainly one
// (ADR-0004).

/**
 * Runs `read` on the file, open, with what the open file is; undefined for one that isn't a file of the user's own with one name. No
 * link is followed at the path itself: its folder is the caller's to check. Rejects when it can't be opened.
 */
export async function withClaudeFile<T>(path: string, read: (file: FileHandle, stat: Stats) => Promise<T>): Promise<T | undefined> {
  // Windows can't open a file without following a link.
  if (process.platform === 'win32') return undefined;
  // Without waiting, as a named pipe in its place would hold the open until something wrote to it.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    // Of the open file, not the path, which may name another by now.
    const stat = await file.stat();
    // One with a second name (a hard link) may be any file of the user's; Claude's have one.
    if (!stat.isFile() || stat.nlink > 1 || stat.uid !== process.getuid?.()) return undefined;
    return await read(file, stat);
  } finally {
    await file.close();
  }
}

/** `length` bytes of the file from `start`, or fewer if it was cut short since it was measured. */
export async function readBytes(file: FileHandle, start: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await file.read(buffer, filled, buffer.length - filled, start + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}
