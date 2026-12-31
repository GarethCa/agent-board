import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { configFolder, isSignedIn, rateLimitsOf, signIn } from './accounts.ts';
import { hasFlag, listFlag, parseArgs, stringFlag, type FlagSpec } from './args.ts';
import { ConfigError, mergeHooks, parseHooksJson, readHooksFile, validateMatchers, type HooksConfig } from './hooks.ts';
import { appendJsonl, readJsonlFile } from './jsonl.ts';
import { parseClaudeMcpConfig, type McpServerConfig } from './mcp.ts';
import type { BackgroundReport, ConversationMessage, Dialect, Invocation, Transcript, WorkflowLaunchCall } from './session.ts';
import { toolOutput } from './tool-output.ts';

const FLAGS: FlagSpec = {
  valued: new Set([
    '--settings', '--session-id', '--resume', '-r', '--model', '--fallback-model', '--permission-mode',
    '--output-format', '--input-format', '--append-system-prompt', '--system-prompt', '--allowedTools',
    '--allowed-tools', '--disallowedTools', '--disallowed-tools', '--tools', '--mcp-config', '--add-dir', '--agent',
    '--agents', '--effort', '--max-turns', '--setting-sources', '--plugin-dir', '--name', '--json-schema',
    '--max-budget-usd',
  ]),
  switches: new Set([
    '-p', '--print', '-c', '--continue', '--verbose', '-d', '--debug', '--dangerously-skip-permissions',
    '--allow-dangerously-skip-permissions', '--ide', '--strict-mcp-config', '--include-partial-messages',
    '--replay-user-messages', '--fork-session', '-v', '--version', '-h', '--help', '--json', '--text',
    '--no-session-persistence', '--disable-slash-commands',
  ]),
};

const CLAUDE_VERSION = '2.1.0';

/** Reads the same inputs the real `claude` reads: its flags, `--settings` (JSON or a path) and `~/.claude/settings.json`. */
export function claudeInvocation(argv: string[], env: NodeJS.ProcessEnv, cwd: string): Invocation {
  const args = parseArgs(argv, FLAGS);
  if (hasFlag(args, '-v', '--version')) return { reply: `${CLAUDE_VERSION} (Claude Code)` };
  if (args.positionals[0] === 'auth' && args.positionals[1] === 'status') return authStatus(env);
  if (args.positionals[0] === 'auth' && args.positionals[1] === 'login') return signIn('claude', env);
  const configDir = configFolder('claude', env);
  const resumeId = stringFlag(args, '--resume', '-r');
  const sessionId = resumeId ?? stringFlag(args, '--session-id') ?? randomUUID();
  const model = stringFlag(args, '--model') ?? 'claude-opus-5';
  const projectDir = join(configDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));

  // Like Claude Code, `disableAllHooks` in the user's settings runs no hook at all, `--settings` ones too.
  const userSettings = join(configDir, 'settings.json');
  const hooks = hooksDisabled(userSettings)
    ? {}
    : mergeHooks(readHooksFile(userSettings), settingsFlagHooks(stringFlag(args, '--settings')));
  validateMatchers(hooks, 'claude');

  if (hasFlag(args, '-p', '--print') && stringFlag(args, '--output-format') === 'json') {
    const budget = stringFlag(args, '--max-budget-usd');
    return {
      print: {
        prompt: args.positionals.join(' ') || undefined,
        args: argv,
        model,
        sessionId,
        budget: budget === undefined ? undefined : Number(budget),
        transcript: hasFlag(args, '--no-session-persistence') ? undefined : join(projectDir, `${sessionId}.jsonl`),
      },
    };
  }

  return {
    prompt: args.positionals.join(' ') || undefined,
    configDir,
    dialect: {
      harness: 'claude',
      displayName: 'Claude',
      version: CLAUDE_VERSION,
      interactive: !hasFlag(args, '-p', '--print'),
      sessionId,
      cwd,
      model,
      effort: stringFlag(args, '--effort'),
      permissionMode: stringFlag(args, '--permission-mode') ?? 'default',
      startSource: resumeId ? 'resume' : 'startup',
      hooks,
      hookOptions: {
        cwd,
        env: { ...env, CLAUDE_PROJECT_DIR: cwd },
        supportsHttp: true,
        // Claude runs no `http` hook for `SessionStart` (checked against claude 2.1.310): only `command` ones.
        httpSkippedEvents: ['SessionStart'],
        matcherSyntax: 'claude',
        defaultTimeoutSeconds: 600,
      },
      transcript: new ClaudeTranscript(projectDir, sessionId, cwd, model),
      sessionStartWithFirstPrompt: false,
      notificationEvents: true,
      interruptEvent: false,
      stopFailureEvent: true,
      modelAndTurnIdFields: false,
      permissionSuggestions: true,
      subagentToolName: 'Agent',
      shellToolName: 'Bash',
      backgroundFlag: true,
      mcpServers: mcpConfigFlags(listFlag(args, '--mcp-config'), env),
      ...statusLineOf(stringFlag(args, '--settings'), () => rateLimitsOf(configDir, env, 'FAKE_HARNESS_RATE_LIMITS'), cwd, model),
      // Claude's Bash tool runs with its own env.
      shellEnv: env,
    },
  };
}

