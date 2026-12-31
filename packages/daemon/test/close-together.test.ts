// Two agents of which one takes the other with it, both closed at the same moment.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import type { HookEvent } from '../src/protocol.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

const SIZE = { cols: 100, rows: 30 };

/** An implementer and its reviewer, or a huddle's chat and its helper: `outer`'s close takes `inner`. Both at rest. */
async function pair(kind: 'reviewer' | 'helper') {
  const agentEnv = fakeHarnessEnv({ scenario: kind === 'reviewer' ? 'review' : 'orchestrate', home: tempDataDir(), idleNotifyMs: 200 });
  const client = await connectTestClient(await startTestDaemon({ worktreesDir: tempDataDir(), agentEnv }));
  const recorder = recordEvents(client);
  const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
  const stopped = (id: string) => recorder.waitFor((event): event is HookEvent => event.type === 'hook' && event.sessionId === id && event.event === 'Stop');
  const chat = kind === 'helper' ? { huddleChat: true as const } : {};
  const outer = await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Work', name: 'outer', ...chat, ...SIZE });
  await stopped(outer.sessionId);
  const inner =
    kind === 'reviewer'
      ? (await client.call('review.start', { sessionId: outer.sessionId })).reviewer!
      : (await client.call('agent.spawn', { zoneId: zone.id, prompt: 'Help', name: 'inner', huddle: outer.sessionId, ...SIZE })).sessionId;
  await stopped(inner);
  const folder = (await client.call('agent.list')).find((agent) => agent.sessionId === inner)!.worktree;
  return {
    outer: outer.sessionId,
    inner,
    worktree: outer.worktree,
    /** The inner one's folder has just gone: git's record of it, its branch and its row are still to go. Or `closing` is over. */
    async innerGoing(closing: Promise<string>) {
      let isOver = false;
      void closing.then(() => (isOver = true));
      while (existsSync(folder) && !isOver) await new Promise((resolve) => setImmediate(resolve));
    },
    close: (sessionId: string, force = false) =>
      client.call('agent.delete', { sessionId, force }).then(
        () => 'closed',
        (error: Error) => error.message,
      ),
    left: async () => (await client.call('agent.list')).map((agent) => agent.sessionId),
  };
}

describe('closing an agent as another close takes it', { timeout: 60_000 }, () => {
  for (const kind of ['reviewer', 'helper'] as const) {
    for (const first of ['inner', 'outer'] as const) {
      it(`closes both, refusing neither: a ${kind}, ${first === 'inner' ? 'closed first' : 'closed second'}`, async () => {
        const agents = await pair(kind);
        const one = agents.close(agents[first]);
        await agents.innerGoing(one);
        const other = agents.close(agents[first === 'inner' ? 'outer' : 'inner']);
        expect(await Promise.all([one, other])).toEqual(['closed', 'closed']);
        expect(await agents.left()).toEqual([]);
      });
    }
  }

  it('refuses the implementer for work written as its reviewer went, and the work stays', async () => {
    const agents = await pair('reviewer');
    const file = join(agents.worktree, 'late.txt');
    const closing = agents.close(agents.outer);
    await agents.innerGoing(closing);
    writeFileSync(file, 'mine');
    expect(await closing).toMatch(/uncommitted/);
    expect(existsSync(file)).toBe(true);
    expect(await agents.left()).toEqual([agents.outer]);
  });

  it('still refuses the implementer its unsaved work, and closes it when asked again, forced', async () => {
    const agents = await pair('reviewer');
    writeFileSync(join(agents.worktree, 'unsaved.txt'), 'mine');
    const [inner, outer] = await Promise.all([agents.close(agents.inner), agents.close(agents.outer)]);
    expect(inner).toBe('closed');
    expect(outer).toMatch(/uncommitted/);
    expect(await agents.left()).toEqual([agents.outer]);
    expect(await agents.close(agents.outer, true)).toBe('closed');
    expect(await agents.left()).toEqual([]);
  });
});
