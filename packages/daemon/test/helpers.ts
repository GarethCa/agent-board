import { execFileSync, spawn } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { chmodSync, closeSync, constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, expect, onTestFinished, vi } from 'vitest';
import { fakeHarnessEnv, McpClient, type FakeScenario } from '@agent-board/fake-harness';
import { createMemoryCredentialStore } from '@agent-board/tracker/testing';
import { createAccounts, type Accounts } from '../src/accounts.ts';
import { startDaemon, type Daemon, type DaemonOptions } from '../src/daemon.ts';
import { connectDaemon, DAEMON_RETRY, DaemonRpcError, type DaemonClient } from '../src/client.ts';
import { runBoardCommand } from '../src/board-cli.ts';
import { openBoardSession } from '../src/board-ops.ts';
import { BOARD_SESSION_ENV, BOARD_SOCKET_ENV, BOARD_TOKEN_ENV, BOARD_ZONE_ENV } from '../src/board-env.ts';
import { HOOK_TOKEN_ENV, HOOK_URL_ENV, type CliLauncher } from '../src/hook-forwarder.ts';
import { hashToken } from '../src/tokens.ts';
import { migrate } from '../src/migrate.ts';
import type { Agent, AgentUpdatedEvent, DaemonEvent, HookEvent } from '../src/protocol.ts';
import { AGENT_TILE_SIZE, type Rect } from '../src/board-layout.ts';
import { daemonPaths } from '../src/paths.ts';
import { createIntakeStore } from '../src/intake-flows.ts';
import { createFakeClock } from './fake-clock.ts';

/** What an agent's tile takes up on the board. */
export const tileOf = (agent: Pick<Agent, 'position'>): Rect => ({ ...agent.position!, ...AGENT_TILE_SIZE });

/**
 * Makes the CLI and MCP sessions give up on a missing daemon at once, for the rest of the test, rather than wait out
 * their retry budget: for a test where none will come.
 */
export function retryNone(): void {
  const saved = { ...DAEMON_RETRY };
  DAEMON_RETRY.budgetMs = 0;
  onTestFinished(() => void Object.assign(DAEMON_RETRY, saved));
}

/**
 * The daemons this test started. A test's cleanups run last registered first, so a folder made after its daemon would
 * otherwise go while the daemon's agents, terminals and git still write in it: each folder waits for these to stop.
 */
const liveDaemons = new Set<Daemon>();

/** Removes `dir` when the test ends, once this test's daemons have stopped. */
function removeWhenFinished(dir: string): void {
  onTestFinished(async () => {
    // Settled, not all: a daemon whose stop fails is reported by its own cleanup, and the folder still goes.
    await Promise.allSettled([...liveDaemons].map((daemon) => daemon.stop()));
    // A child a stopped daemon killed may still be exiting, and write as it goes.
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
}

/** A fresh data dir, removed when the test ends. */
export function tempDataDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ab-daemon-')));
  removeWhenFinished(dir);
  return dir;
}

/**
 * Runs the hook forwarder from source, as the hook shim does in tests. The shim passes `hook codex`, which this
 * entry ignores.
 */
export const TEST_HOOK_FORWARDER: CliLauncher = {
  command: process.execPath,
  args: ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../src/hook-main.ts', import.meta.url))],
};

/** Runs the whole `agent-board` CLI from source, as the CLI launcher sessions find on their PATH does in tests. */
export const TEST_CLI_LAUNCHER: CliLauncher = {
  command: process.execPath,
  args: ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../src/cli-main.ts', import.meta.url))],
};

/**
 * Makes this test run as if inside an agent of a live board: `process.env` gets the session variables a board hands
 * its agents, pointing at a sentinel hook ingress and socket that record every call they get. Restored, and
 * the sentinels closed, when the test ends. A hermetic test leaves `hits` empty.
 */
export async function enclosingBoard(): Promise<{ hits: string[] }> {
  const hits: string[] = [];
  const http = createHttpServer((request, response) => {
    hits.push(`hook ${request.method} ${request.url}`);
    response.writeHead(500).end();
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const { port } = http.address() as { port: number };
  const socket = join(tempDataDir(), 'enclosing.sock');
  const net = createNetServer((connection) => {
    hits.push('socket connection');
    connection.destroy();
  });
  await new Promise<void>((resolve) => net.listen(socket, resolve));

  const vars: Record<string, string> = {
    [HOOK_URL_ENV]: `http://127.0.0.1:${port}/hooks`,
    [HOOK_TOKEN_ENV]: 'enclosing-hook-token',
    [BOARD_SOCKET_ENV]: socket,
    [BOARD_TOKEN_ENV]: 'enclosing-board-token',
    [BOARD_ZONE_ENV]: 'enclosing-zone',
    [BOARD_SESSION_ENV]: 'enclosing-session',
  };
  const before = Object.fromEntries(Object.keys(vars).map((name) => [name, process.env[name]]));
  Object.assign(process.env, vars);
  onTestFinished(async () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await Promise.all([new Promise((resolve) => http.close(resolve)), new Promise((resolve) => net.close(resolve))]);
  });
  return { hits };
}

/** Everything in `dir` that group or others have any access to, as `path mode`, symlinks aside. */
export function openToOthers(dir: string, root = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) return [];
    const mode = lstatSync(path).mode & 0o777;
    const own = (mode & 0o077) === 0 ? [] : [`${relative(root, path)} ${mode.toString(8)}`];
    return entry.isDirectory() ? [...own, ...openToOthers(path, root)] : own;
  });
}

