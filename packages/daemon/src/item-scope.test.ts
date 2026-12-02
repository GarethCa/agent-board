import { describe, expect, it } from 'vitest';
import { notReadBecause, readsItem } from './item-scope.ts';
import type { Agent } from './protocol.ts';

const agent = (sessionId: string, fields: Partial<Agent> = {}) => ({ sessionId, zoneId: 'web', huddle: null, ...fields }) as Agent;

describe('readsItem', () => {
  it('gives a zone’s item to its agents, a loose one to every agent, and any item to the agents it is about', () => {
    expect(readsItem(agent('a'), { zoneId: 'web', huddle: null }, false)).toBe(true);
    expect(readsItem(agent('a'), { zoneId: 'api', huddle: null }, false)).toBe(false);
    expect(readsItem(agent('a'), { zoneId: null, huddle: null }, false)).toBe(true);
    expect(readsItem(agent('a'), { zoneId: 'api', huddle: null }, true)).toBe(true);
  });

  it("gives an item on a huddle's board to its chat and its helpers only, though it is in no zone", () => {
    const nested = { zoneId: null, huddle: 'chat' };
    expect(readsItem(agent('chat', { huddleChat: true }), nested, false)).toBe(true);
    expect(readsItem(agent('builder', { huddle: 'chat' }), nested, false)).toBe(true);
    expect(readsItem(agent('other'), nested, false)).toBe(false);
    expect(readsItem(agent('builder', { huddle: 'another chat' }), nested, false)).toBe(false);
    expect(readsItem(agent('other'), nested, true)).toBe(true);
  });
});

describe('notReadBecause', () => {
  it('says where the item is', () => {
    expect(notReadBecause('that queue', { huddle: null })).toBe('that queue is in a zone you are not in');
    expect(notReadBecause('that queue', { huddle: 'chat' })).toBe("that queue is on a huddle's board you are not on");
  });
});
