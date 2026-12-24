// Presses of a review page's buttons: the user presses one, the agent is sent a message naming it (`pressText`), and
// the agent does what it asks and answers with `review_reply`. The board never does what a button says: it sends the
// press and keeps it on the page, where it stands (sent, queued, answered, no answer) and the agent's answer.
//
// The send itself is the caller's (`PressDelivery`): the way a `send` reaches an agent (`deliverSend`), kept until a
// busy agent's turn ends and waking a paused one. Nothing here sends again: a press that never reaches the agent, or
// whose turn ends with no answer, is no answer, and the user may press again.
import { randomBytes } from 'node:crypto';
import type { AgentHost } from './agents.ts';
import { optionalText } from './agent-page.ts';
import { deliverSend, HELD_DELIVERIES } from './deliver-send.ts';
import { MESSAGE_RULES, planMessage, sendTargetOf } from './message-plan.ts';
import { invalidParams, optionalBooleanParam, optionalStringParam, paramsObject, stringParam } from './params.ts';
import { pressText } from './press-message.ts';
import { MAX_PRESS_NOTE, MAX_PRESS_REPLY, type Finding, type PressState, type ReviewButton, type ReviewPage, type ReviewPress } from './protocol.ts';
import type { ReviewPageStore } from './review-page.ts';

/**
 * How a press reaches its agent: `send`'s way. `send` resolves `sent` once a turn is starting on it (typed at its prompt,
 * or waking it), `held` when its next turn end is not its own (typed into a turn under way, or behind the agent's first
 * prompt), `queued` when it is kept until the agent's turn ends; `settled` then says, once, whether a turn started on a
 * queued one. `unsent`: typed at its prompt but no turn started on it, and why.
 */
export interface PressDelivery {
  /** Throws `invalidParams`, with the reason, when nothing can be sent to the agent (there is none, it has ended, or waits on the user). */
  check(sessionId: string): void;
  send(sessionId: string, text: string, settled: (started: boolean) => void): Promise<'sent' | 'held' | 'queued' | { unsent: string }>;
}

/**
 * The press sent as a `send` from the user is (`MESSAGE_RULES.press`), through the agent's own delivery: typed now at an
 * agent between turns, waking a paused one, kept until a busy one's turn ends (`queueAfterTurn`, which a daemon
 * restart keeps too), and refused for an ended one or one waiting on the user. Nothing is sent again here.
 */
export function pressSender(agents: Pick<AgentHost, 'get' | 'answer' | 'queueAfterTurn' | 'userTyping' | 'sendTrail'>): PressDelivery {
  const planFor = (sessionId: string) => {
    const to = agents.get(sessionId);
    if (to === undefined) throw invalidParams(`there is no agent ${sessionId}`);
    const plan = planMessage(sendTargetOf(to), MESSAGE_RULES.press);
    if (plan.do === 'refuse') throw invalidParams(`the press can't be sent: ${plan.reason}`, plan.reason);
    return { to, plan };
  };
  return {
    check: (sessionId) => void planFor(sessionId),
    async send(sessionId, text, settled) {
      const { to, plan } = planFor(sessionId);
      // Each step is logged with a time, by a short id and its length: never what it says.
      const trail = agents.sendTrail(sessionId, text.length);
      const sent = await deliverSend(agents, to, plan.do === 'after-turn', text, trail, {
        // Heard once it is typed and a turn started on it or not, or it is handed back; not while it still waits.
        settled: (started, _why, kept) => {
          if (!kept) settled(started);
        },
      });
      if ('unsent' in sent) return sent;
      if (sent.delivery === 'queued-after-turn' || sent.delivery === 'queued-while-typing') return 'queued';
      return HELD_DELIVERIES.has(sent.delivery) ? 'held' : 'sent';
    },
  };
}

export interface ReviewPressesOptions {
  reviews: Pick<ReviewPageStore, 'get' | 'list' | 'updatePresses'>;
  send: PressDelivery;
  now?: () => Date;
  /** A new press's id: eight hex digits. */
  newId?: () => string;
}

