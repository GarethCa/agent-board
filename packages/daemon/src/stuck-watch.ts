// The stuck watch: an agent that has stalled, told to its lead (or the user) once per stall. It only ever tells: it never
// nudges, answers or restarts the agent.

import { TURN_HOOKS } from './background-commands.ts';
import type { Clock } from './clock.ts';
import {
  DEFAULT_ASK_WAIT_MS,
  DEFAULT_PLAN_WAIT_MS,
  MCP_WAIT_SECONDS,
  type AgentState,
  type Harness,
  type PermissionPrompt,
  type StuckKind,
  type StuckWatchSettings,
} from './protocol.ts';

/** How often the watch looks over the agents. */
export const STUCK_SWEEP_MS = 30_000;

/** How long past its own wait a board call that waits may run before its agent counts as not moving. */
const BOARD_CALL_GRACE_MS = 5 * 60_000;

const MINUTE_MS = 60_000;

/** How long Claude gives a `Bash` call with no timeout of its own, and the longest it allows one. */
const CLAUDE_BASH_TIMEOUT_MS = 2 * MINUTE_MS;
const CLAUDE_BASH_MAX_TIMEOUT_MS = 10 * MINUTE_MS;

/** The hooks of its own that end its turn, and every call still open in it. */
const TURN_ENDS: ReadonlySet<unknown> = new Set(['Stop', 'StopFailure', 'UserPromptSubmit', 'Interrupt']);

/** The states an agent is at work in: its turn under way. */
const AT_WORK: ReadonlySet<AgentState> = new Set<AgentState>(['running', 'thinking']);

/** What the watch reads of an agent at each sweep. */
export interface StuckAgent {
  sessionId: string;
  harness: Harness;
  state: AgentState;
  /** Its chat on disk, whose size alone is read; null when it has none yet. */
  transcriptPath: string | null;
  /** Its permission prompts and questions waiting. */
  permissions: readonly PermissionPrompt[];
  /** When it asked for an approval that shows only in its terminal, with nothing of it in `permissions`; null with none up. */
  approvalSince: number | null;
  /** Whether its flags go to a lead, rather than the user: the wording says what each could do. */
  led: boolean;
}

/** One stall: its kind, a key that is the same for as long as this stall lasts, when it began, and the flag's words. */
export interface Stall {
  kind: StuckKind;
  key: string;
  since: number;
  reason: string;
}

/** A command an agent left running in the background: its line and when it started. */
export interface BackgroundRun {
  command: string;
  startedAt: number;
}

export interface StuckWatchOptions {
  clock: Clock;
  settings: () => StuckWatchSettings;
  /** The agents to watch: every live one. */
  agents: () => readonly StuckAgent[];
  /** Whether a Claude agent's screen shows its prompt between turns: its turn is over, whatever its state says. */
  showsIdlePrompt: (sessionId: string) => Promise<boolean>;
  /** The size of the file at `path`, undefined when it can't be read. */
  transcriptSize: (path: string) => number | undefined;
  /** Flags the stall, in place of any flag this agent's watch raised before. */
  raise: (sessionId: string, stall: Stall) => void;
  /** Takes down the flag this agent's watch raised. */
  lower: (sessionId: string) => void;
}

export interface StuckWatch {
  /** Every hook an agent sends, its subagents' too. A `stale` one landed late, from a turn that was interrupted. */
  onHook(sessionId: string, payload: Record<string, unknown>, stale?: boolean): void;
  /** A command the agent left in the background was seen to end, while the agent sat at its prompt. */
  runEnded(sessionId: string, run: BackgroundRun): void;
  /** Drops what the watch holds of an agent that went. Its flag is the caller's to take down. */
  forget(sessionId: string): void;
  /** Looks over the agents now, as each sweep does. */
  sweep(): Promise<void>;
  stop(): void;
}

/** A tool call under way, not one of the board's: its tool, what it was given, and when it began. */
interface OpenCall {
  tool: string;
  input: Record<string, unknown>;
  since: number;
}

