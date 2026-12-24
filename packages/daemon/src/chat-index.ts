import { rmSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as yieldToEvents } from 'node:timers/promises';
import { keyedQueue } from './keyed-queue.ts';
import { makePrivateFile } from './private-files.ts';
import type { ChatEntry, ChatSearchHit, ChatSearchResult, ChatSearchSession, Harness } from './protocol.ts';
import { createTranscriptParser } from './transcript-adapters.ts';

/**
 * The words of agents' conversations, for ⌘K to find an agent by what was said in its chat. A database of its own
 * (`search.db`, beside the board's), so it can be deleted and built again without touching the board: an SQLite FTS5
 * word index (`porter unicode61`, so `retry` finds `retries`), its last word matched as a prefix as it is typed.
 *
 * Only what was written: the user's messages, the agents' replies, the messages agents, clocks and the board typed at
 * them, and the input of the tools they called (the command run, the file read, never its contents or its output).
 * Not tool output, not thinking: they are nearly all of a transcript's size, where pasted secrets and file dumps live,
 * and they hold every common word.
 *
 * Each transcript is read from where the last read stopped, by byte offset, a megabyte at a time, so a turn's end adds
 * only that turn. A session keeps at most `maxSessionBytes` of words, its first message and its latest; one longer goes
 * from its oldest. A search returns, for each session it matched, how many messages did and the words around the latest
 * few: never more of a message than that.
 */
export interface ChatIndex {
  /** Reads what is new in the session's transcript at `path` into the index. One session's reads run one at a time. */
  catchUp(sessionId: string, harness: Harness, path: string): Promise<void>;
  /** The sessions whose messages hold every word of `query`, the one with the latest match first; none for a query with no word to find. */
  search(query: string): ChatSearchResult;
  /** Drops what the index holds of the session, once any read of it under way has finished. */
  forget(sessionId: string): Promise<void>;
  /** Drops everything it holds, to be read again; a read under way stops where it is, adding nothing more. */
  clear(): void;
  /** The sessions it holds words of. */
  sessions(): string[];
  close(): void;
}

export interface ChatIndexOptions {
  /** The database file; `:memory:` for one that lasts as long as the index. */
  path: string;
  log(message: string): void;
  /** The most words a session keeps, in bytes: `MAX_SESSION_BYTES` by default. */
  maxSessionBytes?: number;
}

/** The most words a session keeps: the last two weeks or so of the busiest orchestrator's, more than most ever write. */
const MAX_SESSION_BYTES = 5 * 1024 * 1024;
/** How many sessions a search returns, the one with the latest match first. */
const MAX_SESSIONS = 50;
/** How many of a session's messages a search returns the words of, the latest first. */
const MAX_HITS = 10;
/**
 * A session's messages are numbered from its own number times this: the session a match is in is its number's high
 * half, read without looking a row up, and a session's messages are one range of the index.
 */
const SESSION_SPAN = 2 ** 32;
/** The version of the tables: a file of another is made again. */
const SCHEMA_VERSION = 1;
/** The longest message it keeps: a reply this long is a document, and its start says what it is. */
const MAX_MESSAGE_CHARS = 20_000;
/** How much of the file one read takes at a time. */
const READ_CHUNK_BYTES = 1024 * 1024;
/** The longest line it reads; a longer one is a tool's output and is skipped. */
const MAX_LINE_BYTES = 16 * 1024 * 1024;
/** How many letters a snippet keeps before its first match, and in all. */
const SNIPPET = { lead: 40, length: 180 } as const;
/** A query needs a word this long before it is searched: one or two letters find nearly every message. */
const MIN_QUERY_LETTERS = 3;
/** A word shorter than this is left out of a query. */
const MIN_WORD_LETTERS = 2;
/** The inputs of a tool call that are what it did, not what it wrote: an `Edit`'s old and new text, a `Write`'s content are left out. */
const CALL_FIELDS = ['command', 'cmd', 'description', 'prompt', 'query', 'pattern', 'url', 'file_path', 'path', 'message', 'question', 'title', 'summary'] as const;

const MARK_START = '\u0001';
const MARK_END = '\u0002';
const NEWLINE = 0x0a;

/** One message, as it is indexed. */
interface Message {
  who: string;
  /** A message typed to the agent, its reply, or the input of a tool it called. */
  kind: 'user' | 'assistant' | 'tool-call';
  at: string | null;
  text: string;
}

