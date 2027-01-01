// Reading what Claude Code shows as it resumes a conversation, before a message is typed at it: its prompt, or a menu.

import { setTimeout as delay } from 'node:timers/promises';
import type { TrustScreenTerminal } from './startup-screen.ts';

/** The rows of Claude's resume menu the board can pick: carry on from a summary of the conversation, or with all of it. */
export type ResumeRow = 'summary' | 'full';

/**
 * The row the board picks for the user, who is not there to: the one the menu recommends, its pointer starting on it.
 * `'full'` keeps the whole conversation, which uses far more of the plan's limits.
 */
export const RESUME_ROW: ResumeRow = 'summary';

/**
 * The menu's rows by their words, read loosely, as another build may word them a little differently. Claude 2.1.358 has
 * `Resume from summary (instant, recommended)` and `Resume full session as-is`.
 */
const ROWS: Record<ResumeRow, RegExp> = {
  summary: /^resume\b.*\bsummary\b/i,
  full: /^resume\b.*\b(full|entire|whole|as[- ]is)\b/i,
};

/** The pointer before the row a menu's Enter picks, or the glyph before what is typed at Claude's prompt. */
const POINTER = /^[>❯›](?:\s+(.*))?$/;
const NUMBER = /^\d+[.)]\s+/;
/** The line under a menu that says its keys. */
const MENU_KEYS = /\b(enter|return) to (confirm|select|continue|submit)\b|\besc(ape)? to (cancel|exit|go back)\b/i;
/** A row the menu may have after those two: a numbered one, or the one Claude's documentation tells of. */
const OTHER_ROW = /^(\d+[.)]\s+\S|don['’]t ask\b)/i;
/** What an empty prompt may show: nothing, or Claude's example of what to ask. */
const EMPTY_PROMPT = /^(Try ["“].*)?$/;
/** How far from its pointer's row a menu's other rows are looked for, in lines. */
const MENU_REACH = 8;

/**
 * What a resumed Claude's screen shows: its resume menu, the row its pointer is on and which way the others are from it
 * (`'other'`: a row that is neither); some other menu; its prompt, empty; or anything else, its prompt with text in it too.
 */
export type ResumeScreen =
  | { kind: 'resume'; on: ResumeRow | 'other'; line: number; rows: Record<ResumeRow, number> }
  | { kind: 'menu' }
  | { kind: 'prompt' }
  | { kind: 'other' };

/**
 * Reads the visible `lines` of a resumed Claude session's screen, box drawing taken out (`screenLines`). Only the last
 * pointer on it counts: the conversation drawn above has one before each of the user's messages, which may quote a menu.
 * The resume menu is only taken for it, to be answered, as the last thing on the screen with no empty prompt above it.
 * Else it is some menu, to be left alone: a prompt above one may be quoted, or the menu a status line under the real
 * one, and nothing here tells which.
 */
export function readResumeScreen(lines: readonly string[]): ResumeScreen {
  const trimmed = lines.map((line) => line.trim());
  // The rules above and below its box are left empty by `screenLines`.
  const framed = (index: number) => index > 0 && trimmed[index - 1] === '' && (trimmed[index + 1] ?? '') === '';
  const at = trimmed.findLastIndex((line) => POINTER.test(line));
  if (at === -1) return { kind: 'other' };
  const pointed = POINTER.exec(trimmed[at]!)?.[1]?.trim() ?? '';
  const near = trimmed
    .map((line, index) => ({ index, numbered: NUMBER.test(index === at ? pointed : line), text: (index === at ? pointed : line).replace(NUMBER, '') }))
    .filter(({ index }) => Math.abs(index - at) <= MENU_REACH);
  const rowOf = (row: ResumeRow) => near.findLast(({ text }) => ROWS[row].test(text))?.index;
  const [summary, full] = [rowOf('summary'), rowOf('full')];
  const numbered = NUMBER.test(pointed);
  if (summary !== undefined && full !== undefined && summary !== full) {
    const below = trimmed.slice(Math.max(at, summary, full) + 1);
    const promptAbove = trimmed.slice(0, at).some((line, index) => /^[>❯›]$/.test(line) && framed(index));
    const last = !promptAbove && below.every((line) => line === '' || MENU_KEYS.test(line) || OTHER_ROW.test(line));
    const on = at === summary ? 'summary' : at === full ? 'full' : numbered ? 'other' : undefined;
    if (on !== undefined) return last ? { kind: 'resume', on, line: at, rows: { summary, full } } : { kind: 'menu' };
  }
  const others = near.some((row) => row.index !== at && row.numbered);
  const under = trimmed.slice(at + 1);
  // Under an empty prompt too, for a menu whose own pointer isn't one of these.
  if ((numbered && others) || under.some((line) => MENU_KEYS.test(line)) || under.filter((line) => NUMBER.test(line)).length > 1) return { kind: 'menu' };
  if (EMPTY_PROMPT.test(pointed) && framed(at)) return { kind: 'prompt' };
  return { kind: 'other' };
}

const UP_KEY = '\x1b[A';
const DOWN_KEY = '\x1b[B';
/** How long the pointer may take to move after a key, and how often it is looked at. */
const POINTER_WAIT_MS = 2_000;
const POINTER_POLL_MS = 100;
/** The most keys pressed to reach a row: the menu has three or so. */
const MAX_MOVES = 5;

/**
 * Picks `row` of Claude's resume menu on `terminal`, reading the screen before every key: an arrow only while that menu
 * is up, and Enter only with the pointer seen on `row`. Whether Enter was pressed; false if the menu isn't up, or
 * its pointer didn't get there.
 */
export async function answerResumeMenu(terminal: TrustScreenTerminal, row: ResumeRow): Promise<boolean> {
  const wait = terminal.wait ?? ((ms: number) => delay(ms));
  const read = async () => readResumeScreen((await terminal.screen()) ?? []);
  let screen = await read();
  for (let moves = 0; screen.kind === 'resume' && screen.on !== row && moves < MAX_MOVES; moves += 1) {
    const from: number = screen.line;
    terminal.write(screen.rows[row] > from ? DOWN_KEY : UP_KEY);
    for (let waited = 0; waited < POINTER_WAIT_MS && screen.kind === 'resume' && screen.line === from; waited += POINTER_POLL_MS) {
      await wait(POINTER_POLL_MS);
      screen = await read();
    }
    if (screen.kind === 'resume' && screen.line === from) return false;
  }
  if (screen.kind !== 'resume' || screen.on !== row) return false;
  terminal.write('\r');
  return true;
}