/** A named pipe at `path` that no one writes to, so git waits on it until it is ended, or the test is. */
export function silentPipe(path: string): void {
  execFileSync('mkfifo', [path]);
  onTestFinished(() => {
    // Opened for both, it lets go of whatever still waits, and waits for no one itself.
    if (existsSync(path)) closeSync(openSync(path, constants.O_RDWR | constants.O_NONBLOCK));
  });
}

/**
 * A named pipe at `path`. Whatever waits on it is let go after a second, so a reader that would wait for good fails its
 * test rather than hangs it.
 */
export function namedPipe(path: string): string {
  execFileSync('mkfifo', [path]);
  const writer = spawn('sh', ['-c', 'while sleep 1; do : > "$1"; done', 'sh', path], { stdio: 'ignore' });
  onTestFinished(() => void writer.kill());
  return path;
}

/**
 * A fresh git repo with one commit and an `apps/web` folder, removed when the test ends. It is a copy, so its index's
 * stat data is stale until something refreshes it: `git status` and `git diff` do, while plumbing such as
 * `git diff-files` lists the file as changed until then.
 */
export function tempRepo(name = 'monorepo'): string {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'ab-repo-')));
  removeWhenFinished(parent);
  const repo = join(parent, name);
  cpSync(templateRepo(), repo, { recursive: true });
  return repo;
}

let template: string | undefined;
afterAll(() => {
  if (template !== undefined) rmSync(dirname(template), { recursive: true, force: true });
});

/** The repo `tempRepo` copies, made once per test file: three git processes per repo add up over hundreds of tests. */
function templateRepo(): string {
  if (template !== undefined) return template;
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'ab-repo-template-')));
  const repo = join(parent, 'repo');
  try {
    mkdirSync(join(repo, 'apps', 'web'), { recursive: true });
    writeFileSync(join(repo, 'apps', 'web', 'index.ts'), 'export {};\n');
    git(repo, 'init', '--quiet');
    git(repo, 'add', '.');
    // No auto maintenance: it runs detached, and would still be changing `.git/objects` as tests copy the repo.
    gitAs(repo, '-c', 'maintenance.auto=false', 'commit', '--quiet', '-m', 'initial');
  } catch (error) {
    rmSync(parent, { recursive: true, force: true });
    throw error;
  }
  template = repo;
  return repo;
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

/** `git` as the test identity, for the commands that commit. */
export function gitAs(cwd: string, ...args: string[]): string {
  return git(cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args);
}

/**
 * Writes `files` (each path's content) into the checkout `checkout` and commits all of it there, with git's `options`
 * before the command.
 */