export function createChatIndex({ path, log, maxSessionBytes = MAX_SESSION_BYTES }: ChatIndexOptions): ChatIndex {
  const db = openDatabase(path, log);
  const selectNumber = db.prepare('SELECT n FROM chat_sessions WHERE session = ?');
  const insertNumber = db.prepare('INSERT INTO chat_sessions (session) VALUES (?)');
  const selectNames = db.prepare('SELECT n, session FROM chat_sessions');
  const selectLastId = db.prepare('SELECT max(id) AS id FROM chat_messages WHERE id BETWEEN ? AND ?');
  const insertMessage = db.prepare('INSERT INTO chat_messages (id, file, who, kind, at, bytes) VALUES (?, ?, ?, ?, ?, ?)');
  const insertText = db.prepare('INSERT INTO chat_text (rowid, text) VALUES (?, ?)');
  const selectFile = db.prepare('SELECT ino, offset FROM chat_files WHERE path = ?');
  const upsertFile = db.prepare('INSERT INTO chat_files (path, session, ino, offset) VALUES (?, ?, ?, ?) ON CONFLICT (path) DO UPDATE SET session = excluded.session, ino = excluded.ino, offset = excluded.offset');
  const selectBytes = db.prepare('SELECT coalesce(sum(bytes), 0) AS bytes FROM chat_messages WHERE id BETWEEN ? AND ?');
  const selectOldest = db.prepare('SELECT id, bytes FROM chat_messages WHERE id BETWEEN ? AND ? ORDER BY id LIMIT -1 OFFSET 1');
  const deleteMessage = db.prepare('DELETE FROM chat_messages WHERE id = ?');
  const deleteText = db.prepare('DELETE FROM chat_text WHERE rowid = ?');
  const deleteRangeMessages = db.prepare('DELETE FROM chat_messages WHERE id BETWEEN ? AND ?');
  const deleteRangeText = db.prepare('DELETE FROM chat_text WHERE rowid BETWEEN ? AND ?');
  const deleteNumber = db.prepare('DELETE FROM chat_sessions WHERE session = ?');
  const deleteSessionFiles = db.prepare('DELETE FROM chat_files WHERE session = ?');
  const deletePathFile = db.prepare('DELETE FROM chat_files WHERE path = ?');
  const selectFileIds = db.prepare('SELECT id FROM chat_messages WHERE file = ?');
  const deleteFileMessages = db.prepare('DELETE FROM chat_messages WHERE file = ?');
  const selectSessions = db.prepare('SELECT session FROM chat_sessions');
  // The matches from the index alone, the latest first: the session each is in is its rowid's high half, so no row is
  // looked up for it.
  const matches = db.prepare('SELECT rowid AS id FROM chat_text WHERE chat_text MATCH ? ORDER BY rowid DESC');
  const countSessions = db.prepare('SELECT count(*) AS count FROM chat_sessions');
  db.exec(`CREATE VIRTUAL TABLE temp.chat_marks USING fts5 (text, tokenize = 'porter unicode61')`);
  const marked = db.prepare(
    'SELECT k.rowid AS id, m.who AS who, m.at AS at, highlight(chat_marks, 0, char(1), char(2)) AS text FROM temp.chat_marks k JOIN chat_messages m ON m.id = k.rowid WHERE chat_marks MATCH ?',
  );
  const queue = keyedQueue();
  let closed = false;
  /** Bumped as the index is emptied: a read begun before stops. */
  let epoch = 0;

  /** Runs `change` as one transaction: thousands of rows written or dropped in one go, not one commit each. */
  const inTransaction = (change: () => void) => {
    db.exec('BEGIN');
    try {
      change();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  /** The first and last message id the session's number gives it. */
  const rangeOf = (n: number) => [n * SESSION_SPAN, (n + 1) * SESSION_SPAN - 1] as const;
  const numberOf = (sessionId: string) => (selectNumber.get(sessionId) as { n: number } | undefined)?.n;

  /** Drops the messages read from one file, written over or cut short since. */
  const dropFile = (file: string) =>
    inTransaction(() => {
      for (const { id } of selectFileIds.all(file) as { id: number }[]) deleteText.run(id);
      deleteFileMessages.run(file);
      deletePathFile.run(file);
    });

  /** Drops the session's oldest messages but its first, until it keeps no more than `maxSessionBytes`. */
  const trim = (n: number) => {
    let over = (selectBytes.get(...rangeOf(n)) as { bytes: number }).bytes - maxSessionBytes;
    if (over <= 0) return;
    const oldest = selectOldest.all(...rangeOf(n)) as { id: number; bytes: number }[];
    inTransaction(() => {
      for (const { id, bytes } of oldest) {
        if (over <= 0) break;
        deleteText.run(id);
        deleteMessage.run(id);
        over -= bytes;
      }
    });
  };

  /** Adds a batch of a file's messages and where its read got to, together: a crash between the two would read them twice. */
  const add = (n: number, sessionId: string, file: string, ino: number, offset: number, messages: readonly Message[]) => {
    const [first, last] = rangeOf(n);
    let id = ((selectLastId.get(first, last) as { id: number | null }).id ?? first - 1) + 1;
    inTransaction(() => {
      for (const message of messages) {
        insertMessage.run(id, file, message.who, message.kind, message.at, Buffer.byteLength(message.text));
        insertText.run(id, message.text);
        id++;
      }
      upsertFile.run(file, sessionId, ino, offset);
    });
  };

  async function read(sessionId: string, harness: Harness, file: string, begun: number): Promise<void> {
    let info;
    if (epoch !== begun) return;
    try {
      info = await stat(file);
    } catch {
      return; // Not written yet, or gone: there is nothing new to read.
    }
    const known = selectFile.get(file) as { ino: number; offset: number } | undefined;
    // Written over or cut short: read again from the start.
    const fresh = known === undefined || known.ino !== info.ino || known.offset > info.size;
    if (fresh && known !== undefined) dropFile(file);
    let offset = fresh ? 0 : known.offset;
    if (offset >= info.size) return;
    const n = numberOf(sessionId) ?? Number(insertNumber.run(sessionId).lastInsertRowid);
    const stopped = () => closed || epoch !== begun;
    const handle = await open(file, 'r');
    try {
      // A parser read from the middle needs the file's first line, where Codex names its version: its entries were read before.
      // A first line that is not JSON at all says nothing of the file's version: left out.
      const head = await firstLine(handle);
      const readableHead = head !== undefined && isJson(head) ? head : undefined;
      const parserFrom = (middle: boolean) => {
        const parser = createTranscriptParser(harness);
        if (middle && readableHead !== undefined) parser.push(readableHead);
        return parser;
      };
      let parser = parserFrom(offset > 0);
      /** How many lines it couldn't read and went past; whether it can read none of the file, as its first line says. */
      let unreadable = 0;
      let unsupported = false;
      let partial = Buffer.alloc(0);
      /** Inside a line too long to keep, from where it starts: a read that stops in it starts there next time. */
      let skipping = false;
      let skipFrom = 0;
      const buffer = Buffer.alloc(READ_CHUNK_BYTES);
      let at = offset;
      while (at < info.size && !stopped()) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(READ_CHUNK_BYTES, info.size - at), at);
        if (bytesRead === 0) break;
        at += bytesRead;
        const chunk = Buffer.concat([partial, buffer.subarray(0, bytesRead)]);
        const messages: Message[] = [];
        let start = 0;
        for (let end = chunk.indexOf(NEWLINE); end !== -1; end = chunk.indexOf(NEWLINE, start)) {
          const line = chunk.subarray(start, end);
          start = end + 1;
          if (skipping) {
            skipping = false;
            continue;
          }
          if (unsupported) continue;
          for (const entry of parser.push(line.toString('utf8'))) {
            const message = messageOf(entry);
            if (message !== undefined) messages.push(message);
          }
          // One line it can't read (cut short by a crash, say) loses only that line: it reads on with a parser fresh
          // from the file's first line. One that can't read even that can read none of the file.
          if (parser.done) {
            if (unreadable++ === 0) log(`skipped a line of ${file} it could not read: ${parser.unsupported}`);
            parser = parserFrom(true);
            unsupported = parser.done;
          }
        }
        // A line this long is a tool's output: skipped to its end.
        if (!skipping && chunk.length - start > MAX_LINE_BYTES) {
          skipping = true;
          skipFrom = at - (chunk.length - start);
        }
        partial = skipping ? Buffer.alloc(0) : Buffer.from(chunk.subarray(start));
        if (stopped()) return;
        offset = at - partial.length;
        add(n, sessionId, file, info.ino, skipping ? skipFrom : offset, messages);
        // Room for the daemon's other work between megabytes of a long transcript.
        await yieldToEvents();
      }
      if (!stopped()) trim(n);
    } finally {
      await handle.close();
    }
  }

  return {
    catchUp(sessionId, harness, file) {
      // Asked for before the index is emptied, it reads nothing after.
      const begun = epoch;
      return queue(sessionId, async () => {
        if (closed) return;
        try {
          await read(sessionId, harness, file, begun);
        } catch (error) {
          log(`could not index the conversation of ${sessionId}: ${(error as Error).message}`);
        }
      });
    },

    search(query) {
      const match = ftsQuery(query);
      if (match === undefined || closed) return { sessions: [] };
      // Each session's latest few matches, read until every session has its few: a word most messages hold stops early.
      const sessionCount = (countSessions.get() as { count: number }).count;
      const latest = new Map<number, number[]>();
      let filled = 0;
      for (const { id } of matches.iterate(match) as Iterable<{ id: number }>) {
        const n = Math.floor(id / SESSION_SPAN);
        let ids = latest.get(n);
        if (ids === undefined) latest.set(n, (ids = []));
        if (ids.length === MAX_HITS) continue;
        ids.push(id);
        if (ids.length === MAX_HITS && ++filled === sessionCount) break;
      }
      if (latest.size === 0) return { sessions: [] };
      const names = new Map((selectNames.all() as { n: number; session: string }[]).map((row) => [row.n, row.session]));
      const found = [...latest].flatMap(([n, ids]) => {
        const sessionId = names.get(n);
        return sessionId === undefined ? [] : [{ sessionId, ids }];
      });
      // Marked in a table of only the hits: a `highlight` in the index reads every match of the query again, each row.
      const wanted = found.flatMap((entry) => entry.ids);
      db.exec('DELETE FROM temp.chat_marks');
      for (let from = 0; from < wanted.length; from += 500) {
        const some = wanted.slice(from, from + 500);
        db.prepare(`INSERT INTO temp.chat_marks (rowid, text) SELECT rowid, text FROM main.chat_text WHERE rowid IN (${some.map(() => '?').join(', ')})`).run(...some);
      }
      const hits = new Map<number, ChatSearchHit>();
      for (const row of marked.all(match) as { id: number; who: string; at: string | null; text: string }[]) {
        hits.set(row.id, { who: row.who, at: row.at, ...snippetOf(row.text) });
      }
      const sessions: ChatSearchSession[] = found
        .map(({ sessionId, ids }) => ({ sessionId, hits: ids.flatMap((id) => hits.get(id) ?? []) }))
        .filter((session) => session.hits.length > 0)
        .sort((a, b) => (b.hits[0]!.at ?? '').localeCompare(a.hits[0]!.at ?? ''))
        .slice(0, MAX_SESSIONS);
      return { sessions };
    },

    forget(sessionId) {
      return queue(sessionId, async () => {
        if (closed) return;
        const n = numberOf(sessionId);
        inTransaction(() => {
          if (n !== undefined) {
            deleteRangeText.run(...rangeOf(n));
            deleteRangeMessages.run(...rangeOf(n));
          }
          deleteNumber.run(sessionId);
          deleteSessionFiles.run(sessionId);
        });
      });
    },

    sessions() {
      return closed ? [] : (selectSessions.all() as { session: string }[]).map((row) => row.session);
    },

    clear() {
      if (closed) return;
      epoch++;
      db.exec('DELETE FROM chat_text; DELETE FROM chat_messages; DELETE FROM chat_files; DELETE FROM chat_sessions;');
    },

    close() {
      closed = true;
      db.close();
    },
  };
}

