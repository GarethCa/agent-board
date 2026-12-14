// How a message sent as the user's own (a `send`, a press of a review page's button) reaches an agent once its plan
// lets it (`planMessage`): kept until a busy agent's turn ends, or the user at its prompt has stopped typing, and
// otherwise typed at its prompt now, waking a paused agent or held until its session is up. Nothing is sent again here:
// one sent under a delivery key the outbox knows already stands, and is not typed twice.
import type { AgentHost } from './agents.ts';
import { refusedForNow } from './deliveries.ts';
import type { SendDelivery } from './protocol.ts';
import type { SendTrail } from './send-log.ts';

/** What the sender hears of a message's way to the agent: each one's own bookkeeping. */
export interface SendSteps {
  /** The agent that sent it, told if it is handed back; none for the user's own. */
  from?: string;
  /** A kept one's typing started, its turn ended. */
  typing?(): void;
  /**
   * A kept one was typed and a turn `started` on it, or not, or it was handed back (`why`). `kept`: no turn started on
   * it yet, but it still waits, to be typed later.
   */
  settled?(started: boolean, why: string | undefined, kept: boolean): void;
  /** It is about to be typed at the agent's prompt now. */
  answering?(): void;
  /** What `answering` began came to nothing: it is kept after all, was typed but not sent, or could not be typed. */
  unanswered?(): void;
}

/** How it went: on its way (`delivery`), or typed at the agent's prompt but no turn started on it (`unsent`, why). */
export type SendOutcome = { delivery: Exclude<SendDelivery, 'cleared'> } | { unsent: string };

/** Sent before under the same delivery key, which stands: `waiting` still, or `delivered`. Nothing was typed this time. */
export interface SentBefore {
  duplicate: 'waiting' | 'delivered';
}

type SendAgents = Pick<AgentHost, 'answer' | 'queueAfterTurn' | 'userTyping'>;
type SendTarget = { sessionId: string; messagesWaiting: number };

/** The ways a message is on its way whose next turn end is not its own: typed into a turn under way, or behind a first prompt. */
export const HELD_DELIVERIES: ReadonlySet<SendDelivery> = new Set(['queued-in-turn', 'queued-until-up']);

/**
 * Sends `text` to the agent `to`, whose plan (`planMessage`, never a refusal) is `afterTurn` or not, logging each step
 * on `trail`: never what it says.
 */
export function deliverSend(agents: SendAgents, to: SendTarget, afterTurn: boolean, text: string, trail: SendTrail, steps?: SendSteps): Promise<SendOutcome>;
/** With its delivery `key`, which its text's mark carries: one sent under it before stands (`SentBefore`). */
export function deliverSend(
  agents: SendAgents,
  to: SendTarget,
  afterTurn: boolean,
  text: string,
  trail: SendTrail,
  steps: SendSteps,
  key: string,
): Promise<SendOutcome | SentBefore>;
export async function deliverSend(
  agents: SendAgents,
  to: SendTarget,
  afterTurn: boolean,
  text: string,
  trail: SendTrail,
  steps: SendSteps = {},
  key?: string,
): Promise<SendOutcome | SentBefore> {
  const { sessionId } = to;
  /** Kept until the agent's turn ends, or the user at its prompt has sent or cleared what they typed and stopped typing. */
  const keep = (delivery: 'queued-after-turn' | 'queued-while-typing'): SendOutcome | SentBefore => {
    const queued = agents.queueAfterTurn(sessionId, {
      text,
      ...(key === undefined ? {} : { key }),
      ...(steps.from === undefined ? {} : { from: steps.from }),
      typing: () => {
        trail('typing at its prompt, its turn ended');
        steps.typing?.();
      },
      settled: (started, why, kept) => {
        trail(started ? 'turn started on it' : (why ?? 'no turn started on it'));
        steps.settled?.(started, why, kept === true);
      },
    });
    if (queued.duplicate !== undefined) return { duplicate: queued.duplicate };
    const until = delivery === 'queued-after-turn' ? 'its turn ends' : 'the user stops typing at its prompt';
    trail(`queued until ${until} (${to.messagesWaiting + 1} waiting)`);
    return { delivery };
  };
  if (afterTurn) return keep('queued-after-turn');
  if (agents.userTyping(sessionId)) return keep('queued-while-typing');
  steps.answering?.();
  let answered: Awaited<ReturnType<AgentHost['answer']>>;
  try {
    answered = await agents.answer(sessionId, text, false, trail, steps.from, key);
  } catch (error) {
    steps.unanswered?.();
    // Something came up as it waited its turn to be typed (a permission prompt, a question, a turn): never dropped.
    if (!(error instanceof Error) || !refusedForNow.has(error)) throw error;
    trail(`not typed: ${error.message}; kept for after its turn`);
    return keep('queued-after-turn');
  }
  if ('duplicate' in answered && answered.duplicate !== undefined) {
    steps.unanswered?.();
    return { duplicate: answered.duplicate };
  }
  // The user started typing there as it waited its turn to be typed.
  if ('userTyping' in answered) {
    steps.unanswered?.();
    return keep('queued-while-typing');
  }
  if (answered.unsent !== undefined) {
    steps.unanswered?.();
    return { unsent: answered.unsent };
  }
  return { delivery: answered.queued ? 'queued-until-up' : answered.woken === true ? 'waking' : answered.inTurn === true ? 'queued-in-turn' : 'started' };
}
