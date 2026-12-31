// An agent's subagents from its Claude hooks (ADR-0004). Pure, so every event's effect is unit-tested.
import { claudeStateAfterHook } from './claude-state.ts';
import type { SessionState, Subagent } from './protocol.ts';
import { readSender } from './sender-marker.ts';
import { doingAfterHook } from './subagent-doing.ts';

/** How long a finished subagent stays in its agent's list: long enough for its tile to show it leave. A failed one stays longer. */
export const SUBAGENT_RETAIN_MS = 10_000;

/** How long after a subagent ended a call it makes is of new work: a hook that was on its way as it ended comes well within. */
export const SUBAGENT_LATE_HOOK_MS = 2_000;

/**
 * The subagents after a hook call of their parent's session: the table in `docs/reference/agent-state.md` has the rules.
 * `SubagentStart` adds one, or starts one that ended again (it was sent a message), and `SubagentStop` finishes it; hooks
 * fired inside a subagent carry its `agent_id` and move it as they would an agent. One that has ended is moved by none
 * that was on its way as it did, but a call it makes clearly later starts it again. The parent's `Stop` ends one it is
 * known to have waited for, and leaves the other live ones: they run in the background, and outlive it. The user's next
 * message to the parent lets the failed ones go. Returns `subagents` itself when nothing changed.
 */
export function subagentsAfterHook(
  subagents: readonly Subagent[],
  payload: Record<string, unknown>,
  now: Date,
): readonly Subagent[] {
  const kept = recentSubagents(subagents, now);
  const id = typeof payload.agent_id === 'string' ? payload.agent_id : undefined;
  switch (payload.hook_event_name) {
    case 'SubagentStart': {
      if (id === undefined) return kept;
      if (kept.some((subagent) => subagent.id === id)) return subagentsStartedAgain(kept, id, now);
      const type = typeof payload.agent_type === 'string' && payload.agent_type !== '' ? payload.agent_type : 'agent';
      return [...kept, { id, type, state: 'running', startedAt: now.toISOString(), endedAt: null, result: null }];
    }
    case 'SubagentStop': {
      const result = typeof payload.last_assistant_message === 'string' ? payload.last_assistant_message : null;
      // One already known to have ended, by its call's return or an interrupt, gets its final message all the same.
      return update(kept, (subagent) => subagent.id === id, (subagent) => ({
        state: endState(subagent),
        endedAt: subagent.endedAt ?? now.toISOString(),
        result: subagent.result ?? result,
      }));
    }
  }
  if (id === undefined) {
    if (payload.hook_event_name === 'Stop') {
      return updateLive(kept, ({ background }) => background === false, (subagent) => ({ state: endState(subagent), endedAt: now.toISOString() }));
    }
    return isUsersMessage(payload) ? without(kept, ({ state }) => state === 'failed') : kept;
  }
  const newWork = ({ endedAt }: Subagent) => endedAt !== null && now.getTime() - Date.parse(endedAt) > SUBAGENT_LATE_HOOK_MS;
  const resumed = payload.hook_event_name === 'PreToolUse' && kept.some((subagent) => subagent.id === id && newWork(subagent));
  return updateLive(resumed ? subagentsStartedAgain(kept, id, now) : kept, (subagent) => subagent.id === id, (subagent) => ({
    state: claudeStateAfterHook(subagent.state, payload),
    doing: doingAfterHook(subagent.doing, payload),
  }));
}

/** Whether a hook tells of a message the user wrote: not another agent's or the board's, nor Claude's notice of a task's end. */
function isUsersMessage({ hook_event_name: event, prompt }: Record<string, unknown>): boolean {
  if (event !== 'UserPromptSubmit') return false;
  return typeof prompt !== 'string' || (!prompt.trimStart().startsWith('<task-notification>') && readSender(prompt).from === undefined);
}

/** The state a subagent ends in when nothing says it failed now: its turn may have failed just before, by its own `StopFailure`. */
const endState = ({ state }: Subagent): SessionState => (state === 'failed' ? 'failed' : 'done');

/** The subagents with the one with this `id` running anew, if it had ended: what its records say of it still holds. */
export function subagentsStartedAgain(subagents: readonly Subagent[], id: string, now: Date): readonly Subagent[] {
  return subagents.some((subagent) => subagent.id === id && subagent.endedAt !== null)
    ? subagents.map((subagent) => {
        if (subagent.id !== id) return subagent;
        const again: Subagent = { ...subagent, state: 'running', startedAt: now.toISOString(), endedAt: null, result: null };
        delete again.stopped;
        return again;
      })
    : subagents;
}

/** Whether a subagent has ended in failure. */
export const hasFailed = (subagent: Subagent): boolean => subagent.endedAt !== null && subagent.state === 'failed';

/** What ended with an agent's process, or a turn of its. */
export interface SubagentsCut {
  /** It is known to have cut its live subagents off. */
  stopped?: boolean;
  /** Only the turn ended, so the subagents this says of go on. */
  goesOn?: (subagent: Subagent) => boolean;
}