/** Opens the index, made afresh if it is missing, can't be read, or was written by another version of this. */
function openDatabase(path: string, log: (message: string) => void): DatabaseSync {
  const make = () => {
    if (path !== ':memory:') makePrivateFile(path);
    const db = new DatabaseSync(path);
    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    const empty = db.prepare("SELECT count(*) AS count FROM sqlite_master").get() as { count: number };
    if (version !== SCHEMA_VERSION && empty.count > 0) {
      db.close();
      throw new Error(`it is of version ${version}, not ${SCHEMA_VERSION}`);
    }
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA user_version = ${SCHEMA_VERSION};
      CREATE TABLE IF NOT EXISTS chat_sessions (n INTEGER PRIMARY KEY, session TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS chat_messages (id INTEGER PRIMARY KEY, file TEXT, who TEXT NOT NULL, kind TEXT NOT NULL, at TEXT, bytes INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS chat_messages_file ON chat_messages (file);
      CREATE TABLE IF NOT EXISTS chat_files (path TEXT PRIMARY KEY, session TEXT NOT NULL, ino INTEGER NOT NULL, offset INTEGER NOT NULL);
      CREATE VIRTUAL TABLE IF NOT EXISTS chat_text USING fts5 (text, tokenize = 'porter unicode61');
    `);
    return db;
  };
  try {
    return make();
  } catch (error) {
    if (path === ':memory:') throw error;
    log(`the conversation search index could not be opened (${(error as Error).message}): it is made again`);
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${path}${suffix}`, { force: true });
    return make();
  }
}

/** The first line of the file, if it has one shorter than `MAX_LINE_BYTES`. */
async function firstLine(handle: Awaited<ReturnType<typeof open>>): Promise<string | undefined> {
  const buffer = Buffer.alloc(READ_CHUNK_BYTES);
  let read = Buffer.alloc(0);
  for (let at = 0; read.length <= MAX_LINE_BYTES; ) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, at);
    if (bytesRead === 0) return undefined;
    at += bytesRead;
    read = Buffer.concat([read, buffer.subarray(0, bytesRead)]);
    const end = read.indexOf(NEWLINE);
    if (end !== -1) return read.subarray(0, end).toString('utf8');
  }
  return undefined;
}

