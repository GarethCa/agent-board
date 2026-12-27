import { TrackerError } from '@agent-board/tracker';
import { describe, expect, it } from 'vitest';
import { agent, ALL_DAY, pullRequest, setup } from '../../test/notices-setup.ts';
import type { Board } from '../protocol.ts';
import { ASK_AGAIN_MS, LONGEST_RETRY_MS, MAX_ASKED } from './merges.ts';

/** Notices that tell of merges by banner, of agents Ada and Grace. */
async function telling(options: Parameters<typeof setup>[0] = {}) {
  const made = setup({ agents: [agent('a'), agent('b', { name: 'Grace' })], ...options });
  await made.call['notices.setEvent']({ event: 'merged', channels: ['banners'] }, made.caller);
  return made;
}

describe('a pull request merging', () => {
  it('is told of nowhere until the user picks a channel, and not told of late once they do', async () => {
    const { read, call, caller, bodies } = setup();
    await read('a', [pullRequest('open')]);
    await read('a', [pullRequest('merged')]);
    await call['notices.setEvent']({ event: 'merged', channels: ['banners'] }, caller);
    await read('a', [pullRequest('merged')]);
    expect(bodies()).toEqual([]);
  });

  it('is told of once, by the agent whose it is, though two agents have it', async () => {
    const { read, shown } = await telling();
    await read('a', [], [pullRequest('open')]);
    await read('b', [pullRequest('open')]);
    await read('a', [], [pullRequest('merged')]);
    await read('b', [pullRequest('merged')]);
    await read('a', [], [pullRequest('merged')]);
    expect(shown).toMatchObject([{ title: 'Grace’s pull request merged', body: '#12 Fix the login' }]);
  });

  it('is silent when it was merged already as it was first seen', async () => {
    const { read, bodies } = await telling();
    await read('a', [pullRequest('merged')]);
    await read('a', [pullRequest('merged')]);
    expect(bodies()).toEqual([]);
  });

  it('is told of once over a restart, though it merged while no daemon ran', async () => {
    const first = await telling();
    await first.read('a', [pullRequest('draft')]);
    first.close();
    const second = setup({ db: first.db, clock: first.clock });
    await second.read('a', [pullRequest('merged')]);
    second.close();
    const third = setup({ db: first.db, clock: first.clock });
    await third.read('a', [pullRequest('merged')]);
    expect(second.bodies()).toEqual(['#12 Fix the login']);
    expect(third.bodies()).toEqual([]);
  });

  it('is silent as it closes without merging, and told of when it is reopened and merged', async () => {
    const { read, bodies } = await telling();
    await read('a', [pullRequest('open')]);
    await read('a', [pullRequest('closed')]);
    expect(bodies()).toEqual([]);
    await read('a', [pullRequest('open')]);
    await read('a', [pullRequest('merged')]);
    expect(bodies()).toEqual(['#12 Fix the login']);
  });

  it('is told of once though an answer from before it merged comes after', async () => {
    const { read, bodies } = await telling();
    for (const state of ['open', 'merged', 'open', 'merged'] as const) await read('a', [pullRequest(state)]);
    expect(bodies()).toEqual(['#12 Fix the login']);
  });

  it('is told of by the other agent when one is muted, and by none on a muted board', async () => {
    const muted = await telling({ agents: [agent('a', { muted: true }), agent('b', { name: 'Grace' })] });
    await muted.read('a', [pullRequest('open')]);
    await muted.read('b', [], [pullRequest('open')]);
    await muted.read('a', [pullRequest('merged')]);
    expect(muted.shown.map(({ title }) => title)).toEqual(['Grace’s pull request merged']);

    const board = await telling({ boards: [{ id: 'b1', name: 'Work', position: 0, muted: true, pausedAt: null } as unknown as Board] });
    await board.read('a', [pullRequest('open')]);
    await board.read('a', [pullRequest('merged')]);
    expect(board.bodies()).toEqual([]);
  });

  it('waits for quiet hours to end, and is sent then', async () => {
    const { read, call, caller, bodies, settle } = await telling();
    await call['notices.setQuietHours']({ ...ALL_DAY, days: 'every-day' }, caller);
    await read('a', [pullRequest('open')]);
    await read('a', [pullRequest('merged')]);
    expect(bodies()).toEqual([]);
    await call['notices.setQuietHours']({ ...ALL_DAY, days: 'every-day', on: false }, caller);
    await settle();
    expect(bodies()).toEqual(['#12 Fix the login']);
  });
});

