// Reading the Codex TUI's screen: as it starts, to type a Codex agent's first prompt once its session is up, and where
// it asks to make edits, to pick its session choice for the user (ADR-0004).

import { BOX_DRAWING } from './sessions.ts';
import { pressesEscape } from './terminal-input.ts';

/** Its composer: the prompt glyph (`»` at Ultra effort, `effort_ignition.rs`), then what is typed or its placeholder. */
const COMPOSER = /^[›»](\s|$)/;

/** The pointer row of a startup screen's list (`› 1. Trust and continue`), which looks like its composer. */
const POINTED_OPTION = /^›\s*\d+\.\s/;

/**
 * The status line Codex draws under its composer once its session is up: its model (and reasoning effort) and its
 * folder (`gpt-5.5 high · ~/work/proj`). The composer is drawn while Codex loads, before a folder-trust or hooks
 * review screen may take its place; this line only once every such screen is through.
 */
const STATUS_LINE = /^[^\s?•]\S*( \S+)? · \S/;

/** The shortcuts hint Codex draws under its status line, the screen's last line (`← for agents · ? for shortcuts`). */
const SHORTCUTS = /\? for shortcuts/;

/**
 * Whether the visible `lines` of a Codex session's screen, box drawing taken out (`screenLines`), show its composer
 * up, ready for its first prompt: its last `›` line is its composer, not a list's pointer row, the next line with
 * text under it is the status line, and the screen ends there or at the shortcuts hint, with no reply between (a long
 * folder may wrap the status line onto the next). Read from the bottom up, as what Codex shows now is drawn last.
 *
 * A resumed conversation, redrawn before the composer is, has past prompts with the composer's glyph
 * (`› fix the tests`). The line under one is its reply (`• Done · see notes`, never the status line, as it starts with a
 * bullet) or, for a prompt that wraps or spans lines, more of it, which may look like the status line
 * (`tests · then commit`); its reply then comes below, where only the shortcuts hint may be. Left open: a past prompt
 * drawn last, with no reply under it, whose last line looks like the status line.
 */
export function codexComposerUp(lines: string[]): boolean {
  const shown = lines.map((line) => line.trim()).filter((line) => line !== '');
  const prompt = shown.findLastIndex((line) => /^[›»]/.test(line));
  if (prompt === -1 || POINTED_OPTION.test(shown[prompt]!) || !COMPOSER.test(shown[prompt]!)) return false;
  if (!STATUS_LINE.test(shown[prompt + 1] ?? '')) return false;
  const below = shown.slice(prompt + 2);
  return (below.length === 0 || SHORTCUTS.test(below.at(-1)!)) && !below.some((line) => REPLY_OR_PROMPT.test(line));
}

/** A line that starts a reply (`• Done`) or another prompt: never drawn between the composer and the screen's foot. */
const REPLY_OR_PROMPT = /^[•›»]/;

/**
 * What the Codex TUI asks over an edit, and the rows and footer it asks with, whitespace out: a narrow terminal wraps
 * them. No part spans more than a key's name, so a copy of them inside a command's text can't run on to the real ones.
 */
const EDITS_TITLE = 'Wouldyouliketomakethefollowingedits?';
const EDITS_CHOICES =
  /^(.*?)›?1\.Yes,proceed(?:\(([^()]{1,20})\))?›?2\.Yes,anddon'taskagainforthesefiles(?:\(([^()]{1,20})\))?›?3\.No,andtellCodexwhattododifferently(?:\(([^()]{1,20})\))?Press[^.()]{1,20}toconfirmor[^.()]{1,20}tocancel$/su;
const FIRST_CHOICE = '1.Yes,proceed';
/**
 * What Codex says of an edit it asks about before it tries it. Any other description is a reason, as when it asks to try
 * again with no sandbox: Codex then keeps no grant for the session, whatever is picked, and the user was shown no reason.
 */
const EDITS_DESCRIPTION = 'Description:Applyproposedfileedits';

const squash = (text: string) => text.replace(/\s+/gu, '');

/** One plain character: a key the board can type as it is. */
const PLAIN_KEY = /^[a-z0-9]$/;

/**
 * The key that picks "Yes, and don't ask again for these files" where the visible `lines` of a Codex session's screen
 * (`screenLines`) ask to edit exactly `files` (`CodexPatch.files`), or null where they don't. The question must be the
 * last thing on the screen, with its three choices, give no reason (`EDITS_DESCRIPTION`), be the agent's own (another thread's is headed `Thread:`), and list
 * those files and no others as its destinations. The key is the one the row itself names (`(a)` unless the user has
 * bound another), and takes effect at once, with no Enter; a chord isn't typed, nor a key another row names too. Choices
 * drawn twice are no prompt of Codex's: one of them is text it shows.
 */