function isJson(line: string): boolean {
  try {
    JSON.parse(line);
    return true;
  } catch {
    return false;
  }
}

/** What of a chat entry is indexed: a message's text and who wrote it, a tool call's input; nothing of the rest. */
export function messageOf(entry: ChatEntry): Message | undefined {
  const at = entry.at ?? null;
  const kept = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE_CHARS);
  if (entry.kind === 'user') {
    const text = kept(entry.text);
    return text === '' ? undefined : { who: entry.from?.name ?? 'you', kind: 'user', at, text };
  }
  if (entry.kind === 'assistant') {
    const text = kept(entry.text);
    return text === '' ? undefined : { who: 'agent', kind: 'assistant', at, text };
  }
  if (entry.kind === 'tool-call') {
    const input = callInput(entry.input);
    const text = kept(input === '' ? '' : `${entry.name} ${input}`);
    return input === '' ? undefined : { who: 'agent', kind: 'tool-call', at, text };
  }
  return undefined;
}

/** The parts of a tool call's input that say what it did (`CALL_FIELDS`): the whole of a tool's free text. */
function callInput(input: unknown): string {
  if (typeof input === 'string') return input;
  if (typeof input !== 'object' || input === null) return '';
  const record = input as Record<string, unknown>;
  return CALL_FIELDS.flatMap((field) => (typeof record[field] === 'string' ? [record[field]] : [])).join(' ');
}