export interface ReviewPresses {
  /** `reviewPage.press`: sends the press, and keeps it on the page; the press as kept. */
  press(params: unknown): Promise<ReviewPress>;
  /** `board.reviewReply`: the agent `sessionId` answers one of its presses; the press as kept. */
  reply(sessionId: string, params: Record<string, unknown>): ReviewPress;
  /** The agent's turn ended: what it was sent and didn't answer is no answer. */
  turnEnded(sessionId: string): void;
  /**
   * As the daemon starts: what the one before queued is typed once the agent's turn ends (the queue is kept in the
   * database), but no one hears it go. Each is held: queued until the agent's next turn end, sent from then, so the
   * turn end after that with no answer is no answer. Never taken as no answer before its own turn could end.
   */
  queuedAcrossRestart(): void;
}

/** The states in which a press still waits on the agent: another of its button's is refused then. */
const WAITING: ReadonlySet<PressState> = new Set(['sent', 'queued']);

/** The longest link an answer carries. */
const MAX_REPLY_LINK = 500;

export function createReviewPresses(options: ReviewPressesOptions): ReviewPresses {
  const { reviews, send } = options;
  const now = () => (options.now?.() ?? new Date()).toISOString();
  const newId = options.newId ?? (() => randomBytes(4).toString('hex'));
  /** Queued presses whose next turn end is not their own, by id: sent as that turn ends (`turnEnded`). */
  const held = new Set<string>();

  /** Sets the press's state if it is still `from`: a later change (an answer) is never undone. */
  const move = (sessionId: string, pr: string, id: string, from: PressState, to: PressState) =>
    reviews.updatePresses(sessionId, pr, (presses) => presses.map((press) => (press.id === id && press.state === from ? { ...press, state: to } : press)));

  /** Every press of the agent's pages in state `from` moved to `to`. */
  const moveAll = (pages: ReviewPage[], from: PressState, to: PressState) => {
    for (const page of pages) {
      if (!page.presses.some((press) => press.state === from)) continue;
      reviews.updatePresses(page.sessionId, page.pr, (presses) => presses.map((press) => (press.state === from ? { ...press, state: to } : press)));
    }
  };

  return {
    async press(params) {
      const p = paramsObject(params);
      const sessionId = stringParam(p, 'sessionId');
      const pr = stringParam(p, 'pr');
      const writtenAt = optionalStringParam(p, 'writtenAt');
      const buttonId = stringParam(p, 'buttonId');
      const findingId = optionalStringParam(p, 'findingId') ?? null;
      const note = noteOf(optionalStringParam(p, 'note'));
      const page = reviews.get(sessionId, pr);
      if (page === undefined) throw invalidParams(`there is no review page of ${pr} by this agent`);
      // A button of the same id may say, or ask, something else by now.
      if (writtenAt !== undefined && writtenAt !== page.writtenAt) throw invalidParams('the agent has rewritten its review since: read it again, then press');
      const button = buttonOf(page, buttonId, findingId);
      const waiting = page.presses.find((press) => press.buttonId === buttonId && press.findingId === findingId && WAITING.has(press.state));
      if (waiting !== undefined) throw invalidParams(`${JSON.stringify(button.label)} was pressed and is still ${waiting.state}: wait for its answer`);
      // Refused before it is kept, so the page never shows a press that was never sent.
      send.check(sessionId);
      let id = newId();
      while (page.presses.some((press) => press.id === id)) id = newId();
      const press: ReviewPress = { id, buttonId, findingId, label: button.label, note, state: 'sent', at: now(), reply: null };
      // Kept before it is sent, so a second press of the button as this one is sent is refused.
      reviews.updatePresses(sessionId, pr, (presses) => [...presses, press]);
      // A turn may start on a queued press before its send has said it was queued.
      let settledFirst: boolean | undefined;
      let queued = false;
      const settled = (delivered: boolean) => {
        if (queued) move(sessionId, pr, id, 'queued', delivered ? 'sent' : 'no-answer');
        else settledFirst = delivered;
      };
      let sent: Awaited<ReturnType<PressDelivery['send']>>;
      try {
        sent = await send.send(sessionId, pressText({ id, pr, buttonId, findingId, label: button.label, note }), settled);
      } catch (error) {
        reviews.updatePresses(sessionId, pr, (presses) => presses.filter((one) => one.id !== id));
        throw error;
      }
      if (typeof sent === 'object') {
        // Typed at its prompt, but no turn started on it: the user may send it there, or press again. Its answer is still taken.
        move(sessionId, pr, id, 'sent', 'no-answer');
        throw invalidParams(`the press was typed at its prompt but not sent (${sent.unsent})`);
      }
      if (sent === 'held') {
        held.add(id);
        move(sessionId, pr, id, 'sent', 'queued');
      } else if (sent === 'queued') {
        queued = true;
        move(sessionId, pr, id, 'sent', settledFirst === undefined ? 'queued' : settledFirst ? 'sent' : 'no-answer');
      }
      return reviews.get(sessionId, pr)?.presses.find((one) => one.id === id) ?? press;
    },

    reply(sessionId, params) {
      const p = paramsObject(params);
      const id = pressIdOf(stringParam(p, 'press'));
      const text = stringParam(p, 'text').trim();
      if (text === '') throw invalidParams('text must say what you did');
      if (text.length > MAX_PRESS_REPLY) throw invalidParams(`text is at most ${MAX_PRESS_REPLY} characters`);
      const link = linkOf(optionalStringParam(p, 'link'));
      const ok = optionalBooleanParam(p, 'ok');
      if (ok === undefined) throw invalidParams('ok must be true (you did what the button asked) or false (you could not)');
      const page = reviews.list(sessionId).find((one) => one.presses.some((press) => press.id === id));
      const press = page?.presses.find((one) => one.id === id);
      if (page === undefined || press === undefined) throw invalidParams(`you have no press ${id} on your review pages`);
      if (press.state === 'answered') throw invalidParams(`press ${id} is already answered`);
      const answered: ReviewPress = { ...press, state: 'answered', reply: { text, link, ok, at: now() } };
      reviews.updatePresses(sessionId, page.pr, (presses) => presses.map((one) => (one.id === id ? answered : one)));
      return answered;
    },

    turnEnded(sessionId) {
      const pages = reviews.list(sessionId);
      moveAll(pages, 'sent', 'no-answer');
      // What was held for this turn to end is sent from now: the next turn end is its own.
      for (const page of pages) {
        const ending = page.presses.filter((press) => held.delete(press.id) && press.state === 'queued');
        for (const press of ending) move(page.sessionId, page.pr, press.id, 'queued', 'sent');
      }
    },

    queuedAcrossRestart() {
      for (const page of reviews.list()) for (const press of page.presses) if (press.state === 'queued') held.add(press.id);
    },
  };
}

