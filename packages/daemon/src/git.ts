import { execFile } from 'node:child_process';
import { constants, existsSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { copyConfig, type CopiedSetting } from './config-copy.ts';

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** Git's exit code, from `runGit`: null when it was killed, or its output overran `RunGitOptions.maxBuffer`. */
  exitCode?: number | null;
}

export interface RunGitOptions {
  /**
   * Runs the repo's hooks, which `runGit` otherwise turns off. Only for a command whose hook the user wants run by the
   * board: a hook can be a file an agent wrote (an in-tree `core.hooksPath`, as husky sets), and the daemon would run it
   * outside the agent's permissions.
   */
  hooks?: true;
  /**
   * Turns off every filter the repo's own config names (`withRepoFiltersOff`), for a read whose clean filter would run as
   * the daemon: a status or diff of files changed in a worktree, or hashing them. It doesn't reach the repos inside the
   * worktree, whose own config git reads as it goes into them: a status or diff takes `STOP_AT_REPOS` for those. When they can't all be turned off, git isn't run, and the result is a failure.
   */
  repoFiltersOff?: true;
  /** What git reads on its standard input. */
  input?: string;
  /** The most output, in bytes, to take: past it, git is killed and fails. Node's own limit (1 MiB) otherwise. */
  maxBuffer?: number;
}

/** Every event git runs a hook for (`githooks(5)`, 2.56). */
const HOOK_EVENTS = [
  'applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit',
  'pre-rebase', 'post-checkout', 'post-merge', 'pre-push', 'pre-receive', 'update', 'proc-receive', 'post-receive', 'post-update',
  'reference-transaction', 'push-to-checkout', 'pre-auto-gc', 'post-rewrite', 'sendemail-validate', 'fsmonitor-watchman', 'p4-changelist',
  'p4-prepare-changelist', 'p4-post-changelist', 'p4-pre-submit', 'post-index-change',
] as const;

/**
 * Turns hooks off for one git command, before its subcommand: those in a hooks folder (`core.hooksPath`), and each
 * event's hooks that a config names (`hook.<name>.command`). Git 2.56 takes the switch for an event; 2.54 runs such
 * hooks but ignores it, so there each must be turned off by its own name too, as `runGit` does (`hooksOff`).
 */
export const NO_HOOKS: readonly string[] = ['-c', 'core.hooksPath=/dev/null', ...HOOK_EVENTS.flatMap((event) => ['-c', `hook.${event}.enabled=false`])];

/**
 * The commands that run no hook, whatever the config names: reads that write neither the index (with optional locks off)
 * nor a ref. Any other has the config's hooks looked up first, which costs a git process more, and so has one of these
 * that may fetch what a partial clone lacks (`LAZY_FETCH`), as a fetch writes refs. `diff` isn't one: it refreshes the
 * index, whose hook is `post-index-change`.
 */
const RUNS_NO_HOOK = [
  '--version', 'branch --show-current', 'cat-file', 'check-attr', 'check-ref-format', 'config', 'for-each-ref', 'grep', 'ls-files', 'ls-tree',
  'merge-base', 'remote get-url', 'rev-list', 'rev-parse', 'show-ref', 'status', 'symbolic-ref --quiet --short', 'worktree list',
];

/** Has git take the files at `folder` for the worktree's, whatever folder the config names (`core.worktree`), which an agent can write. */
export const filesAt = (folder: string) => `--work-tree=${folder}`;

/** Has git write an index whole, in the one file it is given: with `core.splitIndex` it keeps most of it in another, in the shared `.git`. */
export const WHOLE_INDEX = ['-c', 'core.splitIndex=false'] as const;

/** `args` from the subcommand on, past any `-c` settings and `--work-tree=` before it. */
function commandOf(args: readonly string[]): readonly string[] {
  let from = 0;
  for (;;) {
    if (args[from] === '-c') from += 2;
    else if (args[from]?.startsWith('--work-tree=') === true) from += 1;
    else break;
  }
  return args.slice(from);
}

/** Whether git runs no hook for `args` while it may not fetch (`RUNS_NO_HOOK`). */
function runsNoHook(args: readonly string[]): boolean {
  const command = `${commandOf(args).join(' ')} `;
  return RUNS_NO_HOOK.some((each) => command.startsWith(`${each} `));
}

/**
 * Always on: two programs a repo's config can name, which an agent could point at a script of its own, never run for a
 * read. An fsmonitor would on every `status`, and `gpg.program` on every `log` or `reflog show` of a signed commit once
 * `log.showSignature` is set, whatever the format. The daemon needs neither.
 */
const NO_READ_PROGRAMS = ['-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false'] as const;

/**
 * Always on: no fetch, push or command that writes a worktree's files goes into a submodule. Git starts a git of its own
 * there, which reads the submodule's config, that nobody checked. It gets this command's settings too, but the hooks those
 * turn off by name are the ones the outer repo's config names, never one only the submodule's does. A fetch goes into each
 * submodule its commits move unless told not to; the others do when the config says so.
 *
 * These don't keep a `status` or `diff` of a worktree's files out: `STOP_AT_REPOS` does. A look for repos inside
 * first (`hasRepoInside`) doesn't, as one may be put there just after it.
 */
const NO_SUBMODULES = ['-c', 'submodule.recurse=false', '-c', 'fetch.recurseSubmodules=false', '-c', 'push.recurseSubmodules=no'] as const;

/**
 * Always on: no fetch, merge or commit starts git's own upkeep, whose `worktree prune` follows a link an agent put at
 * `worktrees` in the shared `.git`, and deletes what is in the folder it leads to. The user's own git still does it.
 * `gc.auto` is for git before 2.29, which has no `maintenance.auto`.
 */
const NO_UPKEEP = ['-c', 'maintenance.auto=false', '-c', 'gc.auto=0'] as const;

/**
 * Always on: no merge records its conflicts, or how they were solved, in `rr-cache` in the shared `.git`. Git does so
 * wherever that folder is, and writes them through a link an agent put there, over the file it leads to. The board
 * aborts a merge that conflicts, so it has no use for them. The user's own git still does it.
 */
const NO_RERERE = ['-c', 'rerere.enabled=false'] as const;

/**
 * In `runGit`'s `extraEnv`, lets git fetch the objects a partial clone lacks as it needs them. Only a checked config gives
 * it (`programPins`), as the fetch runs the programs the config names.
 */
const LAZY_FETCH = { GIT_NO_LAZY_FETCH: '' } as const;

/**
 * Who a log says moved a ref, whatever `user.name` the repo's config gives: git writes that name into the file, which may
 * be one an agent chose. A merge's commit has it as its committer too, and the user, or whoever the board says, as its author.
 */
export const LOGGED_AS = { GIT_COMMITTER_NAME: 'agent-board', GIT_COMMITTER_EMAIL: 'agent-board@localhost' } as const;

/** Whether `args` only makes a commit, which keeps the committer it would have: `commit-tree` writes no log, and `commit` is run in a repo just made. */
const keepsCommitter = (args: readonly string[]): boolean => ['commit-tree', 'commit'].includes(commandOf(args)[0] ?? '');

/** Why git failed: what it said, or, when it was ended at its time limit and said nothing, that. */
export const gitSaid = ({ stderr, exitCode }: GitResult, timeoutMs: number): string => (stderr === '' && exitCode === null ? `git had not finished after ${timeoutMs / 1000} s` : stderr);

/** Whether `extraEnv` lets git fetch what a partial clone lacks (`LAZY_FETCH`). */
const allowsFetch = (extraEnv: Record<string, string>) => extraEnv.GIT_NO_LAZY_FETCH === LAZY_FETCH.GIT_NO_LAZY_FETCH;

/** A git command as `runGit` runs it: its arguments, and the whole of its environment. */
export interface GitCommand {
  args: string[];
  env: NodeJS.ProcessEnv;
}

/**
 * `git -C <dir> <args>` with all that `runGit` always sets. Given out only for a process of the daemon's own that starts
 * git itself, and only for a command that runs no hook, as it doesn't turn off those a config names.
 */
export function gitCommand(dir: string, args: readonly string[], extraEnv: Record<string, string> = {}, hooks?: true): GitCommand {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv, ...(keepsCommitter(args) ? {} : LOGGED_AS) };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  env.GIT_OPTIONAL_LOCKS = '0';
  // Allowed, it is unset, not `0`: a remote that is a local folder then still sets it for its own `upload-pack`.
  if (allowsFetch(extraEnv)) delete env.GIT_NO_LAZY_FETCH;
  else env.GIT_NO_LAZY_FETCH = '1';
  return { args: ['-C', dir, ...NO_READ_PROGRAMS, ...NO_SUBMODULES, ...NO_UPKEEP, ...NO_RERERE, ...(hooks === true ? [] : NO_HOOKS), ...args], env };
}

