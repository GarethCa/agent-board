/**
 * Closing or deleting an agent, one way wherever it is asked for: the app's Delete, an agent's close or remove, a
 * crew's close, the merge gate's cleanup. A huddle's chat goes after its helpers (each with its own reviewers), then
 * its reviewers, then the chat itself. Unsaved work is judged by one rule, `unsavedOf`, before any agent goes.
 */
import { AGENT_ERROR, type Agent, type ClosedKept } from './protocol.ts';
import { RpcMethodError } from './rpc.ts';
import { helpersOf } from './huddles.ts';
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

export interface AgentCloserDeps {
  agents: {
    get(sessionId: string): Agent | undefined;
    list(): Agent[];
    stop(sessionId: string, why: string): Promise<unknown>;
    /** What a clean-up left of its worktree on disk, with `why` when deleting it would lose something. */
    leftOf(sessionId: string): Promise<{ path: string; why?: string } | undefined>;
    delete(sessionId: string, why: string, force: boolean, keepWorktree?: boolean, keepBranch?: boolean): Promise<unknown>;
  };
  reviews: {
    /** The live reviewers of `sessionId`'s rounds. */
    reviewersOf(sessionId: string): string[];
    /** Deletes `reviewers`, those of `sessionId`'s that go with it, forced, then `remove`s it. */
    deleteAgent(sessionId: string, why: string, remove: () => Promise<null>, reviewers: string[]): Promise<null>;
  };
  /** Whether a close of `sessionId` takes its helper or reviewer `other`: not one a delete of its own holds (`delete-holds.ts`). */
  takes?: (sessionId: string, other: string) => boolean;
  /** `unsavedOf` but in tests. */
  unsaved?: (agent: Agent) => Promise<string | undefined>;
  /** Throws when another worktree is inside the one at `worktree`: `checkNoneInside` but in tests. */
  noneInside?: (repoRoot: string, worktree: string) => Promise<void>;
  /** How long a close waits for the one before it: `CLOSE_WAIT_MS` but in tests. */
  waitMs?: number;
  log(line: string): void;
}

/** Longer than a delete takes, and as long as a user's forced one may wait for a close that hangs. */
const CLOSE_WAIT_MS = 30_000;

export interface AgentCloser {
  /**
   * Closes or deletes `sessionId` as `how` says, or refuses before any agent goes. What a `keep` close kept, else null.
   * One close of an agent at a time: another asked for meanwhile waits, then looks afresh, as two at once each delete what
   * the other is about to, and both can fail with the agent left. It waits no longer than `waitMs`, then goes ahead: the
   * one before may hang on what the agent left in its worktree.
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
  const unsavedOfAny = deps.unsaved ?? unsavedOf;
  const unsaved = async (agent: Agent) => (agent.ownsWorktree ? unsavedOfAny(agent) : (await agents.leftOf(agent.sessionId))?.why);
  /** Whether `how` lets unsaved work refuse it: a worktree kept loses nothing. */
  const refuses = (how: CloseHow) => how.unsaved === 'refuse' && how.keep?.worktree !== true;

  /** Refuses with the first of `checked` that holds unsaved work. */
  const refuse = async (checked: Agent[]) => {
    for (const { sessionId } of checked) {
      const agent = agents.get(sessionId);
      if (agent === undefined) continue;
      const reason = await unsaved(agent);
      if (reason !== undefined) throw new UnsavedWorkError(agent, reason);
    }
  };

  const noneInside = deps.noneInside ?? checkNoneInside;
  /**
   * Refuses when another worktree is inside one of those that `going` take with them, forced or not: before any agent is
   * ended, as its delete would refuse only then.
   */
  const refuseInside = async (going: Agent[]) => {
    for (const { sessionId, name, repoRoot, worktree, ownsWorktree } of going) {
      const path = ownsWorktree ? worktree : (await agents.leftOf(sessionId))?.path;
      if (path === undefined) continue;
      await noneInside(repoRoot, path).catch((error: Error) => {
        throw new Error(`${name}: ${error.message}`, { cause: error });
      });
    }
  };

  const end = async (sessionId: string, why: string) => {
    if (agents.get(sessionId)?.endedAt === null) await agents.stop(sessionId, why);
  };

