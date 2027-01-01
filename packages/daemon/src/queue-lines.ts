// How a queue's jobs are typed, as one line or many: read the same by the CLI, the MCP and the board.

import { betweenMarks, dataLine, quotedInFull, quotedLine } from './intake-text.ts';
import { MAX_JOB_HEADLINE, type JobWriter, type QueueJob } from './protocol.ts';
import { BOARD_LEAD, leadingRunMark, startsAsCommand } from './sender-marker.ts';

/**
 * A queue's lines as typed: one job (or note) a line, a bullet or `[ ]` before it dropped, and ` -> link` at its end its
 * link, when what follows the arrow is one word (a URL, a path, `#12`); else the arrow is the job's own.
 */
export function jobsFrom(text: string): { text: string; link: string | null }[] {
  return text
    .split('\n')
    .map((line) => line.trim().replace(/^(?:[-*+]|\d{1,3}[.)])\s+/, '').replace(/^\[[ ]?\]\s*/, '').trim())
    .filter((line) => line !== '')
    .map((line) => {
      const at = line.lastIndexOf(' -> ');
      const link = at < 0 ? '' : line.slice(at + 4).trim();
      return link === '' || /\s/.test(link) ? { text: line, link: null } : { text: line.slice(0, at).trim(), link };
    });
}

/**
 * A job's text as its agent reads it, with any words from outside in a quote. An intake flow's job quotes its item, title
 * and all, under the flow's mark: its headline, the title as the queue shows it, is left out, or follows in a quote of its
 * own when the item's doesn't have it (one edited since). Other jobs go as they were written.
 */
function workOf({ text, textBy }: Pick<QueueJob, 'text' | 'textBy'>): string {
  // An edit on the board once put a job on one line, its headline right before the mark.
  const at = text.search(/\n|\s(?=⟨intake from )/);
  const rest = at < 0 ? '' : text.slice(at + 1).trimStart();
  if (!leadingRunMark(rest).startsWith('⟨intake ')) return textBy?.kind === 'flow' ? betweenMarks(quotedInFull(text)) : text;
  const headline = dataLine(text.slice(0, at));
  const has = dataLine(rest.replace(/^> ?/gm, '')).includes(headline.replace(/…$/, ''));
  return has ? rest : `${rest}\n\nIts headline on the queue:\n\n${betweenMarks(quotedLine(headline))}`;
}

/** What the board's first line says of whose a job's text is. */
const WRITERS: Record<JobWriter['kind'], string> = { user: '', agent: ', written by an agent', flow: ', from an intake flow' };

/** Whether `text` runs in a shell where it is typed: with nothing after it, as a shell would run that too. */
export const runsInShell = (text: string): boolean => text.trimStart().startsWith('!');

/** Whether `job` is a command the user wrote for a shell: it goes alone, its agent told nothing, and only when they hand it on or a crew takes it. */
export const goesAlone = (job: Pick<QueueJob, 'text' | 'textBy'>): boolean => job.textBy?.kind === 'user' && runsInShell(job.text);

/** Whether the link of `job` is left out of its brief: after a command the user wrote it would be an argument. */
export const leavesLinkOut = (job: Pick<QueueJob, 'text' | 'textBy' | 'link'>): boolean => job.link !== null && job.textBy?.kind === 'user' && startsAsCommand(job.text);

/**
 * A job's brief, as it goes to the agent that is to do it: its text, its link, and how to finish it or put it back. A
 * drained agent is started with it; the user's hand-on starts from it, and sends what they make of it. A job the user wrote
 * goes as they typed it, a command too: one with `!` alone, one with `/` without its link. For any other
 * (`textBy`), a short line of the board's own comes first, never the job's text.
 */
export function jobBrief(queue: { title: string; ref: string }, job: Pick<QueueJob, 'id' | 'text' | 'textBy' | 'link'>, how: 'taken for you' | 'handed to you'): string {
  const short = job.id.slice(0, 8);
  const users = job.textBy?.kind === 'user';
  const work = users ? job.text : workOf(job);
  const by = job.textBy === null ? '' : WRITERS[job.textBy.kind];
  // The commands name the queue by its ref: unique where its title may not be, and nothing in it a shell reads.
  const named = `#${short} from the queue “${queue.title}”`;
  const finish = `When it is done: agent-board queue done ${queue.ref} ${short}. To put it back for someone else: agent-board queue drop ${queue.ref} ${short}.`;
  // A shell runs all that follows a `!`: that command goes alone, and the board marks it done (`QueueHost.pressing`).
  if (goesAlone(job)) return job.text;
  // An intake job's link is in its quote already.
  const linked = job.link === null || leavesLinkOut(job) || (work !== job.text && work.includes(`Link: ${job.link}`));
  const said = [work, ...(linked ? [] : ['', `Link: ${job.link}`])];
  const told = users ? [...said, '', `This is job ${named}, ${how}. ${finish}`] : [`${BOARD_LEAD}Job ${named}${by}:`, '', ...said, '', `This job was ${how}. ${finish}`];
  return told.join('\n');
}

/**
 * A job's headline and body: its first line, and the rest without the blank lines between. A first line longer than a
 * headline is cut short with an ellipsis, and the body is then the whole text, so nothing is lost.
 */
export function jobParts(text: string): { headline: string; body: string } {
  const at = text.indexOf('\n');
  const first = (at < 0 ? text : text.slice(0, at)).trim();
  const rest = at < 0 ? '' : text.slice(at + 1).replace(/^\s*\n/, '').trimEnd();
  if (first.length <= MAX_JOB_HEADLINE) return { headline: first, body: rest };
  return { headline: `${first.slice(0, MAX_JOB_HEADLINE - 1).trimEnd()}…`, body: text.trim() };
}

/**
 * The row `said` names among `rows`: by its whole id, or the start of its id (at least 4 characters), a `#` before it
 * dropped. `ref` is what was said, so trimmed; `starts` counts the rows a start matched, more than one leaving `row` unset.
 */
export function rowNamed<Row extends { id: string }>(rows: readonly Row[], said: string): { ref: string; row: Row | undefined; starts: number } {
  const ref = said.trim().replace(/^#/, '');
  const exact = rows.find((row) => row.id === ref);
  if (ref === '' || exact !== undefined) return { ref, row: exact, starts: 0 };
  const starts = ref.length < 4 ? [] : rows.filter((row) => row.id.startsWith(ref));
  return { ref, row: starts.length === 1 ? starts[0] : undefined, starts: starts.length };
}

/** A job's text from a headline and a body: one line, then a blank line and the body, when it has one. */
export const jobTextOf = (headline: string, body: string | undefined): string => (body === undefined || body.trim() === '' ? headline.trim() : `${headline.trim()}\n\n${body.trim()}`);