describe('a pull request no watched agent has any more', () => {
  /** Ada's, open as last read; GitHub has it in `state` from then on. */
  async function left(state: 'open' | 'merged' | 'closed', options: Parameters<typeof setup>[0] = {}) {
    const github = { now: () => pullRequest(state) as ReturnType<typeof pullRequest> | undefined };
    const made = await telling({ github: () => github.now(), ...options });
    await made.read('a', [pullRequest('open')]);
    return { ...made, github };
  }

  it('is not asked about while an agent has it', async () => {
    const { roundRead, viewed } = await left('merged');
    await roundRead();
    expect(viewed).toEqual([]);
  });

  it('is told of once as it merged and took the worktree with it', async () => {
    const { unwatch, roundRead, shown, viewed } = await left('merged');
    unwatch('a');
    await roundRead();
    await roundRead();
    expect(shown).toMatchObject([{ title: 'Ada’s pull request merged', body: '#12 Fix the login' }]);
    expect(viewed).toEqual(['acme/web#12']);
  });

  it('is told of by the name of its agent, deleted since', async () => {
    const { unwatch, remove, roundRead, shown } = await left('merged');
    unwatch('a');
    await remove('a');
    await roundRead();
    expect(shown.map(({ title }) => title)).toEqual(['Ada’s pull request merged']);
  });

  it('is told of once over a restart, the agent gone or not', async () => {
    const first = await left('open');
    first.close();
    const second = setup({ db: first.db, clock: first.clock, agents: [], github: () => pullRequest('merged') });
    await second.roundRead();
    second.close();
    const third = setup({ db: first.db, clock: first.clock, github: () => pullRequest('merged') });
    await third.roundRead();
    expect(second.shown.map(({ title }) => title)).toEqual(['Ada’s pull request merged']);
    expect(third.bodies()).toEqual([]);
  });

  it('is silent when it closed without merging, and asked about no more', async () => {
    const { unwatch, roundRead, bodies, viewed, clock } = await left('closed');
    unwatch('a');
    await roundRead();
    clock.advance(ASK_AGAIN_MS);
    await roundRead();
    expect(bodies()).toEqual([]);
    expect(viewed).toHaveLength(1);
  });

  it('is silent when its agent is muted, or was as it was last read', async () => {
    const now = await left('merged');
    now.unwatch('a');
    await now.hear(agent('a', { muted: true }));
    await now.roundRead();
    expect(now.bodies()).toEqual([]);

    const before = await left('merged', { agents: [agent('a', { muted: true })] });
    before.unwatch('a');
    await before.remove('a');
    await before.roundRead();
    expect(before.bodies()).toEqual([]);
  });

  it('is told of when a mute or a pause, on as it was found still open, is lifted before it merges', async () => {
    const muted = await left('open');
    muted.unwatch('a');
    await muted.hear(agent('a', { muted: true }));
    await muted.roundRead();
    await muted.hear(agent('a'));
    muted.github.now = () => pullRequest('merged');
    muted.clock.advance(ASK_AGAIN_MS);
    await muted.roundRead();
    expect(muted.bodies()).toEqual(['#12 Fix the login']);

    const boards = [{ id: 'b1', name: 'Work', position: 0, muted: false, pausedAt: '2026-12-23T12:00:00.000Z' as string | null } as unknown as Board];
    const paused = await left('open', { boards });
    paused.unwatch('a');
    await paused.remove('a');
    await paused.roundRead();
    boards[0]!.pausedAt = null;
    paused.github.now = () => pullRequest('merged');
    paused.clock.advance(ASK_AGAIN_MS);
    await paused.roundRead();
    expect(paused.bodies()).toEqual(['#12 Fix the login']);
  });

  it('is asked about again after a while when still open, and forgotten when GitHub has it no more', async () => {
    const { unwatch, roundRead, viewed, clock, github, bodies } = await left('open');
    unwatch('a');
    await roundRead();
    await roundRead();
    expect(viewed).toHaveLength(1);
    clock.advance(ASK_AGAIN_MS);
    github.now = () => undefined;
    await roundRead();
    clock.advance(ASK_AGAIN_MS);
    await roundRead();
    expect(viewed).toHaveLength(2);
    expect(bodies()).toEqual([]);
  });

  it('is asked about less and less often while it can not be read, which is logged once, and told of once it can', async () => {
    const { unwatch, roundRead, bodies, lines, github, viewed, clock } = await left('merged');
    const merged = github.now;
    github.now = () => {
      throw new TrackerError('rejected', 'no access');
    };
    unwatch('a');
    const asked: number[] = [];
    for (let minute = 0; minute <= 91; minute++) {
      const before = viewed.length;
      await roundRead();
      if (viewed.length > before) asked.push(minute);
      clock.advance(60_000);
    }
    expect(asked).toEqual([0, 1, 3, 7, 15, 31, 61, 91]);
    expect(lines).toEqual(['could not read acme/web#12, last seen open: no access']);
    github.now = merged;
    clock.advance(LONGEST_RETRY_MS);
    await roundRead();
    expect(bodies()).toEqual(['#12 Fix the login']);
  });

  it('is not asked about, nor any other, for a while after GitHub could not be reached', async () => {
    let down = true;
    const github = (ref: { number: number }) => {
      if (down) throw new TrackerError('unavailable', 'could not reach GitHub');
      return pullRequest('merged', ref.number);
    };
    const { read, unwatch, roundRead, viewed, clock, lines, shown } = await telling({ github });
    await read('a', [pullRequest('open', 1), pullRequest('open', 2), pullRequest('open', 3)]);
    unwatch('a');
    await roundRead();
    await roundRead();
    expect(viewed).toHaveLength(1);
    clock.advance(60_000);
    await roundRead();
    expect(viewed).toHaveLength(2);
    clock.advance(60_000);
    await roundRead();
    expect(viewed).toHaveLength(2);
    expect(lines).toHaveLength(1);
    down = false;
    clock.advance(LONGEST_RETRY_MS);
    await roundRead();
    expect(shown).toHaveLength(3);
  });

  it('is asked about in one pass at a time, of so many at most, which the next round does not wait for', async () => {
    const answers: (() => void)[] = [];
    const github = (ref: { number: number }) => new Promise<ReturnType<typeof pullRequest>>((resolve) => void answers.push(() => resolve(pullRequest('open', ref.number))));
    const { read, unwatch, roundRead, viewed, settle } = await telling({ github });
    await read('a', Array.from({ length: MAX_ASKED + 2 }, (_, i) => pullRequest('open', i + 1)));
    unwatch('a');
    await roundRead();
    await roundRead();
    expect(viewed).toHaveLength(1);
    for (let i = 0; i < MAX_ASKED; i++) {
      answers[i]!();
      await settle();
    }
    expect(viewed).toHaveLength(MAX_ASKED);
    // The two left over come first in the next.
    await roundRead();
    answers[MAX_ASKED]!();
    await settle();
    expect(new Set(viewed).size).toBe(MAX_ASKED + 2);
  });

  it('is told of once though its repo was renamed while it was open', async () => {
    let state: 'open' | 'merged' = 'open';
    const renamed = () => pullRequest(state, 12, 'Acme/site');
    const { read, roundRead, shown, viewed, clock } = await telling({ github: renamed });
    await read('a', [pullRequest('open')]);
    await read('a', [renamed()]);
    await roundRead();
    expect(viewed).toEqual(['acme/web#12']);
    state = 'merged';
    await read('a', [renamed()]);
    clock.advance(ASK_AGAIN_MS);
    await roundRead();
    expect(shown).toHaveLength(1);
    expect(viewed).toHaveLength(1);

    // And with no agent that has it, by the agent it was last seen with.
    const gone = await telling({ github: () => pullRequest('merged', 12, 'Acme/site') });
    await gone.read('a', [pullRequest('open')]);
    gone.unwatch('a');
    await gone.roundRead();
    gone.clock.advance(ASK_AGAIN_MS);
    await gone.roundRead();
    expect(gone.shown.map(({ title }) => title)).toEqual(['Ada’s pull request merged']);
  });
});