/**
 * `claude auth status`, as JSON (its default), of its config folder: signed in with claude.ai, or not, when it exits 1
 * as the real one does.
 */
function authStatus(env: NodeJS.ProcessEnv): Invocation {
  const loggedIn = isSignedIn('claude', env);
  const status = loggedIn ? { loggedIn, authMethod: 'claude.ai', apiProvider: 'firstParty' } : { loggedIn, authMethod: 'none', apiProvider: 'firstParty' };
  return { reply: JSON.stringify(status, null, 2), exitCode: loggedIn ? 0 : 1 };
}

/** The servers of every `--mcp-config` (inline JSON or a file path), later ones over earlier. */
function mcpConfigFlags(values: string[], env: NodeJS.ProcessEnv): Record<string, McpServerConfig> {
  return Object.assign(
    {},
    ...values.map((value) => parseClaudeMcpConfig(...jsonOrFile('--mcp-config', value), env)),
  );
}

/** Whether the user's settings file turns every hook off (`"disableAllHooks": true`). */
function hooksDisabled(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    return (JSON.parse(readFileSync(path, 'utf8')) as { disableAllHooks?: unknown }).disableAllHooks === true;
  } catch {
    return false;
  }
}

/**
 * The status line `--settings` gives, passed what the real Claude passes, with `rateLimits`' figures at the time as its
 * `rate_limits`; it isn't run while there are none.
 */
function statusLineOf(settings: string | undefined, rateLimits: () => Record<string, unknown> | undefined, cwd: string, model: string): Pick<Dialect, 'statusLine'> {
  if (settings === undefined || !settings.trim().startsWith('{')) return {};
  const statusLine = (JSON.parse(settings) as { statusLine?: { type?: string; command?: string } }).statusLine;
  if (statusLine?.type !== 'command' || typeof statusLine.command !== 'string') return {};
  const input = () => {
    const limits = rateLimits();
    return limits && { model: { id: model, display_name: model }, workspace: { current_dir: cwd }, cwd, rate_limits: limits };
  };
  return { statusLine: { command: statusLine.command, input } };
}

/** `--settings` takes inline JSON or a file path. */
function settingsFlagHooks(value: string | undefined): HooksConfig | undefined {
  return value === undefined ? undefined : parseHooksJson(...jsonOrFile('--settings', value));
}

/** The JSON `flag` was given, inline or in a file, and what to call it in an error: the flag, or the file. */
function jsonOrFile(flag: string, value: string): [json: string, source: string] {
  if (value.trim().startsWith('{')) return [value, flag];
  if (!existsSync(value)) throw new ConfigError(`${flag} file not found: ${value}`);
  return [readFileSync(value, 'utf8'), value];
}

/** `~/.claude/projects/<cwd with non-alphanumerics as dashes>/<session-id>.jsonl`, one entry per line. */
class ClaudeTranscript implements Transcript {
  readonly path: string;
  private readonly projectDir: string;
  private readonly sessionId: string;
  private readonly cwd: string;
  private readonly model: string;
  private parentUuid: string | null = null;

  constructor(projectDir: string, sessionId: string, cwd: string, model: string) {
    this.projectDir = projectDir;
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.model = model;
    this.path = join(projectDir, `${sessionId}.jsonl`);
  }

