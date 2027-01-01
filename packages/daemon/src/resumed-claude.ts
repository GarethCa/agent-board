// A Claude resuming its conversation: what it shows before its prompt is waited out before anything is typed at it.

import { showsIdlePrompt } from './quiet-turns.ts';
import { answerResumeMenu, readResumeScreen, RESUME_ROW } from './resume-screen.ts';

/** How often a resumed Claude's screen is read before anything is typed at it. */
const POLL_MS = 100;
/** How often it is read while it shows a menu and nothing waits to be typed. */
const IDLE_POLL_MS = 500;
/** How long its screen may show neither its prompt nor a menu before it is typed at all the same. */
const LOOK_MS = 1_000;
/** How long a menu, or a draft after one, may keep a message waiting before it is flagged. */
const WAIT_FLAG_MS = 2_000;
/** How long it may compact its conversation before the user is told a message waits on it. */
const COMPACT_MS = 60_000;

/** What a message waits on, flagged to the user, who alone can answer a terminal. Fixed words: its screen may hold old conversation. */
const ON_MENU = 'Claude is showing a menu in its terminal. Answer it there, then its message is typed.';
const ON_COMPACTION = 'Claude is still compacting its conversation. Its message is typed once that ends.';
const ON_DRAFT = 'Something is typed at its prompt in its terminal. Send or clear it there, then its message is typed.';

/** A resumed agent not yet up, kept by whoever waits for it: `waits.get` gives the same one until it is up or gone. */
export interface Resuming {
  /** Its first prompt, typed as soon as it is up; without one, it is up for whatever is sent to it. */
  prompt: string | undefined;
  /** What it shows is being read, or a menu of its waited out. */
  resuming?: boolean;
  /** Its screen showed a menu when last read: keys typed there answer it. */
  shows?: boolean;
  /** What its flag says its message waits on, while it does. */
  waitsOn?: string | undefined;
}

export interface ResumedClaudeOptions<T extends Resuming> {
  waits: { get(sessionId: string): T | undefined };
  /** Whether anything waits for the agent to be up, to be typed at it. */
  awaitsUp(sessionId: string): boolean;
  screenLines(sessionId: string): Promise<string[] | null>;
  write(sessionId: string, data: string): void;
  /** What the prompt of the live agent holds; undefined once its session has ended. */
  promptNow(sessionId: string): string | undefined;
  /** Raises `reason` as the flag of what its message waits on, for the user; without one, takes it down. */
  waitsOn(sessionId: string, entry: T, reason: string | undefined): void;
  /** It carried on from a summary of its conversation. */
  wokeFromSummary(sessionId: string): void;
  up(sessionId: string): void;
  /** It counts as not up after all: gives `waits` a new entry for it, with no first prompt. */
  notUp(sessionId: string): void;
  /** Whether its first prompt is being typed: a menu opening then is for whoever types it (`compactions`). */
  typingFirst(sessionId: string): boolean;
  log(line: string): void;
  /** How long it may compact its conversation before the user is told: `COMPACT_MS` by default. */
  compactMs?: number | undefined;
}

