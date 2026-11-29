import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createFakeTracker, createMemoryCredentialStore, FAKE_ISSUES } from '@agent-board/tracker/testing';
import { TRACKER_ERROR } from './protocol.ts';
import { createTrackerHost } from './trackers.ts';

function host(credential?: string) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE zones (id TEXT, tracker_provider TEXT, tracker_scope TEXT, tracker_project TEXT)');
  const credentials = createMemoryCredentialStore();
  const tracker = createFakeTracker();
  const trackers = createTrackerHost({ db, credentials, providers: { linear: () => tracker } });
  return { trackers, tracker, ready: credential === undefined ? Promise.resolve() : credentials.set('linear', credential) };
}

describe("the tracker host, an issue's comments", () => {
  const { id } = FAKE_ISSUES[1]!;

  it("reads them through the issue's provider, oldest first", async () => {
    const { trackers, tracker, ready } = host('lin_api_x');
    await ready;
    tracker.addComment(id, 'Use the CDN', { author: 'Sam Rivera', at: '2026-11-01T09:00:00.000Z' });
    tracker.addComment(id, 'Deployed', { author: 'GitHub', bot: true, at: '2026-11-01T10:00:00.000Z' });
    const comments = await trackers.comments({ provider: 'linear', id });
    expect(comments.map(({ author, body, bot }) => [author, body, bot])).toEqual([
      ['Sam Rivera', 'Use the CDN', false],
      ['GitHub', 'Deployed', true],
    ]);
  });

  it('fails as the other tracker calls do: not connected, or an issue the tracker refuses', async () => {
    await expect(host().trackers.comments({ provider: 'linear', id })).rejects.toMatchObject({ code: TRACKER_ERROR.notConnected });
    const { trackers, ready } = host('lin_api_x');
    await ready;
    await expect(trackers.comments({ provider: 'linear', id: `${id}404` })).rejects.toMatchObject({ message: expect.stringContaining('no issue') });
  });
});
