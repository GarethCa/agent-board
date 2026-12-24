import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { PullRequestWatchFacts } from '@agent-board/tracker';
import type { LandedReview } from '../src/event-subscriptions.ts';
import { createKeptReviewHost, createReviewRoundsReader, type KeptReviewHostOptions } from '../src/kept-reviews.ts';
import { migrate } from '../src/migrate.ts';
import type { Agent, KeptReview } from '../src/protocol.ts';
import { tempDataDir } from './helpers.ts';

/**
 * Which reviews of a branch still wait for an answer, over every way two reviewers' rounds can go. The host is the real
 * one on a database in memory; its agents and the pull request are fakes. `kept-reviews.test.ts` runs it in the daemon.
 */

const REPO = '/repo';
const BRANCH = 'fix-login';
const commit = (letter: string) => letter.repeat(40);
const [A, B, C, D, E, F] = ['a', 'b', 'c', 'd', 'e', 'f'].map(commit) as [string, string, string, string, string, string];

interface Ask {
  name: string;
  sessionId: string;
  head: string;
  /** The review it was given to follow up. */
  lastReview: string;
}

function branchUnderReview() {
  const db = new DatabaseSync(':memory:');
  onTestFinished(() => db.close());
  migrate(db);
  db.exec('PRAGMA foreign_keys = OFF');
  const insert = db.prepare(
    'INSERT INTO agents (session_id, name, description, branch, worktree, state, repo_root, codex_bypass_hook_trust, reviews_head, board_id) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, (SELECT id FROM boards))',
  );
  const selectHead = db.prepare('SELECT reviews_head AS head FROM agents WHERE session_id = ?');
  const agents = new Map<string, Agent>();
  const said = new Map<string, string>();
  const asks: Ask[] = [];
  const logs: string[] = [];
  const landed: LandedReview[] = [];
  const failing = { wakes: false, starts: false };
  let head = A;
  let number: number | null = 7;
  let reviewsWritten = 0;
  let started = 0;

  const add = (sessionId: string, name: string, reviewed: string | null) => {
    const worktree = `/no-such-worktree/${sessionId}`;
    insert.run(sessionId, name, '', BRANCH, worktree, 'running', REPO, reviewed);
    const agent = {
      sessionId, name, repoRoot: REPO, worktree, branch: reviewed === null ? BRANCH : '', harness: 'claude', model: null, effort: null,
      state: 'running', endedAt: null, permissions: [], ask: null, removeAsk: null, plan: null, messagesWaiting: 0, huddleChat: reviewed === null,
      reviews: reviewed === null ? null : { branch: BRANCH, head: reviewed },
    } as unknown as Agent;
    agents.set(sessionId, agent);
    return agent;
  };
  const get = (sessionId: string): Agent | undefined => {
    const agent = agents.get(sessionId);
    if (agent === undefined || agent.reviews === null) return agent;
    return { ...agent, reviews: { ...agent.reviews, head: (selectHead.get(sessionId) as { head: string }).head } };
  };
  const asked = (agent: Agent, text: string) => {
    agent.state = 'running';
    const path = /is in (\S+\.md)\./.exec(text)?.[1];
    asks.push({ name: agent.name, sessionId: agent.sessionId, head: /now at commit (\w+)\./.exec(text)![1]!, lastReview: path === undefined ? '' : readFileSync(path, 'utf8') });
  };

  const options: KeptReviewHostOptions = {
    db,
    agents: {
      get,
      list: () => [...agents.keys()].map((id) => get(id)!),
      finalMessage: (sessionId: string) => said.get(sessionId),
      refusedForConfig: () => false,
      deliver: async (_from: string, to: string, _what: string, text: string) => {
        if (failing.wakes) return { started: false, reason: 'its terminal is gone' };
        asked(agents.get(to)!, text);
        return { started: true };
      },
      announce: () => {},
    } as unknown as KeptReviewHostOptions['agents'],
    reviewsDir: tempDataDir(),
    pullRequestOf: () => (number === null ? null : { repo: 'acme/app', number }),
    facts: async () => ({ repo: 'acme/app', number, state: 'open', head }) as PullRequestWatchFacts,
    startsRounds: () => true,
    startReviewer: async (_implementer, sessionId, { name, prompt }) => {
      if (failing.starts) throw new Error('no such model');
      const agent = add(sessionId, name!, head);
      asked(agent, prompt!);
      return agent;
    },
    landed: (review) => void landed.push(review),
    log: (message) => void logs.push(message),
  };
  let host = createKeptReviewHost(options);
  add('implementer', 'implementer', null);

  /** Lets what a review or a push set off run to its end: nothing here waits on more than a settled promise. */
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  const kept = () => host.handlers()['keptReview.list']!(undefined, undefined as never) as KeptReview[];
  /** The reviewer with that session id, or the last to start with that name. */
  const holder = (name: string) => agents.get(name) ?? [...agents.values()].findLast((agent) => agent.name === name && agent.reviews !== null);
  return {
    asks,
    logs,
    landed,
    failing,
    /** The daemon stopped and started again, on the same database and agents. */
    restart() {
      host.close();
      host = createKeptReviewHost(options);
    },
    holder,
    startByHand: (name: string) => add(`${name}-by-hand-${++started}`, name, head).sessionId,
    /** `of` is the commit the review says it covered: without it, the one asked for. */
    async leaves(name: string, verdict: 'approve' | 'changes-requested', of?: string) {
      const agent = holder(name)!;
      const review = `VERDICT: ${verdict}\n${of === undefined ? '' : `Reviewed commit: ${of}\n`}\n${name}, review ${++reviewsWritten}.\n`;
      said.set(agent.sessionId, review);
      agent.state = 'idle';
      host.keep(agent.sessionId);
      await settled();
      return review;
    },
    remove(name: string) {
      const { sessionId } = holder(name)!;
      host.removed(sessionId);
      agents.delete(sessionId);
    },
    leavesBoard: (sessionId: string) => void agents.delete(sessionId),
    async pushes(to: string) {
      head = to;
      await host.pushed('implementer');
      await settled();
    },
    /** The branch's pull request from now on: another than before once that one merged and the branch name is used again. */
    hasPullRequest: (which: number | null) => {
      number = which;
    },
    /** The pull request read again, as it is every minute. */
    async polls() {
      await host.pullRequestsRead('implementer');
      await settled();
    },
    atWork: () => [...agents.values()].filter((agent) => agent.reviews !== null && agent.state === 'running').map(({ name }) => name),
    /** Its rounds as the huddle's tile gets them, each with whether it was followed up. */
    shown: () => createReviewRoundsReader(db)(REPO, BRANCH).reviewRounds!.map(({ round, reviewer, followedUp }) => ({ round, reviewer, followedUp })),
    /** Those whose round the huddle's tile says did not start. */
    shownNotStarted: () => createReviewRoundsReader(db)(REPO, BRANCH).reviewRounds!.filter(({ started }) => !started).map(({ reviewer }) => reviewer),
    kept,
    rounds: () => kept().map(({ round, head: at, reviewer, status }) => ({ round, head: at, name: reviewer.name, status })),
  };
}