export function createResumedClaude<T extends Resuming>(options: ResumedClaudeOptions<T>) {
  const compactMs = options.compactMs ?? COMPACT_MS;
  /** Per agent, how many times this session's conversation was compacted by hand, begun and ended: a resume menu's Enter does it too. */
  const compactions = new Map<string, { begun: number; ended: number }>();
  const compactionsOf = (sessionId: string) => compactions.get(sessionId) ?? { begun: 0, ended: 0 };
  /** Up, but no turn of theirs has begun: a menu may still open, later than `LOOK_MS`. */
  const untried = new Set<string>();
  /** Those whose screen is to be read soon, once for all the output that comes meanwhile. */
  const looksDue = new Set<string>();
  /** Real time, as the terminal's: never the schedules' clock, which tests drive by hand. */
  const wait = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms).unref());
  const say = (sessionId: string, entry: T, reason: string | undefined) => {
    if (reason === entry.waitsOn) return;
    entry.waitsOn = reason;
    if (reason !== undefined) options.log(`nothing is typed at ${sessionId} yet: ${reason}`);
    options.waitsOn(sessionId, entry, reason);
  };

  const failed = (sessionId: string, error: unknown) => options.log(`reading ${sessionId}'s screen failed: ${(error as Error).message}`);

  const resumed = {
    /** The agent is launched again, or gone: a compaction its last session never finished says nothing of this one. */
    forget(sessionId: string) {
      compactions.delete(sessionId);
      untried.delete(sessionId);
    },

    /** How many compactions by hand this session has begun. */
    compactions: (sessionId: string): number => compactionsOf(sessionId).begun,

    onHook(sessionId: string, payload: Record<string, unknown>) {
      if (payload.agent_id !== undefined) return;
      if (payload.hook_event_name === 'UserPromptSubmit') untried.delete(sessionId);
      const { begun, ended } = compactionsOf(sessionId);
      if (payload.hook_event_name === 'PreCompact' && payload.trigger === 'manual') compactions.set(sessionId, { begun: begun + 1, ended });
      // Its `PostCompact` or its `SessionStart`, whichever comes first.
      else if ((payload.hook_event_name === 'PostCompact' || payload.source === 'compact') && ended < begun) compactions.set(sessionId, { begun, ended: begun });
    },

    /**
     * The session is up, but Claude may show a menu before its prompt, where a message would be lost and its Enter pick
     * a row. Until its screen has been read the agent counts as not up, so whatever is sent to it waits. A menu with
     * nothing waiting is left to the user. Once something waits, its resume menu is answered (`RESUME_ROW`), once; any
     * other, or that one if it doesn't go, is flagged and waited out. The agent is up once Claude's prompt is drawn, or
     * its screen has shown no menu for `LOOK_MS`, and no compaction is under way.
     */
    async open(sessionId: string): Promise<void> {
      const entry = options.waits.get(sessionId);
      if (entry === undefined || entry.resuming === true) return;
      entry.resuming = true;
      const awaited = () => entry.prompt !== undefined || options.awaitsUp(sessionId);
      let answered = false;
      let picked = false;
      let held = false;
      let menuSince: number | undefined;
      let clearSince: number | undefined;
      let draftSince: number | undefined;
      for (; ; await wait(entry.shows === true && !awaited() ? IDLE_POLL_MS : POLL_MS)) {
        const lines = await options.screenLines(sessionId);
        if (lines === null || options.waits.get(sessionId) !== entry) return;
        const screen = readResumeScreen(lines);
        const now = performance.now();
        entry.shows = screen.kind === 'resume' || screen.kind === 'menu';
        if (entry.shows) {
          held = true;
          clearSince = undefined;
          menuSince = awaited() ? (menuSince ?? now) : undefined;
          if (menuSince === undefined) say(sessionId, entry, undefined);
          else if (screen.kind === 'resume' && !answered) {
            // Once, whatever comes of it: a menu still up after it is the user's.
            answered = true;
            picked = await answerResumeMenu({ screen: () => options.screenLines(sessionId), write: (data) => options.write(sessionId, data), wait }, RESUME_ROW);
            options.log(`${sessionId} showed Claude's resume menu: ${picked ? `picked its ${RESUME_ROW} row` : `its ${RESUME_ROW} row could not be picked`}`);
          } else if (now - menuSince >= WAIT_FLAG_MS) say(sessionId, entry, ON_MENU);
          continue;
        }
        menuSince = undefined;
        clearSince ??= now;
        const { begun, ended } = compactionsOf(sessionId);
        const long = now - clearSince >= compactMs;
        // Past the limit, one cut short with no hook to say so is over once Claude's prompt shows with nothing under way.
        if (begun > ended && !(long && showsIdlePrompt(lines))) {
          say(sessionId, entry, long && awaited() ? ON_COMPACTION : undefined);
          continue;
        }
        // The summary row was picked: its compaction is about to begin.
        const due = picked && RESUME_ROW === 'summary' && begun === 0 && !long;
        const at = options.promptNow(sessionId);
        // A menu answered by hand may be followed by a turn, or a draft, of the user's own: a first prompt would run into it.
        if (due || (held && entry.prompt !== undefined && at !== 'at-prompt')) {
          draftSince = at === 'typing' ? (draftSince ?? now) : undefined;
          say(sessionId, entry, draftSince !== undefined && now - draftSince >= WAIT_FLAG_MS ? ON_DRAFT : undefined);
          continue;
        }
        say(sessionId, entry, undefined);
        if (screen.kind === 'prompt' || now - clearSince >= LOOK_MS) break;
      }
      if (compactionsOf(sessionId).ended > 0 && (picked || entry.prompt !== undefined)) options.wokeFromSummary(sessionId);
      untried.add(sessionId);
      options.up(sessionId);
    },

    /**
     * Read just before something is typed at an agent up with no turn begun: false if a menu has opened since, and it
     * waits again (`open`). Undefined, with nothing to read, for any other. A draft at its prompt is no menu.
     */
    stillUp(sessionId: string): Promise<boolean> | undefined {
      if (!untried.has(sessionId) || options.typingFirst(sessionId)) return undefined;
      return (async () => {
        const lines = await options.screenLines(sessionId);
        if (lines === null || !untried.has(sessionId) || options.typingFirst(sessionId) || options.promptNow(sessionId) !== 'at-prompt') return true;
        if (options.waits.get(sessionId) !== undefined) return false;
        const { kind } = readResumeScreen(lines);
        if (kind !== 'resume' && kind !== 'menu') return true;
        options.log(`${sessionId} showed a menu after it was up: nothing is typed at it until that is gone`);
        untried.delete(sessionId);
        options.notUp(sessionId);
        resumed.open(sessionId).catch((error: unknown) => {
          failed(sessionId, error);
          // Not left waiting for good: whatever waits is typed only once its screen has been read again.
          untried.add(sessionId);
          options.up(sessionId);
        });
        return false;
      })();
    },

    /** It drew something: a menu that opens late is seen as it is drawn, so what is sent to it waits. */
    onOutput(sessionId: string) {
      if (!untried.has(sessionId) || looksDue.has(sessionId)) return;
      looksDue.add(sessionId);
      void wait(POLL_MS)
        .then(() => {
          looksDue.delete(sessionId);
          return resumed.stillUp(sessionId);
        })
        .catch((error: unknown) => failed(sessionId, error));
    },

    /**
     * Whether the agent's prompt is empty again after a compaction by hand that took its first prompt's place (a resume
     * menu that opened as it was typed): waits for the compaction to end, then for Claude's prompt to be drawn.
     */
    async emptyAfterCompaction(sessionId: string): Promise<boolean> {
      const from = performance.now();
      for (let clearSince: number | undefined; performance.now() - from < compactMs; await wait(POLL_MS)) {
        const lines = await options.screenLines(sessionId);
        const at = lines === null ? undefined : options.promptNow(sessionId);
        if (lines === null || at === undefined) return false;
        const { begun, ended } = compactionsOf(sessionId);
        if (begun > ended) continue;
        if (at !== 'at-prompt') return false;
        if (readResumeScreen(lines).kind === 'prompt') {
          options.wokeFromSummary(sessionId);
          return true;
        }
        clearSince ??= performance.now();
        if (performance.now() - clearSince >= WAIT_FLAG_MS) return false;
      }
      return false;
    },
  };
  return resumed;
}
