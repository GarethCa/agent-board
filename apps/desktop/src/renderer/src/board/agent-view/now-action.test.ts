import { describe, expect, it, vi } from 'vitest';
import type { Agent, AgentSchedule, PlanSummary } from '@agent-board/daemon/protocol';
import { humanStatus, type HumanStatusFacts } from '@agent-board/daemon/human-status';
import { nowActions, pauseFromHeader, wakeFromHeader } from './now-action';

const base = { reviewOf: null, shellHarness: null, schedule: null, ask: null, removeAsk: null, plan: null, permissions: [] as Agent['permissions'], commands: [] as Agent['commands'], workflows: [] as Agent['workflows'] } as const;
const running = { ...base, endedAt: null, state: 'running' } as const;
const paused = { ...base, endedAt: null, state: 'hibernated' } as const;
const ended = { ...base, endedAt: '2026-01-01T00:00:00.000Z', state: 'done' } as const;
const exited = { ...base, endedAt: '2026-01-01T00:00:00.000Z', state: 'failed' } as const;
const stoppedByRestart = { ...base, endedAt: '2026-01-01T00:00:00.000Z', state: 'stopped-by-restart' } as const;
const endedReviewer = { ...ended, reviewOf: 'agent-1' } as const;
const schedule: AgentSchedule = {
  clockId: 'clock-1',
  cron: '@daily',
  prompt: 'Look around',
  enabled: true,
  nextRunAt: '2026-01-02T00:00:00.000Z',
  lastRun: null,
  hibernates: true,
  startsFresh: false,
};
const clocked = { ...paused, schedule };

describe('what the header of an open agent offers for what it is doing now', () => {
  it('offers Stop while it works, and nothing while it waits', () => {
    expect(nowActions(running, { status: 'working', merge: false })).toEqual(['stop']);
    expect(nowActions(running, { status: 'needs-you', merge: false })).toEqual([]);
  });

  it('offers Pause, not Stop, once its turn has ended and it waits at its prompt', () => {
    expect(nowActions({ ...running, state: 'idle' }, { status: 'done', merge: false })).toEqual(['pause']);
    expect(nowActions({ ...running, state: 'waiting' }, { status: 'done', merge: false })).toEqual(['pause']);
  });

  it('offers Pause, not Stop, to a crew member at its prompt, which reads as Working with its orchestrator', () => {
    const atPrompt = { ...running, state: 'idle', ledBy: 'Lead', exitCode: null, lastMessage: 'Done.', pullRequests: [], hibernated: null, flag: null, stepsWait: null } satisfies HumanStatusFacts;
    const { status } = humanStatus(atPrompt, 'explicit');
    expect(status).toBe('working');
    expect(nowActions(atPrompt, { status, merge: false })).toEqual(['pause']);
  });

  it('offers no Pause while it waits on you at its prompt', () => {
    const plan: PlanSummary = { id: 'p1', version: 1, title: 'Plan', format: 'markdown', presentedAt: '', expiresAt: null, left: true, decision: null, author: 'agent', path: null };
    const asking = { ...running, state: 'idle' as const, plan };
    expect(nowActions(asking, { status: 'needs-you', merge: false })).toEqual([]);
  });

  it('offers Wake while it is paused', () => {
    expect(nowActions(paused, { status: 'paused', merge: false })).toEqual(['wake']);
  });

  it('offers Wake for one a restart stopped, as the bar over its chat does', () => {
    expect(nowActions(stoppedByRestart, { status: 'paused', merge: false })).toEqual(['wake']);
  });

  it('offers Wake for one that is done or exited, as the bar over its chat does', () => {
    expect(nowActions(ended, { status: 'done', merge: false })).toEqual(['wake']);
    expect(nowActions(exited, { status: 'needs-you', merge: false })).toEqual(['wake']);
  });

  it('offers Wake for one its clock wakes, paused between runs or waiting for its next, as its tile does', () => {
    expect(nowActions(clocked, { status: 'paused', merge: false })).toEqual(['wake']);
    expect(nowActions({ ...clocked, state: 'scheduled' }, { status: 'scheduled', merge: false })).toEqual(['wake']);
  });

  it('offers no Wake for a reviewer whose round ended', () => {
    expect(nowActions(endedReviewer, { status: 'done', merge: false })).toEqual([]);
  });

  it('never offers Stop once it has ended, whatever its status says', () => {
    expect(nowActions(ended, { status: 'working', merge: false })).toEqual(['wake']);
  });

  it("offers a huddle's Merge once its pull request is ready, after Stop or Wake", () => {
    expect(nowActions(running, { status: 'done', merge: true })).toEqual(['merge']);
    expect(nowActions({ ...running, state: 'idle' }, { status: 'done', merge: true })).toEqual(['pause', 'merge']);
    expect(nowActions(running, { status: 'working', merge: true })).toEqual(['stop', 'merge']);
    expect(nowActions(paused, { status: 'paused', merge: true })).toEqual(['wake', 'merge']);
  });
});

describe("what the header's Wake does", () => {
  const ways = () => ({ boardWake: vi.fn(async () => {}), windowWake: vi.fn(async () => {}) });

  it('wakes a stopped-by-restart agent on the board as its tile does', async () => {
    const way = ways();
    const agent = { ...stoppedByRestart, sessionId: 'agent-1' };
    await wakeFromHeader(agent, 'board', way);
    expect(way.boardWake).toHaveBeenCalledWith(agent);
    expect(way.windowWake).not.toHaveBeenCalled();
  });

  it("wakes a stopped-by-restart, paused or ended agent from its own window as the bar over its chat does", async () => {
    for (const agent of [stoppedByRestart, paused, ended]) {
      const way = ways();
      await wakeFromHeader({ ...agent, sessionId: 'agent-2' }, 'own-window', way);
      expect(way.windowWake).toHaveBeenCalledWith('agent-2');
      expect(way.boardWake).not.toHaveBeenCalled();
    }
  });

  it('runs a clocked agent now from its own window by way of the board, as its tile does', async () => {
    const way = ways();
    const agent = { ...clocked, sessionId: 'agent-3' };
    await wakeFromHeader(agent, 'own-window', way);
    expect(way.boardWake).toHaveBeenCalledWith(agent);
    expect(way.windowWake).not.toHaveBeenCalled();
  });
});

describe("what the header's Pause does", () => {
  const ways = () => ({ boardPause: vi.fn(async () => {}), windowPause: vi.fn(async () => {}) });

  it('pauses it on the board as its tile does', async () => {
    const way = ways();
    await pauseFromHeader('agent-1', 'board', way);
    expect(way.boardPause).toHaveBeenCalledWith('agent-1');
    expect(way.windowPause).not.toHaveBeenCalled();
  });

  it('pauses it from its own window through the daemon', async () => {
    const way = ways();
    await pauseFromHeader('agent-2', 'own-window', way);
    expect(way.windowPause).toHaveBeenCalledWith('agent-2');
    expect(way.boardPause).not.toHaveBeenCalled();
  });
});