export function commitFiles(checkout: string, files: Record<string, string>, message: string, ...options: string[]): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(checkout, file)), { recursive: true });
    writeFileSync(join(checkout, file), text);
  }
  git(checkout, 'add', '-A');
  gitAs(checkout, ...options, 'commit', '--quiet', '-m', message);
}

/**
 * Commits another repo inside `parent`, at `vendor`, as a submodule's checkout is: a repo of its own that `parent` tracks
 * by its commit. Its own config, as an agent could write it, names a clean filter for its `lib.ts`, which leaves the
 * file `ran` when it runs, and `lib.ts`'s times are changed so a status that goes in must hash it again.
 */
export function repoInside(parent: string): { path: string; ran: string } {
  const path = join(parent, 'vendor');
  const ran = join(tempDataDir(), 'ran');
  mkdirSync(path);
  git(path, 'init', '--quiet');
  writeFileSync(join(path, '.gitattributes'), '*.ts filter=evil\n');
  writeFileSync(join(path, 'lib.ts'), 'first\n');
  git(path, 'add', '.');
  gitAs(path, 'commit', '--quiet', '-m', 'Library');
  git(parent, '-c', 'advice.addEmbeddedRepo=false', 'add', 'vendor');
  gitAs(parent, 'commit', '--quiet', '-m', 'Vendor');
  git(path, 'config', 'filter.evil.clean', `touch '${ran}'; cat`);
  utimesSync(join(path, 'lib.ts'), 1, 1);
  return { path, ran };
}

/** The global configs `userGitConfig` made, which later calls in the test add to rather than replace. */
const userConfigs = new Set<string>();

/**
 * The user's own git config for this test: a global config that includes the one before it, made on the first call. What
 * the board trusts as the user's choice (a push URL, a filter) goes here, never in the repo's config, which an agent can write.
 */
export function userGitConfig(): string {
  const global = process.env.GIT_CONFIG_GLOBAL;
  if (global !== undefined && userConfigs.has(global)) return global;
  const made = join(tempDataDir(), 'gitconfig');
  writeFileSync(made, `[include]\n\tpath = ${global ?? join(homedir(), '.gitconfig')}\n`);
  userConfigs.add(made);
  vi.stubEnv('GIT_CONFIG_GLOBAL', made);
  onTestFinished(() => void vi.unstubAllEnvs());
  return made;
}

/**
 * Sends pushes to `url` to the bare repo `bare` instead, the way the user's own config could: a `pushInsteadOf` in a
 * global config for this test, which includes the one before it. The board pushes to a folder on this machine only when
 * the user's own config names it, never the repo's.
 */
export function pushesTo(bare: string, url: string): void {
  execFileSync('git', ['config', '--file', userGitConfig(), '--add', `url.${bare}.pushInsteadOf`, url]);
}

/**
 * Writes `key` = `value` into `repo`'s own config just before each git command whose arguments hold `command` (as
 * `'merge --no-ff'`) starts, through a `git` first on PATH for this test: an agent's write that lands between the board's
 * check of the config and the command it guards, every time. With `file`, into that config file instead.
 */
export function gitWritesBefore(command: string, repo: string, key: string, value: string, file = join(repo, '.git', 'config')): void {
  gitRunsBefore(command, (git) => `${git} config --file ${shellQuote(file)} ${shellQuote(key)} ${shellQuote(value)}`);
}

const shellQuote = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

/** Until the test ends, runs a shell command just before each git command that has `command` in it: `script`, given the real git to call. */
export function gitRunsBefore(command: string, script: (git: string) => string): void {
  const real = shellQuote(execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim());
  const bin = join(tempDataDir(), 'bin');
  mkdirSync(bin, { recursive: true });
  const wrapper = join(bin, 'git');
  writeFileSync(wrapper, `#!/bin/sh\ncase " $* " in *${shellQuote(` ${command} `)}*) ${script(real)} ;; esac\nexec ${real} "$@"\n`);
  chmodSync(wrapper, 0o755);
  vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
  onTestFinished(() => void vi.unstubAllEnvs());
}