/**
 * Runs `git -C <dir> <args>`. Resolves whether or not git succeeds; rejects only when git itself can't be run. Any
 * GIT_DIR/GIT_WORK_TREE the daemon inherited are ignored: `dir` alone decides the repo. With `timeoutMs`, git is killed
 * after that long, which counts as a failure. Optional locks are off (`GIT_OPTIONAL_LOCKS=0`): a read like `status` never
 * refreshes and writes the index, so it can't hold `index.lock` against the user's own git. `env` adds to its
 * environment: `{ LC_ALL: 'C' }` for a message to be read, which a translated git would otherwise word in its language.
 *
 * Hooks are off (see `RunGitOptions.hooks`), a hooks folder's and those a config names (`hooksOff`), and so are any
 * fsmonitor and signature check: the folders the daemon runs git in are agents' worktrees and the repos they share, where
 * a hook, or the program a config names, may be agent-written. When the config can't be read, or names a hook that can't
 * be turned off, a command that could run one fails without running. Filters still run (the user's own, and Git LFS's), so Git LFS still smudges its files at checkout; what its hooks did is either not needed by the daemon (marking
 * locked files read-only) or done explicitly (`pushLfsObjects`). A push goes through `pushBranch`, and a fetch checks
 * `checkRepoConfig` first; a checkout or merge checks `checkCheckoutConfig`, and each runs with the pins the check gives
 * (`CheckedConfig`); a read that would run a clean filter turns the repo's own filters off (`RunGitOptions.repoFiltersOff`).
 *
 * Nothing is fetched on the way (`GIT_NO_LAZY_FETCH=1`): in a partial clone git otherwise fetches an object it lacks even
 * for a read, with the programs the repo's config names, and that config can make any repo a partial clone. A command
 * that needs an object the repo lacks fails, with git's words. Only a checked config lets one fetch (`LAZY_FETCH`).
 */
export async function runGit(dir: string, args: string[], timeoutMs?: number, extraEnv: Record<string, string> = {}, options: RunGitOptions = {}): Promise<GitResult> {
  if (options.repoFiltersOff === true) {
    const run = (env: Record<string, string>) => runGit(dir, args, timeoutMs, { ...extraEnv, ...env }, { ...options, repoFiltersOff: undefined });
    const result = await withRepoFiltersOff(dir, run, { ...process.env, ...extraEnv }, timeoutMs);
    return 'error' in result ? { ok: false, stdout: '', stderr: result.error, exitCode: null } : result;
  }
  const given = { ...process.env, ...extraEnv };
  // Allowed to fetch what it lacks, even a read can run a hook: the fetch writes refs.
  const mayFetch = allowsFetch(extraEnv);
  const hooks = options.hooks === true || (runsNoHook(args) && !mayFetch) ? { env: {} } : await readHooksOff(dir, given, timeoutMs, extraEnv);
  // 128, as when git itself says no before it starts: the command never ran.
  if ('error' in hooks) return { ok: false, stdout: '', stderr: hooks.error, exitCode: 128 };
  const command = gitCommand(dir, args, { ...extraEnv, ...hooks.env }, options.hooks);
  return new Promise((resolve, reject) => {
    const child = execFile('git', command.args, { env: command.env, timeout: timeoutMs, maxBuffer: options.maxBuffer }, (error, stdout, stderr) => {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') reject(new Error('git was not found on PATH'));
      else resolve({ ok: !error, stdout: stdout.trim(), stderr: stderr.trim(), exitCode: error === null ? 0 : typeof code === 'number' && !error.killed ? code : null });
    });
    if (options.input === undefined) return;
    // Git may end before it has read it all: what it says and its exit code tell why, not the broken pipe.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(options.input);
  });
}

/**
 * The keys of the repo's own config that name a program git runs as it pushes or fetches: ssh (`core.sshCommand`,
 * `core.gitProxy`), a password prompt (`core.askPass`), a credential helper (`credential.helper`,
 * `credential.<url>.helper`), the command a fetch runs to list an alternate's refs (`core.alternateRefsCommand`), the
 * program a remote runs at the other end, which for a remote that is a local folder runs here
 * (`remote.<name>.uploadpack`, `remote.<name>.receivepack`), the protocols git may use (`protocol.allow`,
 * `protocol.<name>.allow`), as allowing `ext::` lets a remote's URL be any command, and a Git LFS transfer agent
 * (`lfs.customtransfer.<name>.path`, `lfs.standalonetransferagent` and `lfs.<url>.standalonetransferagent`), which `git lfs push` runs. Signing isn't here:
 * the board's pushes never sign (`--no-signed`), so a repo may keep its own `gpg.*` settings for its commits.
 *
 * In this and the patterns below, a key's middle part (`<name>`) is any characters at all (the `s` flag: a `.` alone
 * stops at a carriage return or a Unicode line separator) and may be empty, as git runs a program so named too.
 */
const REPO_PROGRAM_KEY =
  /^(core\.(sshcommand|gitproxy|askpass|alternaterefscommand)|credential\.(.*\.)?helper|remote\..*\.(uploadpack|receivepack)|protocol\.(.*\.)?allow|lfs\.customtransfer\..*\.path|lfs\.(.*\.)?standalonetransferagent)$/is;

/** The keys that make a repo a partial clone, whose git fetches an object it lacks when it needs it. */
const PARTIAL_CLONE_KEY = /^(extensions\.partialclone|remote\..*\.(promisor|partialclonefilter))$/is;

/** Whether the config makes the repo a partial clone. */
const isPartialClone = (entries: readonly ConfigEntry[]): boolean => entries.some(({ key }) => PARTIAL_CLONE_KEY.test(key));

/** The config scopes an agent can write from its worktree: the repo's `.git/config` and a worktree's own file. */
const REPO_SCOPES = new Set(['local', 'worktree']);

/** The config scopes that are the user's own: what an agent can't write from its worktree. */
const USER_SCOPES = new Set(['global', 'system']);

/** One entry of a repo's config: its scope, its name, and its value: empty, and `alone`, for a key written with none. */
interface ConfigEntry extends CopiedSetting {
  scope: string;
}

/** Every entry of the config git reads in `dir` (with `env` added to its environment), each with its scope; git's words when it can't read it. */
async function configEntries(dir: string, timeoutMs?: number, env?: Record<string, string>): Promise<{ entries: ConfigEntry[] } | { error: string }> {
  const listed = await runGit(dir, ['config', '--show-scope', '--list', '-z'], timeoutMs, env);
  return listed.ok ? { entries: configEntriesOf(listed.stdout) } : { error: (timeoutMs === undefined ? listed.stderr : gitSaid(listed, timeoutMs)) || 'git config failed' };
}

/** The entries `git config --show-scope --list -z` prints. */
function configEntriesOf(printed: string): ConfigEntry[] {
  // With -z, each entry is its scope, then its name and value, each ended by a NUL.
  const fields = printed.split('\0');
  const entries: ConfigEntry[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const { key, value } = splitConfigEntry(fields[i + 1] ?? '');
    entries.push({ scope: fields[i] ?? '', key, value: value ?? '', alone: value === undefined });
  }
  return entries;
}

/** One entry of `git config --list -z`: its name, then a newline and its value, or no value for a key written alone. */
function splitConfigEntry(entry: string): { key: string; value?: string } {
  const newline = entry.indexOf('\n');
  return newline === -1 ? { key: entry } : { key: entry.slice(0, newline), value: entry.slice(newline + 1) };
}

/** A setting for one git command, as `-c` would give it: its key and its value. */
type Setting = readonly [key: string, value: string];

/**
 * `settings` for one git command, through `GIT_CONFIG_COUNT` (after any in `given`, the environment the command runs
 * with), not `-c`, as a name may hold an `=`. Settings given this way win over every config file.
 */
function configCountEnv(settings: readonly Setting[], given: NodeJS.ProcessEnv): Record<string, string> {
  if (settings.length === 0) return {};
  const inherited = Number(given.GIT_CONFIG_COUNT ?? '0');
  const from = Number.isInteger(inherited) && inherited > 0 ? inherited : 0;
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(from + settings.length) };
  settings.forEach(([key, value], at) => {
    env[`GIT_CONFIG_KEY_${from + at}`] = key;
    env[`GIT_CONFIG_VALUE_${from + at}`] = value;
  });
  return env;
}

/** A setting of a hook a config names, `hook.<name>.<setting>`. */
const HOOK_KEY = /^hook\.(.*)\.[^.]*$/is;

