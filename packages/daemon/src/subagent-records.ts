import { basename, dirname, join } from 'node:path';
import { stoppedTaskIds } from './background-commands.ts';
import { readBytes, withClaudeFile } from './claude-files.ts';
import { isObject } from './json.ts';
import type { Subagent } from './protocol.ts';
import { hasFailed, isWorkflows, subagentsAfterEnd, subagentsStartedAgain, subagentsWithDetails, type SubagentDetails, type SubagentEnd } from './subagents.ts';
import { createTaskEnds } from './task-ends.ts';
import { CLAUDE_ID, plainLine } from './workflow-launch.ts';

// What Claude's records say of an agent's subagents beyond the subagents' own hooks (ADR-0004): the task each was given, the
// call that started it, whether it runs in the background, and whether it failed or was stopped. They come from the hooks
// of the call that started it, the `.meta.json` Claude keeps beside its transcript, and the notice of a background one's
// end. The file is undocumented: whatever is missing or odd is left out, and the subagent goes by its type.

export interface SubagentRecordsOptions {
  /** The transcript of the agent's conversation now, or null before one is known. */
  transcriptOf(sessionId: string): string | null;
  /** The agent's subagents now. */
  of(sessionId: string): readonly Subagent[];
  /** Its subagents are now `next`. */
  changed(sessionId: string, next: readonly Subagent[]): void;
  /** Whether the agent has a workflow running, or being launched. */
  inWorkflow(sessionId: string): boolean;
  /** How often the transcript of an agent with one in the background is read for its end. */
  pollMs?: number;
  /** How long after a subagent starts each look for its file is. */
  lookAfterMs?: readonly number[];
  log(message: string): void;
}

/** Claude's tool that starts a subagent, and its name before 2.1. */
const SUBAGENT_TOOLS: ReadonlySet<unknown> = new Set(['Agent', 'Task']);
/** Claude may still be writing the file as the subagent's first hook comes. */
const LOOK_AFTER_MS = [0, 250, 1_000, 4_000];
/** The biggest `.meta.json` read: Claude's are well under a kilobyte. */
const MAX_META_BYTES = 64 * 1024;

const idIn = (value: unknown): string | undefined => (typeof value === 'string' && CLAUDE_ID.test(value) ? value : undefined);

/** Whether a call's input asks for its subagent to run in the background. Claude is seen to write the word for it, too. */
const asksForBackground = (input: unknown): boolean => isObject(input) && (input.run_in_background === true || input.run_in_background === 'true');

/** What is known, from a record's fields: only what is plainly what it should be. */
function detailsIn(description: unknown, toolUseId: unknown): SubagentDetails {
  const line = typeof description === 'string' ? plainLine(description) : '';
  const call = idIn(toolUseId);
  return { ...(line !== '' && { description: line }), ...(call !== undefined && { toolUseId: call }) };
}

/** What Claude's file on the subagent says of it; undefined while there is none that can be read. */
async function readMeta(transcript: string, id: string): Promise<SubagentDetails | undefined> {
  const path = join(dirname(transcript), basename(transcript, '.jsonl'), 'subagents', `agent-${id}.meta.json`);
  try {
    const text = await withClaudeFile(path, async (file, { size }) => (size > MAX_META_BYTES ? undefined : (await readBytes(file, 0, size)).toString('utf8')));
    const meta: unknown = text === undefined ? undefined : JSON.parse(text);
    return isObject(meta) ? detailsIn(meta.description, meta.toolUseId) : undefined;
  } catch {
    // Not written yet, or half written.
    return undefined;
  }
}

/** A call that starts a subagent. */
interface Call {
  /** The subagent that made it; none when the agent itself did. */
  caller?: string;
  /** It asked for the background, so its subagent goes on whatever becomes of the turn, unless its result says otherwise. */
  launch: boolean;
  /** How and when it ended its subagent, while no subagent is known to be its. */
  end?: { how: SubagentEnd; at: number };
}