/** Whether a subagent is one a workflow's script started: Claude gives those a type of their own. */
export const isWorkflows = (subagent: Subagent): boolean => subagent.type === 'workflow-subagent';

/** The subagents once their parent's process has exited in `agentState`, or its turn was cut: the live ones end with it. */
export function subagentsAfterExit(
  subagents: readonly Subagent[],
  agentState: SessionState,
  now: Date,
  { stopped = false, goesOn = () => false }: SubagentsCut = {},
): readonly Subagent[] {
  return updateLive(recentSubagents(subagents, now), (subagent) => !goesOn(subagent), (subagent) => {
    const state = agentState === 'failed' ? 'failed' : endState(subagent);
    return { state, endedAt: now.toISOString(), ...(stopped && state !== 'failed' && { stopped: true }) };
  });
}

/** What Claude's records say of a subagent beyond its own hooks. */
export type SubagentDetails = Pick<Subagent, 'description' | 'toolUseId' | 'parentId' | 'background'>;

/** The subagents with what is now known of the one with this `id`, ended or not; `subagents` itself if that is nothing new. */
export function subagentsWithDetails(subagents: readonly Subagent[], id: string, details: SubagentDetails): readonly Subagent[] {
  return update(subagents, (subagent) => subagent.id === id, details);
}

/** How Claude's records say a subagent ended. */
export type SubagentEnd = 'finished' | 'failed' | 'stopped';

/**
 * The subagents once Claude's records say how those `which` picks ended. One its `SubagentStop` called done is put right
 * when they say it failed or was stopped, but nothing takes back a failure or a stop.
 */
export function subagentsAfterEnd(
  subagents: readonly Subagent[],
  which: (subagent: Subagent) => boolean,
  end: SubagentEnd,
  now: Date,
): readonly Subagent[] {
  return update(
    subagents,
    (subagent) => which(subagent) && (subagent.endedAt === null || (end !== 'finished' && subagent.state === 'done')),
    (subagent) => {
      const state = end === 'failed' ? 'failed' : endState(subagent);
      return { state, endedAt: subagent.endedAt ?? now.toISOString(), ...(end === 'stopped' && state !== 'failed' && { stopped: true }) };
    },
  );
}

type Change = Partial<Subagent> | ((subagent: Subagent) => Partial<Subagent>);

/** `subagents` with the live ones `which` picks changed; `subagents` itself if that changes none. */
const updateLive = (subagents: readonly Subagent[], which: (subagent: Subagent) => boolean, change: Change): readonly Subagent[] =>
  update(subagents, (subagent) => subagent.endedAt === null && which(subagent), change);

/** `subagents` with those `which` picks changed, an ended one doing nothing; `subagents` itself if that changes none. */
function update(subagents: readonly Subagent[], which: (subagent: Subagent) => boolean, change: Change): readonly Subagent[] {
  let changed = false;
  const next = subagents.map((subagent) => {
    if (!which(subagent)) return subagent;
    const updated = { ...subagent, ...(typeof change === 'function' ? change(subagent) : change) };
    if (updated.endedAt !== null) delete updated.doing;
    if (Object.entries(updated).every(([key, value]) => subagent[key as keyof Subagent] === value)) return subagent;
    changed = true;
    return updated;
  });
  return changed ? next : subagents;
}

/** Each session's subagents, kept in memory: they can't outlive the daemon, as their session's hooks can't reach it. */
export interface SubagentStore {
  /** The session's subagents, without the ones finished long enough ago to forget (even with no hook since). */
  of(id: string): readonly Subagent[];
  set(id: string, next: readonly Subagent[]): void;
  delete(id: string): void;
}

export function createSubagentStore(): SubagentStore {
  const subagents = new Map<string, readonly Subagent[]>();
  const set = (id: string, next: readonly Subagent[]) => {
    if (next.length === 0) subagents.delete(id);
    else subagents.set(id, next);
  };
  return {
    of(id) {
      const known = subagents.get(id) ?? [];
      const recent = recentSubagents(known, new Date());
      if (recent !== known) set(id, recent);
      return recent;
    },
    set,
    delete: (id) => void subagents.delete(id),
  };
}

/** `subagents` without the ones that ended `SUBAGENT_RETAIN_MS` or more ago, but for the failed; `subagents` itself if none did. */
export function recentSubagents(subagents: readonly Subagent[], now: Date): readonly Subagent[] {
  return without(subagents, (subagent) => subagent.endedAt !== null && !hasFailed(subagent) && now.getTime() - Date.parse(subagent.endedAt) >= SUBAGENT_RETAIN_MS);
}

/** `subagents` without those `which` picks; `subagents` itself if it picks none. */
function without(subagents: readonly Subagent[], which: (subagent: Subagent) => boolean): readonly Subagent[] {
  const kept = subagents.filter((subagent) => !which(subagent));
  return kept.length === subagents.length ? subagents : kept;
}