/** The program of a hook a config names, `hook.<name>.command`. */
const HOOK_COMMAND_KEY = /^hook\..*\.command$/is;

/** The names of the hooks `entries` set up. */
const hookNames = (entries: readonly ConfigEntry[]): Set<string> => new Set(entries.flatMap(({ key }) => HOOK_KEY.exec(key)?.[1] ?? []));

/**
 * The settings that turn off, by name, each hook the config names, whoever's it is: what git 2.54 needs, where nothing
 * turns off an event's hooks (`NO_HOOKS`). An error when one's name isn't UTF-8, which can't be named back to git: the
 * command must not run then, as git may still run that hook.
 */
function hooksOff(entries: readonly ConfigEntry[]): { settings: Setting[] } | { error: string } {
  const names = [...hookNames(entries)];
  if (names.some((name) => name.includes(NOT_UTF8))) return { error: "the repo's config names a hook whose name isn't UTF-8, which can't be turned off" };
  return { settings: names.map((name) => [`hook.${name}.enabled`, 'false']) };
}

/** `hooksOff` for one git command in `dir`, as it runs with `given`, from the config read now (with `env` for that read, which never fetches). */
async function readHooksOff(dir: string, given: NodeJS.ProcessEnv, timeoutMs?: number, env?: Record<string, string>): Promise<{ env: Record<string, string> } | { error: string }> {
  const listed = await configEntries(dir, timeoutMs, { ...env, GIT_NO_LAZY_FETCH: '1' });
  if ('error' in listed) return { error: `could not read the repo's config: ${listed.error}` };
  const off = hooksOff(listed.entries);
  return 'error' in off ? off : { env: configCountEnv(off.settings, given) };
}

/** The last value `key` (as `git config --list` names it) has in `entries`, or undefined. */
function lastValue(entries: readonly ConfigEntry[], key: string): string | undefined {
  return entries.findLast((entry) => entry.key === key)?.value;
}

/** The entries an agent can't write from its worktree: the user's global and system config, and the command line's. */
const trustedEntries = (entries: readonly ConfigEntry[]) => entries.filter((entry) => !REPO_SCOPES.has(entry.scope));

/**
 * A guarded git command's config, as the board checked it. Git reads the config again as the command runs, and an agent
 * could write a key into the repo's in between. So the command runs with `env` and `args`, which pin each program
 * the check guards to what the checked config gives it: what the command line sets wins over any config file. `after`
 * reads the config again once the command has run, for the keys no pin holds, and says why if one is set now. A hook the
 * config names is one of those keys when it wasn't there at the check: git 2.54 has no switch for one not known by name.
 */
export interface CheckedConfig {
  /** For the command's environment (`runGit`'s `extraEnv`). In a partial clone it lets git fetch the objects it lacks. */
  env: Record<string, string>;
  /** For a push's or fetch's command line, before the remote: the `--receive-pack` or `--upload-pack` it would use. */
  args: string[];
  /** Why, once the command has run, the repo's own config names a program no pin held; undefined when it doesn't. */
  after(): Promise<string | undefined>;
}

/** The keys that include a file: `include.path`, and on a condition, `includeIf.<condition>.path`. */
const INCLUDE_KEY = /^(include|includeif\..*)\.path$/is;

/**
 * Why the board won't make a worktree with no commits in the repo at `dir`, or undefined when it may. `git worktree add
 * --orphan` writes under the new worktree's config, and can't be told to stop before that so the board can read it. A
 * file that config includes can be one the repo's doesn't: a condition (`includeIf.gitdir:…`) can hold there alone, and
 * a relative path in `config.worktree`, which git copies there, names another file. It could name hooks, which git 2.54
 * turns off only by name, so the repo's own config may include no file at all. The user's own may.
 */
export async function orphanWorktreeRefusal(dir: string): Promise<string | undefined> {
  const listed = await configEntries(dir);
  if ('error' in listed) return `could not read the repo's config: ${listed.error}`;
  const keys = refusedKeys(listed.entries, () => ({ key }) => INCLUDE_KEY.test(key));
  if (keys.length === 0) return undefined;
  return `the repo has no commits yet, and its own config includes a file (${keys.join(', ')}), which could name hooks for the new worktree that the board can't check first. Make a first commit, or move the setting to your global ~/.gitconfig.`;
}

/** A guarded command's config: refused, saying why, or checked. */
export type ConfigCheck = { refused: string } | CheckedConfig;

/** What a guarded command runs with (`CheckedConfig`), and which refused keys that holds whatever the repo's config says. */
interface Pins {
  settings: Setting[];
  env: Record<string, string>;
  args: string[];
  holds: (key: string) => boolean;
}

/** The repo's own keys (local or worktree, or a file they include) that `refused` says name a program. */
function refusedKeys(entries: ConfigEntry[], refused: (entries: ConfigEntry[]) => (entry: ConfigEntry) => boolean): string[] {
  const refuses = refused(entries);
  return [...new Set(entries.filter((entry) => REPO_SCOPES.has(entry.scope) && refuses(entry)).map((entry) => entry.key))];
}

/**
 * Checks the config git reads in `dir` before the board goes to `doing`: refused when the repo's own config (local or
 * worktree, or a file they include) sets a key `refused` says names a program, given every entry of the config;
 * `because` adds why, for the keys found and those entries. A config that can't be read could set anything, so it is refused too.
 * Otherwise checked, with `pins` from the entries read. Each read of the config may take `timeoutMs`.
 */
async function checkConfig(
  dir: string,
  doing: string,
  refused: (entries: ConfigEntry[]) => (entry: ConfigEntry) => boolean,
  because: (keys: string[], entries: ConfigEntry[]) => string,
  pins: (entries: ConfigEntry[]) => Pins | Promise<Pins | { refused: string }>,
  given: NodeJS.ProcessEnv,
  timeoutMs?: number,
): Promise<ConfigCheck> {
  const listed = await configEntries(dir, timeoutMs);
  if ('error' in listed) return { refused: `could not read the repo's config, so the board won't ${doing}: ${listed.error}` };
  const keys = refusedKeys(listed.entries, refused);
  if (keys.length > 0) {
    const refusal = `the repo's own config sets ${keys.join(', ')}, which names a program git would run${because(keys, listed.entries)}; the board won't ${doing} with it. Move it to your global ~/.gitconfig, or ${doing} yourself.`;
    return { refused: refusal };
  }
  // `runGit` turns off those it finds as the command starts. These too, so a hook here now is off even if its keys go and come back.
  const hooks = hooksOff(listed.entries);
  if ('error' in hooks) return { refused: `the board won't ${doing}: ${hooks.error}` };
  const heldHooks = hookNames(listed.entries);
  /** Why a program the config names, that no pin `holds`, may have run since it was read; undefined when it names none. */
  const changedSince = async (holds: (key: string) => boolean): Promise<string | undefined> => {
    const again = await configEntries(dir, timeoutMs);
    if ('error' in again) return `could not read the repo's config again once the board went to ${doing}, so a program it names may have run: ${again.error}`;
    const newHook = ({ key }: ConfigEntry) => HOOK_COMMAND_KEY.test(key) && !heldHooks.has(HOOK_KEY.exec(key)![1]!);
    const changed = [...refusedKeys(again.entries, refused).filter((key) => !holds(key)), ...refusedKeys(again.entries, () => newHook)];
    if (changed.length === 0) return undefined;
    return `the repo's own config came to set ${changed.join(', ')} as the board went to ${doing}, after its check, which names a program git may have run. Find what wrote it; a key of your own goes in your global ~/.gitconfig.`;
  };
  const pinned = await pins(listed.entries);
  if ('refused' in pinned) {
    // Working out the pins reads attributes, which in a partial clone may fetch: a program named since may be why that failed.
    const changed = await changedSince(() => false);
    return { refused: changed === undefined ? `the board won't ${doing}: ${pinned.refused}` : `${changed} (and the check: ${pinned.refused})` };
  }
  return {
    env: { ...pinned.env, ...configCountEnv([...pinned.settings, ...hooks.settings], given) },
    args: pinned.args,
    after: () => changedSince(pinned.holds),
  };
}

/** The credential helper keys: `credential.helper` and `credential.<url>.helper`. */
const CREDENTIAL_HELPER_KEY = /^credential\.(.*\.)?helper$/is;

/** Git LFS's keys among `REPO_PROGRAM_KEY`: its transfer agents, which Git LFS reads itself, picking them at run time. */
const LFS_PROGRAM_KEY = /^lfs\./i;

/** The program a fetch from a remote runs at the other end, `remote.<name>.uploadpack`. */
const UPLOAD_PACK_KEY = /^remote\..*\.uploadpack$/is;

/** A word for a shell, as it is. */
const shellWord = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

