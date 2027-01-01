// Who builds a huddle: its chat (the implementer), or a builder helper the chat leads. A huddle keeps one worktree, its
// chat's, and a lead's builder works in it without owning it, so a switch changes only who edits there. It happens
// only at a hand-off, never mid-edit: asked for mid-turn, it waits, on `Agent.chatSwitch`, for the next one.
import type { DatabaseSync } from 'node:sqlite';
import { invalidParams, oneOf, paramsObject, stringParam } from './params.ts';
import { effortOn, isMidTurn, MAX_FLAG_LENGTH, NEW_AGENTS_ON, type Agent, type DaemonMethods, type HarnessModels, type SpawnAgentParams, type HuddleChatKind, type NewAgentsOn } from './protocol.ts';
import type { RunStart } from './schedules.ts';
import type { RpcHandlers } from './rpc.ts';
import { BOARD_LEAD } from './sender-marker.ts';
import { promptLine } from './terminal-input.ts';
import { cutText } from './text-words.ts';
import { typedName } from './typed-name.ts';
import { builderOf } from './huddles.ts';

/** What the chat's message of its new part says it is. */
const HAND_OVER = 'A hand-over of its huddle';

/** What switching a chat reads and does of the agent host. */
export interface HuddleChatAgents {
  get(sessionId: string): Agent | undefined;
  list(): Agent[];
  spawn(params: SpawnAgentParams, spawnedBy?: string): Promise<Agent>;
  delete(sessionId: string, why: string, force: boolean, keepWorktree?: boolean): Promise<void>;
  /** Types `text` to the agent as its next turn, or queues it; not started, busy, while it can't take one. */
  runScheduled(sessionId: string, text: string, notTyped?: (reason: string) => void, label?: string): RunStart;
  /** With `keep`, keeps `text` in the agent's outbox, typed once it is ready for its next message. */
  tell(sessionId: string, text: string, what: string, keep: true): Promise<RunStart>;
  /** Raises the agent's needs-you flag; throws for one that has ended. */
  flag(sessionId: string, reason: string, via: null, extra: { forUser: true }): Agent;
  /** Takes the agent's needs-you flag down, whoever raised it. */
  clearFlag(sessionId: string): Agent;
  announce(sessionId: string): void;
}

export interface HuddleChatHostOptions {
  db: DatabaseSync;
  agents: HuddleChatAgents;
  /** The models offered now, with the levels each takes. */
  harnessModels: () => HarnessModels;
  log: (line: string) => void;
}

export interface HuddleChatHost {
  /** Makes `chatId`'s chat `kind` now, if it is at a hand-off, else at its next one. Asking for its kind drops a switch that waits. */
  set(chatId: string, kind: HuddleChatKind): Promise<Agent>;
  /**
   * Sets where the huddle `sessionId` is the chat or a helper of puts the agents it and its helpers start: inside it,
   * or on the main board. Answers the chat; `invalidParams` for an agent in no huddle.
   */
  setNewAgentsOn(sessionId: string, on: NewAgentsOn): Agent;
  /** `sessionId` handed off: a switch that waited on it happens. */
  handedOff(sessionId: string): void;
  /** `sessionId` is being removed: a lead whose builder it was, waiting to build, takes the branch over. */
  removed(sessionId: string): void;
}

/** The terminal a builder starts in, until its tile is shown and sized. */
const BUILDER_SIZE = { cols: 120, rows: 40 };

const kindOf = (chat: Agent): HuddleChatKind => chat.chatKind ?? 'implementer';

/** Whether `agent` is at a hand-off: between turns (at its prompt, its work handed on or not yet begun), or ended. */
const atHandOff = (agent: Agent): boolean => agent.endedAt !== null || !isMidTurn(agent);

// Each led as the board's own notice, so the chat shows it as the board's, not the user's.
export const toLeadText = (builder: Agent) =>
  `${BOARD_LEAD}You are now this huddle's lead, no longer its implementer. ${typedName(builder.name)} builds it, on your branch in your worktree: ` +
  'send it the work with agent-board send, and leave the files to it. You go on talking to the user.';

export const toImplementerText = (builder: Agent | undefined) =>
  `${BOARD_LEAD}You are now this huddle's implementer: you build it yourself, on your branch in your worktree.` +
  (builder === undefined ? '' : ` ${typedName(builder.name)} handed off and has closed: read its last work in the worktree.`);

