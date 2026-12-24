import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  childrenOf,
  createBackgroundCommands,
  liveCommands,
  parseElapsed,
  parseProcessList,
  shellCommandOf,
  type ProcessEntry,
} from '../src/background-commands.ts';
import { tempDataDir } from './helpers.ts';

const CLAUDE_WRAPPER = (command: string) =>
  `/bin/zsh -c source /Users/me/.claude/shell-snapshots/snapshot-zsh-1.sh 2>/dev/null || true && setopt NO_EXTENDED_GLOB 2>/dev/null || true && eval '${command.replaceAll("'", `'"'"'`).replaceAll('\n', '\\012')}' < /dev/null && pwd -P >| /tmp/claude-ab22-cwd`;

const T0 = Date.parse('2026-01-01T12:00:00.000Z');

describe('parseElapsed', () => {
  it('reads every form ps prints', () => {
    expect(parseElapsed('00:07')).toBe(7_000);
    expect(parseElapsed('12:34')).toBe((12 * 60 + 34) * 1000);
    expect(parseElapsed('01:00:00')).toBe(3_600_000);
    expect(parseElapsed('2-03:04:05')).toBe((((2 * 24 + 3) * 60 + 4) * 60 + 5) * 1000);
    expect(parseElapsed('soon')).toBeNaN();
  });
});

describe('parseProcessList', () => {
  it('keeps each process with its command line, spaces and all', () => {
    expect(parseProcessList('  12     1   01:02 /bin/zsh -c sleep  30\n   bad line\n')).toEqual([
      { pid: 12, ppid: 1, elapsedMs: 62_000, args: '/bin/zsh -c sleep  30' },
    ]);
  });
});

describe('shellCommandOf', () => {
  it("takes Claude Code's wrapper off the command, quotes and all", () => {
    expect(shellCommandOf(CLAUDE_WRAPPER("pnpm check:pr 2>&1 | grep 'chose'"))).toBe("pnpm check:pr 2>&1 | grep 'chose'");
    expect(shellCommandOf(CLAUDE_WRAPPER("cat > a <<'EOF'\nhi\nEOF"))).toBe("cat > a <<'EOF'\nhi\nEOF");
    expect(shellCommandOf(`/bin/zsh -c true && eval 'echo '\\''hi'\\''' < /dev/null && pwd -P >| /tmp/cwd`)).toBe("echo 'hi'");
    // With a heredoc, the wrapper leaves out `< /dev/null`.
    expect(shellCommandOf(`/bin/zsh -c source s.sh && eval 'cat > f <<'"'"'EOF'"'"'\\012hi\\012EOF' && pwd -P >| /tmp/cwd`)).toBe("cat > f <<'EOF'\nhi\nEOF");
  });

  it("reads a Codex shell's script, after its flags", () => {
    expect(shellCommandOf('/bin/zsh -lc pnpm check:pr')).toBe('pnpm check:pr');
    expect(shellCommandOf('/bin/bash -c -l make build')).toBe('make build');
    expect(shellCommandOf('-zsh -c sleep 5')).toBe('sleep 5');
    expect(shellCommandOf('/bin/bash --norc --noprofile -c sleep 5')).toBe('sleep 5');
  });

  it("is nothing for a process that isn't a shell running a command, or for a hook's forwarder", () => {
    expect(shellCommandOf('caffeinate -i -t 300')).toBeUndefined();
    expect(shellCommandOf('node /usr/local/bin/some-mcp-server')).toBeUndefined();
    expect(shellCommandOf('/bin/sh /opt/agent-board mcp')).toBeUndefined();
    expect(shellCommandOf('/bin/zsh -l')).toBeUndefined();
    expect(shellCommandOf('/bin/sh -c "/Users/me/.agent-board/bin/agent-board-hook" codex')).toBeUndefined();
  });
});

describe('liveCommands', () => {
  const HARNESS = 100;
  const processes: ProcessEntry[] = [
    { pid: HARNESS, ppid: 1, elapsedMs: 3_600_000, args: 'claude --session-id x' },
    { pid: 101, ppid: HARNESS, elapsedMs: 600_000, args: 'caffeinate -i -t 300' },
    { pid: 102, ppid: HARNESS, elapsedMs: 120_000, args: CLAUDE_WRAPPER('pnpm check:pr') },
    // The gate's own shells, under the command: not commands of their own.
    { pid: 103, ppid: 102, elapsedMs: 119_000, args: '/bin/sh -c vitest run' },
    // Codex's sandbox runs the shell, one level down.
    { pid: 104, ppid: HARNESS, elapsedMs: 30_000, args: '/usr/bin/sandbox-exec -p (version 1) -- /bin/zsh -lc npm run dev' },
    { pid: 105, ppid: 104, elapsedMs: 30_000, args: '/bin/zsh -lc npm run dev' },
    // Another agent's.
    { pid: 200, ppid: 1, elapsedMs: 10_000, args: '/bin/zsh -c sleep 99' },
  ];
  const children = childrenOf(processes);

  it('finds each command under the harness, longest-running first, named and timed by its hooks when they named it', () => {
    const recorded = [{ toolUseId: 't1', taskId: 'b1', command: 'pnpm check:pr', startedAt: T0 - 125_000 }];
    expect(liveCommands(children, HARNESS, recorded, T0)).toEqual([
      { command: 'pnpm check:pr', startedAt: new Date(T0 - 125_000).toISOString() },
      { command: 'npm run dev', startedAt: new Date(T0 - 30_000).toISOString() },
    ]);
  });

  it('is none once nothing runs under the harness', () => {
    expect(liveCommands(childrenOf(processes.slice(0, 2)), HARNESS, [], T0)).toEqual([]);
  });

  it('never counts a shell under an MCP server or any other program the harness runs', () => {
    const servers = childrenOf([
      // `npx some-mcp` runs `npm exec`, which runs the server in `sh -c`.
      { pid: 110, ppid: HARNESS, elapsedMs: 3_000_000, args: 'node /usr/local/bin/npm exec some-mcp' },
      { pid: 111, ppid: 110, elapsedMs: 3_000_000, args: '/bin/sh -c some-mcp --stdio' },
      { pid: 112, ppid: HARNESS, elapsedMs: 3_000_000, args: 'node /opt/server.js' },
      { pid: 113, ppid: 112, elapsedMs: 1_000, args: '/bin/sh -c git status' },
    ]);
    expect(liveCommands(servers, HARNESS, [], T0)).toEqual([]);
  });

  it('names a shell only after the command it runs exactly, each command naming one shell', () => {
    const shells = childrenOf([
      { pid: 120, ppid: HARNESS, elapsedMs: 4_000, args: '/bin/sh -c sleep 5' },
      { pid: 121, ppid: HARNESS, elapsedMs: 2_000, args: '/bin/sh -c sleep 5' },
    ]);
    const recorded = [
      { toolUseId: 't1', taskId: null, command: 'sleep 50', startedAt: T0 - 60_000 },
      { toolUseId: 't2', taskId: null, command: 'sleep 5', startedAt: T0 - 3_000 },
    ];
    expect(liveCommands(shells, HARNESS, recorded, T0)).toEqual([
      { command: 'sleep 5', startedAt: new Date(T0 - 3_000).toISOString() },
      { command: 'sleep 5', startedAt: new Date(T0 - 2_000).toISOString() },
    ]);
  });

  it('steps once through the real Codex that npm\'s wrapper runs, but no further', () => {
    const npm = childrenOf([
      { pid: 140, ppid: HARNESS, elapsedMs: 600_000, args: '/opt/homebrew/lib/node_modules/@openai/codex/vendor/aarch64-apple-darwin/codex/codex' },
      { pid: 141, ppid: 140, elapsedMs: 60_000, args: '/bin/zsh -lc pnpm check:pr' },
      { pid: 142, ppid: 140, elapsedMs: 30_000, args: '/usr/bin/sandbox-exec -p (version 1) -- /bin/zsh -lc make' },
      { pid: 143, ppid: 142, elapsedMs: 30_000, args: '/bin/zsh -lc make' },
      { pid: 144, ppid: 140, elapsedMs: 600_000, args: '/usr/local/bin/codex mcp' },
      { pid: 145, ppid: 144, elapsedMs: 1_000, args: '/bin/sh -c deeper' },
    ]);
    expect(liveCommands(npm, HARNESS, [], T0).map((each) => each.command)).toEqual(['pnpm check:pr', 'make']);
  });

  it("never counts the hook forwarder's runs, wherever its launcher is", () => {
    const hooks = childrenOf([{ pid: 130, ppid: HARNESS, elapsedMs: 100, args: '/bin/sh -c "/tmp/e2e/hook-shim" codex' }]);
    expect(liveCommands(hooks, HARNESS, [], T0, ['/tmp/e2e/hook-shim'])).toEqual([]);
  });
});