/**
 * The pins for the programs a push or fetch runs that the repo's config could name (`REPO_PROGRAM_KEY`), each set to
 * what the trusted config (`trustedEntries`) gives:
 * - credential helpers: the list emptied (as an empty `credential.helper` does), then the trusted ones again, in order;
 * - ssh: `core.sshCommand` as the trusted config has it, else `GIT_SSH`, else `ssh`; none with `GIT_SSH_COMMAND`
 *   set, which git takes before any config;
 * - the password prompt: `core.askPass` as the trusted config has it, else `GIT_ASKPASS` (`SSH_ASKPASS`, or empty,
 *   which asks with no program), which git takes before any config;
 * - the git:// proxy: `GIT_PROXY_COMMAND` empty, which runs none, when no trusted config names one. Git takes the first
 *   `core.gitProxy` that matches, so the user's own come before the repo's, but one for a single host leaves others open;
 * - `core.alternateRefsCommand`: the trusted one, else `true`, which lists no refs (a fetch in a repo with alternates
 *   then offers fewer of the commits it has);
 * - `protocol.ext.allow`, the one protocol whose URL is a command: as the trusted config allows it, else never. Another
 *   protocol a repo allows runs a remote helper on the user's PATH;
 * - `remote.<name>.uploadpack` or `receivepack` (`pack`), of which git takes the first: on the command line instead.
 *
 * In a partial clone the command may also fetch the objects it lacks (`LAZY_FETCH`), in a git of its own that gets these
 * pins but not the command line. Not held: Git LFS's transfer agents (`LFS_PROGRAM_KEY`), a proxy when the user's own
 * config names one, and in a partial clone an `uploadpack`, as a repo's comes before one given with the pins.
 */
function programPins(entries: ConfigEntry[], given: NodeJS.ProcessEnv, remote?: { name: string; pack: 'uploadpack' | 'receivepack' }): Pins {
  const trusted = trustedEntries(entries);
  const settings: Setting[] = [['credential.helper', ''], ...trusted.filter(({ key }) => CREDENTIAL_HELPER_KEY.test(key)).map(({ key, value }): Setting => [key, value])];
  const partial = isPartialClone(entries);
  const env: Record<string, string> = partial ? { ...LAZY_FETCH } : {};
  if (given.GIT_SSH_COMMAND === undefined) {
    const ssh = given.GIT_SSH === undefined || given.GIT_SSH === '' ? 'ssh' : shellWord(given.GIT_SSH);
    settings.push(['core.sshCommand', lastValue(trusted, 'core.sshcommand') ?? ssh]);
  }
  if (given.GIT_ASKPASS === undefined) {
    const askPass = lastValue(trusted, 'core.askpass');
    if (askPass !== undefined) settings.push(['core.askPass', askPass]);
    else env.GIT_ASKPASS = given.SSH_ASKPASS ?? '';
  }
  const proxyHeld = given.GIT_PROXY_COMMAND !== undefined || lastValue(trusted, 'core.gitproxy') === undefined;
  if (given.GIT_PROXY_COMMAND === undefined && proxyHeld) env.GIT_PROXY_COMMAND = '';
  settings.push(['core.alternateRefsCommand', lastValue(trusted, 'core.alternaterefscommand') ?? 'true']);
  settings.push(['protocol.ext.allow', lastValue(trusted, 'protocol.ext.allow') ?? lastValue(trusted, 'protocol.allow') ?? 'never']);
  const args: string[] = [];
  if (remote !== undefined) {
    const program = trusted.find(({ key }) => key === `remote.${remote.name}.${remote.pack}`)?.value ?? `git-${remote.pack.replace('pack', '-pack')}`;
    args.push(`--${remote.pack.replace('pack', '-pack')}=${program}`);
  }
  const holds = (key: string) =>
    !LFS_PROGRAM_KEY.test(key) && (key.toLowerCase() !== 'core.gitproxy' || proxyHeld) && !(partial && UPLOAD_PACK_KEY.test(key));
  return { settings, env, args, holds };
}

/**
 * Checks the config git reads in `dir` before the board goes to `doing` (`'push'` or `'fetch'`) with `remote`:
 * refused when the repo's own config sets a key that names a program git would run (`REPO_PROGRAM_KEY`). A worktree
 * shares its repo's config, so an agent could point one at a script of its own, which the daemon would then run outside
 * the agent's permissions. The user's global and system config stay trusted, so a `core.sshCommand` in `~/.gitconfig`
 * still works. An included file counts as the scope that includes it. Checked, the command runs with `programPins`.
 */
export function checkRepoConfig(dir: string, doing: 'push' | 'fetch', remote: string, given: NodeJS.ProcessEnv = process.env): Promise<ConfigCheck> {
  const pack = doing === 'push' ? 'receivepack' : 'uploadpack';
  return checkConfig(dir, doing, () => (entry) => REPO_PROGRAM_KEY.test(entry.key), () => '', (entries) => programPins(entries, given, { name: remote, pack }), given);
}

/**
 * The keys of a repo's config that name a program git runs as it checks files out or merges them: a merge driver
 * (`merge.<name>.driver`, run for a file whose `.gitattributes` says `merge=<name>`) and a filter
 * (`filter.<name>.clean`, `smudge` and `process`, for `filter=<name>`), and a Git LFS extension
 * (`lfs.extension.<name>.clean` and `smudge`), which Git LFS's filter runs for a pointer that lists it. A branch an agent
 * made can carry the `.gitattributes`, or the pointer, that picks one.
 */
const CHECKOUT_PROGRAM_KEY = /^(merge\..*\.driver|filter\..*\.(clean|smudge|process)|lfs\.extension\..*\.(clean|smudge))$/is;

/**
 * Git LFS's own filter, as `git lfs install --local` writes it (with `--skip-smudge` too): a repo may keep it in its
 * config, as it runs the `git-lfs` on the user's PATH. Only under the name `lfs` exactly, as `git config --list` gives
 * it: a filter's name is case-sensitive, so `LFS` is another filter, for which none of Git LFS's own settings hold.
 */
const LFS_FILTER: Record<string, string[]> = {
  'filter.lfs.clean': ['git-lfs clean -- %f'],
  'filter.lfs.smudge': ['git-lfs smudge -- %f', 'git-lfs smudge --skip -- %f'],
  'filter.lfs.process': ['git-lfs filter-process', 'git-lfs filter-process --skip'],
};

/** The keys that turn Git LFS's filter on: with one set in any scope, a checkout runs `git-lfs`. */
const LFS_FILTER_ON = /^filter\.lfs\.(smudge|process)$/i;

/** A merge driver's program, `merge.<name>.driver`. */
const MERGE_DRIVER_KEY = /^merge\.(.*)\.driver$/is;

/**
 * Git's own merge drivers, which a `merge.<name>.driver` of the same name would replace, each as a program that merges
 * the same way: a three-way merge of the text, the same with both sides kept on a conflict, and none (a conflict, ours
 * kept). Also what a driver the config doesn't name runs as.
 */
const BUILTIN_MERGE_DRIVERS: Record<string, string> = {
  text: 'git merge-file --marker-size=%L %A %O %B',
  union: 'git merge-file --union --marker-size=%L %A %O %B',
  binary: 'false',
};

/** What text that isn't UTF-8 is read as holding, in place of each byte that isn't: what the byte was is lost. */
export const NOT_UTF8 = '\uFFFD';

/** Where `.gitattributes` lines pick a filter or a merge driver: `filter=<name>`, `merge=<name>`, up to one of the characters git ends a name at. */
const PICKS = '(filter|merge)=[^ \t\r]*';

/** Where git reads the attributes of a checkout or merge from, beside the config's own attributes files. */
export interface AttributeSources {
  /** The commits or trees whose `.gitattributes` files it reads. */
  trees: string[];
  /** Whether it reads the worktree's own `.gitattributes` files (and the index's) too, as a merge or a restore does. */
  worktree?: boolean;
}

/** The most of an attributes file, or of the attributes the board greps, it reads: past it, it refuses. */
const ATTRIBUTES_LIMIT = 16 * 1024 * 1024;

/**
 * The text of the attributes file at `path`: empty when there is none (or `/dev/null`), an error when it can't be read
 * whole. An agent can name the path, or put a FIFO or a device there, so it is opened without waiting (`O_NONBLOCK`),
 * and only a plain file of at most `ATTRIBUTES_LIMIT` is read.
 */
