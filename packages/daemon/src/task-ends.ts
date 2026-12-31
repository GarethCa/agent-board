import { statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { readBytes } from './claude-files.ts';
import { claudeTaskEnds, type ClaudeTaskEnd } from './transcript-adapters.ts';

// When the background tasks of Claude agents (workflows, subagents) end (ADR-0004). No hook says so for every one: Claude
// queues a notice of it in the session's transcript, which is read for it while a task runs, and only then.

export interface TaskEndsOptions {
  /** The transcript of the agent's conversation now, or null before one is known. */
  transcriptOf(sessionId: string): string | null;
  /** Whether an agent watched still has a task whose end is to be told: once it has none, it is watched no more. */
  wanted(sessionId: string): boolean;
  /** The agent's transcript says these tasks ended. A notice may be told more than once. */
  ended(sessionId: string, ends: ClaudeTaskEnd[]): void;
  /** How often the transcript of an agent watched is read. */
  pollMs?: number;
  /** The most bytes one poll reads of a transcript. */
  readBytes?: number;
  log(message: string): void;
}

/** Where the transcript of an agent watched has been read to. */
interface Place {
  path: string;
  offset: number;
}

const POLL_MS = 1_000;
const READ_BYTES = 4 * 1024 * 1024;
/** How far before each launch is read: a short task may have ended before its launch's hook was taken. */
const LOOK_BACK_BYTES = 256 * 1024;

export function createTaskEnds(options: TaskEndsOptions) {
  const places = new Map<string, Place>();
  const chunk = options.readBytes ?? READ_BYTES;
  let timer: NodeJS.Timeout | undefined;
  let reading = false;
  let closed = false;

  const unwatch = (sessionId: string) => {
    places.delete(sessionId);
    if (places.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };

  /** Reads what the agent's transcript gained, and tells of the tasks it says ended. */
  const read = async (sessionId: string) => {
    const path = options.transcriptOf(sessionId);
    const place = places.get(sessionId);
    if (path === null || place === undefined) return;
    if (place.path === path) return void (await readFrom(sessionId, place));
    // Its conversation moved to another transcript (`/clear`), where later notices will be: once the one it left is read
    // to its end, as a notice may be the last thing there, or can't be read.
    const more = await readFrom(sessionId, place).catch(() => false);
    if (!more && places.get(sessionId) === place) places.set(sessionId, { path, offset: 0 });
  };

  /** Reads on from `place`, and says whether there is more to read there now. */
  const readFrom = async (sessionId: string, place: Place): Promise<boolean> => {
    const file = await open(place.path, 'r');
    try {
      const { size } = await file.stat();
      if (size < place.offset) place.offset = 0;
      const bytes = await readBytes(file, place.offset, Math.min(chunk, size - place.offset));
      // The launch or the agent may have gone meanwhile, or its place been taken by a later one's.
      if (closed || places.get(sessionId) !== place) return false;
      const last = bytes.lastIndexOf(0x0a);
      // A line still being written is read again once whole; one longer than a whole read is no notice.
      if (last < 0) place.offset += bytes.length === chunk ? bytes.length : 0;
      else place.offset += last + 1;
      const ends = last < 0 ? [] : bytes.toString('utf8', 0, last).split('\n').flatMap(claudeTaskEnds);
      if (ends.length > 0) options.ended(sessionId, ends);
      return bytes.length === chunk;
    } finally {
      await file.close();
    }
  };

  const poll = async () => {
    if (reading) return;
    reading = true;
    try {
      for (const sessionId of [...places.keys()]) {
        if (!options.wanted(sessionId)) {
          unwatch(sessionId);
          continue;
        }
        await read(sessionId).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') options.log(`could not read a transcript for the end of a background task: ${error.code ?? 'unknown error'}`);
        });
      }
    } finally {
      reading = false;
    }
  };

  return {
    /** The agent launched a task: its transcript is read from a little before now. */
    watch(sessionId: string) {
      const path = options.transcriptOf(sessionId) ?? '';
      const place = places.get(sessionId);
      // With another running, back again over what was read for it. One it moved from is left to be read to its end first.
      if (place === undefined || place.path === path) {
        const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
        places.set(sessionId, { path, offset: Math.min(place?.offset ?? size, Math.max(0, size - LOOK_BACK_BYTES)) });
      }
      timer ??= setInterval(() => void poll(), options.pollMs ?? POLL_MS).unref();
    },

    /** Its tasks are of no more interest. */
    unwatch,

    /** Stops looking. */
    close() {
      closed = true;
      clearInterval(timer);
    },
  };
}
