import { watch, type FSWatcher } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isObject } from './json.ts';
import { keyedQueue } from './keyed-queue.ts';
import type { ChatEntry, Harness, ShellOutput, TranscriptChunk, WorkflowRun } from './protocol.ts';
import { readShellOutput } from './shell-output.ts';
import { createTranscriptParser, harnessName, type TranscriptParser, type TranscriptParserOptions } from './transcript-adapters.ts';
import { readWorkflowRun } from './workflow-run.ts';

/** Which of an agent's subagents a transcript is asked of. */
export interface SubagentRef {
  /** The call that started it. */
  toolUseId: string;
  /** Its own id, when known. */
  agentId?: string;
}

/**
 * Reads agents' transcripts for the chat view as they grow. Each session's file is parsed once, from where the
 * last read stopped, and its latest entries kept, so a client polling it gets only what is new.
 *
 * Everything is bounded, since a long session's transcript runs to hundreds of megabytes: a file is read a megabyte at
 * a time, and one over `TAIL_START_BYTES` from that far before its end; a session keeps its last `MAX_KEPT_ENTRIES`
 * entries, the reader `MAX_CACHED` sessions, and a read returns at most `MAX_CHUNK_ENTRIES`, the latest. What is
 * left out is still in the terminal, and the chunk says so (`earlier`).
 *
 * A session's file is watched while its read is kept: a write to it is told to `onChange` (once for writes close
 * together), so a client reads again at once instead of waiting on a timer.
 *
 * A transcript from a newer major version of its harness is read as far as its adapter can, and its chunk carries the
 * chat's `notice`; the version is told to `log` once a session, so a format break is easy to spot.
 */
export interface TranscriptReader {
  /**
   * The entries of the session's transcript at `path` from `since` on (at most the latest `MAX_CHUNK_ENTRIES`), reading
   * what was added since last time. A client passes back the `generation` it last got: from another one, it gets the
   * latest entries afresh.
   */
  read(key: string, harness: Harness, path: string | null, since: number, generation?: number): Promise<TranscriptChunk>;
  /**
   * A Claude subagent's own transcript, its latest entries: `<session>/subagents/agent-<id>.jsonl` beside the session's
   * transcript, found by its `agentId` or, failing that, by the call that started it (its `.meta.json` names it).
   * Codex's subagents talk in their parent's rollout, so there is none for Codex. `since` and `generation` are as `read`'s:
   * what was read of it is kept while it is being read, and let go once no one has for `SUBAGENT_KEEP_MS`.
   */
  readSubagent(key: string, harness: Harness, path: string | null, subagent: SubagentRef, since?: number, generation?: number): Promise<TranscriptChunk>;
  /**
   * The last lines of the shell the call `toolUseId` left running, from the file the session's transcript names for it,
   * as far back as the transcript is read. One a subagent started is in that subagent's transcript, so it is `unreadable`.
   */
  shellOutput(key: string, harness: Harness, path: string | null, toolUseId: string): Promise<ShellOutput>;
  /** What the workflow the call `toolUseId` launched is at, or was as it ended; found as a shell's output is. */
  workflow(key: string, harness: Harness, path: string | null, toolUseId: string, goesOn: boolean): Promise<WorkflowRun>;
  /** Drops what was read of the session's transcript, and stops watching it. */
  forget(key: string): void;
  /** Stops watching every transcript. */
  close(): void;
}

/** How many sessions' transcripts are kept parsed; the least recently read goes first. */
const MAX_CACHED = 8;
/** How long after its last read what was read of a subagent's transcript is kept: a client showing it reads far more often. */
export const SUBAGENT_KEEP_MS = 30_000;
/** How many of its latest entries a session keeps. */
export const MAX_KEPT_ENTRIES = 500;
/** The most entries one read returns: the latest. */
export const MAX_CHUNK_ENTRIES = 200;
/** A file bigger than this is read from this far before its end (and its first line, for Codex's session line). */
export const TAIL_START_BYTES = 8 * 1024 * 1024;
/** How much of the file one read of it takes at a time. */
const READ_CHUNK_BYTES = 1024 * 1024;
/** The longest line it waits for the end of; one longer makes the transcript unsupported. */
const MAX_LINE_BYTES = 16 * 1024 * 1024;
/** How long after a write to a watched transcript its change is told: writes within it are one change. */
const CHANGE_SETTLE_MS = 25;

