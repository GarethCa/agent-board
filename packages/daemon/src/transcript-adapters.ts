import { isObject } from './json.ts';
import type { ChatEntry, Harness, ShellEnd, WorkflowEnd } from './protocol.ts';
import { onlyPasted, readSender } from './sender-marker.ts';
import type { ShellOutputFile } from './shell-output.ts';
import { plannedPhases, workflowLaunch, WORKFLOW_TOOL } from './workflow-launch.ts';
import type { WorkflowRunFolder } from './workflow-run.ts';

/**
 * Versioned adapters from each harness's transcript to chat entries (ADR-0004). Both formats are internal to
 * their harness and change without notice, so each adapter names the major version it was built against: a transcript
 * from an older one (or one it can't tell), or a line that isn't one of its entries at all, makes the whole transcript
 * unsupported and the session window shows only the terminal. Entry types an adapter doesn't know inside a version it
 * does are skipped: real transcripts are mostly bookkeeping (attachments, queue operations, titles, token counts), and
 * new kinds come with every release. One attachment is a message: Claude writes one the user sent mid-turn as a
 * `queued_command`, where it took it. The entries the chat is made of must match, though: a Claude `user` or `assistant`
 * entry without its `version` or its `message` object means the format changed, so it is unsupported too, as is any
 * entry, anywhere in the file, from an older version.
 *
 * A newer major (a session started, or resumed, under a newer release) is read all the same, as most of a format
 * outlasts a release: the lines the adapter can't read are skipped, and the chat says some messages may be missing
 * (`notice`). Only the lines the chat is made of (`ofWindow`) and lines without their envelope count toward its window,
 * as bookkeeping read as nothing says nothing of whether the messages can be read. When more than half of the first
 * `NEWER_MAJOR_WINDOW` such lines can't be read, it is unsupported for good; until that many are counted, it is
 * unsupported while more than half so far can't be, once `NEWER_MAJOR_SETTLE` are.
 *
 * - Claude Code 2.x: `~/.claude/projects/<project>/<session-id>.jsonl`, one entry per line with a string `type` and
 *   the Claude Code `version` that wrote it. Built against 2.1.296 (`fixtures/claude/`).
 * - Codex 0.x: `$CODEX_HOME/sessions/…/rollout-…-<session-id>.jsonl`, `{timestamp, type, payload}` per line, opening
 *   with `session_meta` and its `cli_version`. Built against 0.162.0-alpha.2 (`fixtures/codex/rollouts/`).
 */
export interface TranscriptParser {
  /** The entries one line of the transcript adds: none once it is unsupported. */
  push(line: string): ChatEntry[];
  /** Why the transcript can't be read, while it can't: for good once `done`. */
  readonly unsupported: string | undefined;
  /** Whether it is unsupported for good, so there is no point reading on. */
  readonly done: boolean;
  /** The newer major version of its harness it is from, the first line of one it met, if any. */
  readonly newerVersion: string | undefined;
  /** The line the chat shows above a transcript from a newer major version: some messages may be missing. */
  readonly notice: string | undefined;
  /** Where each shell a call left running writes its output, by the call's id, as Claude's result says: not checked. */
  readonly shellOutputs: ReadonlyMap<string, ShellOutputFile>;
  /** The run each call that launched a workflow started, by the call's id. */
  readonly workflows: ReadonlyMap<string, WorkflowRunFolder>;
}

export interface TranscriptParserOptions {
  /** A Claude subagent's own transcript, whose entries are all on its sidechain. */
  subagent?: boolean;
}

/** The longest text an entry keeps: a tool's output can run to megabytes. */
const MAX_ENTRY_TEXT = 4000;

/** Each harness's transcript format: the major version its adapter was built against, and what to call them. */
const FORMATS: Record<Harness, { major: number; name: string; files: string }> = {
  claude: { major: 2, name: 'Claude Code', files: 'transcripts' },
  codex: { major: 0, name: 'Codex', files: 'rollouts' },
};

/** How many counted lines, from a newer major on, decide whether it can be read: not if more than half can't be. */
const NEWER_MAJOR_WINDOW = 50;
/** How many counted lines, from a newer major on, it reads before mostly unreadable ones make it unsupported. */
const NEWER_MAJOR_SETTLE = 5;

