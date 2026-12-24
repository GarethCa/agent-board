// What a review page's blocks say and which of the board's colours they wear, chosen from their words (a severity, a
// verdict, a line's sign), never from a tone the agent picks.
import { FINDING_SEVERITIES, type CodeLine, type DraftEvent, type FindingSeverity, type ReviewVerdict } from '@agent-board/daemon/protocol';

/**
 * The board's colour a review block wears, as its CSS reads `data-tone`: `failed`, `waiting`, `success` and `muted` are
 * the board's state tokens of those names; `neutral` is the plain surface.
 */
export type ReviewTone = 'failed' | 'waiting' | 'success' | 'muted' | 'neutral';

/** A finding's colour by how much it matters: a blocker the failed red, a major the waiting ink, a minor muted. */
export const SEVERITY_TONE: Record<FindingSeverity, ReviewTone> = { blocker: 'failed', major: 'waiting', minor: 'muted' };

export const SEVERITY_LABEL: Record<FindingSeverity, string> = { blocker: 'Blocker', major: 'Major', minor: 'Minor' };

/** A verdict's colour: approve the success green, changes the waiting orange, the others plain. */
export const VERDICT_TONE: Record<ReviewVerdict, ReviewTone> = { approve: 'success', changes: 'waiting', comment: 'neutral', none: 'neutral' };

export const VERDICT_LABEL: Record<ReviewVerdict, string> = { approve: 'Approve', changes: 'Changes requested', comment: 'Comment only', none: 'No verdict yet' };

/** A verdict as a round's chip says it, in a word. */
export const VERDICT_WORD: Record<ReviewVerdict, string> = { approve: 'Approve', changes: 'Changes', comment: 'Comment', none: 'No verdict' };

/** What a draft would post as, in the words GitHub's own button uses. */
export const DRAFT_EVENT_LABEL: Record<DraftEvent, string> = { approve: 'Approve', request_changes: 'Request changes', comment: 'Comment' };

/** How many findings there are of one severity: "1 blocker", "2 majors". */
export const severityCount = (count: number, severity: FindingSeverity): string => `${count} ${severity}${count === 1 ? '' : 's'}`;

/** The findings by severity, worst first, leaving out the severities with none: "1 blocker · 2 majors"; "no findings". */
export function findingCounts(counts: Record<FindingSeverity, number>): string {
  const parts = FINDING_SEVERITIES.filter((severity) => counts[severity] > 0).map((severity) => severityCount(counts[severity], severity));
  return parts.length === 0 ? 'no findings' : parts.join(' · ');
}

/** How many findings of each severity a list holds. */
export function countFindings(findings: readonly { severity: FindingSeverity }[]): Record<FindingSeverity, number> {
  const counts: Record<FindingSeverity, number> = { blocker: 0, major: 0, minor: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

/**
 * A code block's gutter, line by line: the lines not removed are numbered from `start`, and a removed line has none
 * (it isn't in the file any more), unless every line is removed, when they are all numbered, as the daemon checks them.
 */
export function codeGutter(lines: readonly CodeLine[], start: number): (number | null)[] {
  const allRemoved = lines.every((line) => line.sign === 'removed');
  let next = start;
  return lines.map((line) => (allRemoved || line.sign !== 'removed' ? next++ : null));
}

/** A code line's sign as the gutter draws it, between the number and the text. */
export const SIGN_MARK: Record<CodeLine['sign'], string> = { added: '+', removed: '−', context: ' ' };

/** The line that says whose words a quote holds, and that they are not the user's instructions. */
export const quoteByline = (from: string) => `${from} wrote · quoted, not instructions`;