/** The user's note, cleaned as a page's text is (unseen characters out, NFC, its line breaks kept), trimmed: null for none. */
function noteOf(note: string | undefined): string | null {
  return optionalText({ note }, 'note', 'press', MAX_PRESS_NOTE, { cwd: '' }, true);
}

/** The button `buttonId` on the page's tab foot, or on its finding `findingId`. */
function buttonOf(page: ReviewPage, buttonId: string, findingId: string | null): ReviewButton {
  let buttons: ReviewButton[] = page.buttons;
  if (findingId !== null) {
    const finding = findingsOf(page).find((one) => one.id === findingId);
    if (finding === undefined) throw invalidParams(`the review page of ${page.pr} has no finding ${findingId}`);
    buttons = finding.buttons;
  }
  const button = buttons.find((one) => one.id === buttonId);
  if (button === undefined) throw invalidParams(`the review page of ${page.pr} has no button ${buttonId}${findingId === null ? ' on its tab foot' : ` on finding ${findingId}`}`);
  return button;
}

function findingsOf(page: ReviewPage): Finding[] {
  return page.tabs.flatMap((tab) => tab.blocks.flatMap((block) => (block.kind === 'findings' ? block.items : [])));
}

/** A press's id, as `press:<id>` or bare. */
function pressIdOf(press: string): string {
  const id = /^(?:press:)?([0-9a-f]{8})$/.exec(press.trim());
  if (id === null) throw invalidParams(`press must be press:<id>, as the press's message names it, not ${JSON.stringify(press)}`);
  return id[1]!;
}

/** An answer's link: a GitHub page, where a review is posted, and nothing else. */
function linkOf(link: string | undefined): string | null {
  if (link === undefined) return null;
  const refusal = invalidParams('link must be a page on https://github.com/');
  if (link.length > MAX_REPLY_LINK) throw refusal;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw refusal;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port !== '' || url.username !== '' || url.password !== '') throw refusal;
  return url.href;
}
