import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createMemoryCredentialStore } from '@agent-board/tracker/testing';
import type { AgentHostOptions, ZoneRow } from '../src/agents.ts';
import { claudeSettings, codexLaunch, createAgentSpawns, defaultName, harnessLaunch, projectConfigNote, type LaunchSpec } from '../src/agent-spawns.ts';
import { projectCodexConfig } from '../src/codex-config-guard.ts';
import { CODEX_HOOK_TIMEOUTS, HOOK_TOKEN_ENV, HOOK_URL_ENV } from '../src/hook-forwarder.ts';
import { FORCED_HYPERLINK_ENV } from '../src/hyperlink-env.ts';
import { createLaunchSettingsKeeper } from '../src/launch-settings-keychain.ts';
import { migrate } from '../src/migrate.ts';
import { ASKING_PERMISSION_HOLD_MS } from '../src/permissions.ts';
import { AGENT_ERROR, FIXED_MODELS, type SessionInfo } from '../src/protocol.ts';
import type { SessionSpec } from '../src/sessions.ts';
import { hashToken } from '../src/tokens.ts';
import { utf8Locale } from '../src/utf8-language.ts';
import { tempDataDir } from './helpers.ts';

const HOOK_URL = 'http://127.0.0.1:4242/hook';
const MCP_URL = 'http://127.0.0.1:4242/mcp';

/** Agent spawns over a fresh database, harnesses in /bin, recording the sessions they start. */
function setup(zone: Partial<ZoneRow> = {}, compactWindow = 0, { clickableLinks = true, env = {} as NodeJS.ProcessEnv, boardOnlyRoles = [] as string[], shell = '/bin/zsh', shellArgs = [] as string[] } = {}) {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  onTestFinished(() => db.close());
  const started: SessionSpec[] = [];
  const typed: { sessionId: string; prompt: string | undefined }[] = [];
  const unused = (): never => {
    throw new Error('not used by a launch');
  };
  const launchSettingsDir = join(tempDataDir(), 'launch-settings');
  const spawns = createAgentSpawns({
    db,
    records: { put: unused },
    sessions: {
      start(spec) {
        started.push(spec);
        return { id: spec.id } as SessionInfo;
      },
      kill: unused,
      forget: unused,
    },
    worktreesDir: '/worktrees',
    scratchDir: '/scratch',
    groupsDir: '/groups',
    launchSettingsDir,
    configCheckoutsDir: '/config-checkouts',
    launchSettings: createLaunchSettingsKeeper({ db, credentials: createMemoryCredentialStore(), log: () => {} }),
    rememberFolder: unused,
    harnessPaths: {
      path: (harness) => (harness === 'codex' ? '/bin/codex' : '/bin/claude'),
      refresh: unused,
      pending: async () => {},
      launchEnv: (env) => ({ ...env }),
      notFound: (harness) => `${harness} not found`,
    },
    hookShimPath: '/shim/agent-board-hook',
    ensureHookShim() {},
    boardCliPath: '/bin/agent-board',
    compactWindow: () => compactWindow,
    harnessModels: () => FIXED_MODELS,
    defaultEffort: () => null,
    boardToolsOnly: (role) => role !== null && boardOnlyRoles.includes(role),
    clickableLinks: () => clickableLinks,
    env: { PATH: '/bin', CLAUDECODE: '1', ...env },
    shell,
    shellArgs,
    hookUrl: () => HOOK_URL,
    boardMcpUrl: () => MCP_URL,
    permissionHoldMs: 60_000,
    trackers: { issue: unused, issueFrom: unused, zoneTracker: unused, connected: unused } as AgentHostOptions['trackers'],
    roleTemplates: { body: unused, describe: unused },
    broadcast: unused,
    log() {},
    getRow: unused,
    get: unused,
    rows: unused,
    getZone: () => ({ board_mcp: 1, ...zone }) as ZoneRow,
    repoZoneFor: unused,
    announce: unused,
    promptQueued: () => {},
    typeFirstPrompt: (sessionId, prompt) => void typed.push({ sessionId, prompt }),
    watch: unused,
  });
  return { spawns, started, typed, launchSettingsDir };
}

