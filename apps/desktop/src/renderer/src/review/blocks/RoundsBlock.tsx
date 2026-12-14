import type { ReviewBlock } from '@agent-board/daemon/protocol';
import { ReviewBlockFrame } from './frame';
import { findingCounts, VERDICT_TONE, VERDICT_WORD } from './review-words';

type RoundsData = Extract<ReviewBlock, { kind: 'rounds' }>;

/** The review's earlier writes on this pull request, oldest first: each one's round, verdict and findings; the latest stands out. */
export function RoundsBlock({ block }: { block: RoundsData }) {
  return (
    <ReviewBlockFrame kind="rounds" block={block}>
      {block.rounds.length === 0 ? (
        <p className="review-block-rounds-empty">No earlier rounds yet.</p>
      ) : (
        <ol className="review-block-rounds">
          {block.rounds.map((round, index) => (
            <li key={index} className="review-block-round" data-latest={index === block.rounds.length - 1 || undefined}>
              <span className="review-block-round-name">{round.round === null ? '·' : `R${round.round}`}</span>
              <span className="review-block-round-verdict" data-tone={VERDICT_TONE[round.verdict]}>
                {VERDICT_WORD[round.verdict]}
              </span>
              <span className="review-block-round-findings">{findingCounts(round.findings)}</span>
            </li>
          ))}
        </ol>
      )}
    </ReviewBlockFrame>
  );
}
