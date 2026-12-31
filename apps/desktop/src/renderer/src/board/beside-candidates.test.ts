import { describe, expect, it } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { besideCandidates } from './beside-candidates';

describe('what Open beside… lists', () => {
  const agent = (sessionId: string, more: Partial<Agent> = {}) => ({ sessionId, zoneId: 'z1', endedAt: null, ...more }) as Agent;
  const chat = agent('chat');
  const builder = agent('builder');
  const reviewer = agent('reviewer');
  const other = agent('other');
  const ended = agent('ended', { endedAt: '2026-11-20T10:00:00Z' });
  const elsewhere = agent('elsewhere', { zoneId: 'z2' });
  const agents = [chat, builder, reviewer, other, ended, elsewhere];
  const ids = (list: readonly Agent[]) => list.map((each) => each.sessionId);

  it("lists the huddle's helpers first, then the other agents running in its zone", () => {
    expect(ids(besideCandidates({ shown: chat, row: [chat, reviewer, builder], agents }))).toEqual(['reviewer', 'builder', 'other']);
  });

  it('leaves out the agent shown, those in its panes already, and a helper popped out', () => {
    expect(ids(besideCandidates({ shown: builder, row: [chat, reviewer, builder], agents, popped: ['reviewer'], inPanes: ['other'] }))).toEqual(['chat']);
  });

  it('lists the zone for one agent alone, and nothing for one in no zone', () => {
    expect(ids(besideCandidates({ shown: other, row: [other], agents }))).toEqual(['chat', 'builder', 'reviewer']);
    const loose = agent('loose', { zoneId: null });
    expect(besideCandidates({ shown: loose, row: [loose], agents: [...agents, agent('loose2', { zoneId: null })] })).toEqual([]);
  });
});
