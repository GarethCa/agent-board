import type { ChatIndex } from './chat-index.ts';
import type { ChatSearchResult, Harness } from './protocol.ts';

/**
 * Keeps the conversation index (`chat-index.ts`) up to date with the agents on the boards, while Settings'
 * `searchChats` is on: each agent's new words read as its turn ends, every agent's caught up as the daemon starts (the
 * latest active first, a few at a time, in the background), an agent's dropped as its tile is removed. Off, nothing
 * is read and the index is emptied; turned back on, it is read again.
 */
export interface ChatSearch {
  /** The `chats.search` method: the agents on the boards whose conversations match, the latest match first. */
  search(query: string): ChatSearchResult;
  /** Reads what the agent said in the turn that just ended. */
  turnEnded(sessionId: string): void;
  /** Drops the agent's conversation, its tile removed. */
  removed(sessionId: string): void;
  /** Turns indexing on (reading every agent's conversation) or off (emptying the index). */
  setEnabled(on: boolean): void;
  /** The `chats.clearIndex` method: empties the index, and reads it again while it is on. */
  clearIndex(): Promise<void>;
  /** Reads every agent's conversation, the latest active first; resolves when it is done or stopped. */
  catchUpAll(): Promise<void>;
}

export interface ChatSearchOptions {
  index: ChatIndex;
  enabled(): boolean;
  /** The agents on the boards, each with when it was last active, to read the latest first. */
  sessions(): readonly { sessionId: string; activeAt: string }[];
  /** The agent's harness and transcripts, undefined once it is gone (`AgentHost.conversationFiles`). */
  files(sessionId: string): { harness: Harness; paths: readonly string[] } | undefined;
  /** How many agents' conversations are read at once as the daemon starts. */
  concurrency?: number;
}

const EMPTY: ChatSearchResult = { sessions: [] };

export function createChatSearch({ index, enabled, sessions, files, concurrency = 2 }: ChatSearchOptions): ChatSearch {
  /** Bumped by each catch-up of every agent, and by turning indexing off: an older catch-up stops at its next agent. */
  let run = 0;

  const read = async (sessionId: string) => {
    const known = files(sessionId);
    if (known === undefined) return;
    for (const path of known.paths) await index.catchUp(sessionId, known.harness, path);
  };

  const catchUpAll = async () => {
    const mine = ++run;
    if (!enabled()) return;
    const onBoard = sessions();
    const kept = new Set(onBoard.map((each) => each.sessionId));
    // Agents removed while it was off, or while the daemon was down, are dropped.
    await Promise.all(index.sessions().filter((sessionId) => !kept.has(sessionId)).map((sessionId) => index.forget(sessionId)));
    const queue = [...onBoard].sort((a, b) => b.activeAt.localeCompare(a.activeAt)).map((each) => each.sessionId);
    const worker = async () => {
      for (let next = queue.shift(); next !== undefined && mine === run; next = queue.shift()) await read(next);
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
  };

  return {
    search(query) {
      if (!enabled()) return EMPTY;
      const found = index.search(query);
      return { sessions: found.sessions.filter((session) => files(session.sessionId) !== undefined) };
    },

    turnEnded(sessionId) {
      if (enabled()) void read(sessionId);
    },

    removed(sessionId) {
      void index.forget(sessionId);
    },

    setEnabled(on) {
      if (on) {
        void catchUpAll();
      } else {
        run++;
        index.clear();
      }
    },

    async clearIndex() {
      run++;
      index.clear();
      if (enabled()) void catchUpAll();
    },

    catchUpAll,
  };
}
