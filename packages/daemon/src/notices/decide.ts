// What of an agent's is news to the user: each new request it makes of them (a permission prompt, a question, a remove
// ask, a plan, a steps card, a flag, or a finished turn when Needs you lists those), and each alert that its work is done.
// It only decides: where each goes, and when, is `routes.ts`, and sending it `sender.ts`. The app decides by the same
// rules when its daemon is too old to.
import { needsYouKind, permissionPrompt, planPending, questionPrompt, REQUEST_WORDS, type Agent, type AgentNotification, type Board, type NeedsYouKind, type NeedsYouShows } from '../protocol.ts';
import { askAnsweredElsewhere, boardAlerts, notificationBoardName, stepsLeftWords, stepsWaitKey, toolSummary } from '../request-words.ts';

/** Something new to tell the user about an agent. */
export interface AgentNotice {
  event: 'needs-you' | 'finished';
  /** What it is about, among the agent's: a request's key, which stands until it is answered, or its alert's. */
  about: string;
  /** When it happened, if the agent's record says; else it just has. */
  at: string | undefined;
  notification: AgentNotification;
}

/** What deciding reads of the board, as it is when it is asked. */
export interface NoticeLook {
  needsYouShows(): NeedsYouShows;
  boards(): readonly Board[];
  /** The board the app shows: a notification from another leads with its name. */
  boardShown(): string | undefined;
}

/** The notification led by the name of the board it is from, when that isn't the board shown. */
export function onBoard<T extends { title: string }>(notification: T, boards: readonly Board[], boardShown: string | undefined, boardId: string | null): T & { board?: string } {
  const board = notificationBoardName(boards, boardId, boardShown);
  return board === undefined ? notification : { ...notification, board, title: `${board} · ${notification.title}` };
}

/** One request of an agent's: its kind, and the key that names it while it stands. */
interface Request {
  kind: NeedsYouKind;
  key: string;
}

/**
 * Every request of the agent's that the inbox lists it for (`needsYouKind`), most pressing first, each by its kind and
 * what names it: its permission prompts (one request however many), a question, a remove ask, a plan version, a steps
 * card, a flag to the user, or (with `turns`, and nothing else asked) its turn ended. Each new one notifies once. An
 * ended agent's only request is its flag, which notifies as any flag does.
 */
function requestsOf(agent: Agent, shows: NeedsYouShows): Request[] {
  const kind = needsYouKind(agent, shows);
  if (kind === null) return [];
  if (agent.endedAt !== null) return agent.flag === null ? [] : [{ kind: 'flagged', key: `flagged:${agent.flag.id}` }];
  if (kind === 'turn') return [{ kind, key: 'turn' }];
  const requests: Request[] = [];
  if (agent.state === 'needs-permission' || permissionPrompt(agent) !== undefined) requests.push({ kind: 'permission', key: 'permission' });
  if (agent.ask !== null) requests.push({ kind: 'asks', key: `asks:${agent.ask.id}` });
  // An orchestrator's ask to remove tiles: only the inbox row answers it, never the banner.
  if (agent.removeAsk != null) requests.push({ kind: 'asks', key: `remove:${agent.removeAsk.id}` });
  // Claude's question tool asks in its own dialog: a request of its own, which the banner never answers.
  const questions = questionPrompt(agent);
  if (questions !== undefined) requests.push({ kind: 'asks', key: `questions:${questions.id}` });
  // By the version it shows; the user's own edit of it is no new request (`newRequests` keeps the key it had).
  if (planPending(agent)) requests.push({ kind: 'plan', key: `plan:${agent.plan.id}` });
  // A steps card it waits on: by the step that matters, so a new one is news and an answer to the last isn't.
  if (agent.stepsWait !== null) requests.push({ kind: agent.stepsWait.kind, key: stepsWaitKey(agent.stepsWait) });
  if (agent.flag?.to === 'user') requests.push({ kind: 'flagged', key: `flagged:${agent.flag.id}` });
  return requests;
}

/** How many tiles a remove ask's banner names before "and N more". */
const REMOVE_NAMES_SHOWN = 3;