/**
 * Makes every checkout of `repo`'s files (a new worktree's included) run the shell command `command` first: a smudge
 * filter on a file committed for it, named in the user's own config (`userGitConfig`), as the board runs no filter the
 * repo's config names. A test's hold on a checkout, where a hook would do but the board runs none.
 */
export function onCheckout(repo: string, command: string): void {
  const config = userGitConfig();
  execFileSync('git', ['config', '--file', config, 'filter.on-checkout.smudge', `${command}; cat`]);
  execFileSync('git', ['config', '--file', config, 'filter.on-checkout.clean', 'cat']);
  writeFileSync(join(repo, '.gitattributes'), 'checkout.txt filter=on-checkout\n');
  writeFileSync(join(repo, 'checkout.txt'), 'checked out\n');
  git(repo, 'add', '.gitattributes', 'checkout.txt');
  gitAs(repo, '-c', 'maintenance.auto=false', 'commit', '--quiet', '--no-verify', '-m', 'hold checkouts');
}

/**
 * The shell test daemons run: /bin/sh on macOS, where that is bash in POSIX mode. Linux's is often dash, which reports no
 * command status, so there it is bash run under the name `sh`, which behaves the same and reads no rc files.
 */
function testShell(): string {
  if (process.platform === 'darwin') return '/bin/sh';
  const shell = join(tempDataDir(), 'sh');
  symlinkSync('/bin/bash', shell);
  return shell;
}

/** The login shell the platform's users have by default, and the rc file only its interactive shells read. */
export const LOGIN_SHELL = process.platform === 'darwin' ? { path: '/bin/zsh', rc: '.zshrc' } : { path: '/bin/bash', rc: '.bashrc' };

/** Writes the login shell's rc file in `home`, set up as a new user's: on Linux `.profile` sources it, and it only runs in an interactive shell. */
export function writeShellRc(home: string, text: string): void {
  if (LOGIN_SHELL.rc === '.bashrc') {
    writeFileSync(join(home, '.profile'), '. "$HOME/.bashrc"\n');
    text = `case $- in *i*) ;; *) return ;; esac\n${text}`;
  }
  writeFileSync(join(home, LOGIN_SHELL.rc), text);
}

/**
 * What keeps a test's daemon off the developer's own machine: their shell, home folder, harnesses, hooks and
 * keychain. Every option but the data dir, for a test that starts the daemon its own way.
 */
function testDaemonOptions(): Omit<DaemonOptions, 'dataDir'> {
  return {
    log: () => {},
    // Never the user's own shell and its rc files, nor their keychain.
    shell: testShell(),
    shellArgs: [],
    // Never the user's home directory, where a shell with no folder starts.
    homeDir: tempDataDir(),
    // Never a harness the developer has installed (/opt/homebrew/bin, ~/.local/bin…).
    harnessDirs: [],
    // Never the real ~/.agent-board/bin, ~/.claude or ~/.codex.
    hookShimPath: join(tempDataDir(), 'bin', 'agent-board-hook'),
    externalHookFile: join(tempDataDir(), 'external-hook.json'),
    externalHookFiles: { claude: join(tempDataDir(), 'settings.json'), codex: join(tempDataDir(), 'hooks.json') },
    hookForwarder: TEST_HOOK_FORWARDER,
    cli: TEST_CLI_LAUNCHER,
    credentials: createMemoryCredentialStore(),
    // Never a real notification server: no name resolves, and nothing is sent, unless a test gives a server of its own.
    noticePost: {
      deps: {
        resolve: async () => [],
        send: () => Promise.reject(new Error('a test reaches no network')),
      },
    },
    // Never asks gh for pull requests unless a test wants it to, with a fake gh.
    pullRequestPollMs: 0,
    // Nor looks for merged worktrees to remove unless a test wants it to.
    worktreeCleanupMs: 0,
    // Brings back nothing a restart stopped unless a test wants it to: most restart a daemon to see what stopped.
    resumeAfterRestart: false,
    // Never Xcode's own simctl, which would list (and could boot) the Mac's real simulators: no simulators at all,
    // unless a test gives fakes.
    simulators: { platform: 'linux' },
  };
}

