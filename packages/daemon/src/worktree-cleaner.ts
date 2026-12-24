/**
 * Removes agents' worktrees once their pull requests have merged, and says what disk the rest take. Every few minutes it
 * looks at each ended agent that has a merged pull request: `whyKeep` is the one rule, for the removal (asked again right
 * before it) and for what Settings lists. A folder no agent on the board has is never looked at, nor removed.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pullRequestOfUrl, type PullRequestWatchFacts } from '@agent-board/tracker';
import type { AgentHost } from './agent-types.ts';
import type { Clock } from './clock.ts';
import type { Agent, DaemonMethods, KeptWorktree, WorktreeUsage } from './protocol.ts';
import type { PullRequestFacts } from './pull-request-facts.ts';
import { unfinishedWhy } from './remove-unasked.ts';
import type { RpcHandlers } from './rpc.ts';
import type { SessionHost } from './sessions.ts';
import { hasChildren, isInFolder, processesIn, whyKeepFolder } from './worktree-cleanup.ts';

/** How often it looks for worktrees to clean up. */
export const DEFAULT_WORKTREE_CLEANUP_MS = 5 * 60_000;

/** How old the last measuring may be before a call for the disk use measures again. */
const USAGE_MAX_AGE_MS = 60_000;

/** How many of the worktrees cleaned up are listed, newest first. */
const CLEANED_LISTED = 10;

/** The longest one folder is measured for: a big one on a busy disk takes minutes. */
const MEASURE_TIMEOUT_MS = 5 * 60_000;

export interface WorktreeCleanerOptions {
  agents: Pick<AgentHost, 'get' | 'list' | 'cleanUp' | 'cleanedWorktrees' | 'isDeleting' | 'isWaking' | 'userTyping' | 'waitsAtPrompt'>;
  sessions: Pick<SessionHost, 'list'>;
  facts: Pick<PullRequestFacts, 'get'>;
  /** The folders the board's zones are bound to. */
  zoneFolders(): string[];
  worktreesDir: string;
  /** Where the `.agent-board` files of cleaned-up worktrees are kept, a folder for each agent. */
  keptDir: string;
  enabled(): boolean;
  clock: Clock;
  /** 0 never looks. */
  intervalMs: number;
  log(message: string): void;
}

export interface WorktreeCleaner {
  start(): void;
  /** Looks at every merged worktree now, and removes those that hold nothing unsaved; joins a look under way. */
  sweep(): Promise<void>;
  /** Resolves once a removal under way has settled; none starts after. */
  stop(): Promise<void>;
  handlers<Context>(): RpcHandlers<Pick<DaemonMethods, 'worktree.usage'>, Context>;
}

const hasWorktree = (agent: Agent): boolean => agent.ownsWorktree && existsSync(agent.worktree);

/** The merged pull requests of the agent's branch, as its tile shows them. */
const mergedOf = (agent: Agent) => agent.pullRequests.filter((each) => each.state === 'merged');