  history(): ConversationMessage[] {
    return readJsonlFile(this.path).flatMap((entry): ConversationMessage[] => {
      const message = entry.message as { content: unknown } | undefined;
      // A background command's report is Claude's own prompt, not one a resumed session shows.
      if ((entry.origin as { kind: string } | undefined)?.kind === 'task-notification') return [];
      if (entry.type === 'user' && typeof message?.content === 'string') return [{ role: 'user', text: message.content }];
      if (entry.type !== 'assistant' || !Array.isArray(message?.content)) return [];
      return (message.content as { type: string; text?: string }[]).flatMap((part) =>
        part.type === 'text' && part.text !== undefined ? [{ role: 'assistant' as const, text: part.text }] : [],
      );
    });
  }

  userPrompt(text: string, promptId: string): void {
    this.append({ type: 'user', promptId, message: { role: 'user', content: text } });
  }

  queuedPrompt(text: string): void {
    this.append({
      type: 'attachment',
      attachment: { type: 'queued_command', prompt: text, source_uuid: randomUUID(), delivery_id: randomUUID(), commandMode: 'prompt', origin: { kind: 'human' }, timestamp: now() },
    });
  }

  backgroundReport({ taskId, toolUseId, command, exitCode }: BackgroundReport, midTurn: boolean): void {
    const [status, how] =
      exitCode === null ? ['killed', 'was stopped'] : exitCode === 0 ? ['completed', 'completed (exit code 0)'] : ['failed', `failed with exit code ${exitCode}`];
    const text = [
      '<task-notification>',
      `<task-id>${taskId}</task-id>`,
      `<tool-use-id>${toolUseId}</tool-use-id>`,
      `<output-file>${this.taskOutput(taskId)}</output-file>`,
      `<status>${status}</status>`,
      `<summary>Background command "${command}" ${how}</summary>`,
      '</task-notification>',
    ].join('\n');
    const origin = { kind: 'task-notification' };
    if (!midTurn) this.append({ type: 'user', message: { role: 'user', content: text }, origin });
    else this.append({ type: 'attachment', attachment: { type: 'queued_command', prompt: text, commandMode: 'task-notification', origin, timestamp: now() } });
  }

  /** As Claude Code 2.1.358 keeps a run: a journal of its agents, and each one's own conversation. */
  workflowStarted(runId: string): void {
    const folder = join(this.projectDir, this.sessionId, 'subagents', 'workflows', runId);
    mkdirSync(folder, { recursive: true });
    const journal = join(folder, 'journal.jsonl');
    appendJsonl(journal, { type: 'launched', inputSha256: 'fake' });
    const agents = [
      { agentId: `a${randomUUID().replaceAll('-', '').slice(0, 16)}`, label: 'read:cart', phase: 'Read', path: 'src/cart.ts' },
      { agentId: `a${randomUUID().replaceAll('-', '').slice(0, 16)}`, label: 'check:cart', phase: 'Check', path: 'src/cart.test.ts' },
    ];
    for (const { agentId, label, phase, path } of agents) {
      appendJsonl(journal, { type: 'started', key: `v2:${agentId}`, agentId, label, phase });
      const record = join(folder, `agent-${agentId}.jsonl`);
      const base = { isSidechain: true, agentId, sessionId: this.sessionId, cwd: this.cwd, version: CLAUDE_VERSION };
      appendJsonl(record, { ...base, timestamp: now(), type: 'user', message: { role: 'user', content: `Work on ${path}.` } });
      const call = { type: 'tool_use', id: `toolu_${agentId}`, name: 'Read', input: { file_path: join(this.cwd, path) } };
      appendJsonl(record, { ...base, timestamp: now(), type: 'assistant', message: this.assistantMessage([call], 'tool_use') });
    }
    const [first] = agents;
    appendJsonl(journal, { type: 'result', key: `v2:${first!.agentId}`, agentId: first!.agentId, result: {} });
  }

  workflowEnded({ taskId, toolUseId, name }: WorkflowLaunchCall, status: string): () => void {
    const text = [
      '<task-notification>',
      `<task-id>${taskId}</task-id>`,
      `<tool-use-id>${toolUseId}</tool-use-id>`,
      `<output-file>${this.taskOutput(taskId)}</output-file>`,
      `<status>${status}</status>`,
      `<summary>Dynamic workflow "${name}" ${status}</summary>`,
      '<usage><agent_count>2</agent_count><agents_error>0</agents_error><subagent_tokens>1200</subagent_tokens><duration_ms>1000</duration_ms></usage>',
      '</task-notification>',
    ].join('\n');
    // Queued as it ends, whether or not a turn runs: no hook says so.
    appendJsonl(this.path, { type: 'queue-operation', operation: 'enqueue', timestamp: now(), sessionId: this.sessionId, content: text });
    return () => this.append({ type: 'user', message: { role: 'user', content: text }, origin: { kind: 'task-notification' } });
  }