/** What is kept of one agent's calls while it runs. */
interface Session {
  /** The calls that start a subagent and are still running, or ended before their subagent was known, by the call's id. */
  calls: Map<string, Call>;
  /** What the calls said of subagents in the background whose own first hook has yet to come, by the subagent. */
  early: Map<string, SubagentDetails>;
  /** When each subagent last started, as far as was seen here. */
  starts: Map<string, string>;
  /** The looks for a subagent's file still to come. */
  looks: Set<NodeJS.Timeout>;
}

export type SubagentRecords = ReturnType<typeof createSubagentRecords>;

export function createSubagentRecords(options: SubagentRecordsOptions) {
  const sessions = new Map<string, Session>();
  const lookAfterMs = options.lookAfterMs ?? LOOK_AFTER_MS;
  let closed = false;

  const sessionOf = (sessionId: string): Session => {
    const known = sessions.get(sessionId) ?? { calls: new Map(), early: new Map(), starts: new Map(), looks: new Set() };
    sessions.set(sessionId, known);
    return known;
  };

  /** Tells what `next` makes of the agent's subagents, if that changes them. */
  const change = (sessionId: string, next: (subagents: readonly Subagent[]) => readonly Subagent[]) => {
    const now = options.of(sessionId);
    const changed = next(now);
    if (changed !== now) options.changed(sessionId, changed);
  };

  const ended = (sessionId: string, which: (subagent: Subagent) => boolean, end: SubagentEnd) => {
    const ending = options.of(sessionId).filter((subagent) => subagent.endedAt === null && which(subagent));
    change(sessionId, (subagents) => subagentsAfterEnd(subagents, which, end, new Date()));
    for (const { id } of ending) callerOver(sessionId, id);
  };

  const taskEnds = createTaskEnds({
    transcriptOf: options.transcriptOf,
    // Those just ended too: their `SubagentStop` doesn't say that one failed. One known to have is settled, however long it stays.
    wanted: (sessionId) => options.of(sessionId).some((subagent) => subagent.background === true && !hasFailed(subagent)),
    ended(sessionId, ends) {
      for (const { taskId, outcome, waitsOnOwnWork, queued, at } of ends) {
        if (waitsOnOwnWork || !queued) continue;
        // One started again has a notice for each time it ended, and each launch has the last stretch read again: one
        // written before it last started is of an earlier time. Those given to the model are left out, as they come late.
        const isOfNow = ({ startedAt }: Subagent) => at === undefined || !(Date.parse(at) < Date.parse(startedAt));
        // An end in a word not known here is an end all the same, and nothing says it failed.
        ended(sessionId, (subagent) => subagent.id === taskId && isOfNow(subagent), outcome ?? 'finished');
      }
    },
    pollMs: options.pollMs,
    log: options.log,
  });

  const learnt = (sessionId: string, id: string, details: SubagentDetails) => {
    change(sessionId, (subagents) => subagentsWithDetails(subagents, id, details));
    if (details.background === true) taskEnds.watch(sessionId);
    const { toolUseId } = details;
    const calls = sessions.get(sessionId)?.calls;
    const end = toolUseId === undefined ? undefined : calls?.get(toolUseId)?.end;
    const its = options.of(sessionId).find((subagent) => subagent.id === id);
    if (toolUseId === undefined || end === undefined || its === undefined) return;
    if (Date.parse(its.startedAt) <= end.at) return settle(sessionId, toolUseId, end.how);
    // Its call was over before it started, so a message started it again, after it had left the list.
    calls?.delete(toolUseId);
    learnt(sessionId, id, { background: true });
  };

  /** A call ended its subagent: now, or, with none known to be its, once one is. */
  const settle = (sessionId: string, call: string, how: SubagentEnd) => {
    const { calls } = sessionOf(sessionId);
    if (options.of(sessionId).some((subagent) => subagent.toolUseId === call)) {
      calls.delete(call);
      ended(sessionId, (subagent) => subagent.toolUseId === call, how);
    } else calls.set(call, { launch: false, ...calls.get(call), end: { how, at: Date.now() } });
  };

  /** Whether the subagent works on: neither ended nor failed. */
  const lives = (sessionId: string, id: string): boolean =>
    options.of(sessionId).some((subagent) => subagent.id === id && subagent.endedAt === null && subagent.state !== 'failed');

  /** The calls `which` picks of those that never returned were cut off, and a subagent still live by one too. */
  const cutOff = (sessionId: string, which: (call: Call) => boolean) => {
    const calls = sessions.get(sessionId)?.calls;
    for (const [id, call] of [...(calls ?? [])]) {
      if (call.end !== undefined || !which(call)) continue;
      const its = options.of(sessionId).find((subagent) => subagent.toolUseId === id);
      if (its === undefined || its.endedAt === null) settle(sessionId, id, 'stopped');
      else calls?.delete(id);
    }
  };

  /** The agent's turn is over, and with it its own calls and those of its subagents that have ended. */
  const turnOver = (sessionId: string) => cutOff(sessionId, ({ caller }) => caller === undefined || !lives(sessionId, caller));

  /** The subagent is over, and with it the calls it waited on. A launch of its may still return, until the agent's turn is over. */
  const callerOver = (sessionId: string, id: string) => cutOff(sessionId, ({ caller, launch }) => caller === id && !launch);

  /** Looks for the file on the subagent, and again a few times if it isn't there. */
  const look = (sessionId: string, session: Session, id: string, turn = 0) => {
    const afterMs = lookAfterMs[turn];
    if (afterMs === undefined) return;
    const timer = setTimeout(async () => {
      session.looks.delete(timer);
      const transcript = options.transcriptOf(sessionId);
      const details = transcript === null ? undefined : await readMeta(transcript, id);
      // The agent may have ended meanwhile, and another run of it begun.
      if (closed || sessions.get(sessionId) !== session) return;
      if (details === undefined) return look(sessionId, session, id, turn + 1);
      const { toolUseId } = details;
      const call = toolUseId === undefined ? undefined : session.calls.get(toolUseId);
      const known = options.of(sessionId).find((subagent) => subagent.id === id);
      // Live with its call no longer running: a message started it again, which Claude does in the background.
      const again = toolUseId !== undefined && call === undefined && known?.endedAt === null && known.background === undefined;
      learnt(sessionId, id, { ...details, ...(call?.caller !== undefined && { parentId: call.caller }), ...(again && { background: true }) });
    }, afterMs - (lookAfterMs[turn - 1] ?? 0));
    timer.unref();
    session.looks.add(timer);
  };

  /** A call that starts a subagent returned: its result names the subagent, and says whether it goes on in the background. */
  const returned = (sessionId: string, payload: Record<string, unknown>) => {
    const { tool_input: input, tool_response: result } = payload;
    const id = isObject(result) ? idIn(result.agentId) : undefined;
    if (!isObject(result) || id === undefined) return;
    const background = result.status === 'async_launched' ? true : result.status === 'completed' ? false : undefined;
    const caller = idIn(payload.agent_id);
    const details: SubagentDetails = {
      ...detailsIn(result.description ?? (isObject(input) ? input.description : undefined), payload.tool_use_id),
      ...(caller !== undefined && { parentId: caller }),
      ...(background !== undefined && { background }),
    };
    // Launched, it may be told of here before its own first hook is.
    const known = options.of(sessionId).find((subagent) => subagent.id === id);
    if (background === true && known === undefined) return void sessionOf(sessionId).early.set(id, details);
    // An interrupt just before took it for one its turn waits on.
    if (background === true && known?.stopped === true) change(sessionId, (subagents) => subagentsStartedAgain(subagents, id, new Date()));
    learnt(sessionId, id, details);
    // Its call waited for it, so it is over, whether or not its `SubagentStop` came.
    if (background === false) ended(sessionId, (subagent) => subagent.id === id, 'finished');
  };

  /** Whether the subagent may be of a launch whose result is still to come: with its call not known yet, of any no other has. */
  const isLaunching = (sessionId: string, { background, toolUseId }: Subagent): boolean => {
    if (background !== undefined) return false;
    const calls = sessions.get(sessionId)?.calls ?? new Map<string, Call>();
    const waits = (id: string) => calls.get(id)?.launch === true && calls.get(id)?.end === undefined;
    if (toolUseId !== undefined) return waits(toolUseId);
    return [...calls.keys()].some((id) => waits(id) && !options.of(sessionId).some((other) => other.toolUseId === id));
  };

  /**
   * Whether the subagent goes on when the agent's turn is cut: one in the background does, a running workflow's, and one
   * that such a subagent started. `below` are those it started, in turn.
   */
  const outlives = (sessionId: string, subagent: Subagent, below: readonly string[] = []): boolean => {
    if (subagent.background === true || (isWorkflows(subagent) ? options.inWorkflow(sessionId) : isLaunching(sessionId, subagent))) return true;
    const parent = options.of(sessionId).find(({ id }) => id === subagent.parentId);
    if (parent === undefined || !lives(sessionId, parent.id) || below.includes(parent.id)) return false;
    return outlives(sessionId, parent, [...below, subagent.id]);
  };

  return {
    /** Which of the agent's subagents go on when its turn is cut. */
    outliveTurn: (sessionId: string) => (subagent: Subagent) => outlives(sessionId, subagent),

    /** Notes what a hook of the agent says of its subagents, once the hook has moved them on. */
    onHook(sessionId: string, payload: Record<string, unknown>) {
      const event = payload.hook_event_name;
      const id = idIn(payload.agent_id);
      const known = id === undefined ? undefined : options.of(sessionId).find((subagent) => subagent.id === id);
      if (id !== undefined && known !== undefined && (event === 'SubagentStart' || event === 'PreToolUse')) {
        const { starts, calls } = sessionOf(sessionId);
        const before = starts.get(id);
        starts.set(id, known.startedAt);
        // Started again by a message once its call was over: Claude does that in the background, whatever it was before.
        const callOver = event === 'SubagentStart' && known.toolUseId !== undefined && !calls.has(known.toolUseId);
        if (callOver || (before !== undefined && before !== known.startedAt)) learnt(sessionId, id, { background: true });
      }
      if (event === 'SubagentStart') {
        if (id === undefined || known === undefined || known.toolUseId !== undefined) return;
        const session = sessionOf(sessionId);
        const early = session.early.get(id);
        session.early.delete(id);
        if (early !== undefined) learnt(sessionId, id, early);
        else look(sessionId, session, id);
        return;
      }
      if (id !== undefined && (event === 'SubagentStop' || event === 'StopFailure') && !lives(sessionId, id)) callerOver(sessionId, id);
      if (event === 'PostToolUse') for (const taskId of stoppedTaskIds(payload)) ended(sessionId, (subagent) => subagent.id === taskId, 'stopped');
      if (payload.agent_id === undefined && (event === 'Stop' || event === 'UserPromptSubmit')) turnOver(sessionId);
      if (!SUBAGENT_TOOLS.has(payload.tool_name)) return;
      const call = idIn(payload.tool_use_id);
      if (event === 'PreToolUse' && call !== undefined) sessionOf(sessionId).calls.set(call, { ...(id !== undefined && { caller: id }), launch: asksForBackground(payload.tool_input) });
      if (event === 'PostToolUse') {
        if (call !== undefined) sessions.get(sessionId)?.calls.delete(call);
        returned(sessionId, payload);
      } else if (event === 'PostToolUseFailure' && call !== undefined) settle(sessionId, call, payload.is_interrupt === true ? 'stopped' : 'failed');
    },

    /** The agent's process ended, or the agent was deleted. */
    forget(sessionId: string) {
      for (const timer of sessions.get(sessionId)?.looks ?? []) clearTimeout(timer);
      sessions.delete(sessionId);
      taskEnds.unwatch(sessionId);
    },

    /** Stops looking. */
    close() {
      closed = true;
      for (const { looks } of sessions.values()) for (const timer of looks) clearTimeout(timer);
      taskEnds.close();
    },
  };
}
