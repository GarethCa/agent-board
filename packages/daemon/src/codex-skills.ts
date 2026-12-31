// The skills a Codex agent can be sent as `$name`, for the list the message box opens. Codex alone knows them, so its
// app-server is asked (`skills/list`), which starts no session and spends nothing. What it answers comes from skill files
// that may be anyone's work, so each is untrusted text, held to the limits a Claude skill's file is. The process runs
// outside the project, one at a time for an account, and only this module's own is ever stopped: gently, as Codex may
// renew the account's sign-in as it starts, and one cut off before it keeps the new one could sign the account out.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { isSkillName, MAX_DESCRIPTION, MAX_SKILLS, oneLine } from './claude-skills.ts';
import { isObject } from './json.ts';
import type { AgentSkill } from './protocol.ts';

/** How long each part of a server's life may take, in ms. */
const TIMES = {
  /** To answer. */
  answer: 15_000,
  /** That it stays up after its last answer, for the next question and to finish what it does as it starts. */
  rest: 10_000,
  /** To end once its input is closed, and again once told to, before it is made to. */
  end: 5_000,
};
/** The same as the daemon stops, which waits 5 s at most: from its input closing until it is told to end, and until it is made to. */
const LAST_MS = { told: 1_500, made: 3_500 };
/** The most it may print for one answer before it is stopped, in bytes and in lines. */
export const MAX_ANSWER = 4 * 1024 * 1024;
export const MAX_LINES = 10_000;

export interface CodexSkillsOptions {
  /** Codex's own path. */
  path: string;
  /** The folder the agent works in. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  times?: Partial<typeof TIMES>;
}

interface Server {
  ask(cwd: string): Promise<AgentSkill[]>;
  /** Whether it has been told to end, so takes no more questions. */
  leaving(): boolean;
  /** Has it end sooner, as the daemon stops. */
  stop(): Promise<void>;
  /** Settles once its process is gone, and all that one started. */
  gone: Promise<void>;
}

/** The one server of each account. */
const servers = new Map<string, Server>();
/** The daemon is stopping, so no more are started: a second would have to end after the first, past the time there is. */
let stopping = false;

/** The skills a Codex agent in `cwd` has, by name, two of one name both there. Asked once however many want it at a time. */
export async function codexSkills({ path, cwd, env, times }: CodexSkillsOptions): Promise<AgentSkill[]> {
  const key = JSON.stringify([path, env.CODEX_HOME, env.HOME]);
  for (;;) {
    const server = servers.get(key);
    if (server === undefined) break;
    if (!server.leaving()) return server.ask(cwd);
    // Two at once could each renew the sign-in, and undo the other's.
    await server.gone;
  }
  if (stopping) throw new Error("Codex didn't list its skills: the board is closing");
  const server = start(path, env, { ...TIMES, ...times });
  servers.set(key, server);
  void server.gone.then(() => servers.delete(key));
  return server.ask(cwd);
}

/** Ends every server, as the daemon stops, and fails what was waiting to start one: none is left running after it. */
export async function stopCodexSkills(): Promise<void> {
  stopping = true;
  await Promise.all([...servers.values()].map((server) => server.stop()));
  // A daemon may start again in the same process, as in tests.
  stopping = false;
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
  let leaving = false;
  let resting: NodeJS.Timeout | undefined;
  let ending: NodeJS.Timeout | undefined;

  let left!: () => void;
  const gone = new Promise<void>((resolve) => (left = resolve));
  /** Has it end: its input closed, then told to, then made to. */
  const leave = (why: string) => {
    if (leaving) return;
    leaving = true;
    clearTimeout(resting);
    for (const { settle } of asked.values()) settle(new Error(`Codex didn't list its skills: ${why}`));
    child.stdin.end();
    ending = setTimeout(() => {
      signal('SIGTERM');
      ending = setTimeout(() => signal('SIGKILL'), times.end);
    }, times.end);
  };
  /** Once its own process has ended: the rest of its group has until it is made to. */
  const follow = () => {
    if (!leaving || signal(0)) return void setTimeout(follow, 50);
    clearTimeout(ending);
    left();
  };

  const say = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const hear = (line: string) => {
    const answer = parsed(line);
    if (!isObject(answer) || typeof answer.id !== 'number' || 'method' in answer) return;
    if (answer.id === 1 && unsaid !== undefined) {
      if (isObject(answer.error)) return leave(errorOf(answer.error));
      for (const message of [{ method: 'initialized' }, ...unsaid]) say(message);
      unsaid = undefined;
      return;
    }
    const question = asked.get(answer.id);
    if (question === undefined) return;
    [size, lines] = [0, 0];
    const skills = isObject(answer.error) ? undefined : skillsOf(answer.result);
    const why = isObject(answer.error) ? errorOf(answer.error) : 'its answer could not be read';
    question.settle(skills ?? new Error(`Codex didn't list its skills: ${why}`));
  };
  child.stdout.on('data', (chunk: Buffer) => {
    if (leaving) return;
    size += chunk.length;
    let from = 0;
    for (let at = chunk.indexOf(10); at !== -1 && size <= MAX_ANSWER && lines <= MAX_LINES; at = chunk.indexOf(10, from)) {
      lines += 1;
      if (at > from) chunks.push(chunk.subarray(from, at));
      // An empty line says nothing, and there may be any number.
      if (chunks.length > 0) hear(Buffer.concat(chunks.splice(0)).toString('utf8'));
      from = at + 1;
    }
    if (size > MAX_ANSWER || lines > MAX_LINES) return leave('its answer was too long');
    if (from < chunk.length) chunks.push(chunk.subarray(from));
  });
  child.on('error', (error) => {
    // One that never started has no end to wait for.
    if (child.pid !== undefined) return;
    leave(error.message);
    follow();
  });
  child.on('close', () => leave('it ended first'));
  // Something it started may hold its output open after it, so that never closes: what it had said is in well before this.
  child.on('exit', () => {
    setTimeout(() => leave('it ended first'), 500);
    follow();
  });
  // One that ends before it reads all it is told leaves an EPIPE here: its end says what happened.
  child.stdin.on('error', () => {});
  say({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-board', title: 'agent-board', version: '1' } } });

  const ask = (cwd: string): Promise<AgentSkill[]> => {
    for (const question of asked.values()) if (question.cwd === cwd) return question.answer;
    clearTimeout(resting);
    const id = ++lastId;
    let settles!: (result: AgentSkill[] | Error) => void;
    const answer = new Promise<AgentSkill[]>((resolve, reject) => {
      const late = setTimeout(() => leave('it took too long'), times.answer);
      settles = (result) => {
        clearTimeout(late);
        asked.delete(id);
        if (asked.size === 0 && !leaving) resting = setTimeout(() => leave('it was left to rest'), times.rest);
        if (result instanceof Error) reject(result);
        else resolve(result);
      };
    });
    asked.set(id, { cwd, answer, settle: settles });
    // Read afresh: a server that stays up would answer the next time from what it kept.
    const question = { id, method: 'skills/list', params: { cwds: [cwd], forceReload: true } };
    if (unsaid === undefined) say(question);
    else unsaid.push(question);
    return answer;
  };

  return {
    ask,
    leaving: () => leaving,
    stop: async () => {
      leave('the board is closing');
      const [tell, make] = [setTimeout(() => signal('SIGTERM'), LAST_MS.told), setTimeout(() => signal('SIGKILL'), LAST_MS.made)];
      await gone;
      clearTimeout(tell);
      clearTimeout(make);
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
