/**
 * Closing or deleting an agent, one way wherever it is asked for: the app's Delete, an agent's close or remove, a
 * crew's close, the merge gate's cleanup. A huddle's chat goes after its helpers (each with its own reviewers), then
 * its reviewers, then the chat itself. Unsaved work is judged by one rule, `unsavedOf`, before any agent goes.
 */
import { existsSync } from 'node:fs';
import { AGENT_ERROR, type Agent, type ClosedKept } from './protocol.ts';
import { RpcMethodError } from './rpc.ts';
import { helpersOf } from './huddles.ts';
import { limitedQueue } from './keyed-queue.ts';
import { checkNoneInside, unsavedWork } from './worktrees.ts';

/** How a close or delete goes. */
export interface CloseHow {
  /** Why, for the log and the session's end. */
  why: string;
  /**
   * A close: its helpers and reviewers are checked as they run (a refusal leaves them running), then every agent it
   * checks is ended and checked, so nothing written as it stops is lost; a refusal then leaves them ended. Without, a
   * delete: each is checked as it runs, and again just before it is killed, and a refusal stops nothing.
   */
  ends?: boolean;
  /**
   * What unsaved work in the agent's own worktree does: refuse the close before any agent goes; keep its worktree and
   * branch as the agent goes, which the close then returns (the agent is ended first, with `ends` or without); or go
   * with them, unchecked.
   */
  unsaved: 'refuse' | 'keep' | 'lose';
  /** Its own worktree and branch, kept whatever they hold: the app's Delete that keeps the worktree, or the merge gate's call. */
  keep?: { worktree: boolean; branch: boolean };
  /**
   * How a huddle's helpers go: refused by their unsaved work, as by default, or as the chat goes, which the user's own
   * forced Delete, or Delete that keeps the worktree, asks.
   */
  helpers?: 'refuse' | 'as-agent';
  /** Its reviewers' unsaved work refuses it too. Else they go, work and all, as their reviews are kept. */
  checkReviewers?: boolean;
  /**
   * Called with each agent that goes, fresh, after the last look at its unsaved work and just before it goes (with
   * `checkReviewers`, its reviewers too): it throws to keep it, and the agents still to go with it.
   */
  recheck?: (agent: Agent) => void;
}

/** A close refused by unsaved work: which agent holds it, and why. */
export class UnsavedWorkError extends RpcMethodError {
  readonly sessionId: string;

  constructor(agent: Pick<Agent, 'sessionId' | 'name'>, reason: string) {
    super(AGENT_ERROR.unsavedWork, `${agent.name}: ${reason}`, reason);
    this.sessionId = agent.sessionId;
  }
}

/**
 * The one rule: what removing `agent`'s worktree and branch would lose, if anything. The board's own files (a handover,
 * a review) lose nothing. Asked only of an agent that owns its worktree: one adopted in the user's folder takes nothing.
 */
const unsavedOf = (agent: Agent): Promise<string | undefined> => unsavedWork(agent.repoRoot, agent.worktree, agent.ownedBranch, { ignoreBoardFiles: true });

/** What of an agent's worktree and branch its delete leaves. */
interface Keep {
  worktree: boolean;
  branch: boolean;
}

export interface AgentCloserDeps {
  agents: {
    get(sessionId: string): Agent | undefined;
    list(): Agent[];
    stop(sessionId: string, why: string): Promise<unknown>;
    /** What a clean-up left of its worktree on disk, with `why` when deleting it would lose something. */
    leftOf(sessionId: string): Promise<{ path: string; why?: string } | undefined>;
    /** `lookNow` is the last look at it, once no other delete of it is under way (`AgentHost.delete`). */
    delete(sessionId: string, why: string, force: boolean, keepWorktree?: boolean, keepBranch?: boolean, lookNow?: () => Promise<Keep | undefined>): Promise<unknown>;
    /** While a delete of it is under way, whoever asked, what resolves once it is over (`AgentHost.deleteOver`). */
    deleteOver(sessionId: string): Promise<void> | undefined;
  };
  reviews: {
    /** The live reviewers of `sessionId`'s rounds. */
    reviewersOf(sessionId: string): string[];
    /** Deletes `reviewers`, those of `sessionId`'s that go with it, forced, each after its `lookNow`, then `remove`s it. */
    deleteAgent(sessionId: string, why: string, remove: () => Promise<null>, reviewers: string[], lookNow: (reviewer: string) => Promise<undefined>): Promise<null>;
  };
  /** Whether a close of `sessionId` takes its helper or reviewer `other`: not one a delete of its own holds (`delete-holds.ts`). */
  takes?: (sessionId: string, other: string) => boolean;
  /** `unsavedOf` but in tests. */
  unsaved?: (agent: Agent) => Promise<string | undefined>;
  /** Throws when another worktree is inside the one at `worktree`: `checkNoneInside` but in tests. */
  noneInside?: (repoRoot: string, worktree: string) => Promise<void>;
  /** Whether a worktree is on disk: `existsSync` but in tests. */
  isThere?: (worktree: string) => boolean;
  /** How long a close waits for the one before it: `CLOSE_WAIT_MS` but in tests. */
  waitMs?: number;
  log(line: string): void;
}