export function createHuddleChatHost({ db, agents, harnessModels, log }: HuddleChatHostOptions): HuddleChatHost {
  const setKind = db.prepare('UPDATE agents SET huddle_lead = ?, chat_switch = NULL WHERE session_id = ?');
  const setSwitch = db.prepare('UPDATE agents SET chat_switch = ? WHERE session_id = ?');
  const setOn = db.prepare('UPDATE agents SET new_agents_on = ? WHERE session_id = ?');
  /** Chats whose switch is being made, so a second hand-off meanwhile does not make it twice. */
  const switching = new Set<string>();
  /** By chat, the id of the flag `notLead` raised last. */
  const notLeadFlags = new Map<string, number>();

  const builder = (chat: Agent) => builderOf(agents.list().filter((agent) => agent.endedAt === null), chat);

  const chatOf = (chatId: string): Agent => {
    const chat = agents.get(chatId);
    if (chat === undefined) throw invalidParams(`no agent ${chatId}`);
    if (!chat.huddleChat) throw invalidParams(`${chat.name} is not a huddle's chat`);
    return chat;
  };

  /** Makes a switch, unless one is being made: a hand-off told twice meanwhile makes it once. */
  const once = async (chatId: string, make: () => Promise<void>): Promise<void> => {
    if (switching.has(chatId)) return;
    switching.add(chatId);
    try {
      await make();
    } finally {
      switching.delete(chatId);
    }
  };

  /** Takes `notLead`'s flag down, the switch made or dropped. Any flag raised since stays. */
  const lowerNotLead = (chatId: string) => {
    const raised = notLeadFlags.get(chatId);
    if (raised === undefined) return;
    notLeadFlags.delete(chatId);
    if (agents.get(chatId)?.flag?.id === raised) agents.clearFlag(chatId);
  };

  const toLead = (chat: Agent) =>
    once(chat.sessionId, async () => {
      setKind.run(1, chat.sessionId);
      // The chat's level as saved: its model may take less now than when the chat started.
      const effort = effortOn(harnessModels(), chat.harness, chat.model, chat.effort);
      let started: Agent;
      try {
        started = await agents.spawn(
          {
            zoneId: chat.zoneId,
            ...(chat.zoneId === null && chat.position !== null ? { position: { x: chat.position.x + 40, y: chat.position.y + 40 } } : {}),
            name: `${chat.name} builder`,
            harness: chat.harness,
            ...(chat.model === null ? {} : { model: chat.model }),
            ...(effort === null ? {} : { effort }),
            role: 'implementer',
            huddle: chat.sessionId,
            purpose: `Builds ${chat.name}, on its branch`,
            ...BUILDER_SIZE,
          },
          chat.sessionId,
        );
      } catch (error) {
        setKind.run(0, chat.sessionId);
        // A pick that waited still waits: the chat's next hand-off tries it again.
        if (chat.chatSwitch === 'lead') setSwitch.run('lead', chat.sessionId);
        agents.announce(chat.sessionId);
        throw error;
      }
      lowerNotLead(chat.sessionId);
      if (started.worktree !== chat.worktree) log(`${started.name} did not start in ${chat.name}'s worktree: it builds in ${started.worktree}`);
      agents.announce(chat.sessionId);
      handOver(chat.sessionId, toLeadText(started));
    });

  const toImplementer = (chat: Agent, gone: Agent | undefined) =>
    once(chat.sessionId, async () => {
      setKind.run(0, chat.sessionId);
      agents.announce(chat.sessionId);
      // It owns no worktree: closing it leaves the chat's, and the work in it, alone.
      if (gone !== undefined && gone.endedAt === null && agents.get(gone.sessionId) !== undefined) {
        await agents.delete(gone.sessionId, `${chat.name} took its branch back`, false, true);
      }
      handOver(chat.sessionId, toImplementerText(gone));
    });

  const fail = (what: string) => (error: unknown) => log(`could not ${what}: ${(error as Error).message}`);

  /** Says why a switch to lead that waited wasn't made: whoever picked it is no longer there to be answered. */
  const notLead = (chat: Agent) => (error: unknown) => {
    fail(`make ${chat.name} its huddle's lead`)(error);
    const [head, tail] = ["Couldn't become its huddle's lead: ", '. It tries again at its next hand-off.'];
    const why = cutText(promptLine((error as Error).message).replace(/\.$/, ''), MAX_FLAG_LENGTH - head.length - tail.length);
    try {
      const raised = agents.flag(chat.sessionId, `${head}${why}${tail}`, null, { forUser: true }).flag;
      if (raised !== null) notLeadFlags.set(chat.sessionId, raised.id);
    } catch (refused) {
      fail(`flag ${chat.name}`)(refused);
    }
  };

  /** Tells the chat its new part as its next turn; one it can't take now is kept in its outbox for once it can. */
  const handOver = (chatId: string, text: string) => {
    const run = agents.runScheduled(chatId, text, undefined, HAND_OVER);
    if (run.started) return;
    if (run.busy !== true) {
      log(`${chatId} not told of its huddle's hand-over: ${run.reason}`);
      return;
    }
    void agents
      .tell(chatId, text, HAND_OVER, true)
      .then((kept) => !kept.started && log(`${chatId} not told of its huddle's hand-over: ${kept.reason}`), fail('keep a huddle hand-over'));
  };

  const pending = (chat: Agent, kind: HuddleChatKind | null) => {
    setSwitch.run(kind, chat.sessionId);
    agents.announce(chat.sessionId);
  };

  return {
    async set(chatId, kind) {
      const chat = chatOf(chatId);
      if (chat.plainFolder) throw invalidParams(`${chat.name} works outside git: its huddle has no branch to hand over`);
      if (chat.endedAt !== null) throw invalidParams(`${chat.name} has ended`);
      if (kind !== 'implementer' && kind !== 'lead') throw invalidParams(`unknown huddle chat kind ${String(kind)}`);
      if (switching.has(chatId)) throw invalidParams(`${chat.name}'s switch is under way: pick again once it is made`);
      if (kind === kindOf(chat)) {
        if (chat.chatSwitch !== undefined) pending(chat, null);
        lowerNotLead(chatId);
      } else if (kind === 'lead') {
        if (atHandOff(chat)) await toLead(chat);
        else pending(chat, 'lead');
      } else {
        const now = builder(chat);
        if (now === undefined || atHandOff(now)) await toImplementer(chat, now);
        else pending(chat, 'implementer');
      }
      return agents.get(chatId)!;
    },
    setNewAgentsOn(sessionId, on) {
      const agent = agents.get(sessionId);
      if (agent === undefined) throw invalidParams(`no agent ${sessionId}`);
      const chatId = agent.huddleChat ? agent.sessionId : agent.huddle;
      if (chatId === null) throw invalidParams(`${agent.name} is in no huddle: only a huddle puts the agents it starts somewhere`);
      if (!NEW_AGENTS_ON.includes(on)) throw invalidParams(`new agents go on ${NEW_AGENTS_ON.join(' or ')}`);
      setOn.run(on, chatId);
      agents.announce(chatId);
      return agents.get(chatId)!;
    },
    handedOff(sessionId) {
      const agent = agents.get(sessionId);
      // A hand-off told late, its next turn already begun, is no hand-off now: that turn's own end is.
      if (agent === undefined || !atHandOff(agent)) return;
      if (agent.huddleChat && agent.chatSwitch === 'lead' && kindOf(agent) === 'implementer') {
        void toLead(agent).catch(notLead(agent));
        return;
      }
      const chat = agent.huddle === undefined || agent.huddle === null ? undefined : agents.get(agent.huddle);
      if (chat?.chatSwitch !== 'implementer' || builder(chat)?.sessionId !== sessionId) return;
      void toImplementer(chat, agent).catch(fail(`give ${chat.name} its branch back`));
    },
    removed(sessionId) {
      const agent = agents.get(sessionId);
      const chat = agent?.huddle === undefined || agent.huddle === null ? undefined : agents.get(agent.huddle);
      if (agent === undefined || chat?.chatSwitch !== 'implementer' || builderOf(agents.list(), chat)?.sessionId !== sessionId) return;
      // Already going: the chat takes the branch over and tells no one to close it.
      void toImplementer(chat, { ...agent, endedAt: agent.endedAt ?? new Date(0).toISOString() }).catch(fail(`give ${chat.name} its branch back`));
    },
  };
}

type HuddleChatMethods = Pick<DaemonMethods, 'huddle.setChat' | 'huddle.setNewAgentsOn'>;

/** The `huddle.setChat` and `huddle.setNewAgentsOn` methods: the app's, from a huddle's ⋯ menu. */
export function huddleChatHandlers<Context>(chats: Pick<HuddleChatHost, 'set' | 'setNewAgentsOn'>): RpcHandlers<HuddleChatMethods, Context> {
  return {
    'huddle.setChat': async (params) => {
      const p = paramsObject(params);
      return { agent: await chats.set(stringParam(p, 'sessionId'), p.kind as HuddleChatKind) };
    },
    'huddle.setNewAgentsOn': (params) => {
      const p = paramsObject(params);
      return { agent: chats.setNewAgentsOn(stringParam(p, 'sessionId'), oneOf(p, 'on', NEW_AGENTS_ON)) };
    },
  };
}