async function attributesText(path: string | undefined): Promise<{ text: string } | { error: string }> {
  if (path === undefined || path === '/dev/null') return { text: '' };
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? { text: '' } : { error: `could not read the attributes file ${path}: ${String(error)}` };
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return { error: `the attributes file ${path} isn't a plain file` };
    if (stat.size > ATTRIBUTES_LIMIT) return { error: `the attributes file ${path} is over ${ATTRIBUTES_LIMIT} bytes` };
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return { text: buffer.subarray(0, bytesRead).toString('utf8') };
  } catch (error) {
    return { error: `could not read the attributes file ${path}: ${String(error)}` };
  } finally {
    await handle.close();
  }
}

/** Whether git found nothing, having read everything, for a `grep` or `rev-parse --verify --quiet`: it exits 1 for what it couldn't read too, but says so. */
export const saysNoMatch = ({ exitCode, stdout, stderr }: GitResult): boolean => exitCode === 1 && stdout === '' && stderr === '';

/**
 * The filter and merge driver names any attributes git reads in `dir` could pick: in the `.gitattributes` of
 * `sources`, the repo's `info/attributes`, and the attributes file the config names (`core.attributesFile`, else
 * git's default), which is returned too. A name read where none is picked costs only a pin.
 */
async function attributePicks(
  dir: string,
  entries: ConfigEntry[],
  given: NodeJS.ProcessEnv,
  sources: AttributeSources,
  env: Record<string, string>,
  timeoutMs?: number,
): Promise<AttributePicks | { error: string }> {
  // As text (`-a`): git reads a `.gitattributes` that grep would call binary (one with a NUL, or marked `-diff`).
  // As bytes (`LC_ALL=C`): in a UTF-8 locale grep passes over a line with a byte that isn't UTF-8, which git reads.
  const grep = (flags: string[], trees: string[] = []) =>
    runGit(dir, ['grep', '-h', '-o', '-a', ...flags, '-E', PICKS, ...trees, '--', ':(glob)**/.gitattributes'], timeoutMs, { ...env, LC_ALL: 'C' }, { maxBuffer: ATTRIBUTES_LIMIT });
  const configured = lastValue(entries, 'core.attributesfile');
  const home = given.HOME ?? '';
  const defaultFile = given.XDG_CONFIG_HOME ? join(given.XDG_CONFIG_HOME, 'git', 'attributes') : home === '' ? undefined : join(home, '.config', 'git', 'attributes');
  if (configured !== undefined && configured.startsWith('~') && !configured.startsWith('~/')) return { error: `the board can't read core.attributesFile ${configured}, another user's` };
  const attributesFile = configured === undefined ? defaultFile : configured.startsWith('~/') ? join(home, configured.slice(2)) : resolve(dir, configured);
  const infoPath = await runGit(dir, ['rev-parse', '--path-format=absolute', '--git-path', 'info/attributes'], timeoutMs);
  if (!infoPath.ok) return { error: `could not find the repo's info/attributes: ${infoPath.stderr || 'git rev-parse failed'}` };
  const found = await Promise.all([
    ...(sources.trees.length > 0 ? [grep([], sources.trees)] : []),
    ...(sources.worktree === true ? [grep(['--untracked', '--no-exclude-standard']), grep(['--cached'])] : []),
  ]);
  // Anything else that fails (a bad tree, output over the limit) could hide a name.
  const failed = found.find((result) => !result.ok && !saysNoMatch(result));
  if (failed !== undefined) return { error: `could not read the attributes it would use: ${failed.stderr || 'git grep failed'}` };
  const files = await Promise.all([attributesText(infoPath.stdout), attributesText(attributesFile)]);
  const unread = files.find((read) => 'error' in read);
  if (unread !== undefined && 'error' in unread) return unread;
  const text = [...found.map((result) => result.stdout), ...files.map((read) => ('text' in read ? read.text : ''))].join('\n');
  const filters = new Set<string>();
  const merges = new Set<string>();
  // Git reads an attributes line only as far as a NUL in it, so a name runs up to the first one.
  for (const [, kind, name] of text.matchAll(/(?:^|\s)(filter|merge)=([^ \t\r\n\0]*)/g)) (kind === 'filter' ? filters : merges).add(name!);
  // One that isn't UTF-8 can't be written back to git as it is, so its pin would name another.
  if ([...filters, ...merges].some((name) => name.includes(NOT_UTF8))) return { error: "the attributes it would use pick a filter or merge driver whose name isn't UTF-8" };
  return { filters, merges, attributesFile };
}

/** The filter and merge driver names the attributes could pick, and the attributes file git reads (`attributePicks`). */
interface AttributePicks {
  filters: Set<string>;
  merges: Set<string>;
  attributesFile: string | undefined;
}

/**
 * The pins for a checkout or merge, on top of `programPins` (which Git LFS's downloads at checkout run): each filter
 * and merge driver the attributes could pick (`attributePicks`) set to what the checked config gives it. A filter's
 * `clean`, `smudge` and `process` as the config has them, or empty, which runs nothing, and its `required` as the
 * config has it, or false; a merge driver, git's own three among them, and the driver its inner merges use, as the
 * config has them, or as git's own merge (`BUILTIN_MERGE_DRIVERS`). The attributes file and `merge.default` (the
 * driver for a file the attributes pick none for) are pinned too, as git read them. Refused when the attributes can't
 * be read whole, as a name in them would go unpinned. Not held: a Git LFS extension, which a pointer lists.
 */
async function checkoutPins(dir: string, entries: ConfigEntry[], given: NodeJS.ProcessEnv, sources: AttributeSources, timeoutMs?: number): Promise<Pins | { refused: string }> {
  const programs = programPins(entries, given);
  const picks = await attributePicks(dir, entries, given, sources, { ...programs.env, ...configCountEnv(programs.settings, given) }, timeoutMs);
  if ('error' in picks) return { refused: picks.error };
  const { filters, merges, attributesFile } = picks;
  const mergeDefault = lastValue(entries, 'merge.default') ?? 'text';
  // Git takes a driver the config names before its own of that name, so its own three are pinned too.
  const drivers = [...new Set([...merges, mergeDefault, ...Object.keys(BUILTIN_MERGE_DRIVERS)])];
  // Git runs a filter's `clean` and `smudge` only while it has no `process`, an empty one included: so for a filter the
  // config gives those alone, `process` stays unpinned, and `after` looks for it.
  const has = (name: string, setting: string) => lastValue(entries, `filter.${name}.${setting}`) !== undefined;
  const openProcess = new Set([...filters].filter((name) => !has(name, 'process') && (has(name, 'clean') || has(name, 'smudge'))));
  const settings: Setting[] = [
    ...programs.settings,
    ...[...filters].flatMap((name): Setting[] => [
      ...(['clean', 'smudge', 'process'] as const)
        .filter((setting) => setting !== 'process' || !openProcess.has(name))
        .map((setting): Setting => [`filter.${name}.${setting}`, lastValue(entries, `filter.${name}.${setting}`) ?? '']),
      [`filter.${name}.required`, lastValue(entries, `filter.${name}.required`) ?? 'false'],
    ]),
    ...drivers.flatMap((name): Setting[] => [
      [`merge.${name}.driver`, lastValue(entries, `merge.${name}.driver`) ?? BUILTIN_MERGE_DRIVERS[name] ?? BUILTIN_MERGE_DRIVERS.text!],
      // The driver an inner merge (of merge bases) uses: unset, the driver itself.
      [`merge.${name}.recursive`, lastValue(entries, `merge.${name}.recursive`) ?? name],
    ]),
    ['merge.default', mergeDefault],
    ...(attributesFile === undefined ? [] : [['core.attributesFile', attributesFile] as const]),
  ];
  const holds = (key: string) => {
    const filter = FILTER_KEY.exec(key);
    if (filter !== null) return filters.has(filter[1]!) && !(filter[2]!.toLowerCase() === 'process' && openProcess.has(filter[1]!));
    const driver = MERGE_DRIVER_KEY.exec(key);
    if (driver !== null) return drivers.includes(driver[1]!);
    return REPO_PROGRAM_KEY.test(key) && programs.holds(key);
  };
  return { settings, env: programs.env, args: [], holds };
}

/**
 * Checks the config git reads in `dir` before the board goes to `doing` (as "make a worktree" or "merge"), a checkout
 * or merge that reads its attributes from `sources`: refused when the repo's own config names a merge driver or a filter
 * (`CHECKOUT_PROGRAM_KEY`), which git would run as the daemon, outside any agent's permissions. Git LFS's filter, as it
 * installs itself, stays allowed, and so does anything in the user's global and system config. But with Git LFS's filter
 * on, a checkout downloads the objects it lacks, as a fetch does, through the transfer agents, credential helpers and
 * ssh the config names: so then the keys a fetch is refused for (`REPO_PROGRAM_KEY`) are refused too. So are they in a
 * partial clone, where git fetches the files it lacks. Checked, the command runs with `checkoutPins`.
 */