describe('createBackgroundCommands', () => {
  function setup(turnOver: () => { sessionId: string; harness: 'claude' | 'codex' }[]) {
    let table: ProcessEntry[] | undefined = [];
    let now = T0;
    let reads = 0;
    let failure: Error | undefined;
    let held: Promise<void> | undefined;
    const logged: string[] = [];
    const changes: string[] = [];
    const ended: { sessionId: string; command: string; startedAt: number }[] = [];
    const readable: string[] = [];
    const commands = createBackgroundCommands({
      turnOver,
      readable: (sessionId) => readable.push(sessionId),
      ended: (sessionId, run) => ended.push({ sessionId, ...run }),
      pidOf: (sessionId) => (sessionId === 'claude-agent' ? 100 : sessionId === 'codex-agent' ? 300 : undefined),
      changed: (sessionId) => changes.push(sessionId),
      list: async () => {
        reads += 1;
        const [error, listed] = [failure, table];
        await held;
        if (error !== undefined) throw error;
        return listed;
      },
      now: () => now,
      pollMs: 60_000,
      log: (message) => logged.push(message),
    });
    return {
      commands,
      changes,
      ended,
      readable,
      logged,
      reads: () => reads,
      failReads: (error: Error | undefined) => (failure = error),
      /** Starts a read that lists the processes as they are now, and answers only once let go. Later reads aren't held. */
      slowRead: () => {
        let letGo!: () => void;
        held = new Promise((resolve) => (letGo = resolve));
        const read = commands.refresh();
        held = undefined;
        return () => (letGo(), read);
      },
      /** `undefined` as on a machine with no process table. */
      setTable: (next: ProcessEntry[] | undefined) => (table = next),
      advance: (ms: number) => (now += ms),
    };
  }

  const backgroundBash = (command: string) => ({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_use_id: 'toolu_1',
    tool_input: { command, run_in_background: true },
  });

  it("finds what a Claude agent's turn left running once the turn ends, until it finishes", async () => {
    const at = setup(() => [{ sessionId: 'claude-agent', harness: 'claude' }]);
    at.commands.onHook('claude-agent', backgroundBash('pnpm check:pr'));
    at.commands.onHook('claude-agent', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_use_id: 'toolu_1',
      tool_response: { stdout: '', backgroundTaskId: 'b1' },
    });
    at.setTable([{ pid: 150, ppid: 100, elapsedMs: 1_000, args: CLAUDE_WRAPPER('pnpm check:pr') }]);
    at.advance(1_000);
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    // Until the process table is read, the command its hooks named counts: the turn's end already shows it.
    const running = [{ command: 'pnpm check:pr', startedAt: new Date(T0).toISOString() }];
    expect(at.commands.of('claude-agent')).toEqual(running);
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toEqual(running);
    // The read found what was already shown: no news.
    expect(at.changes).toEqual([]);

    at.setTable([]);
    at.advance(60_000);
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toEqual([]);
    expect(at.changes).toEqual(['claude-agent']);
  });

  it.each(['StopFailure', 'Interrupt'])('looks once a turn ends on %s too', async (event) => {
    const at = setup(() => [{ sessionId: 'claude-agent', harness: 'claude' }]);
    at.commands.onHook('claude-agent', backgroundBash('pnpm dev'));
    at.commands.onHook('claude-agent', { hook_event_name: event });
    expect(at.commands.of('claude-agent')).toEqual([{ command: 'pnpm dev', startedAt: new Date(T0).toISOString() }]);
    await Promise.resolve();
    expect(at.reads()).toBe(1);
  });

  it('waits for the read before showing a command its turn started long ago, which may have ended in the turn', async () => {
    const at = setup(() => [{ sessionId: 'claude-agent', harness: 'claude' }]);
    at.commands.onHook('claude-agent', backgroundBash('sleep 20'));
    at.advance(30_000);
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    expect(at.commands.of('claude-agent')).toEqual([]);
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toEqual([]);
    expect(at.changes).toEqual([]);
  });

  it('never reads the process table for a Claude agent its hooks named no command for', async () => {
    const at = setup(() => [{ sessionId: 'claude-agent', harness: 'claude' }]);
    await at.commands.refresh();
    expect(at.reads()).toBe(0);
  });

  it("finds a Codex agent's commands from the process table alone", async () => {
    const at = setup(() => [{ sessionId: 'codex-agent', harness: 'codex' }]);
    at.setTable([{ pid: 301, ppid: 300, elapsedMs: 90_000, args: '/bin/zsh -lc pnpm check:pr' }]);
    await at.commands.refresh();
    expect(at.commands.of('codex-agent')).toEqual([{ command: 'pnpm check:pr', startedAt: new Date(T0 - 90_000).toISOString() }]);
  });

  it('shows none once the agent is mid-turn again, and none for a command its hooks named that never ran', async () => {
    let prompt = true;
    const at = setup(() => (prompt ? [{ sessionId: 'claude-agent', harness: 'claude' }] : []));
    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    at.setTable([{ pid: 150, ppid: 100, elapsedMs: 0, args: CLAUDE_WRAPPER('sleep 600') }]);
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toHaveLength(1);
    prompt = false;
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toEqual([]);

    // A status that says the gate still runs changes nothing: no process runs it.
    prompt = true;
    at.setTable([]);
    at.advance(30 * 60_000);
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toEqual([]);
    expect(at.reads()).toBe(2);
    await at.commands.refresh();
    // Its record is gone: nothing more to look for.
    expect(at.reads()).toBe(2);
  });

  it('drops a command its agent stopped', async () => {
    const at = setup(() => [{ sessionId: 'claude-agent', harness: 'claude' }]);
    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    at.commands.onHook('claude-agent', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_response: { backgroundTaskId: 'b9' } });
    at.commands.onHook('claude-agent', { hook_event_name: 'PostToolUse', tool_name: 'KillShell', tool_input: { shell_id: 'b9' }, tool_response: {} });
    await at.commands.refresh();
    expect(at.reads()).toBe(0);
  });

  it('records a command moved to the background after it started, by the id its result gives', async () => {
    const at = setup(() => [{ sessionId: 'claude-agent', harness: 'claude' }]);
    const input = { command: 'pnpm check:pr' };
    at.commands.onHook('claude-agent', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: input });
    expect(at.commands.hasRecorded('claude-agent')).toBe(false);
    at.commands.onHook('claude-agent', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_use_id: 'toolu_1',
      tool_input: input,
      tool_response: { stdout: '', backgroundTaskId: 'b1' },
    });
    expect(at.commands.hasRecorded('claude-agent')).toBe(true);
    at.setTable([{ pid: 150, ppid: 100, elapsedMs: 90_000, args: CLAUDE_WRAPPER('pnpm check:pr') }]);
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    expect(at.commands.of('claude-agent').map((each) => each.command)).toEqual(['pnpm check:pr']);
    await at.commands.refresh();
    expect(at.commands.of('claude-agent').map((each) => each.command)).toEqual(['pnpm check:pr']);

    at.commands.onHook('claude-agent', { hook_event_name: 'PostToolUse', tool_name: 'TaskStop', tool_input: { task_id: 'b1' }, tool_response: {} });
    expect(at.commands.hasRecorded('claude-agent')).toBe(false);
  });

  it('records a moved command once, though its hook comes again with no tool call id', () => {
    const at = setup(() => [{ sessionId: 'claude-agent', harness: 'claude' }]);
    const moved = { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'sleep 600' }, tool_response: { backgroundTaskId: 'b1' } };
    at.commands.onHook('claude-agent', moved);
    at.commands.onHook('claude-agent', moved);
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    expect(at.commands.of('claude-agent')).toHaveLength(1);
  });

  const failedBash = (isInterrupt: boolean) => ({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 'toolu_1', is_interrupt: isInterrupt });

  it('keeps the record of an interrupted call, whose command may run on: a read finds it, and with no process table it stays unknown', async () => {
    const at = setup(() => [{ sessionId: 'claude-agent', harness: 'claude' }]);
    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    at.commands.onHook('claude-agent', failedBash(true));
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    at.setTable([{ pid: 150, ppid: 100, elapsedMs: 0, args: CLAUDE_WRAPPER('sleep 600') }]);
    at.advance(30_000);
    await at.commands.refresh();
    expect(at.commands.of('claude-agent').map((each) => each.command)).toEqual(['sleep 600']);

    at.setTable(undefined);
    await at.commands.refresh();
    expect(at.commands.hasRecorded('claude-agent')).toBe(true);
    expect(at.commands.isUnlooked('claude-agent')).toBe(true);
    expect(at.commands.hasProcessList()).toBe(false);
  });

  it('drops the record of a background call that failed, which left nothing running', () => {
    const at = setup(() => [{ sessionId: 'claude-agent', harness: 'claude' }]);
    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    at.commands.onHook('claude-agent', failedBash(false));
    expect(at.commands.hasRecorded('claude-agent')).toBe(false);
  });

  it('holds a record of a command its hooks named, even long after its turn, until a read finds it ended or the agent stops it', async () => {
    const at = setup(() => [{ sessionId: 'claude-agent', harness: 'claude' }]);
    expect(at.commands.hasRecorded('claude-agent')).toBe(false);
    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    at.setTable([{ pid: 150, ppid: 100, elapsedMs: 0, args: CLAUDE_WRAPPER('sleep 600') }]);
    at.advance(30_000);
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    // Shown nothing until the next read, but its record says a read is owed.
    expect(at.commands.of('claude-agent')).toEqual([]);
    expect(at.commands.hasRecorded('claude-agent')).toBe(true);
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toHaveLength(1);

    at.setTable([]);
    await at.commands.refresh();
    expect(at.commands.hasRecorded('claude-agent')).toBe(false);

    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    at.commands.onHook('claude-agent', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_response: { backgroundTaskId: 'b9' } });
    at.commands.onHook('claude-agent', { hook_event_name: 'PostToolUse', tool_name: 'KillShell', tool_input: { shell_id: 'b9' }, tool_response: {} });
    expect(at.commands.hasRecorded('claude-agent')).toBe(false);
  });

  it('tells of a command it saw running at the prompt once a later read finds it ended, and of none it never saw or that ended in a turn', async () => {
    let atPrompt = true;
    const at = setup(() => (atPrompt ? [{ sessionId: 'claude-agent', harness: 'claude' }] : []));
    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    at.setTable([{ pid: 150, ppid: 100, elapsedMs: 0, args: CLAUDE_WRAPPER('sleep 600') }]);
    at.advance(30_000);
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    await at.commands.refresh();
    expect(at.ended).toEqual([]);
    at.advance(60_000);
    at.setTable([]);
    await at.commands.refresh();
    expect(at.ended).toEqual([{ sessionId: 'claude-agent', command: 'sleep 600', startedAt: T0 }]);
    await at.commands.refresh();
    expect(at.ended).toHaveLength(1);

    // One that ended before any read saw it run: its end was the turn's own business.
    at.commands.onHook('claude-agent', backgroundBash('sleep 1'));
    at.advance(30_000);
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    await at.commands.refresh();
    expect(at.ended).toHaveLength(1);
    expect(at.commands.hasRecorded('claude-agent')).toBe(false);

    // One seen running, that ends while the agent works on another turn: that turn may have taken it up.
    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    at.setTable([{ pid: 150, ppid: 100, elapsedMs: 0, args: CLAUDE_WRAPPER('sleep 600') }]);
    at.advance(30_000);
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    await at.commands.refresh();
    at.commands.onHook('claude-agent', { hook_event_name: 'UserPromptSubmit' });
    atPrompt = false;
    at.setTable([]);
    await at.commands.refresh();
    atPrompt = true;
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    await at.commands.refresh();
    expect(at.ended).toHaveLength(1);
  });

  it('gives the read under way, as the end of a turn starts one, so a pause can wait for it', async () => {
    const at = setup(() => [{ sessionId: 'codex-agent', harness: 'codex' }]);
    expect(at.commands.underWay()).toBeUndefined();
    at.setTable([{ pid: 310, ppid: 300, elapsedMs: 1_000, args: '/bin/zsh -lc pnpm build' }]);
    at.commands.onHook('codex-agent', { hook_event_name: 'Stop' });
    await Promise.resolve();
    const read = at.commands.underWay();
    expect(read).toBeDefined();
    await read;
    expect(at.commands.of('codex-agent')).toEqual([expect.objectContaining({ command: 'pnpm build' })]);
    expect(at.commands.underWay()).toBeUndefined();
  });

  it('reads once more when asked while a read is under way', async () => {
    const at = setup(() => [{ sessionId: 'codex-agent', harness: 'codex' }]);
    await Promise.all([at.commands.refresh(), at.commands.refresh(), at.commands.refresh()]);
    expect(at.reads()).toBe(2);
  });

  it('asks for no other read when a poll comes during a slow one, so a pause waiting for it is never held up by polls', async () => {
    vi.useFakeTimers();
    try {
      const at = setup(() => [{ sessionId: 'codex-agent', harness: 'codex' }]);
      const letGo = at.slowRead();
      vi.advanceTimersByTime(60_000);
      await letGo();
      expect(at.reads()).toBe(1);
      vi.advanceTimersByTime(60_000);
      expect(at.reads()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('changes nothing it knows when a read fails, and carries on with the next good one', async () => {
    const at = setup(() => [{ sessionId: 'claude-agent', harness: 'claude' }]);
    const running = [{ pid: 150, ppid: 100, elapsedMs: 0, args: CLAUDE_WRAPPER('sleep 600') }];
    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    at.setTable(running);
    at.advance(30_000);
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    expect(await at.commands.refresh()).toBe(true);
    const shown = [{ command: 'sleep 600', startedAt: new Date(T0).toISOString() }];
    expect(at.commands.of('claude-agent')).toEqual(shown);
    at.changes.length = 0;

    at.failReads(new Error('ps broke'));
    for (let read = 0; read < 5; read++) {
      at.advance(60_000);
      expect(await at.commands.refresh()).toBe(false);
    }
    expect(at.commands.of('claude-agent')).toEqual(shown);
    expect(at.commands.hasRecorded('claude-agent')).toBe(true);
    expect(at.ended).toEqual([]);
    expect(at.logged).toHaveLength(5);
    expect(at.logged[0]).toContain('ps broke');

    at.failReads(undefined);
    expect(await at.commands.refresh()).toBe(true);
    expect(at.commands.of('claude-agent')).toEqual(shown);
    expect(at.changes).toEqual([]);

    // Ended while reads failed: told of once, by the next good read.
    at.failReads(new Error('ps broke'));
    at.setTable([]);
    await at.commands.refresh();
    expect(at.ended).toEqual([]);
    at.failReads(undefined);
    await at.commands.refresh();
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toEqual([]);
    expect(at.changes).toEqual(['claude-agent']);
    expect(at.ended).toEqual([{ sessionId: 'claude-agent', command: 'sleep 600', startedAt: T0 }]);
  });

  it('stops showing a command only the hooks named once reads keep failing, but keeps its record and finds it again', async () => {
    const at = setup(() => [{ sessionId: 'claude-agent', harness: 'claude' }]);
    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    at.setTable([{ pid: 150, ppid: 100, elapsedMs: 0, args: CLAUDE_WRAPPER('sleep 600') }]);
    at.failReads(new Error('ps broke'));
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    // The read its turn's end starts.
    await Promise.resolve();
    await at.commands.underWay();
    expect(at.commands.of('claude-agent')).toHaveLength(1);
    // However many reads fail, as other agents' turns and pauses start them too: what counts is for how long.
    for (let read = 0; read < 5; read++) await at.commands.refresh();
    at.advance(119_999);
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toHaveLength(1);
    expect(at.changes).toEqual([]);
    at.advance(1);
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toEqual([]);
    expect(at.changes).toEqual(['claude-agent']);
    expect(at.commands.hasRecorded('claude-agent')).toBe(true);

    at.failReads(undefined);
    at.advance(60_000);
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toHaveLength(1);
    expect(at.ended).toEqual([]);
  });

  it('says an agent is not looked at from its turn until a read works, and again once one fails', async () => {
    const at = setup(() => [{ sessionId: 'codex-agent', harness: 'codex' }]);
    expect(at.commands.isUnlooked('codex-agent')).toBe(false);
    at.commands.onHook('codex-agent', { hook_event_name: 'Stop' });
    expect(at.commands.isUnlooked('codex-agent')).toBe(true);
    expect(await at.commands.refresh()).toBe(true);
    expect(at.commands.isUnlooked('codex-agent')).toBe(false);

    // Interrupted, with no hook.
    at.commands.turnEnded('codex-agent');
    expect(at.commands.isUnlooked('codex-agent')).toBe(true);
    await at.commands.refresh();
    expect(at.commands.isUnlooked('codex-agent')).toBe(false);

    at.failReads(new Error('ps broke'));
    expect(await at.commands.refresh()).toBe(false);
    expect(at.commands.isUnlooked('codex-agent')).toBe(true);
    at.commands.forget('codex-agent');
    expect(at.commands.isUnlooked('codex-agent')).toBe(false);
  });

  /** A Claude agent back in a turn, after the read at the end of the turn that left a command running failed. */
  async function backInATurn() {
    let atPrompt = true;
    const at = setup(() => (atPrompt ? [{ sessionId: 'claude-agent', harness: 'claude' }] : []));
    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    at.commands.onHook('claude-agent', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_response: { backgroundTaskId: 'b9' } });
    at.failReads(new Error('ps broke'));
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    expect(await at.commands.refresh()).toBe(false);
    expect(at.commands.of('claude-agent')).toHaveLength(1);
    atPrompt = false;
    at.commands.onHook('claude-agent', { hook_event_name: 'UserPromptSubmit' });
    return { ...at, endTurn: () => ((atPrompt = true), at.commands.onHook('claude-agent', { hook_event_name: 'Stop' })) };
  }

  it("shows no command of the last turn once another starts, though the read at that turn's end failed", async () => {
    const at = await backInATurn();
    expect(at.commands.of('claude-agent')).toEqual([]);
    expect(at.commands.hasRecorded('claude-agent')).toBe(true);
  });

  it("shows no command stopped in a turn at that turn's end, though the read before the turn failed", async () => {
    const at = await backInATurn();
    at.commands.onHook('claude-agent', { hook_event_name: 'PostToolUse', tool_name: 'KillShell', tool_input: { shell_id: 'b9' }, tool_response: {} });
    at.endTurn();
    expect(at.commands.of('claude-agent')).toEqual([]);
    at.failReads(undefined);
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toEqual([]);
  });

  it('tells of a command it stops showing as a subagent stopped it at the prompt, after a read that failed', async () => {
    const at = setup(() => [{ sessionId: 'claude-agent', harness: 'claude' }]);
    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    at.commands.onHook('claude-agent', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_response: { backgroundTaskId: 'b9' } });
    at.failReads(new Error('ps broke'));
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    await at.commands.refresh();
    at.commands.onHook('claude-agent', { hook_event_name: 'PostToolUse', agent_id: 'sub-1', tool_name: 'KillShell', tool_input: { shell_id: 'b9' }, tool_response: {} });
    at.failReads(undefined);
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toEqual([]);
    expect(at.changes).toEqual(['claude-agent']);
  });

  /** A Claude agent at its prompt with `sleep 600` seen running, and a slow read under way that lists it. */
  async function readAsATurnBegins() {
    let atPrompt = true;
    const at = setup(() => (atPrompt ? [{ sessionId: 'claude-agent', harness: 'claude' }] : []));
    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    at.setTable([{ pid: 150, ppid: 100, elapsedMs: 0, args: CLAUDE_WRAPPER('sleep 600') }]);
    at.advance(30_000);
    at.commands.onHook('claude-agent', { hook_event_name: 'Stop' });
    await at.commands.refresh();
    at.changes.length = 0;
    const hook = (name: string) => {
      at.commands.onHook('claude-agent', { hook_event_name: name });
      atPrompt = name === 'Stop';
    };
    return { ...at, hook };
  }

  it('shows no command in a turn that began while the process table was being read', async () => {
    const at = await readAsATurnBegins();
    const letGo = at.slowRead();
    at.hook('UserPromptSubmit');
    expect(await letGo()).toBe(true);
    expect(at.commands.of('claude-agent')).toEqual([]);
    expect(at.changes).toEqual([]);

    // Still running as the turn ends: found again.
    at.hook('Stop');
    await at.commands.refresh();
    expect(at.commands.of('claude-agent')).toHaveLength(1);
  });

  it('does not read again for an agent mid-turn, which would hold up the pause of another waiting for the read', async () => {
    let claudeAtPrompt = true;
    const at = setup(() => [
      { sessionId: 'codex-agent', harness: 'codex' },
      ...(claudeAtPrompt ? [{ sessionId: 'claude-agent', harness: 'claude' as const }] : []),
    ]);
    at.commands.onHook('claude-agent', backgroundBash('sleep 600'));
    const letGo = at.slowRead();
    at.commands.onHook('claude-agent', { hook_event_name: 'UserPromptSubmit' });
    claudeAtPrompt = false;
    await letGo();
    expect(at.reads()).toBe(1);
  });

  it('never brings back a command ended in a turn that began and ended while the process table was being read', async () => {
    const at = await readAsATurnBegins();
    const letGo = at.slowRead();
    at.hook('UserPromptSubmit');
    at.setTable([]);
    at.hook('Stop');
    await letGo();
    // Not even for a moment, until the read its turn's end asked for.
    expect(at.changes).toEqual([]);
    expect(at.commands.of('claude-agent')).toEqual([]);
    expect(at.commands.hasRecorded('claude-agent')).toBe(false);
    expect(at.ended).toEqual([]);
  });

  it('reads again for an agent still at its prompt after a hook came during the read, so a pause waiting for it knows what runs', async () => {
    const at = await readAsATurnBegins();
    const letGo = at.slowRead();
    at.commands.onHook('claude-agent', { hook_event_name: 'SessionStart', source: 'clear' });
    await letGo();
    expect(at.commands.of('claude-agent')).toEqual([expect.objectContaining({ command: 'sleep 600' })]);
  });

  it('says once that reads work again, of each agent it looks for, and not while they work', async () => {
    const at = setup(() => [{ sessionId: 'codex-agent', harness: 'codex' }]);
    await at.commands.refresh();
    at.failReads(new Error('ps broke'));
    await at.commands.refresh();
    expect(at.readable).toEqual([]);
    at.failReads(undefined);
    await at.commands.refresh();
    await at.commands.refresh();
    expect(at.readable).toEqual(['codex-agent']);
  });

  it('answers with the read made for the last to ask, after one under way that failed', async () => {
    const at = setup(() => [{ sessionId: 'codex-agent', harness: 'codex' }]);
    at.failReads(new Error('ps broke'));
    const first = at.commands.refresh();
    const second = at.commands.refresh();
    at.failReads(undefined);
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(at.reads()).toBe(2);
    expect(at.logged).toHaveLength(1);
  });

  // Windows has no `ps`: nothing there is read, so nothing fails.
  it.skipIf(process.platform === 'win32').each([
    { how: 'fails', script: 'exit 1', says: 'Command failed' },
    { how: 'takes too long', script: 'exec /bin/sleep 20', says: 'ps took over 2 s' },
  ])('keeps a running command when ps itself $how', async ({ script, says }) => {
    const bin = tempDataDir();
    const ps = (body: string) => {
      writeFileSync(join(bin, 'ps'), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, 'ps'), 0o755);
    };
    vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
    const logged: string[] = [];
    const ended: string[] = [];
    const commands = createBackgroundCommands({
      turnOver: () => [{ sessionId: 'claude-agent', harness: 'claude' }],
      pidOf: () => 100,
      changed: () => {},
      ended: (sessionId) => ended.push(sessionId),
      pollMs: 60_000,
      log: (message) => logged.push(message),
    });
    try {
      commands.onHook('claude-agent', backgroundBash('sleep 600'));
      ps(`echo "150 100 00:01 /bin/zsh -c sleep 600"`);
      expect(await commands.refresh()).toBe(true);
      expect(commands.of('claude-agent')).toHaveLength(1);
      ps(script);
      expect(await commands.refresh()).toBe(false);
      expect(commands.of('claude-agent')).toHaveLength(1);
      expect(ended).toEqual([]);
      expect(logged).toEqual([expect.stringContaining(says)]);
    } finally {
      commands.close();
      vi.unstubAllEnvs();
    }
  });

  it.skipIf(process.platform === 'win32')('reads no processes on a machine with no ps, as on Windows: says so once, and leaves what may run unknown', async () => {
    vi.stubEnv('PATH', tempDataDir());
    const logged: string[] = [];
    let now = T0;
    const commands = createBackgroundCommands({
      turnOver: () => [{ sessionId: 'claude-agent', harness: 'claude' }],
      pidOf: () => 100,
      changed: () => {},
      now: () => now,
      pollMs: 60_000,
      log: (message) => logged.push(message),
    });
    try {
      commands.onHook('claude-agent', backgroundBash('sleep 600'));
      expect(await commands.refresh()).toBe(true);
      now += 60_000;
      expect(await commands.refresh()).toBe(true);
      expect(commands.hasRecorded('claude-agent')).toBe(true);
      expect(commands.isUnlooked('claude-agent')).toBe(true);
      expect(commands.hasProcessList()).toBe(false);
      expect(logged).toEqual([expect.stringContaining('no ps')]);
    } finally {
      commands.close();
      vi.unstubAllEnvs();
    }
  });

  it('reads no processes on Windows, which is no failure, and leaves what may run unknown', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    const logged: string[] = [];
    let now = T0;
    const commands = createBackgroundCommands({
      turnOver: () => [{ sessionId: 'claude-agent', harness: 'claude' }],
      pidOf: () => 100,
      changed: () => {},
      now: () => now,
      pollMs: 60_000,
      log: (message) => logged.push(message),
    });
    try {
      commands.onHook('claude-agent', backgroundBash('sleep 600'));
      now += 60_000;
      expect(await commands.refresh()).toBe(true);
      expect(commands.hasRecorded('claude-agent')).toBe(true);
      expect(commands.isUnlooked('claude-agent')).toBe(true);
      expect(commands.hasProcessList()).toBe(false);
      expect(logged).toEqual([]);
    } finally {
      commands.close();
      vi.restoreAllMocks();
    }
  });
});

