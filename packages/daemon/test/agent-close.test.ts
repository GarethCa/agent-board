// One close for every agent: its helpers, then its reviewers, then itself; unsaved work judged one way.
import { describe, expect, it, vi } from 'vitest';
import { createAgentCloser, type CloseHow } from '../src/agent-close.ts';
import { AGENT_ERROR, type Agent } from '../src/protocol.ts';

/** An agent as the closer reads it, owning its worktree unless told. */
const agent = (sessionId: string, fields: Partial<Agent> = {}): Agent =>
  ({
    sessionId,
    name: sessionId,
    huddle: null,
    reviewOf: null,
    endedAt: null,
    ownsWorktree: true,
    repoRoot: '/repo',
    worktree: `/worktrees/${sessionId}`,
    ownedBranch: sessionId,
    ...fields,
  }) as Agent;

/**
 * A board of `agents`, `reviewers` by the agent they review, and the unsaved work each holds: `running` while it runs,
 * `ended` once it has stopped (what it writes as it stops). Every stop and delete is written to `calls`.
 */
function board(
  agents: Agent[],
  options: { reviewers?: Record<string, string[]>; running?: Record<string, string>; ended?: Record<string, string>; left?: Record<string, string>; inside?: string; look?: () => Promise<void>; waitMs?: number; onDelete?: (sessionId: string) => void } = {},
) {
  const live = new Map(agents.map((each) => [each.sessionId, each]));
  const calls: string[] = [];
  const logged: string[] = [];
  const reviewers = options.reviewers ?? {};
  /** The deletes other closes have under way. */
  const deletes = new Map<string, Promise<void>>();
  /** The worktrees no longer on disk. */
  const removed = new Set<string>();
  /**
   * A delete of `sessionId` that another close asked for: `gone` ends it with the agent off the board, and its worktree
   * too unless `keeping` it, `failed` with it there, its worktree gone if that is
   * `taking` it.
   */
  const elsewhere = (sessionId: string) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    deletes.set(sessionId, promise);
    const over = () => {
      deletes.delete(sessionId);
      resolve();
    };
    return {
      gone: (keeping = false) => {
        if (!keeping) removed.add(`/worktrees/${sessionId}`);
        live.delete(sessionId);
        over();
      },
      failed: (taking = false) => {
        if (taking) removed.add(`/worktrees/${sessionId}`);
        over();
      },
    };
  };
  /** As the agents host's: after another delete of it, which may have done its work, then the look its caller gave it. */
  const deleteIt: Parameters<typeof createAgentCloser>[0]['agents']['delete'] = async (sessionId, _why, force, keepWorktree = false, keepBranch = false, lookNow) => {
    const before = deletes.get(sessionId);
    await before;
    if (before !== undefined && !live.has(sessionId)) return;
    if (!live.has(sessionId)) throw new Error(`no agent ${sessionId}`);
    const keep = (await lookNow?.()) ?? { worktree: keepWorktree, branch: keepBranch };
    if (!live.has(sessionId)) return;
    calls.push(`delete ${sessionId}${force ? ' forced' : ''}${keep.worktree ? ' keeping its worktree' : ''}${keep.branch ? ' and branch' : ''}`);
    live.delete(sessionId);
    options.onDelete?.(sessionId);
  };
  const closer = createAgentCloser({
    agents: {
      get: (sessionId) => live.get(sessionId),
      list: () => [...live.values()],
      deleteOver: (sessionId) => deletes.get(sessionId),
      leftOf: async (sessionId) => {
        const why = options.left?.[sessionId];
        return why === undefined ? undefined : { path: `/worktrees/.removing/${sessionId}`, why };
      },
      stop: async (sessionId) => {
        calls.push(`stop ${sessionId}`);
        live.set(sessionId, { ...live.get(sessionId)!, endedAt: 'now' });
      },
      delete: deleteIt,
    },
    reviews: {
      reviewersOf: (sessionId) => (reviewers[sessionId] ?? []).filter((id) => live.has(id)),
      // As the reviews host's: its reviewers go first, forced, then the agent.
      deleteAgent: async (sessionId, why, remove, _reviewers, lookNow) => {
        for (const reviewer of reviewers[sessionId] ?? []) {
          if (live.has(reviewer)) await deleteIt(reviewer, why, true, false, false, () => lookNow(reviewer));
        }
        return remove();
      },
    },
    unsaved: async (each) => {
      if (options.look !== undefined) {
        calls.push(`look ${each.sessionId}`);
        await options.look();
      }
      return each.endedAt === null ? options.running?.[each.sessionId] : (options.ended?.[each.sessionId] ?? options.running?.[each.sessionId]);
    },
    noneInside: async (_repoRoot, worktree) => {
      if (worktree === `/worktrees/${options.inside}`) throw new Error('one is inside it');
    },
    isThere: (worktree) => !removed.has(worktree),
    ...(options.waitMs === undefined ? {} : { waitMs: options.waitMs }),
    log: (line) => void logged.push(line),
  });
  return { closer, calls, logged, elsewhere, left: () => [...live.keys()] };
}