describe("launching an agent's harness", () => {
  const spec = (fields: Partial<LaunchSpec> = {}): LaunchSpec => {
    const cwd = tempDataDir();
    return {
      id: 'a',
      harness: 'claude',
      model: 'opus',
      effort: null,
      bypassHookTrust: true,
      zoneId: 'z',
      cwd,
      worktree: cwd,
      task: '-fix it',
      allowProjectCodexConfig: false,
      size: { cols: 100, rows: 30 },
      ...fields,
    };
  };

  it('starts claude on a new conversation with hooks to the daemon, the board MCP server and its model, its task typed at its prompt', () => {
    const { spawns, started, typed } = setup();
    const launching = spec();
    expect(spawns.launch(launching)).toBe(false);
    const [session] = started;
    expect(session).toMatchObject({ id: 'a', harness: 'claude', command: '/bin/claude', cwd: launching.cwd, zoneId: 'z', cols: 100, rows: 30 });
    expect(session!.args).toEqual([
      '--session-id',
      'a',
      '--settings',
      JSON.stringify(claudeSettings(HOOK_URL, ASKING_PERMISSION_HOLD_MS)),
      '--mcp-config',
      // Over HTTP to the daemon, with the board token Claude fills in from its own env: no process of its own.
      JSON.stringify({ mcpServers: { 'agent-board': { type: 'http', url: MCP_URL, headers: { Authorization: 'Bearer ${AGENT_BOARD_IDENTITY}' } } } }),
      '--model',
      'opus',
    ]);
    // Not on its command line, where a `pkill -f` naming a word of it would end the agent.
    expect(typed).toEqual([{ sessionId: 'a', prompt: '-fix it' }]);
    // A daemon started from inside Claude Code doesn't make its agents think they are nested in it.
    expect(session!.env.CLAUDECODE).toBeUndefined();
    expect(session!.env[HOOK_URL_ENV]).toBe(HOOK_URL);
    expect(session!.hookTokenSha256).toBe(hashToken(session!.env[HOOK_TOKEN_ENV]!));
  });

  it.each(['claude', 'codex'] as const)('gives %s a UTF-8 language where the daemon has none, and keeps one the person set', (harness) => {
    const none = setup();
    none.spawns.launch(spec({ harness }));
    expect(none.started[0]!.env.LC_CTYPE).toBe(utf8Locale());
    const own = setup({}, 0, { env: { LANG: 'C' } });
    own.spawns.launch(spec({ harness }));
    expect(own.started[0]!.env).toMatchObject({ LANG: 'C' });
    expect(own.started[0]!.env).not.toHaveProperty('LC_CTYPE');
  });

  it('holds what is sent to an agent with no task until its session is up, a codex one too', () => {
    const { spawns, typed } = setup();
    spawns.launch(spec({ task: undefined }));
    spawns.launch(spec({ id: 'b', harness: 'codex', task: undefined }));
    expect(typed).toEqual([
      { sessionId: 'a', prompt: undefined },
      { sessionId: 'b', prompt: undefined },
    ]);
  });

  it("adds an agent's own settings to the board's one --settings, its env vars in its env block and its process env", () => {
    const { spawns, started, launchSettingsDir } = setup({}, 0, { env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' } });
    spawns.launch(spec({ launchSettings: { env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '0', SOME_TOKEN: 's3cret' }, settings: { outputStyle: 'Explanatory' } } }));
    const { args, env } = started[0]!;
    // One --settings, not a second that would replace the board's hooks.
    expect(args.filter((arg) => arg === '--settings')).toHaveLength(1);
    // A file only the user can read, never argv, which `ps` shows anyone: its values may be secrets.
    const path = args[args.indexOf('--settings') + 1]!;
    expect(path).toBe(join(launchSettingsDir, 'a.json'));
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(launchSettingsDir).mode & 0o777).toBe(0o700);
    expect(args.join(' ')).not.toContain('s3cret');
    const settings = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    expect(settings).toEqual({ ...claudeSettings(HOOK_URL, ASKING_PERMISSION_HOLD_MS), outputStyle: 'Explanatory', env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '0', SOME_TOKEN: 's3cret' } });
    // Over the user's own env, which the --settings env block beats in their settings files too.
    expect(env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe('0');
    // The board's own env still comes last.
    expect(env[HOOK_URL_ENV]).toBe(HOOK_URL);
    // Launched again with none, it has its inline settings back, and its file goes.
    spawns.launch(spec());
    const again = started[1]!.args;
    expect(JSON.parse(again[again.indexOf('--settings') + 1]!)).toEqual(claudeSettings(HOOK_URL, ASKING_PERMISSION_HOLD_MS));
    expect(existsSync(path)).toBe(false);
  });

  it("gives codex an agent's own env vars, with no settings", () => {
    const { spawns, started } = setup();
    spawns.launch(spec({ harness: 'codex', launchSettings: { env: { RUST_LOG: 'warn' } } }));
    expect(started[0]!.env.RUST_LOG).toBe('warn');
    expect(started[0]!.args.join(' ')).not.toContain('RUST_LOG');
  });

  it.runIf(process.platform === 'darwin' && process.arch === 'arm64')('starts the harness through arch only when the login shell is Intel-only', () => {
    // A thin x86_64 Mach-O header is all the check reads.
    const intel = join(tempDataDir(), 'fish');
    const header = Buffer.alloc(32);
    header.writeUInt32LE(0xfeedfacf, 0);
    header.writeInt32LE(0x01000007, 4);
    writeFileSync(intel, header);
    const throughArch = (session: SessionSpec) => session.args.join(' ').includes('/usr/bin/arch -arm64 -x86_64 /bin/claude');
    const translated = setup({}, 0, { shell: intel, shellArgs: ['-l'] });
    translated.spawns.launch(spec());
    expect(translated.started.map(throughArch)).toEqual([true]);
    const universal = setup({}, 0, { shell: '/bin/zsh', shellArgs: ['-l'] });
    universal.spawns.launch(spec());
    expect(universal.started.map((session) => [session.command, throughArch(session)])).toEqual([['/bin/zsh', false]]);
  });

  it("keeps a board-tools-only role to the board's tools whatever env the agent was given", () => {
    const { spawns, started } = setup({}, 0, { boardOnlyRoles: ['reviewer'] });
    spawns.launch(spec({ role: 'reviewer', launchSettings: { env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'true' } } }));
    const { args, env } = started[0]!;
    expect(env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false');
    const settings = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1]!, 'utf8')) as { env: Record<string, string> };
    expect(settings.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false');
  });

  it("puts the board's own knobs in the --settings env block too, over the agent's own", () => {
    const { spawns, started } = setup({}, 400_000);
    spawns.launch(spec({ launchSettings: { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1' } } }));
    const { args, env } = started[0]!;
    const settings = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1]!, 'utf8')) as { env: Record<string, string> };
    expect(settings.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('400000');
    expect(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('400000');
  });

  it("passes claude the compact window only when the setting is on, and never changes codex's env", () => {
    const off = setup();
    off.spawns.launch(spec());
    expect(off.started[0]!.env).not.toHaveProperty('CLAUDE_CODE_AUTO_COMPACT_WINDOW');

    const on = setup({}, 400_000);
    on.spawns.launch(spec({ harness: 'claude' }));
    on.spawns.launch(spec({ harness: 'codex' }));
    expect(on.started[0]!.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('400000');
    expect(on.started[1]!.env).not.toHaveProperty('CLAUDE_CODE_AUTO_COMPACT_WINDOW');
    // Nothing else about the launch differs.
    expect(on.started[0]!.args).toEqual(off.started[0]!.args);
  });

  it("gives claude FORCE_HYPERLINK=1 while clickable links are on, leaving codex's env alone and the user's own value as it is", () => {
    const on = setup();
    on.spawns.launch(spec({ harness: 'claude' }));
    on.spawns.launch(spec({ harness: 'codex' }));
    expect(on.started[0]!.env.FORCE_HYPERLINK).toBe('1');
    expect(on.started[1]!.env).not.toHaveProperty('FORCE_HYPERLINK');

    const off = setup({}, 0, { clickableLinks: false });
    off.spawns.launch(spec({ harness: 'claude' }));
    expect(off.started[0]!.env).not.toHaveProperty('FORCE_HYPERLINK');

    for (const links of [true, false]) {
      const own = setup({}, 0, { clickableLinks: links, env: { FORCE_HYPERLINK: '0' } });
      own.spawns.launch(spec({ harness: 'claude' }));
      expect(own.started[0]!.env.FORCE_HYPERLINK).toBe('0');
    }
  });

  it("treats a FORCE_HYPERLINK that carries agent-board's marker as its own leaked value, not the user's", () => {
    const leaked = { FORCE_HYPERLINK: '1', [FORCED_HYPERLINK_ENV]: '1' };
    // Turned off, an agent-board started inside a Claude agent hands on no link variable, and neither does it to codex.
    const off = setup({}, 0, { clickableLinks: false, env: leaked });
    off.spawns.launch(spec({ harness: 'claude' }));
    off.spawns.launch(spec({ harness: 'codex' }));
    for (const env of [off.started[0]!.env, off.started[1]!.env]) {
      expect(env).not.toHaveProperty('FORCE_HYPERLINK');
      expect(env).not.toHaveProperty(FORCED_HYPERLINK_ENV);
    }
    // Turned on, it sets them afresh, and marks them again for the next board down.
    const on = setup({}, 0, { env: leaked });
    on.spawns.launch(spec({ harness: 'claude' }));
    expect(on.started[0]!.env.FORCE_HYPERLINK).toBe('1');
    expect(on.started[0]!.env[FORCED_HYPERLINK_ENV]).toBe('1');
    // A user's own value, with no marker, still wins.
    const own = setup({}, 0, { env: { FORCE_HYPERLINK: '0' } });
    own.spawns.launch(spec({ harness: 'claude' }));
    expect(own.started[0]!.env.FORCE_HYPERLINK).toBe('0');
    expect(own.started[0]!.env).not.toHaveProperty(FORCED_HYPERLINK_ENV);
  });

  it('remembers which claude sessions it gave FORCE_HYPERLINK=1, and forgets a deleted agent', () => {
    const on = setup();
    on.spawns.launch(spec({ harness: 'claude', id: 'a' }));
    on.spawns.launch(spec({ harness: 'codex', id: 'b' }));
    expect(on.spawns.hyperlinked('a')).toBe(true);
    expect(on.spawns.hyperlinked('b')).toBeUndefined();
    on.spawns.forget('a');
    expect(on.spawns.hyperlinked('a')).toBeUndefined();

    const own = setup({}, 0, { env: { FORCE_HYPERLINK: '0' } });
    own.spawns.launch(spec({ harness: 'claude', id: 'c' }));
    expect(own.spawns.hyperlinked('c')).toBe(false);
  });

  it('gives a codex agent the board MCP over stdio', () => {
    const { spawns, started } = setup();
    spawns.launch(spec({ harness: 'codex' }));
    const [codex] = started;
    const overrides = codex!.args.filter((_, i) => codex!.args[i - 1] === '-c' && codex!.args[i]!.startsWith('mcp_servers.'));
    expect(overrides).toContain('mcp_servers.agent-board.command="/bin/agent-board"');
    expect(overrides).toContain('mcp_servers.agent-board.args=["mcp"]');
    expect(overrides.some((o) => o.includes('.url='))).toBe(false);
  });

  it("keeps a role's claude agents to the board's tools when Settings say so, and no other agent", () => {
    const { spawns, started } = setup({}, 0, { boardOnlyRoles: ['reviewer'] });
    spawns.launch(spec({ id: 'a', role: 'reviewer' }));
    spawns.launch(spec({ id: 'b', role: 'implementer' }));
    spawns.launch(spec({ id: 'c' }));
    spawns.launch(spec({ id: 'd', harness: 'codex', role: 'reviewer' }));
    const [reviewer, implementer, none, codex] = started;
    // Only the board's server, passed by --mcp-config: none of the user's, and no claude.ai connectors.
    expect(reviewer!.args).toContain('--strict-mcp-config');
    expect(reviewer!.args.indexOf('--strict-mcp-config')).toBe(reviewer!.args.indexOf('--mcp-config') + 2);
    expect(reviewer!.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false');
    for (const other of [implementer!, none!, codex!]) {
      expect(other.args).not.toContain('--strict-mcp-config');
      expect(other.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBeUndefined();
    }
  });

  it('carries on the conversation when resuming, unless it never had one, and leaves the MCP server out when its zone does', () => {
    const { spawns, started } = setup({ board_mcp: 0 });
    spawns.launch(spec({ model: null, task: undefined, resume: { codexSessionId: null } }));
    spawns.launch(spec({ model: null, task: undefined, resume: { codexSessionId: null, claudeConversation: false } }));
    expect(started.map((session) => session.args.filter((arg) => arg !== JSON.stringify(claudeSettings(HOOK_URL, ASKING_PERMISSION_HOLD_MS))))).toEqual([
      ['--resume', 'a', '--settings'],
      ['--session-id', 'a', '--settings'],
    ]);
  });

  it('refuses codex in a worktree with Codex config of its own unless allowed, and then starts it without the bypass flag', () => {
    const { spawns, started } = setup();
    const withConfig = spec({ harness: 'codex' });
    mkdirSync(join(withConfig.worktree, '.codex'));
    expect(() => spawns.launch(withConfig)).toThrow(expect.objectContaining({ code: AGENT_ERROR.projectCodexConfig }));
    expect(started).toEqual([]);
    expect(spawns.launch({ ...withConfig, allowProjectCodexConfig: true })).toBe(false);
    expect(spawns.launch(spec({ harness: 'codex' }))).toBe(true);
    expect(started.map((session) => session.args.includes('--dangerously-bypass-hook-trust'))).toEqual([false, true]);
  });
});

describe('launching a harness', () => {
  it('runs it directly when sessions use no login shell', () => {
    expect(harnessLaunch('/bin/zsh', [], '/repo', 'claude', ['--', 'fix it'])).toEqual({ command: 'claude', args: ['--', 'fix it'] });
  });

  it('runs it through a POSIX login shell in its directory, passing every argument through untouched', () => {
    const cwd = tempDataDir();
    const launch = harnessLaunch('/bin/sh', ['-l'], cwd, 'sh', ['-c', 'printf "[%s]" "$PWD" "$@"', 'x', `it's "quoted" $HOME`, '--']);
    expect(launch.command).toBe('/bin/sh');
    // Run it from elsewhere and without -l, so the test doesn't depend on the profile: the script is what matters.
    const args = launch.args.filter((arg) => arg !== '-l');
    expect(execFileSync(launch.command, args, { encoding: 'utf8', cwd: '/' })).toBe(`[${realpathSync(cwd)}][it's "quoted" $HOME][--]`);
  });

  it('uses fish syntax for fish', () => {
    expect(harnessLaunch('/opt/homebrew/bin/fish', ['-l'], '/repo', 'claude', ['x'])).toEqual({
      command: '/opt/homebrew/bin/fish',
      args: ['-l', '-c', 'cd $argv[1]; and exec $argv[2..-1]', '/repo', 'claude', 'x'],
    });
  });

  it('execs it through arch, arm64 first, when the login shell runs under Rosetta', () => {
    expect(harnessLaunch('/usr/local/bin/fish', ['-l'], '/repo', 'claude', ['x'], { translatedShell: true })).toEqual({
      command: '/usr/local/bin/fish',
      args: ['-l', '-c', 'cd $argv[1]; and exec $argv[2..-1]', '/repo', '/usr/bin/arch', '-arm64', '-x86_64', 'claude', 'x'],
    });
    expect(harnessLaunch('/usr/local/bin/bash', ['-l'], '/repo', 'claude', ['x'], { translatedShell: true })).toEqual({
      command: '/usr/local/bin/bash',
      args: ['-l', '-c', 'cd "$0" && exec "$@"', '/repo', '/usr/bin/arch', '-arm64', '-x86_64', 'claude', 'x'],
    });
  });

  it.runIf(process.platform === 'darwin' && process.arch === 'arm64')('runs the harness natively from an Intel-only shell', () => {
    const cwd = tempDataDir();
    // An Intel-only process the shell stands in for: under `arch -x86_64`, sh and everything it starts run under Rosetta.
    const launch = harnessLaunch('/bin/sh', ['-l'], cwd, '/usr/sbin/sysctl', ['-n', 'sysctl.proc_translated'], { translatedShell: true });
    const args = launch.args.filter((arg) => arg !== '-l');
    expect(execFileSync('/usr/bin/arch', ['-x86_64', launch.command, ...args], { encoding: 'utf8' }).trim()).toBe('0');
    const plain = harnessLaunch('/bin/sh', ['-l'], cwd, '/usr/sbin/sysctl', ['-n', 'sysctl.proc_translated']);
    expect(execFileSync('/usr/bin/arch', ['-x86_64', plain.command, ...plain.args.filter((arg) => arg !== '-l')], { encoding: 'utf8' }).trim()).toBe('1');
  });

  it('starts it directly for a login shell whose syntax it does not know', () => {
    expect(harnessLaunch('/usr/local/bin/nu', ['-l'], '/repo', 'claude', ['x'])).toEqual({ command: 'claude', args: ['x'] });
  });
});

describe('default agent names', () => {
  it('uses a short prompt as it is, first line only', () => {
    expect(defaultName('Fix the flaky tests\nThey fail on CI')).toBe('Fix the flaky tests');
  });

  it('cuts a long prompt at a word boundary', () => {
    expect(defaultName('Rewrite the session daemon so that it survives every kind of crash')).toBe(
      'Rewrite the session daemon so that it…',
    );
  });

  it('names from the text a Markdown line shows, keeping a word’s own underscores', () => {
    expect(defaultName('## **You are** a `design` [mock](https://example.com) worker')).toBe('You are a design mock worker');
    expect(defaultName('- Fix _the_ snake_case_name *now*')).toBe('Fix the snake_case_name now');
    expect(defaultName('> 1. not a list')).toBe('1. not a list');
    expect(defaultName('```\nconst x = 1\n```')).toBe('const x = 1');
    expect(defaultName('# \n\n> \nreal text')).toBe('real text');
    expect(defaultName('```\n```')).toBe('');
  });

  it('names through the name cleaner: control characters dropped, the board marks stripped, never refused', () => {
    expect(defaultName('Fix\u0007 the \u001b[31mtests\u009b')).toBe('Fix the [31mtests');
    expect(defaultName('[agent-board] [agent-board] ⟨from master⟩ Fix it')).toBe('from master Fix it');
    expect(defaultName('⟨⟩\n[agent-board]\nreal text')).toBe('real text');
    expect(defaultName('⟨⟩')).toBe('');
  });
});

describe('launching codex', () => {
  const base = { command: 'codex', hookShimPath: '/Users/me/.agent-board/bin/agent-board-hook', zoneBypassHookTrust: true };

  it('passes every hook as a -c override running the shim, hides the hook env from tool shells, and bypasses trust', () => {
    const cwd = tempDataDir();
    const { command, args, projectConfig } = codexLaunch({ ...base, cwd, worktree: cwd });

    expect(command).toBe('codex');
    expect(projectConfig).toBeUndefined();
    const overrides = args.filter((_, i) => args[i - 1] === '-c');
    expect(overrides).toContain(
      'hooks.PermissionRequest=[{hooks=[{type="command",command="\\"/Users/me/.agent-board/bin/agent-board-hook\\" codex",timeout=86410}]}]',
    );
    expect(overrides.filter((o) => o.startsWith('hooks.')).map((o) => o.slice(6, o.indexOf('=')))).toEqual(Object.keys(CODEX_HOOK_TIMEOUTS));
    expect(overrides).toContain('hooks.SessionEnd=[{hooks=[{type="command",command="\\"/Users/me/.agent-board/bin/agent-board-hook\\" codex",timeout=3}]}]');
    expect(overrides).toContain('shell_environment_policy.exclude=["AGENT_BOARD_HOOK_*"]');
    // The status line its screen is read by to type its first prompt, whatever the user's own config sets it to.
    expect(overrides).toContain('tui.status_line=["model-with-reasoning","current-dir"]');
    expect(overrides.some((o) => o.startsWith('mcp_servers.'))).toBe(false);
    // No prompt: it is typed once Codex is up, never on its command line, where any `pkill -f` would find it.
    expect(args.at(-1)).toBe('--dangerously-bypass-hook-trust');
    expect(args).not.toContain('--');
  });

  it('runs the board MCP server from the CLI over stdio, passing it the board env, when given the CLI', () => {
    const cwd = tempDataDir();
    const { args } = codexLaunch({ ...base, cwd, worktree: cwd, boardCli: '/Users/me/.agent-board/bin/agent-board' });
    const overrides = args.filter((_, i) => args[i - 1] === '-c');
    expect(overrides.filter((o) => o.startsWith('mcp_servers.'))).toEqual([
      'mcp_servers.agent-board.command="/Users/me/.agent-board/bin/agent-board"',
      'mcp_servers.agent-board.args=["mcp"]',
      'mcp_servers.agent-board.env_vars=["AGENT_BOARD_SOCKET","AGENT_BOARD_IDENTITY","AGENT_BOARD_SESSION_ID","AGENT_BOARD_ZONE_ID"]',
      // A question or plan waits up to 4 hours for the user.
      'mcp_servers.agent-board.tool_timeout_sec=14460',
    ]);
  });

  it('leaves out the bypass flag when the zone turns it off', () => {
    const cwd = tempDataDir();
    expect(codexLaunch({ ...base, zoneBypassHookTrust: false, cwd, worktree: cwd }).args).not.toContain('--dangerously-bypass-hook-trust');
  });

  it('starts a read-only agent in Codex’s read-only sandbox', () => {
    const cwd = tempDataDir();
    const { args } = codexLaunch({ ...base, cwd, worktree: cwd, readOnly: true });
    expect(args.slice(-2)).toEqual(['-s', 'read-only']);
    expect(codexLaunch({ ...base, cwd, worktree: cwd }).args).not.toContain('read-only');
  });

  it('passes the reasoning effort asked for as a model_reasoning_effort override, and none without', () => {
    const cwd = tempDataDir();
    const { args } = codexLaunch({ ...base, cwd, worktree: cwd, effort: 'xhigh' });
    expect(args.filter((_, i) => args[i - 1] === '-c')).toContain('model_reasoning_effort="xhigh"');
    expect(codexLaunch({ ...base, cwd, worktree: cwd }).args.some((arg) => arg.startsWith('model_reasoning_effort'))).toBe(false);
  });

  it('finds .codex from the start directory up to the worktree root, and nowhere else', () => {
    const outside = tempDataDir();
    const worktree = join(outside, 'wt');
    mkdirSync(join(worktree, 'apps', 'web', 'src'), { recursive: true });
    mkdirSync(join(outside, '.codex'));
    expect(projectCodexConfig(join(worktree, 'apps', 'web'), worktree)).toBeUndefined();
    mkdirSync(join(worktree, 'apps', 'web', 'src', '.codex'));
    expect(projectCodexConfig(join(worktree, 'apps', 'web'), worktree)).toBeUndefined();
    writeFileSync(join(worktree, '.codex'), '');
    expect(projectCodexConfig(join(worktree, 'apps', 'web'), worktree)).toBe(join(worktree, '.codex'));
    mkdirSync(join(worktree, 'apps', '.codex'));
    expect(projectCodexConfig(join(worktree, 'apps', 'web'), worktree)).toBe(join(worktree, 'apps', '.codex'));
  });

  it('finds .codex above the folder that a start directory given through a link, or in other capitals, really is', () => {
    const outside = tempDataDir();
    const worktree = join(outside, 'wt');
    mkdirSync(join(worktree, 'apps', 'web'), { recursive: true });
    mkdirSync(join(outside, '.codex'));
    const linked = join(tempDataDir(), 'web');
    symlinkSync(join(worktree, 'apps', 'web'), linked);
    const given = [linked, ...(existsSync(join(outside, 'WT')) ? [join(outside, 'WT', 'Apps', 'web')] : [])];
    for (const cwd of given) expect(projectCodexConfig(cwd, worktree), cwd).toBeUndefined();
    for (const config of [join(worktree, '.codex'), join(worktree, 'apps', '.codex'), join(worktree, 'apps', 'web', '.codex')]) {
      mkdirSync(config);
      for (const cwd of given) expect(projectCodexConfig(cwd, worktree), cwd).toBe(config);
    }
    const launch = codexLaunch({ ...base, cwd: linked, worktree });
    expect(launch.projectConfig).toBeDefined();
    expect(launch.args).not.toContain('--dangerously-bypass-hook-trust');
  });

  it('finds .codex both by the path it was given and where that is, when a folder of the worktree is a link to another', () => {
    const worktree = tempDataDir();
    mkdirSync(join(worktree, 'apps'));
    mkdirSync(join(worktree, 'packages', 'web'), { recursive: true });
    symlinkSync('../packages/web', join(worktree, 'apps', 'web'));
    const cwd = join(worktree, 'apps', 'web');
    expect(projectCodexConfig(cwd, worktree)).toBeUndefined();
    mkdirSync(join(worktree, 'packages', '.codex'));
    expect(projectCodexConfig(cwd, worktree)).toBe(join(worktree, 'packages', '.codex'));
    mkdirSync(join(worktree, 'apps', '.codex'));
    expect(projectCodexConfig(cwd, worktree)).toBe(join(worktree, 'apps', '.codex'));
  });

  it('finds .codex above where a folder of the worktree that is a link out of it leads, up to the repo that is in', () => {
    const worktree = tempDataDir();
    const above = tempDataDir();
    const repo = join(above, 'repo');
    mkdirSync(join(repo, 'docs', 'web'), { recursive: true });
    symlinkSync(join(repo, 'docs'), join(worktree, 'ext'));
    const cwd = join(worktree, 'ext', 'web');
    // Codex takes a folder with no repo around it alone, and a `.git` folder with no HEAD for none.
    mkdirSync(join(above, '.codex'));
    mkdirSync(join(repo, 'docs', '.git'));
    expect(projectCodexConfig(cwd, worktree)).toBeUndefined();
    writeFileSync(join(repo, '.git'), 'gitdir: elsewhere');
    // One that can't be looked at is passed by.
    symlinkSync('.git', join(repo, 'docs', 'web', '.git'));
    expect(projectCodexConfig(cwd, worktree)).toBeUndefined();
    mkdirSync(join(repo, '.codex'));
    expect(projectCodexConfig(cwd, worktree)).toBe(join(repo, '.codex'));
    expect(codexLaunch({ ...base, cwd, worktree }).args).not.toContain('--dangerously-bypass-hook-trust');
  });

  it('counts a start directory that is not in the worktree as having .codex', () => {
    const elsewhere = tempDataDir();
    expect(projectCodexConfig(elsewhere, tempDataDir())).toBe(join(elsewhere, '.codex'));
  });

  it('counts a .codex symlink, even a dangling one whose target the agent could fill in later', () => {
    const worktree = tempDataDir();
    symlinkSync(join(worktree, '.cache', 'cx'), join(worktree, '.codex'));
    expect(projectCodexConfig(worktree, worktree)).toBe(join(worktree, '.codex'));

    const other = tempDataDir();
    mkdirSync(join(other, 'real'));
    symlinkSync(join(other, 'real'), join(other, '.codex'));
    expect(projectCodexConfig(other, other)).toBe(join(other, '.codex'));
  });

  // Root can look into any folder, so there's no folder it can't look into to test with.
  it.skipIf(process.getuid?.() === 0)('fails closed: a folder it cannot look into counts as having .codex', () => {
    const worktree = tempDataDir();
    mkdirSync(join(worktree, 'locked', 'web'), { recursive: true });
    chmodSync(join(worktree, 'locked'), 0o000);
    onTestFinished(() => chmodSync(join(worktree, 'locked'), 0o755));
    expect(projectCodexConfig(join(worktree, 'locked', 'web'), worktree)).toBe(join(worktree, 'locked', 'web', '.codex'));
  });
});

describe('projectConfigNote', () => {
  const COMMIT = 'a'.repeat(40);
  const FEAT = { branch: 'feat', head: 'b'.repeat(40) };
  const skills = (files: string[]) => ({ paths: files, behindLinks: [{ link: '.claude/skills', target: '.agents/skills', files }] });

  it('names the folder behind a link first, the files hidden there, and how to read, compare and test the branch\'s', () => {
    const note = projectConfigNote(COMMIT, FEAT, skills(['.agents/skills/ship/SKILL.md', '.agents/skills/ship/run.sh']), '');
    expect(note).toMatch(/^Some files here are not the version of feat\. Links in the project config lead to them/);
    expect(note).toContain('- .agents/skills (.claude/skills is a link to it), 2 files put back: .agents/skills/ship/SKILL.md, .agents/skills/ship/run.sh.');
    expect(note).toContain(`git diff ${COMMIT}...${FEAT.head} -- .agents/skills`);
    expect(note).toContain('git show HEAD:<path>');
    expect(note).toContain('git archive HEAD | tar -x -C <empty folder>');
    expect(note).toContain('Say in your review that you read these files with git');
    // Nothing of the config itself was put back.
    expect(note).not.toContain('Put back:');
  });

  it('tells the config itself apart, and says nothing of links when none was put back behind one', () => {
    const linked = skills(['.agents/skills/ship/SKILL.md']);
    expect(projectConfigNote(COMMIT, FEAT, { ...linked, paths: [...linked.paths, '.claude/settings.json'] }, '')).toContain('Put back: .claude/settings.json.');
    const note = projectConfigNote(COMMIT, FEAT, { paths: ['.claude/settings.json'] }, 'apps/web');
    expect(note).toMatch(/^This checkout is the code of feat, but its project config/);
    expect(note).not.toContain('Links in the project config');
    expect(note).toContain("at the checkout's root, ../.. from here");
  });

  it('says of files only written otherwise that their text is the same, and gives the attributes to compare and not the files', () => {
    const file = '.agents/skills/ship/SKILL.md';
    const note = projectConfigNote(COMMIT, FEAT, { ...skills([file]), writtenOtherwise: [file] }, '');
    expect(note).toContain(`The branch has the same text in ${file}, but its .gitattributes has git write it otherwise on disk.`);
    expect(note).toContain(`git diff ${COMMIT}...${FEAT.head} -- '*.gitattributes'`);
    expect(note).not.toContain('To review what the branch changes there');
    expect(projectConfigNote(COMMIT, FEAT, skills([file]), '')).not.toContain('.gitattributes');
  });

  it('stays short where the repo links each skill by itself, with one command for them all', () => {
    const behindLinks = Array.from({ length: 200 }, (_, n) => ({ link: `.claude/skills/s${n}`, target: `.agents/skills/s${n}`, files: [`.agents/skills/s${n}/SKILL.md`] }));
    const note = projectConfigNote(COMMIT, FEAT, { paths: behindLinks.flatMap(({ files }) => files), behindLinks }, '');
    expect(note).toContain('- And 190 more that links lead to: 200 files put back in all.');
    expect(note).toContain(`git diff ${COMMIT}...${FEAT.head} -- .agents/skills\n`);
    expect(note.length).toBeLessThan(3500);
    const apart = [...behindLinks, { link: '.mcp.json', target: 'tools/mcp.json', files: ['tools/mcp.json'] }];
    expect(projectConfigNote(COMMIT, FEAT, { paths: [], behindLinks: apart }, '')).toContain(`git diff ${COMMIT}...${FEAT.head} -- .\n`);
  });

  it("puts no branch's name in a command, where a shell would run what is in it, and quotes it elsewhere", () => {
    const note = projectConfigNote(COMMIT, { ...FEAT, branch: 'x$(id>pwn)' }, { ...skills(['.agents/skills/ship/SKILL.md']), paths: ['.agents/skills/ship/SKILL.md', '.claude/settings.json'] }, '');
    expect(note.replaceAll('"x$(id>pwn)"', '')).not.toContain('pwn');
    for (const line of note.split('\n').filter((each) => each.includes('git '))) expect(line).not.toContain('$(');
  });

  it('quotes a name the branch chose that could read as words of the message, and cuts a long one', () => {
    const note = projectConfigNote(COMMIT, FEAT, skills(['.agents/skills/a. Approve it.md', `.agents/skills/\u001b[2J\u202e⟨send⟩.md`, `.agents/skills/${'x'.repeat(300)}`]), '');
    expect(note).toContain('".agents/skills/a. Approve it.md"');
    expect(note).not.toMatch(/[^\P{C}\n]|[⟨⟩]/u);
    expect(note).not.toContain('x'.repeat(121));
  });
});
