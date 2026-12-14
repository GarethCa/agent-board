// A huddle's hand-over, told to a chat that can't take a turn now: kept in its outbox, typed once it can.
import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createHuddleChatHost, type HuddleChatAgents } from '../src/huddle-chat.ts';
import type { Agent } from '../src/protocol.ts';
import type { RunStart } from '../src/schedules.ts';

/** A lead chat with no builder, its turn over: asked to be the implementer, it is handed its branch at once. */
const leadChat = { sessionId: 'chat', name: 'chat', huddleChat: true, chatKind: 'lead', endedAt: null, plainFolder: false, state: 'waiting' } as unknown as Agent;

const host = (run: RunStart) => {
  const told: [string, string, string, boolean][] = [];
  const logged: string[] = [];
  const agents: HuddleChatAgents = {
    get: (sessionId) => (sessionId === 'chat' ? leadChat : undefined),
    list: () => [leadChat],
    spawn: () => Promise.reject(new Error('no builder is started')),
    delete: () => Promise.resolve(),
    runScheduled: () => run,
    tell: (sessionId, text, what, keep) => {
      told.push([sessionId, text, what, keep]);
      return Promise.resolve({ started: true, queued: true });
    },
    announce: () => {},
  };
  const db = { prepare: () => ({ run: () => ({ changes: 1 }) }) } as unknown as DatabaseSync;
  return { chats: createHuddleChatHost({ db, agents, log: (line) => void logged.push(line) }), told, logged };
};

describe("a huddle's hand-over", () => {
  it('is kept in the outbox of a chat busy as it is handed its part', async () => {
    const { chats, told } = host({ started: false, reason: 'it is at work', busy: true });
    await chats.set('chat', 'implementer');
    await Promise.resolve();
    expect(told).toEqual([['chat', expect.stringContaining("You are now this huddle's implementer"), 'A hand-over of its huddle', true]]);
  });

  it('is typed as its next turn, keeping nothing, when it can take one', async () => {
    const { chats, told } = host({ started: true });
    await chats.set('chat', 'implementer');
    await Promise.resolve();
    expect(told).toEqual([]);
  });

  it('is not kept for a chat that refuses it for good, which is logged', async () => {
    const { chats, told, logged } = host({ started: false, reason: 'the agent has been deleted' });
    await chats.set('chat', 'implementer');
    await Promise.resolve();
    expect(told).toEqual([]);
    expect(logged).toEqual(["chat not told of its huddle's hand-over: the agent has been deleted"]);
  });
});