const NEWLINE = 0x0a;
const AGENT_ID = /^[A-Za-z0-9_-]+$/;

interface Tail {
  path: string;
  generation: number;
  /** The file it read, to notice one written over it. */
  ino: number;
  /** How far into the file it has read, in bytes. */
  offset: number;
  /** The bytes read of a line whose end hasn't been read yet. */
  partial: Buffer;
  /** Bytes still to drop up to the next line break: the rest of a line cut by starting near the end. */
  skipping: boolean;
  parser: TranscriptParser;
  /** Why it can't be read, beyond what the adapter says. */
  problem?: string;
  /** The latest entries; the first is entry number `first`. */
  entries: ChatEntry[];
  first: number;
  /** Whether it started near the end, so entries before the first it parsed aren't known. */
  skipped: boolean;
}

const none = (): TranscriptChunk => ({ status: 'none', generation: 0, from: 0, earlier: false, entries: [] });
const unsupported = (reason: string, generation: number): TranscriptChunk => ({ status: 'unsupported', reason, generation, from: 0, earlier: false, entries: [] });

export function createTranscriptReader(onChange?: (key: string) => void, log?: (message: string) => void): TranscriptReader {
  const tails = new Map<string, Tail>();
  /** The sessions whose newer-major transcript was logged. */
  const logged = new Set<string>();
  const watchers = new Map<string, { path: string; watcher: FSWatcher }>();
  /** The changes still to be told, by session: kept apart from the watch, which a file replaced ends first. */
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  /** The subagents' transcripts being read, by session and then by the call that started each, apart from the sessions' own. */
  const subagentTails = new Map<string, { key: string; tail: Tail; letGo: ReturnType<typeof setTimeout> }>();
  const queue = keyedQueue();
  // Seeded from the clock (with room for a thousand tails a millisecond), so a window still open across a daemon
  // restart never mistakes a new tail for one from before.
  let generations = Date.now() * 1000;

  const fresh = (harness: Harness, path: string, ino: number, options?: TranscriptParserOptions): Tail => ({
    path,
    generation: ++generations,
    ino,
    offset: 0,
    partial: Buffer.alloc(0),
    skipping: false,
    parser: createTranscriptParser(harness, options),
    entries: [],
    first: 0,
    skipped: false,
  });

  /** Whether the file at `path` is still the one the tail read, and has only grown. */
  const goesOn = (tail: Tail, path: string, info: { ino: number; size: number }) => tail.path === path && tail.ino === info.ino && info.size >= tail.offset;

  const dropSubagent = (id: string) => {
    clearTimeout(subagentTails.get(id)?.letGo);
    subagentTails.delete(id);
  };

  /** Keeps what was read of a subagent's transcript until it has gone unread for a while, or too many others are read. */
  const keepSubagent = (id: string, key: string, tail: Tail) => {
    dropSubagent(id);
    subagentTails.set(id, { key, tail, letGo: setTimeout(() => dropSubagent(id), SUBAGENT_KEEP_MS).unref() });
    if (subagentTails.size > MAX_CACHED) dropSubagent(subagentTails.keys().next().value!);
  };

  const unwatch = (key: string) => {
    watchers.get(key)?.watcher.close();
    watchers.delete(key);
  };

  /** Tells the session's change once writes have settled, unless it is already to be told. */
  const changed = (key: string) => {
    if (pending.has(key)) return;
    const timer = setTimeout(() => {
      pending.delete(key);
      onChange?.(key);
    }, CHANGE_SETTLE_MS);
    timer.unref();
    pending.set(key, timer);
  };

  /** Watches the session's file, unless it is already; a file written over is watched again at its next read. */
  const watchFile = (key: string, path: string) => {
    if (onChange === undefined || watchers.get(key)?.path === path) return;
    unwatch(key);
    let watcher: FSWatcher;
    try {
      watcher = watch(path, { persistent: false });
    } catch {
      // Gone already: the next read finds out.
      return;
    }
    const watched = { path, watcher };
    watchers.set(key, watched);
    watcher.on('change', (type) => {
      // Moved or deleted: this watch follows the old file, so the next read watches the new one. The change is told
      // all the same: that read comes from it.
      if (type === 'rename' && watchers.get(key) === watched) unwatch(key);
      changed(key);
    });
    watcher.on('error', () => {
      if (watchers.get(key) === watched) unwatch(key);
    });
  };

  /** Forgets the session: what was read of it, its watch, and a change of it not told yet. */
  const drop = (key: string) => {
    tails.delete(key);
    unwatch(key);
    clearTimeout(pending.get(key));
    pending.delete(key);
  };

  /** The session's transcript, read to its end as it is now; undefined while there is none. One call at a time a session. */
  const upToDate = async (key: string, harness: Harness, path: string | null): Promise<Tail | undefined> => {
    const info = path === null ? undefined : await stat(path).catch(() => undefined);
    if (path === null || info === undefined) {
      drop(key);
      return undefined;
    }
    let tail = tails.get(key);
    if (tail === undefined || !goesOn(tail, path, info)) tail = fresh(harness, path, info.ino);
    // Most recently read last, so the first is the one to drop.
    tails.delete(key);
    tails.set(key, tail);
    if (tails.size > MAX_CACHED) drop(tails.keys().next().value!);
    watchFile(key, path);

    await readNewLines(tail, info.size);
    const version = tail.parser.newerVersion;
    if (version !== undefined && !logged.has(key)) {
      logged.add(key);
      log?.(`${key}'s transcript is from ${harnessName(harness)} ${version}, a newer major version than the chat was built for`);
    }
    return tail;
  };

  return {
    read(key, harness, path, since, generation) {
      return queue(key, async () => {
        const tail = await upToDate(key, harness, path);
        return tail === undefined ? none() : chunkOf(tail, generation === tail.generation ? since : 0);
      });
    },

    async shellOutput(key, harness, path, toolUseId) {
      const tail = await queue(key, () => upToDate(key, harness, path));
      const file = tail?.parser.shellOutputs.get(toolUseId);
      // Claude names a transcript after its session, as it does the folder its shells' output goes in.
      return tail === undefined || file === undefined ? { status: 'unreadable' } : readShellOutput(file, basename(tail.path, '.jsonl'));
    },

    async workflow(key, harness, path, toolUseId, goesOn) {
      const tail = await queue(key, () => upToDate(key, harness, path));
      const run = tail?.parser.workflows.get(toolUseId);
      return tail === undefined || run === undefined ? { status: 'unreadable' } : readWorkflowRun(tail.path, run, goesOn);
    },

    async readSubagent(key, harness, path, { toolUseId, agentId }, since = 0, generation) {
      if (harness !== 'claude' || path === null) return none();
      const id = `${key}\n${toolUseId}`;
      const folder = join(dirname(path), basename(path, '.jsonl'), 'subagents');
      const byAgent = agentId !== undefined && AGENT_ID.test(agentId) ? join(folder, `agent-${agentId}.jsonl`) : undefined;
      return queue(id, async () => {
        const kept = subagentTails.get(id)?.tail;
        // The one already found is read on, with no look through the folder.
        let file = byAgent ?? (kept !== undefined && dirname(kept.path) === folder ? kept.path : undefined);
        let info = file === undefined ? undefined : await stat(file).catch(() => undefined);
        if (info === undefined) {
          file = await subagentFileFor(folder, toolUseId);
          info = file === undefined ? undefined : await stat(file).catch(() => undefined);
        }
        if (file === undefined || info === undefined) {
          dropSubagent(id);
          return none();
        }
        const tail = kept !== undefined && goesOn(kept, file, info) ? kept : fresh('claude', file, info.ino, { subagent: true });
        keepSubagent(id, key, tail);
        await readNewLines(tail, info.size);
        return chunkOf(tail, generation === tail.generation ? since : 0);
      });
    },

    forget(key) {
      drop(key);
      for (const [id, each] of subagentTails) if (each.key === key) dropSubagent(id);
      logged.delete(key);
    },

    close() {
      for (const key of [...watchers.keys()]) unwatch(key);
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
      for (const id of [...subagentTails.keys()]) dropSubagent(id);
    },
  };
}