/** Messages Claude Code puts in the user's turn for itself or a slash command, which its TUI doesn't show as typed. */
const CLAUDE_HIDDEN_USER_TEXT = /^<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|bash-input|bash-stdout|bash-stderr|system-reminder|task-notification|user-prompt-submit-hook)>/;

/**
 * A command the user sent, as Claude Code writes it. One that gives the model a prompt (a skill, a command file) starts
 * with its message, one of the session's own (`/compact`, `/model`) with its name, and its output follows it.
 */
const CLAUDE_COMMAND = /^\s*(?:<command-message>[^<]*<\/command-message>\s*)?<command-name>\/?([^<]+)<\/command-name>\s*(?:<command-message>[^<]*<\/command-message>\s*)?(?:<command-args>([^]*)<\/command-args>)?\s*$/;
const CLAUDE_SKILL = /^\s*<command-message>/;

/** A background task's report, which Claude gives the model as a prompt of its own. */
const CLAUDE_TASK_NOTIFICATION = /^<task-notification>/;

/** How each status of a background task's report says its shell, or its workflow, ended. */
const CLAUDE_TASK_OUTCOMES = new Map<string, ShellEnd['outcome']>([
  ['completed', 'finished'],
  ['failed', 'failed'],
  ['killed', 'stopped'],
  // By a restart: it didn't outlive the session it ran in.
  ['stopped', 'stopped'],
]);

/**
 * The exit code a report's summary ends with, after the command's own name. Claude may say what it means: `(exit code 1:
 * No matches found)`.
 */