const NAMES = ['critic', 'security'] as const;
type Name = (typeof NAMES)[number];

/** How a reviewer's second round went. `lost`: removed before it left a review. `replaced`: removed after it asked for changes. */
const OUTCOMES = ['approved', 'asked for changes', 'lost', 'replaced'] as const;
type Outcome = (typeof OUTCOMES)[number];
const PUSHES = ['before', 'between', 'after'] as const;

const TABLE = OUTCOMES.flatMap((critic) => OUTCOMES.flatMap((security) => PUSHES.map((push) => ({ critic, security, push }))));

describe('the reviews of a branch that wait for an answer, with two reviewers', () => {
  it.each(TABLE)('critic $critic, security $security, a push $push', async ({ critic, security, push }) => {
    const branch = branchUnderReview();
    const outcomes: Record<Name, Outcome> = { critic, security };
    const lastReview = {} as Record<Name, string>;
    const leaves = async (name: Name, verdict: 'approve' | 'changes-requested') => {
      lastReview[name] = await branch.leaves(name, verdict);
    };
    const goes = async (name: Name) => {
      if (outcomes[name] === 'approved') await leaves(name, 'approve');
      else if (outcomes[name] !== 'lost') await leaves(name, 'changes-requested');
      if (outcomes[name] === 'lost' || outcomes[name] === 'replaced') branch.remove(name);
    };
    /** Pushes `to` and expects exactly `names` to be asked for it, each once, by the one who holds its place and given its own last review. */
    const pushAsks = async (to: string, names: readonly Name[]) => {
      const holders = new Map(names.map((name) => [name, branch.holder(name)?.sessionId]));
      await branch.pushes(to);
      await branch.polls();
      const asked = branch.asks.filter(({ head }) => head === to);
      expect(asked.map(({ name }) => name).sort()).toEqual([...names]);
      for (const ask of asked) {
        const name = ask.name as Name;
        expect(ask.lastReview).toBe(lastReview[name]);
        if (holders.get(name) !== undefined) expect(ask.sessionId).toBe(holders.get(name));
      }
    };

    for (const name of NAMES) branch.startByHand(name);
    for (const name of NAMES) await leaves(name, 'changes-requested');
    await pushAsks(B, NAMES);

    const unanswered = NAMES.filter((name) => outcomes[name] !== 'approved');
    if (push === 'before') await branch.pushes(C);
    await goes('critic');
    if (push === 'between') await branch.pushes(C);
    await goes('security');
    if (push === 'after') await pushAsks(C, unanswered);
    // One that came sooner may be no answer to the later review: whoever it is asked of, the next push leaves nobody out.
    else await branch.polls();
    for (const name of branch.atWork()) await leaves(name as Name, 'changes-requested');
    await pushAsks(D, unanswered);
    for (const name of unanswered) await leaves(name, 'changes-requested');
    await pushAsks(E, unanswered);
    for (const name of unanswered) await leaves(name, 'approve');
    await pushAsks(F, []);

    const asked = branch.asks.map(({ name, head }) => `${name} ${head}`);
    expect(asked).toEqual([...new Set(asked)]);
    // One commit, one round; and a later commit, a later round.
    const rounds = [...new Set(branch.rounds().map(({ round, head }) => `${round} ${head}`))];
    expect(rounds.map((round) => Number(round.split(' ')[0]))).toEqual(rounds.map((_, index) => index + 1));
    expect(rounds.map((round) => round.split(' ')[1])).toEqual(rounds.map((round) => round.split(' ')[1]).toSorted());
  });

  it('still asks for the changes of one review after another reviewer, started by hand, approved a newer commit', async () => {
    const branch = branchUnderReview();
    branch.startByHand('critic');
    await branch.leaves('critic', 'changes-requested');
    branch.startByHand('security');
    await branch.pushes(B);
    expect(branch.asks).toEqual([]);
    await branch.leaves('security', 'approve', B);
    expect(branch.shown()).toEqual([
      { round: 1, reviewer: 'critic', followedUp: false },
      { round: 2, reviewer: 'security', followedUp: false },
    ]);
    await branch.polls();
    expect(branch.shown()[0]).toEqual({ round: 1, reviewer: 'critic', followedUp: true });
    expect(branch.asks).toMatchObject([{ name: 'critic', head: B }]);
    expect(branch.rounds()).toMatchObject([{ round: 1, head: A }, { round: 2, head: B }, { round: 2, head: B }]);
  });

  it.each(OUTCOMES.flatMap((critic) => OUTCOMES.map((security) => ({ critic, security }))))(
    'leaves an earlier pull request behind once the branch name is used again: critic $critic, security $security',
    async (outcomes) => {
      const branch = branchUnderReview();
      for (const name of NAMES) branch.startByHand(name);
      for (const name of NAMES) await branch.leaves(name, 'changes-requested');
      await branch.pushes(B);
      for (const name of NAMES) {
        if (outcomes[name] === 'approved') await branch.leaves(name, 'approve');
        else if (outcomes[name] !== 'lost') await branch.leaves(name, 'changes-requested');
        if (outcomes[name] === 'lost' || outcomes[name] === 'replaced') branch.remove(name);
      }
      branch.hasPullRequest(8);
      await branch.pushes(C);
      await branch.polls();
      expect(branch.asks.filter(({ head }) => head === C)).toEqual([]);

      // Its own reviews wait as ever, and only those.
      if (branch.holder('critic') === undefined) branch.startByHand('critic');
      const review = await branch.leaves('critic', 'changes-requested', C);
      await branch.pushes(D);
      expect(branch.asks.filter(({ head }) => head === D)).toMatchObject([{ name: 'critic', lastReview: review }]);
    },
  );

  it('leaves behind a review from before the branch had a pull request, once that one was reviewed and another is open', async () => {
    const branch = branchUnderReview();
    branch.hasPullRequest(null);
    branch.startByHand('critic');
    await branch.leaves('critic', 'changes-requested');
    branch.hasPullRequest(7);
    branch.startByHand('security');
    await branch.leaves('security', 'approve', B);
    branch.hasPullRequest(8);
    await branch.pushes(C);
    expect(branch.asks).toEqual([]);
  });

  it('keeps a review of a new pull request apart from the same commit\'s review of the one before', async () => {
    const branch = branchUnderReview();
    branch.startByHand('critic');
    const first = await branch.leaves('critic', 'changes-requested');
    branch.hasPullRequest(8);
    await branch.leaves('critic', 'approve');
    const review = await branch.leaves('critic', 'changes-requested');
    expect(branch.kept()).toMatchObject([{ round: 1, pullRequest: { number: 7 }, review: first }, { round: 1, pullRequest: { number: 8 }, review }]);
    await branch.pushes(B);
    expect(branch.asks).toMatchObject([{ name: 'critic', head: B, lastReview: review }]);
  });

  it('asks for the changes of a new pull request whose review is of an earlier round than the last of the one before', async () => {
    const branch = branchUnderReview();
    branch.startByHand('critic');
    branch.startByHand('security');
    await branch.leaves('critic', 'changes-requested', A);
    await branch.leaves('security', 'approve', B);
    branch.hasPullRequest(8);
    branch.startByHand('third');
    const review = await branch.leaves('third', 'changes-requested', A);
    expect(branch.shown().filter(({ followedUp }) => !followedUp)).toEqual([{ round: 1, reviewer: 'third', followedUp: false }]);
    await branch.pushes(C);
    expect(branch.asks).toMatchObject([{ name: 'third', head: C, lastReview: review }]);
  });

  it.each([A, B])('lets no reviewer that worked beside another of its name settle the requests of that one (it approves %s)', async (of) => {
    const branch = branchUnderReview();
    const first = branch.startByHand('critic');
    const beside = branch.startByHand('critic');
    const review = await branch.leaves(first, 'changes-requested');
    branch.remove(first);
    await branch.leaves(beside, 'approve', of);
    await branch.pushes(C);
    expect(branch.asks).toMatchObject([{ name: 'critic', head: C, lastReview: review }]);
    expect(branch.asks[0]!.sessionId).not.toBe(beside);
  });

  it('asks a reviewer once, whatever order it reviewed its commits in', async () => {
    const branch = branchUnderReview();
    branch.startByHand('security');
    branch.startByHand('critic');
    await branch.leaves('security', 'approve', A);
    await branch.leaves('critic', 'changes-requested', B);
    await branch.leaves('critic', 'changes-requested', A);
    const review = await branch.leaves('critic', 'changes-requested', C);
    await branch.pushes(D);
    expect(branch.asks).toMatchObject([{ name: 'critic', head: D, lastReview: review }]);
  });

  it('asks for the changes of a reviewer that goes back to a commit it had reviewed before a later one', async () => {
    const branch = branchUnderReview();
    branch.startByHand('critic');
    await branch.leaves('critic', 'changes-requested', A);
    await branch.leaves('critic', 'approve', B);
    const review = await branch.leaves('critic', 'changes-requested', A);
    await branch.pushes(C);
    expect(branch.asks).toMatchObject([{ name: 'critic', head: C, lastReview: review }]);
  });

  it.each(['the same reviewer', 'one started by hand under its name, itself gone'])('asks nobody once %s has approved a later commit', async (who) => {
    const branch = branchUnderReview();
    branch.startByHand('critic');
    await branch.leaves('critic', 'changes-requested');
    if (who !== 'the same reviewer') {
      branch.remove('critic');
      branch.startByHand('critic');
    }
    await branch.leaves('critic', 'approve', B);
    branch.remove('critic');
    await branch.pushes(C);
    expect(branch.asks).toEqual([]);
  });

  describe('with more reviewers gone than one push may start', () => {
    const GONE = ['one', 'two', 'three', 'four', 'five'];
    const fiveGone = async () => {
      const branch = branchUnderReview();
      for (const name of GONE) {
        branch.startByHand(name);
        await branch.leaves(name, 'changes-requested');
        branch.remove(name);
      }
      return branch;
    };
    const askedFor = (branch: ReturnType<typeof branchUnderReview>, head: string) => branch.asks.filter((ask) => ask.head === head).map(({ name }) => name);

    it('starts three for a commit, however often it is read or reported, and logs the ones left out once', async () => {
      const branch = await fiveGone();
      await branch.pushes(B);
      expect(askedFor(branch, B)).toEqual(['one', 'two', 'three']);
      expect(branch.logs).toEqual([expect.stringMatching(/four, five/)]);
      for (const name of ['one', 'two', 'three']) {
        await branch.leaves(name, 'approve');
        branch.remove(name);
      }
      await branch.polls();
      await branch.pushes(B);
      expect(askedFor(branch, B)).toEqual(['one', 'two', 'three']);
      expect(branch.logs).toHaveLength(1);
    });

    it('starts the ones left out first at the next push', async () => {
      const branch = await fiveGone();
      await branch.pushes(B);
      for (const name of ['one', 'two', 'three']) {
        await branch.leaves(name, 'changes-requested');
        branch.remove(name);
      }
      await branch.pushes(C);
      expect(askedFor(branch, C)).toEqual(['four', 'five', 'one']);
    });

    /** Those it was asked for have stopped with no review, and are gone. */
    const loses = (branch: Awaited<ReturnType<typeof fiveGone>>, names: readonly string[]) => names.forEach((name) => branch.remove(name));

    it.each([0, 3])('counts a round tried again whose reviewer could not be woken and is gone since, with %i others gone before', async (before) => {
      const branch = branchUnderReview();
      for (const [index, name] of GONE.entries()) {
        branch.startByHand(name);
        await branch.leaves(name, 'changes-requested');
        if (index < before) branch.remove(name);
      }
      branch.failing.wakes = true;
      await branch.pushes(B);
      loses(branch, GONE.slice(before));
      if (before > 0) for (const name of GONE.slice(0, before)) await branch.leaves(name, 'approve');
      await branch.polls();
      for (const name of askedFor(branch, B).slice(before)) await branch.leaves(name, 'approve');
      await branch.polls();
      expect(askedFor(branch, B)).toEqual(['one', 'two', 'three']);
      await branch.pushes(C);
      expect(askedFor(branch, C)).toEqual(['four', 'five']);
    });

    it('tries a start again in the place it has, and starts no other instead', async () => {
      const branch = await fiveGone();
      branch.failing.starts = true;
      await branch.pushes(B);
      branch.failing.starts = false;
      await branch.polls();
      expect(askedFor(branch, B)).toEqual(['one', 'two', 'three']);
    });

    it('leaves nobody out for good when others keep losing their round', async () => {
      const branch = await fiveGone();
      const asked: string[][] = [];
      for (const head of [B, C, D, E, F]) {
        // Turns are told apart by the millisecond.
        await new Promise((resolve) => setTimeout(resolve, 3));
        await branch.pushes(head);
        const names = askedFor(branch, head);
        asked.push(names);
        for (const name of names) if (name === 'four' || name === 'five') await branch.leaves(name, 'changes-requested');
        loses(branch, names);
      }
      for (const names of asked) expect(names).toHaveLength(3);
      for (const [index, names] of asked.slice(1).entries()) expect(new Set([...asked[index]!, ...names])).toEqual(new Set(GONE));
    });

    it('does not count a new reviewer of an earlier commit that is woken', async () => {
      const branch = await fiveGone();
      await branch.pushes(B);
      for (const name of ['one', 'two', 'three']) branch.holder(name)!.state = 'idle';
      await branch.pushes(C);
      expect(askedFor(branch, C).sort()).toEqual([...GONE].sort());
    });

    it('does not count a reviewer started by hand in the place of one that is gone', async () => {
      const branch = await fiveGone();
      for (const name of ['one', 'two', 'three']) {
        branch.startByHand(name);
        await branch.leaves(name, 'approve', B);
      }
      await branch.pushes(B);
      expect(askedFor(branch, B)).toEqual(['four', 'five']);
    });

    it.each(['approve', 'changes-requested'] as const)('counts a new reviewer for the commit it was started for, whichever its review names: %s', async (verdict) => {
      const branch = await fiveGone();
      await branch.pushes(B);
      for (const name of ['one', 'two', 'three']) await branch.leaves(name, verdict, A);
      loses(branch, ['one', 'two', 'three']);
      await branch.polls();
      await branch.pushes(B);
      await branch.pushes(B);
      expect(askedFor(branch, B)).toEqual(['one', 'two', 'three']);
      await branch.pushes(C);
      expect(askedFor(branch, C)).toEqual(verdict === 'approve' ? ['four', 'five'] : ['four', 'five', 'one']);
    });

    it('shows a round that was lost and then left out as one that did start', async () => {
      const branch = await fiveGone();
      await branch.pushes(B);
      loses(branch, ['one', 'two', 'three']);
      await branch.pushes(C);
      expect(askedFor(branch, C)).toEqual(['four', 'five', 'one']);
      expect(branch.shownNotStarted()).toEqual([]);
    });

    it('starts no more for the commit after the daemon has restarted, and the ones left out at the next push', async () => {
      const branch = await fiveGone();
      await branch.pushes(B);
      for (const name of ['one', 'two', 'three']) await branch.leaves(name, 'approve');
      branch.restart();
      await branch.polls();
      expect(askedFor(branch, B)).toEqual(['one', 'two', 'three']);
      await branch.pushes(C);
      expect(askedFor(branch, C)).toEqual(['four', 'five']);
    });

    it('wakes every reviewer still there, beside the three it starts', async () => {
      const branch = await fiveGone();
      const there = ['six', 'seven', 'eight', 'nine'];
      for (const name of there) {
        branch.startByHand(name);
        await branch.leaves(name, 'changes-requested');
      }
      await branch.pushes(B);
      expect(askedFor(branch, B).sort()).toEqual([...there, 'one', 'two', 'three'].sort());
    });
  });
});