export function createWorktreeCleaner(options: WorktreeCleanerOptions): WorktreeCleaner {
  const { agents, sessions, clock, log } = options;
  /** What GitHub said of merged pull requests, by URL: a merge is final, so it is asked again only before a removal. */
  const merges = new Map<string, PullRequestWatchFacts>();
  /** Why a removal failed, by agent: not tried again until the next start, as each try ends the shell in its pane. */
  const failures = new Map<string, string>();
  let sweeping: Promise<void> | undefined;
  let cancelTimer: (() => void) | undefined;
  let stopped = false;

  /** Why the agent itself keeps its worktree, whatever is in it. */
  const agentWhy = (agent: Agent): string | undefined => {
    if (agent.plainFolder || agent.ownedBranch === '' || agent.branch !== agent.ownedBranch) return 'it is not on the branch the board made for it';
    if (agents.isDeleting(agent.sessionId)) return 'its agent is being deleted';
    // An agent still open keeps its worktree whatever it runs (below), so its commands needn't be known.
    const unfinished = unfinishedWhy(agent, { userTyping: agents.userTyping(agent.sessionId), waitsAtPrompt: agents.waitsAtPrompt(agent.sessionId), commandsUnknown: false });
    if (unfinished !== undefined) return unfinished;
    if (agents.isWaking(agent.sessionId)) return 'its agent is being started';
    // At its prompt, with nothing to do: its harness still runs in the folder.
    if (agent.endedAt === null) return 'its agent is still open: stop its session to free it';
    if (agent.messagesWaiting > 0 || agent.undelivered.length > 0) return 'a message waits for its agent';
    const sharer = agents.list().find((each) => each.sessionId !== agent.sessionId && each.cleanedUp === undefined && [each.worktree, each.cwd].some((path) => isInFolder(agent.worktree, path)));
    if (sharer !== undefined) return `${sharer.name} works in it too`;
    if (options.zoneFolders().some((folder) => isInFolder(agent.worktree, folder))) return 'a zone is bound to it';
    const open = [...agent.pullRequests, ...agent.pushedPullRequests, ...agent.recordedPullRequests].find((each) => each.state !== 'merged' && each.state !== 'closed');
    if (open !== undefined) return `its pull request #${open.number} is not merged yet`;
    return undefined;
  };

  /** Why running processes keep it. The one let pass is the shell the board itself opened in its pane, at its prompt. */
  const processWhy = async (agent: Agent, worktree = agent.worktree): Promise<string | undefined> => {
    const pids = await processesIn(worktree);
    const shell = sessions.list().find((session) => session.id === agent.shellSessionId);
    if (pids.some((pid) => pid !== shell?.pid)) return 'a terminal or another program is using it';
    if (shell !== undefined && (await hasChildren(shell.pid))) return 'its shell is running something';
    return undefined;
  };

  /** Why what is in the folder keeps it, at `worktree`. With `fresh`, GitHub is asked again. Throws when it can't be told. */
  const folderWhy = async (agent: Agent, worktree: string, fresh: boolean): Promise<string | undefined> => {
    let kept: string | undefined = 'its pull request has not merged';
    // A branch name used twice has two: the one that merged these commits counts.
    for (const { url } of mergedOf(agent)) {
      const ref = pullRequestOfUrl(url);
      if (ref === undefined) return 'its pull request could not be read';
      const facts = (fresh ? undefined : merges.get(url)) ?? (await options.facts.get(ref, { fresh }));
      if (facts.state !== 'merged') return `GitHub says its pull request #${ref.number} is ${facts.state}`;
      merges.set(url, facts);
      kept = await whyKeepFolder({
        repoRoot: agent.repoRoot,
        worktreesDir: options.worktreesDir,
        worktree,
        branch: agent.ownedBranch,
        merged: { head: facts.head, commits: facts.commits.map((commit) => commit.oid) },
      });
      if (kept === undefined) break;
    }
    return kept;
  };

  /** Why the agent's worktree is kept, or undefined when it may go. With `fresh`, GitHub is asked again. Never throws. */
  const whyKeep = async (sessionId: string, fresh: boolean): Promise<string | undefined> => {
    try {
      const agent = agents.get(sessionId);
      if (agent === undefined || !hasWorktree(agent)) return 'it is gone';
      const why = failures.get(sessionId) ?? agentWhy(agent) ?? (await processWhy(agent));
      if (why !== undefined) return why;
      const kept = await folderWhy(agent, agent.worktree, fresh);
      if (kept !== undefined) return kept;
      // Reading all that took a while: the agent may have been started, or a terminal opened there, since.
      const now = agents.get(sessionId);
      return now === undefined ? 'it is gone' : (agentWhy(now) ?? (await processWhy(now)));
    } catch (error) {
      return `it could not be checked: ${(error as Error).message}`;
    }
  };

  const cleanUp = async (sessionId: string): Promise<void> => {
    if ((await whyKeep(sessionId, false)) !== undefined) return;
    const off = () => (stopped || !options.enabled() ? 'cleaning up was turned off' : undefined);
    /** The folder once it has moved: what is in it, and who. The agent itself can't start any more. */
    const whyPutBack = async (movedTo: string): Promise<string | undefined> => {
      try {
        const agent = agents.get(sessionId);
        if (agent === undefined) return 'it is gone';
        return (await folderWhy(agent, movedTo, false)) ?? (await processWhy(agent, movedTo));
      } catch (error) {
        return `it could not be checked: ${(error as Error).message}`;
      }
    };
    // Read again after the look, which waits for GitHub: turning it off then still keeps the folder.
    const recheck = async (movedTo?: string) => off() ?? (await (movedTo === undefined ? whyKeep(sessionId, true) : whyPutBack(movedTo))) ?? off();
    try {
      const why = await agents.cleanUp(sessionId, { keptIn: join(options.keptDir, sessionId), recheck });
      if (why !== undefined) log(`kept the worktree of ${sessionId}: ${why}`);
    } catch (error) {
      failures.set(sessionId, `it could not be removed: ${(error as Error).message}`);
      log(`could not clean up the worktree of ${sessionId}: ${(error as Error).message}`);
    }
  };

  const sweepNow = async () => {
    for (const agent of agents.list()) {
      if (stopped || !options.enabled()) return;
      if (hasWorktree(agent) && mergedOf(agent).length > 0) await cleanUp(agent.sessionId);
    }
  };

  const sweep = () =>
    (sweeping ??= sweepNow().finally(() => {
      sweeping = undefined;
    }));

  const schedule = () => {
    if (stopped || options.intervalMs <= 0) return;
    cancelTimer = clock.setTimer(() => void sweep().catch((error: Error) => log(`could not look for worktrees to clean up: ${error.message}`)).finally(schedule), options.intervalMs);
  };

  let usage: WorktreeUsage = { measuring: false, worktrees: 0, measured: 0, bytes: 0, kept: [], cleaned: [] };
  let measuredAt: number | undefined;

  const measureAll = async () => {
    const owned = agents.list().filter(hasWorktree);
    const cleaned = agents.cleanedWorktrees().sort((a, b) => b.at.localeCompare(a.at));
    const left = cleaned.flatMap(({ sessionId, name, left: rest }) => (rest === undefined ? [] : [{ sessionId, name, worktree: rest.path, why: rest.why }]));
    usage = {
      measuring: true,
      worktrees: owned.length + left.length,
      measured: 0,
      bytes: 0,
      kept: [],
      cleaned: cleaned.slice(0, CLEANED_LISTED).map(({ sessionId, name, at, keptIn }) => ({ sessionId, name, at, keptIn })),
    };
    const add = (bytes: number | undefined, kept: KeptWorktree[]) => {
      usage = {
        ...usage,
        measured: usage.measured + (bytes === undefined ? 0 : 1),
        bytes: usage.bytes + (bytes ?? 0),
        kept: [...usage.kept, ...kept].sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0)),
      };
    };
    for (const each of left) {
      if (stopped) break;
      const bytes = await diskUse(each.worktree);
      add(bytes, [{ ...each, bytes: bytes ?? null }]);
    }
    for (const agent of owned) {
      if (stopped) break;
      const bytes = await diskUse(agent.worktree);
      const kept: KeptWorktree[] = [];
      if (mergedOf(agent).length > 0) {
        const why = (await whyKeep(agent.sessionId, false)) ?? (options.enabled() ? 'it goes at the next clean-up' : 'cleaning up is turned off');
        if (existsSync(agent.worktree)) kept.push({ sessionId: agent.sessionId, name: agent.name, worktree: agent.worktree, bytes: bytes ?? null, why });
      }
      add(bytes, kept);
    }
  };

  return {
    start: schedule,
    sweep,
    async stop() {
      stopped = true;
      cancelTimer?.();
      await sweeping?.catch(() => {});
    },
    handlers: () => ({
      'worktree.usage': () => {
        if (!usage.measuring && !stopped && (measuredAt === undefined || clock.now() - measuredAt >= USAGE_MAX_AGE_MS)) {
          void measureAll()
            .catch((error: Error) => log(`could not measure the worktrees: ${error.message}`))
            .finally(() => {
              usage = { ...usage, measuring: false };
              measuredAt = clock.now();
            });
        }
        return usage;
      },
    }),
  };
}

/** The bytes `folder` takes on disk, or undefined when `du` can't say in time. */
function diskUse(folder: string): Promise<number | undefined> {
  return new Promise((done) => {
    // It exits 1 when any one file can't be read, with the total of the rest.
    execFile('du', ['-sk', folder], { timeout: MEASURE_TIMEOUT_MS }, (error, stdout) => {
      const kilobytes = /^(\d+)\s/.exec(stdout)?.[1];
      done(kilobytes === undefined || error?.killed === true ? undefined : Number(kilobytes) * 1024);
    });
  });
}
