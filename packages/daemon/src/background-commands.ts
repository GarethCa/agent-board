// The commands agents leave running in the background (ADR-0004): named by their hooks, alive only while a process of
// them runs under the agent.
import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import type { BackgroundCommand, Harness } from './protocol.ts';

/** How often the process table is read while an agent at its prompt may have a command running. */
const POLL_MS = 5_000;

/** How long `ps` gets to answer. */
const PS_TIMEOUT_MS = 2_000;

/** How long a command its hooks named may go unseen in the process table before it counts as finished. */
const UNSEEN_GRACE_MS = 5_000;

/**
 * How many polls' time reads may go on failing before a command only an agent's hooks named, which no read has seen, stops
 * showing. Counted in time, not in reads: any agent's turn or pause starts a read.
 */
const FAILING_POLLS = 2;

/** The most commands kept per agent from its hooks, so a platform with no process table never grows the list. */
const MAX_RECORDED = 20;

/** The shells harnesses run commands in. */
const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh']);

/** The hooks of a turn under way or ending: not a notification, which Claude also sends at its prompt between turns. */
export const TURN_HOOKS = new Set(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'PreCompact', 'PostCompact', 'Stop', 'StopFailure', 'Interrupt']);

/** The tools that stop a background command, and the fields of their input naming it. */
const STOP_TOOLS = new Set(['KillShell', 'KillBash', 'TaskStop']);
const STOP_ID_FIELDS = ['shell_id', 'bash_id', 'task_id'] as const;

/** A process, as `ps` lists it. */
export interface ProcessEntry {
  pid: number;
  ppid: number;
  /** How long it has run. */
  elapsedMs: number;
  /** Its command line, its arguments joined by spaces. */
  args: string;
}

/** `ps`'s elapsed time, `[[dd-]hh:]mm:ss`, in milliseconds; NaN for anything else. */
export function parseElapsed(etime: string): number {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(etime.trim());
  if (match === null) return Number.NaN;
  const [, days = '0', hours = '0', minutes, seconds] = match;
  return (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes!)) * 60 + Number(seconds!)) * 1000;
}

/** The lines of `ps -o pid=,ppid=,etime=,command=`. */
export function parseProcessList(listing: string): ProcessEntry[] {
  const entries: ProcessEntry[] = [];
  for (const line of listing.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    const elapsedMs = match === null ? Number.NaN : parseElapsed(match[3]!);
    if (match !== null && !Number.isNaN(elapsedMs)) entries.push({ pid: Number(match[1]), ppid: Number(match[2]), elapsedMs, args: match[4]! });
  }
  return entries;
}

/**
 * Every process on the machine; undefined where there is no `ps` to list them (Windows, a slim Linux image). Rejects when
 * `ps` fails or takes too long, which says nothing of what runs.
 */
function listProcesses(): Promise<ProcessEntry[] | undefined> {
  if (process.platform === 'win32') return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    execFile(
      'ps',
      ['-axo', 'pid=,ppid=,etime=,command='],
      { timeout: PS_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } },
      (error, stdout) => {
        if (error === null) resolve(parseProcessList(stdout));
        else if (error.code === 'ENOENT') resolve(undefined);
        else reject(error.killed === true ? new Error(`ps took over ${PS_TIMEOUT_MS / 1000} s`) : error);
      },
    );
  });
}

/** The forwarder agent-board's hooks run, which is never a command the agent ran. */
const HOOK_FORWARDER = 'agent-board-hook';

/** The programs Codex runs its commands' shells under on each platform: its sandbox, one level above the shell. */
const SANDBOXES = new Set(['sandbox-exec', 'bwrap', 'codex-linux-sandbox']);

/** A shell's flag before or after `-c`: `-l`, `-i`, `--norc`, `--login`. */
const SHELL_FLAG = /^(?:-[a-z]+|--[a-z][a-z-]*)$/i;

/**
 * Claude Code's wrapper around a command: `… && eval '<command>' < /dev/null && pwd -P …`, without the `< /dev/null`
 * when the command has a heredoc. Inside its single quotes, a quote is closed, given in double quotes and reopened
 * (`'"'"'`), or escaped (`'\''`).
 */