const CLAUDE_EXIT_CODE = /(?:completed \(exit code (\d+)(?:: [^"()\n]*)?\)|failed with exit code (\d+))$/;

/** Claude's interrupt, `for tool use` when the user turned down or stopped the call just before it. */
export const CLAUDE_INTERRUPTED = /^\[Request interrupted by user( for tool use)?[^\]]*\]$/;

/** How Codex's `exec` tool reports a script that failed, or a call the user stopped. */
const CODEX_FAILED = /^(?:Script failed|aborted\b)|\bexit_code=(?!0\b)-?\d+/;

const UNRECOGNISED = 'the transcript has an entry it does not recognise';

type Json = Record<string, unknown>;

/** A transcript line's adapter result: entries, or why the transcript can't be read. */
type LineResult = ChatEntry[] | { unsupported: string };

/**
 * Why a transcript from the version can't be read, which ends it, or none for the supported major or a newer one,
 * which it notes.
 */
type VersionCheck = (version: string) => string | undefined;

/** What the harness's transcripts are called: its name, as its version is shown after it. */
export function harnessName(harness: Harness): string {
  return FORMATS[harness].name;
}

export function createTranscriptParser(harness: Harness, options: TranscriptParserOptions = {}): TranscriptParser {
  const format = FORMATS[harness];
  const notSupported = (version: string) => `${format.name} ${version} ${format.files} are not supported yet`;
  /** Why it can't be read, for good. */
  let failed: string | undefined;
  /** The newer major it met, and how many of the window's lines from there it has read, and couldn't read. */
  let newer: { version: string; major: number; seen: number; unreadable: number } | undefined;
  const checkVersion: VersionCheck = (version) => {
    const major = majorOf(version);
    if (major === format.major) return undefined;
    if (major === undefined || major < format.major) return (failed = notSupported(version));
    newer ??= { version, major, seen: 0, unreadable: 0 };
    return undefined;
  };
  /** Skips a line it can't read, in a newer major; in any other, that ends it. */
  const unreadable = (reason: string, counted: boolean): ChatEntry[] => {
    if (newer === undefined) failed = reason;
    else if (counted && ++newer.unreadable * 2 > NEWER_MAJOR_WINDOW) failed = notSupported(newer.version);
    return [];
  };
  /** Counts the line toward a newer major's window, while it is open. */
  const count = (): boolean => {
    if (newer === undefined || newer.seen >= NEWER_MAJOR_WINDOW) return false;
    newer.seen++;
    return true;
  };
  /**
   * The latest time an earlier line of the conversation was written, whether or not it made an entry. The latest, as
   * Claude stamps a message queued during a turn with when it was queued, before the lines it lands among.
   */
  let previousAt: string | undefined;
  const ofConversation = harness === 'claude' ? claudeOfConversation : () => true;
  /** Whether a line it read counts toward a newer major's window: one the chat is made of, not bookkeeping. */
  const ofWindow = harness === 'claude' ? claudeOfConversation : (entry: Json) => entry.type === 'response_item';
  const shellOutputs = new Map<string, ShellOutputFile>();
  const workflows = new Map<string, WorkflowRunFolder>();
  const adapter =
    harness === 'claude' ? claudeAdapter(checkVersion, options.subagent === true, claudeTasks(shellOutputs, workflows)) : codexAdapter(checkVersion);
  return {
    shellOutputs,
    workflows,
    push(line) {
      if (failed !== undefined || line.trim() === '') return [];
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        return unreadable('the transcript has a line that is not JSON', count());
      }
      const result = isObject(entry) ? adapter(entry) : { unsupported: UNRECOGNISED };
      if (failed !== undefined) return [];
      // After the adapter, which may have met a newer major on this very line. Every unreadable line counts.
      if (!Array.isArray(result)) return unreadable(result.unsupported, count());
      if (isObject(entry) && ofWindow(entry)) count();
      const timestamp = isObject(entry) && typeof entry.timestamp === 'string' ? entry.timestamp : undefined;
      const entries = stamped(result, timestamp, previousAt);
      const later = timestamp !== undefined && (previousAt === undefined || Date.parse(timestamp) > Date.parse(previousAt));
      if (later && isObject(entry) && ofConversation(entry)) previousAt = timestamp;
      return entries;
    },
    get unsupported() {
      if (failed !== undefined) return failed;
      if (newer === undefined || newer.seen < NEWER_MAJOR_SETTLE) return undefined;
      return newer.unreadable * 2 > newer.seen ? notSupported(newer.version) : undefined;
    },
    get done() {
      return failed !== undefined;
    },
    get newerVersion() {
      return newer?.version;
    },
    get notice() {
      return newer === undefined ? undefined : `${format.name} ${newer.major}.x: some messages may be missing`;
    },
  };
}

/**
 * The entries with the time their line was written, when it has one: both harnesses put a `timestamp` on each line.
 * Thinking also gets the latest time a line before it was written, any line, as the lines that start a turn aren't
 * all entries. A user message another agent sent says who from (`readSender`), in either harness's transcript.
 */
function stamped(entries: ChatEntry[], timestamp: string | undefined, previousAt: string | undefined): ChatEntry[] {
  return entries.map((entry) => ({
    ...(entry.kind === 'user' ? { ...entry, ...readSender(entry.text) } : entry),
    ...(timestamp === undefined ? {} : { at: timestamp }),
    ...(entry.kind === 'thinking' && previousAt !== undefined ? { since: previousAt } : {}),
  }));
}

/**
 * Whether a Claude line is of the conversation, so thinking after it is timed from it: a prompt, a reply, a tool's
 * result, a turn's bookkeeping or a message queued during it. Not Claude's other attachments and records
 * (`deferred_tools_record`, queue operations, file history), which it writes within a millisecond of the thinking,
 * either side of it.
 */
function claudeOfConversation(entry: Json): boolean {
  if (entry.type === 'attachment') return isObject(entry.attachment) && entry.attachment.type === 'queued_command';
  return entry.type === 'user' || entry.type === 'assistant' || entry.type === 'system';
}

function claudeAdapter(checkVersion: VersionCheck, subagent: boolean, tasks: ClaudeTasks): (entry: Json) => LineResult {
  const read = claudeReader(checkVersion, subagent, tasks);
  /** The `uuid` of the line the latest entry came from, when that is a message. */
  let message: string | undefined;
  return (entry) => {
    const result = read(entry);
    if (!Array.isArray(result)) return result;
    const sources = result.length === 0 && message !== undefined && entry.parentUuid === message ? claudeImageSources(entry) : undefined;
    const entries = sources === undefined ? result : [sources];
    if (entries.length > 0) message = entries.at(-1)!.kind === 'user' && typeof entry.uuid === 'string' ? entry.uuid : undefined;
    return entries;
  };
}

/** Where Claude says an image it took came from; one it made smaller may have its sizes after the path. */
const CLAUDE_IMAGE_SOURCE = /^\[Image: source: (.+?)(?:, original \d+x\d+[^\]]*)?\]$/s;

/** The files a message's images came from: an `isMeta` line just after the message, with a block for each image. None when any of it is something else. */
function claudeImageSources(entry: Json): ChatEntry | undefined {
  if (entry.type !== 'user' || entry.isMeta !== true || !isObject(entry.message)) return undefined;
  const { content } = entry.message;
  const blocks = Array.isArray(content) ? content.map((block) => (isObject(block) && block.type === 'text' ? block.text : undefined)) : [content];
  const paths = blocks.map((text) => (typeof text === 'string' ? CLAUDE_IMAGE_SOURCE.exec(text.trim())?.[1] : undefined));
  return paths.length > 0 && paths.every((path) => path !== undefined) ? { kind: 'image-sources', paths } : undefined;
}

function claudeReader(checkVersion: VersionCheck, subagent: boolean, tasks: ClaudeTasks): (entry: Json) => LineResult {
  return (entry) => {
    if (typeof entry.type !== 'string') return { unsupported: UNRECOGNISED };
    const refused = typeof entry.version === 'string' ? checkVersion(entry.version) : undefined;
    if (refused !== undefined) return { unsupported: refused };
    if (entry.type === 'attachment') return entry.isSidechain === true && !subagent ? [] : claudeQueued(entry.attachment, tasks);
    if (entry.type === 'system') return entry.isSidechain === true && !subagent ? [] : claudeSystem(entry);
    if (entry.type !== 'user' && entry.type !== 'assistant') return [];
    if (typeof entry.version !== 'string') return { unsupported: 'a message entry has no Claude Code version' };
    if (!isObject(entry.message)) return { unsupported: 'a message entry has no message object' };
    if (entry.isSidechain === true && !subagent) return [];
    const { content } = entry.message;
    if (entry.type === 'assistant') return claudeAssistant(content, tasks);
    return entry.isMeta === true || entry.isCompactSummary === true ? [] : claudeUser(entry, content, tasks);
  };
}

/** Where Claude compacted the conversation (its summary, the next `user` entry, is left out), and how long a turn took. */
function claudeSystem(entry: Json): ChatEntry[] {
  if (entry.subtype === 'compact_boundary') return [{ kind: 'compacted' }];
  if (entry.subtype === 'turn_duration' && typeof entry.durationMs === 'number' && entry.durationMs >= 0) return [{ kind: 'turn-ended', ms: entry.durationMs }];
  return [];
}

/** What the conversation's calls left running, shells and workflows, by Claude's id for each, and which a report has told the end of. */
interface ClaudeTasks {
  /** The agent called a tool: a workflow's script says the phases it plans. */
  called(toolUseId: string, name: string, input: unknown): void;
  /** A call's result says it left a shell running, and `outputPath`, when it says so, where that writes its output. */
  leftShell(taskId: string, toolUseId: string, outputPath: string | undefined): void;
  /** A call's result says it launched a workflow. */
  launched(taskId: string, toolUseId: string, runId: string): void;
  /** The entries of a background task's report: one for each shell or workflow it says ended, else one that says nothing of any. */
  reported(text: string): ChatEntry[];
}

/**
 * Claude reports on subagents and monitors with the same tag, so a report says how a shell or a workflow ended only when
 * its call left one running. After a restart one report can list several, by their tasks alone. The same report can come
 * twice (queued, then taken): the first for a call says it.
 */
function claudeTasks(outputs: Map<string, ShellOutputFile>, workflows: Map<string, WorkflowRunFolder>): ClaudeTasks {
  const calls = new Map<string, string>();
  const ended = new Set<string>();
  const planned = new Map<string, string[]>();
  return {
    called(toolUseId, name, input) {
      if (name === WORKFLOW_TOOL) planned.set(toolUseId, plannedPhases(input));
    },
    leftShell(taskId, toolUseId, outputPath) {
      calls.set(taskId, toolUseId);
      if (outputPath !== undefined) outputs.set(toolUseId, { taskId, path: outputPath });
    },
    launched(taskId, toolUseId, runId) {
      calls.set(taskId, toolUseId);
      workflows.set(toolUseId, { runId, planned: planned.get(toolUseId) ?? [] });
    },
    reported(text) {
      const report = claudeTaskReport(text);
      const outcome = CLAUDE_TASK_OUTCOMES.get(report.status ?? '');
      const entries = report.taskIds.flatMap((taskId): ChatEntry[] => {
        const toolUseId = calls.get(taskId);
        if (toolUseId === undefined || ended.has(toolUseId) || report.status === undefined) return [];
        const isWorkflow = workflows.has(toolUseId);
        // A workflow's outcome in words not known here is still its end; a shell's says nothing.
        if (outcome === undefined && !isWorkflow) return [];
        ended.add(toolUseId);
        if (isWorkflow) return [{ kind: 'notified', workflow: { toolUseId, outcome: outcome ?? 'ended', ...claudeWorkflowUsage(text) } }];
        const [, completed, failed] = CLAUDE_EXIT_CODE.exec(report.summary) ?? [];
        const exitCode = completed ?? failed;
        return [{ kind: 'notified', shell: { toolUseId, outcome: outcome!, ...(exitCode === undefined ? {} : { exitCode: Number(exitCode) }) } }];
      });
      return entries.length === 0 ? [{ kind: 'notified' }] : entries;
    },
  };
}

/** What a background task's report says before any task's own words. */
interface ClaudeTaskReport {
  taskIds: string[];
  status: string | undefined;
  summary: string;
}

function claudeTaskReport(text: string): ClaudeTaskReport {
  // What comes after the summary is a task's own words (a subagent's result, a monitor's event), tags and all.
  const at = text.indexOf('<summary>');
  const head = at < 0 ? text : text.slice(0, at);
  return {
    taskIds: [...head.matchAll(/<task-id>([^<]*)<\/task-id>/g)].map((match) => match[1]!),
    status: /<status>([^<]*)<\/status>/.exec(head)?.[1],
    summary: at < 0 ? '' : text.slice(at + '<summary>'.length).split('</summary>', 1)[0]!.trim(),
  };
}

/** What a workflow's report counts, from the block that closes it: one before that is its agents' own words. */
function claudeWorkflowUsage(text: string): Pick<WorkflowEnd, 'agents' | 'failed' | 'tokens' | 'ms'> {
  const block = /^<usage>([^]*)<\/usage>\s*<\/task-notification>\s*$/.exec(text.slice(Math.max(0, text.lastIndexOf('<usage>'))))?.[1] ?? '';
  const count = (tag: string) => new RegExp(`<${tag}>(\\d{1,15})</${tag}>`).exec(block)?.[1];
  const counts = { agents: count('agent_count'), failed: count('agents_error'), tokens: count('subagent_tokens'), ms: count('duration_ms') };
  return Object.fromEntries(Object.entries(counts).flatMap(([key, value]) => (value === undefined ? [] : [[key, Number(value)]])));
}

/** A background task a Claude transcript says ended. */
export interface ClaudeTaskEnd {
  /** Claude's id for it: a subagent's is its `agent_id`. */
  taskId: string;
  /** Undefined when Claude says it in a word not known here. */
  outcome: ShellEnd['outcome'] | undefined;
  /** A subagent whose turn is over, but which waits for work it left in the background: Claude calls that `completed` too. */
  waitsOnOwnWork: boolean;
  /** Whether Claude queued the report here, as the task ended, and not gave one queued earlier to the model. */
  queued: boolean;
  /** When the line was written, if it says. */
  at?: string;
}

/** How the summary of a subagent's report ends (after its task's own words, in quotes) when it isn't finished yet. */
const CLAUDE_WAITS_ON_OWN_WORK = /is waiting on its own background work[^"]*$/;

/**
 * The background tasks a line of a Claude transcript says ended: a report with a status, where Claude queues it, as each
 * task ends, or gives it to the model.
 */
export function claudeTaskEnds(line: string): ClaudeTaskEnd[] {
  if (!line.includes('<task-notification>')) return [];
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return [];
  }
  const text = isObject(entry) && entry.isSidechain !== true ? claudeReportText(entry) : undefined;
  if (typeof text !== 'string' || !CLAUDE_TASK_NOTIFICATION.test(text)) return [];
  const { taskIds, status, summary } = claudeTaskReport(text);
  if (status === undefined) return [];
  const { type, timestamp } = entry as Json;
  return taskIds.map((taskId) => ({
    taskId,
    outcome: CLAUDE_TASK_OUTCOMES.get(status),
    waitsOnOwnWork: CLAUDE_WAITS_ON_OWN_WORK.test(summary),
    queued: type === 'queue-operation',
    ...(typeof timestamp === 'string' && { at: timestamp }),
  }));
}

/** The text of an entry that can be a background task's report. */
function claudeReportText(entry: Json): unknown {
  if (entry.type === 'queue-operation') return entry.operation === 'enqueue' ? entry.content : undefined;
  if (entry.type === 'user') return isObject(entry.message) ? entry.message.content : undefined;
  if (entry.type !== 'attachment' || !isObject(entry.attachment)) return undefined;
  return entry.attachment.type === 'queued_command' && entry.attachment.commandMode === 'task-notification' ? queuedText(entry.attachment.prompt) : undefined;
}

/** Where a call's result says the shell it left running writes its output: in a field, or before 2.1.334 only in its text. */
function claudeOutputPath(result: Json, text: string, taskId: string): string | undefined {
  if (typeof result.backgroundOutputPath === 'string') return result.backgroundOutputPath;
  const [, after] = text.split('Output is being written to: ', 2);
  // A sentence follows it, and a folder's name can have a space or a full stop: it ends with the task's own file.
  const file = `/${taskId}.output`;
  const end = after?.indexOf(file) ?? -1;
  return end < 0 ? undefined : after!.slice(0, end + file.length);
}

function claudeUser(entry: Json, content: unknown, tasks: ClaudeTasks): ChatEntry[] {
  if (typeof content === 'string') return userText(content, tasks);
  if (!Array.isArray(content)) return [];
  return content.flatMap((block): ChatEntry[] => {
    if (!isObject(block)) return [];
    if (block.type === 'text' && typeof block.text === 'string') return userText(block.text, tasks);
    if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') return [];
    const result = isObject(entry.toolUseResult) ? entry.toolUseResult : {};
    const { agentId, backgroundTaskId: taskId } = result;
    const text = blockText(block.content);
    const workflow = workflowLaunch(result);
    if (workflow !== undefined) tasks.launched(workflow.taskId, block.tool_use_id, workflow.runId);
    if (typeof taskId === 'string') tasks.leftShell(taskId, block.tool_use_id, claudeOutputPath(result, text, taskId));
    return [
      {
        kind: 'tool-result',
        id: block.tool_use_id,
        output: clip(text),
        isError: block.is_error === true,
        ...(typeof agentId === 'string' ? { agentId } : {}),
        ...(typeof taskId === 'string' ? { background: { taskId } } : {}),
        ...(workflow === undefined ? {} : { workflow: { taskId: workflow.taskId, name: workflow.name } }),
      },
    ];
  });
}

/**
 * A message that came in while a turn ran, where Claude took it, at a step of that turn: Claude writes it as a
 * `queued_command` attachment, not a `user` entry. One the user sent is a `prompt` (the mode may be left out); a
 * subagent's report (`isMeta`) is Claude's bookkeeping, as a `user` entry marked so is, and a background task's
 * notification (`task-notification`) is `notified`, as its text is. Any other attachment is bookkeeping.
 */
function claudeQueued(attachment: unknown, tasks: ClaudeTasks): ChatEntry[] {
  if (!isObject(attachment) || attachment.type !== 'queued_command' || attachment.isMeta === true) return [];
  const text = queuedText(attachment.prompt);
  if (text === undefined) return [];
  if (attachment.commandMode === 'task-notification') return tasks.reported(text);
  return (attachment.commandMode ?? 'prompt') === 'prompt' ? userText(text, tasks) : [];
}

/**
 * What a `queued_command` says. Claude writes it as text, or as a list of blocks: for a message with an image, and now
 * and then for one without.
 */
function queuedText(prompt: unknown): string | undefined {
  if (typeof prompt === 'string') return prompt;
  if (!Array.isArray(prompt)) return undefined;
  const texts = prompt.flatMap((block) => (isObject(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : []));
  return texts.length === 0 ? undefined : texts.join('\n');
}

/**
 * Claude's own lines are told by what it wrote, so a block pasted by hand that starts with one of its tags stays a message.
 * A message that is nothing but one block of pasted text, as Claude wraps a long one, is that text: blocks with the user's
 * words beside them are the chat's to fold.
 */
function userText(text: string, tasks: ClaudeTasks): ChatEntry[] {
  const interrupted = CLAUDE_INTERRUPTED.exec(text.trim());
  if (interrupted) return [{ kind: 'notice', text: 'Interrupted', ...(interrupted[1] === undefined ? {} : { forToolUse: true as const }) }];
  if (CLAUDE_TASK_NOTIFICATION.test(text.trimStart())) return tasks.reported(text);
  const command = CLAUDE_SKILL.test(text) ? commandTyped(text) : undefined;
  if (command !== undefined) return [{ kind: 'user', ...command }];
  if (CLAUDE_HIDDEN_USER_TEXT.test(text.trimStart()) || text.trim() === '') return [];
  return [{ kind: 'user', text: onlyPasted(text) ?? text }];
}

/** A command as the user typed it, from the tags Claude Code wrote it in, and how long its name is, `/` included. */
function commandTyped(text: string): { text: string; skill: number } | undefined {
  const [, name, args = ''] = CLAUDE_COMMAND.exec(text) ?? [];
  if (name === undefined || name.trim() === '') return undefined;
  const typed = `/${name.trim()}`;
  return { text: args.trim() === '' ? typed : `${typed} ${args.trim()}`, skill: typed.length };
}

function claudeAssistant(content: unknown, tasks: ClaudeTasks): ChatEntry[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((block): ChatEntry[] => {
    if (!isObject(block)) return [];
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') return [{ kind: 'assistant', text: block.text }];
    if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
      tasks.called(block.id, block.name, block.input);
      return [{ kind: 'tool-call', id: block.id, name: block.name, input: clipInput(block.input) }];
    }
    // Claude writes most thinking with its text left out (and redacted thinking with none at all).
    if (block.type === 'thinking') return [{ kind: 'thinking', text: typeof block.thinking === 'string' ? clip(block.thinking.trim()) : '' }];
    if (block.type === 'redacted_thinking') return [{ kind: 'thinking', text: '' }];
    // The server's own tools aren't in the TUI's transcript either.
    return [];
  });
}

function codexAdapter(checkVersion: VersionCheck): (entry: Json) => LineResult {
  let started = false;
  return (entry) => {
    if (typeof entry.type !== 'string' || !isObject(entry.payload)) return { unsupported: UNRECOGNISED };
    const payload = entry.payload;
    if (!started) {
      if (entry.type !== 'session_meta') return { unsupported: 'the rollout does not start with its session line' };
      const version = typeof payload.cli_version === 'string' ? payload.cli_version : 'unknown';
      const refused = checkVersion(version);
      if (refused !== undefined) return { unsupported: refused };
      started = true;
      return [];
    }
    // `response_item`s are the record; `event_msg`s mostly repeat them for the TUI.
    if (entry.type === 'event_msg') return payload.type === 'turn_aborted' ? [{ kind: 'notice', text: 'Interrupted' }] : [];
    if (entry.type === 'compacted') return [{ kind: 'compacted' }];
    if (entry.type !== 'response_item') return [];
    switch (payload.type) {
      case 'message':
        return codexMessage(payload);
      // Its summary, when Codex wrote one; the reasoning itself is encrypted.
      case 'reasoning':
        return [{ kind: 'thinking', text: clip(blockText(payload.summary).trim()) }];
      case 'function_call':
      case 'custom_tool_call': {
        if (typeof payload.call_id !== 'string' || typeof payload.name !== 'string') return [];
        const input = payload.type === 'function_call' ? parseArguments(payload.arguments) : payload.input;
        return [{ kind: 'tool-call', id: payload.call_id, name: payload.name, input: clipInput(input) }];
      }
      case 'function_call_output':
      case 'custom_tool_call_output': {
        if (typeof payload.call_id !== 'string') return [];
        const output = blockText(payload.output);
        return [{ kind: 'tool-result', id: payload.call_id, output: clip(output), isError: codexFailed(output) }];
      }
      case 'agent_message':
        return [
          {
            kind: 'subagent-message',
            from: typeof payload.author === 'string' ? payload.author : '',
            to: typeof payload.recipient === 'string' ? payload.recipient : '',
            text: clip(agentMessagePayload(blockText(payload.content))),
          },
        ];
      default:
        return [];
    }
  };
}

function codexMessage(payload: Json): ChatEntry[] {
  const text = blockText(payload.content);
  if (text.trim() === '') return [];
  if (payload.role === 'assistant') return [{ kind: 'assistant', text }];
  if (payload.role !== 'user') return [];
  // Codex tags what it put in the user's turn itself (its environment context); a rollout without tags shows them all.
  const metadata = payload.internal_chat_message_metadata_passthrough;
  const kinds = isObject(metadata) && Array.isArray(metadata.content_item_kinds) ? metadata.content_item_kinds : undefined;
  if (kinds ? !kinds.includes('user.text') : text.startsWith('<environment_context>')) return [];
  return [{ kind: 'user', text }];
}

/**
 * The prompts one line of a transcript records the harness taking, each whole as it went in: a Claude `user` entry's
 * text (a command's as it was typed), or a `queued_command` it took at a step of a turn under way; a Codex user
 * `message`. A plugin's skill is there twice, with its plugin's name and without, as it may be typed either way and the
 * transcript has only the first. Read with no version check, as from the middle of a transcript: what isn't one of them,
 * or isn't JSON at all, is none.
 */
export function promptsIn(harness: Harness, line: string): string[] {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return [];
  }
  if (!isObject(entry)) return [];
  if (harness === 'codex') {
    const payload = entry.payload;
    return entry.type === 'response_item' && isObject(payload) && payload.type === 'message' && payload.role === 'user' ? [blockText(payload.content)] : [];
  }
  if (entry.type === 'attachment') {
    const attachment = entry.attachment;
    const text = isObject(attachment) && attachment.type === 'queued_command' ? queuedText(attachment.prompt) : undefined;
    return text === undefined ? [] : [text];
  }
  // Claude writes its summary of a compacted conversation as the user's: no one sent it.
  if (entry.type !== 'user' || entry.isCompactSummary === true || !isObject(entry.message)) return [];
  const content = entry.message.content;
  const typed = (text: string): string[] => {
    const command = commandTyped(text);
    if (command === undefined) return [text];
    const plugin = command.text.slice(0, command.skill).lastIndexOf(':');
    return plugin < 0 ? [command.text] : [command.text, `/${command.text.slice(plugin + 1)}`];
  };
  if (typeof content === 'string') return typed(content);
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => (isObject(block) && block.type === 'text' && typeof block.text === 'string' ? typed(block.text) : []));
}