export function codexSessionKey(lines: string[], files: readonly string[]): string | null {
  const screen = squash(lines.join(''));
  const title = screen.lastIndexOf(EDITS_TITLE);
  if (title === -1 || files.length === 0) return null;
  const asked = screen.slice(title + EDITS_TITLE.length);
  if (asked.indexOf(FIRST_CHOICE) !== asked.lastIndexOf(FIRST_CHOICE)) return null;
  const [, header = '', once, key = '', refuse] = EDITS_CHOICES.exec(asked) ?? [];
  const destinations = files.map((file) => `Destination:${squash(file)}`).join('');
  // Nothing else between the two: more files are ones the user was not told of.
  if (header !== `${EDITS_DESCRIPTION}${destinations}`) return null;
  return PLAIN_KEY.test(key) && key !== once && key !== refuse ? key : null;
}

/**
 * Whether the visible `lines` of a Codex session's screen ask about an edit of the agent's own, whichever files, reason
 * and keys it names: to say Codex waits, not to answer it. Its title may be missing, cut on a short terminal.
 */
export function codexAsksEdit(lines: string[]): boolean {
  const [, above] = EDITS_CHOICES.exec(squash(lines.join(''))) ?? [];
  if (above === undefined) return false;
  const title = above.lastIndexOf(EDITS_TITLE);
  return title === -1 || !above.startsWith('Thread:', title + EDITS_TITLE.length);
}

/**
 * The footer under Codex's prompts over an edit or a command, which take one key at once: `Press enter to confirm or esc
 * to cancel`, with `or o to open thread` after it on another thread's. The user may have unbound any of the keys, which
 * leaves its part out (`approval_footer_hint`, rust-v0.162.0-alpha.17.2, codex-rs/tui/src/bottom_pane/approval_overlay.rs).
 */
const ASKING_FOOTER = /Press[^.()]{1,20}to(?:confirm|cancel|openthread)(?:or[^.()]{1,20}to(?:cancel|openthread)){0,2}$/u;

/** A row every such prompt has one of, as its source words them, whitespace out: only one may be in view. */
const CHOICE_ROW = /\d\.(Yes,(proceed|justthis|grantthese|providethe)|No,(andtell|continuewithout|butcontinue)|Cancelthisrequest)/;

/** A line of the footer under its composer: its status line, or a hint (`tab to queue message`). */
const FOOTER = / · |for shortcuts|to queue|context left|again to/;

/**
 * Whether the visible `lines` of a Codex session's screen end in a prompt over an edit or a command, whichever
 * and whoever's: to type nothing at it, as any key may answer it. Told by its footer, or, that one cut off or its keys
 * bound to what the footer's pattern doesn't know, by its choices with no composer under them.
 *
 * How the board types at Codex rests on what its public source does (rust-v0.162.0-alpha.17.2, codex-rs/tui/src), read
 * and not measured; look again when it changes:
 * - `bottom_pane/approval_overlay.rs`, `bottom_pane/bottom_pane_view.rs`: such a prompt takes one key at once, and Enter
 *   picks its highlighted row, the first being a yes. It handles no paste, which is dropped whole.
 * - `bottom_pane/mod.rs` (`APPROVAL_PROMPT_TYPING_IDLE_DELAY`): one that comes within 1 s of a key or paste in the
 *   composer waits until that second is over.
 * - `bottom_pane/chat_composer/paste_input.rs`, `bottom_pane/chat_composer.rs` (`sync_popups`): a short paste goes into
 *   the composer as typed text does, and a pasted `/status` opens its list of commands.
 * So a message goes as a paste, and the screen is read before it and before every Enter.
 */
export function codexAsksAnything(lines: string[]): boolean {
  if (ASKING_FOOTER.test(squash(lines.join('')))) return true;
  const shown = lines.map((line) => line.trim());
  // A pointed row with Codex's footer under it all is a numbered message at the composer. An empty row is over that
  // footer, and none over the end of a cut-off choice that reads like it (`… start with echo a · b`).
  const last = shown.findLastIndex((line) => line !== '');
  const footer = shown.slice(shown.lastIndexOf('', last) + 1, last + 1);
  const footed = footer.length > 0 && footer.every((line) => FOOTER.test(line));
  const composer = shown.findLastIndex((line) => COMPOSER.test(line) && (footed || !POINTED_OPTION.test(line)));
  return CHOICE_ROW.test(squash(shown.slice(composer + 1).join('')));
}

/**
 * The last row of a prompt, a no, whitespace out: its number, its words and the key it names. Only the first ends the
 * turn: the others, over permissions and an MCP server's question, let it go on, whichever key says no.
 */
const LAST_NO = /(\d)\.(No,andtell|No,continuewithoutpermissions|No,butcontinue|Declineandcontinue|Cancelthisrequest)[^()]{0,24}(?:\(([^()]{1,20})\))?/g;

/** Whether the prompt on `screen`, whitespace out, is another thread's: by its footer or, that key unbound, its header. */
function ofAnotherThread(screen: string): boolean {
  if (screen.endsWith('toopenthread')) return true;
  const title = Math.max(screen.lastIndexOf('Wouldyouliketo'), screen.lastIndexOf('Doyouwanttoapprove'), 0);
  return /^(?:[^?]{1,120}\?)?Thread:/.test(screen.slice(title));
}

