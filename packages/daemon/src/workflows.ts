import { statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { stoppedTaskIds } from './background-commands.ts';
import { readBytes } from './claude-files.ts';
import type { AgentWorkflow } from './protocol.ts';
import { claudeEndedTasks } from './transcript-adapters.ts';
import { workflowLaunch, WORKFLOW_TOOL } from './workflow-launch.ts';

// The workflows Claude agents run in the background (ADR-0004). A hook says each one's launch, but none its end: Claude
// queues a notice of that in the session's transcript, which is read for it while one runs, and only then.

export interface WorkflowsOptions {
  /** The transcript of the agent's conversation now, or null before one is known. */
  transcriptOf(sessionId: string): string | null;
  /** One of the agent's workflows ended by itself, or was stopped. Told once whatever the hook under way does is saved. */
  changed(sessionId: string): void;
  /** How often the transcript of an agent with one running is read. */
  pollMs?: number;
  /** The most bytes one poll reads of a transcript. */
  readBytes?: number;
  log(message: string): void;
}

interface Running extends AgentWorkflow {
  taskId: string;
}

/** Where the transcript of an agent with a workflow running has been read to. */
interface Place {
  path: string;
  offset: number;
}

const POLL_MS = 1_000;
const READ_BYTES = 4 * 1024 * 1024;
/** How far before each launch is read: a short workflow may have ended before its launch's hook was taken. */
const LOOK_BACK_BYTES = 256 * 1024;

export type Workflows = ReturnType<typeof createWorkflows>;

export function createWorkflows(options: WorkflowsOptions) {
  const running = new Map<string, Running[]>();
  const places = new Map<string, Place>();
  const chunk = options.readBytes ?? READ_BYTES;
  let timer: NodeJS.Timeout | undefined;
  let reading = false;
  let closed = false;

  const end = (sessionId: string, taskIds: readonly string[]) => {
    const mine = running.get(sessionId) ?? [];
    const left = mine.filter((each) => !taskIds.includes(each.taskId));
    if (left.length === mine.length) return;
    if (left.length > 0) running.set(sessionId, left);
    else forget(sessionId);
    queueMicrotask(() => {
      if (!closed) options.changed(sessionId);
    });
  };

  const forget = (sessionId: string) => {
    running.delete(sessionId);
    places.delete(sessionId);
    if (running.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  /** Reads what the agent's transcript gained, and ends the workflows it says ended. */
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
      if (last >= 0) end(sessionId, bytes.toString('utf8', 0, last).split('\n').flatMap(claudeEndedTasks));
      return bytes.length === chunk;
    } finally {
      await file.close();
    }
  };

  const poll = async () => {
    if (reading) return;
    reading = true;
    try {
      for (const sessionId of [...running.keys()]) {
        await read(sessionId).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') options.log(`could not read a transcript for the end of a workflow: ${error.code ?? 'unknown error'}`);
        });
      }
    } finally {
      reading = false;
    }
  };

  return {
    /** The workflows the agent runs in the background, oldest first. */
    of: (sessionId: string): AgentWorkflow[] => (running.get(sessionId) ?? []).map(({ toolUseId, name, startedAt }) => ({ toolUseId, name, startedAt })),

    /** Notes a workflow the hook says the agent launched or stopped, before the hook moves the agent on. */
    onHook(sessionId: string, payload: Record<string, unknown>) {
      // A subagent's own is told of in the subagent's transcript, not here.
      if (payload.hook_event_name !== 'PostToolUse' || payload.agent_id !== undefined) return;
      end(sessionId, stoppedTaskIds(payload));
      const launch = payload.tool_name === WORKFLOW_TOOL ? workflowLaunch(payload.tool_response) : undefined;
      const mine = running.get(sessionId) ?? [];
      if (launch === undefined || mine.some((each) => each.taskId === launch.taskId)) return;
      const toolUseId = typeof payload.tool_use_id === 'string' ? payload.tool_use_id : null;
      running.set(sessionId, [...mine, { taskId: launch.taskId, toolUseId, name: launch.name, startedAt: new Date().toISOString() }]);
      const path = options.transcriptOf(sessionId) ?? '';
      const place = places.get(sessionId);
      // With another running, back again over what was read for it. One it moved from is left to be read to its end first.
      if (place === undefined || place.path === path) {
        const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
        places.set(sessionId, { path, offset: Math.min(place?.offset ?? size, Math.max(0, size - LOOK_BACK_BYTES)) });
      }
      timer ??= setInterval(() => void poll(), options.pollMs ?? POLL_MS).unref();
    },

    /** The agent's process ended, or the agent was deleted: its workflows went with it. */
    forget,

    /** Stops looking. */
    close() {
      closed = true;
      clearInterval(timer);
    },
  };
}
