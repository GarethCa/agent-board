import type { Stats } from 'node:fs';
import { realpath, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { readBytes, withClaudeFile } from './claude-files.ts';
import { isObject } from './json.ts';
import type { WorkflowAgent, WorkflowPhase, WorkflowRun } from './protocol.ts';
import { CLAUDE_ID, MAX_PHASES, plainLine } from './workflow-launch.ts';

// What a workflow is at, from the folder Claude Code keeps for its run, for `agent.workflow` alone (ADR-0004). Claude
// documents none of it and its agents can write there, so all of it is untrusted: every file, count and string is
// bounded, and nothing here logs what a file holds, or its path.

/** A run a call launched, as the agent's transcript has it: its id is checked, and its phases are what its script plans. */
export interface WorkflowRunFolder {
  runId: string;
  planned: string[];
}

/** The biggest journal read: whole or not at all, as half of one would show agents that are done as running. */
const MAX_JOURNAL_BYTES = 8 * 1024 * 1024;
/** The most journals kept as they were last read, each to be read again only once it has changed. */
const MAX_KEPT = 4;
/** The most agents listed, and the most running ones whose own record is read: the latest of each. */
const MAX_AGENTS = 500;
const MAX_RECORDS_READ = 32;
/** How much is read of an agent's record: its first line, and its latest ones. */
const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 128 * 1024;
/** The most arguments kept of a tool call, and how long each may be. */
const MAX_FIELDS = 8;
const MAX_FIELD_CHARACTERS = 500;

/** An agent of the run as the journal has it. */
interface JournalAgent {
  id: string;
  label: string;
  phase: string;
  done: boolean;
}

/** A journal as it was last read, and the file it was then. */
interface KeptJournal {
  file: Pick<Stats, 'ino' | 'size' | 'mtimeMs'>;
  agents: readonly JournalAgent[];
}

/** The journals read, by path, the one asked for last at the end. */
const kept = new Map<string, KeptJournal>();
/** The runs being read now, by transcript and run id. */
const underWay = new Map<string, Promise<WorkflowRun>>();

/**
 * What the run of the session whose transcript is at `transcriptPath` is at, or came to when it no longer goes on: its
 * folder doesn't say which. Calls that come together share one read.
 */
export function readWorkflowRun(transcriptPath: string, run: WorkflowRunFolder, goesOn: boolean): Promise<WorkflowRun> {
  const key = `${transcriptPath}\n${run.runId}\n${goesOn}`;
  const reading = underWay.get(key) ?? readRun(transcriptPath, run, goesOn).finally(() => underWay.delete(key));
  underWay.set(key, reading);
  return reading;
}

async function readRun(transcriptPath: string, { runId, planned }: WorkflowRunFolder, goesOn: boolean): Promise<WorkflowRun> {
  const sessionId = basename(transcriptPath, '.jsonl');
  if (!CLAUDE_ID.test(sessionId) || !CLAUDE_ID.test(runId)) return { status: 'unreadable' };
  try {
    const folder = join(await realpath(dirname(transcriptPath)), sessionId, 'subagents', 'workflows', runId);
    // No link on the way to it from the session's own folder.
    if ((await realpath(folder)) !== folder) return { status: 'unreadable' };
    const journal = join(folder, 'journal.jsonl');
    const agents = await withClaudeFile(journal, (file, stat) => journalAgents(journal, file, stat));
    if (agents === undefined) return { status: 'unreadable' };
    const unfinished = agents.filter((agent) => !agent.done).slice(-MAX_AGENTS);
    const running = goesOn ? unfinished : [];
    const records = new Map(await Promise.all(running.slice(-MAX_RECORDS_READ).map(async ({ id }) => [id, await agentRecord(join(folder, `agent-${id}.jsonl`))] as const)));
    return {
      status: 'ok',
      phases: phasesOf(planned, agents, goesOn),
      agents: listed(agents, unfinished).map(({ id, label, done }) => ({ label, done, ...(records.get(id) ?? NO_RECORD) })),
    };
  } catch {
    return { status: 'unreadable' };
  }
}

/** The agents to list, as they started: the ones not done, then the latest of those that are as far as there is room. */
function listed(agents: readonly JournalAgent[], unfinished: readonly JournalAgent[]): readonly JournalAgent[] {
  if (agents.length <= MAX_AGENTS) return agents;
  const room = MAX_AGENTS - unfinished.length;
  const shown = new Set([...unfinished, ...(room > 0 ? agents.filter((agent) => agent.done).slice(-room) : [])]);
  return agents.filter((agent) => shown.has(agent));
}

/** The agents of the open journal at `path`, from what was last read of it if it hasn't changed; undefined for one too big. */
async function journalAgents(path: string, file: FileHandle, { ino, size, mtimeMs }: Stats): Promise<readonly JournalAgent[] | undefined> {
  if (size > MAX_JOURNAL_BYTES) return undefined;
  const last = kept.get(path);
  kept.delete(path);
  const same = last !== undefined && last.file.ino === ino && last.file.size === size && last.file.mtimeMs === mtimeMs;
  const agents = same ? last.agents : agentsIn((await readBytes(file, 0, size)).toString('utf8'));
  kept.set(path, { file: { ino, size, mtimeMs }, agents });
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
  return agents;
}

/** Every agent of a journal, as they started, each once: its size is the bound on how many. */
function agentsIn(journal: string): JournalAgent[] {
  const agents = new Map<string, JournalAgent>();
  for (const line of journal.split('\n')) {
    const entry = parsed(line);
    if (entry === undefined || typeof entry.agentId !== 'string' || !CLAUDE_ID.test(entry.agentId)) continue;
    const { agentId: id, type } = entry;
    if (type === 'started' && !agents.has(id)) {
      const label = typeof entry.label === 'string' ? plainLine(entry.label) : '';
      agents.set(id, { id, label: label || 'Agent', phase: typeof entry.phase === 'string' ? plainLine(entry.phase) : '', done: false });
    } else if (type === 'result') {
      const agent = agents.get(id);
      if (agent !== undefined) agent.done = true;
    }
  }
  return [...agents.values()];
}

/** The phases its script plans, then any other an agent started in. */
function phasesOf(planned: readonly string[], agents: readonly JournalAgent[], goesOn: boolean): WorkflowPhase[] {
  const phases = new Map<string, WorkflowPhase>(planned.map((title) => [title, { title, running: 0, done: 0, unfinished: 0 }]));
  for (const { phase: title, done } of agents) {
    if (title === '' || (!phases.has(title) && phases.size >= MAX_PHASES)) continue;
    const phase = phases.get(title) ?? { title, running: 0, done: 0, unfinished: 0 };
    phase[done ? 'done' : goesOn ? 'running' : 'unfinished']++;
    phases.set(title, phase);
  }
  return [...phases.values()];
}

type AgentRecord = Pick<WorkflowAgent, 'startedAt' | 'call'>;
const NO_RECORD: AgentRecord = { startedAt: null, call: null };

/** When an agent started and its latest tool call, from its own conversation: what of it can be read. */
async function agentRecord(path: string): Promise<AgentRecord> {
  try {
    const record = await withClaudeFile(path, async (file, { size }) => {
      const head = (await readBytes(file, 0, Math.min(size, HEAD_BYTES))).toString('utf8');
      const start = Math.max(0, size - TAIL_BYTES);
      const tail = start === 0 && size <= HEAD_BYTES ? head : (await readBytes(file, start, size - start)).toString('utf8');
      const lines = tail.split('\n');
      return { startedAt: startOf(head), call: latestCall(start === 0 ? lines : lines.slice(1)) };
    });
    return record ?? NO_RECORD;
  } catch {
    // Not written yet, or not one to open.
    return NO_RECORD;
  }
}

function startOf(head: string): string | null {
  const timestamp = parsed(head.split('\n', 1)[0]!)?.timestamp;
  const at = typeof timestamp === 'string' ? Date.parse(timestamp) : Number.NaN;
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

function latestCall(lines: readonly string[]): WorkflowAgent['call'] {
  for (const line of lines.toReversed()) {
    if (!line.includes('"tool_use"')) continue;
    const message = parsed(line)?.message;
    const content = isObject(message) && Array.isArray(message.content) ? message.content : [];
    const call: unknown = content.findLast((block) => isObject(block) && block.type === 'tool_use' && typeof block.name === 'string');
    if (isObject(call)) return { name: plainLine(call.name as string), input: shortInput(call.input) };
  }
  return null;
}

/** The first text arguments of a call, each one short line: enough for the line the chat shows of it. */
function shortInput(input: unknown): Record<string, string> {
  if (!isObject(input)) return {};
  const texts = Object.entries(input).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  return Object.fromEntries(texts.slice(0, MAX_FIELDS).map(([name, text]) => [plainLine(name), plainLine(text, MAX_FIELD_CHARACTERS)]));
}

function parsed(line: string): Record<string, unknown> | undefined {
  if (line === '') return undefined;
  try {
    const value: unknown = JSON.parse(line);
    return isObject(value) ? value : undefined;
  } catch {
    // Still being written, or not one of Claude's.
    return undefined;
  }
}
