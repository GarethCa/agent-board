// What a review page's chip says on its agent's tile: the verdict and how many findings, that a press was sent, or what
// it came to. Pure, so it is unit-tested.
import { FINDING_SEVERITIES, type ReviewPage } from '@agent-board/daemon/protocol';
import { countFindings, findingCounts, severityCount, VERDICT_LABEL, VERDICT_TONE, VERDICT_WORD, type ReviewTone } from './blocks/review-words';
import { pageFindings, pullRequestOfPage } from './review-page';

export interface ReviewChipFace {
  text: string;
  /** The icon with the text: a press on its way, or whether what it asked for was done. */
  mark: 'sent' | 'done' | 'failed' | undefined;
  /** The verdict's colour, whatever the text says. */
  tone: ReviewTone;
  title: string;
}

/** The review a tile shows, of those its agents wrote: the one written last. */
export function chipPageOf(pages: readonly ReviewPage[] | undefined, sessionIds: readonly string[]): ReviewPage | undefined {
  return (pages ?? []).filter((page) => sessionIds.includes(page.sessionId)).reduce<ReviewPage | undefined>((last, page) => (last === undefined || page.writtenAt > last.writtenAt ? page : last), undefined);
}

export function reviewChip(page: ReviewPage): ReviewChipFace {
  const counts = countFindings(pageFindings(page));
  const word = VERDICT_WORD[page.verdict];
  const face = (text: string, mark: ReviewChipFace['mark'], pressed?: string): ReviewChipFace => ({
    text,
    mark,
    tone: VERDICT_TONE[page.verdict],
    title: `Review of #${pullRequestOfPage(page.pr)?.number ?? page.pr}: ${VERDICT_LABEL[page.verdict]}, ${findingCounts(counts)}.\n${pressed === undefined ? '' : `${pressed}\n`}Open it in a Review tab.`,
  });

  const waiting = page.presses.findLast((press) => press.state === 'sent' || press.state === 'queued');
  if (waiting !== undefined) return face('Sent', 'sent', `“${waiting.label}” is ${waiting.state === 'queued' ? 'queued for' : 'sent to'} the agent.`);

  // An answer given before the review was last written is over, as its button is.
  const answers = page.presses.flatMap(({ label, state, reply }) => (state === 'answered' && reply !== null && reply.at >= page.writtenAt ? [{ label, ...reply }] : []));
  const last = answers.reduce<(typeof answers)[number] | undefined>((latest, answer) => (latest === undefined || answer.at >= latest.at ? answer : latest), undefined);
  if (last !== undefined) {
    // The chip draws its own tick.
    const said = last.text.replace(/\s*[✓✔]\s*$/u, '');
    return face(said === '' ? word : `${word} · ${said}`, last.ok ? 'done' : 'failed', `“${last.label}”: ${last.text}`);
  }

  const worst = FINDING_SEVERITIES.find((severity) => counts[severity] > 0);
  return face(worst === undefined ? word : `${word} · ${severityCount(counts[worst], worst)}`, undefined);
}
