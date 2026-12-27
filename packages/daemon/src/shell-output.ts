import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, normalize } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';
import { readBytes, withClaudeFile } from './claude-files.ts';
import type { ShellOutput } from './protocol.ts';
import { CLAUDE_ID } from './workflow-launch.ts';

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

/** What is left to take out once a terminal's escape sequences are gone: control and invisible characters, and line separators. */
const UNPRINTABLE = /[\p{C}\u2028\u2029]/gu;

/**
 * The shell's last lines as plain text: `gone` once its file is (Claude clears them), `unreadable` for anything that
 * isn't plainly the output file of that task of the session. The same folder has links to subagents' whole
 * conversations, so no link is followed, at the file or on the way to it.
 */
export async function readShellOutput({ taskId, path }: ShellOutputFile, sessionId: string): Promise<ShellOutput> {
  if (!isOutputPath(path, taskId, sessionId)) return { status: 'unreadable' };
  try {
    const folder = dirname(path);
    if ((await realpath(folder)) !== folder) return { status: 'unreadable' };
    const output = await withClaudeFile(path, async (file, { size }): Promise<ShellOutput> => {
      const start = Math.max(0, size - TAIL_BYTES);
      return { status: 'ok', lines: lastLines(await readBytes(file, start, size - start), start > 0) };
    });
    return output ?? { status: 'unreadable' };
  } catch (error) {
    return { status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'gone' : 'unreadable' };
  }
}

/** Whether the path has the shape of the task's output file in the session's own folder. */
function isOutputPath(path: string, taskId: string, sessionId: string): boolean {
  return CLAUDE_ID.test(taskId) && CLAUDE_ID.test(sessionId) && isAbsolute(path) && normalize(path) === path && path.endsWith(`/${sessionId}/tasks/${taskId}.output`);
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
