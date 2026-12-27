import { describe, expect, it } from 'vitest';
import { agent, ALL_DAY, flowOf, setup, stalled } from '../../test/notices-setup.ts';
import type { Board } from '../protocol.ts';

const QUIET = { ...ALL_DAY, days: 'every-day' as const };

/** Notices that tell of stuck items by banner, and of requests too unless `requests` is false. */
async function telling({ requests = true, ...options }: Parameters<typeof setup>[0] & { requests?: boolean } = {}) {
  const made = setup(options);
  await made.call['notices.setEvent']({ event: 'stuck', channels: ['banners'] }, made.caller);
  if (!requests) await made.call['notices.setEvent']({ event: 'needs-you', channels: [] }, made.caller);
  return made;
}

describe('an agent that stops moving', () => {
  it('is told of nowhere as stuck until the user picks a channel', async () => {
    const { stall, bodies } = setup();
    await stall(agent('a', stalled(1, 'orchestrator')), 'notMoving');
    expect(bodies()).toEqual([]);
  });

  it('is told of once while it lasts, in words that give nothing of its reason away, and again at its next', async () => {
    const { stall, hear, shown } = await telling({ requests: false });
    await stall(agent('a', stalled(1)), 'promptWaiting');
    await hear(agent('a', { ...stalled(1), name: 'Ada' }));
    expect(shown).toMatchObject([{ title: 'Ada is stuck', body: 'A permission prompt has been left waiting.' }]);
    await stall(agent('a'));
    await stall(agent('a', stalled(2)), 'notMoving');
    expect(shown).toHaveLength(2);
  });

  it('is told of as a request alone on a channel that requests go to', async () => {
    const { stall, shown } = await telling();
    await stall(agent('a', stalled(1)), 'notMoving');
    expect(shown).toHaveLength(1);
    expect(shown[0]!.title).not.toBe('Ada is stuck');
  });

  it('is told of as stuck when it was told to its orchestrator', async () => {
    const { stall, shown } = await telling();
    await stall(agent('a', stalled(1, 'orchestrator')), 'runEnded');
    expect(shown).toMatchObject([{ title: 'Ada is stuck', body: 'Its background run ended and it has not gone on.' }]);
  });

  it('is not told of once it moved again before quiet hours ended, nor while it is muted', async () => {
    const { stall, call, caller, bodies, settle, view } = await telling({ requests: false });
    await stall(agent('a', { ...stalled(1), muted: true }), 'notMoving');
    await stall(agent('a'));
    await call['notices.setQuietHours'](QUIET, caller);
    await stall(agent('a', stalled(2)), 'notMoving');
    expect((await view()).channels[0]!.waiting).toHaveLength(1);
    await stall(agent('a'));
    expect((await view()).channels[0]!.waiting).toEqual([]);
    await call['notices.setQuietHours']({ ...QUIET, on: false }, caller);
    await settle();
    expect(bodies()).toEqual([]);
  });
});

describe('a flow step that stops moving', () => {
  const flows = [flowOf('flow')];

  it('is told of once however many items wait at it, and again once it was free between', async () => {
    const { flowStuck, shown } = await telling({ flows });
    await flowStuck('flow', ['huddle']);
    await flowStuck('flow', ['huddle']);
    expect(shown).toMatchObject([{ title: 'Bugs is stuck', body: 'The step “Start a huddle” can’t send its items on.' }]);
    await flowStuck('flow', []);
    await flowStuck('flow', ['huddle']);
    expect(shown).toHaveLength(2);
  });

  it('is told of once over a restart, and one stuck before anything was kept is not news', async () => {
    const first = await telling({ flows });
    await first.flowStuck('flow', ['huddle']);
    first.close();
    const second = setup({ db: first.db, clock: first.clock, flows, stuckSteps: { flow: ['huddle'] } });
    await second.flowStuck('flow', ['huddle']);
    expect(second.bodies()).toEqual([]);

    const older = await telling({ flows, stuckSteps: { flow: ['huddle'] } });
    await older.flowStuck('flow', ['huddle']);
    expect(older.bodies()).toEqual([]);
  });

  it('is not told of late when a channel is picked after it stuck', async () => {
    const { flowStuck, call, caller, bodies } = setup({ flows });
    await flowStuck('flow', ['huddle']);
    await call['notices.setEvent']({ event: 'stuck', channels: ['banners'] }, caller);
    await flowStuck('flow', ['huddle']);
    expect(bodies()).toEqual([]);
  });

  it('is not told of once it moved on, or its flow is gone, before quiet hours ended', async () => {
    const { flowStuck, call, caller, view } = await telling({ flows: [flowOf('flow'), flowOf('other')] });
    await call['notices.setQuietHours'](QUIET, caller);
    await flowStuck('flow', ['huddle']);
    await flowStuck('other', ['huddle']);
    expect((await view()).channels[0]!.waiting).toHaveLength(2);
    await flowStuck('flow', []);
    await flowStuck('other');
    expect((await view()).channels[0]!.waiting).toEqual([]);
  });

  it('says its board when another is shown, and nothing from a muted one', async () => {
    const board = (id: string, name: string, position: number, muted = false) => ({ id, name, position, muted, pausedAt: null }) as unknown as Board;
    const named = await telling({ flows, boards: [board('b1', 'Work', 0), board('f1', 'Intake', 1)] });
    await named.flowStuck('flow', ['huddle']);
    expect(named.shown.map(({ title }) => title)).toEqual(['Intake · Bugs is stuck']);
    const muted = await telling({ flows, boards: [board('b1', 'Work', 0), board('f1', 'Intake', 1, true)] });
    await muted.flowStuck('flow', ['huddle']);
    expect(muted.bodies()).toEqual([]);
  });
});