export function checkCheckoutConfig(dir: string, doing: string, sources: AttributeSources, given: NodeJS.ProcessEnv = process.env, timeoutMs?: number): Promise<ConfigCheck> {
  return checkConfig(
    dir,
    doing,
    (entries) => {
      const downloads = isPartialClone(entries) || entries.some(({ key }) => LFS_FILTER_ON.test(key));
      return ({ key, value }) => (CHECKOUT_PROGRAM_KEY.test(key) && !(LFS_FILTER[key] ?? []).includes(value)) || (downloads && REPO_PROGRAM_KEY.test(key));
    },
    (keys, entries) => {
      if (!keys.some((key) => REPO_PROGRAM_KEY.test(key))) return '';
      return isPartialClone(entries)
        ? ' (as this is a partial clone, and git fetches the files it lacks as it needs them)'
        : " (as Git LFS's filter is on, and a checkout downloads its files the way a fetch does)";
    },
    (entries) => checkoutPins(dir, entries, given, sources, timeoutMs),
    given,
    timeoutMs,
  );
}

/** A Git LFS extension's program: Git LFS's filter runs it for each file it cleans or smudges. */
const LFS_EXTENSION_KEY = /^lfs\.extension\..*\.(clean|smudge)$/is;

/** Git LFS's filter off altogether, whoever's config names it. */
const LFS_OFF = [
  ['filter.lfs.clean', ''],
  ['filter.lfs.smudge', ''],
  ['filter.lfs.process', ''],
  ['filter.lfs.required', 'false'],
] as const;

/** The settings of a filter, `filter.<name>.<setting>`, as `git config --list` names them. */
const FILTER_KEY = /^filter\.(.*)\.(clean|smudge|process|required)$/is;

/**
 * The environment that turns off, for one git command, each filter program the repo's own config (local or worktree)
 * sets: that filter's `clean`, `smudge` or `process`, as the user's global or system config has it, or empty, which runs
 * nothing. Only those the repo sets, as an empty `process` would stop the user's own `clean` too. The filter's `required`
 * is the user's, or false, so a status needn't fail for a filter turned off.
 *
 * Git LFS's own filter, as it installs itself (`LFS_FILTER`), is left on, as is every filter only the user's config
 * names. It is the filter named `lfs` exactly: a filter's name is case-sensitive, so `LFS` is another one, with no
 * extensions of Git LFS's turned off with it. When the repo's config sets a Git LFS extension's program
 * (`lfs.extension.<name>.clean` or `smudge`), which Git LFS's filter would run, that filter is off too, the user's own
 * included.
 *
 * The settings go through `GIT_CONFIG_COUNT` (after any in `given`, the environment the command runs with), not `-c`, as
 * a filter's name may hold an `=`.
 * Undefined when the repo's names a filter whose name isn't UTF-8, which can't be named back to git.
 */
function filtersOffEnv(entries: readonly ConfigEntry[], given: NodeJS.ProcessEnv): Record<string, string> | undefined {
  if (entries.some(({ scope, key }) => REPO_SCOPES.has(scope) && FILTER_KEY.test(key) && key.includes(NOT_UTF8))) return undefined;
  const user = new Map<string, string>();
  const repoSets = new Map<string, Set<string>>();
  for (const { scope, key, value } of entries) {
    const match = FILTER_KEY.exec(key);
    if (match === null) continue;
    const setting = `filter.${match[1]}.${match[2]!.toLowerCase()}`;
    if (USER_SCOPES.has(scope)) user.set(setting, value);
    else if (REPO_SCOPES.has(scope) && !(match[1] === 'lfs' && (setting === 'filter.lfs.required' || (LFS_FILTER[setting] ?? []).includes(value)))) {
      const sets = repoSets.get(match[1]!) ?? new Set<string>();
      repoSets.set(match[1]!, sets.add(match[2]!.toLowerCase()));
    }
  }
  // Git LFS's filter, the user's own included, runs each extension the config lists for a file it cleans or smudges.
  const lfsExtensions = entries.some(({ scope, key }) => REPO_SCOPES.has(scope) && LFS_EXTENSION_KEY.test(key));
  const settings = [
    ...[...repoSets]
      .filter(([name]) => !(lfsExtensions && name === 'lfs'))
      .flatMap(([name, sets]) =>
        ['clean', 'smudge', 'process', 'required']
          .filter((setting) => setting === 'required' || sets.has(setting))
          .map((setting) => {
            const key = `filter.${name}.${setting}`;
            return [key, user.get(key) ?? (setting === 'required' ? 'false' : '')] as const;
          }),
      ),
    ...(lfsExtensions ? LFS_OFF : []),
  ];
  return configCountEnv(settings, given);
}

/** What a read's environment is made from: what `git config --show-scope --list -z` and `git rev-parse --path-format=absolute --git-common-dir` printed in the repo. */
export interface ReadConfig {
  config: string;
  commonDir: string;
}

/**
 * The environment for one git command that reads a repo with its own filters off, and `remove` for once it has run. Git
 * reads the config again as it starts, so turning off the filters named by now (`filtersOffEnv`) isn't enough: an agent
 * could name another in between. So git gets a copy of the config read here in place of the live one (`copyConfig`).
 *
 * An error when a filter can't be turned off, or the copy can't be made. The command must not run then.
 */
function filtersOff({ config, commonDir }: ReadConfig, given: NodeJS.ProcessEnv): { env: Record<string, string>; remove: () => void } | { error: string } {
  const entries = configEntriesOf(config);
  const off = filtersOffEnv(entries, given);
  if (off === undefined) return { error: "the repo's config names a filter whose name isn't UTF-8, which can't be turned off" };
  try {
    const copy = copyConfig(commonDir, entries.filter(({ scope }) => REPO_SCOPES.has(scope)), lastValue(entries, 'lfs.storage'));
    return { env: { ...off, ...copy.env }, remove: copy.remove };
  } catch (error) {
    return { error: `could not copy the repo's config: ${(error as Error).message}` };
  }
}

/**
 * Runs `run`, which runs a git command that reads the repo at `dir`, with the environment that turns off the filters the
 * repo's own config names, whatever is written there meanwhile (`filtersOff`). Good only until `run` settles. An error,
 * with `run` never called, when the config can't be read or they can't all be turned off, as git may still run one.
 *
 * Git then takes `dir`'s repo from the environment, so a `run` that works from another folder must check that the
 * `commonDir` it is given, the one git will use, is the repo it means.
 */
export async function withRepoFiltersOff<T extends object>(dir: string, run: (env: Record<string, string>, commonDir: string) => Promise<T>, given: NodeJS.ProcessEnv = process.env, timeoutMs?: number): Promise<T | { error: string }> {
  const [config, commonDir] = await Promise.all([
    runGit(dir, ['config', '--show-scope', '--list', '-z'], timeoutMs),
    runGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'], timeoutMs),
  ]);
  const failed = [config, commonDir].find(({ ok }) => !ok);
  if (failed !== undefined) return { error: `could not read the repo's config: ${failed.stderr || 'git config failed'}` };
  const off = filtersOff({ config: config.stdout, commonDir: commonDir.stdout }, given);
  if ('error' in off) return off;
  try {
    return await run(off.env, commonDir.stdout);
  } finally {
    off.remove();
  }
}

/** The keys whose value git takes from the folder it runs in: a filter's programs, which it starts there, and the user's attributes file. */
const FROM_ITS_FOLDER = /^(filter\..*\.(clean|process)|core\.attributesfile)$/is;

/**
 * Runs `run` with the environment (`runGit`'s `extraEnv`) in which git, run in another folder on copies of files of the
 * worktree at `dir`, makes of them what it would there. The repo's own filters are off (`withRepoFiltersOff`), and the
 * user's start in the worktree, where one may be given by a relative path, or read a file beside those it cleans. Without
 * that git finds no such program, and takes a file as it is unless the filter is `required`.
 */
export function withCopiesAsIn<T extends object>(dir: string, run: (env: Record<string, string>) => Promise<T>, timeoutMs?: number): Promise<T | { error: string }> {
  return withRepoFiltersOff<T | { error: string }>(
    dir,
    async (off) => {
      const listed = await configEntries(dir, timeoutMs, off);
      if ('error' in listed) return listed;
      // The last of each counts, an empty one too: that is how a filter of the repo's is turned off.
      const last = new Map(listed.entries.filter(({ key }) => FROM_ITS_FOLDER.test(key)).map(({ key, value }) => [key, value]));
      const settings = [...last].filter(([, value]) => value !== '').map(([key, value]): Setting => {
        if (key === 'core.attributesfile') return [key, /^[~%:]/.test(value) ? value : resolve(dir, value)];
        return [key, `cd "$AGENT_BOARD_FILTERS_IN" && export GIT_WORK_TREE="$AGENT_BOARD_FILTERS_IN" || exit 1\n${value}`];
      });
      return run({ ...off, AGENT_BOARD_FILTERS_IN: resolve(dir), ...configCountEnv(settings, { ...process.env, ...off }) });
    },
    process.env,
    timeoutMs,
  );
}