  interruptedForToolUse(): void {
    this.append({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } });
  }

  assistantText(text: string): void {
    this.append({ type: 'assistant', message: this.assistantMessage([{ type: 'text', text }], 'end_turn') });
  }

  thinking(text: string): void {
    this.append({ type: 'assistant', message: this.assistantMessage([{ type: 'thinking', thinking: text, signature: 'fake' }], 'tool_use') });
  }

  toolUse(id: string, name: string, input: unknown): void {
    this.append({ type: 'assistant', message: this.assistantMessage([{ type: 'tool_use', id, name, input }], 'tool_use') });
  }

  /**
   * Like Claude: a shell's output as the result's text, and what the tool returned beside it. For one left running, both
   * say where its output goes, as Claude Code 2.1.334 does.
   */
  toolResult(id: string, response: unknown, isError: boolean): void {
    const taskId = (response as { backgroundTaskId?: unknown } | undefined)?.backgroundTaskId;
    const path = typeof taskId === 'string' ? this.taskOutput(taskId) : undefined;
    const content =
      path === undefined
        ? toolOutput(response)
        : `Command running in background with ID: ${taskId as string}. Output is being written to: ${path}. You will be notified when it completes.`;
    this.append({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
      toolUseResult: path === undefined ? response : { ...(response as object), backgroundOutputPath: path },
    });
  }

  /** Under its config folder, a test's own, where Claude uses the system's temporary one: the same from the project's folder down. */
  taskOutput(taskId: string): string {
    const folder = join(this.projectDir, '../../tasks-output', basename(this.projectDir), this.sessionId, 'tasks');
    mkdirSync(folder, { recursive: true });
    return join(realpathSync(folder), `${taskId}.output`);
  }

  private subagentPath(agentId: string): string {
    return join(this.projectDir, this.sessionId, 'subagents', `agent-${agentId}.jsonl`);
  }

  /** What each line of a subagent's transcript says of it. */
  private subagentBase(agentId: string, agentType: string) {
    return { isSidechain: true, agentId, agentType, sessionId: this.sessionId, cwd: this.cwd, version: CLAUDE_VERSION };
  }

  /** As Claude Code 2.1.x does from the subagent's start: its task opens its transcript, and beside that is which call started it. */
  subagentStarts(agentId: string, agentType: string, task: string, toolUseId: string): void {
    const path = this.subagentPath(agentId);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path.replace(/\.jsonl$/, '.meta.json'), `${JSON.stringify({ agentType, description: task, toolUseId })}\n`);
    appendJsonl(path, { ...this.subagentBase(agentId, agentType), parentUuid: null, uuid: this.subagentTask(agentId), timestamp: now(), type: 'user', message: { role: 'user', content: task } });
  }

  /** The id of the line with a subagent's task. */
  private subagentTask(agentId: string): string {
    return `task-${agentId}`;
  }

  subagent(agentId: string, agentType: string, result: string): string {
    const path = this.subagentPath(agentId);
    appendJsonl(path, {
      ...this.subagentBase(agentId, agentType),
      parentUuid: this.subagentTask(agentId),
      uuid: randomUUID(),
      timestamp: now(),
      type: 'assistant',
      message: this.assistantMessage([{ type: 'text', text: result }], 'end_turn'),
    });
    return path;
  }

  turnComplete(): void {}

  private assistantMessage(content: unknown[], stopReason: string) {
    return {
      id: `msg_fake_${randomUUID().slice(0, 8)}`,
      type: 'message',
      role: 'assistant',
      model: this.model,
      content,
      stop_reason: stopReason,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    };
  }

  private append(entry: Record<string, unknown>): void {
    const uuid = randomUUID();
    appendJsonl(this.path, {
      parentUuid: this.parentUuid,
      isSidechain: false,
      userType: 'external',
      cwd: this.cwd,
      sessionId: this.sessionId,
      version: CLAUDE_VERSION,
      uuid,
      timestamp: now(),
      ...entry,
    });
    this.parentUuid = uuid;
  }
}

function now(): string {
  return new Date().toISOString();
}