const close: CloseHow = { why: 'a close', ends: true, unsaved: 'keep' };

describe('closing an agent', () => {
  it('refuses, or keeps the folder, when its cleaned-up worktree could not be put back', async () => {
    const why = 'it could not be put back';
    const { closer, left } = board([agent('impl', { ownsWorktree: false })], { left: { impl: why } });
    await expect(closer.closeAgent('impl', { why: 'a delete', unsaved: 'refuse' })).rejects.toThrow(why);
    expect(left()).toEqual(['impl']);
    await expect(closer.closeAgent('impl', close)).resolves.toEqual({ worktree: '/worktrees/.removing/impl', branch: 'impl', why });
    expect(left()).toEqual([]);
  });

  it('keeps its worktree and branch when they hold unsaved work, and says so: the agent goes', async () => {
    const { closer, calls, left } = board([agent('impl')], { running: { impl: 'its worktree has uncommitted changes' } });
    await expect(closer.closeAgent('impl', close)).resolves.toEqual({
      worktree: '/worktrees/impl',
      branch: 'impl',
      why: 'its worktree has uncommitted changes',
    });
    expect(calls).toEqual(['stop impl', 'delete impl forced keeping its worktree and branch']);
    expect(left()).toEqual([]);
  });

  it('ends it before it looks: what it writes as it stops keeps its worktree too', async () => {
    const { closer, calls } = board([agent('impl')], { ended: { impl: 'its worktree has uncommitted changes' } });
    await expect(closer.closeAgent('impl', close)).resolves.toMatchObject({ why: 'its worktree has uncommitted changes' });
    expect(calls).toEqual(['stop impl', 'delete impl forced keeping its worktree and branch']);
  });

  it('takes its worktree and branch when they hold nothing unsaved', async () => {
    const { closer, calls } = board([agent('impl')]);
    await expect(closer.closeAgent('impl', close)).resolves.toBeNull();
    expect(calls).toEqual(['stop impl', 'delete impl forced']);
  });

  it('closes an agent once when asked twice at the same time: the second waits, and finds it gone', async () => {
    let looked = () => {};
    let go = () => {};
    const looking = new Promise<void>((resolve) => (looked = resolve));
    const held = new Promise<void>((resolve) => (go = resolve));
    const { closer, calls, left } = board([agent('impl')], {
      look: () => {
        looked();
        return held;
      },
    });
    const how: CloseHow = { why: 'its job is done', unsaved: 'refuse' };
    const first = closer.closeAgent('impl', how);
    await looking;
    const second = closer.closeAgent('impl', how).catch((error: Error) => error.message);
    go();
    await expect(first).resolves.toBeNull();
    await expect(second).resolves.toBe('no agent impl');
    expect(calls).toEqual(['look impl', 'look impl', 'delete impl forced']);
    expect(left()).toEqual([]);
  });

  it('deletes an agent, forced, though a close before it hangs as it looks for unsaved work', async () => {
    const { closer, calls, logged, left } = board([agent('impl')], { look: () => new Promise(() => {}), waitMs: 20 });
    void closer.closeAgent('impl', { why: 'its job is done', unsaved: 'refuse' });
    await expect(closer.closeAgent('impl', { why: 'a delete', unsaved: 'lose' })).resolves.toBeNull();
    expect(calls).toEqual(['look impl', 'delete impl forced']);
    expect(logged).toEqual(['closing impl though its close before this one was not over after 0.02 s']);
    expect(left()).toEqual([]);
  });

  describe('while another close deletes one of its agents', () => {
    const how: CloseHow = { why: 'a delete', unsaved: 'refuse' };
    const huddle = [agent('chat'), agent('builder', { huddle: 'chat' })];
    const settled = () => new Promise((resolve) => setImmediate(resolve));

    it('waits for that delete before it looks at the agent, and goes on without it', async () => {
      const { closer, calls, elsewhere, left } = board(huddle, { look: async () => {} });
      const other = elsewhere('builder');
      const closed = closer.closeAgent('chat', how);
      await settled();
      expect(calls).toEqual([]);
      other.gone();
      await expect(closed).resolves.toBeNull();
      expect(calls.filter((call) => !call.startsWith('look chat'))).toEqual(['delete chat forced']);
      expect(left()).toEqual([]);
    });

    it('looks for itself once that delete has failed: unsaved work refuses it', async () => {
      const { closer, elsewhere, left } = board(huddle, { running: { builder: 'its worktree has uncommitted changes' } });
      const other = elsewhere('builder');
      const closed = closer.closeAgent('chat', how);
      other.failed();
      await expect(closed).rejects.toMatchObject({ sessionId: 'builder', reason: 'its worktree has uncommitted changes' });
      expect(left()).toEqual(['chat', 'builder']);
    });

    it('takes no answer from a worktree that went as it looked', async () => {
      let look = async () => {};
      const { closer, elsewhere, left } = board(huddle, { look: () => look() });
      look = async () => {
        look = async () => {};
        const other = elsewhere('builder');
        setImmediate(other.gone);
        throw new Error('could not check it for changes');
      };
      await expect(closer.closeAgent('chat', how)).resolves.toBeNull();
      expect(left()).toEqual([]);
    });

    it('still refuses when it could not look and no delete was the reason', async () => {
      const { closer, left } = board(huddle, {
        look: async () => {
          throw new Error('could not check it for changes');
        },
      });
      await expect(closer.closeAgent('chat', how)).rejects.toThrow('could not check it for changes');
      expect(left()).toEqual(['chat', 'builder']);
    });

    it('is closed, not refused, and keeps no worktree, when that delete takes the agent itself', async () => {
      for (const each of [how, close]) {
        const { closer, calls, elsewhere, left } = board([agent('impl')], { running: { impl: 'its worktree has uncommitted changes' } });
        const other = elsewhere('impl');
        const closed = closer.closeAgent('impl', each);
        await settled();
        other.gone();
        await expect(closed).resolves.toBeNull();
        expect(calls.filter((call) => call.startsWith('delete'))).toEqual([]);
        expect(left()).toEqual([]);
      }
    });

    describe('begun after this close looked', () => {
      const dirty = 'its worktree has uncommitted changes';
      /**
       * An implementer closed as `each` says, of which another close's delete begins as its reviewer goes. Resolves once
       * this close waits for it.
       */
      const met = async (each: CloseHow, running: Record<string, string>) => {
        let other!: ReturnType<ReturnType<typeof board>['elsewhere']>;
        const on = board([agent('impl'), agent('review', { reviewOf: 'impl' })], {
          reviewers: { impl: ['review'] },
          running,
          onDelete: (sessionId) => {
            if (sessionId === 'review') other = on.elsewhere('impl');
          },
        });
        const closed = on.closer.closeAgent('impl', each);
        closed.catch(() => {});
        await vi.waitFor(() => expect(on.left()).toEqual(['impl']));
        await settled();
        return { ...on, closed, other };
      };

      it('keeps, with a close that keeps, what was written while it waited for a delete that failed', async () => {
        const running: Record<string, string> = {};
        const { closed, other, calls } = await met(close, running);
        running.impl = dirty;
        other.failed();
        await expect(closed).resolves.toEqual({ worktree: '/worktrees/impl', branch: 'impl', why: dirty });
        expect(calls.at(-1)).toBe('delete impl forced keeping its worktree and branch');
      });

      it('says what it kept as that is once that delete has failed: the branch, its worktree gone', async () => {
        const running: Record<string, string> = { impl: dirty };
        const { closed, other, calls } = await met(close, running);
        const why = 'its branch impl has 1 commit no other branch has';
        running.impl = why;
        other.failed(true);
        await expect(closed).resolves.toEqual({ worktree: '/worktrees/impl', branch: 'impl', why });
        expect(calls.at(-1)).toBe('delete impl forced keeping its worktree and branch');
      });

      it('refuses, whether it ends its agent or not, for what was written meanwhile', async () => {
        for (const each of [how, { ...how, ends: true }]) {
          const running: Record<string, string> = {};
          const { closed, other, left } = await met(each, running);
          running.impl = dirty;
          other.failed();
          await expect(closed).rejects.toMatchObject({ sessionId: 'impl', reason: dirty });
          expect(left()).toEqual(['impl']);
        }
      });

      it('goes, work and all, when it was forced', async () => {
        const running: Record<string, string> = {};
        const { closed, other, left } = await met({ ...how, unsaved: 'lose' }, running);
        running.impl = dirty;
        other.failed();
        await expect(closed).resolves.toBeNull();
        expect(left()).toEqual([]);
      });

      it('says it kept a worktree only when that delete left it', async () => {
        const taken = await met(close, { impl: dirty });
        taken.other.gone();
        await expect(taken.closed).resolves.toBeNull();
        expect(taken.logged.join()).not.toContain('kept');
        const kept = await met(close, { impl: dirty });
        kept.other.gone(true);
        await expect(kept.closed).resolves.toEqual({ worktree: '/worktrees/impl', branch: 'impl', why: dirty });
      });
    });

    it('is no failure when its last look fails because another delete, tired of waiting for it, took the agent', async () => {
      let looks = 0;
      const { closer, elsewhere, left } = board([agent('impl')], {
        look: async () => {
          looks += 1;
          if (looks === 1) return;
          elsewhere('impl').gone();
          throw new Error('could not check it for changes');
        },
      });
      await expect(closer.closeAgent('impl', how)).resolves.toBeNull();
      expect(looks).toBe(2);
      expect(left()).toEqual([]);
    });

    it('does not say it kept a worktree that another delete took while its own hung', async () => {
      const { closer, elsewhere, logged } = board([agent('impl')], {
        running: { impl: 'its worktree has uncommitted changes' },
        onDelete: () => elsewhere('impl').gone(),
      });
      await expect(closer.closeAgent('impl', close)).resolves.toBeNull();
      expect(logged.join()).not.toContain('kept');
    });

    it('looks again at a reviewer it checks, before that goes', async () => {
      const running: Record<string, string> = {};
      const reviewed = [agent('impl'), agent('first', { reviewOf: 'impl' }), agent('second', { reviewOf: 'impl' })];
      const checked: string[] = [];
      const { closer, elsewhere, left } = board(reviewed, {
        reviewers: { impl: ['first', 'second'] },
        running,
        onDelete: () => {
          checked.length = 0;
          const other = elsewhere('second');
          setImmediate(() => {
            running.second = 'its worktree has uncommitted changes';
            other.failed();
          });
        },
      });
      const closed = closer.closeAgent('impl', { ...how, checkReviewers: true, recheck: (now) => void checked.push(now.sessionId) });
      await expect(closed).rejects.toMatchObject({ sessionId: 'second' });
      expect(left()).toEqual(['impl', 'second']);
      expect(checked).toEqual([]);
    });

    it('says so when it was to keep a worktree that the delete took, its own or a helper’s, once every agent has gone', async () => {
      const keeping: CloseHow = { ...how, keep: { worktree: true, branch: true }, helpers: 'as-agent' };
      for (const taken of ['chat', 'builder']) {
        const { closer, elsewhere, left } = board(huddle);
        const other = elsewhere(taken);
        const closed = closer.closeAgent('chat', keeping);
        closed.catch(() => {});
        await settled();
        other.gone();
        await expect(closed).rejects.toThrow(`${taken} is closed, but another close had begun to delete its worktree, so it could not be kept`);
        expect(left()).toEqual([]);
      }
      const { closer, elsewhere } = board(huddle);
      const other = elsewhere('builder');
      const closed = closer.closeAgent('chat', keeping);
      other.gone(true);
      await expect(closed).resolves.toBeNull();
    });

    it('answers what an agent would lose only once that delete is over', async () => {
      const { closer, elsewhere } = board([agent('impl')], { running: { impl: 'its worktree has uncommitted changes' } });
      const other = elsewhere('impl');
      const unsaved = closer.unsaved(agent('impl'));
      other.gone();
      await expect(unsaved).resolves.toBeUndefined();
      const stays = board([agent('impl')], { running: { impl: 'its worktree has uncommitted changes' } });
      await expect(stays.closer.unsaved(agent('impl'))).resolves.toBe('its worktree has uncommitted changes');
    });
  });

  it('closes an agent asked for again after a close that was refused', async () => {
    const running: Record<string, string> = { impl: 'its worktree has uncommitted changes' };
    const { closer, left } = board([agent('impl')], { running });
    const refused = closer.closeAgent('impl', { why: 'its job is done', unsaved: 'refuse' }).catch((error: Error) => error.message);
    const forced = closer.closeAgent('impl', { why: 'a delete', unsaved: 'lose' });
    await expect(refused).resolves.toBe('impl: its worktree has uncommitted changes');
    await expect(forced).resolves.toBeNull();
    expect(left()).toEqual([]);
  });

  it("closes a huddle's helpers first, then its reviewers, then the chat", async () => {
    const { closer, calls, left } = board(
      [agent('chat'), agent('builder', { huddle: 'chat' }), agent('review', { huddle: 'chat', reviewOf: 'chat' }), agent('loose')],
      { reviewers: { chat: ['review'], builder: ['builder-review'] } },
    );
    await closer.closeAgent('chat', close);
    expect(calls).toEqual(['stop builder', 'delete builder forced', 'stop chat', 'delete review forced', 'delete chat forced']);
    expect(left()).toEqual(['loose']);
  });

  it('closes none of a huddle while a helper holds unsaved work, whether it had it running or wrote it as it stopped', async () => {
    for (const unsaved of [{ running: { builder: 'its worktree has uncommitted changes' } }, { ended: { builder: 'its worktree has uncommitted changes' } }]) {
      const { closer, calls, left } = board([agent('chat'), agent('builder', { huddle: 'chat' })], unsaved);
      const refusal = await closer.closeAgent('chat', close).catch((error: unknown) => error);
      expect(refusal).toMatchObject({ code: AGENT_ERROR.unsavedWork, message: 'builder: its worktree has uncommitted changes', sessionId: 'builder' });
      expect(calls.filter((call) => call.startsWith('delete'))).toEqual([]);
      expect(left()).toEqual(['chat', 'builder']);
    }
  });

  it('refuses, ended, when the close says unsaved work refuses it, as a crew does: work it had running, or wrote as it stopped', async () => {
    for (const unsaved of [{ running: { impl: 'its worktree has uncommitted changes' } }, { ended: { impl: 'its worktree has uncommitted changes' } }]) {
      const { closer, calls, left } = board([agent('impl')], unsaved);
      await expect(closer.closeAgent('impl', { ...close, unsaved: 'refuse' })).rejects.toMatchObject({ sessionId: 'impl', reason: 'its worktree has uncommitted changes' });
      expect(calls).toEqual(['stop impl']);
      expect(left()).toEqual(['impl']);
    }
  });

  it('ends the agent and keeps its work with keep, though the close leaves out ends', async () => {
    const { closer, calls } = board([agent('impl')], { running: { impl: 'its worktree has uncommitted changes' } });
    await expect(closer.closeAgent('impl', { why: 'a close', unsaved: 'keep' })).resolves.toMatchObject({ why: 'its worktree has uncommitted changes' });
    expect(calls).toEqual(['stop impl', 'delete impl forced keeping its worktree and branch']);
  });

  it('never looks at an agent that owns no worktree: it takes nothing of the user’s', async () => {
    const { closer, calls } = board([agent('adopted', { ownsWorktree: false })], { running: { adopted: 'its worktree has uncommitted changes' } });
    await expect(closer.closeAgent('adopted', { ...close, unsaved: 'refuse' })).resolves.toBeNull();
    expect(calls).toEqual(['stop adopted', 'delete adopted forced']);
  });

  it('deletes with the worktree and branch the merge gate judged, after helpers that are clean', async () => {
    const gate: CloseHow = { why: 'the gate', ends: true, unsaved: 'lose', keep: { worktree: true, branch: false } };
    const { closer, calls } = board([agent('chat', { endedAt: 'then' }), agent('builder', { huddle: 'chat' })]);
    await expect(closer.closeAgent('chat', gate)).resolves.toBeNull();
    expect(calls).toEqual(['stop builder', 'delete builder forced', 'delete chat forced keeping its worktree']);
    const held = board([agent('chat'), agent('builder', { huddle: 'chat' })], { running: { builder: 'its worktree has uncommitted changes' } });
    await expect(held.closer.closeAgent('chat', gate)).rejects.toMatchObject({ sessionId: 'builder' });
    expect(held.left()).toEqual(['chat', 'builder']);
  });
});