interface Watched {
  /** When it was last seen to move: a hook, its chat growing, or its turn starting. */
  movedAt: number;
  state: AgentState | undefined;
  size: number | undefined;
  /** Its board calls that wait (a `wait`, an ask, a plan), by tool use id, each with when it outlives its own wait. */
  waits: Map<string, number>;
  /** Its other tool calls under way, by tool use id. */
  calls: Map<string, OpenCall>;
  /** The stall its screen last excused: it showed its prompt, so only its Stop was lost. Not read again for it. */
  excused: string | undefined;
  /** A background run that ended with no turn of its own since. */
  ended: (BackgroundRun & { endedAt: number }) | undefined;
  /** The flag raised for it. */
  raised: Stall | undefined;
}

/** The board's tool name a hook carries, without its server prefix, or undefined for any other tool. */
const boardTool = (toolName: unknown): string | undefined =>
  typeof toolName === 'string' ? /^mcp__agent[-_]board__(\w+)$/.exec(toolName)?.[1] : undefined;

/** How long a board call waits, by its own arguments: undefined for one that answers at once. */
function boardCallWait(tool: string, input: Record<string, unknown>): number | undefined {
  const minutes = typeof input.timeout_minutes === 'number' ? input.timeout_minutes * MINUTE_MS : undefined;
  if (tool === 'wait') return (typeof input.timeout_seconds === 'number' ? input.timeout_seconds : MCP_WAIT_SECONDS) * 1000;
  if (input.plan === true) return minutes ?? DEFAULT_PLAN_WAIT_MS;
  if (tool === 'ask' || tool === 'ask_to_remove' || input.ask === true) return minutes ?? DEFAULT_ASK_WAIT_MS;
  return undefined;
}

/** A span of time in words: "12 min", or "under a minute". */
function spanOf(ms: number): string {
  const minutes = Math.floor(ms / MINUTE_MS);
  return minutes < 1 ? 'under a minute' : `${minutes} min`;
}

/** A command as one line: its first, so text the agent wrote can't add lines of its own to a flag. */
function firstLine(text: string): string {
  return text.split(/\r?\n|\r/)[0]!;
}

/** What a tool call does, in a few words: its tool and the command, file or address it was given. */
function callOf(toolName: string, input: Record<string, unknown>): string {
  const detail = [input.command, input.file_path, input.path, input.url].find((value) => typeof value === 'string') as string | undefined;
  if (detail === undefined) return toolName;
  const line = firstLine(detail);
  return `${toolName} ${line.length > 80 ? `${line.slice(0, 79)}…` : line}`;
}

/** How long the harness lets a tool call run before it ends it itself: undefined when it sets no limit (Codex's commands). */
function callLimit(harness: Harness, call: OpenCall): number | undefined {
  if (harness !== 'claude' || call.tool !== 'Bash') return undefined;
  const timeout = typeof call.input.timeout === 'number' && call.input.timeout > 0 ? call.input.timeout : CLAUDE_BASH_TIMEOUT_MS;
  return Math.min(timeout, CLAUDE_BASH_MAX_TIMEOUT_MS);
}

/** The key of the stall of an approval asked for at `since`. */
const approvalKey = (since: number): string => `approval:${since}`;

const inputOf = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

