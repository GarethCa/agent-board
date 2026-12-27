import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_ERROR, type Agent, type AgentState, type Board, type DaemonEvent, type DaemonSettings, type NoticeChannel } from '@agent-board/daemon/protocol';
import { DaemonRpcError } from '@agent-board/daemon/client';
import type { AgentAlerts } from './alerts';
import { followAgents, type FollowedLink } from './follow-agents';

const agent = (sessionId: string, state: AgentState) => ({ sessionId, state }) as Agent;

const BOARDS = [{ id: 'brd_1', name: 'Website', muted: true }] as Board[];

const SETTINGS = { needsYouShows: 'explicit', notifications: true, notifyInFront: false } as DaemonSettings;

/**
 * A daemon link whose `agent.list` answers from `listings` in turn (an Error rejects), its `settings.get` with
 * `SETTINGS`, its `boards.list` with `BOARDS`, its `boards.summary` with `shown` the board open, and that connects on a call when it is not connected, as the real link does. `calls` are its listings.
 */
function fakeLink(listings: (Agent[] | Error)[], shown = { id: 'brd_1' }, tooOld = false) {
  const events = new Set<(event: DaemonEvent) => void>();
  const connected = new Set<() => void>();
  const disconnected = new Set<() => void>();
  let up = false;
  const calls: string[] = [];
  /** How each `notices.get` asked for banners. */
  const asked: unknown[] = [];
  /** The channels each `notices.get` answers with, and what happens just before it does. */
  const answers = { channels: [] as NoticeChannel[], before: () => {} };
  const link: FollowedLink = {
    call: (async (method: string, params: unknown) => {
      if (method === 'settings.get') return SETTINGS;
      if (method === 'boards.list') return BOARDS;
      if (method === 'boards.summary') return [{ id: 'brd_1', open: shown.id === 'brd_1' }, { id: 'brd_2', open: shown.id === 'brd_2' }];
      if (method === 'notices.get') {
        if (tooOld) throw new DaemonRpcError(RPC_ERROR.methodNotFound, 'unknown method');
        asked.push((params as { banners?: string }).banners);
        answers.before();
        return { channels: answers.channels };
      }
      calls.push(method);
      if (!up) {
        up = true;
        for (const listener of connected) listener();
      }
      const next = listings.shift();
      if (next === undefined) throw new Error('no listing left');
      if (next instanceof Error) throw next;
      return next;
    }) as FollowedLink['call'],
    onEvent: (listener) => (events.add(listener), () => events.delete(listener)),
    onConnected: (listener) => (connected.add(listener), () => connected.delete(listener)),
    onDisconnected: (listener) => (disconnected.add(listener), () => disconnected.delete(listener)),
  };
  return {
    link,
    calls,
    asked,
    answers,
    emit: (event: DaemonEvent) => events.forEach((listener) => listener(event)),
    drop() {
      up = false;
      disconnected.forEach((listener) => listener());
    },
  };
}

function recordingAlerts() {
  const log: unknown[] = [];
  /** The boards each listing came with. */
  const boards: (readonly Board[] | undefined)[] = [];
  /** Whether each listing said the daemon decides. */
  const decides: (boolean | undefined)[] = [];
  const alerts: AgentAlerts = {
    reset: (agents, settings, listed, boardShown, daemonDecides) => {
      decides.push(daemonDecides);
      boards.push(listed);
      log.push(['reset', agents.map((a) => a.sessionId), settings?.needsYouShows, boardShown]);
    },
    show: (notification) => log.push(['show', notification.title]),
    updated: (a) => log.push(['updated', a.sessionId]),
    removed: (sessionId) => log.push(['removed', sessionId]),
    settingsChanged: (settings) => log.push(['settings', settings.needsYouShows]),
    boardsChanged: (changed) => log.push(['boards', changed.map((board) => board.name)]),
    boardShownChanged: (boardId) => log.push(['shown', boardId]),
  };
  return { alerts, log, boards, decides };
}

const RETRY = [100, 200, 400];