describe('deleting an agent', () => {
  const remove: CloseHow = { why: 'a delete', unsaved: 'refuse' };

  it('refuses, forced too, while another worktree is inside one that would go, and leaves every one running', async () => {
    for (const inside of ['chat', 'builder', 'review', 'builder-review']) {
      for (const how of [remove, { ...remove, unsaved: 'lose' }, { ...remove, ends: true }] as const) {
        const { closer, calls } = board([agent('chat'), agent('builder', { huddle: 'chat' }), agent('review', { reviewOf: 'chat' }), agent('builder-review', { reviewOf: 'builder' })], {
          reviewers: { chat: ['review'], builder: ['builder-review'] },
          inside,
        });
        await expect(closer.closeAgent('chat', how)).rejects.toThrow(`${inside}: one is inside it`);
        expect(calls).toEqual([]);
      }
    }
  });

  it('goes with another worktree inside its own when it keeps its own', async () => {
    for (const how of [{ ...remove, keep: { worktree: true, branch: true } }, { ...remove, unsaved: 'keep' }] as const) {
      const { closer, left } = board([agent('chat')], { inside: 'chat', running: { chat: 'one is inside it' } });
      await closer.closeAgent('chat', how);
      expect(left()).toEqual([]);
    }
  });

  it('refuses while it, a helper, or with checkReviewers a reviewer holds unsaved work, and leaves every one running', async () => {
    for (const [holder, how] of [
      ['chat', remove],
      ['builder', remove],
      ['review', { ...remove, checkReviewers: true }],
    ] as const) {
      const { closer, calls, left } = board([agent('chat'), agent('builder', { huddle: 'chat' }), agent('review', { reviewOf: 'chat' })], {
        reviewers: { chat: ['review'] },
        running: { [holder]: 'its worktree has uncommitted changes' },
      });
      await expect(closer.closeAgent('chat', how)).rejects.toMatchObject({ code: AGENT_ERROR.unsavedWork, message: `${holder}: its worktree has uncommitted changes` });
      expect(calls).toEqual([]);
      expect(left()).toEqual(['chat', 'builder', 'review']);
    }
  });

  it('looks again just before the kill: work written while its helpers went refuses it, and the chat stays', async () => {
    const running: Record<string, string> = {};
    const { closer, calls, left } = board([agent('chat'), agent('builder', { huddle: 'chat' })], {
      running,
      onDelete: (sessionId) => {
        if (sessionId === 'builder') running.chat = 'its worktree has uncommitted changes';
      },
    });
    await expect(closer.closeAgent('chat', remove)).rejects.toMatchObject({ sessionId: 'chat' });
    expect(calls).toEqual(['delete builder forced']);
    expect(left()).toEqual(['chat']);
  });

  it("looks again at a helper's reviewers just before the helper goes: one that turns dirty after the first look refuses, and nothing goes", async () => {
    let looks = 0;
    const running = {
      get 'builder-review'() {
        looks += 1;
        return looks > 1 ? 'its worktree has uncommitted changes' : undefined;
      },
    } as Record<string, string>;
    const { closer, calls, left } = board([agent('chat'), agent('builder', { huddle: 'chat' }), agent('builder-review', { reviewOf: 'builder' })], {
      reviewers: { builder: ['builder-review'] },
      running,
    });
    await expect(closer.closeAgent('chat', { ...remove, checkReviewers: true })).rejects.toMatchObject({ sessionId: 'builder-review' });
    expect(calls).toEqual([]);
    expect(left()).toEqual(['chat', 'builder', 'builder-review']);
  });

  it('kills each as it goes, never ending it first, and takes a reviewer with unsaved work unless asked to check it', async () => {
    const { closer, calls } = board([agent('chat'), agent('builder', { huddle: 'chat' }), agent('review', { reviewOf: 'chat' })], {
      reviewers: { chat: ['review'] },
      running: { review: 'its worktree has uncommitted changes' },
    });
    await closer.closeAgent('chat', remove);
    expect(calls).toEqual(['delete builder forced', 'delete review forced', 'delete chat forced']);
  });

  it("goes, helpers and all, without a look when the user forces it, or keeps every worktree when the user keeps its own", async () => {
    const unsaved = { running: { chat: 'x', builder: 'y' } };
    const forced = board([agent('chat'), agent('builder', { huddle: 'chat' })], unsaved);
    await forced.closer.closeAgent('chat', { why: 'forced', unsaved: 'lose', helpers: 'as-agent' });
    expect(forced.calls).toEqual(['delete builder forced', 'delete chat forced']);
    const kept = board([agent('chat'), agent('builder', { huddle: 'chat' })], unsaved);
    await kept.closer.closeAgent('chat', { why: 'kept', unsaved: 'refuse', keep: { worktree: true, branch: true }, helpers: 'as-agent' });
    expect(kept.calls).toEqual(['delete builder forced keeping its worktree and branch', 'delete chat forced keeping its worktree and branch']);
  });

  it('refuses an agent that is not there', async () => {
    const { closer } = board([]);
    await expect(closer.closeAgent('gone', remove)).rejects.toThrow(/no agent gone/);
  });
});
