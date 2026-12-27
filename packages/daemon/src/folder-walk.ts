// Folders an agent may be writing in, gone through by a process that no link leads out of them, however fast one is put in a
// folder's place meanwhile. It goes into each folder and works on bare names there, as a path is looked up anew each time.
import { execFile } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';

/** Which folder is at `path` on disk, to tell it from one put there later; undefined when there is none, or a link or file is. */
export function folderIdAt(path: string): string | undefined {
  const found = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  return found?.isDirectory() === true ? `${found.dev}:${found.ino}` : undefined;
}

/**
 * Whether `path` is names all the way down from a folder: no `..`, which leads out of it, and no `.` or empty name.
 * Git makes no other path, but a tree an agent wrote by hand can hold one, and `git diff` and `git ls-tree` list it.
 */
export const isPathInside = (path: string): boolean => !path.split('/').some((name) => ['', '.', '..'].includes(name));

/** Throws unless each of `paths` is one inside the folder it is for (`isPathInside`), as a walk goes by their names. */
export function checkPathsInside(paths: readonly string[]): void {
  const outside = paths.find((path) => !isPathInside(path));
  if (outside !== undefined) throw new Error(`${JSON.stringify(outside)} isn't a path in the folder`);
}

/**
 * What each script starts with. `enter` goes into a folder by its bare name, never `..`, then checks from inside that it is the one
 * found there, and returns its id; `leave` goes back up to the one with the id given, checked too, as a folder can be moved
 * while the process is in it. `trail` holds the names down to what is being worked on: `run` prints it with what went
 * wrong, as JSON, with `changed`, which a script sets once it has changed something, and `note`, what it left where. Names
 * of files stay bytes, as not all are text.
 */
const WALK = `
const { lstatSync, statSync, writeSync } = require('node:fs');
Error.stackTraceLimit = 0;
const trail = [];
let changed = false;
let note = '';
const fail = (code, message, syscall) => { throw Object.assign(new Error(message), { code, syscall }); };
const idOf = (stat) => stat.dev + ':' + stat.ino;
const here = () => idOf(statSync('.', { bigint: true }));
const unless = (codes, step) => {
  try {
    step();
    return true;
  } catch (error) {
    if (!codes.includes(error.code)) throw error;
    return false;
  }
};
const enter = (name) => {
  // Checked before the process starts too. The parent folder is a real one, so what follows would let '..' through.
  if (['', '.', '..'].includes(String(name))) fail('EINVAL', JSON.stringify(String(name)) + " isn't the name of a folder in it");
  const found = lstatSync(name, { bigint: true });
  if (!found.isDirectory()) fail('SWAPPED');
  process.chdir(String(name));
  if (here() !== idOf(found)) fail('SWAPPED');
  return idOf(found);
};
const leave = (id) => {
  process.chdir('..');
  if (here() !== id) fail('SWAPPED');
};
const run = (steps) => {
  try {
    steps();
  } catch ({ code, syscall, message }) {
    writeSync(1, JSON.stringify({ code, syscall, message, trail, changed, note }));
    process.exitCode = 1;
  }
};
`;

/** A failure as the process prints it: a file system error's own fields, and the names down to what it was about. */
interface Failure {
  code?: string;
  syscall?: string;
  message: string;
  trail: string[];
  changed: boolean;
  note: string;
}

/** That failure as an error like Node's own: `code`, `syscall` and `path`, and the whole path in its message; `changed` too. */
function errorOf({ code, syscall, message, trail, changed, note }: Failure, from: string, done: string): Error {
  const path = join(from, ...trail);
  const saying = (why: string) => `${why}${note === '' ? '' : `: ${note}`}`;
  if (code === 'SWAPPED') return Object.assign(new Error(saying(`${path} was swapped for something else, which is not ${done}`)), { code, path, changed });
  if (code === 'CHANGED') return Object.assign(new Error(saying(`${path} was changed meanwhile, and is left as it is`)), { code, path, changed });
  if (code === 'BLOCKED') return Object.assign(new Error(`${path} is in the way: move or delete it`), { code, path, changed });
  // Node's words name the folder the process was in and a bare name.
  const why = syscall === undefined ? message : message.split(`, ${syscall}`)[0]!;
  return Object.assign(new Error(saying(`${why}, ${syscall ?? 'walk'} '${path}'`)), { code, syscall, path, changed });
}

/**
 * Runs `script`, after `WALK`, with `args` (its `process.argv[1]`, as JSON), starting in the folder `from`: in a process of
 * its own, as it changes the folder it is in (`chdir`), which the daemon must not. Resolves to what it printed, and throws what it failed with; `done` says
 * what is not done to a folder that was swapped, as "deleted". With `timeoutMs`, the process is ended after that long.
 * `input` is what it can read on its standard input: what is too long for a command line, or not for others to see there.
 */
export function walkFolders(script: string, args: readonly unknown[], from: string, done: string, timeoutMs = 0, input = ''): Promise<string> {
  return new Promise((resolve, reject) => {
    // The daemon's own executable, as Node (it is Electron in the app), with nothing of the daemon's environment.
    const child = execFile(process.execPath, ['-e', WALK + script, JSON.stringify(args)], { cwd: from, env: { ELECTRON_RUN_AS_NODE: '1' }, timeout: timeoutMs, killSignal: 'SIGKILL' }, (error, stdout) => {
      if (error === null) resolve(stdout);
      else if (error.killed === true) reject(new Error(`${from} was not all ${done} in ${timeoutMs / 1000} s`));
      else reject(stdout.startsWith('{') ? errorOf(JSON.parse(stdout) as Failure, from, done) : error);
    });
    // It may end before it has read it all, or read none: how it ended tells why.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });
}
