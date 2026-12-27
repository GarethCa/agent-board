import { describe, expect, it } from 'vitest';
import type { AgentNotification } from '../protocol.ts';
import { bodyAt } from './channels.ts';

describe("a banner's line", () => {
  const at = new Date(2026, 11, 23, 22, 41);
  const notice = { id: 'n', event: 'finished' as const, at: at.toISOString(), writtenAt: at.getTime(), notification: { sessionId: 'a', kind: 'done', name: 'Ada', title: 'Ada is done', body: 'PR #241 is merged.' } satisfies AgentNotification };

  it('is as it was written while it is news', () => {
    expect(bodyAt(notice, at.getTime() + 59_000)).toBe('PR #241 is merged.');
  });

  it('leads with the time it happened once that has passed', () => {
    expect(bodyAt(notice, new Date(2026, 11, 24, 7, 0).getTime())).toBe('22:41 · PR #241 is merged.');
  });

  it('has no time when it became news long after it happened, and is sent at once', () => {
    const sentAt = at.getTime() + 5 * 60_000;
    expect(bodyAt({ ...notice, writtenAt: sentAt }, sentAt)).toBe('PR #241 is merged.');
  });
});
