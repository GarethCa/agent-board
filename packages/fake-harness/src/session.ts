import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, writeFileSync, writeSync, mkdirSync } from 'node:fs';
import { constants } from 'node:os';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { runHooks, runStatusLine, permissionDecision, planDecision, permissionUpdates, hookAnswers, denyMessage, type HooksConfig, type HookRunOptions, type HookOutput } from './hooks.ts';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { McpClient, type McpServerConfig, type McpToolResult } from './mcp.ts';
import type { HarnessName } from './paths.ts';
import type { PrintRequest } from './print.ts';
import { CODEX_START_SCREENS, codexComposer, codexEditPrompt, codexLoadingComposer, codexStartScreen, isCodexStartScreen } from './codex-screens.ts';
import * as demo from './demo.ts';
import { drawRateLimitMenu, rateLimitMenuRows, RATE_LIMIT_CONTINUE, RATE_LIMIT_STOP_ROW } from './rate-limit-menu.ts';
import { drawResumeMenu } from './resume-menu.ts';
import { SPINNER_LINE, drawPromptBox, drawTrustScreen } from './trust-screen.ts';

/** A session run in the terminal's alternate screen (`runFullscreen`). */
interface Fullscreen {
  /** Leaves the alternate screen for the normal one, as the real TUI does before it prints a fatal error. */
  leave(): void;
  /** Exits without printing how to resume, as the real TUI does after a fatal error. */
  noResumeHint(): void;
}

/**
 * Runs the session in the terminal's alternate screen, as Claude Code's full-screen TUI does: everything it draws goes
 * there, and however it exits (a quit, a crash, or a hangup or terminate signal, from which it exits with 128 plus the
 * signal) it leaves that screen, which takes what it drew with it, and prints how to resume it on the normal screen.
 */
function runFullscreen(sessionId: string): Fullscreen {
  const write = (text: string) => {
    try {
      writeSync(1, text);
    } catch {
      // Its terminal is gone.
    }
  };
  let inside = true;
  let resumeHint = true;
  const leave = () => {
    if (inside) write('\x1b[?1049l');
    inside = false;
  };
  write('\x1b[?1049h\x1b[H');
  process.on('exit', () => {
    leave();
    if (resumeHint) write(`\r\n\x1b[2mResume this session with:\r\nclaude --resume ${sessionId}\x1b[0m\r\n`);
  });
  for (const signal of ['SIGHUP', 'SIGTERM'] as const) process.on(signal, () => process.exit(128 + constants.signals[signal]));
  return { leave, noResumeHint: () => (resumeHint = false) };
}

/** With `FAKE_HARNESS_WRITE_ON_STOP`, writes that file as the session is stopped (a hangup or terminate signal), then exits. */
function writeOnStop(): void {
  const late = process.env.FAKE_HARNESS_WRITE_ON_STOP ?? '';
  if (late === '') return;
  for (const signal of ['SIGHUP', 'SIGTERM'] as const) {
    process.on(signal, () => {
      writeFileSync(resolve(late), 'written as it stopped\n');
      process.exit(128 + constants.signals[signal]);
    });
  }
}

/** Claude's rate-limit menu on screen: its rows, and under a terminal the keys of the pick, already being read. */
interface RateLimitMenu {
  rows: string[];
  keys: Promise<string> | undefined;
}

/** Gives its terminal the `set` settings, and the `restore` ones as the process exits; nothing without a terminal. */
function sttyUntilExit(set: string[], restore: string[]): void {
  if (!process.stdin.isTTY) return;
  const stty = (settings: string[]) => spawnSync('stty', settings, { stdio: [process.stdin, 'ignore', 'ignore'] });
  stty(set);
  process.once('exit', () => stty(restore));
}

/**
 * Stops the terminal echoing what is typed while the session runs, as the real TUIs (which read their keys raw) don't
 * echo it: a demo's screen shows each prompt once, as its own `>` line, and not the board's typing of it, paste
 * markers and all. Lines are still read whole. Echo comes back as the process exits, for the shell its pane drops into.
 */
function quietTerminal(): void {
  sttyUntilExit(['-echo'], ['echo']);
}

/**
 * Takes keys as they come rather than a line at a time, as the real TUIs (which read raw) do: a terminal's line
 * discipline holds at most 1 KiB of a line (`MAX_CANON` on macOS), so a longer one would never arrive whole. Ctrl-C
 * still interrupts, as a signal. Line editing comes back as the process exits, for the shell its pane drops into.
 */
function keysAsTheyCome(): void {
  sttyUntilExit(['-icanon'], ['icanon']);
}

/**
 * Hands Ctrl-U to the session rather than to the terminal's line discipline, as the real TUIs (which read raw) get it:
 * it clears what sits at the prompt, the text of a lost Enter too (`afterClearKey`). The terminal's own comes back as
 * the process exits, for the shell its pane drops into.
 */
function ownClearKey(): void {
  sttyUntilExit(['kill', 'undef'], ['kill', '^U']);
}

/**
 * Writes a start-up screen recorded from the real Claude Code (`fixtures/claude/tui/<name>.bin`) to the terminal, at
 * the pace it was drawn: its `<name>.json` lists each chunk as `[ms from the start, offset it ends at]`. A recording
 * without that list is written at once.
 */
async function replayStartupScreen(file: string): Promise<void> {
  const bytes = readFileSync(file);
  const sidecar = file.replace(/\.bin$/, '.json');
  const chunks = existsSync(sidecar) ? ((JSON.parse(readFileSync(sidecar, 'utf8')) as { chunks?: [number, number][] }).chunks ?? []) : [];
  const start = Date.now();
  let from = 0;
  for (const [at, end] of chunks) {
    const wait = start + at - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    process.stdout.write(bytes.subarray(from, end));
    from = end;
  }
  if (from < bytes.length) process.stdout.write(bytes.subarray(from));
}

/** Ctrl-U: clears the prompt's line up to the cursor, on the row the cursor is on (`readTypedLine`). */
const CLEAR_KEY = '\x15';

/** What is left at the prompt of `line` once each Ctrl-U in it cleared what came before it. */
const afterClearKey = (line: string) => line.slice(line.lastIndexOf(CLEAR_KEY) + 1);

/** How many bytes of a long line typed at Claude reach it in one read of its terminal. */
const TERMINAL_READ = 1024;

/**
 * What Claude keeps of `line` typed at its prompt with no bracketed paste around it: a line longer than one read of its
 * terminal keeps only the bytes after its last whole read, as Claude 2.1.312 did with typed messages of 2,700
 * characters, whose transcripts held their last 700 or so. A character the cut goes through is lost with it.
 */
function keptOfTypedLine(line: string): string {
  const bytes = Buffer.from(line);
  if (bytes.length <= TERMINAL_READ) return line;
  return bytes.subarray(Math.floor((bytes.length - 1) / TERMINAL_READ) * TERMINAL_READ).toString().replace(/^\uFFFD+/, '');
}

/** One message of a conversation, as a resumed session shows it again. */
export interface ConversationMessage {
  role: 'user' | 'assistant';
  text: string;
}

/** A command left running in the background that ended: what Claude tells the model of it. */
export interface BackgroundReport {
  taskId: string;
  toolUseId: string;
  command: string;
  /** Null when a signal ended it. */
  exitCode: number | null;
}

/** A command the session left running in the background. */
export interface BackgroundRun {
  /** The command's end, which never rejects. */
  ended: Promise<void>;
  /** Once it has ended, writes the harness's report of it: starting a turn, or `midTurn`, at a step of the one that runs. */
  report(midTurn?: boolean): void;
}

/** A workflow the session left running in the background (Claude). */
export interface WorkflowLaunchCall {
  taskId: string;
  toolUseId: string;
  runId: string;
  name: string;
}

export interface FakeWorkflowRun {
  /** Its agents still at work finish, and Claude queues its notice of the end, then starts a turn with it. */
  end(status: string): { takeUp(): void };
}

/** Writes the harness's own transcript JSONL format. */
export interface Transcript {
  readonly path: string;
  /** The conversation so far, read back from the transcript: what a resumed session shows again. */
  history(): ConversationMessage[];
  userPrompt(text: string, turnId: string): void;
  assistantText(text: string): void;
  /** The model thinking, its text kept (Claude's `thinking` block); a harness that keeps none writes nothing. */
  thinking?(text: string): void;
  toolUse(id: string, name: string, input: unknown): void;
  /** A call's result: what the tool returned (a string, or e.g. a shell's `{stdout, stderr}`), as the harness records it. */
  toolResult(id: string, response: unknown, isError: boolean): void;
  /** The file a command left running in the background writes its output to, its folder made (Claude). */
  taskOutput?(taskId: string): string;
  /** Notes the subagent's task and the call `toolUseId` that started it, as it starts (Claude). */
  subagentStarts?(agentId: string, agentType: string, task: string, toolUseId: string): void;
  /** Writes the subagent's own transcript, and returns its path. */
  subagent(agentId: string, agentType: string, result: string, task: string): string;
  turnComplete(turnId: string, lastMessage: string): void;
  /** The plan's usage limit stopped the turn (Codex's `token_count`, naming the limit reached). */
  rateLimited?(turnId: string): void;
  /** The model's last reply is in (Codex writes its usage then). */
  replied?(): void;
  /** A message the user typed while a turn ran, taken at one of its steps (Claude's `queued_command`). */
  queuedPrompt?(text: string): void;
  /** A background command's report, starting a turn or, `midTurn`, taken at a step of one (Claude's `<task-notification>`). */
  backgroundReport?(report: BackgroundReport, midTurn: boolean): void;
  /** The folder of a workflow's run, with one of its two agents done (Claude). */
  workflowStarted?(runId: string): void;
  /** Queues the notice of a workflow's end, and returns what gives it to the model. */
  workflowEnded?(launch: WorkflowLaunchCall, status: string): () => void;
  /** The user interrupted the turn at a tool call's dialog (Claude's `[Request interrupted by user for tool use]`). */
  interruptedForToolUse?(): void;
}