describe('a review that lands', () => {
  it('is told as it is kept, under one id while its reviewer edits it, and another for the next round', async () => {
    const branch = branchUnderReview();
    const critic = branch.startByHand('critic');
    await branch.leaves('critic', 'changes-requested');
    await branch.leaves('critic', 'approve');
    await branch.leaves('critic', 'changes-requested');
    await branch.pushes(B);
    expect(branch.landed).toHaveLength(3);
    await branch.leaves('critic', 'approve');

    const [first, second] = branch.kept();
    const review = { sessionId: critic, reviewer: 'critic', implementer: 'implementer', branch: BRANCH };
    expect(branch.landed).toEqual([
      { ...review, id: first!.id, round: 1, verdict: 'changes-requested' },
      { ...review, id: first!.id, round: 1, verdict: 'approve' },
      { ...review, id: first!.id, round: 1, verdict: 'changes-requested' },
      { ...review, id: second!.id, round: 2, verdict: 'approve' },
    ]);
  });

  it('is told though its implementer has left the board, and not again as its reviewer leaves too', async () => {
    const branch = branchUnderReview();
    branch.startByHand('critic');
    branch.leavesBoard('implementer');
    await branch.leaves('critic', 'approve');
    branch.remove('critic');
    expect(branch.landed).toMatchObject([{ reviewer: 'critic', implementer: undefined, round: 1, verdict: 'approve' }]);
  });
});