/** A remove ask's banner: how many tiles (or board items), the first few by name, and no Allow, which only the inbox row has. */
function removeNotification(agent: Agent): AgentNotification {
  const { sessionId, name } = agent;
  const tiles = agent.removeAsk!.tiles;
  const shown = tiles.slice(0, REMOVE_NAMES_SHOWN).map((tile) => tile.name);
  const more = tiles.length - shown.length;
  const names = more === 0 ? shown.join(', ') : `${shown.join(', ')} and ${more} more`;
  const items = agent.removeAsk!.items === true;
  const count = `${tiles.length} ${items ? 'board item' : 'tile'}${tiles.length === 1 ? '' : 's'}`;
  return { sessionId, kind: 'asks', name, title: `${name} asks to ${items ? 'delete' : 'remove'} ${count}`, body: `${names}. Open it to allow or deny.` };
}

function notificationFor(agent: Agent, { kind, key }: Request): AgentNotification {
  const { sessionId, name } = agent;
  const title = `${name} ${REQUEST_WORDS[kind].says}`;
  if (key.startsWith('remove:') && agent.removeAsk != null) return removeNotification(agent);
  switch (kind) {
    case 'turn':
      return { sessionId, kind, name, title, body: agent.lastMessage ?? 'It is waiting for your answer.' };
    case 'asks': {
      if (agent.ask === null) {
        const prompt = questionPrompt(agent);
        return { sessionId, kind, name, title, body: prompt === undefined ? 'Open it to answer.' : toolSummary(prompt) };
      }
      const asked = agent.ask;
      const { id, question, options } = asked;
      // Put on the board, or of several questions, its banner only says so: its options don't answer it.
      const elsewhere = askAnsweredElsewhere(asked);
      if (elsewhere !== undefined) return { sessionId, kind, name, title, body: `${question}\n${elsewhere}` };
      return { sessionId, kind, name, title, body: options.length === 0 ? question : `${question} (${options.join(' · ')})`, ask: { askId: id, question, options } };
    }
    case 'plan':
      return { sessionId, kind, name, title, body: `${agent.plan!.title} · v${agent.plan!.version}` };
    case 'steps': {
      const wait = agent.stepsWait!;
      return { sessionId, kind, name, title, body: `${wait.title}: ${stepsLeftWords(wait)}` };
    }
    case 'todo':
      return { sessionId, kind, name, title, body: `${agent.stepsWait!.text} (${agent.stepsWait!.title})` };
    case 'flagged': {
      const { reason, via } = agent.flag!;
      return { sessionId, kind, name, title, body: via === null ? reason : `${reason} (via ${via})` };
    }
    case 'permission': {
      const prompt = permissionPrompt(agent);
      if (prompt === undefined) return { sessionId, kind, name, title, body: 'It is asking in its terminal.' };
      const summary = toolSummary(prompt);
      const asked = summary === '' ? prompt.toolName : `${prompt.toolName}: ${summary}`;
      const body = prompt.subagent === null ? asked : `Its ${prompt.subagent.type} subagent: ${asked}`;
      return { sessionId, kind, name, title, body, tool: prompt.toolName };
    }
  }
}

/** When the agent made the request, if its record says. */
function askedAt(agent: Agent, { kind, key }: Request): string | undefined {
  switch (kind) {
    case 'permission':
      return permissionPrompt(agent)?.requestedAt;
    case 'asks':
      if (key.startsWith('remove:')) return agent.removeAsk?.askedAt;
      return key.startsWith('asks:') ? agent.ask?.askedAt : questionPrompt(agent)?.requestedAt;
    case 'plan':
      return agent.plan?.presentedAt;
    case 'flagged':
      return agent.flag?.at;
    case 'steps':
    case 'todo':
    case 'turn':
      return undefined;
  }
}

/** What an agent was last heard to ask and to have done: news is what isn't in it. */
interface Told {
  requests: ReadonlySet<string>;
  /** The alert it had, by id. */
  alert: number | undefined;
}

/**
 * The agent's requests as they stand, and the first the user wasn't told of. An ended agent asks nothing but its flag,
 * yet a question or plan it left stands: it comes back with the agent, as after a restart, and is no news then.
 */
