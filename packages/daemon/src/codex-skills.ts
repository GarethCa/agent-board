// The skills a Codex agent can be sent as `$name`, for the list the message box opens. Codex alone knows them, so its
// app-server is asked (`skills/list`), which starts no session and spends nothing. What it answers comes from skill files
// that may be anyone's work, so each is untrusted text, held to the limits a Claude skill's file is. The process runs
// outside the project, one at a time for an account, and only this module's own is ever stopped: gently, as Codex may
// renew the account's sign-in as it starts, and one cut off before it keeps the new one could sign the account out.
// Codex's source (openai/codex at cfbdbdcc4a) is where the times come from: once its input closes it ends without
// waiting for that renewal, so what keeps the sign-in safe is how long its input stays open.
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isSkillName, MAX_DESCRIPTION, MAX_SKILLS, oneLine } from './claude-skills.ts';
import { isObject } from './json.ts';
import type { AgentSkill } from './protocol.ts';

/** How long each part of a server's life may take, in ms. */
const TIMES = {
  /** To answer, or for the one before it to be gone. */
  answer: 15_000,
  /**
   * That its input stays open after its last answer, for the next question and for a sign-in it renews: 45 s at most for
   * the request, 5 s for the lock it saves under, and the rest to spare. If that request fails, a second is not waited for.
   */
  rest: 60_000,
  /** From its input closing until it is told to end, as a script round Codex may not hear that; and what it leaves behind has as long. */
  told: 5_000,
  /** From its input closing until it is made to: Codex ends itself within 45 s of either. */
  made: 50_000,
  /** As the daemon stops: that its input stays open, if it may be renewing a sign-in just then. */
  lastOpen: 2_500,
  /** How long from its start a renewal may take: the 45 s and the 5 s. */
  renews: 50_000,
  /** As the daemon stops, both from its input closing. With `lastOpen`, inside the 5 s the daemon waits. */
  lastTold: 1_000,
  lastMade: 2_000,
};
/** The most it may print for one answer, in bytes and in lines. */
export const MAX_ANSWER = 4 * 1024 * 1024;
export const MAX_LINES = 10_000;
/** The most of what is past those that is read, and dropped, with no answer between. */
const MAX_DROPPED = 16 * MAX_ANSWER;

