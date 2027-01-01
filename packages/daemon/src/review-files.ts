// The review a reviewer left in its worktree, read as what it is: a file anyone whose branch is checked out there could
// have put in its place, so no link is followed, no big file read, and none taken that the branch itself brought.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NO_HOOKS, withRepoFiltersOffSync } from './git.ts';
import { MAX_DOC_BYTES } from './protocol.ts';
import { realPath, withPlainFile } from './user-files.ts';

export interface LeftReview {
  path: string;
  text: string;
}

/** How long git is given to say what a commit holds. */
const GIT_TIMEOUT_MS = 5_000;

/** How many review files are compared with the commits: past that, a branch brought a heap of them, and the rest are passed over. */
const MAX_COMPARED = 20;

/**
 * The newest `.agent-board/review*.md` in `worktree`, or undefined for none. Skipped, for the next newest: a link or
 * anything else that isn't a plain file, one over `MAX_DOC_BYTES` (logged), an empty one, and one the branch brought, not
 * the reviewer: as it was before the reviewer started (`brought`, from `broughtReviews`), or as a commit it checked out
 * since has it (its HEAD, and `head`, the commit under review). None is taken past the newest `MAX_COMPARED`, or when git
 * can't read HEAD, and so can't tell whose a file is. Nothing is read through a `.agent-board` that is itself a link.
 */
export function leftReview(worktree: string, head: string, brought: string | null, log: (message: string) => void): LeftReview | undefined {
  const before = new Set(brought === null ? [] : (JSON.parse(brought) as string[]));
  let stored: StoredReview[] | undefined;
  let compared = 0;
  for (const { name, path } of reviewFiles(worktree)) {
    try {
      const content = readReviewFile(worktree, name);
      const text = content.toString('utf8');
      if (text.trim() === '' || before.has(hashOf(content))) continue;
      if (++compared > MAX_COMPARED) {
        log(`passed over the older review files in ${worktree}: there are more than ${MAX_COMPARED}`);
        return undefined;
      }
      if (stored === undefined) {
        const checkedOut = storedReviews(worktree, 'HEAD');
        if (checkedOut === undefined) {
          log(`took no review from ${worktree}: git could not read what it has checked out`);
          return undefined;
        }
        // The commit under review may be gone by now, which says nothing of the file.
        stored = [...checkedOut, ...(storedReviews(worktree, head) ?? [])];
      }
      if (isStored(worktree, stored, name, content, log)) continue;
      return { path, text };
    } catch (error) {
      log(`could not read the review ${path}: ${(error as Error).message}`);
    }
  }
  return undefined;
}

/**
 * The review files a new checkout has before its reviewer starts, as `leftReview` takes them: a hash of each, as they
 * are on disk, so it doesn't matter how git came to write them there.
 */
export function broughtReviews(worktree: string): string {
  const hashes = reviewFiles(worktree).flatMap(({ name }) => {
    try {
      return [hashOf(readReviewFile(worktree, name))];
    } catch {
      // Not one `leftReview` would read either.
      return [];
    }
  });
  return JSON.stringify(hashes);
}

const hashOf = (content: Buffer) => createHash('sha256').update(content).digest('hex');

/**
 * The pull request each security review in the worktree's own `.agent-board` is of, as its first heading names it
 * (`# Security review of <issue> (#<number>)`): undefined for one whose first heading names none, or several, or that
 * can't be read.
 */