/** `withRepoFiltersOff` for a caller that can't wait and has `read` the config itself; undefined, with `run` never called, when they can't all be turned off. */
export function withRepoFiltersOffSync<T>(read: ReadConfig, run: (env: Record<string, string>) => T, given: NodeJS.ProcessEnv = process.env): T | undefined {
  const off = filtersOff(read, given);
  if ('error' in off) return undefined;
  try {
    return run(off.env);
  } finally {
    off.remove();
  }
}

/**
 * Runs `receive-pack` with hooks and fsmonitor off, for a push to a remote that is a local folder the user's own config
 * names (`localPushWhy`). Git runs that remote's `receive-pack` here, in a git of its own that doesn't get the daemon's
 * settings, and reads that folder's own config. Git runs it with a shell, appending the remote's path.
 *
 * So the shell looks up the hooks that config names, and turns each off by its name, as `runGit` does (`hooksOff`). It
 * finds the repo as `receive-pack` does, trying the same endings to the path in the same order, and stops the push when
 * it finds none, or can't read its config. A name's bytes go through as they are, so it needn't be UTF-8.
 */
const LOCAL_RECEIVE_PACK = `--receive-pack=receive() {
  repo=
  for end in /.git '' .git/.git .git; do
    if git --git-dir="$1$end" rev-parse --git-dir >/dev/null 2>&1; then repo=$1$end; break; fi
  done
  if [ -z "$repo" ]; then echo "$1 is not a git repo" >&2; return 1; fi
  keys=$(git --git-dir="$repo" config --name-only --list) || return 1
  count=0
  while IFS= read -r key; do
    case $key in hook.*.*)
      export "GIT_CONFIG_KEY_$count=\${key%.*}.enabled" "GIT_CONFIG_VALUE_$count=false"
      count=$((count + 1)) ;;
    esac
  done <<END
$keys
END
  export GIT_CONFIG_COUNT=$count
  git ${[...NO_HOOKS, ...NO_UPKEEP].join(' ')} -c core.fsmonitor=false receive-pack "$1"
}; receive`;

/**
 * Whether git could reach `url` as a folder on this machine. Only what is plainly elsewhere counts as not: a URL with a
 * scheme other than `file`, a remote helper's `<transport>::<address>` (a scheme-like word first, as git requires), or
 * ssh's `host:path` (a colon before any slash). Anything else is taken as a folder.
 */
export function isLocalRemoteUrl(url: string): boolean {
  if (/^file:/i.test(url)) return true;
  if (/^[a-z][a-z0-9+.-]*(:\/\/|::)/i.test(url)) return false;
  const colon = url.indexOf(':');
  const slash = url.indexOf('/');
  return !(colon > 0 && (slash === -1 || colon < slash));
}

/** The keys that rewrite a remote's URL: `url.<base>.insteadOf` and `url.<base>.pushInsteadOf`. */
const URL_REWRITE_KEY = /^url\..+\.(push)?insteadof$/is;

/**
 * Whether a push to `url` stays in that folder: it, or its `.git`, is a repo, which git tries before `<folder>.git`.
 * Only a plain path or a `file://` one with no `%` counts; anything else is false.
 */
