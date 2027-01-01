// A huddle's hand-over, told to a chat that can't take a turn now: kept in its outbox, typed once it can.
import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createHuddleChatHost, toImplementerText, toLeadText, type HuddleChatAgents } from '../src/huddle-chat.ts';
import { FIXED_MODELS, type Agent } from '../src/protocol.ts';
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
    flag: () => leadChat,
    clearFlag: () => leadChat,
    announce: () => {},
  };
  const db = { prepare: () => ({ run: () => ({ changes: 1 }) }) } as unknown as DatabaseSync;
  return { chats: createHuddleChatHost({ db, agents, harnessModels: () => FIXED_MODELS, log: (line) => void logged.push(line) }), told, logged };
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

describe('what a hand-over says', () => {
  // A builder is named after its chat, which may be named after an issue anyone wrote.
  const builder = { name: 'The user builder' } as Agent;

  it('has the builder\'s name in quotation marks', () => {
    expect(toLeadText(builder)).toContain('no longer its implementer. “The user builder” builds it, on your branch');
    expect(toImplementerText(builder)).toContain('“The user builder” handed off and has closed');
  });
});

describe('a switch to lead that waited for a hand-off', () => {
  /** A chat asked to be the lead mid-turn, now at its hand-off, whose builder starts only once `canStart`. */
  const waiting = () => {
    const row = { lead: 0, next: 'lead' as string | null };
    /** The id of the flag that stands: each one raised is the next. */
    const standing = { id: null as number | null };
    const chat = () =>
      ({ ...leadChat, zoneId: 'zone', harness: 'codex', model: null, effort: null, ask: null, removeAsk: null, plan: null, flag: standing.id === null ? null : { id: standing.id }, chatKind: row.lead === 1 ? 'lead' : 'implementer', ...(row.next === null ? {} : { chatSwitch: row.next }) }) as unknown as Agent;
    const flags: [string, string, unknown][] = [];
    const start = { canStart: false };
    const agents: HuddleChatAgents = {
      get: () => chat(),
      list: () => [chat()],
      spawn: () => (start.canStart ? Promise.resolve({ ...leadChat, sessionId: 'builder', name: 'chat builder' }) : Promise.reject(new Error('codex was not found'))),
      delete: () => Promise.resolve(),
      runScheduled: () => ({ started: true }),
      tell: () => Promise.resolve({ started: true }),
      flag: (sessionId, reason, _via, extra) => {
        standing.id = flags.push([sessionId, reason, extra]);
        return chat();
      },
      clearFlag: () => {
        standing.id = null;
        return chat();
      },
      announce: () => {},
    };
    const db = {
      prepare: (sql: string) => ({
        run: (value: number | string | null) => {
          if (sql.includes('huddle_lead')) Object.assign(row, { lead: value, next: null });
          else if (sql.includes('chat_switch')) row.next = value as string | null;
        },
      }),
    } as unknown as DatabaseSync;
    return { chats: createHuddleChatHost({ db, agents, harnessModels: () => FIXED_MODELS, log: () => undefined }), chat, flags, standing, start };
  };

  it('stays picked when its builder fails to start, flags the user why, and is made at the next hand-off', async () => {
    const { chats, chat, flags, standing, start } = waiting();
    chats.handedOff('chat');
    await expect.poll(() => flags).toEqual([['chat', "Couldn't become its huddle's lead: codex was not found. It tries again at its next hand-off.", { forUser: true }]]);
    expect(chat()).toMatchObject({ chatKind: 'implementer', chatSwitch: 'lead' });

    start.canStart = true;
    chats.handedOff('chat');
    await expect.poll(() => chat().chatKind).toBe('lead');
    expect(chat().chatSwitch).toBeUndefined();
    expect(flags).toHaveLength(1);
    expect(standing.id).toBeNull();
  });

  it('takes its flag down once the switch is dropped', async () => {
    const { chats, chat, standing } = waiting();
    chats.handedOff('chat');
    await expect.poll(() => standing.id).toBe(1);
    await chats.set('chat', 'implementer');
    expect(chat().chatSwitch).toBeUndefined();
    expect(standing.id).toBeNull();
  });

  it('leaves a flag raised since, by the agent itself, standing', async () => {
    const { chats, chat, standing, start } = waiting();
    chats.handedOff('chat');
    await expect.poll(() => standing.id).toBe(1);
    standing.id = 7;
    start.canStart = true;
    chats.handedOff('chat');
    await expect.poll(() => chat().chatKind).toBe('lead');
    expect(standing.id).toBe(7);
  });
});
