import { Check, CircleAlert, CircleDashed, MessageSquare, type LucideIcon } from 'lucide-react';
import type { FindingSeverity, ReviewVerdict } from '@agent-board/daemon/protocol';
import { findingCounts, VERDICT_LABEL, VERDICT_TONE } from './review-words';

const VERDICT_ICON: Record<ReviewVerdict, LucideIcon> = { approve: Check, changes: CircleAlert, comment: MessageSquare, none: CircleDashed };

/** A review page's verdict, set once at its top, with its findings counted by severity at its end. */
export function VerdictBlock({ verdict, findings }: { verdict: ReviewVerdict; findings: Record<FindingSeverity, number> }) {
  const Icon = VERDICT_ICON[verdict];
  return (
    <div className="review-block-verdict" data-tone={VERDICT_TONE[verdict]} data-verdict={verdict}>
      <Icon className="review-block-verdict-icon" aria-hidden />
      <span className="review-block-verdict-label">{VERDICT_LABEL[verdict]}</span>
      <span className="review-block-verdict-counts">{findingCounts(findings)}</span>
    </div>
  );
}
