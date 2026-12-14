import { describe, expect, it } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { projectSummaries } from './project-summary';
import { galleryAgent } from './TileGallery';

const agent = (sessionId: string, state: Agent['state'], zoneId: string | null, more: Partial<Agent> = {}): Agent => ({ ...galleryAgent(state), sessionId, zoneId, ...more });

describe("a project's summary", () => {
  it('counts the agents that need you apart, and the rest by status, those that want you first', () => {
    const summaries = projectSummaries(
      [agent('a', 'needs-permission', 'z1'), agent('b', 'running', 'z1'), agent('c', 'done', 'z1'), agent('d', 'thinking', 'z1'), agent('e', 'running', 'z2')],
      'explicit',
    );
    expect(summaries.get('z1')).toEqual({ needsYou: 1, line: '2 working · 1 done' });
    expect(summaries.get('z2')).toEqual({ needsYou: 0, line: '1 working' });
  });

  it('has none for a project with no agents, and leaves out agents outside every project', () => {
    const summaries = projectSummaries([agent('a', 'running', null)], 'explicit');
    expect(summaries.size).toBe(0);
  });
});

describe("a project's summary with huddles", () => {
  const chat = (state: Agent['state'], zoneId = 'z1') => agent('chat', state, zoneId, { huddleChat: true });
  const helper = (id: string, state: Agent['state'], zoneId = 'z1') => agent(id, state, zoneId, { huddle: 'chat' });

  it('counts a huddle once, working while any of its crew works, though its chat is paused', () => {
    const summaries = projectSummaries([chat('hibernated'), helper('r', 'running'), helper('d', 'done')], 'explicit');
    expect(summaries.get('z1')).toEqual({ needsYou: 0, line: '1 working' });
  });

  it('counts a huddle as needing you when a helper asks, and as paused only when its chat is', () => {
    expect(projectSummaries([chat('running'), helper('r', 'needs-permission')], 'explicit').get('z1')).toEqual({ needsYou: 1, line: '' });
    expect(projectSummaries([chat('hibernated'), helper('r', 'hibernated')], 'explicit').get('z1')).toEqual({ needsYou: 0, line: '1 paused' });
  });

  it('counts a paused chat with a live helper at its prompt by that helper, but paused for a reviewer waiting on it', () => {
    expect(projectSummaries([chat('hibernated'), helper('d', 'idle')], 'explicit').get('z1')).toEqual({ needsYou: 0, line: '1 done' });
    const reviewer = agent('r', 'idle', 'z1', { huddle: 'chat', reviewOf: 'chat', lastMessage: null, pullRequests: [] });
    expect(projectSummaries([chat('hibernated'), reviewer], 'explicit').get('z1')).toEqual({ needsYou: 0, line: '1 paused' });
  });

  it('counts a helper away from its chat as any agent, in its own zone', () => {
    const summaries = projectSummaries([chat('hibernated'), helper('r', 'running', 'z2')], 'explicit');
    expect(summaries.get('z1')).toEqual({ needsYou: 0, line: '1 paused' });
    expect(summaries.get('z2')).toEqual({ needsYou: 0, line: '1 working' });
  });
});
