import { constants } from 'node:fs';
import { open, realpath, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, normalize } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';
import type { ShellOutput } from './protocol.ts';

// The last lines of a shell a Claude agent left running, from the file Claude writes its output to, for
// `agent.shellOutput` alone (ADR-0004). What a command prints can hold secrets, so nothing here logs it, or its path:
// it goes to the caller and nowhere else.

/** Where a call's result says its shell's output goes, as the agent's own transcript has it: not checked yet. */
export interface ShellOutputFile {
  /** Claude's id for the shell, its `backgroundTaskId`. */
  taskId: string;
  path: string;
}

/** The most lines returned, how long each may be, and how much of the file's end is read for them. */
const MAX_LINES = 20;
const MAX_LINE_CHARACTERS = 500;
const TAIL_BYTES = 16 * 1024;

/** Claude's ids, for a task and a session: nothing that could name another folder. */
const ID = /^[A-Za-z0-9_-]+$/;
/** What is left to take out once a terminal's escape sequences are gone: control and invisible characters, and line separators. */
const UNPRINTABLE = /[\p{C}\u2028\u2029]/gu;

/**
 * The shell's last lines as plain text: `gone` once its file is (Claude clears them), `unreadable` for anything that
 * isn't plainly the output file of that task of the session. The same folder has links to subagents' whole
 * conversations, so no link is followed, at the file or on the way to it.
 */
export async function readShellOutput({ taskId, path }: ShellOutputFile, sessionId: string): Promise<ShellOutput> {
  // Windows can't open a file without following a link.
  if (process.platform === 'win32' || !isOutputPath(path, taskId, sessionId)) return { status: 'unreadable' };
  let file: FileHandle | undefined;
  try {
    const folder = dirname(path);
    if ((await realpath(folder)) !== folder) return { status: 'unreadable' };
    // Without waiting, as a named pipe in its place would hold the open until something wrote to it.
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    // Of the open file, not the path, which may name another by now.
    const stat = await file.stat();
    // One with a second name (a hard link) may be any file of the user's; Claude's have one.
    if (!stat.isFile() || stat.nlink > 1 || stat.uid !== process.getuid?.()) return { status: 'unreadable' };
    return { status: 'ok', lines: lastLines(await readEnd(file, stat.size), stat.size > TAIL_BYTES) };
  } catch (error) {
    return { status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : 'unreadable' };
  } finally {
    await file?.close();
  }
}

/** Whether the path has the shape of the task's output file in the session's own folder. */
function isOutputPath(path: string, taskId: string, sessionId: string): boolean {
  return ID.test(taskId) && ID.test(sessionId) && isAbsolute(path) && normalize(path) === path && path.endsWith(`/${sessionId}/tasks/${taskId}.output`);
}

/** The file's last `TAIL_BYTES`, or less if it was cut short since it was measured. */
async function readEnd(file: FileHandle, size: number): Promise<Buffer> {
  const start = Math.max(0, size - TAIL_BYTES);
  const buffer = Buffer.alloc(size - start);
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await file.read(buffer, filled, buffer.length - filled, start + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

/** The last lines of the text, as a terminal would show them. With `cut`, it starts partway through a line. */
function lastLines(bytes: Buffer, cut: boolean): string[] {
  // A character still being written at the end is left out.
  let text = new StringDecoder('utf8').write(bytes);
  if (cut) {
    // Up to the first line break, or the first time the line was drawn over: what is left starts whole.
    const end = text.search(/[\r\n]/);
    text = end < 0 ? '' : text.slice(end + 1);
  }
  const lines = stripVTControlCharacters(text).split('\n').map(shownLine);
  while (lines.at(-1)?.trim() === '') lines.pop();
  return lines.slice(-MAX_LINES);
}

/** What a line shows: a progress line drawn over itself (`\r`) is as it was last drawn. */
function shownLine(line: string): string {
  const drawn = line.split('\r').findLast((part) => part !== '') ?? '';
  const text = drawn.replaceAll('\t', ' ').replace(UNPRINTABLE, '');
  return Array.from(text).slice(0, MAX_LINE_CHARACTERS).join('');
}