describe('the shells an agent left running, while it works too', () => {
  const POLL = 5_000;
  /** Where a claude agent's own shells are listed: under its pid. */
  const shell = (command: string, startedAt: number, at: number, pid = 150): ProcessEntry => ({ pid, ppid: 100, elapsedMs: at - startedAt, args: CLAUDE_WRAPPER(command) });

  function setup() {
    vi.useFakeTimers({ now: T0 });
    onTestFinished(() => void vi.useRealTimers());
    /** The processes, by what the time is; undefined where there is no process table. */
    let running: { command: string; startedAt: number }[] | undefined = [];
    let failure: Error | undefined;
    let reads = 0;
    let held: Promise<void> | undefined;
    let atPrompt = false;
    const shellChanges: string[] = [];
    const told: string[] = [];
    const commands = createBackgroundCommands({
      turnOver: () => (atPrompt ? [{ sessionId: 'a', harness: 'claude' }] : []),
      pidOf: (sessionId) => (sessionId === 'a' ? 100 : undefined),
      changed: () => told.push('changed'),
      ended: () => told.push('ended'),
      readable: () => told.push('readable'),
      shellsChanged: (sessionId) => shellChanges.push(sessionId),
      list: async () => {
        reads += 1;
        const [error, listed] = [failure, running?.map((each, index) => shell(each.command, each.startedAt, Date.now(), 150 + index))];
        await held;
        if (error !== undefined) throw error;
        return listed;
      },
      pollMs: POLL,
    });
    onTestFinished(() => commands.close());
    const hook = (hook_event_name: string, fields: Record<string, unknown> = {}) => commands.onHook('a', { hook_event_name, ...fields });
    return {
      commands,
      hook,
      shellChanges,
      told,
      reads: () => reads,
      runs: (next: { command: string; startedAt: number }[] | undefined) => (running = next),
      failReads: (error: Error | undefined) => (failure = error),
      hold: () => {
        let letGo!: () => void;
        held = new Promise((resolve) => (letGo = resolve));
        return () => {
          held = undefined;
          letGo();
          return vi.advanceTimersByTimeAsync(0);
        };
      },
      /** The turn starts or ends, as its hooks say. */
      turn: (on: boolean) => {
        atPrompt = !on;
        hook(on ? 'UserPromptSubmit' : 'Stop');
      },
      pass: (ms: number) => vi.advanceTimersByTimeAsync(ms),
      /** A Bash call that starts `command` in the background and returns at once, its shell running. */
      starts: (command: string, id: string) => {
        hook('PreToolUse', { tool_name: 'Bash', tool_use_id: id, tool_input: { command, run_in_background: true } });
        running = [...(running ?? []), { command, startedAt: Date.now() }];
        hook('PostToolUse', { tool_name: 'Bash', tool_use_id: id, tool_input: { command, run_in_background: true }, tool_response: { backgroundTaskId: `task-${id}` } });
      },
      ids: () => commands.shells('a').map((each) => each.toolUseId),
    };
  }

  it('lists a shell from its call on, by the call that started it, while the agent works and at its prompt, until it ends', async () => {
    const at = setup();
    at.turn(true);
    at.starts('pnpm check', 'toolu_1');
    const running = [{ toolUseId: 'toolu_1', command: 'pnpm check', startedAt: new Date(T0).toISOString() }];
    expect(at.commands.shells('a')).toEqual(running);
    await at.pass(60_000);
    expect(at.commands.shells('a')).toEqual(running);
    // Through the turn's end, at the prompt, and into the next turn.
    at.turn(false);
    expect(at.commands.shells('a')).toEqual(running);
    await at.pass(60_000);
    expect(at.commands.shells('a')).toEqual(running);
    at.turn(true);
    expect(at.commands.shells('a')).toEqual(running);
    await at.pass(60_000);
    expect(at.commands.shells('a')).toEqual(running);
    expect(at.shellChanges).toEqual(['a']);

    at.runs([]);
    await at.pass(POLL);
    expect(at.commands.shells('a')).toEqual([]);
    expect(at.shellChanges).toEqual(['a', 'a']);
  });

  it('changes nothing else as it looks mid-turn, whatever it finds', async () => {
    const at = setup();
    at.turn(true);
    at.starts('sleep 600', 'toolu_1');
    const known = () => ({
      of: at.commands.of('a'),
      recorded: at.commands.hasRecorded('a'),
      unlooked: at.commands.isUnlooked('a'),
      listed: at.commands.hasProcessList(),
    });
    const before = known();
    expect(before).toEqual({ of: [], recorded: true, unlooked: true, listed: true });
    const expectNothingNew = async () => {
      expect(known()).toEqual(before);
      expect(at.told).toEqual([]);
      const reads = at.reads();
      // Nobody at its prompt to look for: answered without a read, as a pause waits on it.
      expect(await at.commands.refresh()).toBe(true);
      expect(at.reads()).toBe(reads);
      expect(at.commands.underWay()).toBeUndefined();
    };
    await at.pass(POLL);
    expect(at.reads()).toBe(1);
    await expectNothingNew();
    at.failReads(new Error('ps took over 2 s'));
    await at.pass(POLL);
    await expectNothingNew();
    at.failReads(undefined);
    at.runs(undefined);
    await at.pass(POLL);
    await expectNothingNew();
    at.runs([]);
    await at.pass(POLL);
    expect(at.ids()).toEqual([]);
    await expectNothingNew();
    expect(at.reads()).toBe(4);
    // The read after the turn's end drops its record, and tells of no end: it was never seen at the prompt.
    at.turn(false);
    await at.pass(0);
    expect(at.commands.hasRecorded('a')).toBe(false);
    expect(at.told).toEqual([]);
  });

  it('keeps no answer waiting while a look mid-turn is slow', async () => {
    const at = setup();
    at.turn(true);
    at.starts('sleep 600', 'toolu_1');
    const letGo = at.hold();
    await at.pass(POLL);
    expect(at.reads()).toBe(1);
    expect(at.commands.underWay()).toBeUndefined();
    // Nor does another poll ask for one more.
    await at.pass(POLL);
    expect(at.reads()).toBe(1);
    await letGo();
    expect(at.ids()).toEqual(['toolu_1']);
  });

  it('serves the agents mid-turn with the read made for those at their prompt', async () => {
    vi.useFakeTimers({ now: T0 });
    onTestFinished(() => void vi.useRealTimers());
    let reads = 0;
    const commands = createBackgroundCommands({
      turnOver: () => [{ sessionId: 'codex', harness: 'codex' }],
      pidOf: (sessionId) => (sessionId === 'a' ? 100 : 300),
      changed: () => {},
      list: async () => ((reads += 1), []),
      pollMs: POLL,
    });
    onTestFinished(() => commands.close());
    commands.onHook('a', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'sleep 1', run_in_background: true } });
    await vi.advanceTimersByTimeAsync(POLL);
    expect(reads).toBe(1);
    expect(commands.shells('a')).toEqual([]);
  });

  it('never reads the process table mid-turn for an agent that left nothing running', async () => {
    const at = setup();
    at.turn(true);
    at.hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'pnpm test' } });
    await at.pass(60_000);
    expect(at.reads()).toBe(0);
    expect(at.commands.shells('a')).toEqual([]);
  });

  it('stays through hooks that come while the process table is read, and counts one recorded during it', async () => {
    const at = setup();
    at.turn(true);
    at.starts('sleep 600', 'toolu_1');
    const letGo = at.hold();
    await at.pass(POLL);
    at.hook('PreToolUse', { tool_name: 'Read', tool_use_id: 'toolu_2' });
    // The read under way began before this one, so lists it nowhere.
    at.starts('pnpm dev', 'toolu_3');
    await letGo();
    expect(at.ids()).toEqual(['toolu_1', 'toolu_3']);
  });

  it("never counts a working agent's foreground command, though it runs the same as one that ended", async () => {
    const at = setup();
    at.turn(true);
    at.starts('pnpm test', 'toolu_1');
    await at.pass(30_000);
    at.runs([{ command: 'pnpm lint', startedAt: Date.now() }, { command: 'pnpm test', startedAt: Date.now() }]);
    await at.pass(POLL);
    expect(at.commands.shells('a')).toEqual([]);
  });

  it('tells of a new shell only once the hook that named it has moved the agent on', async () => {
    const at = setup();
    at.turn(true);
    at.starts('pnpm dev', 'toolu_1');
    expect(at.shellChanges).toEqual([]);
    await at.pass(0);
    expect(at.shellChanges).toEqual(['a']);
  });

  it.each([
    ['later in its turn', false],
    ['in its next turn, moments after', true],
  ])('never counts a foreground command run after a background call of the same was refused, %s', async (_when, turnEnds) => {
    const at = setup();
    at.turn(true);
    // Refused: no hook says it returned.
    at.hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'pnpm test', run_in_background: true } });
    await at.pass(turnEnds ? 2_000 : 30_000);
    if (turnEnds) {
      at.turn(false);
      await at.pass(1_000);
      at.turn(true);
    }
    at.hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_2', tool_input: { command: 'pnpm test' } });
    at.runs([{ command: 'pnpm test', startedAt: Date.now() }]);
    await at.pass(2 * POLL);
    expect(at.commands.shells('a')).toEqual([]);
  });

  it('never counts a command the user runs by hand after the turn a background call of the same was refused in', async () => {
    const at = setup();
    at.turn(true);
    at.hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'pnpm test', run_in_background: true } });
    at.turn(false);
    await at.pass(1_000);
    // No hook tells of it.
    at.runs([{ command: 'pnpm test', startedAt: Date.now() }]);
    await at.pass(2 * POLL);
    expect(at.commands.shells('a')).toEqual([]);
  });

  it('lists two of the same command called at once, the first allowed late', async () => {
    const at = setup();
    at.turn(true);
    const call = (id: string) => ({ tool_name: 'Bash', tool_use_id: id, tool_input: { command: 'pnpm dev', run_in_background: true } });
    at.hook('PreToolUse', call('toolu_1'));
    at.hook('PreToolUse', call('toolu_2'));
    const second = { command: 'pnpm dev', startedAt: Date.now() };
    at.runs([second]);
    at.hook('PostToolUse', { ...call('toolu_2'), tool_response: { backgroundTaskId: 'b2' } });
    await at.pass(60_000);
    expect(at.ids()).toEqual(['toolu_2']);
    at.runs([second, { command: 'pnpm dev', startedAt: Date.now() }]);
    at.hook('PostToolUse', { ...call('toolu_1'), tool_response: { backgroundTaskId: 'b1' } });
    await at.pass(POLL);
    expect(at.ids()).toEqual(['toolu_1', 'toolu_2']);
  });

  it('keeps a shell that still runs through any number of later ones, until it ends', async () => {
    const at = setup();
    at.turn(true);
    at.starts('pnpm dev', 'toolu_dev');
    const dev = { command: 'pnpm dev', startedAt: T0 };
    for (let count = 0; count < 25; count += 1) {
      await at.pass(2 * POLL);
      at.starts(`echo ${count}`, `toolu_${count}`);
      at.runs([dev]);
    }
    await at.pass(2 * POLL);
    expect(at.ids()).toEqual(['toolu_dev']);
    // At the prompt too, where the read drops the records of all that ended.
    at.turn(false);
    await at.pass(2 * POLL);
    expect(at.ids()).toEqual(['toolu_dev']);
    at.turn(true);
    await at.pass(2 * POLL);
    expect(at.ids()).toEqual(['toolu_dev']);
    at.runs([]);
    await at.pass(POLL);
    expect(at.ids()).toEqual([]);
  });

  it('keeps no more than its last 20 while the process table cannot be read', async () => {
    const at = setup();
    at.failReads(new Error('ps took over 2 s'));
    at.turn(true);
    for (let count = 0; count < 25; count += 1) {
      at.starts('sleep 600', `toolu_${count}`);
      await at.pass(POLL);
    }
    expect(at.ids()).toHaveLength(20);
  });

  it('lists a command moved to the background, once, from when it was', async () => {
    const at = setup();
    at.turn(true);
    const call = { tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'pnpm check' } };
    at.hook('PreToolUse', call);
    at.runs([{ command: 'pnpm check', startedAt: Date.now() }]);
    await at.pass(120_000);
    expect(at.commands.shells('a')).toEqual([]);
    at.hook('PostToolUse', { ...call, tool_response: { backgroundTaskId: 'b1' } });
    const running = [{ toolUseId: 'toolu_1', command: 'pnpm check', startedAt: new Date(T0 + 120_000).toISOString() }];
    expect(at.commands.shells('a')).toEqual(running);
    await at.pass(60_000);
    expect(at.commands.shells('a')).toEqual(running);
  });

  it.each([
    ['first', 1, 'toolu_2'],
    ['second', 0, 'toolu_1'],
  ])('tells two of the same command apart as the %s ends', async (_which, left, id) => {
    const at = setup();
    at.turn(true);
    at.starts('pnpm test', 'toolu_1');
    await at.pass(30_000);
    at.starts('pnpm test', 'toolu_2');
    await at.pass(30_000);
    expect(at.ids()).toEqual(['toolu_1', 'toolu_2']);
    at.runs([{ command: 'pnpm test', startedAt: T0 + left * 30_000 }]);
    await at.pass(POLL);
    expect(at.ids()).toEqual([id]);
  });

  it('lists one the user was slow to allow once it runs', async () => {
    const at = setup();
    at.turn(true);
    const call = { tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'pnpm dev', run_in_background: true } };
    at.hook('PreToolUse', call);
    await at.pass(60_000);
    expect(at.commands.shells('a')).toEqual([]);
    at.runs([{ command: 'pnpm dev', startedAt: Date.now() }]);
    at.hook('PostToolUse', { ...call, tool_response: { backgroundTaskId: 'b1' } });
    await at.pass(POLL);
    expect(at.ids()).toEqual(['toolu_1']);
  });

  it('stays as it was while the process table cannot be read', async () => {
    const at = setup();
    at.turn(true);
    at.starts('sleep 600', 'toolu_1');
    at.failReads(new Error('ps took over 2 s'));
    await at.pass(60_000);
    expect(at.ids()).toEqual(['toolu_1']);
    at.turn(false);
    await at.pass(60_000);
    expect(at.ids()).toEqual(['toolu_1']);
    expect(at.shellChanges).toEqual(['a']);
  });

  it('lists none on a machine with no process table', async () => {
    const at = setup();
    at.runs(undefined);
    at.turn(true);
    at.hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'sleep 1', run_in_background: true } });
    await at.pass(POLL);
    expect(at.commands.shells('a')).toEqual([]);
    at.hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_2', tool_input: { command: 'sleep 2', run_in_background: true } });
    expect(at.commands.shells('a')).toEqual([]);
  });

  it('drops one as its agent stops it, its call fails, or its agent ends', async () => {
    const at = setup();
    at.turn(true);
    at.starts('sleep 1', 'toolu_1');
    at.starts('sleep 2', 'toolu_2');
    await at.pass(0);
    at.hook('PostToolUse', { tool_name: 'TaskStop', tool_use_id: 'toolu_3', tool_input: { task_id: 'task-toolu_1' }, tool_response: {} });
    expect(at.ids()).toEqual(['toolu_2']);
    await at.pass(0);
    at.hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_4', tool_input: { command: 'sleep 4', run_in_background: true } });
    expect(at.ids()).toEqual(['toolu_2', 'toolu_4']);
    await at.pass(0);
    at.hook('PostToolUseFailure', { tool_name: 'Bash', tool_use_id: 'toolu_4' });
    expect(at.ids()).toEqual(['toolu_2']);
    await at.pass(0);
    // Once each: both that started, the stop, the third's start and its failure.
    expect(at.shellChanges).toHaveLength(4);
    at.commands.forget('a');
    expect(at.commands.shells('a')).toEqual([]);
  });
});