describe('following the agents', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('lists the agents and reads the settings and boards once at start, then follows their events', async () => {
    const { link, calls, emit } = fakeLink([[agent('a', 'idle')]]);
    const { alerts, log, boards } = recordingAlerts();

    followAgents(link, alerts, RETRY);
    await vi.runAllTimersAsync();
    emit({ type: 'agent.updated', agent: agent('a', 'waiting') });
    emit({ type: 'agent.removed', sessionId: 'a', boardId: 'brd_test' });
    emit({ type: 'settings.updated', settings: { ...SETTINGS, needsYouShows: 'turns' } });
    emit({ type: 'boards.changed', boards: [{ ...BOARDS[0]!, name: 'Site' }] });
    await vi.runAllTimersAsync();

    // One listing, though the call that made it also connected the link.
    expect(calls).toEqual(['agent.list']);
    expect(boards).toEqual([BOARDS]);
    expect(log).toEqual([
      ['reset', ['a'], 'explicit', 'brd_1'],
      ['updated', 'a'],
      ['removed', 'a'],
      ['settings', 'turns'],
      ['boards', ['Site']],
      ['shown', 'brd_1'],
    ]);
  });

  it('reads the board shown again as the boards change, as when the board shown is deleted', async () => {
    const shown = { id: 'brd_2' };
    const { link, emit } = fakeLink([[agent('a', 'idle')]], shown);
    const { alerts, log } = recordingAlerts();

    followAgents(link, alerts, RETRY);
    await vi.runAllTimersAsync();
    // The daemon falls back to the first board as the shown one goes.
    shown.id = 'brd_1';
    emit({ type: 'boards.changed', boards: BOARDS });
    await vi.runAllTimersAsync();

    expect(log).toEqual([
      ['reset', ['a'], 'explicit', 'brd_2'],
      ['boards', ['Website']],
      ['shown', 'brd_1'],
    ]);
  });

  it('retries a failed listing, backing off, until one succeeds', async () => {
    const { link, calls } = fakeLink([new Error('down'), new Error('down'), [agent('a', 'idle')]]);
    const { alerts, log } = recordingAlerts();

    followAgents(link, alerts, RETRY);
    await vi.advanceTimersByTimeAsync(99);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(200);

    expect(calls).toHaveLength(3);
    expect(log).toEqual([['reset', ['a'], 'explicit', 'brd_1']]);
  });

  it('reconnects after a drop, without waiting for anything else to call, and lists the agents again', async () => {
    const { link, calls, drop } = fakeLink([[agent('a', 'idle')], [agent('a', 'waiting'), agent('b', 'idle')]]);
    const { alerts, log } = recordingAlerts();
    followAgents(link, alerts, RETRY);
    await vi.runAllTimersAsync();

    drop();
    await vi.advanceTimersByTimeAsync(100);

    expect(calls).toEqual(['agent.list', 'agent.list']);
    expect(log).toEqual([['reset', ['a'], 'explicit', 'brd_1'], ['reset', ['a', 'b'], 'explicit', 'brd_1']]);
  });

  it('lists the agents again when something else reconnects the link first', async () => {
    const { link, calls, drop } = fakeLink([[agent('a', 'idle')], [agent('a', 'done')], []]);
    const { alerts, log } = recordingAlerts();
    followAgents(link, alerts, RETRY);
    await vi.runAllTimersAsync();
    drop();

    // The renderer calls before the retry is due: the new connection is listed at once, and the retry is not needed.
    await link.call('agent.list');
    await vi.runAllTimersAsync();

    expect(calls).toEqual(['agent.list', 'agent.list', 'agent.list']);
    expect(log).toEqual([['reset', ['a'], 'explicit', 'brd_1'], ['reset', ['a'], 'explicit', 'brd_1']]);
  });

  it('stops retrying once stopped', async () => {
    const { link, calls } = fakeLink([new Error('closed')]);
    const { alerts } = recordingAlerts();

    const stop = followAgents(link, alerts, RETRY);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(calls).toHaveLength(1);
  });

  it('keeps retrying at the longest delay', async () => {
    const { link, calls } = fakeLink(Array.from({ length: 6 }, () => new Error('down')));
    const { alerts } = recordingAlerts();

    followAgents(link, alerts, RETRY);
    await vi.advanceTimersByTimeAsync(100 + 200 + 400 + 400 + 400);

    expect(calls).toHaveLength(6);
  });

  it('asks for the daemon\'s banners on every connection, and shows each it sends', async () => {
    const { link, asked, emit, drop } = fakeLink([[], []]);
    const { alerts, log, decides } = recordingAlerts();

    followAgents(link, alerts, RETRY);
    await vi.runAllTimersAsync();
    emit({ type: 'notice.show', id: 'n1', notification: { sessionId: 'a', kind: 'flagged', name: 'Ada', title: 'Ada needs you', body: 'Look' } });
    drop();
    await vi.runAllTimersAsync();

    expect(asked).toEqual(['by-switch', 'by-switch']);
    expect(decides).toEqual([true, true]);
    expect(log).toContainEqual(['show', 'Ada needs you']);
  });

  it('gives what the channels are now on every connection and update, but no answer that an update overtook', async () => {
    const channels = (...ids: string[]) => ids.map((id) => ({ id }) as NoticeChannel);
    const updated = (...ids: string[]) => ({ type: 'notices.updated', notices: { channels: channels(...ids) } }) as DaemonEvent;
    const { link, emit, drop, answers } = fakeLink([[], []]);
    const seen: string[][] = [];
    const watch = { seen: (now: readonly NoticeChannel[]) => void seen.push(now.map(({ id }) => id)) };

    answers.channels = channels('a');
    followAgents(link, recordingAlerts().alerts, RETRY, watch);
    await vi.runAllTimersAsync();
    emit(updated('a', 'b'));
    expect(seen).toEqual([['a'], ['a', 'b']]);

    drop();
    await vi.advanceTimersByTimeAsync(99);
    answers.before = () => emit(updated('c'));
    await vi.runAllTimersAsync();
    expect(seen).toEqual([['a'], ['a', 'b'], ['c']]);
  });

  it('asks for them by the switch', async () => {
    const { link, asked } = fakeLink([[]]);

    followAgents(link, recordingAlerts().alerts, RETRY);
    await vi.runAllTimersAsync();

    expect(asked).toEqual(['by-switch']);
  });

  it('leaves the deciding to the app with a daemon too old to do it', async () => {
    const { link } = fakeLink([[agent('a', 'idle')]], undefined, true);
    const { alerts, decides } = recordingAlerts();

    followAgents(link, alerts, RETRY);
    await vi.runAllTimersAsync();

    expect(decides).toEqual([false]);
  });
});