/** What a read returns from the tail: its entries from `since`, at most the latest `MAX_CHUNK_ENTRIES`. */
function chunkOf(tail: Tail, since: number): TranscriptChunk {
  const reason = tail.problem ?? tail.parser.unsupported;
  if (reason !== undefined) return unsupported(reason, tail.generation);
  const end = tail.first + tail.entries.length;
  const from = Math.min(end, Math.max(since, tail.first, end - MAX_CHUNK_ENTRIES));
  const notice = tail.parser.notice;
  return {
    status: 'ok',
    generation: tail.generation,
    from,
    earlier: from > 0 || tail.skipped,
    entries: tail.entries.slice(from - tail.first),
    ...(notice === undefined ? {} : { notice }),
  };
}

/** Reads the tail's file from where it stopped up to `size`, a chunk at a time, parsing each whole line. */
async function readNewLines(tail: Tail, size: number): Promise<void> {
  if (size <= tail.offset || tail.problem !== undefined || tail.parser.done) return;
  const handle = await open(tail.path, 'r');
  try {
    if (tail.offset === 0 && size > TAIL_START_BYTES) {
      // Far too much to read: its first line (Codex's session line, which says its version), then the end.
      await readLines(tail, handle, Math.min(size, MAX_LINE_BYTES), { firstLineOnly: true });
      tail.entries = [];
      tail.offset = Math.max(tail.offset, size - TAIL_START_BYTES);
      tail.partial = Buffer.alloc(0);
      tail.skipping = true;
      tail.skipped = true;
    }
    await readLines(tail, handle, size);
  } finally {
    await handle.close();
  }
}

