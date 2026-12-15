import { describe, expect, it, vi } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { connectTestClient, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

/** A fake harness run, under load, can take a while. */
const RUN_TIMEOUT = 30_000;
const WAIT = { timeout: RUN_TIMEOUT - 5000, interval: 100 };

describe("⌘K's search of what was said, served by the daemon", () => {
  it("finds an agent by its conversation once its turn ends, and stops while Settings turns it off", async () => {
    const daemon = await startTestDaemon({
      dataDir: tempDataDir(),
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'subagent', home: tempDataDir(), idleNotifyMs: 60_000 }),
    });
    const client = await connectTestClient(daemon);
    const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0 });
    const agent = await client.call('agent.spawn', { zoneId: zone.id, harness: 'claude', prompt: 'Map the code', cols: 100, rows: 30 });

    await vi.waitFor(async () => {
      const { sessions } = await client.call('chats.search', { query: 'explorer found' });
      expect(sessions).toMatchObject([{ sessionId: agent.sessionId, hits: [{ who: 'agent' }] }]);
      expect(sessions[0]!.hits[0]!.text).toBe('The explorer found where sessions are created.');
    }, WAIT);

    await client.call('settings.set', { searchChats: false });
    expect(await client.call('chats.search', { query: 'explorer found' })).toEqual({ sessions: [] });

    // Back on, it reads the agent's conversation again.
    await client.call('settings.set', { searchChats: true });
    await vi.waitFor(async () => {
      expect((await client.call('chats.search', { query: 'map code' })).sessions).toMatchObject([{ sessionId: agent.sessionId }]);
    }, WAIT);

    // Cleared, it is read again while on.
    expect(await client.call('chats.clearIndex')).toEqual({ ok: true });
    await vi.waitFor(async () => {
      expect((await client.call('chats.search', { query: 'explorer' })).sessions).toHaveLength(1);
    }, WAIT);

    await client.call('agent.delete', { sessionId: agent.sessionId, force: true });
    await vi.waitFor(async () => expect(await client.call('chats.search', { query: 'explorer' })).toEqual({ sessions: [] }), WAIT);
  }, RUN_TIMEOUT);
});
