import { systemClock, type Clock } from './clock.ts';
import { codexAsksAnything, codexHolds, codexNoEndsTurn } from './codex-screen.ts';
import { recount } from './counts.ts';
import { handOffMessage } from './handoff-text.ts';
import { refOf } from './crew-flags.ts';
import { invalidParams } from './params.ts';
import { FIRST_PROMPT, MESSAGE_WAIT_NEXT_SESSION, questionPrompt, type Agent, type Harness, type PermissionPrompt } from './protocol.ts';
import type { RunStart } from './schedules.ts';
import { MESSAGE_RULES, planMessage, type MessageTarget } from './message-plan.ts';
import { CONTINUE, readRateLimitScreen } from './rate-limit-screen.ts';
import { answerInput, draftAfterInput, endsInEnter, pasted, promptLine, pastePieces, pressesKeys, promptRows, submittedText } from './terminal-input.ts';
import { cutText } from './text-words.ts';
import type { SendTrail } from './send-log.ts';

/**
 * Why nothing is typed at an agent whose question dialog is up, and where to answer it: on the board too only while the
 * board can still answer it (its answers unsent, its hook held), else only in its terminal.
 */
function askingQuestions(name: string, prompt: PermissionPrompt): string {
  const { dialog } = prompt;
  const onBoard = dialog !== null && dialog.sentAt === null && !dialog.keptOpen && prompt.heldUntil !== null;
  return `${name} is asking you questions: answer them ${onBoard ? 'on the board or ' : ''}in its terminal`;
}

/**
 * How long the terminal must stay quiet after drawing the typed text for the harness to have taken it in, so Enter
 * isn't taken as part of a pasted line.
 */
const SETTLE_QUIET_MS = 150;

/** The longest typed text waits to be taken in before Enter is pressed all the same. */
const SETTLE_MAX_MS = 2_000;
/**
 * The same for Codex, whose spinner never goes quiet in a turn: Enter comes within the second for which a paste holds
 * its own prompts back (`codexAsksAnything`), so none can come up between the look at its screen and Enter.
 */
const CODEX_SETTLE_MAX_MS = 700;

/**
 * How long Enter gets to start a turn (its `UserPromptSubmit`) before it is pressed again, doubling each time: a slow
 * machine's harness can lose one that lands before it has taken in the text.
 */
const DEFAULT_SUBMIT_CONFIRM_MS = 3_000;

/**
 * How long a harness has to draw a prompt it was let draw (`answerOnScreen`), and how often its screen is read for it.
 * Codex draws one only once its composer has been left alone for a second.
 */
const PROMPT_SHOWN_MS = 10_000;
const PROMPT_READ_MS = 100;

/**
 * How long after the user's last key in an agent's terminal nothing is typed there but their own: they may be part way
 * through a line, or about to type the next, and a message typed then would run into what they type.
 */
export const USER_IDLE_MS = 3_000;

/** Why nothing is typed for the board at an agent whose terminal the user is typing in. */
const USER_TYPING_REASON = 'you were typing in its terminal';

/** Why nothing is typed at an agent whose session isn't up yet. */
const NOT_UP_REASON = "its session isn't up yet";

/** Why nothing is typed at an agent whose session isn't up yet, with a first prompt to go first once it is. */
const NOT_UP_FIRST_REASON = `${NOT_UP_REASON}: its first prompt goes first`;

/** Why a message whose typing threw (its terminal refusing the write) is not delivered yet. */
const TYPING_FAILED_REASON = 'it could not be typed';


/** Why what was queued for an agent not up yet is handed back as the daemon closes (`handBackQueued`). */
const CLOSED_REASON = 'the daemon shut down before it was up';

/** Why what waited for an agent's turn to end is handed back as the daemon closes, with no store to keep it (`handBackQueued`). */
const CLOSED_IN_TURN_REASON = 'the daemon shut down before its turn ended';

/** Why a message taken back before it was typed never was (`withdraw`). */
const WITHDRAWN_REASON = 'it was withdrawn';

/** How many more times Enter is pressed before what was typed is called not sent. */
const SUBMIT_RETRIES = 2;

/**
 * How many more times Enter is pressed on a first prompt: a new agent's harness, loading on a busy machine, may take
 * a minute or two to take it, and nobody waits on its answer meanwhile. With each wait capped at `MAX_SUBMIT_WAITS`
 * confirm times, that is about two minutes at the default confirm time.
 */
const FIRST_PROMPT_SUBMIT_RETRIES = 5;

/** The longest wait for a turn to start after one press of Enter, in confirm times: the backoff stops doubling there. */
const MAX_SUBMIT_WAITS = 10;

/** The key that closes a TUI's menu, picking none of its rows. */
const ESCAPE = '\x1b';

/** How many times Escape is pressed on the rate-limit menu before giving up: it may take no keys just after it opens. */
const MENU_CLOSES = 3;

/**
 * Why what was typed at an agent's prompt was given up on, its prompt standing at `now`: Enter, pressed again and again,
 * never started a turn; the user typed there meanwhile; a turn started before Enter was pressed; or it moved on (a
 * permission prompt, a question).
 */
const whyGaveUp = (now: PressedAt, retries = SUBMIT_RETRIES): string =>
  now === 'at-prompt'
    ? `no turn started on it after ${retries + 1} presses of Enter`
    : now === 'typing'
      ? 'you typed at its prompt meanwhile'
      : now === 'working'
        ? 'a turn started before Enter was pressed'
        : now === 'asking'
          ? 'a prompt came up in its terminal first'
          : 'it moved on before Enter was pressed';

/**
 * A message sent to an agent mid-turn, waiting for that turn to end (`queueAfterTurn`): `typing` hears its typing
 * start, and `settled` how it went once typed (whether its turn started), or that it was handed back instead: `why`
 * says why, when no turn started on it. `kept` says no turn started on it yet but it still waits, to be typed later:
 * first in line again as the agent went to work before it was typed, or in the store as the daemon shuts down.
 */
export interface AfterTurn extends WaitingMessage {
  /** Names this delivery in the outbox: one queued again with a key kept there already is not queued twice. */
  key?: string;
  typing(): void;
  settled(started: boolean, why?: string, kept?: boolean): void;
}

/**
 * A message waiting for its agent, as the delivery driver holds it: its id in the outbox (`keptAs`), if kept there;
 * where the agent's transcript stood as it was typed before the daemon last stopped (`typedBefore`, null if it could not
 * be read), read before it is typed again; whether another typed then would read the same there, their images aside
 * (`alike`); and when it was kept (`since`, in ms).
 */
type Waiting = AfterTurn & { keptAs?: number; typedBefore?: TranscriptMark | null; alike?: true; since: number };

/** How queueing a message went: `duplicate` if its key was queued already, still waiting or delivered, and nothing was added. */
export interface QueuedAfterTurn {
  duplicate?: 'waiting' | 'delivered';
}

/** A message typed into an agent's turn under way, for its harness to take up after it: as it was sent, and by whom. */
interface InTurnMessage {
  text: string;
  /** The agent that sent it, told if it is handed back; none for the user's own. */
  from?: string;
}

/**
 * A message typed into an agent's turn, held in its harness's own queue until the harness takes it up, as `submits`
 * (the line it submits, as `promptHolds` reads it): what the harness has taken as prompts since it was typed
 * (`taken`, read from its transcript, none to read without one), and how many of the agent's turns have ended since.
 */
interface HeldMessage {
  message: InTurnMessage;
  submits: string;
  taken?: () => string[];
  turnsEnded: number;
  /** What it was typed as, and where the transcript stood just before (`transcriptMark`): kept with it if it is kept again. */
  what?: string;
  mark?: TranscriptMark;
}

/** A message held in a turn whose harness hasn't taken it up by the end of the turn after: long taken some way unseen. */
const HELD_TURNS = 2;

/** The tags round a block Claude folded, as its transcript keeps them: the block's text is the message. */
const FOLDED_TAG = /<\/?pasted_content id="[^"<>]*">/g;

/**
 * Whether the prompt a harness took holds `submits`, word for word: is it, or is one of several queued that went up as
 * one, so a short message is not in any prompt with its word in.
 */
const promptHolds = (prompt: string, submits: string) => submits !== '' && ` ${withoutTabs(promptLine(prompt.replace(FOLDED_TAG, '\n')))} `.includes(` ${submits} `);