  /** Removes one agent, after its reviewers, as `how` says; what it kept, with a `keep` close. */
  const remove = async (sessionId: string, how: CloseHow): Promise<ClosedKept | null> => {
    let kept: ClosedKept | null = null;
    let keep = { worktree: how.keep?.worktree === true, branch: how.keep?.branch === true };
    const agent = agents.get(sessionId);
    if (how.unsaved === 'keep' && agent !== undefined && !keep.worktree) {
      await end(sessionId, how.why);
      const reason = await unsaved(agents.get(sessionId) ?? agent);
      if (reason !== undefined) {
        keep = { worktree: true, branch: true };
        const worktree = (agent.ownsWorktree ? undefined : (await agents.leftOf(sessionId))?.path) ?? agent.worktree;
        log(`kept ${agent.name}'s worktree ${worktree} and branch ${agent.ownedBranch} at its close: ${reason}`);
        kept = { worktree, branch: agent.ownedBranch, why: reason };
      }
    }
    // A delete looks once more just before the kill: helpers and reviewers went since its first look.
    if (how.ends !== true && refuses(how) && agent !== undefined) {
      const reviewers = how.checkReviewers === true ? reviewersOf(sessionId).flatMap((id) => agents.get(id) ?? []) : [];
      await refuse([...reviewers, agent]);
      for (const each of [...reviewers, agent]) {
        const now = agents.get(each.sessionId);
        if (now !== undefined) how.recheck?.(now);
      }
    }
    // Checked by this close's own rule: never again by another.
    await deps.reviews.deleteAgent(sessionId, how.why, () => agents.delete(sessionId, how.why, true, keep.worktree, keep.branch).then(() => null), reviewersOf(sessionId));
    return kept;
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
    /** Whether a close as `by` says takes the worktree whatever is in it: one that keeps unsaved work keeps this too. */
    const takes = (by: CloseHow) => by.keep?.worktree !== true && by.unsaved !== 'keep';
    await refuseInside([...(takes(helperHow) ? helpers : []), ...allReviewers, ...(agent !== undefined && takes(how) ? [agent] : [])]);
    const checked = [...(refuses(helperHow) ? helpers : []), ...reviewers, ...(agent !== undefined && refuses(how) ? [agent] : [])];
    return { agent, helperHow, helpers, checked, going: [...helpers, ...allReviewers, ...(agent === undefined ? [] : [agent])] };
  };

  const close = async (sessionId: string, how: CloseHow): Promise<ClosedKept | null> => {
    const { agent, helperHow, helpers, checked } = await look(sessionId, how);
    // A close ends the agent itself before its one look, as it is closing it anyway.
    await refuse(how.ends === true ? checked.filter((each) => each !== agent) : checked);
    if (how.ends === true && checked.length > 0) {
      for (const each of checked) await end(each.sessionId, how.why);
      await refuse(checked);
    }
    for (const helper of helpers) if (agents.get(helper.sessionId) !== undefined) await remove(helper.sessionId, helperHow);
    return remove(sessionId, how);
  };

  /** The last close asked for of each agent, until it is over. */
  const closing = new Map<string, Promise<void>>();

  /** Waits for `before`, a close of `sessionId`, to be over, for `waitMs` at most. */
  const waitFor = (sessionId: string, before: Promise<void>) =>
    new Promise<void>((resolve) => {
      const { waitMs = CLOSE_WAIT_MS } = deps;
      const limit = setTimeout(() => {
        log(`closing ${sessionId} though its close before this one was not over after ${waitMs / 1000} s`);
        resolve();
      }, waitMs);
      void before.then(() => {
        clearTimeout(limit);
        resolve();
      });
    });

  return {
    unsaved,

    async check(sessionId, how) {
      const { checked, going } = await look(sessionId, how);
      await refuse(checked);
      return going;
    },

    async closeAgent(sessionId, how) {
      const before = closing.get(sessionId);
      const asked = before === undefined ? close(sessionId, how) : waitFor(sessionId, before).then(() => close(sessionId, how));
      const over = asked.then(
        () => {},
        () => {},
      );
      closing.set(sessionId, over);
      try {
        return await asked;
      } finally {
        if (closing.get(sessionId) === over) closing.delete(sessionId);
      }
    },
  };
}