/** Everything that differs between the fake claude and the fake codex, named for the behaviour it switches. */
export interface Dialect {
  harness: HarnessName;
  displayName: string;
  /** The version it reports, which a demo's welcome box shows. */
  version: string;
  sessionId: string;
  cwd: string;
  model: string;
  /** The reasoning effort it was started with (Claude's `--effort`, Codex's `model_reasoning_effort`), or set to since. */
  effort?: string;
  permissionMode: string;
  startSource: string;
  hooks: HooksConfig;
  hookOptions: HookRunOptions;
  transcript: Transcript;
  /** False for `claude -p` and `codex exec`: exit after the scripted turn instead of waiting at the prompt. */
  interactive: boolean;
  /** Fires `Notification` (idle_prompt, permission_prompt). Claude only. */
  notificationEvents: boolean;
  /** Fires `SessionStart` with its first prompt, not as it starts, as Codex's TUI does. Codex only. */
  sessionStartWithFirstPrompt: boolean;
  /** Fires `Interrupt` when the user interrupts a turn. Codex only. */
  interruptEvent: boolean;
  /** Fires `StopFailure` when the API call fails. Claude only. */
  stopFailureEvent: boolean;
  /** Adds `model` to every hook input and `turn_id` to turn-scoped ones (Codex); else `prompt_id`, once there has been a prompt (Claude). */
  modelAndTurnIdFields: boolean;
  /** Adds `permission_suggestions` to PermissionRequest. Claude only. */
  permissionSuggestions: boolean;
  /** Events whose input carries `permission_mode`; undefined means every event. */
  permissionModeEvents?: ReadonlySet<string>;
  subagentToolName: string;
  shellToolName: string;
  /**
   * Its shell tool takes `run_in_background` and answers with a `backgroundTaskId` (Claude). Codex has no such flag:
   * its command simply goes on running after the call returns.
   */
  backgroundFlag: boolean;
  /** The MCP servers its config names, by name, started on first use. */
  mcpServers: Record<string, McpServerConfig>;
  /** The env the model's shell commands run with: Codex leaves out what its `shell_environment_policy` excludes. */
  shellEnv: NodeJS.ProcessEnv;
  /** The status line command its settings give, run after each turn with what `input` gives it on stdin, if anything. Claude only. */
  statusLine?: { command: string; input: () => Record<string, unknown> | undefined };
  /** Overrides the SessionEnd reason (Codex always reports `other`). */
  sessionEndReason?: string;
  /** Pause between streamed words and tool steps. */
  stepDelayMs: number;
  /** With more than 0, text streams a character at a time, this long apart, instead of a word at a time. */
  typeMs: number;
  /** Draws its terminal as the real TUI looks (`demo.ts`), for the `demo-*` scenarios; plain lines otherwise. */
  demo: boolean;
  /** How long the session sits at the prompt before `idle_prompt` fires (real Claude: about 60 s). */
  idleNotifyMs: number;
}

/** What a fake CLI was asked to do: answer at once (its version, its login), or run a session. */
export type Invocation =
  | { reply: string; stream?: 'stdout' | 'stderr'; exitCode?: number; /** Says it, then waits until it is stopped. */ hangs?: boolean }
  | { print: PrintRequest }
  /** Answers each line of its stdin with the lines this gives, until its stdin ends. */
  | { serve(line: string): object[] }
  | { dialect: Omit<Dialect, 'stepDelayMs' | 'idleNotifyMs' | 'typeMs' | 'demo'>; prompt: string | undefined; warnings?: string[]; /** Its account's folder. */ configDir: string };

const MATCH_FIELD: Record<string, string> = {
  PreToolUse: 'tool_name',
  PostToolUse: 'tool_name',
  PostToolUseFailure: 'tool_name',
  PermissionRequest: 'tool_name',
  Notification: 'notification_type',
  SessionStart: 'source',
  SessionEnd: 'reason',
  PreCompact: 'trigger',
  SubagentStart: 'agent_type',
  SubagentStop: 'agent_type',
  StopFailure: 'error',
};

const SESSION_SCOPED = new Set(['SessionStart', 'SessionEnd']);

/** The skill whose call needs the user to let Claude use the computer, and the text it asks that by. */
export const COMPUTER_USE_SKILL = 'computer-use';
const COMPUTER_USE_ASK = 'Claude wants to use your computer';

/** Claude's tool that asks the user to approve its plan before it leaves plan mode. */
export const PLAN_TOOL = 'ExitPlanMode';

/** Claude's plan dialog, as Claude 2.1.325 draws it. */
const PLAN_DIALOG = 'Would you like to proceed?\n❯ 1. Yes, and use auto mode\n  2. Yes, manually approve edits\n  3. Tell Claude what to change\n';

