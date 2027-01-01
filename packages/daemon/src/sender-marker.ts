import { HAND_OFF_HEAD, type AgentMessageKind, type MessageKind, type MessageSender, type PressMessage } from './protocol.ts';
import { readPress } from './press-message.ts';
import { cutText } from './text-words.ts';
import { readTypedName, typedName } from './typed-name.ts';

/**
 * The sender mark (ADR-0023): what heads every message the board types at an agent's prompt for another agent (a
 * send, a reply, a hand-off), so its transcript, which records every message as the user's, still says who sent it.
 * `⟨send from “Captain” · agent:944e1234⟩ Fix the login test`: on the message's first line, so a short message is still
 * typed as one line and a long one pasted with it (in its first piece if in several), and read back from the
 * transcript (`readSender`) for the chat.
 * The angle brackets are U+27E8 and U+27E9, which no harness reads as markup and nothing typed strips.
 *
 * A clock's run is marked the same way, as the clock's (`⟨clock from Master check-in · item:…⟩ …`, `markClock`), and
 * the board's own notices are read by the lead they already have (`[agent-board] …`): neither is the user's. An item
 * an intake flow starts a huddle from is marked as the flow's, by the source it came in from
 * (`⟨intake from Slack #bugs · flow:…⟩ …`, `markIntake`): text from outside, never the user's words.
 */

/** The longest name a clock's, a flow's or a device's mark carries. An agent's is typed as `typedName` has it. */
const MAX_MARK_NAME = 80;

/** The most characters of its prompt's first line a clock is named by in its mark. */
const MAX_CLOCK_NAME = 32;

/**
 * A mark: its kind, sender's name and ref, then, on a message the board delivers from its outbox, that delivery's key
 * (`· #k7f3`), which tells one delivery from another of the same words. A mark without a key is read as it always was.
 */
const MARK = /^⟨(send|reply|hand-off|clock|intake) from ([^⟨⟩\n]+) · ((agent|item|flow):[A-Za-z0-9_-]+)(?: · #([A-Za-z0-9_-]+))?⟩ ?/;

/** A delivery key as a mark carries it: only the characters the mark reads back. */
const markKey = (key: string | undefined): string => {
  const kept = key?.replace(/[^A-Za-z0-9_-]/g, '') ?? '';
  return kept === '' ? '' : ` · #${kept}`;
};

/** The kind of ref each kind of mark carries: a clock its item's, an intake flow's item its flow's, a message an agent's. */
const REF_KINDS: Record<MessageKind, string> = { send: 'agent', reply: 'agent', 'hand-off': 'agent', clock: 'item', intake: 'flow', board: '' };

/** What leads each notice the board types at an agent's prompt for itself. */
export const BOARD_LEAD = '[agent-board] ';

/** Who the board's own notices are from. */
const BOARD: MessageSender = { ref: 'board', name: 'agent-board', kind: 'board' };

/** Claude's wrapper round a block it folded, its tags sharing an id; the line break inside each tag is the wrapper's. */
const PASTED_BLOCK = /<pasted_content id="([^"<>]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g;

/** What is in `text` if it is nothing but one block Claude folded, else undefined. */
export function onlyPasted(text: string): string | undefined {
  const [only, ...more] = [...text.matchAll(PASTED_BLOCK)];
  return only !== undefined && more.length === 0 && text.replace(only[0], '').trim() === '' ? only[2] : undefined;
}

/** A clock's, a source's or a device's name as a mark carries it: printable, on one line, with no angle bracket to end the mark early. */
const markName = (name: string, none: string) =>
  // eslint-disable-next-line no-control-regex -- dropping control characters is the point
  name.replace(/[\x00-\x1f\x7f-\x9f⟨⟩]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_MARK_NAME).trim() || none;

/**
 * `text`, which the user didn't send from a paired device, with its brackets made plain ones if it holds a device's mark,
 * so neither the chat nor the agent that reads it takes it for the user's own message. An agent writes start prompts,
 * clocks and queue jobs, which reach another agent with no mark of their own. Found with its spaces, control characters
 * and Claude's paste tags left out, as typing and reading (`readSender`) drop those and could join a mark split by them.
 */
export function breakDeviceMark(text: string): string {
  return text;
}

/** `text` headed with the mark of `kind` from the agent `name`, ref `ref` (`agent:944e1234`). */
export function markSender(kind: AgentMessageKind, name: string, ref: string, text: string, key?: string): string {
  return `⟨${kind} from ${typedName(name)} · ${ref}${markKey(key)}⟩ ${breakDeviceMark(text)}`;
}

/** What a clock is called where no name is given it: its prompt's first words, as its mark carries them. */
export const clockName = (prompt: string): string => markName(cutText(prompt.trim().split('\n', 1)[0]!, MAX_CLOCK_NAME), 'a clock');

/** Whether a harness runs `text` as a command (`/compact`, `!make`): only at the very start of a message, so nothing may be put before it. */
export const startsAsCommand = (text: string): boolean => /^\s*[/!]/.test(text);