/**
 * The FTS5 query for what was typed: each word quoted, every one needed, the last a prefix as it is still being typed.
 * Words of one letter are left out. Undefined without a word of `MIN_QUERY_LETTERS` letters, which would match nearly every message.
 */
export function ftsQuery(query: string): string | undefined {
  const typed = query.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!typed.some((word) => word.length >= MIN_QUERY_LETTERS)) return undefined;
  const typing = !/[\s\p{P}]$/u.test(query);
  // A word of a letter, or the prefix of one, matches nearly every message: left out.
  return typed
    .flatMap((word, index) => (word.length < MIN_WORD_LETTERS ? [] : [`"${word}"${typing && index === typed.length - 1 ? '*' : ''}`]))
    .join(' ');
}

/**
 * The words around the first match of a message FTS5 marked (`MARK_START` … `MARK_END`): from a word some way before
 * it, to a word `SNIPPET.length` letters on, with an ellipsis where it was cut, and the letters each match took.
 */
export function snippetOf(marked: string): { text: string; marks: number[] } {
  let text = '';
  const marks: number[] = [];
  let inside = false;
  for (const char of marked) {
    if (char === MARK_START) inside = true;
    else if (char === MARK_END) inside = false;
    else {
      if (inside) marks.push(text.length);
      text += char;
    }
  }
  const first = marks[0] ?? 0;
  let from = 0;
  if (first > SNIPPET.lead) {
    const space = text.lastIndexOf(' ', first - SNIPPET.lead / 2);
    from = space === -1 || space < first - SNIPPET.lead * 2 ? first - SNIPPET.lead / 2 : space + 1;
  }
  let to = text.length;
  if (to - from > SNIPPET.length) {
    const space = text.indexOf(' ', from + SNIPPET.length);
    to = space === -1 ? text.length : space;
  }
  const lead = from > 0 ? '…' : '';
  const cut = `${lead}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
  return { text: cut, marks: marks.filter((at) => at >= from && at < to).map((at) => at - from + lead.length) };
}
