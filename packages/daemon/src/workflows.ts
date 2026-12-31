import { stoppedTaskIds } from './background-commands.ts';
import type { AgentWorkflow } from './protocol.ts';
import { createTaskEnds } from './task-ends.ts';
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

export type Workflows = ReturnType<typeof createWorkflows>;

export function createWorkflows(options: WorkflowsOptions) {
  const running = new Map<string, Running[]>();
  /** The calls of each agent that launch a workflow, and haven't returned. */
  const launching = new Map<string, Set<unknown>>();
  let closed = false;

  const end = (sessionId: string, taskIds: readonly string[]) => {
    const mine = running.get(sessionId) ?? [];
    const left = mine.filter((each) => !taskIds.includes(each.taskId));
    if (left.length === mine.length) return;
    if (left.length > 0) running.set(sessionId, left);
    else noneRuns(sessionId);
    tell(sessionId);
  };

  const tell = (sessionId: string) =>
    queueMicrotask(() => {
      if (!closed) options.changed(sessionId);
    });

  const noneRuns = (sessionId: string) => {
    running.delete(sessionId);
    taskEnds.unwatch(sessionId);
  };

  /** Notes a call that launches a workflow as it is made, and lets it go as it returns or the agent's turn ends without it. */
  const noteLaunching = (sessionId: string, { hook_event_name: event, tool_name: tool, tool_use_id: call }: Record<string, unknown>) => {
    const calls = launching.get(sessionId);
    if (event === 'PreToolUse' && tool === WORKFLOW_TOOL) launching.set(sessionId, (calls ?? new Set()).add(call));
    else if (calls !== undefined && (event === 'Stop' || event === 'UserPromptSubmit')) launching.delete(sessionId);
    else if (calls?.delete(call) === true && calls.size === 0) launching.delete(sessionId);
  };

  const taskEnds = createTaskEnds({
    transcriptOf: options.transcriptOf,
    wanted: (sessionId) => running.has(sessionId),
    ended: (sessionId, ends) => end(sessionId, ends.map((each) => each.taskId)),
    pollMs: options.pollMs,
    readBytes: options.readBytes,
    log: options.log,
  });

  const runs = (sessionId: string) => running.has(sessionId) || launching.has(sessionId);

  const noteLaunched = (sessionId: string, payload: Record<string, unknown>) => {
    if (payload.hook_event_name !== 'PostToolUse') return;
    end(sessionId, stoppedTaskIds(payload));
    const launch = payload.tool_name === WORKFLOW_TOOL ? workflowLaunch(payload.tool_response) : undefined;
    const mine = running.get(sessionId) ?? [];
    if (launch === undefined || mine.some((each) => each.taskId === launch.taskId)) return;
    const toolUseId = typeof payload.tool_use_id === 'string' ? payload.tool_use_id : null;
    running.set(sessionId, [...mine, { taskId: launch.taskId, toolUseId, name: launch.name, startedAt: new Date().toISOString() }]);
    taskEnds.watch(sessionId);
  };

  return {
    /** The workflows the agent runs in the background, oldest first. */
    of: (sessionId: string): AgentWorkflow[] => (running.get(sessionId) ?? []).map(({ toolUseId, name, startedAt }) => ({ toolUseId, name, startedAt })),

    /** Whether the agent has a workflow running, or a launch of one whose result is still to come. */
    runs,

    /** Notes a workflow the hook says the agent launched or stopped, before the hook moves the agent on. */
    onHook(sessionId: string, payload: Record<string, unknown>) {
      // A subagent's own is told of in the subagent's transcript, not here.
      if (payload.agent_id !== undefined) return;
      const wasLaunching = launching.has(sessionId);
      noteLaunching(sessionId, payload);
      noteLaunched(sessionId, payload);
      // Its launch came to nothing.
      if (wasLaunching && !runs(sessionId)) tell(sessionId);
    },

    /** The agent's process ended, or the agent was deleted: its workflows went with it. */
    forget(sessionId: string) {
      launching.delete(sessionId);
      noneRuns(sessionId);
    },

    /** Stops looking. */
    close() {
      closed = true;
      taskEnds.close();
    },
  };
}