export function securityReviewsOf(worktree: string): (number | undefined)[] {
  return reviewFiles(worktree, /^security-review.*\.md$/).map(({ name }) => {
    try {
      const heading = /^# .*$/m.exec(readReviewFile(worktree, name).toString('utf8'))?.[0] ?? '';
      const named = [...heading.matchAll(/\(#(\d+)\)/g)];
      return named.length === 1 ? Number(named[0]![1]) : undefined;
    } catch {
      return undefined;
    }
  });
}

/** The plain files named as reviews (as `named` says) in the worktree's own `.agent-board`, newest first. */
function reviewFiles(worktree: string, named = /^review.*\.md$/): { name: string; path: string }[] {
  const dir = join(worktree, '.agent-board');
  try {
    if (!lstatSync(dir).isDirectory()) return [];
    return readdirSync(dir)
      .filter((name) => named.test(name))
      .map((name) => ({ name, path: join(dir, name), stat: lstatSync(join(dir, name)) }))
      .filter(({ stat }) => stat.isFile())
      .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
  } catch {
    return [];
  }
}

/**
 * The content of the review file `name` in the worktree's own `.agent-board`. Throws for a link, that folder made one
 * since it was listed too, for anything but a plain file, and for a big one.
 */
function readReviewFile(worktree: string, name: string): Buffer {
  return withPlainFile(join(realPath(worktree), '.agent-board', name), (file, { size }) => {
    if (size > MAX_DOC_BYTES) throw new Error(`it is over ${MAX_DOC_BYTES / 1024 / 1024} MB`);
    return readFileSync(file);
  });
}

/** A file a commit has in its `.agent-board`: its path there, and the hash of what git stores for it. */
interface StoredReview {
  path: string;
  hash: string;
}

/** What `commit` has in `.agent-board`, under any capitals: a Mac's disk doesn't tell `.Agent-Board` from `.agent-board`. Undefined when git can't say. */
const storedReviews = (worktree: string, commit: string): StoredReview[] | undefined =>
  // Each as `<mode> blob <hash>\t<path>`.
  git(worktree, ['ls-tree', '-r', '-z', commit])
    ?.split('\0')
    .map((entry) => entry.split('\t'))
    .filter(([, path]) => path?.toLowerCase().startsWith('.agent-board/'))
    .map(([entry, path]) => ({ hash: entry!.split(' ')[2]!, path: path! }));

/**
 * Whether the review file `name` with this content is one of `stored`. Compared as git would store it, by its
 * attributes: a checkout may write a file otherwise than it is stored (`ident`, line endings, an encoding). One that
 * can't be compared is taken as stored (and logged): git fails, or an attribute picks a filter for it, whose program may
 * have written anything there and isn't run to find out, as agents can write the repo's config that names it.
 */
function isStored(worktree: string, stored: readonly StoredReview[], name: string, content: Buffer, log: (message: string) => void): boolean {
  const same = stored.filter(({ path }) => path.toLowerCase() === `.agent-board/${name}`.toLowerCase());
  if (same.length === 0) return false;
  if (same.some(({ hash }) => sameText(git(worktree, ['cat-file', 'blob', hash]), content.toString('utf8')))) return true;
  const config = git(worktree, ['config', '--show-scope', '--list', '-z']);
  const commonDir = git(worktree, ['rev-parse', '--path-format=absolute', '--git-common-dir'])?.trim();
  return same.some(({ hash, path }) => {
    // Off for the hashing too: the attributes may change once they are read.
    const hashed =
      config === undefined || commonDir === undefined || picksFilter(worktree, path)
        ? undefined
        : withRepoFiltersOffSync({ config, commonDir }, (env) => git(worktree, ['hash-object', '--stdin', '--path', path], { input: content, env }))?.trim();
    if (hashed === undefined) log(`took no review from ${join(worktree, path)}: the branch has that file, and git could not compare them`);
    return hashed === undefined || hashed === hash;
  });
}

/** Whether an attribute picks a filter for the file, set up in a config or not; true when git can't say. */
function picksFilter(worktree: string, path: string): boolean {
  // `<path>\0filter\0<value>\0`
  const value = git(worktree, ['check-attr', '-z', 'filter', '--', path])?.split('\0')[2];
  return value !== 'unspecified' && value !== 'unset';
}

/** Whether they are the same but for line endings, which a checkout may change. */
const sameText = (a: string | undefined, b: string) => a?.replaceAll('\r\n', '\n') === b.replaceAll('\r\n', '\n');

/** The most git may say: a big repo's whole list of files. */
const MAX_GIT_OUTPUT = 64 * 1024 * 1024;

/** What git answers in `worktree`, or undefined when it fails. For reads that run no hook: on git 2.54, `NO_HOOKS` leaves on those a config names. */
function git(worktree: string, args: string[], options: { input?: Buffer; env?: Record<string, string> } = {}): string | undefined {
  const env: NodeJS.ProcessEnv = { ...process.env, ...options.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  try {
    return execFileSync('git', ['-C', worktree, '-c', 'core.fsmonitor=false', ...NO_HOOKS, ...args], {
      env,
      input: options.input ?? '',
      encoding: 'utf8',
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: MAX_GIT_OUTPUT,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  } catch {
    return undefined;
  }
}