const CLAUDE_WRAPPER = /&& eval '((?:[^']|'"'"'|'\\'')*)'(?: (?:<|\\<) \/dev\/null)? && pwd -P/;

/**
 * The command a shell process runs, from its command line: the script of `<shell> -c <script>` (`-lc`, `--norc -c`…),
 * with Claude Code's wrapper around it taken off. Undefined for any other process, and for a script naming any of `skip`
 * (the hook forwarder, by default): neither is a command the agent ran.
 */
export function shellCommandOf(args: string, skip: readonly string[] = [HOOK_FORWARDER]): string | undefined {
  const words = args.split(' ');
  if (!SHELLS.has(basename(words[0] ?? '').replace(/^-/, ''))) return undefined;
  const isC = (word: string) => /^-[a-z]*c[a-z]*$/i.test(word);
  let at = 1;
  while (at < words.length && SHELL_FLAG.test(words[at]!) && !isC(words[at]!)) at += 1;
  if (at >= words.length || !isC(words[at]!)) return undefined;
  at += 1;
  while (at < words.length && SHELL_FLAG.test(words[at]!)) at += 1;
  const script = words.slice(at).join(' ').trim();
  if (script === '' || skip.some((word) => script.includes(word))) return undefined;
  // `ps` writes a newline in an argument as `\012`.
  const unescaped = script.replaceAll('\\012', '\n');
  const wrapped = CLAUDE_WRAPPER.exec(unescaped);
  return wrapped === null ? unescaped : wrapped[1]!.replaceAll(`'"'"'`, `'`).replaceAll(`'\\''`, `'`);
}

/** A command its hooks say the agent started in the background. */
export interface RecordedCommand {
  /** The tool call that started it. */
  toolUseId: string | null;
  /** The harness's id for it (Claude's `backgroundTaskId`), once its call returned. */
  taskId: string | null;
  command: string;
  startedAt: number;
}