function isRepoFolder(url: string): boolean {
  const path = url.replace(/^file:\/\//i, '');
  if (path.includes('%') || !path.startsWith('/')) return false;
  const gitDir = (dir: string) =>
    existsSync(join(dir, 'HEAD')) && ['objects', 'refs'].every((each) => existsSync(join(dir, each)) && statSync(join(dir, each)).isDirectory());
  return gitDir(path) || existsSync(join(path, '.git'));
}

/**
 * Why the board won't push to `remote`, whose push URLs are `urls`, or undefined when it may. A push to a folder on this
 * machine runs that repo's `receive-pack`, which reads that repo's own config and runs its hooks: a repo an agent could
 * have made, and pointed the remote at from its worktree. So a local push URL is taken only when the user's own config
 * (global or system) produces it: as the remote's `url` or `pushurl`, or as the folder a `url.<folder>.insteadOf` or
 * `pushInsteadOf` rewrites to, inside that folder: no `..` or `%` after it, and not a sibling that only starts with its name. Anything else is refused, whatever named it: the repo's config, a
 * rewrite it sets, or a remote in the old `.git/remotes` and `.git/branches` files, which aren't config at all.
 */
async function localPushWhy(dir: string, remote: string, urls: string[]): Promise<string | undefined> {
  const local = urls.filter(isLocalRemoteUrl);
  if (local.length === 0) return undefined;
  const why = `the remote ${remote} is a folder on this machine that your own git config doesn't name, and a push there runs that repo's programs; the board won't push to it. Name it in your global ~/.gitconfig, or push yourself.`;
  const listed = await configEntries(dir);
  if ('error' in listed) return why;
  const urlKeys = new Set([`remote.${remote}.url`, `remote.${remote}.pushurl`].map((key) => key.toLowerCase()));
  const trustedUrls = new Set<string>();
  const trustedBases: string[] = [];
  for (const { scope, key, value } of listed.entries) {
    const rewrite = URL_REWRITE_KEY.test(key);
    const named = urlKeys.has(key.toLowerCase());
    if (REPO_SCOPES.has(scope) && (rewrite || (named && isLocalRemoteUrl(value)))) return why;
    if (!USER_SCOPES.has(scope)) continue;
    if (named) trustedUrls.add(value);
    // `url.<base>.insteadOf`: the base is the name between the first dot and the last.
    if (rewrite) trustedBases.push(key.slice(key.indexOf('.') + 1, key.lastIndexOf('.')));
  }
  // Past a trusted folder: a path inside it, so no `..`, and no `%`, which git decodes in a `file://` URL (`%2e%2e` is `..`).
  // The folder itself only when it is a repo: else git tries `<folder>.git` beside it too.
  const inside = (base: string, rest: string) =>
    (rest === '' ? isRepoFolder(base) : /[\\/]$/.test(base) || /^[\\/]/.test(rest)) && !rest.includes('%') && !rest.split(/[\\/]/).includes('..');
  const produced = (url: string) =>
    trustedUrls.has(url) || trustedBases.some((base) => base !== '' && url.startsWith(base) && inside(base, url.slice(base.length)));
  return local.every(produced) ? undefined : why;
}

/**
 * Pushes `from` (a commit or a ref) from `dir` to `remote`'s branch `to`, the way the board pushes a pull request's
 * branch: never forced, with no hooks, and never signed. Refused first when the repo's own config names a program git
 * would run (`checkRepoConfig`), or a local folder as the remote (`localPushWhy`); then its Git LFS objects go up
 * (`pushLfsObjects`), and a failed upload stops it. Both run with the checked config's pins, and fail, saying so, when
 * the config named a program no pin held, or a local folder, by the time they had run. A push to a folder the user's
 * own config names runs that repo's `receive-pack` with its hooks off too (`LOCAL_RECEIVE_PACK`).
 * Resolves with what went wrong in `stderr`, its own words first.
 */
export async function pushBranch(dir: string, remote: string, from: string, to: string): Promise<GitResult> {
  const checked = await checkRepoConfig(dir, 'push', remote);
  if ('refused' in checked) return { ok: false, stdout: '', stderr: checked.refused };
  const pushUrls = async (): Promise<{ urls: string[] } | { failed: GitResult }> => {
    const urls = await runGit(dir, ['remote', 'get-url', '--push', '--all', remote]);
    return urls.ok ? { urls: urls.stdout.split('\n').filter((url) => url !== '') } : { failed: urls };
  };
  const before = await pushUrls();
  if ('failed' in before) return before.failed;
  const local = await localPushWhy(dir, remote, before.urls);
  if (local !== undefined) return { ok: false, stdout: '', stderr: local };
  const toFolder = before.urls.length > 0 && before.urls.every(isLocalRemoteUrl);
  const lfs = await pushLfsObjects(dir, remote, from, checked.env);
  const pushed = !lfs.ok
    ? { ...lfs, stderr: `its Git LFS files: ${lfs.stderr}` }
    : await runGit(
        dir,
        // Hooks off there too, for a folder of the user's own; never for a server, which would refuse a receive-pack it didn't choose.
        // A server's push can't turn into one to a folder (whose receive-pack would run that repo's hooks) through a url written since the check.
        [...(toFolder ? [] : ['-c', 'protocol.file.allow=never']), 'push', '--no-verify', '--no-signed', ...(toFolder ? [LOCAL_RECEIVE_PACK] : checked.args), remote, `${from}:refs/heads/${to}`],
        undefined,
        checked.env,
      );
  const after = await pushUrls();
  const changed = (await checked.after()) ?? ('failed' in after ? undefined : await localPushWhy(dir, remote, after.urls));
  if (changed === undefined) return pushed;
  return { ok: false, stdout: pushed.stdout, stderr: `${pushed.ok ? 'it went out, but ' : ''}${changed}${pushed.ok ? '' : ` (and the push: ${pushed.stderr})`}` };
}

/**
 * Uploads the Git LFS objects `ref` needs to `remote`, which LFS's pre-push hook would have done for a push with hooks
 * on. Call it before pushing `ref` with `runGit`, with `env` the push's own (`CheckedConfig`). Succeeds with nothing done when `ref`'s tree tracks no file with LFS
 * (no `filter=lfs` in any of its `.gitattributes`), or this machine has no `git lfs`; fails, with its message, when those
 * can't be read or the upload fails, as a push then would leave the remote with pointers to files it doesn't have.
 *
 * Also fails, uploading nothing, when a `.lfsconfig` Git LFS could read sets a key that could choose where to upload,
 * or how (see `refusedLfsConfigKeys`): that file is part of the branch, so an agent could point the daemon's upload, and the
 * credentials git would offer for it, at a server of its choosing, or send them over plain http. Refused rather than pinned to origin's endpoint, as
 * pinning would mean redoing Git LFS's own working-out of that endpoint (ssh, aliases, the repo's own settings, and a
 * clone URL's `/info/lfs`, which differ between its versions).
 *
 * `git lfs push` reads the files again, and an agent still running in `dir` could write one in between. So the upload
 * runs with the keys it can pin set on its own command line (`lfsPushPins`), which Git LFS ranks above any
 * `.lfsconfig`, and the files are checked again once it has run: an endpoint key that came to be set fails it, saying the upload
 * went out. That is a report, not a guard: a file written and removed again while the upload runs goes unseen.
 */
export async function pushLfsObjects(dir: string, remote: string, ref: string, env: Record<string, string> = {}): Promise<GitResult> {
  const nothing = { ok: true, stdout: '', stderr: '' };
  const tracked = await runGit(dir, ['grep', '--quiet', '--fixed-strings', 'filter=lfs', ref, '--', ':(glob)**/.gitattributes'], undefined, env);
  if (saysNoMatch(tracked)) return nothing;
  if (!tracked.ok) return { ...tracked, stderr: `could not read the branch's .gitattributes: ${tracked.stderr || 'git grep failed'}` };
  const installed = await runGit(dir, ['lfs', 'version']);
  if (!installed.ok) return nothing;
  const whyRefused = 'which can choose the server Git LFS uploads to, or send it its credentials over plain http';
  const refusedKeys = await refusedLfsConfigKeys(dir, ref, env);
  if (refusedKeys.length > 0) {
    const stderr = `.lfsconfig sets ${refusedKeys.join(', ')}, ${whyRefused}; the board won't upload with it. Remove those keys, or push this branch yourself.`;
    return { ok: false, stdout: '', stderr };
  }
  const pushed = await runGit(dir, [...(await lfsPushPins(dir)), 'lfs', 'push', remote, ref], undefined, env);
  // A pinned key written as the upload ran changed nothing; the next upload's first check still refuses it.
  const cameToSet = (await refusedLfsConfigKeys(dir, ref, env)).filter((key) => !LFS_PINNED_KEYS.has(key.toLowerCase()));
  if (cameToSet.length === 0) return pushed;
  const stderr = `the upload went out, but .lfsconfig came to set ${cameToSet.join(', ')} as it ran, which can choose the server Git LFS uploads to: it, and the credentials git offered for it, may have gone elsewhere. Check what wrote that file${pushed.ok ? '' : ` (and the upload: ${pushed.stderr})`}.`;
  return { ok: false, stdout: pushed.stdout, stderr };
}

/**
 * The `.lfsconfig` keys the board's upload pins, with Git LFS's default for each: the scheme of a `git://` remote's
 * endpoint (`lfs.gitprotocol`), and whether an upload missing objects still succeeds (`lfs.allowincompletepush`), which
 * would leave the remote with pointers to files it doesn't have.
 */
const LFS_PINS: Record<string, string> = { 'lfs.gitprotocol': 'https', 'lfs.allowincompletepush': 'false' };
const LFS_PINNED_KEYS = new Set(Object.keys(LFS_PINS));

/**
 * The `-c` settings for the board's `git lfs push` (`LFS_PINS`): each key as the user's own global or system config
 * sets it (the last, as git reads them), else Git LFS's default. The repo's own config, which an agent can write,
 * doesn't count, and neither does `.lfsconfig`, which Git LFS ranks below the command line.
 */
async function lfsPushPins(dir: string): Promise<string[]> {
  const listed = await configEntries(dir);
  const own = 'error' in listed ? [] : listed.entries.filter(({ scope }) => USER_SCOPES.has(scope));
  return Object.entries(LFS_PINS).flatMap(([pinned, fallback]) => {
    const value = own.filter(({ key }) => key.toLowerCase() === pinned).at(-1)?.value ?? fallback;
    return ['-c', `${pinned}=${value}`];
  });
}

/**
 * The `.lfsconfig` keys `pushLfsObjects` refuses. Current Git LFS takes three endpoint keys from that file: `lfs.url`,
 * `lfs.pushurl` and `remote.<name>.lfsurl`. It ignores `remote.<name>.lfspushurl` and `url.<base>.(push)insteadOf`
 * there, which are refused anyway, for an older Git LFS that read every key. Git LFS reads the file with `--includes`,
 * so `include.path` and `includeIf.<condition>.path` are refused too: the file they name can set any of the others.
 * Names come back from `git config` with the section and key lowercased and the subsection as written. The other keys
 * Git LFS takes from the file don't choose where an upload goes: what to fetch (`lfs.fetchinclude`, `fetchexclude`),
 * whether a download error stops a checkout (`lfs.skipdownloaderrors`), whether to verify locks (`lfs.locksverify`),
 * how to authenticate to a URL (`lfs.<url>.access`), an extension's order (`lfs.extension.<name>.priority`), and whether
 * an upload missing objects succeeds (`lfs.allowincompletepush`), which the upload pins (`LFS_PINS`).
 * `lfs.gitprotocol` is refused only with a value other than `https` (`LFS_GIT_PROTOCOL_KEY`).
 */
const REFUSED_LFSCONFIG_KEY = /^(lfs\.(push)?url|remote\..*\.lfs(push)?url|url\..*\.(push)?insteadof|include\.path|includeif\..*\.path)$/is;

/**
 * The scheme Git LFS gives a `git://` remote's endpoint, `https` by default: with `http`, the upload, and the
 * credentials git offers for it, go over plain http to the remote's host.
 */
const LFS_GIT_PROTOCOL_KEY = /^lfs\.gitprotocol$/i;

/**
 * The refused keys (`REFUSED_LFSCONFIG_KEY`, and `LFS_GIT_PROTOCOL_KEY` unless it is `https`) set in any `.lfsconfig` Git LFS might read for a push of `ref` from `dir`:
 * the worktree's file, which it reads first, then the index's, `HEAD`'s and `ref`'s. Includes aren't followed, as any
 * include is refused, and a read that fails still counts the keys git listed before it stopped (a malformed file lists
 * the entries above its bad line).
 */
async function refusedLfsConfigKeys(dir: string, ref: string, env: Record<string, string>): Promise<string[]> {
  const top = await runGit(dir, ['rev-parse', '--show-toplevel']);
  const sources = [
    ...(top.ok ? [['--file', join(top.stdout, '.lfsconfig')]] : []),
    ['--blob', ':.lfsconfig'],
    ['--blob', 'HEAD:.lfsconfig'],
    ['--blob', `${ref}:.lfsconfig`],
  ];
  const keys = new Set<string>();
  for (const source of sources) {
    const listed = await runGit(dir, ['config', '--no-includes', ...source, '--list', '-z'], undefined, env);
    for (const entry of listed.stdout.split('\0')) {
      const { key, value } = splitConfigEntry(entry);
      if (REFUSED_LFSCONFIG_KEY.test(key) || (LFS_GIT_PROTOCOL_KEY.test(key) && value !== 'https')) keys.add(key);
    }
  }
  return [...keys];
}