export function createStuckWatch(options: StuckWatchOptions): StuckWatch {
  const { clock } = options;
  const watched = new Map<string, Watched>();

  const watchOf = (sessionId: string): Watched => {
    let watch = watched.get(sessionId);
    if (watch === undefined) {
      watch = { movedAt: clock.now(), state: undefined, size: undefined, waits: new Map(), calls: new Map(), excused: undefined, ended: undefined, raised: undefined };
      watched.set(sessionId, watch);
    }
    return watch;
  };

  const lower = (sessionId: string, watch: Watched) => {
    if (watch.raised === undefined) return;
    watch.raised = undefined;
    options.lower(sessionId);
  };

  const approvalStall = (agent: StuckAgent, settings: StuckWatchSettings, now: number): Stall | undefined => {
    const since = agent.approvalSince;
    if (since === null || now - since < settings.promptWaiting.minutes * MINUTE_MS) return undefined;
    const could = agent.led ? 'Only the user can answer it: you could tell them, or interrupt it.' : 'Answer it there.';
    return { kind: 'promptWaiting', key: approvalKey(since), since, reason: `A permission prompt in its terminal has waited ${spanOf(now - since)}. ${could}` };
  };

  const promptStall = (agent: StuckAgent, settings: StuckWatchSettings, now: number): Stall | undefined => {
    if (!settings.promptWaiting.on) return undefined;
    if (agent.permissions.length === 0) return approvalStall(agent, settings, now);
    const oldest = agent.permissions.reduce((a, b) => (Date.parse(b.requestedAt) < Date.parse(a.requestedAt) ? b : a));
    const since = Date.parse(oldest.requestedAt);
    if (now - since < settings.promptWaiting.minutes * MINUTE_MS) return undefined;
    const waited = spanOf(now - since);
    const what = oldest.questions !== null ? `A question to the user has waited ${waited}.` : `A permission prompt has waited ${waited}: ${callOf(oldest.toolName, inputOf(oldest.toolInput))}.`;
    const could = agent.led ? 'Only the user can answer it: you could tell them, or interrupt it.' : 'Answer it on its tile.';
    return { kind: 'promptWaiting', key: `prompt:${oldest.id}`, since, reason: `${what} ${could}` };
  };

  const notMovingStall = (agent: StuckAgent, watch: Watched, settings: StuckWatchSettings, now: number): Stall | undefined => {
    if (!settings.notMoving.on || !AT_WORK.has(agent.state) || agent.permissions.length > 0) return undefined;
    if (now - watch.movedAt < settings.notMoving.minutes * MINUTE_MS) return undefined;
    // A board call that waits is no stall, until it outlives its own wait.
    for (const until of watch.waits.values()) if (now < until) return undefined;
    const key = `notMoving:${watch.movedAt}`;
    // Inside a tool call it may be on a long run: none until the call outlives the harness's own limit for it, then
    // told of by the call, so its lead looks before it interrupts.
    const call = [...watch.calls.values()].reduce<OpenCall | undefined>((oldest, each) => (oldest === undefined || each.since < oldest.since ? each : oldest), undefined);
    if (call !== undefined) {
      const limit = callLimit(agent.harness, call);
      if (limit !== undefined && now < call.since + limit + BOARD_CALL_GRACE_MS) return undefined;
      const look = agent.led ? 'you could look at its terminal before you nudge or interrupt it' : 'look at its terminal before you interrupt it';
      return { kind: 'notMoving', key, since: watch.movedAt, reason: `In one tool call for ${spanOf(now - call.since)}: ${callOf(call.tool, call.input)}. It may be a long run, or stuck: ${look}.` };
    }
    const could = agent.led ? 'You could look at its terminal, send it a nudge, or interrupt it.' : 'Look at its terminal, or interrupt it.';
    return {
      kind: 'notMoving',
      key,
      since: watch.movedAt,
      reason: `Not moving for ${spanOf(now - watch.movedAt)}: it shows as working, but has made no tool call and written nothing new to its chat. ${could}`,
    };
  };

  const runEndedStall = (agent: StuckAgent, watch: Watched, settings: StuckWatchSettings, now: number): Stall | undefined => {
    const ended = watch.ended;
    if (!settings.runEnded.on || ended === undefined || agent.harness !== 'claude' || AT_WORK.has(agent.state)) return undefined;
    if (now - ended.endedAt < settings.runEnded.minutes * MINUTE_MS) return undefined;
    const could = agent.led ? 'you could send it a nudge to check the output' : 'send it a message to check the output';
    return {
      kind: 'runEnded',
      key: `runEnded:${ended.endedAt}`,
      since: ended.endedAt,
      reason:
        `A background run ended ${spanOf(now - ended.endedAt)} ago and it hasn't picked it up: ${firstLine(ended.command)} ` +
        `(ran ${spanOf(ended.endedAt - ended.startedAt)}). Its notice may be lost: ${could}.`,
    };
  };

  const look = async (agent: StuckAgent, settings: StuckWatchSettings, now: number) => {
    const watch = watchOf(agent.sessionId);
    const working = AT_WORK.has(agent.state);
    if (working && watch.state !== undefined && !AT_WORK.has(watch.state)) watch.movedAt = now;
    watch.state = agent.state;
    // Its chat growing is a sign of work. Only its size is read, and only while it works.
    if (working && agent.transcriptPath !== null) {
      const size = options.transcriptSize(agent.transcriptPath);
      if (size !== undefined && watch.size !== undefined && size !== watch.size) watch.movedAt = now;
      watch.size = size;
    }
    let stall = promptStall(agent, settings, now) ?? notMovingStall(agent, watch, settings, now) ?? runEndedStall(agent, watch, settings, now);
    if (stall?.key === watch.raised?.key) return;
    // A Claude agent that says it works but shows its prompt has ended its turn: only its Stop was lost. Its screen is
    // read once for the stall, which lasts until it next moves.
    if (stall?.kind === 'notMoving' && stall.key === watch.excused) stall = undefined;
    else if (stall?.kind === 'notMoving' && agent.harness === 'claude' && (await options.showsIdlePrompt(agent.sessionId))) {
      watch.excused = stall.key;
      stall = undefined;
    }
    // It moved while its screen was read.
    if (stall?.kind === 'notMoving' && stall.since !== watch.movedAt) return;
    if (watched.get(agent.sessionId) !== watch) return;
    if (stall === undefined) lower(agent.sessionId, watch);
    else {
      watch.raised = stall;
      options.raise(agent.sessionId, stall);
    }
  };

  let sweeping: Promise<void> | undefined;
  const sweep = (): Promise<void> => {
    sweeping ??= (async () => {
      try {
        const settings = options.settings();
        const now = clock.now();
        await Promise.all(options.agents().map((agent) => look(agent, settings, now)));
      } finally {
        sweeping = undefined;
      }
    })();
    return sweeping;
  };

  let cancel: (() => void) | undefined;
  const tick = () => {
    cancel = clock.setTimer(tick, STUCK_SWEEP_MS);
    void sweep();
  };
  cancel = clock.setTimer(tick, STUCK_SWEEP_MS);

  return {
    onHook(sessionId, payload, stale = false) {
      const watch = watchOf(sessionId);
      const event = payload.hook_event_name;
      const own = payload.agent_id === undefined;
      // Of a turn that is over: no move of the agent, nor of a turn it began since, and a call it opens may never end. It
      // can still end one. A subagent may go on past the interrupt, so its hooks count as ever.
      const late = stale && own;
      // A turn of its own, not a notification at its prompt (Claude's idle one comes a minute after its turn ends).
      const turn = own && !late && TURN_HOOKS.has(event as string);
      const now = clock.now();
      if (!late) watch.movedAt = now;
      const toolUseId = typeof payload.tool_use_id === 'string' ? payload.tool_use_id : undefined;
      const tool = boardTool(payload.tool_name);
      if (!late && event === 'PreToolUse' && toolUseId !== undefined && typeof payload.tool_name === 'string') {
        const input = inputOf(payload.tool_input);
        if (tool === undefined) watch.calls.set(toolUseId, { tool: payload.tool_name, input, since: now });
        else {
          const wait = boardCallWait(tool, input);
          if (wait !== undefined) watch.waits.set(toolUseId, now + wait + BOARD_CALL_GRACE_MS);
        }
      }
      if ((event === 'PostToolUse' || event === 'PostToolUseFailure') && toolUseId !== undefined) {
        watch.waits.delete(toolUseId);
        watch.calls.delete(toolUseId);
      }
      if (own && TURN_ENDS.has(event)) {
        watch.waits.clear();
        watch.calls.clear();
      }
      // A turn of its own since its run ended: it has had the chance to take the run up.
      if (turn) watch.ended = undefined;
      const raised = watch.raised;
      if (raised === undefined) return;
      if ((raised.kind === 'notMoving' && !late) || (raised.kind === 'runEnded' && turn)) lower(sessionId, watch);
      if (raised.kind === 'promptWaiting') {
        const agent = options.agents().find((candidate) => candidate.sessionId === sessionId);
        const approval = agent !== undefined && agent.approvalSince !== null && raised.key === approvalKey(agent.approvalSince);
        if (!approval && !agent?.permissions.some((prompt) => raised.key === `prompt:${prompt.id}`)) lower(sessionId, watch);
      }
    },
    runEnded(sessionId, run) {
      watchOf(sessionId).ended = { ...run, endedAt: clock.now() };
    },
    forget(sessionId) {
      watched.delete(sessionId);
    },
    sweep,
    stop() {
      cancel?.();
      cancel = undefined;
    },
  };
}