/**
 * Whether `data`, pressed at a prompt of Codex's whose screen is `lines` (`codexAsksAnything`), says no and ends the
 * agent's own turn, so that Codex puts the lines queued in it back in its composer. Read in its source
 * (rust-v0.162.0-alpha.17.2, codex-rs), not measured: `approval_overlay.rs` sends `Cancel` for Escape, Ctrl-C, `n` and
 * its row's own key, for that row's number at once, and for Enter on it; core's `session/handlers.rs` then interrupts
 * the turn of the thread that asked, a subagent's for a prompt headed `Thread:`, and `chatwidget/input_restore.rs`
 * restores the lines. `d`, on a row that goes on without the command, interrupts nothing.
 */
export function codexNoEndsTurn(lines: string[], data: string): boolean {
  const shown = lines.map((line) => line.trim());
  const screen = squash(shown.join(''));
  // The last, as a command it asks about may hold any words.
  const [, number, words = 'No,andtell', key] = [...screen.matchAll(LAST_NO)].at(-1) ?? [];
  if (words !== 'No,andtell' || ofAnotherThread(screen)) return false;
  // That row may be cut off: these say no wherever it is.
  if (data === 'n' || data.includes('\x03') || pressesEscape(data)) return true;
  if (data !== '\r') return data !== '' && (data === number || data === key);
  const pointed = shown.findLastIndex((line) => POINTED_OPTION.test(line));
  return pointed !== -1 && /^›\d\.No,andtell/.test(squash(shown.slice(pointed).join('')));
}

/** What its composer shows while empty (`chatwidget.rs`): in a conversation, and in one opened beside it. */
const PLACEHOLDERS = ['Ask Codex to do anything', 'Ask a follow-up question'].map(squash);

/** How many characters of a long message, with only its end in view, tell it. */
const TELLING = 30;

/**
 * Whether the composer at the foot of a Codex session's screen (`lines`) holds `text` and nothing else: false if it is
 * empty, undefined where the screen can't tell, as where the user typed there too, or no composer shows.
 */
export function codexHolds(lines: string[], text: string): boolean | undefined {
  const shown = lines.map((line) => line.trim());
  const at = shown.findLastIndex((line) => COMPOSER.test(line));
  // `screenLines` takes box drawing out.
  const sought = squash(text.replace(BOX_DRAWING, ''));
  if (at === -1 || sought === '' || PLACEHOLDERS.includes(sought)) return undefined;
  // It ends at an empty row or the screen's end, with only its footer under it; a message may have empty rows too.
  for (let end = at + 1; end <= shown.length; end += 1) {
    if (shown[end] !== undefined && shown[end] !== '' && !FOOTER.test(shown[end]!)) continue;
    if (!shown.slice(end).every((line) => line === '' || FOOTER.test(line))) continue;
    const held = squash(shown.slice(at, end).join('')).slice(1);
    if (PLACEHOLDERS.includes(held)) return false;
    if (held === sought || (held.length >= TELLING && sought.endsWith(held))) return true;
    // What a paste of over 1,000 characters, or of an image's path, shows as.
    if (held === `[PastedContent${[...text].length}chars]` || /^\[Image#\d+\]$/.test(held)) return true;
  }
  return undefined;
}

/** How long a Codex session's output must stay quiet before its screen is read for its composer. */
const COMPOSER_QUIET_MS = 300;

/**
 * Watches starting Codex sessions' screens for their composer up (`codexComposerUp`): each is read once its output
 * has stayed quiet for `COMPOSER_QUIET_MS` (Codex has drawn what it draws for now), and `up` hears of each one found.
 * It remembers each session it has seen up: before then, what the user types answers a startup screen, not its composer.
 */
export function createComposerWatch(screenLines: (sessionId: string) => Promise<string[] | null>, up: (sessionId: string) => void) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const seenUp = new Set<string>();
  const read = (sessionId: string) => {
    timers.delete(sessionId);
    screenLines(sessionId)
      .then((lines) => {
        if (lines === null || !codexComposerUp(lines)) return;
        seenUp.add(sessionId);
        up(sessionId);
      })
      .catch(() => {});
  };
  return {
    /** The watched session printed: its screen is read once it goes quiet. */
    outputSeen(sessionId: string) {
      clearTimeout(timers.get(sessionId));
      timers.set(sessionId, setTimeout(() => read(sessionId), COMPOSER_QUIET_MS).unref());
    },
    /** Whether the session's composer has been seen up since it was first watched. */
    seenUp: (sessionId: string) => seenUp.has(sessionId),
    /** Stops watching the session: its first prompt is settled. */
    forget(sessionId: string) {
      clearTimeout(timers.get(sessionId));
      timers.delete(sessionId);
      seenUp.delete(sessionId);
    },
  };
}