/** How long a session answered on its trust screen with `slow-prompt` shows a line of its own before its prompt. */
const SLOW_PROMPT_MS = 1_000;
/** How long after its `SessionStart` Claude's resume menu is drawn, with `FAKE_HARNESS_RESUME_MENU=late`: past the board's look for one. */
const RESUME_MENU_LATE_MS = 1_500;
/** How long the resume menu's summary takes with `FAKE_HARNESS_RESUME_MENU=slow`. */
const SLOW_COMPACT_MS = 4_000;
/** What of `keys` a menu hears: a paste, one still arriving too, is dropped whole. */
// eslint-disable-next-line no-control-regex -- a paste's marks
const keysOutsidePastes = (keys: string): string => keys.replace(/\x1b\[200~[^]*?(\x1b\[201~|$)/g, '');
/** How long a session answered on its trust screen with `slow-redraw` leaves it drawn after Enter. */
const SLOW_REDRAW_MS = 600;
/**
 * How long a Codex session resumed with `FAKE_HARNESS_SLOW_RESUME=1` leaves its redrawn conversation quiet before its
 * composer: past the daemon's wait for quiet before it reads the screen.
 */
const SLOW_RESUME_MS = 1_000;

/** The subagent a hook fires inside: its fields go on every hook it fires. */
export interface SubagentScope {
  agent_id: string;
  agent_type: string;
}

/** How soon a second Ctrl-C at the prompt must follow the first to exit. */
const EXIT_PRESS_WINDOW_MS = 2000;

/** How long nothing must have been typed at Codex's composer before it draws a prompt of its own over it. */
const CODEX_PROMPT_IDLE_MS = 1_000;

/** The markers a terminal wraps a bracketed paste in. */
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

/**
 * The longest paste Claude leaves as text at its prompt. Longer ones, and those of `PASTE_FOLD_BREAKS` line breaks or
 * more, show as a placeholder: measured at Claude 2.1.318's prompt, where 800 characters and 3 lines stayed text, and
 * 801 characters and 4 lines folded.
 */
const PASTE_FOLD_CHARS = 800;
const PASTE_FOLD_BREAKS = 3;

/** What Claude writes for a folded paste, with its two line breaks before and one after, as 2.1.318 does (`foldPastes`). */
const FOLDED_PASTE = /\n\n<pasted_content id="([0-9a-f]+)">\n([\s\S]*?)\n<\/pasted_content id="\1">\n/g;

/** What Claude records, and shows, for questions the user declined at its dialog (Esc). */
const DECLINED_QUESTIONS = 'User declined to answer questions';

/** Unwinds a turn the user interrupted (Ctrl-C). */
class TurnInterrupted extends Error {
  constructor() {
    super('turn interrupted');
  }
}

function toolUseId(): string {
  return `toolu_fake_${randomUUID().slice(0, 8)}`;
}

/** The surface scenarios are scripted against; each call emits the hooks and transcript lines the real CLI would. */
export class FakeSession {
  private turnId = '';
  private lastAssistantMessage = '';
  private readonly lines: AsyncIterator<string>;
  /** The line being waited for, kept across an interrupt so the next read still gets it. */
  private nextLine: Promise<IteratorResult<string>> | undefined;
  private readonly dialect: Dialect;
  /** Between a prompt and the turn's end: Ctrl-C interrupts the turn rather than warning about exit. */
  private inTurn = false;
  private interrupted = false;
  /** Rejects whatever the turn is waiting on, once it is interrupted. */
  private wake: (() => void) | undefined;
  private lastExitPress = 0;
  /** Whether its `SessionStart` waits for its first prompt (`sessionStartWithFirstPrompt`) and has yet to fire. */
  private sessionStartDue = false;
  /**
   * How many more Enters after text are lost, as a slow TUI loses one that lands before it has taken in the text:
   * `FAKE_HARNESS_LOSE_ENTERS`, 0 by default.
   */
  private entersToLose = Number(process.env.FAKE_HARNESS_LOSE_ENTERS ?? 0);
  /** How many more lines typed at it with text lose no Enter first: `FAKE_HARNESS_LOSE_ENTERS_AFTER`, 0 by default. */
  private linesKept = Number(process.env.FAKE_HARNESS_LOSE_ENTERS_AFTER ?? 0);
  /**
   * How many more prompts typed at it (not given on the command line) fire no `UserPromptSubmit`, as a hook that timed
   * out on a loaded machine: `FAKE_HARNESS_LOSE_PROMPT_HOOKS`, 0 by default.
   */
  private promptHooksToLose = Number(process.env.FAKE_HARNESS_LOSE_PROMPT_HOOKS ?? 0);
  /**
   * Whether it takes keys as they come (`keysAsTheyCome`), so a line of any length arrives, and a Claude session keeps of
   * a long typed line only what Claude does (`keptOfTypedLine`): `FAKE_HARNESS_RAW_INPUT=1`.
   */
  private readonly rawInput = process.env.FAKE_HARNESS_RAW_INPUT === '1';
  /** How many turns still to end with no `Stop` hook (`FAKE_HARNESS_LOSE_STOP_HOOKS`): the turn ends all the same. */
  private stopHooksToLose = Number(process.env.FAKE_HARNESS_LOSE_STOP_HOOKS ?? 0);

  /** How many times Codex still asks with no `PermissionRequest` hook (`FAKE_HARNESS_LOSE_PERMISSION_HOOKS`). */
  private permissionHooksToLose = Number(process.env.FAKE_HARNESS_LOSE_PERMISSION_HOOKS ?? 0);
  /** Whether the prompt about to be submitted was typed at it. */
  private promptTyped = false;
  /** How many folded pastes it has shown, each numbered as Claude numbers its placeholders. */
  private foldedShown = 0;
  /** Whether a message typed mid-turn is taken at the turn's next step: `FAKE_HARNESS_QUEUE_MID_TURN`. */
  private readonly queueMidTurn = process.env.FAKE_HARNESS_QUEUE_MID_TURN === '1';
  /** How long Claude stays busy after a turn's `Stop` before it takes its queue as one prompt: `FAKE_HARNESS_JOIN_QUEUED_MS`. */
  private readonly joinQueuedMs = Number(process.env.FAKE_HARNESS_JOIN_QUEUED_MS ?? 0);
  /** When the last turn's queue is taken, as one prompt (`joinQueuedMs`); undefined once it has been, or with none. */
  private queueTakenAt: number | undefined;
  /** When something was last typed at Codex's composer, and whether a prompt of its own is up instead (`askCodexEdit`). */
  private composerTypedAt = 0;
  private overComposer = false;
  /** Keys a menu read raw, which the line reader holds as the start of its next line (`readKeys`). */
  private heldKeys = '';
  /** What it put at its prompt itself, as Claude puts `continue` there after a rate limit: Enter submits it. */
  private prefilled = '';
  /** The MCP servers started so far. */
  private readonly mcpClients: Record<string, McpClient> = {};
  /** Set if it runs in the alternate screen. */
  private fullscreen: Fullscreen | undefined;

  /** Its permission mode now: the one it was started in (`--permission-mode`, `default` without) until a hook's allow sets another. */
  private mode: string | undefined;

  /** Its permission mode: the one it was started in (`--permission-mode`), `default` without, until a hook's allow sets one. */
  get permissionMode(): string {
    return this.mode ?? this.dialect.permissionMode;
  }

  /** Goes into plan mode, as Claude is when it asks to approve a plan (`PLAN_TOOL`). */
  enterPlanMode(): void {
    this.mode = 'plan';
  }

  constructor(dialect: Dialect) {
    this.dialect = dialect;
    if (this.rawInput) keysAsTheyCome();
    ownClearKey();
    this.lines = createInterface({ input: process.stdin, terminal: false })[Symbol.asyncIterator]();
    if (dialect.interactive && dialect.harness === 'codex') process.stdin.on('data', () => (this.composerTypedAt = this.overComposer ? this.composerTypedAt : Date.now()));
    // Like the real TUIs: Ctrl-C (SIGINT, or \x03 through a PTY) interrupts a turn; twice at the prompt exits.
    // Print and exec modes keep the default and die.
    if (dialect.interactive) process.on('SIGINT', () => this.onCtrlC());
    if (dialect.interactive) writeOnStop();
    if (dialect.interactive && dialect.harness === 'claude' && process.env.FAKE_HARNESS_FULLSCREEN === '1') this.fullscreen = runFullscreen(dialect.sessionId);
  }

  get interactive(): boolean {
    return this.dialect.interactive;
  }

  get shellTool(): string {
    return this.dialect.shellToolName;
  }

  /** Which harness it plays. */
  get harness(): HarnessName {
    return this.dialect.harness;
  }

  /** Whether it resumes a conversation (`--resume`, `codex resume`). */
  get resumed(): boolean {
    return this.dialect.startSource === 'resume';
  }

  /**
   * Starts the session. A resumed one shows its conversation so far first, as the real TUIs do. With
   * `FAKE_HARNESS_NO_SESSION_START=1` it fires no `SessionStart`; with `FAKE_HARNESS_START_SOURCE`, its `SessionStart`
   * names that source instead of its own (`compact`, as Claude's after a compaction). With `FAKE_HARNESS_TRUST_SCREEN=1`
   * a Claude session shows its folder-trust screen first, firing nothing until it is answered (`trustScreen`); with
   * `late-start`, its `SessionStart` then waits for the first keys typed at its prompt; with `slow-prompt`, its prompt
   * is drawn `SLOW_PROMPT_MS` after a line of its own; with `slow-redraw`, the trust screen stays drawn `SLOW_REDRAW_MS`
   * after Enter picks its yes row; with `stuck-pointer`, Down never moves its pointer. A Codex TUI draws its composer as it loads, then the startup
   * screen `FAKE_HARNESS_START_SCREEN` names (until Enter answers it), then its composer with its status line, and fires
   * its `SessionStart` with its first prompt. With `FAKE_HARNESS_STARTUP_SCREEN`, a new Claude session first writes that
   * file's bytes to its terminal as they are, at the pace they were recorded: a start-up screen from the real Claude Code.
   */
  async start(): Promise<void> {
    const { harness, cwd, model, version, shellEnv } = this.dialect;
    const recorded = process.env.FAKE_HARNESS_STARTUP_SCREEN ?? '';
    if (recorded !== '' && harness === 'claude' && !this.resumed) await replayStartupScreen(recorded);
    if (this.dialect.demo) {
      quietTerminal();
      this.printLines(demo.welcome(harness, { cwd: process.env.FAKE_HARNESS_SHOWN_CWD ?? cwd, model, version, home: shellEnv.HOME }));
    }
    // Its board token on its screen only, for a test to act as the agent with: no tool call, so its chat never shows it.
    if (process.env.FAKE_HARNESS_PRINT_IDENTITY === '1' && !this.resumed) this.print(`identity:${shellEnv.AGENT_BOARD_IDENTITY ?? ''}:end\n`);
    if (this.resumed) {
      // The Codex TUI draws each past prompt after the glyph its composer has (`› fix the tests`), and each reply after
      // a bullet: a screen its composer is read from must not take either for it.
      const codex = harness === 'codex' && this.dialect.interactive;
      for (const { role, text } of this.dialect.transcript.history()) {
        if (role === 'user') this.print(`${codex ? '›' : '>'} ${text}\n`);
        else this.print(`${codex ? '• ' : ''}${text}\n`);
      }
      if (codex && process.env.FAKE_HARNESS_SLOW_RESUME === '1') await this.loseLinesFor(SLOW_RESUME_MS);
    }
    const trust = process.env.FAKE_HARNESS_TRUST_SCREEN ?? '';
    let redrawing: NodeJS.Timeout | undefined;
    if ((trust === '1' || trust === 'late-start' || trust === 'slow-prompt' || trust === 'slow-redraw' || trust === 'stuck-pointer') && harness === 'claude' && !this.resumed) {
      await this.trustScreen();
      // Its prompt drawn well before its `SessionStart`, which lands as the first keys typed at it are, read raw (the
      // line reader still gets them) and the screen redrawn until it has, so it lands before the Enter after them.
      if (trust === 'late-start' && process.stdin.isTTY) {
        process.stdin.setRawMode(true);
        const keys = await new Promise<Buffer | string>((resolve) => process.stdin.once('data', resolve));
        this.print(keys.toString());
        redrawing = setInterval(() => this.print('\x1b[0m'), 20);
      }
    }
    if (harness === 'codex' && this.dialect.interactive) await this.codexStartup();
    const resumeMenu = process.env.FAKE_HARNESS_RESUME_MENU ?? '0';
    if (resumeMenu !== '0' && harness === 'claude' && this.dialect.interactive && this.resumed) return this.resumeMenu(resumeMenu);
    if (this.dialect.sessionStartWithFirstPrompt) this.sessionStartDue = true;
    else {
      try {
        await this.fireSessionStart();
      } finally {
        if (redrawing !== undefined) {
          clearInterval(redrawing);
          process.stdin.setRawMode(false);
        }
      }
    }
  }

  /** The Codex TUI's start: its composer as it loads, a startup screen to answer if any, then its composer up. */
  private async codexStartup(): Promise<void> {
    const screen = process.env.FAKE_HARNESS_START_SCREEN ?? '';
    if (screen !== '') {
      if (!isCodexStartScreen(screen)) this.crash(`unknown FAKE_HARNESS_START_SCREEN "${screen}" (expected one of ${CODEX_START_SCREENS.join(', ')})`);
      this.printLines(codexLoadingComposer());
      this.printLines(codexStartScreen(screen, this.dialect.cwd));
      if ((await this.readTypedLine()) === undefined) return;
    }
    this.printLines(codexComposer(this.dialect.model, demo.shownPath(this.dialect.cwd, this.dialect.shellEnv.HOME), this.dialect.effort));
  }

  private async fireSessionStart(): Promise<void> {
    this.sessionStartDue = false;
    if (process.env.FAKE_HARNESS_NO_SESSION_START === '1') return;
    await this.fire('SessionStart', { source: process.env.FAKE_HARNESS_START_SOURCE || this.dialect.startSource, model: this.dialect.model });
  }

  async submit(prompt: string): Promise<void> {
    if (this.sessionStartDue) await this.fireSessionStart();
    this.inTurn = true;
    this.interrupted = false;
    this.turnId = randomUUID();
    let folded = this.foldedShown;
    const shown = prompt.replace(FOLDED_PASTE, (_, _id: string, text: string) => {
      folded += 1;
      const breaks = text.split('\n').length - 1;
      return `[Pasted text #${folded}${breaks > 0 ? ` +${breaks} lines` : ''}]`;
    });
    this.foldedShown = folded;
    if (this.dialect.demo) this.printLines(demo.userPrompt(this.dialect.harness, shown));
    else this.print(`> ${shown}\n`);
    // The Codex TUI keeps its composer and status line drawn through a turn, under what the turn prints.
    if (this.dialect.harness === 'codex' && this.dialect.interactive && !this.dialect.demo) this.printLines(codexComposer(this.dialect.model, demo.shownPath(this.dialect.cwd, this.dialect.shellEnv.HOME), this.dialect.effort));
    this.dialect.transcript.userPrompt(prompt, this.turnId);
    const lost = this.promptTyped && this.promptHooksToLose > 0;
    this.promptTyped = false;
    if (lost) this.promptHooksToLose -= 1;
    else await this.fire('UserPromptSubmit', { prompt });
  }

  /**
   * Takes up a turn of its own, with no prompt: as Claude does when a command it left running in the background
   * reports back. No `UserPromptSubmit` fires.
   */
  resume(): void {
    this.inTurn = true;
    this.interrupted = false;
    this.turnId = randomUUID();
  }

  /** The folder it runs in. */
  get cwd(): string {
    return this.dialect.cwd;
  }

  /** How long a session sits at its prompt before its `idle_prompt` (`FAKE_HARNESS_IDLE_NOTIFY_MS`). */
  get idleNotifyMs(): number {
    return this.dialect.idleNotifyMs;
  }

  /** Fires the `idle_prompt` notification that a session sitting at its prompt raises (Claude only). */
  async idlePrompt(): Promise<void> {
    if (this.dialect.notificationEvents) {
      await this.fire('Notification', { message: `${this.dialect.displayName} is waiting for your input`, notification_type: 'idle_prompt' });
    }
  }

  /**
   * Streams text to the terminal word by word (a character at a time with `typeMs`), then records it as one assistant
   * message. `atOnce` prints it whole, after one step, for text whose length is not the scenario's to pace (what a
   * server sent).
   */
  async say(text: string, atOnce = false): Promise<void> {
    const shown = this.dialect.demo ? demo.assistantText(this.dialect.harness, text).join('\n') : text;
    if (!atOnce && this.dialect.typeMs > 0) {
      // A colour code goes out whole, with the character after it: only what shows is typed. A character, not a UTF-16
      // unit (the `u`), so an emoji is never sent as two halves.
      // eslint-disable-next-line no-control-regex -- the demo's colour codes
      for (const [character] of shown.matchAll(/(?:\x1b\[[0-9;]*m)*[^]/gu)) {
        this.print(character);
        await this.sleep(this.dialect.typeMs);
      }
    } else {
      for (const word of atOnce ? [shown] : shown.split(/(?<= )/)) {
        this.print(word);
        await this.pause();
      }
    }
    this.print('\n');
    this.dialect.transcript.assistantText(text);
    this.lastAssistantMessage = text;
  }

  /** Thinks for a step (its spinner, in a demo) and records the thinking with its text, as Claude's `thinking` block. */
  async recordThought(text: string): Promise<void> {
    await this.think();
    await this.pause();
    this.dialect.transcript.thinking?.(text);
  }

  /**
   * Runs one tool call; asks for permission first when `needsPermission`. Returns whether it ran. Inside a subagent
   * (`inside`), its hooks carry the subagent's fields and it stays out of the main transcript.
   */
  async runTool(
    name: string,
    input: Record<string, unknown>,
    response: unknown,
    needsPermission = false,
    inside?: SubagentScope,
    id = toolUseId(),
  ): Promise<boolean> {
    const { harness, cwd } = this.dialect;
    if (!inside) this.dialect.transcript.toolUse(id, name, input);
    if (this.dialect.demo) this.printLines([demo.toolHeading(harness, name, input, cwd)]);
    else this.print(`● ${name}(${JSON.stringify(input)})\n`);
    await this.fire('PreToolUse', { ...inside, tool_name: name, tool_input: input, tool_use_id: id });
    if (process.env.FAKE_HARNESS_HANG_TOOL === '1' && this.dialect.harness === 'claude') {
      this.drawPromptBox();
      await this.holdTurn();
    }

    if (needsPermission && !(await this.askPermission(name, input, inside))) {
      if (!inside) this.dialect.transcript.toolResult(id, 'The user denied this tool call.', true);
      if (this.dialect.demo) this.printLines(demo.toolDenied(harness));
      else this.print('  ⎿ Denied\n');
      return false;
    }

    await this.pause();
    // `FAKE_HARNESS_TOOL_FAILS=1`: the call errors, which Claude reports with `PostToolUseFailure`, not `PostToolUse`.
    if (process.env.FAKE_HARNESS_TOOL_FAILS === '1' && harness === 'claude') {
      const error = `${name} failed`;
      if (!inside) this.dialect.transcript.toolResult(id, error, true);
      this.print(`  ⎿ Error: ${error}\n`);
      await this.fire('PostToolUseFailure', { ...inside, tool_name: name, tool_input: input, tool_use_id: id, error, is_interrupt: false });
      return false;
    }
    if (this.dialect.demo) this.printLines(demo.toolResult(harness, name, input, response, cwd));
    if (!inside) this.dialect.transcript.toolResult(id, response, false);
    await this.fire('PostToolUse', { ...inside, tool_name: name, tool_input: input, tool_response: response, tool_use_id: id });
    if (!inside) await this.takeQueued();
    return true;
  }

  /**
   * Asks the user questions with Claude's question tool (`AskUserQuestion`), as Claude does: its PermissionRequest hook
   * runs beside its own dialog, which draws each question with its numbered options, and a line typed at it is the
   * answer to them all (an option's number picks it; anything else is an "Other" answer in the user's words). The call
   * then runs with the answers added to its input, as Claude's `PostToolUse` carries them. A hook that allows it first
   * answers it with its `updatedInput.answers`, as Claude's `canUseTool` does, or with none if it has none.
   * `FAKE_HARNESS_QUESTIONS_KEEP_DIALOG=1`: the hook's answer is dropped and the dialog stays up for a typed line, as a
   * Claude that took no answers from its hook would. `FAKE_HARNESS_QUESTIONS_DROP_ANSWERS=1`: the hook's allow closes
   * the dialog but the call runs with no answers, as a Claude that took the allow and not its `updatedInput` would.
   * Interrupted at its dialog (Ctrl-C; Esc in Claude 2.1.325, which the fake's line reader can't take alone) it declines
   * them, as Claude does: it hangs up its hook, records the call as declined and the turn as interrupted for tool use,
   * fires no hook, and is back at its prompt. Returns the answers, by question, or undefined if the session's input ended.
   */
  async askQuestions(questions: { question: string; header: string; options: { label: string; description: string }[]; multiSelect: boolean }[]): Promise<Record<string, string> | undefined> {
    const id = toolUseId();
    const name = 'AskUserQuestion';
    const input = { questions };
    this.dialect.transcript.toolUse(id, name, input);
    this.print(`● ${name}(${JSON.stringify(input)})\n`);
    await this.fire('PreToolUse', { tool_name: name, tool_input: input, tool_use_id: id });
    const hangUp = new AbortController();
    const hook = this.fireBeside('PermissionRequest', { tool_name: name, tool_input: input, ...(this.dialect.permissionSuggestions ? { permission_suggestions: [] } : {}) }, hangUp.signal);
    for (const { header, question, options } of questions) {
      this.printLines([`${header === '' ? '' : `[${header}] `}${question}`, ...options.map((option, index) => `  ${index + 1}. ${option.label}`), `  ${options.length + 1}. Other`]);
    }
    this.print('Answer: ');
    let first: Awaited<ReturnType<FakeSession['hookOrLine']>>;
    try {
      first = process.env.FAKE_HARNESS_QUESTIONS_KEEP_DIALOG === '1' ? { line: await this.readLine() } : await this.hookOrLine(hook);
    } catch (error) {
      if (error instanceof TurnInterrupted) {
        hangUp.abort();
        this.dialect.transcript.toolResult(id, DECLINED_QUESTIONS, true);
        this.dialect.transcript.interruptedForToolUse?.();
        this.print(`\n  ⎿ ${DECLINED_QUESTIONS}\n`);
      }
      throw error;
    }
    let answers: Record<string, string>;
    if ('line' in first) {
      if (first.line === undefined) return undefined;
      // Answered in its terminal: its dialog has closed, so its hook, if still running, is hung up.
      hangUp.abort();
      const typed = first.line.trim();
      answers = Object.fromEntries(questions.map(({ question, options }) => [question, options[Number(typed) - 1]?.label ?? typed]));
    } else answers = process.env.FAKE_HARNESS_QUESTIONS_DROP_ANSWERS === '1' ? {} : hookAnswers(first.outputs);
    const answered = { ...input, answers };
    const response = { questions, answers };
    this.dialect.transcript.toolResult(id, response, false);
    await this.fire('PostToolUse', { tool_name: name, tool_input: answered, tool_response: response, tool_use_id: id });
    return answers;
  }

  /**
   * Takes the messages typed while the turn ran, as Claude takes them at the step after a tool call: each written to
   * the transcript as it took it (`queuedPrompt`), with no `UserPromptSubmit`. Only with `queueMidTurn`.
   */
  private async takeQueued(): Promise<void> {
    const write = this.dialect.transcript.queuedPrompt?.bind(this.dialect.transcript);
    if (!this.queueMidTurn || write === undefined) return;
    while (await this.lineTyped(setImmediate)) {
      const line = await this.readLine();
      if (line === undefined) return;
      if (line.trim() !== '') write(line);
    }
  }

  /**
   * Runs `command` for real in the model's shell (`sh -c`, in its folder, with `shellEnv`) as a shell tool call, and
   * returns its stdout. Scenarios use it to run the CLIs a session is given.
   */
  async runShell(command: string): Promise<string> {
    const { stdout, stderr } = await this.untilInterrupted(
      new Promise<{ stdout: string; stderr: string }>((resolve) => {
        execFile('/bin/sh', ['-c', command], { cwd: this.dialect.cwd, env: this.dialect.shellEnv }, (_error, stdout, stderr) =>
          resolve({ stdout, stderr }),
        );
      }),
    );
    await this.runTool(this.shellTool, { command, description: command }, { stdout, stderr, interrupted: false });
    // A demo's tool call shows its output already.
    if (!this.dialect.demo) this.print(`${stdout}${stderr}`);
    return stdout;
  }

  /**
   * Starts `command` for real in the model's shell (`sh -c`, a child of this process) as a shell tool call that returns
   * at once, leaving it running in the background: with `run_in_background` for Claude, which answers with its task id.
   * Resolves once the call has returned.
   */
  async runInBackground(command: string): Promise<BackgroundRun> {
    const taskId = `b${randomUUID().replaceAll('-', '').slice(0, 8)}`;
    // Straight to the file, as Claude's do, so it fills as the command prints.
    const path = this.dialect.transcript.taskOutput?.(taskId);
    const output = path === undefined ? 'ignore' : openSync(path, 'w');
    const child = spawn('/bin/sh', ['-c', command], { cwd: this.dialect.cwd, env: this.dialect.shellEnv, stdio: ['pipe', output, output] });
    if (output !== 'ignore') closeSync(output);
    const ended = new Promise<void>((resolve) => child.once('close', () => resolve()));
    const id = toolUseId();
    // An ending session takes its commands with it, so none outlives a test.
    const kill = () => child.kill();
    process.once('exit', kill);
    void ended.then(() => process.off('exit', kill));
    const input = this.dialect.backgroundFlag ? { command, description: command, run_in_background: true } : { command, description: command };
    const response = this.dialect.backgroundFlag
      ? { stdout: '', stderr: '', interrupted: false, isImage: false, backgroundTaskId: taskId }
      : { stdout: '', stderr: '', interrupted: false };
    await this.runTool(this.shellTool, input, response, false, undefined, id);
    const report = (midTurn = false) =>
      this.dialect.transcript.backgroundReport?.({ taskId, toolUseId: id, command, exitCode: child.exitCode }, midTurn);
    return { ended, report };
  }

  /**
   * Launches a workflow of two phases and two agents as Claude's `Workflow` tool does: the call returns at once, and the
   * run goes on until the scenario ends it. Nothing really runs. Undefined for Codex, which has none.
   */
  async launchWorkflow(name: string): Promise<FakeWorkflowRun | undefined> {
    const { transcript } = this.dialect;
    if (transcript.workflowStarted === undefined) return undefined;
    const hex = randomUUID().replaceAll('-', '');
    const launch: WorkflowLaunchCall = { taskId: `w${hex.slice(0, 8)}`, toolUseId: toolUseId(), runId: `wf_${hex.slice(8, 16)}-${hex.slice(16, 19)}`, name };
    const script = `export const meta = { name: '${name}', description: 'Two agents.', phases: [{ title: 'Read' }, { title: 'Check' }] }\n`;
    const { taskId, runId } = launch;
    const response = { status: 'async_launched', taskId, taskType: 'local_workflow', workflowName: name, runId, summary: 'Two agents.' };
    transcript.workflowStarted(runId);
    await this.runTool('Workflow', { script }, response, false, undefined, launch.toolUseId);
    return {
      end: (status) => {
        const takeUp = transcript.workflowEnded?.(launch, status);
        return { takeUp: () => takeUp?.() };
      },
    };
  }

  /** Whether a command left running in the background reports back when it ends, starting a turn (Claude). */
  get takesUpBackgroundResults(): boolean {
    return this.dialect.backgroundFlag;
  }

  /**
   * Calls an MCP server's tool as the model would, starting the server the first time: a tool call named
   * `mcp__<server>__<tool>`, its result's text printed. Undefined when the config names no such server.
   */
  async callMcpTool(
    server: string,
    tool: string,
    args: Record<string, unknown>,
    { giveUpMs }: { giveUpMs?: number } = {},
  ): Promise<McpToolResult | undefined> {
    const config = this.dialect.mcpServers[server];
    if (config === undefined) return undefined;
    this.mcpClients[server] ??= new McpClient(config, this.dialect.cwd);
    // The server is started and has listed its tools before the call goes out, as in a harness, so a tool timeout
    // counts from the call itself: one that also counted the server's start could give up before the call was sent.
    await this.untilInterrupted(this.mcpClients[server].listTools());
    const cancel = new AbortController();
    const call = this.mcpClients[server].callTool(tool, args, cancel.signal);
    call.catch(() => {});
    // With `giveUpMs`, a harness whose own tool timeout passes first: it drops the call, sending no cancel, and the
    // model reads that the tool timed out.
    const timedOut: McpToolResult = { text: `MCP tool ${tool} timed out`, isError: true };
    const raced =
      giveUpMs === undefined ? call : Promise.race([call, new Promise<McpToolResult>((resolve) => setTimeout(() => resolve(timedOut), giveUpMs))]);
    let result: McpToolResult;
    try {
      result = await this.untilInterrupted(raced);
    } catch (error) {
      // An interrupted turn cancels the call it was in, as the real CLIs are expected to (unless told to drop it).
      if (process.env.FAKE_HARNESS_MCP_CANCEL !== '0') cancel.abort();
      throw error;
    }
    await this.runTool(`mcp__${server}__${tool}`, args, { content: [{ type: 'text', text: result.text }], isError: result.isError });
    if (!this.dialect.demo) this.print(`${result.text}\n`);
    return result;
  }

  /** The instructions `server` gives as it starts, or undefined for no such server. */
  async mcpInstructions(server: string): Promise<string | undefined> {
    const config = this.dialect.mcpServers[server];
    if (config === undefined) return undefined;
    this.mcpClients[server] ??= new McpClient(config, this.dialect.cwd);
    return (await this.untilInterrupted(this.mcpClients[server].initialize())).instructions;
  }

  /**
   * Hands `task` to a subagent. Its result is `result`, or what `work` (run inside it, e.g. tool calls) returns; a
   * string result is also printed.
   */
  async spawnSubagent(agentType: string, task: string, result: string | ((inside: SubagentScope) => Promise<string>)): Promise<void> {
    const id = toolUseId();
    const agentId = randomUUID().replaceAll('-', '').slice(0, 17);
    const input = { description: task, prompt: task, subagent_type: agentType };
    this.dialect.transcript.toolUse(id, this.dialect.subagentToolName, input);
    if (this.dialect.demo) this.printLines([demo.toolHeading(this.dialect.harness, agentType, { description: task }, this.dialect.cwd)]);
    else this.print(`● ${this.dialect.subagentToolName}(${agentType}: ${task})\n`);
    await this.fire('PreToolUse', { tool_name: this.dialect.subagentToolName, tool_input: input, tool_use_id: id });
    this.dialect.transcript.subagentStarts?.(agentId, agentType, task, id);
    await this.fire('SubagentStart', { agent_id: agentId, agent_type: agentType });
    await this.pause();
    if (typeof result === 'function') {
      result = await result({ agent_id: agentId, agent_type: agentType });
      if (!this.dialect.demo) this.print(`${result}\n`);
    }
    if (this.dialect.demo) this.printLines(demo.toolResult(this.dialect.harness, agentType, {}, result, this.dialect.cwd));
    const agentTranscriptPath = this.dialect.transcript.subagent(agentId, agentType, result, task);
    await this.fire('SubagentStop', {
      stop_hook_active: false,
      agent_id: agentId,
      agent_type: agentType,
      agent_transcript_path: agentTranscriptPath,
      last_assistant_message: result,
    });
    this.dialect.transcript.toolResult(id, result, false);
    await this.fire('PostToolUse', {
      tool_name: this.dialect.subagentToolName,
      tool_input: input,
      tool_response: { content: [{ type: 'text', text: result }] },
      tool_use_id: id,
    });
  }

  /**
   * The spinner a TUI shows while the model thinks, `frames` frames a step apart, then cleared. With no step delay it
   * shows one frame, so a test's output stays short. Demo only: elsewhere it does nothing.
   */
  async think(frames = 6): Promise<void> {
    if (!this.dialect.demo) return;
    const shown = this.dialect.stepDelayMs > 0 ? frames : 1;
    for (let frame = 0; frame < shown; frame++) {
      this.print(`\r\x1b[2K${demo.spinner(this.dialect.harness, frame)}`);
      await this.pause();
    }
    this.print('\r\x1b[2K');
  }

  /**
   * Prints `count` coloured, numbered lines at once, as an earlier conversation's output fills a terminal's scrollback.
   * Only the terminal sees them.
   */
  printBacklog(count: number): void {
    const lines: string[] = [];
    for (let line = 0; line < count; line++) {
      lines.push(`\x1b[3${(line % 7) + 1}m${String(line).padStart(6, '0')}\x1b[0m \x1b[1mtool\x1b[0m Read src/session/store-${line % 97}.ts: the quick brown fox jumps over the lazy dog`);
    }
    if (count > 0) this.printLines(lines);
  }

  /**
   * Streams as a TUI does through a long turn, until interrupted: its spinner line redrawn in place every step
   * (`stepDelayMs`, 100 ms if none, so about 10 a second), and every tenth step (about a second) a `Bash` tool call, run
   * as any other (`PreToolUse`, `PostToolUse` and the transcript, which move the agent between running and thinking on
   * the board), its result printed as a block of coloured lines.
   */
  async keepBusy(): Promise<never> {
    const step = this.dialect.stepDelayMs > 0 ? this.dialect.stepDelayMs : 100;
    for (let frame = 0; ; frame++) {
      if (frame % 10 === 0) {
        const call = frame / 10;
        const file = `src/store-${call % 97}.test.ts`;
        this.print('\r\x1b[2K');
        await this.runTool('Bash', { command: `pnpm exec vitest run ${file}` }, { stdout: `1 passed`, stderr: '', interrupted: false });
        this.print(
          `  ⎿  \x1b[32m✓\x1b[0m ${file} \x1b[2m(${(call % 9) + 3} tests)\x1b[0m \x1b[33m${(call % 50) + 10}ms\x1b[0m\n` +
            `     \x1b[1mTest Files\x1b[0m  \x1b[32m1 passed\x1b[0m (1)\n`,
        );
      }
      this.print(`\r\x1b[2K✻ Working… (${Math.floor((frame * step) / 1000)}s · esc to interrupt)`);
      await this.sleep(step);
    }
  }

  /** Updates its todo list with the harness's own tool: Claude's `TodoWrite`, Codex's `update_plan`. */
  async updateTodos(todos: demo.Todo[]): Promise<void> {
    if (this.dialect.harness === 'codex') {
      await this.runTool('update_plan', { plan: todos.map(({ content, status }) => ({ step: content, status })) }, 'Plan updated');
      return;
    }
    const input = { todos: todos.map((todo) => ({ ...todo, activeForm: todo.content })) };
    await this.runTool('TodoWrite', input, { oldTodos: [], newTodos: input.todos });
  }

  /** Writes `text` to `path` (relative to its folder) for real, as a file-writing tool call: Claude's `Write`, Codex's `apply_patch`. */
  async writeFile(path: string, text: string): Promise<void> {
    const file = resolve(this.dialect.cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    if (this.dialect.harness === 'codex') await this.runTool('apply_patch', { path: file, content: text }, 'Success');
    else await this.runTool('Write', { file_path: file, content: text }, { type: 'create', filePath: file, content: text });
  }

  /**
   * An edit of `path` shown as its diff, one hunk: Claude's `Edit` tool (its `structuredPatch` answer), Codex's
   * `apply_patch`. The file is not touched: a demo's repo need not have it.
   */
  async edit(path: string, hunk: demo.PatchHunk): Promise<void> {
    const file = resolve(this.dialect.cwd, path);
    const side = (mark: string) => hunk.lines.filter((line) => line[0] !== mark).map((line) => line.slice(1)).join('\n');
    const [oldString, newString] = [side('+'), side('-')];
    const response = { filePath: file, oldString, newString, structuredPatch: [{ ...hunk, oldLines: oldString.split('\n').length, newLines: newString.split('\n').length }] };
    if (this.dialect.harness === 'codex') await this.runTool('apply_patch', { path: file }, response);
    else await this.runTool('Edit', { file_path: file, old_string: oldString, new_string: newString }, response);
  }

  /** Ends the turn. */
  async stop(): Promise<void> {
    this.dialect.transcript.replied?.();
    if (this.stopHooksToLose > 0) this.stopHooksToLose -= 1;
    else await this.fire('Stop', { stop_hook_active: false, last_assistant_message: this.lastAssistantMessage });
    // Codex runs its `Stop` hook within the turn, and writes that the turn is complete after it.
    this.dialect.transcript.turnComplete(this.turnId, this.lastAssistantMessage);
    this.inTurn = false;
    if (this.joinQueuedMs > 0 && this.dialect.harness === 'claude') this.queueTakenAt = Date.now() + this.joinQueuedMs;
    // Claude draws its status line again as the turn ends; what it prints isn't drawn here.
    const { statusLine } = this.dialect;
    const input = statusLine?.input();
    if (statusLine !== undefined && input !== undefined) await runStatusLine(statusLine.command, { session_id: this.dialect.sessionId, ...input }, this.dialect.hookOptions);
  }

  /**
   * Holds the turn open, whatever hooks run meanwhile, until the user interrupts it: a turn no timing can end first.
   * With `stopInFlight`, the `Stop` the turn had already begun to fire reaches the daemon after the interrupt did, as
   * one in flight when Ctrl-C arrives does. Only inside a turn: outside one nothing could interrupt it.
   */
  async holdTurn(stopInFlight = false): Promise<never> {
    if (!this.inTurn) throw new Error('holdTurn needs a turn under way');
    try {
      return await this.untilInterrupted(new Promise<never>(() => {}));
    } catch (error) {
      if (stopInFlight) await this.fire('Stop', { stop_hook_active: false, last_assistant_message: this.lastAssistantMessage }, false);
      throw error;
    }
  }

  /**
   * Runs `turn`, and if the user interrupts it, ends it there as the real CLIs do: no `Stop` (Codex fires
   * `Interrupt` instead), back at the prompt.
   */
  async interruptible(turn: () => Promise<void>): Promise<void> {
    try {
      await turn();
    } catch (error) {
      if (!(error instanceof TurnInterrupted)) throw error;
      this.inTurn = false;
      this.print(`\nInterrupted · What should ${this.dialect.displayName} do instead?\n`);
      if (this.dialect.interruptEvent) await this.fire('Interrupt', {});
    }
  }

  /**
   * Sits at the input prompt until the user types a line; undefined means stdin closed. Claude fires `idle_prompt` once
   * it has sat idle for `idleNotifyMs` (immediately when 0). With `FAKE_HARNESS_PROMPT_BOX` Claude draws its prompt box
   * there first (`drawPromptBox`); with `FAKE_HARNESS_IDLE_COMPACT_MS`, it compacts its conversation once it has sat idle that long, as
   * Claude's idle compaction does: `PreCompact`, then a `SessionStart` from `compact`, and no turn. With
   * `FAKE_HARNESS_IDLE_NEEDS_INPUT_MS`, once it has sat idle that long it says another session needs your input
   * (`agent_needs_input`), as Claude does of the background sessions it tracks, or what
   * `FAKE_HARNESS_IDLE_NEEDS_INPUT_MESSAGE` says instead (a dialog of Claude's own, by its text). With
   * `FAKE_HARNESS_DIALOG_CLOSE_MS`, that dialog is closed in its terminal that long after: its prompt box is drawn
   * again, and no hook fires, as acknowledging Claude's notice starts no turn.
   */
  async waitForInput(): Promise<string | undefined> {
    // Lines queued in the turn just ended go up before it draws its prompt or says it is idle.
    const queue = await this.takeQueue();
    if (queue !== undefined) return queue;
    if (!this.dialect.notificationEvents) return this.readPrompt();
    this.drawPromptBox();
    // Hooks fire in order: one already under way finishes before the next, the next turn or SessionEnd.
    let firing: Promise<unknown> = Promise.resolve();
    const after = (ms: number, hooks: () => Promise<unknown>) => setTimeout(() => (firing = firing.then(hooks)), ms);
    const idle = () =>
      this.fire('Notification', { message: `${this.dialect.displayName} is waiting for your input`, notification_type: 'idle_prompt' });
    const timers: NodeJS.Timeout[] = [];
    if (this.dialect.idleNotifyMs <= 0) await idle();
    else timers.push(after(this.dialect.idleNotifyMs, idle));
    const compactMs = Number(process.env.FAKE_HARNESS_IDLE_COMPACT_MS ?? 0);
    if (compactMs > 0) {
      timers.push(
        after(compactMs, async () => {
          await this.fire('PreCompact', { trigger: 'auto', custom_instructions: '' });
          await this.fire('SessionStart', { source: 'compact', model: this.dialect.model });
        }),
      );
    }
    const needsInputMs = Number(process.env.FAKE_HARNESS_IDLE_NEEDS_INPUT_MS ?? 0);
    if (needsInputMs > 0) {
      timers.push(
        after(needsInputMs, () =>
          this.fire('Notification', {
            message: process.env.FAKE_HARNESS_IDLE_NEEDS_INPUT_MESSAGE || 'Docs pass needs your input: which branch?',
            notification_type: 'agent_needs_input',
          }),
        ),
      );
      const closeMs = Number(process.env.FAKE_HARNESS_DIALOG_CLOSE_MS ?? 0);
      if (closeMs > 0) timers.push(after(needsInputMs + closeMs, async () => this.printLines(drawPromptBox())));
    }
    const line = await this.readPrompt();
    for (const timer of timers) clearTimeout(timer);
    await firing;
    return line;
  }

  /**
   * The API call behind the turn failed (Claude's StopFailure). Then Claude shows a rate limit's screen
   * (`drawRateLimitScreen`), drawn before the hook fires: the real TUI draws it as it shows the error, so by the time a
   * hook's reader looks at the screen it is up.
   */
  async failTurn(error: string, details: string): Promise<void> {
    const message = `API Error: ${details}`;
    if (error === 'rate_limit') this.dialect.transcript.rateLimited?.(this.turnId);
    this.print(`${message}\n`);
    const menu = error === 'rate_limit' && this.dialect.stopFailureEvent ? this.drawRateLimitScreen() : undefined;
    if (this.dialect.stopFailureEvent) {
      await this.fire('StopFailure', { error, error_details: details, last_assistant_message: message });
    }
    this.inTurn = false;
    if (menu !== undefined) await this.answerRateLimitMenu(menu);
  }

  /**
   * Draws what Claude shows once a turn hit its usage limit, by `FAKE_HARNESS_RATE_LIMIT_SCREEN` (`rate-limit-menu.ts`):
   * `prompt` puts `continue` at its prompt, for Enter to submit; `menu` (or `menu-credits-first`, its rows in the other
   * order) opens its menu, which it returns for `answerRateLimitMenu`. None by default: just the error.
   *
   * Under a terminal the menu's keys are read from before it is drawn: one pressed while the `StopFailure` hook still
   * runs would otherwise go to the line reader alone.
   */
  private drawRateLimitScreen(): RateLimitMenu | undefined {
    const screen = process.env.FAKE_HARNESS_RATE_LIMIT_SCREEN ?? '';
    if (screen === 'prompt') {
      this.prefilled = RATE_LIMIT_CONTINUE;
      this.print(`> ${RATE_LIMIT_CONTINUE}\n`);
      return undefined;
    }
    if (screen !== 'menu' && screen !== 'menu-credits-first') return undefined;
    const rows = rateLimitMenuRows(screen === 'menu' ? 'stop-first' : 'credits-first');
    const keys = process.stdin.isTTY ? this.readKeys() : undefined;
    this.print(`${drawRateLimitMenu(rows).join('\n')}\n`);
    return { rows, keys };
  }

  /**
   * Takes the arrows and Enter of one pick on the rate-limit menu, and closes it, saying what the pick did: the stop row
   * leaves an empty prompt, any other row opens a page and leaves it too.
   */
  private async answerRateLimitMenu({ rows, keys: pressed }: RateLimitMenu): Promise<void> {
    const keys = await (pressed ?? this.readKeys());
    // Ink draws over the menu as it closes: here the screen is cleared.
    this.print('\x1b[2J\x1b[H');
    // Escape is its cancel: it picks no row, and leaves an empty prompt (Claude puts `continue` there only while its own
    // continue at the reset is armed).
    // eslint-disable-next-line no-control-regex -- a lone Escape, not the start of an arrow key's sequence
    if (/\x1b(?!\[)/.test(keys)) {
      this.print('> \n');
      return;
    }
    let picked = 0;
    // eslint-disable-next-line no-control-regex -- the arrow keys' escape sequences
    for (const [arrow] of keys.matchAll(/\x1b\[[AB]/g)) picked = Math.min(rows.length - 1, Math.max(0, picked + (arrow.endsWith('B') ? 1 : -1)));
    if (rows[picked] !== RATE_LIMIT_STOP_ROW) this.print(`Picked ${rows[picked]}: opened its page in your browser\n`);
    this.print('> \n');
  }

  /**
   * Claude's folder-trust screen for its folder (`trust-screen.ts`): Up and Down move its pointer, which starts on
   * `No, exit`, and Enter picks the row it is on. `No, exit` exits, as Claude does; the other row draws Claude's empty
   * prompt, and the session goes on.
   */
  private async trustScreen(): Promise<void> {
    let on: 'no' | 'yes' = 'no';
    this.takeKeysRaw();
    this.printLines(drawTrustScreen(this.dialect.cwd, on));
    let held = '';
    for (;;) {
      const keys = await this.readKeys();
      held += keys.replace(/[\r\n]/g, '');
      if (process.env.FAKE_HARNESS_TRUST_SCREEN !== 'stuck-pointer') {
        // eslint-disable-next-line no-control-regex -- the arrow keys' escape sequences
        for (const [arrow] of keys.matchAll(/\x1b\[[AB]/g)) on = arrow.endsWith('B') ? 'yes' : 'no';
      }
      if (/[\r\n]/.test(keys)) break;
      this.takeKeysRaw();
      this.print('\x1b[2J\x1b[H');
      this.printLines(drawTrustScreen(this.dialect.cwd, on));
    }
    // Every key it read reaches the line reader too: the line they end is the screen's.
    this.heldKeys = held;
    if (on === 'yes' && process.env.FAKE_HARNESS_TRUST_SCREEN === 'slow-redraw') await this.sleep(SLOW_REDRAW_MS);
    this.print('\x1b[2J\x1b[H');
    if (on === 'no') process.exit(1);
    // Claude still drawing: a line of its own a while before its prompt.
    if (process.env.FAKE_HARNESS_TRUST_SCREEN === 'slow-prompt') {
      this.print('Starting Claude Code…\n');
      await this.sleep(SLOW_PROMPT_MS);
    }
    this.printLines(drawPromptBox());
  }

  /**
   * Claude's resume menu (`resume-menu.ts`), its `SessionStart` fired as it opens, or, `late`, just before it is drawn.
   * Up and Down move its pointer, Enter picks its row and a row's number that row; anything else, a paste whole, is dropped. The summary row
   * compacts the conversation, as `/compact` does: no turn. Either leaves Claude's prompt, empty.
   */
  private async resumeMenu(kind: string): Promise<void> {
    const late = kind === 'late';
    const draw = () => this.printLines(drawResumeMenu(on, kind === 'other'));
    let on: 'summary' | 'full' = 'summary';
    let picked = false;
    this.takeKeysRaw();
    if (!late) draw();
    const started = this.fireSessionStart();
    if (late) setTimeout(() => !picked && draw(), RESUME_MENU_LATE_MS);
    let read = '';
    while (!picked) {
      const before = keysOutsidePastes(read).length;
      const keys = await this.readKeys();
      if (keys === '') return;
      read += keys;
      this.takeKeysRaw();
      // eslint-disable-next-line no-control-regex -- the arrow keys' escape sequences
      for (const [key] of keysOutsidePastes(read).slice(before).matchAll(/\x1b\[[AB]|[\r\n12]/g)) {
        picked = !key.startsWith('\x1b');
        if (key === '1' || key === '2') on = key === '1' ? 'summary' : 'full';
        if (picked) break;
        on = key.endsWith('B') ? 'full' : 'summary';
        this.print('\x1b[2J\x1b[H');
        draw();
      }
    }
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    // The line reader has all of it too, a paste's own line breaks each ending a line: they were the menu's.
    this.heldKeys = '';
    for (let ends = read.match(/\r\n|\r|\n/g)?.length ?? 0; ends > 0; ends -= 1) await this.readRawLine();
    this.heldKeys = /[^\r\n]*$/.exec(read)![0];
    await started;
    this.print('\x1b[2J\x1b[H');
    if (on === 'summary' && kind !== 'other') {
      await this.fire('PreCompact', { trigger: 'manual', custom_instructions: '' });
      if (kind === 'slow') {
        this.printLines(['✻ Compacting conversation…', '', ...drawPromptBox()]);
        await this.sleep(SLOW_COMPACT_MS);
        this.print('\x1b[2J\x1b[H');
      }
      if (kind !== 'cut-short') {
        await this.fire('SessionStart', { source: 'compact', model: this.dialect.model });
        await this.fire('PostCompact', { trigger: 'manual', compact_summary: '' });
      }
    }
    this.printLines(drawPromptBox());
  }

  /**
   * Raw mode, before a menu is drawn, as the real TUIs are in by then: on macOS a key typed at a menu already on screen
   * but not yet raw stays in the terminal's line buffer, and is never read.
   */
  private takeKeysRaw(): void {
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
  }

  /**
   * The keys of one pick in a menu, as a TUI reads them: under a terminal, raw, so a lone Escape arrives as typed;
   * piped, a line. Each key also reaches the line reader, which holds them until the next line: that line drops them.
   */
  private async readKeys(): Promise<string> {
    const input = process.stdin;
    if (!input.isTTY) return (await this.readRawLine()) ?? '';
    this.takeKeysRaw();
    const keys = await new Promise<string>((resolve) => input.once('data', (chunk: Buffer | string) => resolve(chunk.toString())));
    input.setRawMode(false);
    this.heldKeys = keys.replace(/[\r\n]/g, '');
    return keys;
  }

  /**
   * Fires `SessionEnd` and exits: `FAKE_HARNESS_SESSION_END_EXIT_MS` after it, as a slow machine's Claude may take, still
   * reading what is typed meanwhile.
   */
  async end(reason: string): Promise<never> {
    await this.fire('SessionEnd', { reason: this.dialect.sessionEndReason ?? reason });
    await this.sleep(Number(process.env.FAKE_HARNESS_SESSION_END_EXIT_MS ?? 0));
    process.exit(0);
  }

  /**
   * Dies mid-turn: no Stop, no SessionEnd. Full-screen, it leaves the alternate screen first and then writes the error
   * on the normal one, with no resume hint, in the real TUI's order.
   */
  crash(message: string): never {
    this.fullscreen?.leave();
    this.fullscreen?.noResumeHint();
    process.stderr.write(`${this.dialect.harness}: ${message}\n`);
    process.exit(1);
  }

  /**
   * Runs `line` if it is a command the harness runs itself, at its prompt, with no turn, and says whether it was:
   * Claude's `/effort <level>`, which sets its reasoning effort and says so. It fires no hook, unless
   * `FAKE_HARNESS_LOCAL_COMMAND_HOOK=1`, when it fires `UserPromptSubmit` with the command and still starts no turn: the
   * other way the real CLI might go, which the board must survive.
   */
  async localCommand(line: string): Promise<boolean> {
    const effort = /^\/effort (low|medium|high|xhigh|max)$/.exec(line.trim());
    if (this.dialect.harness !== 'claude' || effort === null) return false;
    if (process.env.FAKE_HARNESS_LOCAL_COMMAND_HOOK === '1') await this.fire('UserPromptSubmit', { prompt: line.trim() });
    this.dialect.effort = effort[1];
    this.print(`  ⎿ Set effort level to ${effort[1]}\n`);
    return true;
  }

  /** The next prompt the user typed: like the real TUIs, Enter at an empty prompt submits nothing. */
  async readPrompt(): Promise<string | undefined> {
    const queue = await this.takeQueue();
    if (queue !== undefined) return queue;
    for (;;) {
      const line = await this.readLine();
      this.promptTyped = line !== undefined;
      // What it put there itself goes up on Enter, or goes as the user types over it.
      const prefilled = this.prefilled;
      this.prefilled = '';
      if (line === '' && prefilled !== '') return prefilled;
      if (line === undefined || line.trim() !== '') return line;
    }
  }

  /**
   * Once the turn just ended has been busy for `joinQueuedMs`, every line typed during it or since, as one prompt joined
   * with line breaks, as Claude Code takes its queue; undefined with none typed, or with no queue to take.
   */
  private async takeQueue(): Promise<string | undefined> {
    const at = this.queueTakenAt;
    this.queueTakenAt = undefined;
    if (at === undefined) return undefined;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, at - Date.now())));
    const lines: string[] = [];
    while (await this.lineTyped(setTimeout)) {
      const line = await this.readLine();
      if (line === undefined) break;
      if (line.trim() !== '') lines.push(line);
    }
    if (lines.length === 0) return undefined;
    this.promptTyped = true;
    return lines.join('\n');
  }

  /** Whether a whole line is waiting to be read now, one typed already, its Enter too: there before `timer`, given no delay, fires. */
  private async lineTyped(timer: (fired: () => void) => unknown): Promise<boolean> {
    this.nextLine ??= this.lines.next();
    return Promise.race([this.nextLine.then(() => true), new Promise<boolean>((resolve) => timer(() => resolve(false)))]);
  }

  /**
   * The next line the user typed. Like the real TUIs, ESC CR (Alt+Enter, which the app sends for Shift+Enter) is a
   * new line within it rather than its end; and a bracketed paste of several lines (the app's composer sends one, as a
   * terminal pastes) is one prompt, its line breaks kept and its markers dropped. Ctrl-U clears what came before it on
   * its line.
   */
  async readLine(): Promise<string | undefined> {
    let line = await this.readMessage();
    if (line !== undefined && line !== '' && this.linesKept > 0) {
      this.linesKept -= 1;
      return afterClearKey(line);
    }
    // A lost Enter leaves the text at the prompt until the next one, and whatever is typed before it joins it: a Ctrl-U
    // typed meanwhile clears it.
    while (line !== undefined && line !== '' && this.entersToLose > 0) {
      this.entersToLose -= 1;
      const more = await this.readMessage();
      if (more === undefined) break;
      line = `${line}${more}`;
    }
    return line === undefined ? line : afterClearKey(line);
  }

  /** The next prompt or pastes as they ended at an Enter: a paste's own line breaks are not one. */
  private async readMessage(): Promise<string | undefined> {
    let line = await this.readTypedLine();
    if (line === undefined) return line;
    if (!line.startsWith(PASTE_START)) return this.rawInput && this.dialect.harness === 'claude' ? keptOfTypedLine(line) : line;
    let message = line;
    while (message.lastIndexOf(PASTE_START) > message.lastIndexOf(PASTE_END)) {
      line = await this.readTypedLine();
      if (line === undefined) break;
      message = `${message}\n${line}`;
    }
    if (this.dialect.harness === 'claude') return this.foldPastes(message);
    return message.replaceAll(PASTE_START, '').replaceAll(PASTE_END, '');
  }

  /**
   * `message` as Claude takes its pastes, each on its own however soon after the last, with what was typed around them
   * kept in its place: a tab made four spaces, and one too long (`PASTE_FOLD_CHARS`, `PASTE_FOLD_BREAKS`) wrapped, for its
   * transcript, and shown as a placeholder (`submit`).
   */
  private foldPastes(message: string): string {
    return message
      .split(PASTE_START)
      .map((part, index) => {
        if (index === 0) return part;
        const [pasted, ...typed] = part.split(PASTE_END);
        const paste = pasted!.replaceAll('\t', '    ');
        const after = typed.join('');
        if (paste.length <= PASTE_FOLD_CHARS && paste.split('\n').length - 1 < PASTE_FOLD_BREAKS) return `${paste}${after}`;
        const id = randomUUID().slice(0, 4);
        return `\n\n<pasted_content id="${id}">\n${paste}\n</pasted_content id="${id}">\n${after}`;
      })
      .join('');
  }

  /** A line as typed: one ended by ESC CR goes on with the next. */
  private async readTypedLine(): Promise<string | undefined> {
    let line = await this.readRawLine();
    while (line?.endsWith('\x1b')) {
      const next = await this.readRawLine();
      // Ctrl-U on a new line clears only that line, as Claude's does: the lines above stay.
      line = `${line.slice(0, -1)}\n${next === undefined ? '' : afterClearKey(next)}`;
      if (next === undefined) break;
    }
    return line;
  }

  /** The next line from stdin as it arrived; undefined once stdin closes. */
  private async readRawLine(): Promise<string | undefined> {
    this.nextLine ??= this.lines.next();
    const next = await this.untilInterrupted(this.nextLine);
    this.nextLine = undefined;
    if (next.done) return undefined;
    // A menu's keys, read raw, start the line after them: they were the menu's.
    const held = this.heldKeys;
    this.heldKeys = '';
    return held !== '' && next.value.startsWith(held) ? next.value.slice(held.length) : next.value;
  }

  private onCtrlC(): void {
    if (this.inTurn) {
      this.interrupted = true;
      this.wake?.();
      return;
    }
    const now = Date.now();
    if (now - this.lastExitPress < EXIT_PRESS_WINDOW_MS) {
      void this.end('prompt_input_exit');
      return;
    }
    this.lastExitPress = now;
    this.print('\nPress Ctrl-C again to exit\n');
  }

  /** `work`, unless the turn is interrupted first: then it throws `TurnInterrupted` and leaves `work` behind. */
  private async untilInterrupted<T>(work: Promise<T>): Promise<T> {
    if (!this.inTurn) return work;
    if (this.interrupted) throw new TurnInterrupted();
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => (this.wake = () => reject(new TurnInterrupted())))]);
    } finally {
      this.wake = undefined;
    }
  }

  /** The message the last permission denied by a hook came with, which Claude tells its model. */
  denyMessage: string | undefined;

  /** Tools the user allowed for the session (an allow carrying `updatedPermissions`), which are not asked about again. */
  private readonly allowedForSession = new Set<string>();

  /** Files the user told Codex not to ask about again, by absolute path. */
  private readonly filesAllowedForSession = new Set<string>();

  /**
   * Codex's own prompt over the edit `patch`, for each file it touches: `y` allows it, `a` allows its files for the
   * session, Enter takes the row its pointer is on (the first); any other key it knows (Escape, `n`) refuses it. Files
   * all allowed for the session already are not asked about, which it looks at only after its hooks have run.
   */
  private async askCodexEdit(patch: string): Promise<boolean> {
    const files = [...patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map(([, path = '']) => resolve(this.dialect.cwd, path));
    // `FAKE_HARNESS_PATCH_ASKS_AGAIN=1`: it asks all the same, as Codex does to try again an edit its sandbox refused.
    const allowed = files.every((file) => this.filesAllowedForSession.has(file));
    if (allowed && process.env.FAKE_HARNESS_PATCH_ASKS_AGAIN !== '1') return true;
    // Codex holds its prompt back until nothing was typed at its composer for a second.
    for (let left; (left = this.composerTypedAt + CODEX_PROMPT_IDLE_MS - Date.now()) > 0; ) await this.untilInterrupted(this.sleep(left));
    this.overComposer = true;
    try {
      return await this.codexEditPicked(files, allowed);
    } finally {
      this.overComposer = false;
    }
  }

  /** The user's pick in Codex's prompt over an edit of `files`, drawn now. A paste there is dropped whole, as Codex does. */
  private async codexEditPicked(files: string[], allowed: boolean): Promise<boolean> {
    this.takeKeysRaw();
    this.printLines(codexEditPrompt(files, allowed ? 'command failed; retry without sandbox?' : undefined));
    let read = '';
    for (;;) {
      const typed = await this.untilInterrupted(this.readKeys());
      // Nothing at all is its input closed.
      if (typed === '') return false;
      // The line reader has all of them, dropped or not.
      read += typed;
      this.heldKeys = read.replace(/[\r\n]/g, '');
      // One read can bring several keys, as one pressed before the prompt was up; an arrow's three characters are one key.
      // eslint-disable-next-line no-control-regex -- the arrow keys' escape sequences
      for (const [key] of typed.replace(/\x1b\[200~[^]*?\x1b\[201~/g, '').matchAll(/\x1b\[[\d;]*[A-Za-z~]|[^]/g)) {
        if (key === 'a') {
          for (const file of files) this.filesAllowedForSession.add(file);
          this.print('  ⎿ Allowed these files for the session\n');
        }
        if (key === 'a' || key === 'y' || key === '\r') return true;
        if (key === 'n' || key === '\x1b' || key === '\x03') return false;
      }
    }
  }

  private async askPermission(name: string, input: Record<string, unknown>, inside?: SubagentScope): Promise<boolean> {
    if (this.allowedForSession.has(name)) return true;
    if (name === 'Skill' && input.skill === COMPUTER_USE_SKILL) {
      this.print(`${COMPUTER_USE_ASK} (y/n) `);
      if (this.dialect.notificationEvents) await this.fire('Notification', { message: COMPUTER_USE_ASK, notification_type: 'agent_needs_input' });
      try {
        return /^y(es)?$/i.test((await this.readLine())?.trim() ?? '');
      } catch (error) {
        if (error instanceof TurnInterrupted) this.dialect.transcript.interruptedForToolUse?.();
        throw error;
      }
    }
    const fields: Record<string, unknown> = { ...inside, tool_name: name, tool_input: input };
    // Claude suggests the rule its "don't ask again" would add; `FAKE_HARNESS_PERMISSION_SUGGESTIONS=1` has the fake do too.
    // `none` asks as Claude does where only a person may allow the call (its own safety check): with no suggestions, and
    // its dialog drawn only once its hooks have answered.
    const personOnly = this.dialect.harness === 'claude' && process.env.FAKE_HARNESS_PERMISSION_SUGGESTIONS === 'none' && name !== PLAN_TOOL;
    if (this.dialect.permissionSuggestions && !personOnly) {
      // Its plan dialog offers auto mode from then on, as its first yes does.
      fields.permission_suggestions = name === PLAN_TOOL ? [{ type: 'setMode', mode: 'auto', destination: 'session' }] :
        process.env.FAKE_HARNESS_PERMISSION_SUGGESTIONS === '1'
          ? [{ type: 'addRules', rules: [typeof input.command === 'string' ? { toolName: name, ruleContent: input.command } : { toolName: name }], behavior: 'allow', destination: 'localSettings' }]
          : [];
    }
    // Claude asks the agent's own question in its terminal while the hook runs, and whichever answers first decides: the
    // hook's later answer is dropped, and it is left running, as Claude leaves it. Codex, and Claude for a subagent, ask
    // only once the hook has said nothing.
    const alongside = this.dialect.harness === 'claude' && inside === undefined && !personOnly;
    // Claude's plan dialog takes a hook's allow only with the call's input (`planDecision`); any other call, any allow.
    const decide = this.dialect.harness === 'claude' && name === PLAN_TOOL ? planDecision : permissionDecision;
    const lost = this.dialect.harness === 'codex' && this.permissionHooksToLose > 0;
    if (lost) this.permissionHooksToLose -= 1;
    const hook = lost ? Promise.resolve([]) : alongside ? this.fireBeside('PermissionRequest', fields) : this.fire('PermissionRequest', fields);
    if (alongside) await this.showPermissionPrompt(name, input);
    const first = alongside ? await this.hookOrLine(hook, decide) : { outputs: await hook };
    if ('outputs' in first) {
      const decision = decide(first.outputs);
      this.denyMessage = decision === 'deny' ? denyMessage(first.outputs) : undefined;
      const setMode = decision === 'allow' ? permissionUpdates(first.outputs).find((update) => update.type === 'setMode' && typeof update.mode === 'string') : undefined;
      // A `setMode` update switches its permission mode, as approving a plan does; a plain allow leaves it as it was.
      if (setMode !== undefined) {
        this.mode = setMode.mode;
        if (setMode.mode === 'acceptEdits') this.print('  ⎿ Accepting edits\n');
        if (setMode.mode === 'auto') this.print('  ⎿ Auto mode on\n');
      } else if (decision === 'allow' && permissionUpdates(first.outputs).some((update) => update.destination === 'session')) {
        this.allowedForSession.add(name);
        this.print(`  ⎿ Allowed ${name} for the session\n`);
      }
      if (decision) return decision === 'allow';
      if (this.dialect.harness === 'codex' && name === 'apply_patch' && typeof input.command === 'string') return this.askCodexEdit(input.command);
      if (!alongside) await this.showPermissionPrompt(name, input);
    }
    const answer = 'line' in first ? first.line : await this.readLine();
    if (answer === undefined) return false;
    if (name === PLAN_TOOL && this.dialect.harness === 'claude' && !this.dialect.demo) return this.planAnswer(answer);
    return this.dialect.demo ? demo.allowsInDemo(this.dialect.harness, answer) : /^y(es)?$/i.test(answer.trim());
  }

  /**
   * A line typed at Claude's plan dialog: 1 is "Yes, and use auto mode", 2 (or y) "Yes, manually approve edits", which
   * leave plan mode; anything else is "Tell Claude what to change", which keeps it planning.
   */
  private planAnswer(answer: string): boolean {
    const typed = answer.trim();
    const mode = typed === '1' ? 'auto' : typed === '2' || /^y(es)?$/i.test(typed) ? 'default' : undefined;
    if (mode === undefined) return false;
    if (this.mode === 'plan') this.mode = mode;
    return true;
  }

  /** Draws the harness's own permission prompt, and tells its hooks so (Claude's `permission_prompt`). */
  private async showPermissionPrompt(name: string, input: Record<string, unknown>): Promise<void> {
    if (this.dialect.demo) this.printLines(demo.permissionPrompt(this.dialect.harness, input, this.dialect.cwd));
    else if (name === PLAN_TOOL && this.dialect.harness === 'claude') this.print(PLAN_DIALOG);
    else this.print(`Do you want to allow ${name}? (y/n) `);
    if (this.dialect.notificationEvents) {
      await this.fire('Notification', {
        message: `${this.dialect.displayName} needs your permission to use ${name}`,
        title: 'Permission needed',
        notification_type: 'permission_prompt',
      });
    }
  }

  /**
   * The hook's answer or a line typed at the prompt, whichever comes first. A hook that says nothing leaves the prompt
   * to the line. A line not yet read when the hook answers stays for the next reader.
   */
  private async hookOrLine(hook: Promise<HookOutput[]>, decide = permissionDecision): Promise<{ outputs: HookOutput[] } | { line: string | undefined }> {
    const said = hook.then((outputs) => (decide(outputs) ? { outputs } : new Promise<never>(() => {})));
    this.nextLine ??= this.lines.next();
    const first = await this.untilInterrupted(Promise.race([said, this.nextLine.then(() => 'line' as const)]));
    return first === 'line' ? { line: await this.readLine() } : first;
  }

  /**
   * Claude's prompt box, with `FAKE_HARNESS_PROMPT_BOX` (`1`), under its spinner line with `spinner`; nothing without it,
   * or under Codex.
   */
  private drawPromptBox(): void {
    const box = process.env.FAKE_HARNESS_PROMPT_BOX ?? '';
    if (this.dialect.harness !== 'claude' || (box !== '1' && box !== 'spinner')) return;
    this.printLines(box === 'spinner' ? [SPINNER_LINE, '', ...drawPromptBox()] : drawPromptBox());
  }

  private async fire(event: string, fields: Record<string, unknown>, interruptible = true, hangUp?: AbortSignal): Promise<HookOutput[]> {
    const payload: Record<string, unknown> = {
      session_id: this.dialect.sessionId,
      transcript_path: this.dialect.transcript.path,
      cwd: this.dialect.cwd,
    };
    if (this.dialect.permissionModeEvents?.has(event) ?? true) payload.permission_mode = this.permissionMode;
    payload.hook_event_name = event;
    if (this.dialect.modelAndTurnIdFields) {
      payload.model = this.dialect.model;
      if (this.turnId && !SESSION_SCOPED.has(event)) payload.turn_id = this.turnId;
    } else if (this.turnId) payload.prompt_id = this.turnId;
    Object.assign(payload, fields);
    const field = MATCH_FIELD[event];
    const matchValue = field === undefined ? undefined : String(payload[field]);
    const running = runHooks(this.dialect.hooks, event, matchValue, payload, this.dialect.hookOptions, hangUp);
    return interruptible ? this.untilInterrupted(running) : running;
  }

  /**
   * Fires `event`'s hooks without waiting on them, as Claude runs a PermissionRequest hook beside its own prompt; `hangUp`
   * ends them, as Claude ends that hook once its prompt has closed.
   */
  private fireBeside(event: string, fields: Record<string, unknown>, hangUp?: AbortSignal): Promise<HookOutput[]> {
    return this.fire(event, fields, false, hangUp).catch(() => []);
  }

  private print(text: string): void {
    process.stdout.write(text);
  }

  private printLines(lines: string[]): void {
    this.print(`${lines.join('\n')}\n`);
  }

  private pause(): Promise<void> {
    return this.sleep(this.dialect.stepDelayMs);
  }

  /**
   * Waits `ms`, losing every line typed meanwhile, as a TUI still loading loses what is typed at it: it never reaches
   * the prompt drawn after.
   */
  private async loseLinesFor(ms: number): Promise<void> {
    const until = Date.now() + ms;
    for (let left = ms; left > 0; left = until - Date.now()) {
      this.nextLine ??= this.lines.next();
      const timedOut = this.sleep(left).then(() => undefined);
      const next = await Promise.race([this.nextLine, timedOut]);
      if (next === undefined || next.done) return;
      this.nextLine = undefined;
    }
  }

  private sleep(ms: number): Promise<void> {
    return this.untilInterrupted(ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());
  }
}