/** A command line with quoting, escapes and runs of spaces taken out, so a command matches the shell running it. */
const normalized = (command: string) => command.replace(/['"\\]/g, '').replace(/\s+/g, ' ').trim();

/** The process table by parent: each process's children. Made once per read, for every agent looked at. */
export function childrenOf(processes: readonly ProcessEntry[]): Map<number, ProcessEntry[]> {
  const children = new Map<number, ProcessEntry[]>();
  for (const entry of processes) {
    const siblings = children.get(entry.ppid);
    if (siblings === undefined) children.set(entry.ppid, [entry]);
    else siblings.push(entry);
  }
  return children;
}

/**
 * The commands still running under the harness process `pid`, longest-running first: each shell the harness itself
 * runs a command in, or Codex's sandbox runs for it, one level down, or the same under a child named `codex` (npm's
 * wrapper runs the real Codex as its child). Nothing deeper counts: a shell under an MCP server
 * (`npx` runs its server in `sh -c`) or inside a command is not one the agent ran. A shell takes its name and start
 * from the command its hooks recorded that it runs, exactly, each record naming one shell at most; else from its own
 * command line and how long it has run.
 */
export function liveCommands(
  children: ReadonlyMap<number, readonly ProcessEntry[]>,
  pid: number,
  recorded: readonly RecordedCommand[],
  now: number,
  skip?: readonly string[],
): BackgroundCommand[] {
  const shells: { entry: ProcessEntry; command: string }[] = [];
  const visit = (parent: number, wrapped: boolean) => {
    for (const child of children.get(parent) ?? []) {
      const command = shellCommandOf(child.args, skip);
      const program = basename(child.args.split(' ')[0] ?? '');
      if (command !== undefined) shells.push({ entry: child, command });
      else if (SANDBOXES.has(program)) {
        for (const inside of children.get(child.pid) ?? []) {
          const sandboxed = shellCommandOf(inside.args, skip);
          if (sandboxed !== undefined) shells.push({ entry: inside, command: sandboxed });
        }
      } else if (!wrapped && program === 'codex') visit(child.pid, true);
    }
  };
  // Codex installed from npm is a node wrapper running the real `codex` as its child: one step through it.
  visit(pid, false);
  const unclaimed = [...recorded];
  const found = shells.map(({ entry, command }) => {
    const own = normalized(command);
    const at = own === '' ? -1 : unclaimed.findIndex((each) => normalized(each.command) === own);
    if (at < 0) return { command, startedAt: now - entry.elapsedMs };
    const [named] = unclaimed.splice(at, 1);
    return { command: named!.command, startedAt: named!.startedAt };
  });
  return found.sort((a, b) => a.startedAt - b.startedAt).map(({ command, startedAt }) => ({ command, startedAt: new Date(startedAt).toISOString() }));
}

/** Whether the hook is a tool call starting a command in the background: Claude's `Bash` with `run_in_background`. */
function backgroundStart(payload: Record<string, unknown>): { command: string; toolUseId: string | null } | undefined {
  const input = payload.tool_input as Record<string, unknown> | undefined;
  if (payload.hook_event_name !== 'PreToolUse' || input?.run_in_background !== true || typeof input.command !== 'string') return undefined;
  return { command: input.command, toolUseId: typeof payload.tool_use_id === 'string' ? payload.tool_use_id : null };
}

export interface BackgroundCommandsOptions {
  /** The live agents at their prompt, asking nothing: those a command running under them leaves `on-command`. */
  atPrompt(): { sessionId: string; harness: Harness }[];
  /** The pid of the agent's harness process, while it runs. */
  pidOf(sessionId: string): number | undefined;
  /** What the agent shows changed: its commands. */
  changed(sessionId: string): void;
  /**
   * A command its hooks named, seen running at its prompt, was found ended at its prompt with no turn of its own in
   * between: the agent is yet to take up how it ended.
   */
  ended?(sessionId: string, run: { command: string; startedAt: number }): void;
  /** The process table can be read again, after reads that failed: told of each agent the read looked for. */
  readable?(sessionId: string): void;
  /** The process table; `ps` by default, undefined on a machine that has none. Rejects when it can't be read, which changes nothing known of any command. */
  list?: () => Promise<ProcessEntry[] | undefined>;
  now?: () => number;
  /** How often to look again while any agent at its prompt may have a command running; 5 s by default. */
  pollMs?: number;
  log?: (message: string) => void;
  /** Where the hook forwarder's launcher is, when not where its name gives it away: its runs are not commands. */
  hookShimPath?: string;
}

/**
 * The commands agents left running in the background. Claude's hooks name each (`Bash` with `run_in_background`); the
 * process table says which still run, and finds Codex's, which no hook names. Only an agent at its prompt is looked
 * at, as a command running in a turn may be the turn's own: once its turn ends, every command still under it was left
 * running. An agent whose commands have all ended has none, whatever its status says.
 */
export function createBackgroundCommands(options: BackgroundCommandsOptions) {
  const list = options.list ?? listProcesses;
  const skip = [HOOK_FORWARDER, ...(options.hookShimPath === undefined ? [] : [options.hookShimPath])];
  const now = options.now ?? Date.now;
  const pollMs = options.pollMs ?? POLL_MS;
  const recorded = new Map<string, RecordedCommand[]>();
  const found = new Map<string, BackgroundCommand[]>();
  /**
   * Agents whose own turn just ended, until the process table is next read, with the commands their hooks named in
   * that turn moments ago: they count as running till then, so the tile doesn't flash idle in between. An older one
   * may have ended in the turn, so waits for the read: it would flash on a command instead. `failingSince` is
   * when the first read that looked for them failed.
   */
  const unread = new Map<string, { commands: BackgroundCommand[]; failingSince?: number }>();
  /** The commands each agent's hooks named since its turn last ended. */
  const thisTurn = new Map<string, RecordedCommand[]>();
  /** The recorded commands a read saw running at the agent's prompt since its last turn hook. */
  const seenLive = new Set<RecordedCommand>();
  /** Agents a turn hook came from since the last read began: what it lists may be from before their turn, so says nothing of them. */
  const movedOn = new Set<string>();
  let reading: Promise<boolean> | undefined;
  let again = false;
  /** Whether the last read failed, and whether a machine with no process table was told of. */
  let failing = false;
  let toldOfNone = false;

  const same = (a: readonly BackgroundCommand[], b: readonly BackgroundCommand[]) =>
    a.length === b.length && a.every((each, at) => each.command === b[at]!.command && each.startedAt === b[at]!.startedAt);

  const of = (sessionId: string): readonly BackgroundCommand[] => {
    return unread.get(sessionId)?.commands ?? found.get(sessionId) ?? [];
  };

  const setFound = (sessionId: string, next: BackgroundCommand[], announce: boolean) => {
    const before = of(sessionId);
    unread.delete(sessionId);
    if (next.length === 0) found.delete(sessionId);
    else found.set(sessionId, next);
    if (announce && !same(before, next)) options.changed(sessionId);
  };

  /** After a failed read for `looks`: what only the hooks named shows no longer once reads have failed for long. Its record stays. */
  const readFailed = (looks: readonly { sessionId: string }[]) => {
    failing = true;
    for (const { sessionId } of looks) {
      const waiting = unread.get(sessionId);
      if (waiting === undefined) continue;
      waiting.failingSince ??= now();
      if (now() - waiting.failingSince >= FAILING_POLLS * pollMs) setFound(sessionId, found.get(sessionId) ?? [], true);
    }
  };

  const readOnce = async () => {
    movedOn.clear();
    const atPrompt = options.atPrompt();
    const watched = new Set(atPrompt.map((each) => each.sessionId));
    // Mid-turn or ended, an agent shows none: its next turn's end looks again.
    for (const sessionId of found.keys()) if (!watched.has(sessionId)) setFound(sessionId, [], false);
    const looks = atPrompt.filter(({ sessionId, harness }) => recorded.has(sessionId) || found.has(sessionId) || harness === 'codex');
    for (const sessionId of unread.keys()) {
      if (!looks.some((each) => each.sessionId === sessionId)) setFound(sessionId, [], watched.has(sessionId));
    }
    if (looks.length === 0) return;
    let table: ProcessEntry[] | undefined;
    try {
      table = await list();
    } catch (error) {
      if (!closed) readFailed(looks);
      throw error;
    }
    if (closed) return;
    if (table === undefined && process.platform !== 'win32' && !toldOfNone) {
      toldOfNone = true;
      options.log?.('there is no ps on this machine, so a command an agent leaves in the background is not shown');
    }
    const children = childrenOf(table ?? []);
    const at = now();
    for (const { sessionId } of looks) {
      if (movedOn.has(sessionId)) {
        // Read again for one at its prompt by now. Mid-turn, its turn's end asks for a read.
        if (options.atPrompt().some((each) => each.sessionId === sessionId)) again = true;
        continue;
      }
      const pid = options.pidOf(sessionId);
      const mine = recorded.get(sessionId) ?? [];
      const live = pid === undefined ? [] : liveCommands(children, pid, mine, at, skip);
      // A command its hooks named that no process runs any more has finished, once it has had time to start.
      const kept = mine.filter((each) => at - each.startedAt < UNSEEN_GRACE_MS || live.some((one) => one.command === each.command));
      for (const each of mine) {
        if (kept.includes(each)) {
          if (live.some((one) => one.command === each.command)) seenLive.add(each);
        } else if (seenLive.delete(each)) options.ended?.(sessionId, { command: each.command, startedAt: each.startedAt });
      }
      if (kept.length === 0) recorded.delete(sessionId);
      else recorded.set(sessionId, kept);
      setFound(sessionId, live, true);
    }
    if (!failing) return;
    failing = false;
    for (const { sessionId } of looks) options.readable?.(sessionId);
  };

  let closed = false;

  /**
   * Reads the process table, or again once the read under way has finished. Whether the last read worked, or had no
   * agent to look for: false leaves what is known of every command as it was.
   */
  const refresh = (): Promise<boolean> => {
    if (closed) return Promise.resolve(true);
    if (reading !== undefined) {
      again = true;
      return reading;
    }
    reading = (async () => {
      let worked: boolean;
      try {
        do {
          again = false;
          try {
            await readOnce();
            worked = true;
          } catch (error) {
            worked = false;
            if (closed) break;
            // The next read tries again.
            options.log?.(`could not look for agents' background commands: ${(error as Error).message}`);
          }
        } while (again && !closed);
        return worked;
      } finally {
        reading = undefined;
      }
    })();
    return reading;
  };

  const timer = setInterval(() => {
    // A read under way will do: asking for another each time would keep whoever waits for it waiting, were `ps` slow.
    if (reading === undefined) void refresh();
  }, pollMs);
  timer.unref();

  return {
    /** The agent's commands still running, as last read (or as its hooks named them, until then): none while it works. */
    of,

    /**
     * Notes a background command a hook says the agent started or stopped, before the hook moves the agent on. Its own
     * turn ending looks at once, after that.
     */
    onHook(sessionId: string, payload: Record<string, unknown>) {
      const started = backgroundStart(payload);
      // It is working, or ended a turn: what was found running at its prompt may have ended since, so is read again.
      // Not on a notification: its idle prompt changes nothing it runs.
      const mine = recorded.get(sessionId) ?? [];
      if (payload.agent_id === undefined && TURN_HOOKS.has(payload.hook_event_name as string)) {
        found.delete(sessionId);
        unread.delete(sessionId);
        movedOn.add(sessionId);
        // A turn may take up how a command ended: only one seen running again after it is told of.
        for (const each of mine) seenLive.delete(each);
      }
      if (started !== undefined) {
        const command = { ...started, taskId: null, startedAt: now() };
        recorded.set(sessionId, [...mine, command].slice(-MAX_RECORDED));
        thisTurn.set(sessionId, [...(thisTurn.get(sessionId) ?? []), command]);
      } else if (payload.hook_event_name === 'PostToolUse') {
        const response = payload.tool_response as Record<string, unknown> | undefined;
        const input = payload.tool_input as Record<string, unknown> | undefined;
        const taskId = response?.backgroundTaskId;
        if (typeof taskId === 'string') {
          for (const each of mine) if (each.toolUseId !== null && each.toolUseId === payload.tool_use_id) each.taskId = taskId;
        }
        if (STOP_TOOLS.has(payload.tool_name as string)) {
          const ids = STOP_ID_FIELDS.map((field) => input?.[field]).filter((id) => typeof id === 'string');
          const kept = mine.filter((each) => each.taskId === null || !ids.includes(each.taskId));
          if (kept.length === 0) recorded.delete(sessionId);
          else recorded.set(sessionId, kept);
        }
      }
      if (payload.hook_event_name === 'Stop' && payload.agent_id === undefined) {
        const named = (thisTurn.get(sessionId) ?? []).filter(
          (each) => recorded.get(sessionId)?.includes(each) && now() - each.startedAt < UNSEEN_GRACE_MS,
        );
        thisTurn.delete(sessionId);
        if (named.length > 0) {
          const running = named.map(({ command, startedAt }) => ({ command, startedAt: new Date(startedAt).toISOString() }));
          unread.set(sessionId, { commands: running });
        }
        // Once the hook has moved the agent to its prompt.
        queueMicrotask(() => void refresh());
      }
    },

    /** Whether the agent's hooks named a command it left in the background that may still run: not yet seen to end. */
    hasRecorded: (sessionId: string): boolean => recorded.has(sessionId),

    /** Reads the process table now, and tells of each agent whose commands changed. False if it couldn't be read. */
    refresh,

    /** The read of the process table under way, as the end of every turn starts one: undefined when none is. */
    underWay: (): Promise<boolean> | undefined => reading,

    /** The agent's process ended, or the agent was deleted: none of its commands are told of again. */
    forget(sessionId: string) {
      unread.delete(sessionId);
      thisTurn.delete(sessionId);
      for (const each of recorded.get(sessionId) ?? []) seenLive.delete(each);
      recorded.delete(sessionId);
      found.delete(sessionId);
    },

    /** Stops looking. */
    close() {
      closed = true;
      clearInterval(timer);
    },
  };
}
