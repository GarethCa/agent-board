// What an agent's requests of the user say, in a line's worth, and whether its board may reach the user: shared by the
// daemon's notifications (`notices/decide.ts`) and the app's inbox, tiles and banners.
import type { AgentAsk, AgentStepsWait, Board, PermissionPrompt, PromptQuestion } from './protocol.ts';

/** Longest summary of a tool's input, in characters. */
const MAX_SUMMARY_LENGTH = 300;

/** How many of a set's questions are left for the user, in a few words. */
export function stepsLeftWords(wait: Pick<AgentStepsWait, 'open'>): string {
  return wait.open === 0 ? 'every answer in, ready to send' : wait.open === 1 ? '1 question for you' : `${wait.open} questions for you`;
}

/**
 * Names an agent's steps wait across updates: its card, and a to-do's step. The user's answers moving a set on keep
 * it, so a row, the strip and a notification stay as they were; another card, or another to-do, is new.
 */
export const stepsWaitKey = (wait: Pick<AgentStepsWait, 'kind' | 'itemId' | 'stepId'>): string => `${wait.kind}:${wait.itemId}:${wait.kind === 'todo' ? wait.stepId : ''}`;

/**
 * Where an ask is answered, if not by a click on its first question's options: on its steps card, once put on the
 * board, or from the chip on its agent's tile, for several questions. Undefined for one question, answered anywhere.
 */
export function askAnsweredElsewhere(ask: Pick<AgentAsk, 'card' | 'questions'>): string | undefined {
  if (ask.card !== null) return 'Answer it on its steps card on the board.';
  if (ask.questions.length > 1) return `${ask.questions.length} questions: answer them in Needs you or from the chip on its tile.`;
  return undefined;
}

/**
 * What a permission prompt asks to do, in a line's worth, for a place that offers no Allow (a notification, a tile): a
 * shell call's command, a file tool's path, or else its input. Beside an Allow, `permissionSentence` has all of it.
 */
export function toolSummary(prompt: PermissionPrompt): string {
  const summary = shortInput(prompt);
  return summary.length <= MAX_SUMMARY_LENGTH ? summary : `${summary.slice(0, MAX_SUMMARY_LENGTH - 1)}…`;
}

function shortInput(prompt: PermissionPrompt): string {
  const input = prompt.toolInput;
  if (prompt.questions !== null) return questionsLine(prompt.questions);
  if (prompt.plan !== null) return planTitle(prompt.plan);
  if (input === null || input === undefined) return '';
  if (typeof input === 'object' && 'command' in input && typeof input.command === 'string') return input.command;
  if (typeof input === 'object' && 'file_path' in input && typeof input.file_path === 'string') return input.file_path;
  return JSON.stringify(input);
}

/** A question tool's questions in a line: each question with its options after it, "Which cache? (Redis · In memory)". */
function questionsLine(questions: readonly PromptQuestion[]): string {
  return questions.map(({ question, options }) => (options.length === 0 ? question : `${question} (${options.map((option) => option.label).join(' · ')})`)).join(' ');
}

/** A line of a plan without its heading marks. */
export const planLine = (line: string) => line.replace(/^#+\s*/, '').trim();

/** The plan's title: its first heading, else its first line; '' for an empty plan. */
export function planTitle(plan: string): string {
  const lines = plan.split('\n').filter((line) => line.trim() !== '');
  const heading = lines.find((line) => /^#+\s/.test(line.trim()));
  return planLine(heading ?? lines[0] ?? '');
}

/**
 * Whether an agent's board may reach the user outside the app (a notification, a sound, the dock): not while it is
 * muted, nor while it is paused, as a paused board never counts. A board not listed yet, or none, may.
 */
export function boardAlerts(boards: readonly Board[], boardId: string | null | undefined): boolean {
  const board = boards.find((each) => each.id === boardId);
  return board?.muted !== true && board?.pausedAt == null;
}

/**
 * The name a notification about an agent on `boardId` leads with: its board's, when the user has more than one board
 * and it isn't the board shown (`shownId`, the daemon's `boards.summary` `open`; the first in order while it isn't
 * known). Undefined otherwise, and for a board not listed.
 */
export function notificationBoardName(boards: readonly Board[], boardId: string | null | undefined, shownId: string | undefined): string | undefined {
  const shown = boards.find((board) => board.id === shownId) ?? [...boards].sort((a, b) => a.position - b.position)[0];
  if (boards.length < 2 || boardId === shown?.id) return undefined;
  return boards.find((board) => board.id === boardId)?.name;
}