/**
 * How long a close or a delete of an agent is waited for by the next, from its start. Longer than a delete takes, and as
 * long as a user's forced one may wait for each one before it that hangs.
 */
export const CLOSE_WAIT_MS = 30_000;

export interface AgentCloser {
  /**
   * Closes or deletes `sessionId` as `how` says, or refuses before any agent goes. What a `keep` close kept, else null.
   * One close of an agent at a time: another asked for meanwhile waits, then looks afresh, as two at once each delete what
   * the other is about to, and both can fail with the agent left. It waits no longer than `waitMs` from that one's start,
   * then goes ahead: it may hang on what the agent left in its worktree. An agent that another's close takes meanwhile, as
   * its helper or reviewer, is closed; if its worktree was to be kept and went with that close, this one says so, by
   * throwing once every agent has gone.
   */
  closeAgent(sessionId: string, how: CloseHow): Promise<ClosedKept | null>;
  /**
   * The first look of a delete (`how` without `ends`), which takes nothing: refuses as `closeAgent` would, else answers
   * with the agents that would go, `sessionId` with its helpers and reviewers.
   */
  check(sessionId: string, how: CloseHow): Promise<Agent[]>;
  /** What deleting `agent`'s worktree and branch would lose, by the one rule, or undefined: nothing, or it has none. */
  unsaved(agent: Agent): Promise<string | undefined>;
}