function newRequests(agent: Agent, told: Told | undefined, shows: NeedsYouShows): { standing: ReadonlySet<string>; fresh: Request | undefined } {
  // A version the user made is the plan they were already asked about: it keeps that one's key, left or not.
  const edited = agent.plan?.author === 'user' ? [...(told?.requests ?? [])].find((key) => key.startsWith('plan:')) : undefined;
  const asked = (as: Agent) => requestsOf(as, shows).map((request) => (request.kind === 'plan' && edited !== undefined ? { ...request, key: edited } : request));
  const requests = asked(agent);
  const left = agent.endedAt === null ? [] : asked({ ...agent, endedAt: null }).filter((request) => told?.requests.has(request.key) !== false);
  return {
    standing: new Set([...requests, ...left].map((request) => request.key)),
    fresh: told === undefined ? undefined : requests.find((request) => !told.requests.has(request.key)),
  };
}

export interface Decider {
  /**
   * Hears the agent as it is now, and answers with what is new to tell the user. An agent never heard of is taken as it
   * is: nothing of it is news. Each request is told of once while it stands, muted or not; one that goes is forgotten,
   * so its return is news.
   */
  observe(agent: Agent): AgentNotice[];
  /** Whether the agent may tell the user anything: neither it nor its board is muted, and its board isn't paused. */
  alerting(agent: Agent): boolean;
  /** What the agent asks of the user now, by the `about` of the notices it made; nothing for one not heard of. */
  standing(sessionId: string): ReadonlySet<string>;
  /** The banner of the permission prompt the agent asks now: its prompts are one request, so answering one leaves the next. */
  permission(agent: Agent): AgentNotice | undefined;
  /** Forgets a removed agent. */
  forget(sessionId: string): void;
  /** Takes the agents as they are after what Needs you lists changed: what it lists now was there before, so no news. */
  relist(agents: Iterable<Agent>): void;
}

export function createDecider(look: NoticeLook): Decider {
  const heard = new Map<string, Told>();

  const named = (agent: Agent, notification: AgentNotification) => onBoard(notification, look.boards(), look.boardShown(), agent.boardId);
  const asking = (agent: Agent, request: Request): AgentNotice => ({ event: 'needs-you', about: request.key, at: askedAt(agent, request), notification: named(agent, notificationFor(agent, request)) });

  const alerting = (agent: Agent) => !agent.muted && boardAlerts(look.boards(), agent.boardId);

  return {
    observe(agent) {
      const told = heard.get(agent.sessionId);
      const { standing, fresh } = newRequests(agent, told, look.needsYouShows());
      const { alert } = agent;
      heard.set(agent.sessionId, { requests: standing, alert: alert?.id });
      if (told === undefined) return [];
      // One banner per agent every few minutes: an alert folded into the last only changes its Done row.
      const done = alert !== undefined && alert.id !== told.alert && alert.banner ? alert : undefined;
      if ((fresh === undefined && done === undefined) || !alerting(agent)) return [];
      const { sessionId, name } = agent;
      const made: AgentNotice[] = [];
      if (fresh !== undefined) made.push(asking(agent, fresh));
      if (done !== undefined) made.push({ event: 'finished', about: `done:${done.id}`, at: done.at, notification: named(agent, { sessionId, kind: 'done', name, title: `${name} is done`, body: done.line }) });
      return made;
    },
    alerting,
    standing: (sessionId) => heard.get(sessionId)?.requests ?? new Set(),
    permission(agent) {
      const request = requestsOf(agent, look.needsYouShows()).find((each) => each.kind === 'permission');
      return request === undefined ? undefined : asking(agent, request);
    },
    forget: (sessionId) => void heard.delete(sessionId),
    relist(agents) {
      for (const agent of agents) {
        const told = heard.get(agent.sessionId);
        heard.set(agent.sessionId, { requests: newRequests(agent, undefined, look.needsYouShows()).standing, alert: told === undefined ? agent.alert?.id : told.alert });
      }
    },
  };
}