/**
 * Whether a Codex call's output says it failed: its `exec` script failed, or the user stopped it, or its command's
 * `exit_code` (in the script's text, or the metadata of an older `shell` call's JSON) wasn't 0.
 */
function codexFailed(output: string): boolean {
  if (CODEX_FAILED.test(output)) return true;
  const parsed = parseArguments(output);
  const exitCode = isObject(parsed) && isObject(parsed.metadata) ? parsed.metadata.exit_code : undefined;
  return typeof exitCode === 'number' && exitCode !== 0;
}

/** What an inter-agent message carries, after its `Payload:` header. */
function agentMessagePayload(text: string): string {
  const at = text.indexOf('Payload:\n');
  return (at < 0 ? text : text.slice(at + 'Payload:\n'.length)).trim();
}

function parseArguments(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/** The text of a string, or of a list of text blocks (`text`, `input_text`, `output_text`), joined by line breaks. */
function blockText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((block) => {
      if (!isObject(block)) return [];
      if (typeof block.text === 'string') return [block.text];
      return block.type === 'image' ? ['[image]'] : [];
    })
    .join('\n');
}

function clip(text: string): string {
  return text.length > MAX_ENTRY_TEXT ? `${text.slice(0, MAX_ENTRY_TEXT)}…` : text;
}

/**
 * A call's input, small enough to keep: every long string in it clipped (e.g. the whole file a Write call writes), and
 * one with many of them shown as clipped JSON text instead.
 */
function clipInput(value: unknown): unknown {
  const clipped = clipStrings(value);
  const text = JSON.stringify(clipped) ?? '';
  return text.length > 2 * MAX_ENTRY_TEXT ? clip(JSON.stringify(clipped, null, 2)) : clipped;
}

/** The value with every long string in it clipped. */
function clipStrings(value: unknown): unknown {
  if (typeof value === 'string') return clip(value);
  if (Array.isArray(value)) return value.map(clipStrings);
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, clipStrings(inner)]));
  return value;
}

function majorOf(version: string): number | undefined {
  const match = /^(\d+)\./.exec(version);
  return match ? Number(match[1]) : undefined;
}