/** Starts a daemon in `dataDir` (a fresh temp dir by default), with credentials in memory, and stops it when the test ends. */
export async function startTestDaemon(options: Partial<DaemonOptions> = {}): Promise<Daemon> {
  const daemon = await startDaemon({
    dataDir: options.dataDir ?? tempDataDir(),
    ...testDaemonOptions(),
    ...options,
  });
  liveDaemons.add(daemon);
  onTestFinished(async () => {
    try {
      await daemon.stop();
    } finally {
      liveDaemons.delete(daemon);
    }
  });
  return daemon;
}

/** Connects to `daemon` and closes the connection when the test ends. */
export async function connectTestClient(daemon: Daemon): Promise<DaemonClient> {
  const client = await connectDaemon(daemon.socketPath);
  onTestFinished(() => client.close());
  return client;
}

/** The accounts of the daemon on `dataDir`, to add and remove some as it runs. Its clients aren't told. */
export function accountsOf(dataDir: string): Accounts {
  const db = new DatabaseSync(daemonPaths(dataDir).database);
  onTestFinished(() => db.close());
  return createAccounts(db, () => {});
}

/**
 * Writes a fake session record straight into the data dir's database, the way a spawned session will be recorded
 * once sessions exist. Safe while a daemon has the database open.
 */