export function createAgentCloser(deps: AgentCloserDeps): AgentCloser {
  const { agents, log, takes: takesWith = () => true } = deps;
  const reviewersOf = (sessionId: string) => deps.reviews.reviewersOf(sessionId).filter((id) => takesWith(sessionId, id));
  const isThere = deps.isThere ?? existsSync;
  const unsavedOfAny = deps.unsaved ?? unsavedOf;
  const unsavedNow = async (agent: Agent) => (agent.ownsWorktree ? unsavedOfAny(agent) : (await agents.leftOf(agent.sessionId))?.why);
  /** Whether `how` lets unsaved work refuse it: a worktree kept loses nothing. */
  const refuses = (how: CloseHow) => how.unsaved === 'refuse' && how.keep?.worktree !== true;

  /**
   * What `look` finds in the agent as it is, or undefined once it is gone. With a delete of it under way, for a close of its
   * own or of another agent, its worktree is half gone: what that shows is no answer, so it looks once that delete is over,
   * and again if one began meanwhile.
   */
  const lookAt = async <T>(sessionId: string, look: (agent: Agent) => Promise<T | undefined>, again = true): Promise<T | undefined> => {
    await agents.deleteOver(sessionId);
    const agent = agents.get(sessionId);
    if (agent === undefined) return undefined;
    const stale = () => again && (agents.get(sessionId) === undefined || agents.deleteOver(sessionId) !== undefined);
    try {
      const found = await look(agent);
      if (found === undefined || !stale()) return found;
    } catch (error) {
      if (!stale()) throw error;
    }
    return lookAt(sessionId, look, false);
  };
  const unsaved = (sessionId: string) => lookAt(sessionId, unsavedNow);

  /**
   * The look at an agent in its delete's own turn, just before that begins: this delete may have waited for another, or for
   * those of agents that went before it, and work may have been written since. What it would lose, or undefined once it is
   * gone, though the look failed: another delete may tire of waiting for this one. It waits for no delete, as its own is
   * the one under way.
   */
  const lookLast = async (sessionId: string): Promise<{ agent: Agent; reason: string | undefined } | undefined> => {
    const agent = agents.get(sessionId);
    if (agent === undefined) return undefined;
    const isGone = () => agents.get(sessionId) === undefined;
    try {
      const reason = await unsavedNow(agent);
      return isGone() ? undefined : { agent, reason };
    } catch (error) {
      if (isGone()) return undefined;
      throw error;
    }
  };
  /** `lookLast` at an agent that unsaved work keeps, or `recheck`. */
  const refuseLast = async (sessionId: string, how: CloseHow) => {
    const last = await lookLast(sessionId);
    if (last === undefined) return;
    if (last.reason !== undefined) throw new UnsavedWorkError(last.agent, last.reason);
    how.recheck?.(agents.get(sessionId) ?? last.agent);
  };

  /** Refuses with the first of `checked` that holds unsaved work. */
  const refuse = async (checked: Agent[]) => {
    for (const agent of checked) {
      const reason = await unsaved(agent.sessionId);
      if (reason !== undefined) throw new UnsavedWorkError(agents.get(agent.sessionId) ?? agent, reason);
    }
  };

  const noneInside = deps.noneInside ?? checkNoneInside;
  /**
   * Refuses when another worktree is inside one of those that `going` take with them, forced or not: before any agent is
   * ended, as its delete would refuse only then.
   */
  const refuseInside = async (going: Agent[]) => {
    for (const { sessionId } of going) {
      await lookAt(sessionId, async ({ name, repoRoot, worktree, ownsWorktree }) => {
        const path = ownsWorktree ? worktree : (await agents.leftOf(sessionId))?.path;
        if (path === undefined) return;
        await noneInside(repoRoot, path).catch((error: Error) => {
          throw new Error(`${name}: ${error.message}`, { cause: error });
        });
      });
    }
  };

  const end = async (sessionId: string, why: string) => {
    if (agents.get(sessionId)?.endedAt === null) await agents.stop(sessionId, why);
  };

  /** What a close `kept`, unless another delete took the worktree. `hadNone`: its last look found it gone, and only a branch to keep. */
  const keptOf = (name: string, kept: ClosedKept | null, hadNone: boolean): ClosedKept | null => {
    if (kept === null) return null;
    const isLost = !hadNone && !isThere(kept.worktree);
    log(
      isLost
        ? `closed ${name}, but its worktree ${kept.worktree} went with another delete of it: ${kept.why}`
        : `kept ${name}'s worktree ${kept.worktree} and branch ${kept.branch} at its close: ${kept.why}`,
    );
    return isLost ? null : kept;
  };

  /**
   * Removes one agent, after its reviewers, as `how` says; what it kept, with a `keep` close. `wasThere` is whether it was on
   * the board as its close began: one gone since went with another's close, and is closed.
   */
  const remove = async (sessionId: string, how: CloseHow, wasThere: boolean): Promise<ClosedKept | null> => {
    let kept: ClosedKept | null = null;
    const asked: Keep = { worktree: how.keep?.worktree === true, branch: how.keep?.branch === true };
    let keep = asked;
    const agent = agents.get(sessionId);
    const keeps = how.unsaved === 'keep' && !asked.worktree;
    /** Whether the worktree was gone at the last look. */
    let hadNone = false;
    const keepFor = async (holder: Agent, why: string, isLast = false) => {
      keep = { worktree: true, branch: true };
      const worktree = (holder.ownsWorktree ? undefined : (await agents.leftOf(sessionId))?.path) ?? holder.worktree;
      hadNone = isLast && !isThere(worktree);
      kept = { worktree, branch: holder.ownedBranch, why };
    };
    if (keeps && agent !== undefined) {
      await end(sessionId, how.why);
      const reason = await unsaved(sessionId);
      if (reason !== undefined) await keepFor(agent, reason);
    }
    const reviewers = reviewersOf(sessionId);
    // A delete looks once more before any reviewer goes: helpers went since its first look.
    if (how.ends !== true && refuses(how) && agent !== undefined && reviewers.length > 0) {
      const checked = how.checkReviewers === true ? reviewers.flatMap((id) => agents.get(id) ?? []) : [];
      await refuse([...checked, agent]);
      for (const each of [...checked, agent]) {
        const now = agents.get(each.sessionId);
        if (now !== undefined) how.recheck?.(now);
      }
    }
    const lookNow = async () => {
      if (refuses(how)) await refuseLast(sessionId, how);
      if (keeps) {
        const last = await lookLast(sessionId);
        if (last === undefined) return keep;
        // As it is now: another delete, which failed, may have taken some of what the first look found.
        [kept, keep] = [null, asked];
        if (last.reason !== undefined) await keepFor(last.agent, last.reason, true);
      }
      return keep;
    };
    const removeIt = async () => {
      if (!wasThere || agents.get(sessionId) !== undefined) await agents.delete(sessionId, how.why, true, keep.worktree, keep.branch, lookNow);
      return null;
    };
    const lookAtReviewer = async (reviewer: string) => {
      if (how.checkReviewers === true) await refuseLast(reviewer, how);
      return undefined;
    };
    await deps.reviews.deleteAgent(sessionId, how.why, removeIt, reviewers, lookAtReviewer);
    return keptOf(agent?.name ?? sessionId, kept, hadNone);
  };

  /** What a close of `sessionId` as `how` says takes and checks, once a worktree inside one that goes has not refused it. */
  const look = async (sessionId: string, how: CloseHow) => {
    const agent = agents.get(sessionId);
    const helperHow: CloseHow =
      how.helpers === 'as-agent'
        ? how
        : {
            why: how.why,
            ...(how.ends === true ? { ends: true } : {}),
            ...(how.checkReviewers === true ? { checkReviewers: true } : {}),
            ...(how.recheck === undefined ? {} : { recheck: how.recheck }),
            unsaved: 'refuse',
          };
    // Its own reviewers go as reviewers, after the helpers.
    const helpers = agent === undefined ? [] : helpersOf(agents.list(), sessionId).filter((helper) => helper.reviewOf !== sessionId && takesWith(sessionId, helper.sessionId));
    const allReviewers = [sessionId, ...helpers.map((helper) => helper.sessionId)].flatMap(reviewersOf).flatMap((id) => agents.get(id) ?? []);
    const reviewers = how.checkReviewers === true ? allReviewers : [];
    /** Those whose worktree is to stay, and is there now, or going with another delete. */
    const keeping = [...(helperHow.keep?.worktree === true ? helpers : []), ...(agent !== undefined && how.keep?.worktree === true ? [agent] : [])].filter(
      (each) => each.ownsWorktree && (isThere(each.worktree) || agents.deleteOver(each.sessionId) !== undefined),
    );
    /** Whether a close as `by` says takes the worktree whatever is in it: one that keeps unsaved work keeps this too. */
    const takes = (by: CloseHow) => by.keep?.worktree !== true && by.unsaved !== 'keep';
    await refuseInside([...(takes(helperHow) ? helpers : []), ...allReviewers, ...(agent !== undefined && takes(how) ? [agent] : [])]);
    const checked = [...(refuses(helperHow) ? helpers : []), ...reviewers, ...(agent !== undefined && refuses(how) ? [agent] : [])];
    return { agent, helperHow, helpers, checked, keeping, going: [...helpers, ...allReviewers, ...(agent === undefined ? [] : [agent])] };
  };

  const close = async (sessionId: string, how: CloseHow): Promise<ClosedKept | null> => {
    const { agent, helperHow, helpers, checked, keeping } = await look(sessionId, how);
    // A close ends the agent itself before its one look, as it is closing it anyway.
    await refuse(how.ends === true ? checked.filter((each) => each !== agent) : checked);
    if (how.ends === true && checked.length > 0) {
      for (const each of checked) await end(each.sessionId, how.why);
      await refuse(checked);
    }
    for (const helper of helpers) if (agents.get(helper.sessionId) !== undefined) await remove(helper.sessionId, helperHow, true);
    const kept = await remove(sessionId, how, agent !== undefined);
    const lost = keeping.filter((each) => !isThere(each.worktree)).map((each) => each.name);
    if (lost.length > 0) {
      const [is, its, it] = lost.length === 1 ? ['is', 'its worktree', 'it'] : ['are', 'their worktrees', 'they'];
      throw new Error(`${lost.join(' and ')} ${is} closed, but another close had begun to delete ${its}, so ${it} could not be kept`);
    }
    return kept;
  };

  /** One close of an agent at a time, whoever asks. */
  const closes = limitedQueue(deps.waitMs ?? CLOSE_WAIT_MS, (sessionId, seconds) =>
    log(`closing ${sessionId} though its close before this one was not over after ${seconds} s`),
  );

  return {
    unsaved: (agent) => unsaved(agent.sessionId),

    async check(sessionId, how) {
      const { checked, going } = await look(sessionId, how);
      await refuse(checked);
      return going;
    },

    closeAgent: (sessionId, how) => closes.run(sessionId, () => close(sessionId, how)),
  };
}