/** `text`, a run of the clock with id `itemId` named `name`, headed with the clock's mark; a `/` or `!` command as it is. */
export function markClock(name: string, itemId: string, text: string): string {
  // A prompt that is a command is the user's own, typed to run: a mark first would make it text.
  if (startsAsCommand(text)) return text;
  return `⟨clock from ${markName(name, 'a clock')} · item:${itemId}⟩ ${breakDeviceMark(text)}`;
}

/**
 * `text`, an item the intake flow `flowId` (`intake:…`) took in from the source `sourceName`, headed with the flow's
 * mark.
 */
export function markIntake(sourceName: string, flowId: string, text: string): string {
  return `⟨intake from ${markName(sourceName, 'an intake source')} · flow:${flowId.replace(/^intake:/, '').replace(/[^A-Za-z0-9_-]/g, '')}⟩ ${breakDeviceMark(text)}`;
}

/**
 * Set on a start's params by the daemon alone: the mark its prompt starts with is the daemon's own (an intake flow's
 * item, a clock's run). On a queue's added job, the same: it is an intake flow's. A symbol, which no params read from JSON can carry, so no caller over the socket or the door
 * sets it.
 */
export const OWN_MARK: unique symbol = Symbol('the daemon’s own sender mark');

/** A copy of `params` flagged as starting on the daemon's own mark (`OWN_MARK`); `params` is left as it was. */
export function withOwnMark<T extends object>(params: T): T {
  return { ...params, [OWN_MARK]: true };
}

/** Whether `params` carry the daemon's `OWN_MARK` flag: set only by the daemon's own calls. */
export const hasOwnMark = (params: unknown): boolean => typeof params === 'object' && params !== null && (params as { [OWN_MARK]?: unknown })[OWN_MARK] === true;

/**
 * The daemon's own mark `text` starts with (an intake flow's or a clock's, where `params` carry `OWN_MARK`), with the
 * space after it, or '' with none. A prompt the board puts more in front of (a role's template, a prefab's brief) moves
 * this to the very head, where alone it is read. Any other caller's mark is never moved: it stays where the caller put
 * it, under the template or brief, so the chat never shows the board's words as another sender's.
 */
export function ownLeadingMark(params: unknown, text: string): string {
  return hasOwnMark(params) ? leadingRunMark(text) : '';
}

/** The intake flow's or clock's mark `text` starts with, with the space after it, whoever wrote it there; '' with none. */
export function leadingRunMark(text: string): string {
  const mark = MARK.exec(text);
  return mark !== null && (mark[1] === 'intake' || mark[1] === 'clock') && REF_KINDS[mark[1] as MessageKind] === mark[4] ? mark[0] : '';
}

/**
 * The sender a user message's mark names, and its text without the mark. A hand-off's payload is read from its head
 * (`Hand-off from “impl” (its plan.md): `) as `payload`; the head, and a send's closing line on who it is from
 * (`[agent-board] From …`), stay in the text until the chat says so itself. A clock's mark names it, and a message led
 * by `[agent-board]` is the board's, without its lead, unless it is a press of a review page's button (`readPress`):
 * the user's, with `press`. One the user sent from a paired device is theirs too, with the device's name (`device`). A message with neither is the user's, as it was. The mark may lie inside a block Claude folded, of all or the start of a long message: an agent's message is
 * read whole, with no wrapper left in it, however Claude took it in.
 */
export function readSender(text: string): { text: string; from?: MessageSender; key?: string; press?: PressMessage; device?: string } {
  const unwrapped = text.replace(PASTED_BLOCK, '$2');
  const plain = unwrapped === text ? text : unwrapped.trimStart();
  const mark = MARK.exec(plain);
  if (mark === null) {
    // A press of a review page's button is led as the board's notices are, but the user made it: theirs, not the board's.
    const press = readPress(plain);
    if (press !== undefined) return { text: plain, press };
    return plain.startsWith(BOARD_LEAD) ? { text: plain.slice(BOARD_LEAD.length), from: BOARD } : { text };
  }
  const [whole, kind, typed, ref, refKind, key] = mark as unknown as [string, MessageKind, string, string, string, string | undefined];
  // A clock's ref is its item's, a flow's its flow's, an agent's message an agent's: a mark that mixes them is no one's.
  if (REF_KINDS[kind] !== refKind) return { text };
  const body = plain.slice(whole.length);
  // An agent's name without its quotation marks; a message typed before names had them, which transcripts keep, as it is.
  const from: MessageSender = { ref, name: refKind === 'agent' ? readTypedName(typed) : typed, kind };
  // Found by its shape, not the mark's name: a name the mark had to clean (brackets, a long one) is the head's as it was.
  const head = kind === 'hand-off' ? HAND_OFF_HEAD.exec(body) : null;
  if (head !== null) from.payload = head[1];
  return { text: body, from, ...(key === undefined ? {} : { key }) };
}

/**
 * The closing line a send ends with, so the receiver knows who it is from. Matches `SEND_TRAILER`, which the chat
 * reads it back with.
 */
export function sendTrailer(name: string, ref: string): string {
  return `\n\n[agent-board] From ${typedName(name)} (${ref}).`;
}