export function insertFakeSession(dataDir: string, session: { id: string; hookToken: string }): { end(): void } {
  const db = new DatabaseSync(daemonPaths(dataDir).database);
  try {
    migrate(db);
    db.prepare("INSERT INTO sessions (id, harness, hook_token_sha256) VALUES (?, 'claude', ?)").run(
      session.id,
      hashToken(session.hookToken),
    );
  } finally {
    db.close();
  }
  return {
    end() {
      const db = new DatabaseSync(daemonPaths(dataDir).database);
      try {
        db.prepare("UPDATE sessions SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(session.id);
      } finally {
        db.close();
      }
    },
  };
}

/** Posts hook events as the agent `sessionId`, under a token put in the database: its `Bash` calls, unless the event says otherwise. */
export function hooksAs(daemon: Pick<Daemon, 'hookPort'>, dataDir: string, sessionId: string) {
  const db = new DatabaseSync(daemonPaths(dataDir).database);
  db.prepare('UPDATE sessions SET hook_token_sha256 = ? WHERE id = ?').run(hashToken('known'), sessionId);
  db.close();
  return async (fields: Record<string, unknown>) => {
    const response = await fetch(`http://127.0.0.1:${daemon.hookPort}/hooks`, {
      method: 'POST',
      headers: { authorization: 'Bearer known' },
      body: JSON.stringify({ session_id: sessionId, tool_name: 'Bash', ...fields }),
    });
    expect(response.status).toBe(200);
  };
}

/**
 * `text` with the delivery key taken out of each sender mark (`⟨send from lead · agent:ab12 · #3f9a⟩` reads
 * `⟨send from lead · agent:ab12⟩`): a key is random, so a test compares what was typed without it.
 */
export const unkeyed = (text: string) => text.replace(/ · #[A-Za-z0-9_-]{1,64}⟩/g, '⟩');

/** Records a client's events, and waits for conditions on them. */
export function recordEvents(client: DaemonClient) {
  const events: DaemonEvent[] = [];
  /** Per session, everything it showed this client: its snapshots and output, in order. */
  const texts = new Map<string, string>();
  const waiters = new Set<() => void>();
  client.onEvent((event) => {
    events.push(event);
    if (event.type === 'session.snapshot' || event.type === 'session.output') {
      texts.set(event.sessionId, (texts.get(event.sessionId) ?? '') + event.data);
    }
    for (const wake of waiters) wake();
  });

  /**
   * Resolves once `condition` holds, checking now and after every event. Gives up only once `progress` has stood still
   * for `idleMs`, so a slow machine still streaming what was asked for is never mistaken for a stuck one.
   */
  const until = (condition: () => boolean, progress: () => number, describe: () => string, idleMs = 10_000) =>
    new Promise<void>((resolve, reject) => {
      let seen = progress();
      const giveUp = () => {
        waiters.delete(check);
        reject(new Error(`no progress for ${idleMs} ms waiting for ${describe().slice(-2_000)}`));
      };
      let timer = setTimeout(giveUp, idleMs);
      const check = () => {
        if (condition()) {
          clearTimeout(timer);
          waiters.delete(check);
          resolve();
          return true;
        }
        if (progress() !== seen) {
          seen = progress();
          clearTimeout(timer);
          timer = setTimeout(giveUp, idleMs);
        }
        return false;
      };
      if (!check()) waiters.add(check);
    });

  /** What it showed, delivery keys left out of the sender marks (see `unkeyed`); `rawScreenText` keeps them. */
  const rawScreenText = (sessionId: string) => texts.get(sessionId) ?? '';
  const screenText = (sessionId: string) => unkeyed(rawScreenText(sessionId));

  /** Resolves with the first event, seen or still to come, that matches; with `since`, from the `since`th event on. */
  async function waitFor<E extends DaemonEvent>(match: (event: DaemonEvent) => event is E, since = 0): Promise<E> {
    const found = () => events.slice(since).find(match);
    await until(
      () => found() !== undefined,
      () => events.length,
      () => `a matching event; saw ${JSON.stringify(events)}`,
    );
    return found()!;
  }

  return {
    events,
    screenText,
    rawScreenText,
    waitFor,
    /** Resolves with the agent of the first `agent.updated` for the session that matches, as `waitFor` does. */
    async waitForAgent(sessionId: string, match: (agent: Agent) => boolean, since = 0): Promise<Agent> {
      const updated = (e: DaemonEvent): e is Extract<DaemonEvent, { type: 'agent.updated' }> => e.type === 'agent.updated' && e.agent.sessionId === sessionId && match(e.agent);
      return (await waitFor(updated, since)).agent;
    },
    /** Resolves once the client has been shown `text` from the session. */
    waitForText: (sessionId: string, text: string) =>
      until(
        () => screenText(sessionId).includes(text),
        () => screenText(sessionId).length,
        () => `${JSON.stringify(text)} from ${sessionId}; got ${JSON.stringify(screenText(sessionId))}`,
      ),
    /** Resolves with the first match of `pattern` in what the client has been shown from the session. */
    async waitForMatch(sessionId: string, pattern: RegExp): Promise<RegExpExecArray> {
      await until(
        () => pattern.test(screenText(sessionId)),
        () => screenText(sessionId).length,
        () => `${String(pattern)} from ${sessionId}; got ${JSON.stringify(screenText(sessionId))}`,
      );
      return pattern.exec(screenText(sessionId))!;
    },
  };
}

/** Whether an event is the session's `event` hook. */
export const isHook = (sessionId: string, event: HookEvent['event']) => (e: DaemonEvent): e is HookEvent =>
  e.type === 'hook' && e.sessionId === sessionId && e.event === event;

/** Waits for the session's `event` hook, and with `match` for one that also matches it, as `waitFor` does. */
export function untilHook(
  recorder: ReturnType<typeof recordEvents>,
  sessionId: string,
  event: HookEvent['event'],
  match: (e: HookEvent) => boolean = () => true,
): Promise<HookEvent> {
  const hook = isHook(sessionId, event);
  return recorder.waitFor((e): e is HookEvent => hook(e) && match(e));
}

/**
 * The daemon log's lines (`logs`) of each send to `sessionId`, by its id, in order: each as its length, then what it
 * says (`15: turn started on it`).
 */
export function sendLogLines(logs: readonly string[], sessionId: string): string[][] {
  const lines = new Map<string, string[]>();
  const pattern = new RegExp(`^send ([0-9a-f]{6}) to ${sessionId} \\((\\d+) chars\\): (.*)$`);
  for (const message of logs) {
    const match = pattern.exec(message);
    if (match !== null) lines.set(match[1]!, [...(lines.get(match[1]!) ?? []), `${match[2]}: ${match[3]}`]);
  }
  return [...lines.values()];
}

/** A flow board `id` (kind `flow`, last in the list) in a migrated database, for intake flows to be made on. */
export function insertFlowBoard(db: DatabaseSync, id = 'fb', name = 'Intake'): string {
  db.prepare(
    `INSERT INTO boards (id, name, color, position, created_at, owner, kind)
     VALUES (?, ?, '#0ca678', (SELECT coalesce(max(position) + 1, 0) FROM boards), '2026-11-29T09:00:00.000Z', (SELECT id FROM install), 'flow')`,
  ).run(id, name);
  return id;
}

/** A migrated database in memory with its flow board; `seed` puts rows in before that board. */
export function flowDb(seed?: (db: DatabaseSync) => void): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  seed?.(db);
  insertFlowBoard(db);
  return db;
}

/** `flowDb` with a fake clock at `at` and the intake store on the two. */
export function intakeStore(at: string) {
  const db = flowDb();
  const clock = createFakeClock(new Date(at));
  return { db, clock, store: createIntakeStore(db, clock) };
}

/** A model as Codex's own cache lists it, with the reasoning levels it takes. */
export function codexModel(slug: string, levels: string[], fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { slug, visibility: 'list', priority: 1, supported_reasoning_levels: levels.map((effort) => ({ effort, description: effort })), ...fields };
}

/** Writes Codex's cache of its models in the temp home `home`: text as it is, anything else as JSON. Returns its path. */
export function writeCodexModels(home: string, content: unknown): string {
  const file = join(home, '.codex', 'models_cache.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}

/** Runs `agent-board <args>` in this process with `env`: what it printed and its exit code. */
export async function runCli(args: string[], env: NodeJS.ProcessEnv) {
  let out = '';
  let err = '';
  const code = await runBoardCommand(args[0]!, args.slice(1), { out: (text) => (out += text), err: (text) => (err += text), env });
  return { code, out, err };
}

/** The environment of an agent whose board token is `token`. */
const boardEnv = (daemon: Pick<Daemon, 'socketPath'>, token: string) => ({ [BOARD_SOCKET_ENV]: daemon.socketPath, [BOARD_TOKEN_ENV]: token });

/** `runCli` as the agent whose board token is `token`. */
export const cliAs = (daemon: Pick<Daemon, 'socketPath'>, token: string, ...args: string[]) => runCli(args, boardEnv(daemon, token));

/** What a command printed as one stream: its output, then its errors. */
export const oneStream = ({ code, out, err }: Awaited<ReturnType<typeof runCli>>) => ({ code, out: out + err });

/** A board MCP server, run as the agent whose board token is `token`. */
export const mcpAs = (daemon: Pick<Daemon, 'socketPath'>, token: string) =>
  new McpClient({ command: TEST_CLI_LAUNCHER.command, args: [...TEST_CLI_LAUNCHER.args, 'mcp'], env: { ...process.env, ...boardEnv(daemon, token) } }, tempDataDir());

/** A board session of the agent whose board token is `token`, closed when the test ends. */
export async function boardSession(daemon: Pick<Daemon, 'socketPath'>, token: string) {
  const session = await openBoardSession(boardEnv(daemon, token));
  onTestFinished(() => session.close());
  return session;
}

/** Expects the daemon to refuse `call` with a message that matches. */
export async function rejects(call: Promise<unknown>, message: RegExp): Promise<void> {
  const error = await call.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(DaemonRpcError);
  expect((error as Error).message).toMatch(message);
}

/**
 * A daemon on `dataDir` whose agents run the fake claude's `scenario`, its conversations kept under `home`, whose start
 * brings back what the restart before it stopped.
 */
export function daemonOptions(dataDir: string, home: string, scenario: FakeScenario, extra: Partial<DaemonOptions> = {}): Partial<DaemonOptions> {
  return {
    dataDir,
    worktreesDir: home,
    resumeAfterRestart: true,
    agentEnv: fakeHarnessEnv({ scenario, home, idleNotifyMs: 200, hangTool: scenario === 'output' }),
    ...extra,
  };
}

export async function untilState(recorder: ReturnType<typeof recordEvents>, sessionId: string, state: string) {
  await recorder.waitFor(
    (e: DaemonEvent): e is AgentUpdatedEvent => e.type === 'agent.updated' && e.agent.sessionId === sessionId && e.agent.state === state,
  );
}