/** An image's path as a word of its own, its spaces escaped, and what Claude writes in its place once it has the image. */
const IMAGE_PATH = /(?<!\S)\/(?:\\.|[^\s\\])+\.(?:png|jpe?g|gif|webp)(?!\S)/gi;
const IMAGE_TAKEN = /\[Image #\d+\]/g;

/**
 * `text` with a mark where each `image` is, for a message to be compared with the prompt Claude made of it: undefined
 * with no image in it, or no words beside them, as nothing then says which message it is. Claude may drop the space
 * beside an image.
 */
const aroundImages = (text: string, image: RegExp): string | undefined => {
  const marked = text.replace(image, '\0').replace(/\s+/g, ' ').replace(/ ?\0 ?/g, '\0').trim();
  return marked.includes('\0') && marked.replaceAll('\0', '') !== '' ? marked : undefined;
};

/** What a message waiting for an agent's turn to end is, as its store keeps it. */
export interface WaitingMessage {
  text: string;
  /** The agent that sent it, which is told if it is never delivered; none for the user's own. */
  from?: string;
  /**
   * For a notice the board types itself (that a message to another agent was not delivered): the agent it is about. A
   * notice that can't be typed is dropped, never handed back: nobody sent it.
   */
  about?: string;
  /** For a notice: how many messages it says were not delivered, one if not given. */
  lost?: number;
  /** What it is, for the log and the tile (`Hand-off from impl`): `A message` if not given. */
  what?: string;
  /**
   * A paused agent is woken with it, as its first prompt in its conversation, rather than kept for its next session: a
   * message, a hand-off. The board's own notices wake nothing.
   */
  wakes?: true;
  /**
   * With `wakes`: it wakes the agent even once its session has ended, not only while it is paused: a scheduled run whose
   * wake was turned away for now, which wakes the agent as its clock would have, once it can.
   */
  wakesEnded?: true;
}

/** Where an agent's transcript stood as a message's text was typed: read from there to see whether it was taken up. */
export interface TranscriptMark {
  path: string;
  at: number;
}

/**
 * A message kept in the outbox for the agent `sessionId`: `id` is its place there, and `key` tells it from any other.
 * `typed` is there once its text was typed and its turn not yet seen to start on it: where its transcript stood then,
 * or null if it could not be read.
 */
export interface KeptWaiting extends WaitingMessage {
  id: number;
  key: string;
  sessionId: string;
  /** When it was kept, in ms. */
  since: number;
  typed?: TranscriptMark | null;
  /** It was withdrawn once its text had gone in (`OutboxStore.withdrawn`). */
  withdrawn?: true;
}

/**
 * Refusals of a message whose turn in the agent's typing queue came as something stood in its way that passes by
 * itself (a permission prompt or a question came up, it went to work): a sender that keeps messages for after a turn
 * (`send`) keeps this one so too, never dropping it.
 */
export const refusedForNow = new WeakSet<Error>();

/** The agent's outbox has `OUTBOX_CAP` messages waiting already: a sender that runs away is refused, never let flood it. */
export const OUTBOX_CAP = 200;

/** The first wait before a waiting message is tried again with no word from its agent, doubled each try to the most. */
export const RETRY_FIRST_MS = 2_000;
export const RETRY_MOST_MS = 30_000;

/**
 * The daemon's outbox: every message it delivers is added before it is typed, marked typed as its text goes in (with
 * where the agent's transcript stood), and delivered once its turn is seen to start on it, so it outlives the daemon
 * and a restart neither loses it nor types it twice. One handed back or dropped is removed.
 */
export interface OutboxStore {
  /**
   * Keeps `message` for the agent under `key` (one of its own if none), and returns its id and key. A key kept already
   * adds nothing: `duplicate` says whether that one is still waiting or was delivered.
   */
  add(sessionId: string, message: WaitingMessage, key?: string): { id: number; key: string; duplicate?: 'waiting' | 'delivered' };
  /** Its text is being typed, the agent's transcript standing at `mark`. */
  typed(id: number, mark: TranscriptMark | undefined): void;
  /** Done with: its turn started on it, or its transcript shows it taken up; or, `sent` false, it was left at the prompt unsent, the user's to send or clear. */
  delivered(id: number, sent?: boolean): void;
  /** Typed, but not taken up after all: to be typed again. */
  untyped(id: number): void;
  /** Withdrawn once its text had gone in: if it turns out not to have been taken up, it is dropped, by a later daemon too. */
  withdrawn(id: number): void;
  /** Gives the message, still to be typed, `text` in place of its own; whether it was still to be typed, so it did. */
  retext(id: number, text: string): boolean;
  remove(id: number): void;
  /** Everything not yet delivered, oldest first. */
  all(): KeptWaiting[];
  /**
   * How many messages wait to be typed at the agent, not counting the board's own notices: one typed already is past
   * the cap's reach, its harness taking it up.
   */
  waiting(sessionId: string): number;
  /**
   * How the delivery kept under `key` stands: still waiting, delivered (kept a day after), `elsewhere` when it went to
   * an agent other than `sessionId`, or not known.
   */
  state(key: string, sessionId?: string): 'waiting' | 'delivered' | 'elsewhere' | undefined;
}

/** Why a message queued in a turn its rate limit stopped was given up on: Enter there may pick from Claude's menu. */
const RATE_LIMITED_REASON = 'its turn hit a rate limit';

/** `text` as Claude submits it, a tab made four spaces, to compare what was typed with what it submitted. */
const withoutTabs = (text: string) => text.replaceAll('\t', '    ');

/** What a crew's send is typed as, if nothing else is said (`tell`). */
const CREW_SEND = 'A crew flag';

/** Why a queue's job isn't typed, nor sent where it was. */
const JOB_GONE_REASON = 'its queue job is no longer the agent’s';

/** Why nothing is typed at a Codex agent, after its name, while a prompt of its own is up. */
const ASKING_REASON = 'has a prompt up in its terminal, to be answered there first';

/** Where an agent's prompt stands as Enter is due: as `PromptNow`, or with a prompt of Codex's up, seen on its screen. */
type PressedAt = PromptNow | 'asking';

/**
 * A message typed at an agent's prompt and never sent. `heldUp`, what was written, where a prompt of Codex's came up
 * before any Enter: it dropped the message or covers it, so the user's Send looks for it at the composer first.
 */
interface Unsent {
  what: string;
  lines: number;
  heldUp?: string;
  /** The message itself, for `pressing` to hear of when Send presses Enter on it. */
  text?: string;
  /** It may be a queue's job (`jobGone`). */
  ofQueue?: boolean;
}

/** A message of no more characters than this says too little to be known inside a longer prompt. */
const SHORT_MESSAGE = 8;

/** Why nothing more is typed at a prompt holding a message that was never sent: it would run on from it. */
const UNSENT_REASON = 'a message typed at its prompt was never sent';

/** Tells `trail` how typing a message went: a turn started on it, it was queued in a turn, or it was left a draft. */
function trailTyped(trail: SendTrail | undefined, typed: Typed): void {
  if (trail === undefined) return;
  if (!typed.typed) trail(`not typed, handed back: ${typed.reason}`);
  else if (!typed.sent) trail(`left as a draft at its prompt: ${typed.why ?? UNSENT_REASON}`);
  else trail(typed.inTurn === true ? 'a turn started as it was typed: queued in that turn' : 'turn started on it');
}

/**
 * What clears a draft of `lines` rows at a harness's prompt (`promptRows`), its cursor at its end, as the board's Clear
 * does with an unsent message: Ctrl-U clears the row up to the cursor, and Backspace at a row's start joins it to the one
 * above, for the next Ctrl-U. Both Claude Code and Codex take these keys so; a paste a harness shows as one placeholder
 * (`[Pasted text +4 lines]`) goes at the first Ctrl-U, and the keys after it do nothing at an empty prompt.
 */
const clearKeys = (lines: number) => `\x15${'\x7f\x15'.repeat(lines - 1)}`;

/**
 * How typing at an agent went: typed, and whether its turn started (or, `inTurn`, its one Enter queued it in the turn
 * under way), or else why it was given up on, left unsent; or not typed, and why.
 */
type Typed = { typed: true; sent: boolean; inTurn?: boolean; why?: string; lost?: true } | { typed: false; reason: string };

/**
 * How a message sent as the agent's next went (`answer`), once handed to it: typed and its turn started; queued until
 * its session is up; the paused agent `woken` with it, to be typed once its session is up; its one Enter queued it in a
 * turn under way (`inTurn`); or typed but not sent, `unsent` saying why it was given up on.
 */
export interface Delivered {
  queued: boolean;
  woken?: true;
  inTurn?: true;
  unsent?: string;
  /** Sent before under the same key, which stands: nothing was typed this time. */
  duplicate?: 'waiting' | 'delivered';
}

/**
 * How a message sent as the agent's next went (`answer`): `Delivered`, or, another agent's, not typed as the user is
 * typing at its prompt (`userTyping`), for its caller to keep until they stop.
 */
export type Answered = Delivered | { userTyping: true };

/** How sending an unsent message went (`send`): its turn started, or why not. */
export type UnsentSent = { started: true } | { started: false; why: string };

/**
 * Where an agent's prompt stands: between turns, holding only what was typed (`at-prompt`) or the user's typing too
 * (`typing`); in a turn with nothing of its own up, where Enter queues what is typed for after it, as both harnesses
 * do (`working`); or moved on, where Enter would answer something else (a permission prompt, a question) or its
 * session is gone.
 */
export type PromptNow = 'at-prompt' | 'typing' | 'working' | 'moved-on';

/** What delivering to an agent reads of its row. */
export interface DeliveryRow {
  name: string;
  ended_at: string | null;
  harness: Harness;
  /** The harness's own name for its conversation: Codex's, which `codex resume` needs. */
  harness_session_id: string | null;
  /** Set once the agent is being paused, or is: a pause under way has it set while its session still runs. */
  hibernated_at: string | null;
}

interface DeliveryOptions<Row extends DeliveryRow> {
  /** Writes `data` to the agent's terminal. */
  write(sessionId: string, data: string): void;
  getRow(sessionId: string): Row | undefined;
  /** The agent, or an invalid-params error if there is none. */
  requireAgent(sessionId: string): Pick<Agent, 'name' | 'harness' | 'endedAt' | 'state' | 'lastMessage' | 'permissions'>;
  /** Why a run can't start in the live agent now, or undefined if it can (`evenAsking` as for a hand-off). */
  whyNotReady(row: Row, evenAsking?: boolean, lapsedDrafts?: boolean): string | undefined;
  /**
   * Starts the ended agent again with `prompt` as its first message, carrying on Codex conversation `codexSessionId`,
   * as Wake does: never over a shell its pane dropped into that runs something, or a finished reviewer. A refusal only
   * the user can clear (`askUser`) is theirs to see; it resolves once the shell is looked at, if there is one.
   */
  wake(row: Row, prompt: string | undefined, why: string, codexSessionId?: string | null): RunStart | Promise<RunStart>;
  /**
   * Starts the agent again in a new conversation with `prompt` as its first message, its old one kept in its earlier
   * conversations: a live agent is ended first. Refused, saying why, as a wake is.
   */
  wakeFresh?(sessionId: string, prompt: string, why: string): Promise<RunStart>;
  /**
   * Whether the agent is being started in a new conversation: until it is up, nothing sent to it wakes it in its old
   * one or is typed into the session that is going, on any path. Its sender keeps it, as for a busy agent.
   */
  startingFresh?(sessionId: string): boolean;
  /**
   * Whether a kept scheduled run that would start its ended agent again (`wakesEnded`), kept under `key`, waits for now
   * (`hold`, why: its board is paused) or goes for good (`drop`, why: its clock was deleted or turned off). Neither
   * without it, or for one it doesn't hold.
   */
  wakeHeld?(sessionId: string, key: string | undefined): { hold: string } | { drop: string } | undefined;
  /** Where the agent's prompt stands now. */
  promptNow(sessionId: string): PromptNow;
  /**
   * The lines on a Codex agent's screen now, null once its session is gone: read before anything is typed at it, and
   * before every Enter, as a prompt no hook told of may be up (`codexAsksAnything`). Undefined for any other harness.
   */
  codexScreen?(sessionId: string): Promise<string[] | null> | undefined;
  /**
   * The screen is being read as the user's latest keys go in: called back once it is, with whether a prompt of Codex's
   * took them, so they changed no draft at the agent's own (`promptNow` typing), and whether they said no to it and
   * ended the turn (`codexNoEndsTurn`).
   */
  lookedAtKeys?(sessionId: string): (byPrompt: boolean, endedTurn?: boolean) => void;
  /**
   * How much longer the user's draft at the agent's prompt holds back what others send it, in ms (`DRAFT_HOLD_MS` after
   * their last key); undefined with none there. Without it, any draft (`promptNow` typing) holds them back.
   */
  draftHeldFor?(sessionId: string): number | undefined;
  /** Whether a line the user sent the agent mid-turn waits in its harness, still to be taken up as a prompt of its own. */
  userQueued?(sessionId: string): boolean;
  /** What resolves once a pause of the agent under way has ended its session; undefined while none is. */
  pausing(sessionId: string): Promise<void> | undefined;
  /** Tells every client the agent changed. */
  announce(sessionId: string): void;
  /**
   * What was sent to the agent before it was up or mid-turn (`what`: `A message`, `A scheduled run`), as `text`, was
   * never typed, and why: its sender heard it was queued, so it is handed back, to the agent that sent it (`from`), or
   * else for the user to see and resend.
   */
  undelivered(sessionId: string, what: string, text: string, reason: string, from?: string): void;
  /** A message typed at the agent before the daemon last stopped was taken up then, so no turn on it is to come. */
  takenBefore?(sessionId: string): void;
  /**
   * Marks the agent's transcript now, for what its harness takes as prompts from here on: a reader of the prompts
   * written to it since, each read at once, as a daemon shutting down needs. Undefined with no transcript to mark:
   * a message held in its turn then can't be seen taken up at a step of it, only by its `UserPromptSubmit`.
   */
  promptsFromNow?(sessionId: string): (() => string[]) | undefined;
  /** Told as Enter is first pressed on `text`, typed at the agent's prompt: from here on it may have been taken up, whatever is seen of it. */
  pressing?(sessionId: string, text: string): void;
  /**
   * Whether `text`, a start's prompt or a crew's send, is a queue's `!` job that has left the agent without being typed
   * there: put back, changed, removed. Asked just before it is typed, and again just before Enter.
   */
  jobGone?(sessionId: string, text: string): boolean;
  /** Whether `text`, a first prompt never typed and kept, is not to be typed any more: a queue's `!` job the agent no longer holds. */
  firstPromptOver?(sessionId: string, text: string): boolean;
  /** Told that one was dropped for that. */
  firstPromptDropped?(sessionId: string, text: string): void;
  /** How many times the agent's conversation has begun to be compacted by hand, which Claude's resume menu does too. */
  compactions?(sessionId: string): number;
  /** Once such a compaction is over, whether the agent's prompt is seen empty, so what was typed as it began is gone. */
  emptyAfterCompaction?(sessionId: string): Promise<boolean>;
  /**
   * Reads the screen of a resumed agent that has begun no turn since: false if a menu came up, and it counts as not up
   * again until that is gone. Undefined for any other agent, with nothing to wait for.
   */
  stillUp?(sessionId: string): Promise<boolean> | undefined;
  /** Where the agent's transcript stands now, kept with a message as its text is typed; undefined with none to mark. */
  transcriptMark?(sessionId: string): TranscriptMark | undefined;
  /**
   * The prompts the agent's harness took since its transcript stood at `mark`, read at once; undefined if it can't be
   * read. A daemon starting reads them for each message typed before it stopped, to tell one taken up from one to type.
   */
  promptsSince?(sessionId: string, mark: TranscriptMark): string[] | undefined;
  /**
   * What was typed at the agent's prompt (`what`) was given up on, no Enter starting a turn on it, and why: the user is
   * told, as only their Send or Clear moves it on (in its terminal, with `inTerminal`, as the board's Send refuses a
   * prompt they typed at); or, with no `what`, the agent's prompt holds nothing unsent now.
   */
  notSent?(sessionId: string, what?: string, why?: string, inTerminal?: boolean): void;
  log(message: string): void;
  /** Where the messages waiting for a turn to end are kept across restarts; in memory only without. */
  waiting?: OutboxStore;
  clock?: Clock;
  /** How long Enter first gets to start a turn (`DEFAULT_SUBMIT_CONFIRM_MS`). */
  submitConfirmMs?: number;
  /** How long after the user's last key in an agent's terminal it counts as theirs (`USER_IDLE_MS`). */
  userIdleMs?: number;
}

/**
 * What is typed at agents' prompts: the user's answers, scheduled runs and other agents' hand-offs, one line after
 * another per agent; an ended agent is relaunched with it instead. Nothing is typed once a permission prompt or a
 * question is up, where its keys would answer that. Each is submitted with Enter once the harness has taken it in, and
 * Enter is pressed again while no turn starts; one still not submitted is kept as the agent's unsent message, which the
 * user sends or clears by hand, and nothing more is typed onto it. Anything typed mid-turn (an answer, or another
 * whose agent started a turn while it was typed) gets one Enter, which the harness queues for after the turn: the turn's end then waits for it to start a turn of its own, as for any other.
 * Pressing Enter again rests on Enter at an empty prompt doing nothing in either harness, as it does in Claude Code and
 * Codex today: a turn whose hook is late is never started twice. An answer queued mid-turn is taken up with a
 * `UserPromptSubmit` once the turn ends, or, in Claude, at a step of the turn, with only its transcript to say so: one
 * not seen taken up as its session ends is handed back (`held`). Counts the hand-offs each agent has
 * still landing.
 */
export function createDeliveries<Row extends DeliveryRow>(options: DeliveryOptions<Row>) {
  const { getRow, requireAgent, whyNotReady, wake, announce } = options;
  const clock = options.clock ?? systemClock;
  /** Set as the daemon closes (`close`): no timer of a delivery fires after, nor is a prompt read again. */
  let closed = false;
  /** What cancels each timer still pending, for `close` to cancel them all. */
  const timers = new Set<() => void>();
  /** `clock.setTimer`, its timer cancelled as the daemon closes, and never set once it has: nothing waiting runs on. */
  const setTimer = (callback: () => void, ms: number): (() => void) => {
    if (closed) return () => {};
    const cancel = clock.setTimer(() => {
      timers.delete(cancel);
      callback();
    }, ms);
    timers.add(cancel);
    return () => {
      timers.delete(cancel);
      cancel();
    };
  };
  /**
   * Per agent with messages waiting that it could not take when last tried, the try again pending, and the wait before
   * the one after: a hook lost, or a daemon just started, never leaves one waiting for word that won't come. It never
   * gives up: a message waits until its agent takes it up, or is removed.
   */
  const retries = new Map<string, () => void>();
  const retryWaits = new Map<string, number>();
  const retryLater = (sessionId: string) => {
    if (retries.has(sessionId)) return;
    const wait = retryWaits.get(sessionId) ?? RETRY_FIRST_MS;
    retries.set(
      sessionId,
      setTimer(() => {
        retries.delete(sessionId);
        // Longer only once it comes, no wake under way: one cancelled before (`tryingNow`), or that finds one, was no try.
        if (!wakingWith.has(sessionId)) retryWaits.set(sessionId, Math.min(wait * 2, RETRY_MOST_MS));
        deliverAfterTurn(sessionId);
      }, wait),
    );
  };
  /** The ended agents whose kept run waits only for what holds it (`wakeHeld`): tried again at once by `retryHeld`. */
  const holding = new Set<string>();
  /** The agents whose message could not be typed when last tried, an error: tried again in its time, not on each change. */
  const threw = new Set<string>();
  /** The agent is tried now, not later: no try is pending, but the wait before the next, if this one fails, stays as long. */
  const tryingNow = (sessionId: string) => {
    holding.delete(sessionId);
    threw.delete(sessionId);
    retries.get(sessionId)?.();
    retries.delete(sessionId);
  };
  /** No try again for the agent, and the next wait is the first again: a message of its got through, or none wait. */
  const noRetry = (sessionId: string) => {
    tryingNow(sessionId);
    retryWaits.delete(sessionId);
  };
  const confirmMs = options.submitConfirmMs ?? DEFAULT_SUBMIT_CONFIRM_MS;
  const userIdleMs = options.userIdleMs ?? USER_IDLE_MS;
  /**
   * Per agent, when the user last pressed a key in its terminal (`typed`), and what cancels the timer that tells clients
   * it changed once they have been idle for `userIdleMs`: what waits for it (`deliverAfterTurn`) is typed then. No time
   * when that key was Enter, which sent their line (or did nothing at an empty prompt): nothing need wait after it.
   */
  const lastKey = new Map<string, { at: number | undefined; cancel: () => void }>();
  /** Whether the user pressed a key but Enter in the agent's terminal less than `userIdleMs` ago. */
  const typedLately = (sessionId: string) => {
    const at = lastKey.get(sessionId)?.at;
    return at !== undefined && clock.now() - at < userIdleMs;
  };
  /** Per agent whose drawn prompt is being answered (`answerOnScreen`), whether the user pressed a key in its terminal since. */
  const answeringOnScreen = new Map<string, { taken: boolean }>();
  /** Forgets the user's last key in the agent's terminal: its prompt went with its session. */
  const forgetKeys = (sessionId: string) => {
    lastKey.get(sessionId)?.cancel();
    lastKey.delete(sessionId);
  };
  /** Whether a draft of the user's at the agent's prompt holds back what others send it (`draftHeldFor`). */
  const draftHolds = (sessionId: string) =>
    options.draftHeldFor === undefined ? options.promptNow(sessionId) === 'typing' : (options.draftHeldFor(sessionId) ?? 0) > 0;
  /**
   * Whether the user is at the agent's prompt: a draft of theirs holds it, they pressed a key in its terminal lately, or
   * a line they sent mid-turn is still to be taken up. Nothing but their own is typed there then, so nothing runs into
   * what they type.
   */
  const userTyping = (sessionId: string) => draftHolds(sessionId) || typedLately(sessionId) || options.userQueued?.(sessionId) === true;
  /** Per agent handing off, how many of its deliveries are still landing: it shows `handing-off` until none are. */
  const handingOff = new Map<string, number>();
  /** Per agent, the answer being typed into its terminal, so the next waits for it. */
  const answering = new Map<string, Promise<void>>();
  /** Per agent, what hears its terminal's output while typed text lands. */
  const settling = new Map<string, () => void>();
  /** Per agent, what hears its next prompt submitted while Enter waits for its turn to start. */
  const submitting = new Map<string, () => void>();
  /** Per agent, what was typed at its prompt and never sent (`Hand-off from impl`), and in how many lines, until it is. */
  const unsent = new Map<string, Unsent>();
  /** Agents whose unsent message the user's Send is pressing Enter on: it stays unsent, and blocks, until then. */
  const sending = new Set<string>();
  /**
   * Per agent, what was typed and submitted mid-turn (the last of it as one line, `text`, and how many there were), for
   * its harness to take up once that turn ends, and in how many lines, until it does: a `UserPromptSubmit` with it, or
   * the turn's end. The user's own keys at the prompt end it too, as what is there is then theirs.
   */
  const queued = new Map<string, { what: string; lines: number; text: string; count: number }>();
  /**
   * Per agent, the messages typed into its turn (`answer`) that its harness holds in its own queue and hasn't been seen
   * taking up, oldest first. Each is let go once a prompt the harness takes holds it (`UserPromptSubmit`, or, read from
   * its transcript, Claude's taking it at a step of the turn), or it is left at the prompt unsent, or the turn after
   * ends without it (`HELD_TURNS`). The user's keys at the prompt leave them be: the harness's queue is still there.
   * The queue goes with the harness, so a session that ends first hands them back (`handBackInTurn`).
   */
  const held = new Map<string, HeldMessage[]>();
  /**
   * Agents whose unsent message is one queued in a turn the user interrupted: Codex's own `Interrupt` hook, and a `Stop`
   * the harness had fired before the interrupt reached it, landing after, are no news that it was taken. Held until
   * the next prompt (`turnSeen`), so a prompt whose hook is lost leaves the guard up, as it does `TURN_WORK_HOOKS`.
   */
  const interruptedWith = new Set<string>();
  /**
   * Agents whose session isn't up yet, with what settles it and why nothing is typed at them meanwhile (their first
   * prompt, if any, goes first): nothing is typed at them until it has. A relaunch's own replaces the one before, which
   * then leaves it in place as it settles.
   */
  const notUp = new Map<string, { settled: Promise<boolean>; reason: string }>();
  /**
   * Agents whose first prompt is being typed now, its session up: a `SessionStart` landing meanwhile (Claude's prompt
   * seen on its screen typed it first) still leaves it at its prompt for that prompt's Enter.
   */
  const typingFirst = new Set<string>();
  /** Agents not up yet that something was to be typed at, refused for now and to be tried again, or waited for (`awaitsUp`). */
  const wantedUp = new Set<string>();
  /** Per agent not up when they came, how many messages wait to be typed after its first prompt (`queueUntilUp`). */
  const waitingUp = new Map<string, number>();
  /**
   * What was queued for agents not up yet and not yet typed or handed back (`queueOrHandBack`), oldest first: whichever
   * comes first, its typing starting, its queue settling or the daemon closing (`handBackQueued`), takes each one.
   */
  const queuedItems = new Set<{ sessionId: string; what: string; text: string; trail?: SendTrail; from?: string; keptAs?: number }>();
  /** The trail of the message a paused agent is being woken with, for its first prompt to carry on (`firstPrompt`). */
  const wakeTrails = new Map<string, SendTrail>();
  /** The agent that sent the message a paused agent is being woken with: told, not the user, if it is never typed. */
  const wakeSenders = new Map<string, string>();
  /**
   * Per agent mid-turn when they came, the messages waiting for its turn to end, oldest first (`queueAfterTurn`), each
   * with its id in the outbox (`waiting`), if kept there, and, for one whose text was typed before the daemon last
   * stopped, where its transcript stood then (`typedBefore`, null if it could not be read): read before it is typed
   * again, so one its harness took up is never typed twice.
   */
  const afterTurn = new Map<string, Waiting[]>();
  /**
   * Per agent with messages waiting, why the oldest was not typed when last tried (`it needs permission first`), for
   * its tile once it has waited longer than expected: forgotten once none wait.
   */
  const waitWhy = new Map<string, string>();
  /** Keeps why the agent's oldest message waits; its tile hears of a new why. */
  const waitingBecause = (sessionId: string, why: string) => {
    if (waitWhy.get(sessionId) === why) return;
    waitWhy.set(sessionId, why);
    announce(sessionId);
  };
  /**
   * Per paused agent being woken with a message kept in the outbox (`WaitingMessage.wakes`), that message: its first
   * prompt (`firstPrompt`) takes it, marks it typed as its text goes in, and delivered once its turn starts.
   */
  const wakingWith = new Map<string, Waiting>();
  /** Takes `item` out of the store, if it is kept there. */
  const unkeep = (item: { keptAs?: number }) => {
    if (item.keptAs === undefined) return;
    options.waiting?.remove(item.keptAs);
    delete item.keptAs;
  };
  /** Messages asked to be withdrawn once their text had gone in: dropped, not typed again, if they were not taken up. */
  const withdrawnLate = new WeakSet<Waiting>();
  // What the daemon before this one kept waiting: typed once each agent is ready again. Its store forgets what was kept
  // for an agent as it is deleted, so no agent is looked up here, before the host that finds them is up.
  for (const kept of options.waiting?.all() ?? []) {
    const { id, sessionId, typed, withdrawn, ...message } = kept;
    // Found not taken up, and the daemon stopped before it was dropped.
    if (withdrawn === true && typed === undefined) {
      options.waiting?.remove(id);
      continue;
    }
    const restored: Waiting = {
      ...message,
      keptAs: id,
      typedBefore: typed,
      typing: () => options.log(`a message kept for ${sessionId} over a restart is being typed`),
      settled: (started: boolean, why?: string) =>
        options.log(`a message kept for ${sessionId} over a restart: ${started ? 'turn started on it' : (why ?? 'no turn started on it')}`),
    };
    if (withdrawn === true) withdrawnLate.add(restored);
    afterTurn.set(sessionId, [...(afterTurn.get(sessionId) ?? []), restored]);
  }
  // Tried soon after the daemon starts, as no agent's state may change to say it is ready.
  for (const sessionId of afterTurn.keys()) retryLater(sessionId);
  /** Whether `item` is still in the agent's line: not taken off it, as a message withdrawn is (`withdraw`). */
  const inLine = (sessionId: string, item: Waiting) => afterTurn.get(sessionId)?.includes(item) === true;
  /** The messages whose text has gone in at a prompt, until how they went is seen: too late to withdraw. */
  const goneIn = new Set<Waiting>();
  /** Takes `item` off the agent's line and out of the outbox, as withdrawn; false if it had left the line. */
  const takeBack = (sessionId: string, item: Waiting): boolean => {
    if (!takeItem(sessionId, item)) return false;
    unkeep(item);
    item.settled(false, WITHDRAWN_REASON);
    announce(sessionId);
    return true;
  };
  /** Drops `item`, about to wait again after its text went in for nothing, if it was asked to be withdrawn meanwhile. */
  const droppedLate = (sessionId: string, item: Waiting): boolean => withdrawnLate.has(item) && takeBack(sessionId, item);
  /** Per agent one of whose messages waiting for its turn to end is being typed now, that message. */
  const typingAfterTurn = new Map<string, Waiting>();

  /** Takes `item` off the agent's line, wherever it is in it; false if it was not there (a hand-back took it first). */
  const takeItem = (sessionId: string, item: Waiting) => {
    const now = afterTurn.get(sessionId);
    if (now?.includes(item) !== true) return false;
    const left = now.filter((each) => each !== item);
    if (left.length === 0) {
      afterTurn.delete(sessionId);
      waitWhy.delete(sessionId);
    } else afterTurn.set(sessionId, left);
    return true;
  };

  /** Puts `item`, in the outbox since it was sent, in the agent's line where it was sent: before those sent after it. */
  const putInPlace = (sessionId: string, item: Waiting) => {
    const line = afterTurn.get(sessionId) ?? [];
    const later = line.findIndex((each) => each.keptAs !== undefined && item.keptAs !== undefined && each.keptAs > item.keptAs);
    afterTurn.set(sessionId, later === -1 ? [...line, item] : [...line.slice(0, later), item, ...line.slice(later)]);
  };

  /**
   * Whether a wake refused can pass later, so what it was for is kept and it is tried again: one under way, the agent
   * started meanwhile (`busy`), or its shell busy, for the user to clear (`askUser`). Any other refusal stands.
   */
  const wakeAgain = (woken: RunStart & { started: false }) => woken.busy === true || woken.askUser === true;

  /**
   * Hands back `item`, kept for the agent, as not delivered (`undelivered`), saying why, to whoever sent it: what can't
   * reach the agent for good. A board notice (`about`), which nobody sent, and one for an agent deleted meanwhile are
   * dropped, logged. What waits behind it goes on.
   */
  const handBackOne = (sessionId: string, item: Waiting, reason: string) => {
    if (!takeItem(sessionId, item)) return;
    try {
      unkeep(item);
      if (item.about === undefined && getRow(sessionId) !== undefined) options.undelivered(sessionId, item.what ?? 'A message', item.text, reason, item.from);
      else options.log(`${item.what ?? 'a message'} for ${sessionId} was dropped, never typed: ${reason}`);
    } catch (error) {
      options.log(`could not keep a message for ${sessionId}, never delivered: ${(error as Error).message}`);
    }
    item.settled(false, `handed back: ${reason}`);
    announce(sessionId);
    deliverAfterTurn(sessionId);
  };

  /**
   * Wakes the paused agent for `item`, a message waiting for it that wakes it (`WaitingMessage.wakes`), with `first`,
   * the oldest that waits, as its first prompt: `firstPrompt` types it, from the outbox, as its
   * session comes up. A wake refused for now (`wakeAgain`) is tried again later, both kept, and why shows on its tile;
   * one refused for good hands back `item` (`handBackOne`), never tried again for as long as the daemon runs.
   */
  const wakeWith = (sessionId: string, row: Row, item: Waiting, first: Waiting) => {
    tryingNow(sessionId);
    wakingWith.set(sessionId, first);
    waitingBecause(sessionId, 'it is being woken for it');
    const refused = (reason: string, forNow: boolean) => {
      if (wakingWith.get(sessionId) === first) wakingWith.delete(sessionId);
      if (closed || !afterTurn.has(sessionId)) return;
      if (!forNow) {
        handBackOne(sessionId, item, `it can't be woken: ${reason}`);
        return;
      }
      options.log(`could not wake ${sessionId} for ${item.what ?? 'a message'} waiting for it: ${reason}`);
      // Before its change is told, which would else wake it again at once (`deliverAfterTurn`).
      retryLater(sessionId);
      waitingBecause(sessionId, `it can't be woken: ${reason}`);
      announce(sessionId);
    };
    void Promise.resolve()
      // A paused agent carries on its conversation; an ended one starts Codex on a new one, as a scheduled run's wake does.
      .then(() => wake(row, first.text, `to wake it for ${(item.what ?? 'a message').toLowerCase()}`, row.hibernated_at === null ? undefined : row.harness_session_id))
      .then(
        (woken) => {
          if (!woken.started) refused(woken.reason, wakeAgain(woken));
        },
        // Thrown, not refused: nothing says it won't pass, so it is tried again.
        (error: unknown) => refused((error as Error).message, true),
      );
  };

  /** Keeps `kept` as the agent's unsent message, or forgets it; `why` it was given up on tells the user (`notSent`). */
  const setUnsent = (sessionId: string, kept: Unsent | undefined, why?: string) => {
    interruptedWith.delete(sessionId);
    if (kept === undefined ? !unsent.has(sessionId) : unsent.get(sessionId)?.what === kept.what) return;
    if (kept === undefined) unsent.delete(sessionId);
    else unsent.set(sessionId, kept);
    if (kept === undefined) options.notSent?.(sessionId);
    else if (why !== undefined) options.notSent?.(sessionId, kept.what, why, options.promptNow(sessionId) === 'typing');
    announce(sessionId);
  };

  /**
   * Writes `line` and resolves once the harness has drawn it and its terminal has stayed quiet for `SETTLE_QUIET_MS`,
   * or after `SETTLE_MAX_MS` whatever it draws.
   */
  const typeAndSettle = (sessionId: string, line: string) =>
    new Promise<void>((resolve) => {
      let cancelQuiet = () => {};
      const done = () => {
        if (settling.get(sessionId) === heard) settling.delete(sessionId);
        cancelQuiet();
        cancelLongest();
        resolve();
      };
      const heard = () => {
        cancelQuiet();
        cancelQuiet = setTimer(done, SETTLE_QUIET_MS);
      };
      const cancelLongest = setTimer(done, getRow(sessionId)?.harness === 'codex' ? CODEX_SETTLE_MAX_MS : SETTLE_MAX_MS);
      settling.set(sessionId, heard);
      options.write(sessionId, line);
    });

  /**
   * Presses Enter, unless `press` is false, and resolves whether the agent's turn started within `ms`. Only one waits
   * per agent: everything typed at an agent, Send too, goes through its one queue (`inTurn`).
   */
  const enterSubmits = (sessionId: string, ms: number, press = true) =>
    new Promise<boolean>((resolve) => {
      const settle = (submitted: boolean) => {
        if (submitting.get(sessionId) === onSubmit) submitting.delete(sessionId);
        cancel();
        resolve(submitted);
      };
      const onSubmit = () => settle(true);
      // Listening before the press: a quick harness's hook may beat the write's return.
      submitting.set(sessionId, onSubmit);
      const cancel = setTimer(() => settle(false), ms);
      if (press) options.write(sessionId, '\r');
    });

  /**
   * Submits what is typed at the agent's prompt, and resolves whether its turn started: presses Enter, and again,
   * waiting longer each time, while no turn starts and the prompt holds only what was typed. Never presses it on a
   * prompt the user is typing at, before the first press too, nor on one that has moved on (a permission prompt, a
   * question), where it would answer something else. With `queue`, an agent found working before the first press
   * gets one Enter, which queues what was typed for after its turn, as the user's own would; no turn starts on it
   * now, so none is waited for, and `queue` keeps it for the turn's end to check on. Unless the turn starts, `gaveUp`
   * says what then: after the last press, or on finding the prompt typed at, or moved on (or working, without `queue`)
   * before the first (nothing was submitted), or, `pressed` or not, on finding a prompt of Codex's up (`asking`):
   * another thread's may come up over an Enter that was lost. It presses `retries` more times after the first, the wait
   * doubling up to `MAX_SUBMIT_WAITS` confirm times, and stops at once, false, when `lost` says a menu took what was typed.
   * `pressing` hears just before the first press. `gone`, asked before each press and told whether one came before it,
   * stops it there: false then, pressed no more.
   */
  const pressEnter = async (
    sessionId: string,
    gaveUp: (now: PressedAt, pressed: boolean) => boolean,
    { queue, retries = SUBMIT_RETRIES, lost, gone, pressing }: { queue?: () => void; retries?: number; lost?: () => boolean; gone?: (pressed: boolean) => boolean; pressing?: () => void } = {},
  ): Promise<boolean> => {
    for (let attempt = 0; ; attempt += 1) {
      const look = options.codexScreen?.(sessionId);
      const asks = look !== undefined && codexAsksAnything((await look) ?? []);
      // The daemon closed meanwhile: its database with it.
      if (closed || (attempt > 0 && lost?.() === true)) return false;
      const now = asks ? 'asking' : options.promptNow(sessionId);
      // Moved on after a press: its turn started though no hook said so, or its session is gone.
      if ((now === 'moved-on' || now === 'working') && attempt > 0) return true;
      if ((now === 'at-prompt' || now === 'working') && gone?.(attempt > 0) === true) return false;
      if (now === 'working' && queue !== undefined) {
        pressing?.();
        options.write(sessionId, '\r');
        queue();
        return true;
      }
      if (now !== 'at-prompt' || attempt > retries) return gaveUp(now, attempt > 0);
      if (attempt === 0) pressing?.();
      else options.log(`pressing Enter again at ${sessionId}'s prompt: no turn started`);
      if (await enterSubmits(sessionId, confirmMs * Math.min(2 ** attempt, MAX_SUBMIT_WAITS))) return true;
    }
  };

  /**
   * Finds the message a prompt of Codex's held up (`Unsent.heldUp`) for Send, typing it again if the composer is empty,
   * and resolves why it can't be sent now, if it can't: nothing is pressed or typed where the screen doesn't settle it.
   */
  const findHeldUp = async (sessionId: string, message: string): Promise<string | undefined> => {
    const lines = (await options.codexScreen?.(sessionId)) ?? [];
    if (closed) return 'the daemon is shutting down';
    if (codexAsksAnything(lines)) return ASKING_REASON;
    const holds = codexHolds(lines, submittedText(message));
    if (holds === undefined) return "its terminal doesn't show whether it is still at its prompt: send or clear it there";
    const now = options.promptNow(sessionId);
    if (now !== 'at-prompt') return whyGaveUp(now);
    if (!holds) await typeAndSettle(sessionId, message);
    return undefined;
  };

  /** Resolves after `ms`. */
  const pause = (ms: number) => new Promise<void>((resolve) => void setTimer(resolve, ms));

  /** Runs `step` after whatever is still being typed at the agent: two typed at once would run together. */
  const inTurn = async <T>(sessionId: string, step: () => Promise<T>): Promise<T> => {
    const mine = (answering.get(sessionId) ?? Promise.resolve()).then(step);
    const tail = mine.then(
      () => {},
      () => {},
    );
    answering.set(sessionId, tail);
    try {
      return await mine;
    } finally {
      if (answering.get(sessionId) === tail) answering.delete(sessionId);
    }
  };

  /**
   * Types `line` at the agent's prompt once its turn in the queue comes, and submits it once it has landed, so it isn't
   * taken as a pasted line; `what` names it if it is never sent. Types nothing while the prompt holds a message never
   * sent, or `stillReady` says why not now (the agent went to work meanwhile): it says why instead, never losing the
   * line by throwing. With `midTurn`, as for the user's answers, a turn under way takes it as queued (`pressEnter`):
   * given as the message it is, it is held until its harness takes it up (`held`), and handed back if its session ends
   * first. Once `over` says so, told whether Enter was pressed on it already, it is not typed, nor Enter pressed on it.
   */
  const typeInput = (
    sessionId: string,
    line: string,
    what: string,
    stillReady: () => string | undefined = () => undefined,
    midTurn: boolean | InTurnMessage = false,
    over?: (pressed: boolean) => boolean,
  ) =>
    inTurn(sessionId, () => typeNow(sessionId, line, what, stillReady, { midTurn, over }));

  /**
   * Types `line` at the agent's prompt now and submits it, as `typeInput` does once its turn in the queue comes,
   * pressing Enter `retries` more times while no turn starts (`pressEnter`).
   */
  const typeNow = async (
    sessionId: string,
    line: string,
    what: string,
    stillReady: () => string | undefined,
    { midTurn = false, retries = SUBMIT_RETRIES, lost, ofQueue = what === CREW_SEND || what === FIRST_PROMPT, over }: { midTurn?: boolean | InTurnMessage; retries?: number; lost?: () => boolean; ofQueue?: boolean; over?: (pressed: boolean) => boolean } = {},
  ): Promise<Typed> => {
    const look = options.codexScreen?.(sessionId);
    const asks = look !== undefined && codexAsksAnything((await look) ?? []);
    const up = options.stillUp?.(sessionId);
    if (up !== undefined && !(await up)) return { typed: false, reason: NOT_UP_REASON };
    let left = false;
    // A `!` job is done at the first press (`pressing`): `jobGone` is asked only until then.
    const gone = (pressed = false) => (left = over?.(pressed) === true || (!pressed && ofQueue && options.jobGone?.(sessionId, submittedText(line)) === true));
    if (gone()) return { typed: false, reason: JOB_GONE_REASON };
    const reason = unsent.has(sessionId) ? UNSENT_REASON : asks ? `${getRow(sessionId)?.name ?? 'the agent'} ${ASKING_REASON}` : stillReady();
    if (reason !== undefined) return { typed: false, reason };
    // Marked before it is typed: a harness may take it up as soon as it is submitted.
    const taken = typeof midTurn === 'object' ? options.promptsFromNow?.(sessionId) : undefined;
    const mark = typeof midTurn === 'object' ? options.transcriptMark?.(sessionId) : undefined;
    await typeAndSettle(sessionId, line);
    // Measured at Claude, where Ctrl-U clears one wrapped row; not at Codex, which keeps its count by lines.
    const lines = getRow(sessionId)?.harness === 'claude' ? promptRows(line) : line.split('\r').length;
    let inTurn = false;
    let why: string | undefined;
    // Two queued in one turn may go up as one message: the second Enter landed on the first's text.
    const queue = () => {
      inTurn = true;
      const before = queued.get(sessionId);
      const text = promptLine(submittedText(line));
      queued.set(sessionId, { what: before?.what ?? what, lines: (before?.lines ?? 0) + lines, text, count: (before?.count ?? 0) + 1 });
      if (typeof midTurn !== 'object') return;
      const message: HeldMessage = {
        message: midTurn,
        submits: withoutTabs(text),
        turnsEnded: 0,
        what,
        taken,
        mark,
      };
      held.set(sessionId, [...(held.get(sessionId) ?? []), message]);
    };
    const sent = await pressEnter(
      sessionId,
      (now, pressed) => {
        why = whyGaveUp(now, retries);
        options.log(`${what} to ${sessionId} was typed at its prompt but not sent: ${why}`);
        // A session that has ended has no prompt to hold it: kept, it would stop whatever its next session is sent.
        if (getRow(sessionId)?.ended_at === null) setUnsent(sessionId, { what, lines, text: submittedText(line), ofQueue, ...(now === 'asking' && !pressed && { heldUp: line }) }, why);
        return false;
      },
      { ...(midTurn ? { queue } : {}), retries, lost, gone, pressing: () => options.pressing?.(sessionId, submittedText(line)) },
    );
    if (left) {
      options.write(sessionId, clearKeys(lines));
      return { typed: false, reason: JOB_GONE_REASON };
    }
    if (!sent && why === undefined && !closed && lost?.() === true) return { typed: true, sent, lost: true };
    return { typed: true, sent, ...(inTurn ? { inTurn } : {}), ...(why === undefined ? {} : { why }) };
  };

  /**
   * Types a first prompt (`line`) and submits it. Claude's resume menu may open just as it is typed: it loses the text,
   * and the Enter picks a row, which compacts the conversation. The prompt is then typed once more, but only where the
   * agent's transcript was read and doesn't have it, and Claude's prompt is seen empty; else it is left as unsent.
   */
  const typeFirst = async (sessionId: string, line: string, stillUp: () => string | undefined, ofQueue: boolean): Promise<Typed> => {
    const compacted = options.compactions?.(sessionId);
    const taken = options.promptsFromNow?.(sessionId);
    const retries = FIRST_PROMPT_SUBMIT_RETRIES;
    const typed = await typeNow(sessionId, line, FIRST_PROMPT, stillUp, { retries, ofQueue, lost: () => options.compactions?.(sessionId) !== compacted });
    if (!typed.typed || typed.lost !== true) return typed;
    const empty = (await options.emptyAfterCompaction?.(sessionId)) === true;
    if (closed) return { typed: true, sent: false };
    const submits = withoutTabs(promptLine(submittedText(line)));
    let prompts: string[] | undefined;
    try {
      prompts = taken?.();
    } catch (error) {
      options.log(`could not read ${sessionId}'s transcript for its first prompt: ${(error as Error).message}`);
    }
    if (prompts?.some((prompt) => promptHolds(prompt, submits)) === true) return { typed: true, sent: true };
    if (empty && prompts !== undefined && options.promptNow(sessionId) === 'at-prompt') {
      options.log(`${sessionId}'s first prompt was lost to a menu of Claude's: typing it once more`);
      return typeNow(sessionId, line, FIRST_PROMPT, stillUp, { retries, ofQueue });
    }
    if (getRow(sessionId)?.ended_at !== null) return { typed: true, sent: false, why: 'its session has ended' };
    const why = "a menu of Claude's came up as it was typed, and it may be lost: look in its terminal";
    options.log(`${FIRST_PROMPT} to ${sessionId} was typed but not sent: ${why}`);
    setUnsent(sessionId, { what: FIRST_PROMPT, lines: promptRows(line) }, why);
    return { typed: true, sent: false, why };
  };

  /**
   * What to write for `input` (`answerInput`) at the agent's prompt. Claude folds a long paste and marks it as pasted, so
   * it goes as smaller ones (`pastePieces`); from what is known of Codex, it expands one as it submits it, with no wrapper,
   * so it goes whole.
   */
  const inputFor = (sessionId: string, input: string): string => {
    const harness = getRow(sessionId)?.harness;
    // Typed as keys, it could answer a prompt that came up just then (`codexAsksAnything`).
    return harness === 'claude' ? pastePieces(input).join('') : harness === 'codex' ? pasted(input) : input;
  };

  /**
   * Types `text` at the agent's prompt as one line (a long one pasted, `answerInput`) and submits it, as `typeInput`
   * does: a turn that started meanwhile takes it as queued, as for the user's answers (`midTurn`).
   */
  const typeLine = (sessionId: string, text: string, what: string, stillReady?: () => string | undefined) =>
    typeInput(sessionId, inputFor(sessionId, answerInput(promptLine(text))), what, stillReady, true);

  /**
   * Why the agent's unsent message can't be sent from the board now, or with `clearing` cleared, or undefined if it
   * can. Clearing a prompt the user typed at too is theirs to ask (`byUser`): it clears their words with it.
   */
  const whyNotNow = (sessionId: string, clearing = false, byUser = true): string | undefined => {
    const { name, endedAt } = requireAgent(sessionId);
    if (endedAt !== null) return `${name} has ended`;
    if (!unsent.has(sessionId)) return `${name} has no unsent message at its prompt`;
    if (sending.has(sessionId)) return `${name}'s unsent message is being sent`;
    const { text, ofQueue } = unsent.get(sessionId)!;
    if (!clearing && ofQueue === true && text !== undefined && options.jobGone?.(sessionId, text) === true) return `${JOB_GONE_REASON}: clear it`;
    const now = options.promptNow(sessionId);
    if (now === 'typing' && !(clearing && byUser)) return `${byUser ? 'you are' : 'the user is'} typing in ${name}'s terminal`;
    if (now === 'moved-on' || now === 'working') return `${name} is not at its prompt`;
    return undefined;
  };

  /**
   * Why the user's answer, its turn in the queue come, can't be typed at the agent now: it ended, or a permission
   * prompt or question came up while it waited, where its keys would answer that instead.
   */
  const whyNotAnswer = (sessionId: string): string | undefined => {
    const agent = requireAgent(sessionId);
    const { name, endedAt, harness, state, lastMessage } = agent;
    if (endedAt !== null) return `${name} has ended`;
    if (options.promptNow(sessionId) !== 'moved-on') return undefined;
    if (state === 'needs-permission') return `${name} needs permission first`;
    const asking = questionPrompt(agent);
    if (asking !== undefined) return askingQuestions(name, asking);
    // Its harness may show a menu of what to do about it, where Enter would pick one.
    if (state === 'rate-limited') return `${name} is rate-limited: answer it in its terminal${harness === 'claude' ? ', or Continue on credits' : ''}`;
    // Claude asked for input (`agent_needs_input`): a question of its turn, or a dialog of its own, which Enter would answer.
    const question = lastMessage === null ? '' : `, "${cutText(promptLine(lastMessage), 120)}"`;
    return `${name} is waiting on a question or dialog of its own${question}: answer it in its terminal`;
  };

  /**
   * Keeps what was queued in the agent's turn, cut short with no Enter to be pressed, as its unsent message: the turn
   * was interrupted (the harness may have put it back at the prompt, as Claude Code does on Escape), or rate limited.
   */
  const cutShort = (sessionId: string, why: string) => {
    const kept = queued.get(sessionId);
    if (kept === undefined) return;
    queued.delete(sessionId);
    // Left at its prompt as unsent: the user's to send or clear now.
    held.delete(sessionId);
    options.log(`${kept.what} queued at ${sessionId} was ${why} with its turn`);
    // The user's own interrupt is theirs to follow up; a rate limit is not.
    setUnsent(sessionId, kept, why === 'rate-limited' ? RATE_LIMITED_REASON : undefined);
    if (why === 'interrupted') interruptedWith.add(sessionId);
  };

  /**
   * Why a run or hand-off can't be typed at the live agent `row` now: its session isn't up yet, `whyNotReady` (held by
   * a draft past its hold too, but with `lapsedDrafts` false), or the user pressed a key in its terminal lately
   * (`typedLately`).
   */
  const whyNotReadyNow = (sessionId: string, row: Row, evenAsking?: boolean, lapsedDrafts?: boolean): string | undefined =>
    (options.startingFresh?.(sessionId) === true ? 'it is being started fresh' : undefined) ??
    notUp.get(sessionId)?.reason ?? whyNotReady(row, evenAsking, lapsedDrafts) ?? (typedLately(sessionId) ? USER_TYPING_REASON : undefined);

  /** Why a run or hand-off whose turn in the queue has come can't be typed at the agent now (`whyNotReadyNow`). */
  const stillReady = (sessionId: string, evenAsking: boolean, lapsedDrafts?: boolean): string | undefined => {
    const row = getRow(sessionId);
    if (row === undefined) return 'the agent has been deleted';
    return row.ended_at !== null ? 'its session has ended' : whyNotReadyNow(sessionId, row, evenAsking, lapsedDrafts);
  };

  /**
   * Keeps `item` until the agent's turn ends, or the user at its prompt stops typing (`deliverAfterTurn`), in the store
   * too (`waiting`), so it outlives the daemon. With `waking`, its caller wakes the paused agent for it, with the
   * message that names (`wakingWith`), given this one as it is kept: said before the agent's change is told, as that tries
   * what waits for it, which would wake it as well.
   */
  const queueAfterTurn = (sessionId: string, item: AfterTurn, waking?: (added: Waiting) => Waiting): QueuedAfterTurn => {
    const { about, key } = item;
    // Sent again under the same key (its caller's connection dropped as it was answered): the first stands, cap or not.
    const before = key === undefined ? undefined : options.waiting?.state(key, sessionId);
    if (before === 'waiting' || before === 'delivered') return { duplicate: before };
    // The board's own notices are counted by `dropNotices`, which folds them into one: only messages fill the outbox.
    if (about === undefined) {
      const waiting = options.waiting?.waiting(sessionId) ?? (afterTurn.get(sessionId) ?? []).filter((each) => each.about === undefined).length;
      if (waiting >= OUTBOX_CAP) {
        const name = getRow(sessionId)?.name ?? 'the agent';
        throw invalidParams(`${name} has ${OUTBOX_CAP} messages waiting to be delivered already: wait until it takes some up before sending more`);
      }
    }
    const kept = options.waiting?.add(sessionId, item, key);
    // Sent again under the same key (its caller's connection dropped as it was answered): the first stands.
    if (kept?.duplicate !== undefined) return { duplicate: kept.duplicate };
    const waits: Waiting = { ...item, since: clock.now(), keptAs: kept?.id };
    afterTurn.set(sessionId, [...(afterTurn.get(sessionId) ?? []), waits]);
    if (waking !== undefined) wakingWith.set(sessionId, waking(waits));
    announce(sessionId);
    return {};
  };

  /** The line the agent's harness submits for `text` typed at its prompt as a waiting message is: as `promptHolds` reads it. */
  const submitsOf = (sessionId: string, text: string) => withoutTabs(promptLine(submittedText(inputFor(sessionId, answerInput(text)))));

  /**
   * Whether the agent's transcript shows its harness took up `item`, typed before the daemon last stopped with its
   * transcript standing at `mark`; false if it can't be read, so a message is typed again rather than lost. One whose
   * images Claude took is known by its words round them, when it is the whole prompt and no other could be it (`alike`).
   */
  const takenSince = (sessionId: string, mark: TranscriptMark | null, { text, alike }: Waiting): boolean => {
    if (mark === null) return false;
    try {
      const prompts = options.promptsSince?.(sessionId, mark);
      if (prompts === undefined) options.log(`could not read ${sessionId}'s transcript for a message typed before a restart: typed again`);
      const submits = submitsOf(sessionId, text);
      const around = alike === true ? undefined : aroundImages(submits, IMAGE_PATH);
      return prompts?.some((prompt) => promptHolds(prompt, submits) || (around !== undefined && aroundImages(prompt.replace(FOLDED_TAG, '\n'), IMAGE_TAKEN) === around)) ?? false;
    } catch (error) {
      options.log(`could not read ${sessionId}'s transcript for a message typed before a restart: ${(error as Error).message}`);
      return false;
    }
  };

  /**
   * Types a scheduled run's `prompt` at the agent, once nothing is typed ahead of it and it is still ready
   * (`stillReady`). `notTyped` hears if it never is, as no turn of it will end.
   */
  const startRun = (sessionId: string, prompt: string, notTyped?: (reason: string) => void) =>
    void typeLine(sessionId, prompt, 'A scheduled run', () => stillReady(sessionId, false)).then(
      (typed) => {
        if (typed.typed) return;
        options.log(`skipped a run of ${sessionId}: ${typed.reason}`);
        notTyped?.(typed.reason);
      },
      (error: Error) => {
        options.log(`could not start a run of ${sessionId}: ${error.message}`);
        notTyped?.(error.message);
      },
    );

  /**
   * Per agent, its scheduled run held as the user pressed a key in its terminal lately (`typedLately`) with nothing
   * typed there: typed once they have been idle for `userIdleMs`. Given up on, `notTyped` told why, if they press Enter
   * first (a turn of theirs may start, whose end its clock would take for the run's) or its session goes.
   */
  const heldRuns = new Map<string, { prompt: string; notTyped?: (reason: string) => void; fresh?: string }>();
  /** Gives up on the agent's held run, if it has one, telling its clock why. */
  const giveUpRun = (sessionId: string, reason: string) => {
    const held = heldRuns.get(sessionId);
    if (held === undefined) return;
    heldRuns.delete(sessionId);
    options.log(`skipped a run of ${sessionId}: ${reason}`);
    held.notTyped?.(reason);
  };
  /** Types the agent's held run, the user idle at last, if it is still ready for it (`startRun`). */
  const releaseRun = (sessionId: string) => {
    const held = heldRuns.get(sessionId);
    if (held === undefined) return;
    heldRuns.delete(sessionId);
    if (held.fresh === undefined) startRun(sessionId, held.prompt, held.notTyped);
    else launchFresh(sessionId, held.prompt, held.fresh, held.notTyped);
  };

  /**
   * Types `line` at the agent whose session isn't up yet once it is, after its first prompt and whatever else came
   * before it, as the user's own message is: an agent at work on its first prompt takes it as queued for after that
   * turn (`pressEnter`). One relaunched before it came up waits on for its new session, behind that one's first prompt.
   * Resolves with how it went: not typed if its session ends first, or holds its first prompt unsent, or a permission
   * prompt or question is up when its turn comes (`whyNotAnswer`), which its caller hands back (`undelivered`), never
   * dropping it. Messages and scheduled runs only: a hand-off is busy until the agent is up, for its edge to retry.
   * `typing` hears once it starts being typed: from then on it is the agent's prompt's, never handed back.
   */
  const queueUntilUp = async (sessionId: string, line: string, what: string, typing: () => void, from?: string): Promise<Typed | { heldForUser: true }> => {
    options.log(`${what} to ${sessionId} is queued until its session is up`);
    recount(waitingUp, sessionId, 1);
    announce(sessionId);
    try {
      for (;;) {
        let heldForUser = false;
        const whyNot = () => {
          const refused = notUp.get(sessionId)?.reason ?? whyNotAnswer(sessionId);
          // Another agent's message never runs into what the user is typing there: kept until they stop.
          heldForUser = refused === undefined && from !== undefined && userTyping(sessionId);
          const reason = refused ?? (heldForUser ? USER_TYPING_REASON : undefined);
          // Typed next, as nothing stands in its way.
          if (reason === undefined) typing();
          return reason;
        };
        const typed = await typeInput(sessionId, line, what, whyNot, true);
        if (heldForUser) return { heldForUser: true };
        if (typed.typed || !notUp.has(sessionId)) {
          if (!typed.typed) options.log(`${what} queued for ${sessionId} until it was up was not typed: ${typed.reason}`);
          return typed;
        }
      }
    } catch (error) {
      // The agent was deleted meanwhile (`whyNotAnswer` found none).
      return { typed: false, reason: (error as Error).message };
    } finally {
      recount(waitingUp, sessionId, -1);
      // Its daemon closed meanwhile: nothing is told.
      try {
        announce(sessionId);
      } catch (error) {
        options.log(`could not tell clients of ${sessionId}'s queued messages: ${(error as Error).message}`);
      }
    }
  };

  /**
   * Queues `text`, typed as `line`, for the agent not up yet (`queueUntilUp`), handing it to `undelivered` if it is
   * never typed: the sender has heard it was queued, so it is never dropped unsaid. `notTyped` hears why too: a
   * scheduled run's clock, whose run would otherwise wait on a turn that never starts. Another agent's (`from`), the
   * user typing at its prompt once it is up, waits with its messages until they stop (`queueAfterTurn`).
   *
   * A message (`keep`) is kept in the outbox first, under its key if it has one, so a daemon stopped before it is up
   * types it to its next session; one never typed waits on for after its turn there, handed back to no one. Returns how
   * the delivery under that key stands if it was sent already, and nothing is queued.
   */
  const queueOrHandBack = (
    sessionId: string,
    line: string,
    what: string,
    text: string,
    trail?: SendTrail,
    notTyped?: (reason: string) => void,
    from?: string,
    keep?: { key?: string | undefined },
  ): 'waiting' | 'delivered' | undefined => {
    const kept = keep === undefined ? undefined : options.waiting?.add(sessionId, { text, what, ...(from === undefined ? {} : { from }) }, keep.key);
    if (kept?.duplicate !== undefined) return kept.duplicate;
    const item = { sessionId, what, text, ...(trail === undefined ? {} : { trail }), ...(from === undefined ? {} : { from }), ...(kept === undefined ? {} : { keptAs: kept.id }) };
    queuedItems.add(item);
    /** Waits on for after its turn, kept in the outbox as it is (`keptAs`) or as a new message. */
    const afterItsTurn = (how: string) => {
      trail?.(how);
      const waiting: Waiting = {
        text,
        what,
        ...(from === undefined ? {} : { from }),
        since: clock.now(),
        typing: () => trail?.('typing at its prompt, the user idle'),
        settled: (started, why) => trail?.(started ? 'turn started on it' : (why ?? 'no turn started on it')),
      };
      if (kept === undefined) return void queueAfterTurn(sessionId, waiting);
      options.waiting?.untyped(kept.id);
      putInPlace(sessionId, { ...waiting, keptAs: kept.id });
      announce(sessionId);
      deliverAfterTurn(sessionId);
    };
    void queueUntilUp(
      sessionId,
      line,
      what,
      () => {
        queuedItems.delete(item);
        if (kept !== undefined) options.waiting?.typed(kept.id, options.transcriptMark?.(sessionId));
        trail?.('typing at its prompt, its session up');
      },
      from,
    )
      .then((typed) => {
        if ('heldForUser' in typed) {
          // The daemon closing handed it back already.
          if (!queuedItems.delete(item)) return;
          afterItsTurn('not typed: the user is typing at its prompt, kept until they stop');
          return;
        }
        // The daemon closed as it was typed: it stays as it is in the outbox, for the next daemon to read for.
        if (closed && kept !== undefined) return;
        if (typed.typed) {
          if (kept !== undefined) options.waiting?.delivered(kept.id);
          return trailTyped(trail, typed);
        }
        // The daemon closing handed it back already.
        if (!queuedItems.delete(item) && kept === undefined) return;
        if (kept !== undefined && getRow(sessionId) !== undefined) return afterItsTurn(`not typed, still waiting: ${typed.reason}`);
        if (kept !== undefined) options.waiting?.remove(kept.id);
        trailTyped(trail, typed);
        options.undelivered(sessionId, what, text, typed.reason, from);
        notTyped?.(typed.reason);
      })
      .catch((error: Error) => options.log(`could not keep ${what} for ${sessionId}, never delivered: ${error.message}`));
  };

  /**
   * Hands back everything waiting for the agent's turn to end (`undelivered`), and why: its sender heard it was queued,
   * so it is never dropped unsaid. Nothing is handed back for an agent deleted meanwhile, which has nowhere to show it,
   * nor a board notice (`about`), which nobody sent.
   */
  const handBackAfterTurn = (sessionId: string, reason: string) => {
    const items = afterTurn.get(sessionId);
    if (items === undefined) return;
    afterTurn.delete(sessionId);
    for (const item of items) {
      try {
        unkeep(item);
        if (item.about === undefined) options.undelivered(sessionId, 'A message', item.text, reason, item.from);
        else options.log(`a notice for ${sessionId} about ${item.about} was dropped, never typed: ${reason}`);
      } catch (error) {
        options.log(`could not keep a message for ${sessionId}, never delivered: ${(error as Error).message}`);
      }
      item.settled(false, `handed back: ${reason}`);
    }
    try {
      announce(sessionId);
    } catch (error) {
      options.log(`could not tell clients of ${sessionId}'s waiting messages: ${(error as Error).message}`);
    }
  };

  /** Whether the agent's transcript says its harness took up the message held in its turn: read now, at once. */
  const heldTaken = (sessionId: string, one: HeldMessage): boolean => {
    try {
      return one.taken?.().some((prompt) => promptHolds(prompt, one.submits)) ?? false;
    } catch (error) {
      options.log(`could not read ${sessionId}'s transcript for a message held in its turn: ${(error as Error).message}`);
      return false;
    }
  };

  /** Sets the messages still held in the agent's turn, of those it held (`held`). */
  const keepHeld = (sessionId: string, left: HeldMessage[]) => {
    if (left.length > 0) held.set(sessionId, left);
    else held.delete(sessionId);
  };

  /**
   * The agent's turn ended: lets go of the messages held in it that its harness took up at a step of it (as Claude
   * does, with no `UserPromptSubmit`), and of those held since the turn before, taken up some way unseen.
   */
  const heldAtTurnEnd = (sessionId: string) => {
    const messages = held.get(sessionId);
    if (messages === undefined) return;
    keepHeld(
      sessionId,
      messages.filter((one) => {
        if (heldTaken(sessionId, one)) return false;
        one.turnsEnded += 1;
        if (one.turnsEnded < HELD_TURNS) return true;
        options.log(`a message held in ${sessionId}'s turn was not seen taken up by the end of the turn after: let go`);
        return false;
      }),
    );
  };

  /**
   * Hands back the messages typed into the agent's turn that its harness hasn't taken up (`held`), its queue gone with
   * its session or the daemon, as not delivered (`undelivered`), each to whoever sent it: never lost unsaid. One its
   * transcript shows taken up is in the agent's conversation already, and stays there: handed back, it would go twice.
   * With an outbox, one not taken up is kept there instead, for after the agent's turn or its next session: never
   * handed back, as it is delivered yet.
   */
  const handBackInTurn = (sessionId: string, reason: string) => {
    const messages = held.get(sessionId) ?? [];
    held.delete(sessionId);
    for (const one of messages) {
      if (heldTaken(sessionId, one)) {
        options.log(`a message held in ${sessionId}'s turn is in its transcript, taken up: not handed back`);
        continue;
      }
      const { text, from } = one.message;
      try {
        if (options.waiting !== undefined && getRow(sessionId) !== undefined) {
          options.log(`a message held in ${sessionId}'s turn was not taken up (${reason}): kept to be typed again`);
          queueAfterTurn(sessionId, {
            text,
            what: one.what,
            from,
            typing: () => {},
            settled: () => {},
          });
          // Kept as typed, from where its transcript stood before it was: taken up in the moments its harness had left,
          // it is seen there before it is typed again, by this daemon or the next.
          const kept = afterTurn.get(sessionId)?.at(-1);
          if (one.mark !== undefined && kept !== undefined && kept.text === text) {
            kept.typedBefore = one.mark;
            if (kept.keptAs !== undefined) options.waiting?.typed(kept.keptAs, one.mark);
          }
          continue;
        }
        options.undelivered(sessionId, 'A message', text, reason, from);
      } catch (error) {
        options.log(`could not keep a message for ${sessionId}, never delivered: ${(error as Error).message}`);
      }
    }
  };

  /**
   * Joins `text` to the last message waiting for the agent, if it is a notice from the board like it (`what`, from no
   * one, waking nothing) and nothing has typed it yet: what the board tells an agent at once (a card's answers, comments
   * left on its plan as it works) is typed as one message, a turn for them all, never a turn each. Whether it did.
   */
  const gatherInto = (sessionId: string, text: string, what: string): boolean => {
    const last = afterTurn.get(sessionId)?.at(-1);
    if (last === undefined || last.what !== what || last.from !== undefined || last.about !== undefined || last.key !== undefined || last.wakes === true) return false;
    if (last.keptAs === undefined || last.typedBefore !== undefined || typingAfterTurn.has(sessionId) || wakingWith.get(sessionId) === last) return false;
    const joined = `${last.text}\n\n${text}`;
    if (!options.waiting!.retext(last.keptAs, joined)) return false;
    last.text = joined;
    return true;
  };

  /**
   * Keeps `item` in the agent's outbox, to be typed once it is ready for it, tried at once: what the board sends that
   * would otherwise be refused while the agent is busy, paused or not up yet (`keep`). On its way as far as its caller
   * knows; refused, busy, only if the outbox is full or there is none.
   */
  const post = (
    sessionId: string,
    item: { text: string; what: string; from?: string; wakes?: true },
    refusal: RunStart & { started: false },
    gather = false,
  ): RunStart => {
    if (options.waiting === undefined) return refusal;
    if (gather && gatherInto(sessionId, item.text, item.what)) {
      options.log(`${item.what} for ${sessionId} joins the one kept for it, to be typed with it: ${refusal.reason}`);
      deliverAfterTurn(sessionId);
      return { started: true, queued: true };
    }
    try {
      queueAfterTurn(sessionId, { ...item, typing: () => {}, settled: () => {} });
    } catch (error) {
      return { started: false, reason: (error as Error).message, busy: true };
    }
    options.log(`${item.what} for ${sessionId} is kept in its outbox until it is ready: ${refusal.reason}`);
    deliverAfterTurn(sessionId);
    return { started: true, queued: true };
  };

  /**
   * Wakes the paused agent with `text` as its first prompt, kept in the outbox first (`wakes`), so a daemon stopped
   * mid-wake wakes it with it again, and its transcript is read before it is typed twice. A wake refused for now
   * (`wakeAgain`) keeps it, queued, and tries again later; one refused for good is refused, saying why, and nothing is
   * kept, as its caller has it. One sent while another message is waking the agent is queued, and typed after that one.
   * So is one sent while older ones wait: it wakes the agent, which is given the oldest first.
   */
  const wakeKept = async (sessionId: string, name: string, text: string, trail: SendTrail | undefined, from?: string, key?: string, what?: string): Promise<Answered> => {
    /** Those waiting already, oldest first, but a scheduled run held or gone (`wakeHeld`), which wakes nothing yet. */
    dropFirstOver(sessionId);
    const older = () => (afterTurn.get(sessionId) ?? []).filter((each) => each.wakesEnded !== true || options.wakeHeld?.(sessionId, each.key) === undefined);
    // One typed before the daemon last stopped may be in the agent's transcript already: seen to first, as that may wake it.
    for (let next = older()[0]; next !== undefined && !wakingWith.has(sessionId) && wentInBefore(sessionId, next); ) next = older()[0];
    const beingWoken = wakingWith.has(sessionId);
    const waits: AfterTurn = {
      text,
      wakes: true,
      what,
      key,
      from,
      typing: () => trail?.('typing at its prompt, its session up'),
      settled: (started, why) => trail?.(started ? 'turn started on it' : (why ?? 'no turn started on it')),
    };
    /** This message, as it is kept, and the one the agent is woken with: this one, unless an older one goes first. */
    let item!: Waiting;
    let first!: Waiting;
    const oldest = older()[0];
    const wakingFirst = (added: Waiting) => {
      item = added;
      first = oldest ?? added;
      return first;
    };
    const queued = queueAfterTurn(sessionId, waits, beingWoken ? undefined : wakingFirst);
    if (queued.duplicate !== undefined) return { queued: false, duplicate: queued.duplicate };
    if (beingWoken) {
      trail?.('kept, to be typed after the message it is being woken with');
      return { queued: true };
    }
    const wakingOver = () => {
      if (wakingWith.get(sessionId) === first) wakingWith.delete(sessionId);
    };
    const giveUp = () => {
      wakingOver();
      takeItem(sessionId, item);
      unkeep(item);
      announce(sessionId);
    };
    tryingNow(sessionId);
    waitingBecause(sessionId, 'it is being woken for it');
    /** Kept with the others, the wake tried again later. */
    const keepOn = (reason: string): Answered => {
      wakingOver();
      if (closed || !afterTurn.has(sessionId)) return { queued: true };
      options.log(`could not wake ${sessionId} for ${what ?? 'a message'} yet, kept: ${reason}`);
      retryLater(sessionId);
      waitingBecause(sessionId, `it can't be woken: ${reason}`);
      trail?.(`kept, to wake it once it can be: ${reason}`);
      announce(sessionId);
      return { queued: true };
    };
    let woken: RunStart;
    try {
      woken = await wake(getRow(sessionId)!, first.text, `to wake it for ${(what ?? 'a message').toLowerCase()}`, getRow(sessionId)!.harness_session_id);
    } catch (error) {
      if (first === item) {
        giveUp();
        throw error;
      }
      // Thrown with an older one's text: no word of this one, which waits behind it.
      return keepOn((error as Error).message);
    }
    // Refused for now: kept, and tried again, as after a restart (`wakeWith`).
    if (!woken.started && wakeAgain(woken)) return keepOn(woken.reason);
    if (!woken.started) {
      giveUp();
      throw invalidParams(`${name} can't be woken: ${woken.reason}`);
    }
    if (first !== item) {
      trail?.('waking it, to be typed after the older messages that wait for it');
      return { queued: true };
    }
    trail?.('waking it with it, to be typed once its session is up');
    return { queued: false, woken: true };
  };

  /** `answer`, telling `trail` of each step but a refusal, which `answer` tells it of. */
  const answerWith = async (
    sessionId: string,
    text: string,
    paste: boolean,
    trail: SendTrail | undefined,
    from?: string,
    key?: string,
    onlyWhile?: (pressed: boolean) => boolean,
  ): Promise<Answered> => {
    // A pause under way ends first: the message then wakes the agent, never typed into a terminal that is going.
    const pausing = options.pausing(sessionId);
    if (pausing !== undefined) await pausing;
    const agent = requireAgent(sessionId);
    // Claude's question dialog is up: typed keys would pick its answers, which only the user does. Its state says
    // needs-permission while any permission prompt, its own or a subagent's, is pending.
    const asking = questionPrompt(agent);
    const fresh = options.startingFresh?.(sessionId) === true;
    const blocked = fresh
      ? `${agent.name} is being started fresh`
      : (agent.state === 'needs-permission' ? `${agent.name} needs permission first` : asking === undefined ? undefined : askingQuestions(agent.name, asking));
    const plan = planMessage(
      !fresh
        ? { name: agent.name, ended: agent.endedAt !== null, paused: agent.state === 'hibernated', blocked, notUp: notUp.get(sessionId)?.reason }
        : { name: agent.name, ended: false, paused: false, blocked },
      MESSAGE_RULES.answer,
    );
    if (plan.do === 'refuse') throw invalidParams(plan.reason);
    if (promptLine(text) === '') throw invalidParams('the answer must not be empty');
    if (onlyWhile !== undefined && plan.do !== 'now') throw invalidParams(`${agent.name} isn't ready yet: try again in a moment`);
    if (plan.do === 'wake' && options.waiting !== undefined) return wakeKept(sessionId, agent.name, text, trail, from, key);
    if (plan.do === 'wake') {
      const row = getRow(sessionId)!;
      // Its first prompt, typed once its session is up, carries on this message's trail.
      if (trail !== undefined) wakeTrails.set(sessionId, trail);
      if (from !== undefined) wakeSenders.set(sessionId, from);
      const woken = await wake(row, text, 'to wake it for a message', row.harness_session_id);
      if (!woken.started) {
        wakeTrails.delete(sessionId);
        wakeSenders.delete(sessionId);
        throw invalidParams(`${agent.name} can't be woken: ${woken.reason}`);
      }
      trail?.('waking it with it, to be typed once its session is up');
      return { queued: false, woken: true };
    }
    // One with an image goes whole: a cut through its path would keep the harness from taking it as a dropped file.
    const line = paste ? answerInput(text, true) : inputFor(sessionId, answerInput(text));
    // Others wait behind its first prompt already: it goes behind them.
    if (plan.do === 'until-up' && options.waiting !== undefined && afterTurn.get(sessionId)?.some((each) => each !== wakingWith.get(sessionId)) === true) {
      const waits: AfterTurn = {
        text,
        key,
        from,
        typing: () => trail?.('typing at its prompt, those before it done'),
        settled: (started, why) => trail?.(started ? 'turn started on it' : (why ?? 'no turn started on it')),
      };
      const { duplicate } = queueAfterTurn(sessionId, waits);
      if (duplicate !== undefined) return { queued: false, duplicate };
      trail?.('queued behind the messages that wait for its session to be up');
      retryLater(sessionId);
      return { queued: true };
    }
    if (plan.do === 'until-up') {
      const duplicate = queueOrHandBack(sessionId, line, 'A message', text, trail, undefined, from, { key });
      if (duplicate !== undefined) return { queued: false, duplicate };
      trail?.('queued until its session is up');
      return { queued: true };
    }
    let heldForUser = false;
    // One sent under a key is kept in the outbox as it is typed: a daemon stopped before its turn is seen reads for it in
    // the agent's transcript, and types it again only if it was never taken up. Kept no longer if it is not typed, or
    // no turn starts on it: its caller is told, and has it.
    const kept = key === undefined ? undefined : options.waiting?.add(sessionId, { text, from }, key);
    if (kept?.duplicate !== undefined) return { queued: false, duplicate: kept.duplicate };
    const whyNot = () => {
      // Another agent's message never runs into what the user is typing there: its caller keeps it until they stop.
      const refused = whyNotAnswer(sessionId);
      heldForUser = refused === undefined && from !== undefined && userTyping(sessionId);
      const reason = refused ?? (heldForUser ? USER_TYPING_REASON : undefined);
      // Typed next, as nothing stands in its way.
      if (reason === undefined) {
        trail?.('typing at its prompt');
        if (kept !== undefined) options.waiting?.typed(kept.id, options.transcriptMark?.(sessionId));
      }
      return reason;
    };
    let typed: Typed;
    try {
      typed = await typeInput(sessionId, line, 'A message', whyNot, { text, ...(from === undefined ? {} : { from }) }, onlyWhile && ((pressed) => !onlyWhile(pressed)));
    } catch (error) {
      if (kept !== undefined) options.waiting?.remove(kept.id);
      throw error;
    }
    // The daemon closed before its turn was seen: it stays typed in the outbox, for the next daemon to read for.
    if (kept !== undefined && !closed) {
      if (typed.typed && typed.sent) options.waiting?.delivered(kept.id);
      else options.waiting?.remove(kept.id);
    }
    if (typed.typed) trailTyped(trail, typed);
    if (typed.typed && !typed.sent) return { queued: false, unsent: typed.why ?? UNSENT_REASON };
    if (typed.typed) return typed.inTurn === true ? { queued: false, inTurn: true } : { queued: false };
    if (heldForUser) {
      trail?.('not typed: the user is typing at its prompt');
      return { userTyping: true };
    }
    // Refused, never typed: the caller still has it, to keep for after the turn if it does so (`refusedForNow`).
    if (typed.reason === UNSENT_REASON) throw invalidParams(`${agent.name} has a message typed at its prompt that was never sent: send or clear it first`);
    const refused = invalidParams(typed.reason);
    if (getRow(sessionId)?.ended_at === null) refusedForNow.add(refused);
    throw refused;
  };

  /**
   * How the first prompt a paused agent was woken with, kept in the outbox (`wakeWith`), went: its turn started on it,
   * or it was left at its prompt unsent (the user's to send or clear), and it is delivered either way; or it was not
   * typed, or its session ended before its turn started, and it waits on, first of what wakes the agent. A scheduled
   * run's (`wakesEnded`) is done with then: kept, it would start an agent that ends at once again and again.
   */
  const firstSettled = (sessionId: string, item: Waiting, typed: Typed) => {
    // The daemon closed before its turn was seen: it stays as it is in the outbox, for the next daemon.
    if (closed) return;
    if (!typed.typed) {
      // Withdrawn as the agent was woken with it: nothing of it waits.
      if (!inLine(sessionId, item)) return;
      if (item.keptAs !== undefined) options.waiting?.untyped(item.keptAs);
      if (droppedLate(sessionId, item)) return;
      if (typed.reason === TYPING_FAILED_REASON) threw.add(sessionId);
      waitingBecause(sessionId, typed.reason);
      item.settled(false, `not typed, still waiting: ${typed.reason}`, true);
      return;
    }
    // Its session ended as it was typed, its prompt with it: typed again in its next session, as in `deliverAfterTurn`.
    const row = getRow(sessionId);
    if (!typed.sent && item.keptAs !== undefined && item.wakesEnded !== true && row !== undefined && row.ended_at !== null) {
      options.waiting?.untyped(item.keptAs);
      if (droppedLate(sessionId, item)) return;
      waitingBecause(sessionId, endedWhy(row));
      item.settled(false, 'its session ended before its turn started, still waiting', true);
      return;
    }
    if (!takeItem(sessionId, item)) return;
    if (item.keptAs !== undefined) options.waiting?.delivered(item.keptAs, typed.sent);
    item.settled(typed.sent, typed.why ?? 'no turn started on it');
    announce(sessionId);
  };

  /** Whether the live agent is being paused: its session is going, so nothing is typed at it. */
  const beingPaused = (row: Row) => row.ended_at === null && row.hibernated_at !== null;

  /** Where the agent `sessionId` (`row`) stands for a message to it (`planMessage`), with what stands in its way on this path. */
  const targetOf = (sessionId: string, row: Row, inWay: Pick<MessageTarget, 'blocked' | 'notUp' | 'busy'>): MessageTarget => {
    if (inWay.notUp !== undefined) wantedUp.add(sessionId);
    // Being started fresh, ended or not: neither woken in its old conversation nor typed at as it goes.
    if (options.startingFresh?.(sessionId) === true) return { name: row.name, ended: false, paused: false, blocked: 'it is being started fresh' };
    return { name: row.name, ended: row.ended_at !== null, paused: row.ended_at !== null && row.hibernated_at !== null, ...inWay };
  };

  /**
   * A scheduled run that starts its agent in a new conversation (`ClockData.startsFresh`): an ended or paused agent is
   * started again on `prompt`, and a live one at its prompt is ended first. Held, as a run is, while the user is typing
   * at its prompt, and started once they stop. Unlike a run, it is skipped, not queued, while the agent's session is
   * still coming up: ending a session that hasn't started its first prompt would drop that prompt. Started as far as
   * its caller knows: one refused later is told so.
   */
  const startFresh = (sessionId: string, prompt: string, label: string, notUp: boolean, notTyped?: (reason: string) => void): RunStart => {
    if (options.wakeFresh === undefined) return { started: false, reason: "it can't be started fresh here" };
    if (notUp) return { started: false, reason: 'it is still starting' };
    const row = getRow(sessionId);
    if (row !== undefined && row.ended_at === null && typedLately(sessionId)) {
      options.log(`a fresh run of ${sessionId} waits for the user to stop typing at its prompt`);
      heldRuns.set(sessionId, { prompt, fresh: label, ...(notTyped === undefined ? {} : { notTyped }) });
      return { started: true };
    }
    launchFresh(sessionId, prompt, label, notTyped);
    return { started: true };
  };

  /** Starts the agent in a new conversation for a scheduled run (`startFresh`), telling `notTyped` if it is refused. */
  const launchFresh = (sessionId: string, prompt: string, label: string, notTyped?: (reason: string) => void) => {
    if (options.wakeFresh === undefined) return;
    void options
      .wakeFresh(sessionId, prompt, 'for its scheduled run')
      .then((started) => {
        if (started.started || closed) return;
        notTyped?.(started.reason);
        keptIfTheUsers(sessionId, label, prompt, started);
      })
      .catch((error: unknown) => {
        if (closed) return;
        options.log(`a fresh scheduled run of ${sessionId} wasn't started: ${(error as Error).message}`);
        notTyped?.((error as Error).message);
      });
  };

  /**
   * A wake refused for a reason only the user can clear (a busy shell), on a path with no one to ask: the message is
   * kept as not delivered, with why, for them to see and resend once they have. Says what became of the wake.
   */
  const keptIfTheUsers = (sessionId: string, what: string, text: string, woken: RunStart): RunStart => {
    if (woken.started || woken.askUser !== true) return woken;
    options.undelivered(sessionId, what, text, woken.reason);
    return { started: false, reason: `${woken.reason}: kept as not delivered` };
  };

  /**
   * A scheduled run whose wake was turned away for a reason only the user can clear (a busy shell). With an outbox it is
   * kept there, to wake the agent, paused or ended, with it once it can be (`wakesEnded`): tried again later, why shown
   * on its tile, its run going on. Without one, or with the outbox full, it is kept as not delivered for the user
   * (`keptIfTheUsers`), and `notTyped` hears why. Says what became of the wake.
   */
  const keptRun = (sessionId: string, label: string, prompt: string, woken: RunStart, notTyped?: (reason: string) => void, key?: string): RunStart => {
    if (woken.started || woken.askUser !== true) return woken;
    if (options.waiting !== undefined) {
      try {
        // Its next try timed first: the update keeping it makes tries no wake of its own, which would say it is being
        // woken while the shell it was just refused for still runs.
        retryLater(sessionId);
        queueAfterTurn(sessionId, { text: prompt, what: label, wakes: true, wakesEnded: true, ...(key === undefined ? {} : { key }), typing: () => {}, settled: () => {} });
        options.log(`could not wake ${sessionId} for ${label.toLowerCase()} yet, kept: ${woken.reason}`);
        waitingBecause(sessionId, `it can't be woken: ${woken.reason}`);
        return { started: true, queued: true };
      } catch (error) {
        options.log(`could not keep ${label.toLowerCase()} for ${sessionId}: ${(error as Error).message}`);
      }
    }
    notTyped?.(woken.reason);
    return keptIfTheUsers(sessionId, label, prompt, woken);
  };

  /** Why what is kept for an ended agent that nothing wakes waits: for its next session, or for it to be woken from its pause. */
  const endedWhy = (row: Row): string => (row.hibernated_at === null ? MESSAGE_WAIT_NEXT_SESSION : 'it is paused');

  /** `item`, kept for the agent, goes for good, never typed nor handed back: what it was for has gone (`wakeHeld`). */
  const dropKept = (sessionId: string, item: Waiting, why: string): void => {
    if (!takeItem(sessionId, item)) return;
    options.log(`${(item.what ?? 'a message').toLowerCase()} kept for ${sessionId} was dropped, never typed: ${why}`);
    unkeep(item);
    item.settled(false, `dropped: ${why}`);
    announce(sessionId);
  };

  /** Drops a first prompt kept for the agent that is not to be typed any more (`firstPromptOver`). */
  const dropFirstOver = (sessionId: string): void => {
    for (const each of afterTurn.get(sessionId) ?? []) {
      if (each.what !== FIRST_PROMPT || options.firstPromptOver?.(sessionId, each.text) !== true) continue;
      dropKept(sessionId, each, JOB_GONE_REASON);
      options.firstPromptDropped?.(sessionId, each.text);
    }
  };

  /** `item`, typed before the daemon last stopped, is in the agent's transcript, taken up: delivered, never typed again. */
  const delivered = (sessionId: string, item: Waiting): void => {
    options.log(`a message typed at ${sessionId} before a restart is in its transcript, taken up: delivered, not typed again`);
    takeItem(sessionId, item);
    if (item.keptAs !== undefined) options.waiting?.delivered(item.keptAs);
    options.takenBefore?.(sessionId);
    item.settled(true);
    announce(sessionId);
    deliverAfterTurn(sessionId);
  };

  /**
   * Whether `item`, typed before the daemon last stopped, is done with: taken up, and so `delivered`, or not, and dropped as
   * it was withdrawn. If neither, it is to be typed.
   */
  const wentInBefore = (sessionId: string, item: Waiting): boolean => {
    if (item.typedBefore === undefined) return false;
    // One copy of two that differ in their images alone doesn't say which went in: both are typed again, unless named.
    const around = aroundImages(submitsOf(sessionId, item.text), IMAGE_PATH);
    const same = (afterTurn.get(sessionId) ?? []).filter((each) => each.typedBefore !== undefined && around !== undefined && aroundImages(submitsOf(sessionId, each.text), IMAGE_PATH) === around);
    if (same.length > 1) for (const each of same) each.alike = true;
    if (takenSince(sessionId, item.typedBefore, item)) {
      delivered(sessionId, item);
      return true;
    }
    if (item.keptAs !== undefined) options.waiting?.untyped(item.keptAs);
    delete item.typedBefore;
    if (!droppedLate(sessionId, item)) return false;
    deliverAfterTurn(sessionId);
    return true;
  };

  /**
   * Types the agent's oldest message waiting for its turn to end, if it is ready for it. With an outbox, one whose
   * session ended or that is being paused stays there, for its next session; without, it is handed back. One typed
   * before the daemon last stopped is first looked for in its transcript: taken up, it is delivered, never typed twice.
   */
  const deliverAfterTurn = (sessionId: string): void => {
    if (!typingAfterTurn.has(sessionId) && !wakingWith.has(sessionId)) dropFirstOver(sessionId);
    const items = afterTurn.get(sessionId);
    if (items === undefined) return noRetry(sessionId);
    if (typingAfterTurn.has(sessionId)) return;
    const row = getRow(sessionId);
    if (row === undefined) return noRetry(sessionId);
    const keeping = options.waiting !== undefined;
    // Being woken with one of them: the rest are typed after its first prompt, which tries them again as it settles.
    if (wakingWith.has(sessionId)) return retryLater(sessionId);
    if (row.ended_at !== null) {
      if (!keeping) return handBackAfterTurn(sessionId, 'its session ended before its turn did');
      // A run that would start it again goes if its clock has, and waits while its board is paused (`wakeHeld`).
      const holds = new Map<Waiting, string>();
      for (const each of items) {
        const held = each.wakesEnded === true ? options.wakeHeld?.(sessionId, each.key) : undefined;
        if (held === undefined) continue;
        if ('drop' in held) dropKept(sessionId, each, held.drop);
        else holds.set(each, held.hold);
      }
      const left = afterTurn.get(sessionId);
      if (left === undefined) return noRetry(sessionId);
      // A paused agent is woken by a message that wakes it (a send, a hand-off), as it would have been as it was sent; an
      // ended one only by a scheduled run whose wake was turned away (`wakesEnded`). Nothing else starts it again.
      const free = left.filter((each) => !holds.has(each));
      const wakes = free.find((each) => each.wakes === true && (row.hibernated_at !== null || each.wakesEnded === true));
      // What waited before it is typed before it, though it would wake nothing itself; a scheduled run goes as its clock's does.
      const first = wakes === undefined || wakes.wakesEnded === true ? wakes : free[0];
      // Typed as its first prompt before the daemon last stopped: woken with it again only if it never went in.
      if (first !== undefined && wentInBefore(sessionId, first)) return;
      // A wake turned away is tried again in its time (`retryLater`), not on each update of its tile, which turning it
      // away makes: else a busy shell would be looked at over and over.
      if (wakes !== undefined && first !== undefined) return retries.has(sessionId) ? undefined : wakeWith(sessionId, row, wakes, first);
      const held = left.find((each) => holds.has(each));
      if (held !== undefined) {
        waitingBecause(sessionId, `it can't be woken: ${holds.get(held)!}`);
        holding.add(sessionId);
        return retryLater(sessionId);
      }
      // Its next session tries them, as it comes up.
      waitingBecause(sessionId, endedWhy(row));
      return noRetry(sessionId);
    }
    if (beingPaused(row)) {
      if (!keeping) return handBackAfterTurn(sessionId, 'it was paused before its turn ended');
      waitingBecause(sessionId, 'it is being paused');
      return noRetry(sessionId);
    }
    // One that threw is tried again in its time: the change its failing makes would else try it at once, over and over.
    if (threw.has(sessionId) && retries.has(sessionId)) return;
    // A draft held past its time (`draftHeldFor`) holds a waiting message no longer: the board may have it wrong.
    const notNow = unsent.has(sessionId) ? UNSENT_REASON : whyNotReadyNow(sessionId, row, true, false);
    if (notNow !== undefined) {
      waitingBecause(sessionId, notNow);
      return retryLater(sessionId);
    }
    tryingNow(sessionId);
    // Kept in line while it is typed, so it is counted, a send meanwhile goes behind it, and a hand-back (its session
    // ending, the daemon closing) takes it too.
    const item = items[0]!;
    /** Takes `item` off the line once typed or given up on; false if a hand-back took it first, and settled it. */
    const take = () => takeItem(sessionId, item);
    if (wentInBefore(sessionId, item)) return;
    /**
     * Why not now, or nothing as its text goes in: marked typed in the outbox then, with where the agent's transcript
     * stands, so a restart before its turn is seen reads whether it was taken up before it types it again.
     */
    const ready = () => {
      if (!inLine(sessionId, item) || withdrawnLate.has(item)) return WITHDRAWN_REASON;
      const reason = stillReady(sessionId, true, false);
      if (reason !== undefined) return reason;
      goneIn.add(item);
      if (item.keptAs !== undefined) options.waiting?.typed(item.keptAs, options.transcriptMark?.(sessionId));
      return undefined;
    };
    typingAfterTurn.set(sessionId, item);
    item.typing();
    void typeInput(sessionId, inputFor(sessionId, answerInput(item.text)), item.what ?? 'A message', ready)
      .then(
        (typed) => {
          if (!typed.typed) {
            // It went to work or asked before it was typed: still in its place in line, for its next turn's end. One
            // whose session ended meanwhile is handed back as it ends, or was already.
            if (afterTurn.get(sessionId)?.includes(item) === true) {
              // Its session ended meanwhile: it waits for the next, unless a try below wakes it for it.
              const now = getRow(sessionId);
              waitingBecause(sessionId, now !== undefined && now.ended_at !== null ? endedWhy(now) : typed.reason);
              item.settled(false, `not typed, still waiting: ${typed.reason}`, true);
              // Its turn's end may come with no hook to say so: tried again, as any other wait is.
              retryLater(sessionId);
            }
            return;
          }
          // The daemon closed before its turn was seen: it stays typed in the outbox, for the next daemon to read for in
          // its transcript. Nothing here writes to the closed database.
          if (closed && keeping) return;
          // Its session ended as it was typed, its prompt with it: typed again in its next session, first in line.
          if (!typed.sent && keeping && item.keptAs !== undefined && getRow(sessionId)?.ended_at !== null) {
            options.waiting?.untyped(item.keptAs);
            return void droppedLate(sessionId, item);
          }
          retryWaits.delete(sessionId);
          if (!take()) return;
          // Its turn started on it, or it was left at the prompt unsent, the user's to send or clear: done with either way.
          if (item.keptAs !== undefined) options.waiting?.delivered(item.keptAs, typed.sent);
          item.settled(typed.sent, typed.why ?? 'no turn started on it');
        },
        (error: Error) => {
          options.log(`could not type a waiting message at ${sessionId}: ${error.message}`);
          // Kept, it stays in its place in line and is tried again, as any other wait is: no turn started on it.
          if (keeping && getRow(sessionId) !== undefined && afterTurn.get(sessionId)?.includes(item) === true) {
            if (item.keptAs !== undefined) options.waiting?.untyped(item.keptAs);
            if (droppedLate(sessionId, item)) return;
            threw.add(sessionId);
            waitingBecause(sessionId, TYPING_FAILED_REASON);
            item.settled(false, 'not typed, still waiting: it could not be typed', true);
            retryLater(sessionId);
            return;
          }
          if (!take()) return;
          unkeep(item);
          // The error itself is for the log: the user is told plainly.
          if (item.about === undefined) options.undelivered(sessionId, 'A message', item.text, TYPING_FAILED_REASON, item.from);
          item.settled(false, TYPING_FAILED_REASON);
        },
      )
      .catch((error: Error) => options.log(`could not keep a message for ${sessionId}, never delivered: ${error.message}`))
      .finally(() => {
        goneIn.delete(item);
        typingAfterTurn.delete(sessionId);
        // Its daemon closed meanwhile: nothing is told.
        try {
          announce(sessionId);
        } catch (error) {
          options.log(`could not tell clients of ${sessionId}'s waiting messages: ${(error as Error).message}`);
        }
      });
  };

  /**
   * Hands back everything still queued for agents not up yet and not being typed (`undelivered`), as the daemon
   * closes: kept, it is shown once the daemon is back, where the queue itself would go with the daemon's memory. Call
   * before the database closes. One that can't be kept is logged, never holding up the rest. What waits for a turn to
   * end stays in its store (`waiting`), for the next daemon to type; without a store, it is handed back too. So is a
   * message held in a turn and not taken up (`held`): its harness's queue goes with the daemon. A scheduled
   * run held as the user typed is given up on, its clock told.
   */
  const handBackQueued = () => {
    for (const sessionId of [...heldRuns.keys()]) giveUpRun(sessionId, 'the daemon shut down first');
    if (options.waiting === undefined) for (const sessionId of [...afterTurn.keys()]) handBackAfterTurn(sessionId, CLOSED_IN_TURN_REASON);
    for (const sessionId of [...held.keys()]) handBackInTurn(sessionId, CLOSED_IN_TURN_REASON);
    const items = [...queuedItems];
    queuedItems.clear();
    for (const { sessionId, what, text, trail, from, keptAs } of items) {
      // Kept in the outbox: the next daemon types it.
      if (keptAs !== undefined) {
        trail?.('kept in the outbox for when the board is back');
        continue;
      }
      trail?.(`handed back: ${CLOSED_REASON}`);
      try {
        options.undelivered(sessionId, what, text, CLOSED_REASON, from);
      } catch (error) {
        options.log(`could not keep ${what} for ${sessionId}, never delivered: ${(error as Error).message}`);
      }
    }
  };

  return {
    /**
     * Whether anything is being typed or sent at the agent's prompt now, its turn not yet started: a pause would lose
     * it.
     */
    busy: (sessionId: string) => answering.has(sessionId) || sending.has(sessionId),

    /**
     * Runs `step`, which types at the agent, now, holding back whatever else would be typed at it until it is done.
     * While something is being typed or sent there already it runs nothing, and returns undefined: `step` is the user's,
     * who is told at once rather than kept waiting. Until the agent's session is up the queue only waits, with nothing
     * typed: `step` then runs ahead of it, and must type before it awaits anything.
     */
    ifFree<T>(sessionId: string, step: () => Promise<T>): Promise<T> | undefined {
      if (sending.has(sessionId)) return undefined;
      if (notUp.has(sessionId)) return step();
      return answering.has(sessionId) ? undefined : inTurn(sessionId, step);
    },

    /** Whether the agent has a hand-off still landing. */
    isHandingOff: (sessionId: string) => handingOff.has(sessionId),

    /** Forgets the deleted agent's hand-offs still landing, and its unsent or queued message. */
    forget(sessionId: string) {
      forgetKeys(sessionId);
      giveUpRun(sessionId, 'the agent has been deleted');
      // Its Enter loop stops now, not after its wait: what is queued behind it, a relaunch's first prompt too, goes on.
      submitting.get(sessionId)?.();
      for (const item of afterTurn.get(sessionId) ?? []) {
        unkeep(item);
        item.settled(false, 'its agent was deleted');
      }
      afterTurn.delete(sessionId);
      noRetry(sessionId);
      handingOff.delete(sessionId);
      unsent.delete(sessionId);
      sending.delete(sessionId);
      queued.delete(sessionId);
      held.delete(sessionId);
      interruptedWith.delete(sessionId);
    },

    userTyping,

    /** What was typed at the agent's prompt and never sent, if anything: `Hand-off from impl`. */
    unsent: (sessionId: string): string | undefined => unsent.get(sessionId)?.what,

    /**
     * The agent's own turn started or ran (a hook of it: `UserPromptSubmit`, a tool call, `Stop`…): whatever was typed
     * at its prompt has been taken. A hook that only ends a turn (`endsTurn`: Codex's `Interrupt`, or a `Stop` of the
     * turn the user interrupted, already in flight) is no news of a message queued in that turn.
     */
    turnSeen(sessionId: string, endsTurn = false) {
      submitting.get(sessionId)?.();
      if (endsTurn && interruptedWith.has(sessionId)) return;
      if (sending.has(sessionId)) return;
      // One a prompt of Codex's held up may have been dropped: a turn is no word of it (`promptSubmitted`).
      if (unsent.get(sessionId)?.heldUp === undefined) setUnsent(sessionId, undefined);
    },

    /**
     * The agent's harness submitted `prompt` (its `UserPromptSubmit`): what was queued mid-turn has been taken up if the
     * prompt is it, or, of several queued in one turn (which may go up as one), ends with the last. Another while the
     * agent works is the turn under way's own, its hook late, as a just-started agent's is; one at its prompt is a
     * turn of its own, the user's, so what was queued is gone or in it. Each message held in the turn (`held`) is let
     * go once a prompt holds it, one at a time as a harness may take them.
     */
    promptSubmitted(sessionId: string, prompt: unknown) {
      const heldUp = unsent.get(sessionId)?.heldUp;
      // The user sent it in the terminal, with words of theirs.
      if (heldUp !== undefined && typeof prompt === 'string') {
        const submits = withoutTabs(promptLine(submittedText(heldUp)));
        // A word or two (`ok`) may be in any prompt of theirs.
        if (submits.length > SHORT_MESSAGE ? promptHolds(prompt, submits) : withoutTabs(promptLine(prompt)) === submits) setUnsent(sessionId, undefined);
      }
      const holding = held.get(sessionId);
      if (holding !== undefined) keepHeld(sessionId, typeof prompt === 'string' ? holding.filter((one) => !promptHolds(prompt, one.submits)) : []);
      const kept = queued.get(sessionId);
      if (kept === undefined) return;
      const submitted = typeof prompt === 'string' ? withoutTabs(promptLine(prompt)) : undefined;
      const text = withoutTabs(kept.text);
      const taken = submitted === undefined || submitted === text || (kept.count > 1 && submitted.endsWith(` ${text}`));
      if (taken || options.promptNow(sessionId) !== 'working') queued.delete(sessionId);
    },

    /**
     * The agent's own turn ended. With `pressable`, as after its `Stop` or a failed turn, what was queued in it should
     * start a turn of its own now: it gets as long as Enter does to, then Enter is pressed as for anything else typed,
     * and it is kept as unsent if no turn starts at a prompt holding only it. Without, it is kept as unsent at once,
     * with no Enter (`cutShort`): an interrupted turn (the user cut it short, and Send or Clear is theirs), or a rate
     * limited one, whose harness may show a menu of what to do about it, where Enter would pick one. The messages held
     * in the turn stay held until a prompt shows them taken up (`heldAtTurnEnd`), or Enter leaves them unsent.
     */
    turnEnded(sessionId: string, pressable: boolean, why = 'interrupted') {
      heldAtTurnEnd(sessionId);
      const kept = queued.get(sessionId);
      if (kept === undefined) return;
      if (!pressable) return cutShort(sessionId, why);
      const heldThen = held.get(sessionId) ?? [];
      inTurn(sessionId, async () => {
        // Taken up already (`promptSubmitted`).
        if (queued.get(sessionId) !== kept) return;
        queued.delete(sessionId);
        if (await enterSubmits(sessionId, confirmMs, false)) return;
        options.log(`no turn started at ${sessionId} on ${kept.what} queued in the turn that ended`);
        await pressEnter(sessionId, (now) => {
          // Moved on or at work without a hook: it was taken up. The user typing there: whatever is there is theirs.
          if (now !== 'at-prompt' && now !== 'asking') return true;
          options.log(`${kept.what} queued at ${sessionId} was typed at its prompt but not sent: ${whyGaveUp(now)}`);
          setUnsent(sessionId, kept, whyGaveUp(now));
          // Unsent at its prompt: the user's to send or clear now.
          keepHeld(sessionId, (held.get(sessionId) ?? []).filter((one) => !heldThen.includes(one)));
          return false;
        });
      }).catch((error: unknown) => options.log(`pressing Enter on ${kept.what} queued at ${sessionId} failed: ${(error as Error).message}`));
    },

    /**
     * Types `command`, one the harness runs itself at its prompt with no turn (`/effort high`), and presses Enter once it
     * has landed, after whatever is being typed at the agent already: only at a prompt between turns holding nothing,
     * neither a message never sent nor the user's own typing, with nothing up that Enter would answer. As it starts no
     * turn, none is waited for. Resolves undefined once typed, else why not now, for the caller to try again later.
     */
    typeCommand(sessionId: string, command: string): Promise<string | undefined> {
      const notNow = (): string | undefined => {
        const row = getRow(sessionId);
        if (row === undefined || row.ended_at !== null) return 'its session has ended';
        if (unsent.has(sessionId)) return UNSENT_REASON;
        if (queued.has(sessionId) || afterTurn.has(sessionId)) return 'a message waits to be taken up first';
        const now = options.promptNow(sessionId);
        if (now === 'typing') return 'you are typing at its prompt';
        if (now !== 'at-prompt') return 'it is not at its prompt';
        return whyNotReadyNow(sessionId, row, true);
      };
      return inTurn(sessionId, async () => {
        const before = notNow();
        if (before !== undefined) return before;
        await typeAndSettle(sessionId, command);
        // The user started typing meanwhile, or something came up: what is at the prompt is theirs now, to send or clear,
        // and nothing more is typed onto it until they do.
        const after = notNow();
        if (after !== undefined) {
          options.log(`${command} was typed at ${sessionId}'s prompt but not sent: ${after}`);
          if (getRow(sessionId)?.ended_at === null) setUnsent(sessionId, { what: `Reasoning (${command})`, lines: 1 }, whyGaveUp(options.promptNow(sessionId)));
          return after;
        }
        options.write(sessionId, '\r');
        options.log(`typed ${command} at ${sessionId}'s prompt`);
        return undefined;
      });
    },

    /** The agent's terminal printed something. */
    outputSeen(sessionId: string) {
      settling.get(sessionId)?.();
    },

    /**
     * The user typed `data` at the agent's terminal: Enter, Ctrl-C or Ctrl-U there sends or clears its unsent message;
     * `pressing` hears of one sent.
     * Escape or Ctrl-C mid-turn interrupts the turn a message was queued in, as `agent.interrupt` does; Enter or
     * Ctrl-U there is the user's own say over what is at the prompt. Any key starts their idle wait again
     * (`userIdleMs`), a terminal's own reports (focus, the mouse) none.
     */
    typed(sessionId: string, data: string) {
      if (pressesKeys(data)) {
        const asked = answeringOnScreen.get(sessionId);
        if (asked !== undefined) asked.taken = true;
        lastKey.get(sessionId)?.cancel();
        const enter = endsInEnter(data);
        if (enter) giveUpRun(sessionId, 'the user sent a message of their own there first');
        // Idle again: a run held for it is typed, and what else waits for it to be (a message, a crew's flag) on the
        // agent's change (`deliverAfterTurn`, and whoever tells it). A draft left there holds that until its time is up
        // (`draftHeldFor`), when the agent's change comes again.
        const idle = () => {
          lastKey.delete(sessionId);
          releaseRun(sessionId);
          const row = getRow(sessionId);
          if (row === undefined || row.ended_at !== null) return;
          try {
            announce(sessionId);
          } catch (error) {
            options.log(`could not tell clients ${sessionId}'s user is idle: ${(error as Error).message}`);
          }
          const left = options.draftHeldFor?.(sessionId) ?? 0;
          if (left > 0) lastKey.set(sessionId, { at: undefined, cancel: setTimer(idle, left) });
        };
        lastKey.set(sessionId, { at: enter ? undefined : clock.now(), cancel: setTimer(idle, userIdleMs) });
      }
      const kept = unsent.get(sessionId);
      const look = pressesKeys(data) ? options.codexScreen?.(sessionId) : undefined;
      /** The unsent message goes from the prompt, sent by these keys or cleared. */
      const leaves = () => {
        if (kept?.text !== undefined && endsInEnter(data) && !data.includes('\x03') && !data.includes('\x15')) options.pressing?.(sessionId, kept.text);
        setUnsent(sessionId, undefined);
      };
      if (kept !== undefined && kept.heldUp === undefined && !sending.has(sessionId) && !draftAfterInput(true, data)) leaves();
      // Read as the key goes in, the screen says what took it: a prompt of Codex's, or its composer.
      const looked = look && options.lookedAtKeys?.(sessionId);
      const inTurn = queued.get(sessionId);
      const cuts = data === '\x1b' || data.includes('\x03');
      const ownSay = !cuts && !draftAfterInput(true, data);
      /** The turn's queued message, after keys that went to the agent's own prompt: cut short with it, or let go. */
      const atPrompt = () => {
        if (inTurn === undefined || queued.get(sessionId) !== inTurn) return;
        if (cuts) cutShort(sessionId, 'interrupted');
        else if (ownSay) queued.delete(sessionId);
      };
      // At Codex, the screen says first whether a prompt took them.
      if (look === undefined) return atPrompt();
      void look
        .then((lines) => {
          const asks = codexAsksAnything(lines ?? []);
          const endedTurn = asks && codexNoEndsTurn(lines ?? [], data);
          looked?.(asks, endedTurn);
          if (!asks) atPrompt();
          else if (endedTurn && inTurn !== undefined && queued.get(sessionId) === inTurn) cutShort(sessionId, 'interrupted');
          if (asks) return;
          // Sent or cleared there. One sent with words of theirs, its prompt tells (`promptSubmitted`).
          const ends = kept?.heldUp !== undefined && !draftAfterInput(true, data) && codexHolds(lines ?? [], submittedText(kept.heldUp)) === true;
          if (ends && unsent.get(sessionId) === kept) leaves();
        }, (error: unknown) => {
          looked?.(false);
          atPrompt();
          throw error;
        })
        .catch((error: unknown) => options.log(`could not read ${sessionId}'s screen: ${(error as Error).message}`));
    },

    /**
     * The agent's session ended (`byShutdown`, as the daemon shuts down): its prompt, and what was typed at it, went
     * with it. A message held in its turn, in its harness's own queue and not taken up, is handed back
     * (`handBackInTurn`).
     */
    ended(sessionId: string, byShutdown = false) {
      submitting.get(sessionId)?.();
      forgetKeys(sessionId);
      giveUpRun(sessionId, 'its session has ended');
      // What waits for its turn stays in the outbox, to be typed once the agent is back: the daemon going away tells
      // each it is kept, as that daemon hears no more of it; a session ending alone tells nothing, as it is still on its
      // way. One whose text went in stays there as typed, read for in its transcript before it is typed again.
      if (options.waiting !== undefined) {
        if (byShutdown) for (const item of afterTurn.get(sessionId) ?? []) item.settled(false, `kept: ${CLOSED_IN_TURN_REASON}`, true);
      } else {
        handBackAfterTurn(sessionId, byShutdown ? CLOSED_IN_TURN_REASON : 'its session ended before its turn did');
      }
      queued.delete(sessionId);
      handBackInTurn(sessionId, byShutdown ? CLOSED_IN_TURN_REASON : 'its session ended before its turn took it up');
      interruptedWith.delete(sessionId);
      setUnsent(sessionId, undefined);
    },

    /**
     * Sends the agent's unsent message, as the user asked: presses Enter on it as a delivery does, after whatever is
     * being typed at it, and resolves once its turn starts or no Enter starts one. It stays unsent until then, so
     * nothing is typed onto it meanwhile. If no Enter starts a turn, the user's Send takes the prompt as holding nothing
     * to send (an Enter on text submits it, and the harness has long taken it in; they see the prompt): it is no longer
     * unsent. Refuses unless the agent sits at its prompt with nothing the user typed there. Asked by an orchestrator
     * (`byUser` false), which sees no prompt, it stays unsent then: an Enter can be lost, as it was on the message.
     * Resolves with how it went.
     */
    async send(sessionId: string, byUser = true): Promise<UnsentSent> {
      const refused = whyNotNow(sessionId, false, byUser);
      if (refused !== undefined) throw invalidParams(refused);
      sending.add(sessionId);
      return inTurn(sessionId, async () => {
        try {
          const kept = unsent.get(sessionId);
          if (kept?.heldUp !== undefined) {
            const why = await findHeldUp(sessionId, kept.heldUp);
            if (why !== undefined) return { started: false, why };
            if (unsent.get(sessionId) !== kept) return { started: false, why: 'you sent or cleared it meanwhile' };
          }
          let why: string | undefined;
          // Gone unless the user typed at it meanwhile (their words are theirs to send), or it moved on unpressed.
          const gone = await pressEnter(sessionId, (now, pressed) => {
            // At the composer now, or run into the user's words there: an ordinary one, never typed again.
            if (now !== 'asking' || pressed) delete kept?.heldUp;
            why = now === 'typing' && !byUser ? 'the user typed at its prompt meanwhile' : whyGaveUp(now);
            if (now !== 'at-prompt' || !byUser) return false;
            options.log(`no turn started at ${sessionId}'s prompt on Send: it holds nothing to send`);
            return true;
          }, { pressing: () => kept?.text !== undefined && options.pressing?.(sessionId, kept.text) });
          // Settled in its own step, so what waits behind it in the queue finds the prompt as it is now.
          if (gone) setUnsent(sessionId, undefined);
          return why === undefined ? { started: true } : { started: false, why };
        } finally {
          sending.delete(sessionId);
        }
      });
    },

    /**
     * Clears the agent's unsent message, as the user asked: clears its lines at the prompt (`clearKeys`), with anything
     * the user typed there, and resolves with the keys written. Refuses as `send` does, but for the user typing there;
     * asked by an orchestrator (`byUser` false), that too, as their words would go with it.
     */
    clear(sessionId: string, byUser = true): string {
      const refused = whyNotNow(sessionId, true, byUser);
      if (refused !== undefined) throw invalidParams(refused);
      const keys = clearKeys(unsent.get(sessionId)!.lines);
      options.write(sessionId, keys);
      setUnsent(sessionId, undefined);
      return keys;
    },

    /**
     * Resumes the rate-limited agent's turn on usage credits, as the user asked: the step its harness offers for it,
     * never typed on its own. Claude Code shows the menu it opens on a rate limit, or its prompt holding `continue`,
     * which it submits by itself at the reset. The menu is closed with Escape, as its own cancel (again while it stays
     * up), which picks no row and leaves Claude's own continue at the reset armed; then `continue` is typed at the
     * empty prompt unless it holds it already, and Enter is pressed, again while no turn starts. `screen` reads the
     * agent's screen. Whether it may is checked again once its turn in the typing queue comes, so a second ask behind
     * the first is refused, and before each Escape after the first, so a turn the user started meanwhile is never
     * interrupted. Resolves once its turn starts; refuses with `invalidParams`, saying why, when the agent is
     * not rate-limited, has a message never sent, the user typing at its prompt or other text there, or shows neither
     * screen, and when no turn starts.
     */
    async continueOnCredits(sessionId: string, screen: () => Promise<string[] | null>) {
      const whyNot = (): string | undefined => {
        const { name, endedAt, state } = requireAgent(sessionId);
        if (endedAt !== null) return `${name} has ended`;
        if (state !== 'rate-limited') return `${name} is not rate-limited: only a turn its usage limit stopped continues on credits`;
        if (unsent.has(sessionId)) return `${name} has a message typed at its prompt that was never sent: answer it in its terminal`;
        if (options.promptNow(sessionId) === 'typing') return `you are typing in ${name}'s terminal`;
        return undefined;
      };
      const before = whyNot();
      if (before !== undefined) throw invalidParams(before);
      const { name } = requireAgent(sessionId);
      const refused = await inTurn(sessionId, async (): Promise<string | undefined> => {
        const now = whyNot();
        if (now !== undefined) return now;
        let shows = readRateLimitScreen((await screen()) ?? []);
        for (let close = 0; shows.kind === 'menu' && close < MENU_CLOSES; close += 1) {
          if (close > 0) {
            await pause(confirmMs);
            // A turn the user started meanwhile is theirs: Escape would interrupt it.
            const meanwhile = whyNot();
            if (meanwhile !== undefined) return meanwhile;
            shows = readRateLimitScreen((await screen()) ?? []);
            if (shows.kind !== 'menu') break;
          }
          await typeAndSettle(sessionId, ESCAPE);
          shows = readRateLimitScreen((await screen()) ?? []);
        }
        if (shows.kind === 'menu') return `${name}'s rate-limit menu did not close: answer it in its terminal`;
        if (shows.kind === 'unknown') return `${name} shows neither its rate-limit menu nor its prompt (${shows.line}): answer it in its terminal`;
        if (shows.holds !== '' && shows.holds !== CONTINUE) return `${name}'s prompt holds other text (${shows.holds}): answer it in its terminal`;
        options.log(`continuing ${sessionId} on credits`);
        if (shows.holds === '') await typeAndSettle(sessionId, CONTINUE);
        for (let attempt = 0; attempt <= SUBMIT_RETRIES; attempt += 1) {
          if (await enterSubmits(sessionId, confirmMs * 2 ** attempt)) return undefined;
          if (requireAgent(sessionId).state !== 'rate-limited') return undefined;
        }
        return `no turn started at ${name}'s prompt on ${CONTINUE}: see its terminal`;
      });
      if (refused !== undefined) throw invalidParams(refused);
    },

    /**
     * Answers a prompt the agent's harness draws once `ask` has it draw it, as the user asked: types the key `keyShown`
     * reads off its screen, which is null until the prompt is up, so never blind. Nothing else is typed at the agent
     * meanwhile. Resolves `gone`, nothing typed, where `ask` returns false or `stillAsked` does before the key is
     * typed; `taken`, nothing typed, where the user pressed a key in the terminal lately (`typedLately`) or since, which
     * may have answered the prompt the screen still shows; `unseen`, nothing typed, where the prompt wasn't up within
     * `PROMPT_SHOWN_MS`.
     */
    async answerOnScreen(sessionId: string, ask: () => boolean, keyShown: () => Promise<string | null>, stillAsked: () => boolean): Promise<'typed' | 'gone' | 'taken' | 'unseen'> {
      const user = { taken: false };
      answeringOnScreen.set(sessionId, user);
      try {
        return await inTurn(sessionId, async () => {
          if (closed || !ask()) return 'gone';
          for (let waited = 0; waited < PROMPT_SHOWN_MS; waited += PROMPT_READ_MS) {
            const key = await keyShown();
            if (closed || !stillAsked()) return 'gone';
            if (user.taken || typedLately(sessionId)) return 'taken';
            if (key !== null) {
              options.write(sessionId, key);
              return 'typed';
            }
            await pause(PROMPT_READ_MS);
          }
          return 'unseen';
        });
      } finally {
        if (answeringOnScreen.get(sessionId) === user) answeringOnScreen.delete(sessionId);
      }
    },

    /**
     * Types `prompt` at the just-launched agent's prompt as its first message, once `ready` resolves true (its session
     * is up), ahead of anything else typed at it: so it never sits in the harness's argv, where any `pkill -f` naming a
     * word of it would end the agent. Until `ready` settles, nothing else is typed at the agent, and what is sent to
     * it waits behind it (`queueUntilUp`). Never typed blind: nothing is typed if `ready` resolves false (its session
     * ended first). Kept as its unsent message if no turn starts on it. With no `prompt` (an agent started with no task,
     * or relaunched with no new one), only what was sent to it meanwhile waits for `ready`: a message typed into a
     * harness still loading would sit at its prompt, unsent. A new session's prompt holds nothing, so what the last one
     * left there is forgotten; a first prompt refused once its session is up is handed back (`undelivered`). `starts` is
     * false for a message that wakes the agent, which is no queue's job, whatever its words.
     */
    firstPrompt(sessionId: string, prompt: string | undefined, ready: Promise<boolean>, starts = true) {
      setUnsent(sessionId, undefined);
      const trail = wakeTrails.get(sessionId);
      wakeTrails.delete(sessionId);
      const from = wakeSenders.get(sessionId);
      wakeSenders.delete(sessionId);
      // Woken with a message kept in the outbox: this first prompt is it, marked typed as it goes in.
      const kept = wakingWith.get(sessionId);
      const keptNow = kept !== undefined && kept.text === prompt ? kept : undefined;
      const settled = ready.then(
        (up) => up,
        () => false,
      );
      const entry = { settled, reason: prompt === undefined ? NOT_UP_REASON : NOT_UP_FIRST_REASON };
      notUp.set(sessionId, entry);
      void settled.then(() => {
        if (notUp.get(sessionId) !== entry) return;
        notUp.delete(sessionId);
        wantedUp.delete(sessionId);
      });
      const ended = () => (getRow(sessionId)?.ended_at === null ? undefined : 'its session has ended');
      inTurn(sessionId, async () => {
        const up = await settled;
        // Up, whoever started it: what waits for it is tried soon, not after the long wait of the wakes refused before.
        if (up) noRetry(sessionId);
        if (up && afterTurn.has(sessionId)) retryLater(sessionId);
        if (!up || prompt === undefined) {
          if (!up) trail?.('not typed: its session ended before it was up');
          // Still in the outbox, for its next wake or session.
          const row = getRow(sessionId);
          if (keptNow !== undefined) waitingBecause(sessionId, row !== undefined && row.ended_at !== null ? endedWhy(row) : 'its session ended before it was up');
          return;
        }
        typingFirst.add(sessionId);
        try {
          const isStart = keptNow === undefined ? starts : keptNow.what === FIRST_PROMPT;
          const stillUp = () => {
            const over = isStart && options.jobGone?.(sessionId, prompt) === true ? JOB_GONE_REASON : undefined;
            const reason = ended() ?? over ?? (keptNow !== undefined && (!inLine(sessionId, keptNow) || withdrawnLate.has(keptNow)) ? WITHDRAWN_REASON : undefined);
            if (reason === undefined) {
              if (keptNow !== undefined) goneIn.add(keptNow);
              trail?.('typing at its prompt, its session up');
              if (keptNow?.keptAs !== undefined) options.waiting?.typed(keptNow.keptAs, options.transcriptMark?.(sessionId));
              keptNow?.typing();
            }
            return reason;
          };
          // Its typing throwing (its terminal refusing the write) is a first prompt not typed: kept, or handed back, as below.
          const typed = await typeFirst(sessionId, inputFor(sessionId, answerInput(prompt, true)), stillUp, isStart).catch(
            (error: unknown) => {
              options.log(`typing ${sessionId}'s first prompt failed: ${(error as Error).message}`);
              return { typed: false as const, reason: TYPING_FAILED_REASON };
            },
          );
          trailTyped(trail, typed);
          if (keptNow !== undefined) return firstSettled(sessionId, keptNow, typed);
          if (typed.typed) return;
          // Never in: kept in the outbox, typed once the agent is ready for it, rather than handed back.
          if (options.waiting !== undefined && getRow(sessionId) !== undefined) {
            queueAfterTurn(sessionId, { text: prompt, what: isStart ? FIRST_PROMPT : 'A message', from, typing: () => {}, settled: () => {} });
            deliverAfterTurn(sessionId);
          } else options.undelivered(sessionId, FIRST_PROMPT, prompt, typed.reason, from);
        } finally {
          typingFirst.delete(sessionId);
        }
      })
        .catch((error: unknown) => options.log(`typing ${sessionId}'s first prompt failed: ${(error as Error).message}`))
        .finally(() => {
          if (keptNow !== undefined) goneIn.delete(keptNow);
          if (keptNow === undefined || wakingWith.get(sessionId) !== keptNow) return;
          wakingWith.delete(sessionId);
          // What waits behind it: tried as the agent's next change comes, or soon after.
          if (!closed) retryLater(sessionId);
        });
    },

    /** Resolves once the agent's session is up (true) or ended before it was (false); at once, true, if it is up now. */
    untilUp(sessionId: string): Promise<boolean> {
      const waits = notUp.get(sessionId);
      if (waits === undefined) return Promise.resolve(true);
      wantedUp.add(sessionId);
      return waits.settled;
    },

    /** Whether anything waits for the agent's session to be up, to be typed at it: queued, kept in the outbox, or to be tried again. */
    awaitsUp: (sessionId: string): boolean => wantedUp.has(sessionId) || (waitingUp.get(sessionId) ?? 0) > 0 || afterTurn.has(sessionId),

    /** Why nothing is typed at the agent yet, its session not up (`NOT_UP_REASON`), or undefined once it is. */
    whyNotUp: (sessionId: string): string | undefined => notUp.get(sessionId)?.reason,

    /** Whether the agent's first prompt is being typed now (`typingFirst`). */
    isTypingFirst: (sessionId: string) => typingFirst.has(sessionId),

    /** Hands back everything still queued as the daemon closes (`handBackQueued`); `close` does it first. */
    handBackQueued,

    /**
     * As the daemon closes, before its database does: hands back what is queued (`handBackQueued`), then cancels every
     * timer a delivery waits on (Enter's wait for a turn to start, typed text settling, a pause), and sets none after,
     * so nothing pending presses Enter or reads an agent's prompt from the closed database.
     */
    close() {
      handBackQueued();
      closed = true;
      for (const cancel of [...timers]) cancel();
      timers.clear();
    },

    /** How many messages sent to the agent before its session was up still wait to be typed (`queueUntilUp`). */
    queuedUntilUp: (sessionId: string): number => waitingUp.get(sessionId) ?? 0,

    /**
     * How many messages sent to the agent mid-turn still wait for a turn of its to end (`queueAfterTurn`), the one being
     * typed now included.
     */
    waitingAfterTurn: (sessionId: string): number => afterTurn.get(sessionId)?.length ?? 0,

    /** When the agent's oldest message still waiting was kept, in ms; none if none waits. */
    waitingSince: (sessionId: string): number | undefined => {
      const items = afterTurn.get(sessionId);
      return items === undefined ? undefined : Math.min(...items.map(({ since }) => since));
    },

    /** Why the agent's messages waiting were not typed when last tried (`it is paused`), if they were tried. */
    waitingWhy: (sessionId: string): string | undefined => (afterTurn.has(sessionId) ? waitWhy.get(sessionId) : undefined),

    /**
     * Keeps `item` for the live agent mid-turn, to be typed once a turn of its has ended and it is ready for its next
     * message (`deliverAfterTurn`), after those kept before it: never typed into a turn, a question or a dialog. Kept
     * in memory: as the daemon closes, it is handed back as not delivered (`handBackQueued`).
     */
    queueAfterTurn,

    /**
     * Drops the board notices waiting for the agent that are `about` another (`AfterTurn.about`), but one being typed
     * now or that the agent is being woken with: a newer one, or the agent's own new message to it, says what they said.
     * Resolves with how many messages the notices that went said were not delivered (`lost`).
     */
    dropNotices(sessionId: string, about: string): number {
      const items = afterTurn.get(sessionId);
      if (items === undefined) return 0;
      const typingNow = typingAfterTurn.get(sessionId);
      const dropped = items.filter((item) => item.about === about && item !== typingNow && item !== wakingWith.get(sessionId));
      if (dropped.length === 0) return 0;
      let lost = 0;
      for (const item of dropped) {
        unkeep(item);
        item.settled(false, 'dropped: a newer message to the same agent says what it said');
        lost += item.lost ?? 1;
      }
      const kept = items.filter((item) => !dropped.includes(item));
      if (kept.length === 0) afterTurn.delete(sessionId);
      else afterTurn.set(sessionId, kept);
      announce(sessionId);
      return lost;
    },

    /**
     * Types the oldest message waiting for the agent's turn to end, if it is ready for its next message now (`tell`'s
     * test, even asking): each starts a turn of its own, so the next waits for that one to end, and the caller calls
     * again on the agent's next change. Hands them all back if it ended or is being paused; one typed whose Enter
     * started no turn is its unsent message, which the user is told of, as for any other.
     */
    deliverAfterTurn,

    /**
     * Tries what waits for the agent now, not when its next try is due: for a new message from the user, who may have
     * cleared what turned the last one away (a busy shell).
     */
    deliverNow(sessionId: string) {
      tryingNow(sessionId);
      deliverAfterTurn(sessionId);
    },

    /**
     * Takes back the message kept for the agent under `key`, if its text has not gone in yet: it is never typed, and its
     * row leaves the outbox. An agent being woken with it comes up all the same, with nothing typed at it. One whose text
     * has gone in runs if it is taken up, and is never typed again if not, by a later daemon either. Whether it was taken back now.
     */
    withdraw(sessionId: string, key: string): boolean {
      const item = afterTurn.get(sessionId)?.find((each) => each.key === key);
      if (item === undefined) return false;
      if (goneIn.has(item)) {
        withdrawnLate.add(item);
        if (item.keptAs !== undefined) options.waiting?.withdrawn(item.keptAs);
        return false;
      }
      return !wentInBefore(sessionId, item) && takeBack(sessionId, item);
    },

    /**
     * What held a kept run may be over (its board resumed): each agent one was held for is tried again now, not after
     * the wait its retries have grown to while it was held.
     */
    retryHeld: () => {
      for (const sessionId of [...holding]) {
        noRetry(sessionId);
        deliverAfterTurn(sessionId);
      }
    },

    /**
     * Sends `text` as the agent's next message. A paused agent is woken with it as its first message (held until its
     * harness starts, never typed into a terminal still starting), carrying on its conversation. One whose session isn't
     * up yet gets it once it is, after its first prompt (`queueUntilUp`): resolves at once, `queued`. Resolves with how
     * it went (`Answered`): one typed whose Enter started no turn is the agent's unsent message, and says why. `from`,
     * the agent that sent it, is told instead of the user if one queued is never typed. With `onlyWhile`, it goes only
     * while that holds, asked as its turn to be typed comes and just before each Enter, told whether one was pressed
     * already; and it is refused where it would wait for the agent's session.
     */
    async answer(sessionId: string, text: string, paste = false, trail?: SendTrail, from?: string, key?: string, onlyWhile?: (pressed: boolean) => boolean): Promise<Answered> {
      try {
        return await answerWith(sessionId, text, paste, trail, from, key, onlyWhile);
      } catch (error) {
        trail?.(`not typed: ${(error as Error).message}`);
        throw error;
      }
    },

    runScheduled(sessionId: string, prompt: string, notTyped?: (reason: string) => void, label = 'A scheduled run', fresh = false, key?: string): RunStart {
      const row = getRow(sessionId);
      if (row === undefined) return { started: false, reason: 'the agent has been deleted' };
      // A line still being typed, an earlier run's or the user's, starts a turn this one would only queue behind.
      const sendingNow = answering.has(sessionId) || sending.has(sessionId) ? 'a message is being sent to it' : undefined;
      const plan = planMessage(
        targetOf(sessionId, row, {
          blocked: beingPaused(row) ? 'it was being paused' : undefined,
          notUp: notUp.get(sessionId)?.reason,
          busy: unsent.has(sessionId)
            ? UNSENT_REASON
            : (whyNotReady(row) ?? sendingNow ?? (heldRuns.has(sessionId) ? 'a run waits for the user to stop typing' : undefined)),
        }),
        MESSAGE_RULES.scheduled,
      );
      if (fresh && plan.do !== 'refuse') return startFresh(sessionId, prompt, label, plan.do === 'until-up', notTyped);
      if (plan.do === 'wake') {
        // A paused agent carries on its conversation, Codex's too; an ended one starts Codex on a new one, as always.
        const woken = wake(row, prompt, 'for its scheduled run', row.hibernated_at === null ? undefined : row.harness_session_id);
        if (!(woken instanceof Promise)) return keptRun(sessionId, label, prompt, woken, undefined, key);
        // Started as far as its caller knows, until its shell is looked at: one refused then and not kept is told so.
        void woken
          .then((started) => {
            // Its daemon closed meanwhile: its database with it.
            if (started.started || closed) return;
            if (started.askUser === true) return void keptRun(sessionId, label, prompt, started, notTyped, key);
            notTyped?.(started.reason);
          })
          .catch((error: unknown) => options.log(`a scheduled run of ${sessionId} wasn't started: ${(error as Error).message}`));
        return { started: true };
      }
      // Its clock records it not started, busy or not.
      if (plan.do === 'refuse') return { started: false, reason: plan.reason };
      if (plan.do === 'until-up') {
        // Kept in the outbox, so a daemon stopped before the agent is up types it to its next session.
        queueOrHandBack(sessionId, inputFor(sessionId, answerInput(promptLine(prompt))), label, prompt, undefined, notTyped, undefined, { key });
        return { started: true, queued: true };
      }
      // Started as far as its caller knows: one that turns out not typed is told so, as no turn of it will end.
      if (typedLately(sessionId)) {
        options.log(`a run of ${sessionId} waits for the user to stop typing at its prompt`);
        heldRuns.set(sessionId, { prompt, ...(notTyped === undefined ? {} : { notTyped }) });
      } else startRun(sessionId, prompt, notTyped);
      return { started: true };
    },

    /**
     * Types `text` for the board at the live agent's prompt (a crew member's flag, to its orchestrator) as a hand-off is
     * delivered: after any line still being typed to it, and only while it is ready for its next message (`whyNotReady`,
     * even asking) and holds no message never sent, so never into a turn, a question or dialog, or the user's
     * half-typed line. Says why not, busy, if it isn't; a caller tries again later. With `keep`, it is kept in the
     * agent's outbox instead (`post`), typed once it is ready, after a restart too; never waking a paused agent, it waits
     * for its next session.
     */
    async tell(to: string, text: string, what = CREW_SEND, keep = false): Promise<RunStart> {
      const row = getRow(to);
      if (row === undefined) return { started: false, reason: 'the agent has been deleted' };
      const plan = planMessage(
        targetOf(to, row, {
          blocked: beingPaused(row) ? 'it was being paused' : undefined,
          notUp: notUp.get(to)?.reason,
          busy: unsent.has(to) ? UNSENT_REASON : whyNotReadyNow(to, row, true),
        }),
        MESSAGE_RULES.tell,
      );
      // Its rules wake nothing, keep nothing for later and type mid-turn nothing: refused, or typed now.
      // Kept, one for an agent whose session ended waits for its next session, as a paused one's does.
      const later = (refusal: RunStart & { started: false }) =>
        keep && (refusal.busy === true || row.ended_at !== null) ? post(to, { text, what }, refusal, true) : refusal;
      if (plan.do === 'refuse') return later({ started: false, reason: plan.reason, busy: plan.busy === true });
      // Others kept for it go first.
      if (keep && afterTurn.has(to)) return later({ started: false, reason: 'messages kept for it go first', busy: true });
      const typed = await typeInput(to, inputFor(to, answerInput(text)), what, () => stillReady(to, true), true);
      if (!typed.typed) return later({ started: false, reason: typed.reason, busy: true });
      return typed.sent ? { started: true } : { started: true, unsent: true };
    },

    /**
     * Types a hand-off from `from` at the agent's prompt as a message of its own, waking a paused or ended agent with it,
     * when it is ready for it; says why not, busy, if it isn't, for its caller to try again later. With `keep`, one
     * refused busy is kept in the agent's outbox instead (`post`), typed once it is ready, waking it if it is paused,
     * after a restart too; and a wake keeps it there as it wakes the agent (`wakeKept`).
     */
    async deliver(from: string, to: string, name: string, text: string, keep = false): Promise<RunStart> {
      // A pause under way ends first: the hand-off then wakes the agent.
      const pausing = options.pausing(to);
      if (pausing !== undefined) await pausing;
      const row = getRow(to);
      if (row === undefined) return { started: false, reason: 'the agent has been deleted' };
      if (promptLine(text) === '') return { started: false, reason: 'there was nothing to send' };
      // An agent not up yet is busy, at once: its edge keeps the hand-off and tries again, never holding `from` handing
      // off for as long as the agent takes to come up.
      const plan = planMessage(
        targetOf(to, row, { notUp: notUp.get(to)?.reason, busy: unsent.has(to) ? UNSENT_REASON : whyNotReadyNow(to, row, true) }),
        MESSAGE_RULES.deliver,
      );
      const fromName = getRow(from)?.name ?? 'another agent';
      const line = handOffMessage(fromName, refOf({ sessionId: from }), name, text);
      if (line === undefined) return { started: false, reason: 'there was nothing to send' };
      const what = `Hand-off from ${fromName}`;
      const later = (refusal: RunStart & { started: false }) =>
        keep && refusal.busy === true ? post(to, { text: promptLine(line), what, from, wakes: true }, refusal) : refusal;
      if (plan.do === 'refuse') return later({ started: false, reason: plan.reason, busy: plan.busy === true });
      if (keep && plan.do !== 'wake' && afterTurn.has(to)) return later({ started: false, reason: 'messages kept for it go first', busy: true });
      recount(handingOff, from, 1);
      announce(from);
      try {
        if (plan.do === 'wake' && keep && options.waiting !== undefined) {
          try {
            const kept = await wakeKept(to, row.name, line, undefined, from, undefined, what);
            return 'queued' in kept && kept.queued ? { started: true, queued: true } : { started: true };
          } catch (error) {
            return { started: false, reason: (error as Error).message };
          }
        }
        if (plan.do === 'wake') {
          const woken = await wake(row, line, `for a hand-off from ${from}`, row.harness_session_id);
          return keptIfTheUsers(to, `Hand-off from ${fromName}`, line, woken);
        }
        const typed = await typeLine(to, line, what, () => stillReady(to, true));
        if (!typed.typed) return later({ started: false, reason: typed.reason, busy: true });
        return typed.sent ? { started: true } : { started: true, unsent: true };
      } finally {
        // Deleting `from` meanwhile forgot its count.
        recount(handingOff, from, -1);
        announce(from);
      }
    },
  };
}