export interface CodexSkillsQuestion {
  /** Codex's own path. */
  path: string;
  /** The folder the agent works in. */
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export interface CodexSkills {
  /** The skills a Codex agent in `cwd` has, by name, two of one name both there. Asked once however many want it at a time. */
  list(question: CodexSkillsQuestion): Promise<AgentSkill[]>;
  /** Whether any is still up, and so may be renewing a sign-in: a daemon nobody uses waits for it before it exits. */
  busy(): boolean;
  /** Ends every server for good, as the daemon stops: none is left running after it, and none started. */
  stop(): Promise<void>;
}

interface Server {
  ask(cwd: string): Promise<AgentSkill[]>;
  /** Whether its input has closed, or is about to, so it takes no more questions. */
  leaving(): boolean;
  /** Has it end sooner, as the daemon stops. */
  stop(): Promise<void>;
  /** Settles once its process is gone, and all that one started. */
  gone: Promise<void>;
}

const failed = (why: string) => new Error(`Codex didn't list its skills: ${why}`);

export function createCodexSkills(given: Partial<typeof TIMES> = {}): CodexSkills {
  const times = { ...TIMES, ...given };
  /** The one server of each account, whichever Codex it runs: what two would both renew is the account's. */
  const servers = new Map<string, Server>();
  let stopping = false;
  return {
    async list({ path, cwd, env }) {
      const account = realFolder(env.CODEX_HOME || join(env.HOME || homedir(), '.codex'));
      const waitsUntil = Date.now() + times.answer;
      for (;;) {
        if (stopping) throw failed('the board is closing');
        const server = servers.get(account);
        if (server === undefined) break;
        if (!server.leaving()) return server.ask(cwd);
        // Two at once could each renew the sign-in, and undo the other's.
        await within(server.gone, waitsUntil - Date.now());
      }
      const server = start(path, env, times);
      servers.set(account, server);
      void server.gone.then(() => servers.delete(account));
      return server.ask(cwd);
    },
    busy: () => servers.size > 0,
    async stop() {
      stopping = true;
      await Promise.all([...servers.values()].map((server) => server.stop()));
    },
  };
}

/** `folder` as Codex knows it, links followed, so that one account is one however it is named. */
function realFolder(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch {
    return resolve(folder);
  }
}

/** Waits for the last server to be gone, `ms` at most. */
async function within(gone: Promise<void>, ms: number): Promise<void> {
  let late: NodeJS.Timeout | undefined;
  const tooLate = new Promise<never>((_, reject) => (late = setTimeout(() => reject(failed('the last one asked is still closing')), Math.max(0, ms))));
  await Promise.race([gone, tooLate]).finally(() => clearTimeout(late));
}

function start(path: string, env: NodeJS.ProcessEnv, times: typeof TIMES): Server {
  // In a process group of its own, as `codex` is often a script round the real one: ended together, neither is left behind.
  const child = spawn(path, ['app-server'], { cwd: tmpdir(), env, stdio: ['pipe', 'pipe', 'ignore'], detached: true });
  /** Signals the group, or with 0 asks whether any of it is there; Windows has no groups, so only the child. */
  const signal = (name: NodeJS.Signals | 0): boolean => {
    if (child.pid === undefined) return false;
    try {
      return process.platform === 'win32' ? child.kill(name) : process.kill(-child.pid, name);
    } catch {
      return false;
    }
  };
  /** The questions not answered yet, by the id each was asked with. */
  const asked = new Map<number, { cwd: string; answer: Promise<AgentSkill[]>; settle(result: AgentSkill[] | Error): void }>();
  let lastId = 1;
  /** What waits to be said until it has answered the first word, as it refuses anything before; nothing once it has. */
  let unsaid: object[] | undefined = [];
  const chunks: Buffer[] = [];
  let [size, lines] = [0, 0];
  /** In a line too long to keep, up to its end. */
  let skipping = false;
  let dropped = 0;
  let leaving = false;
  /** Why it is asked nothing more, though its input stays open for what it may be doing. */
  let refused: Error | undefined;
  /** It let a question go unanswered: until it answers one, the next don't keep it up. */
  let stuck = false;
  const started = Date.now();
  let [exited, over] = [false, false];
  let resting: NodeJS.Timeout | undefined;
  let ending: NodeJS.Timeout[] = [];

  let left!: () => void;
  const gone = new Promise<void>((resolve) => (left = resolve));
  const settleAll = (why: Error) => {
    for (const { settle } of asked.values()) settle(why);
  };
  const rest = () => void (resting ??= setTimeout(() => leave('it took too long'), times.rest));
  /** Has it end: its input closed, now or after `open`, then told to, then made to. */
  const leave = (why: string, { open, told, made } = { open: 0, told: times.told, made: times.made }) => {
    leaving = true;
    clearTimeout(resting);
    settleAll(failed(why));
    for (const each of ending) clearTimeout(each);
    ending = [
      setTimeout(() => child.stdin.end(), open),
      setTimeout(() => signal('SIGTERM'), open + told),
      setTimeout(() => signal('SIGKILL'), open + made),
    ];
  };
  /** Asks it nothing more, and lets it rest before it ends. */
  const refuse = (why: string) => {
    refused ??= failed(why);
    settleAll(refused);
    rest();
  };
  /** Its own process has ended, so nothing it left behind is worth waiting for. */
  const clear = () => {
    if (!over) ending.push(setTimeout(() => signal('SIGTERM'), 0), setTimeout(() => signal('SIGKILL'), times.told));
  };
  /** Once its own process has ended: the rest of its group has until it is made to. */
  const follow = () => {
    if (!leaving || signal(0)) return void setTimeout(follow, 50);
    over = true;
    for (const each of ending) clearTimeout(each);
    left();
  };

  const say = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const hear = (line: string) => {
    const answer = parsed(line);
    if (!isObject(answer) || typeof answer.id !== 'number' || 'method' in answer) return;
    if (answer.id === 1 && unsaid !== undefined) {
      if (isObject(answer.error)) return refuse(errorOf(answer.error));
      for (const message of [{ method: 'initialized' }, ...unsaid]) say(message);
      unsaid = undefined;
      return;
    }
    const question = asked.get(answer.id);
    if (question === undefined) return;
    [size, lines, dropped] = [0, 0, 0];
    stuck = false;
    clearTimeout(resting);
    resting = undefined;
    const skills = isObject(answer.error) ? undefined : skillsOf(answer.result);
    const why = isObject(answer.error) ? errorOf(answer.error) : 'its answer could not be read';
    question.settle(skills ?? failed(why));
  };
  /** What came was too much for one answer, and is dropped. The next is read: one folder's skills don't cost another its own. */
  const drop = () => {
    // Too many lines count as much as too many bytes, as empty ones have none.
    dropped += Math.max(size, MAX_ANSWER);
    [size, lines] = [0, 0];
    chunks.length = 0;
    stuck = true;
    // Of several, whose it was can't be told: the others get theirs, and it runs out of time.
    if (asked.size === 1) settleAll(failed('its answer was too long'));
    if (dropped <= MAX_DROPPED) return;
    // Read no further, so one that prints without end waits.
    child.stdout.pause();
    refuse('it prints without end');
  };
  child.stdout.on('data', (chunk: Buffer) => {
    let from = 0;
    while (from < chunk.length && !leaving && refused === undefined) {
      const end = chunk.indexOf(10, from);
      const part = chunk.subarray(from, end === -1 ? chunk.length : end);
      from += part.length + 1;
      size += part.length;
      if (end !== -1) lines += 1;
      if (skipping) {
        dropped += size;
        size = 0;
        skipping = end === -1;
        if (dropped > MAX_DROPPED) drop();
      } else if (size > MAX_ANSWER || lines > MAX_LINES) {
        skipping = end === -1;
        drop();
      } else {
        // An empty line says nothing, and there may be any number.
        if (part.length > 0) chunks.push(part);
        if (end !== -1 && chunks.length > 0) hear(Buffer.concat(chunks.splice(0)).toString('utf8'));
      }
    }
  });
  const ended = (why: string) => {
    if (!leaving) leave(why);
    if (exited) clear();
  };
  child.on('error', (error) => {
    // One that never started has no end to wait for.
    if (child.pid !== undefined) return;
    ended(error.message);
    follow();
  });
  child.on('close', () => ended('it ended first'));
  // Something it started may hold its output open after it, so that never closes: what it had said is in well before this.
  child.on('exit', () => {
    exited = true;
    setTimeout(() => ended('it ended first'), leaving ? 0 : 500);
    follow();
  });
  // One that ends before it reads all it is told leaves an EPIPE here: its end says what happened.
  child.stdin.on('error', () => {});
  say({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-board', title: 'agent-board', version: '1' } } });

  const ask = (cwd: string): Promise<AgentSkill[]> => {
    if (refused !== undefined) return Promise.reject(refused);
    for (const question of asked.values()) if (question.cwd === cwd) return question.answer;
    if (!stuck) {
      clearTimeout(resting);
      resting = undefined;
    }
    const id = ++lastId;
    let settle!: (result: AgentSkill[] | Error) => void;
    const answer = new Promise<AgentSkill[]>((resolve, reject) => {
      // Only the question is given up: Codex may be slow because it is renewing the sign-in.
      const late = setTimeout(() => {
        stuck = true;
        settle(failed('it took too long'));
        rest();
      }, times.answer);
      settle = (result) => {
        clearTimeout(late);
        asked.delete(id);
        if (asked.size === 0 && !leaving) rest();
        if (result instanceof Error) reject(result);
        else resolve(result);
      };
    });
    asked.set(id, { cwd, answer, settle });
    // Read afresh: a server that stays up would answer the next time from what it kept.
    const question = { id, method: 'skills/list', params: { cwds: [cwd], forceReload: true } };
    if (unsaid === undefined) say(question);
    else unsaid.push(question);
    return answer;
  };

  return {
    ask,
    leaving: () => leaving,
    stop: () => {
      const renewing = asked.size > 0 || stuck || Date.now() - started < times.renews;
      // One whose input has closed is past keeping open.
      const open = renewing && !child.stdin.writableEnded ? times.lastOpen : 0;
      leave('the board is closing', { open, told: times.lastTold, made: times.lastMade });
      return gone;
    },
    gone,
  };
}

const errorOf = ({ message }: Record<string, unknown>): string => oneLine(message, 200) ?? 'it gave an error';

function parsed(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** The skills in Codex's answer for the one folder asked about; undefined for one of another shape. */
function skillsOf(result: unknown): AgentSkill[] | undefined {
  if (!isObject(result) || !Array.isArray(result.data)) return undefined;
  const listed = result.data.filter(isObject).flatMap((each) => (Array.isArray(each.skills) ? each.skills : []));
  return listed
    .flatMap(skillOf)
    .slice(0, MAX_SKILLS)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function skillOf(skill: unknown): AgentSkill[] {
  if (!isObject(skill) || skill.enabled === false || !isSkillName(skill.name)) return [];
  // What it says of itself to people comes before what it tells the model.
  const told = [isObject(skill.interface) ? skill.interface.shortDescription : undefined, skill.shortDescription, skill.description];
  const description = told.map((each) => oneLine(each, MAX_DESCRIPTION)).find((each) => each !== null) ?? null;
  return [{ name: skill.name, description, expects: null, from: sourceOf(skill) }];
}

function sourceOf({ pluginId, scope }: Record<string, unknown>): AgentSkill['from'] {
  if (typeof pluginId === 'string') return 'plugin';
  switch (String(scope).toLowerCase()) {
    case 'repo':
      return 'project';
    case 'user':
      return 'yours';
    default:
      return 'built-in';
  }
}