async function readLines(tail: Tail, handle: Awaited<ReturnType<typeof open>>, size: number, { firstLineOnly = false } = {}): Promise<void> {
  const buffer = Buffer.alloc(Math.min(READ_CHUNK_BYTES, size - tail.offset));
  while (tail.offset < size && tail.problem === undefined && !tail.parser.done) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - tail.offset), tail.offset);
    if (bytesRead === 0) return;
    tail.offset += bytesRead;
    let data = Buffer.concat([tail.partial, buffer.subarray(0, bytesRead)]);
    if (tail.skipping) {
      const start = data.indexOf(NEWLINE);
      if (start < 0) {
        tail.partial = Buffer.alloc(0);
        continue;
      }
      data = data.subarray(start + 1);
      tail.skipping = false;
    }
    // Lines are split on the byte, so a character cut in two by a write still in progress waits for its other half.
    const end = firstLineOnly ? data.indexOf(NEWLINE) : data.lastIndexOf(NEWLINE);
    if (end < 0) {
      tail.partial = Buffer.from(data);
      if (tail.partial.length > MAX_LINE_BYTES) tail.problem = 'the transcript has a line over 16 MB';
      continue;
    }
    for (const line of data.subarray(0, end).toString('utf8').split('\n')) keep(tail, tail.parser.push(line));
    tail.partial = Buffer.from(data.subarray(end + 1));
    if (firstLineOnly) return;
  }
}

/** Adds entries to the tail, dropping its oldest past `MAX_KEPT_ENTRIES`. */
function keep(tail: Tail, entries: ChatEntry[]): void {
  if (entries.length === 0) return;
  tail.entries.push(...entries);
  const over = tail.entries.length - MAX_KEPT_ENTRIES;
  if (over > 0) {
    tail.entries.splice(0, over);
    tail.first += over;
  }
}

/** The subagent transcript in `folder` whose `.meta.json` names the call that started it. */
async function subagentFileFor(folder: string, toolUseId: string): Promise<string | undefined> {
  const names = await readdir(folder).catch(() => [] as string[]);
  for (const name of names.filter((entry) => entry.endsWith('.meta.json'))) {
    let meta: unknown;
    try {
      meta = JSON.parse(await readFile(join(folder, name), 'utf8'));
    } catch {
      continue;
    }
    if (isObject(meta) && meta.toolUseId === toolUseId) return join(folder, name.replace(/\.meta\.json$/, '.jsonl'));
  }
  return undefined;
}
