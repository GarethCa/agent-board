import type { Finding, ReviewBlock } from '@agent-board/daemon/protocol';
import { fileName, ReviewBlockFrame, type ReviewBlockEvents } from './frame';
import { ReviewButtons } from './ReviewButton';
import { SEVERITY_TONE } from './review-words';

type FindingsData = Extract<ReviewBlock, { kind: 'findings' }>;

/** A finding's severity as a small tag, in the board's colour for it. */
function SeverityTag({ severity }: { severity: Finding['severity'] }) {
  return (
    <span className="review-block-severity" data-tone={SEVERITY_TONE[severity]}>
      {severity}
    </span>
  );
}

/** What a review found, each with its severity, its file and line (a chip that jumps to the diff), why, its code and its buttons. */
export function FindingsBlock({ block, jumped, onJump, onPress, buttonStates }: { block: FindingsData } & ReviewBlockEvents) {
  return (
    <ReviewBlockFrame kind="findings" block={block}>
      <ul className="review-block-findings">
        {block.items.map((finding) => (
          <li key={finding.id} className="review-block-finding" data-severity={finding.severity} data-jumped={(jumped?.file === finding.file && jumped.line === finding.line) || undefined}>
            <p className="review-block-finding-head">
              <SeverityTag severity={finding.severity} />
              <strong className="review-block-finding-title">{finding.title}</strong>
              <button type="button" className="review-block-chip" title={`Show ${finding.file}:${finding.line} in the diff`} onClick={() => onJump(finding.file, finding.line)}>
                {fileName(finding.file)}:{finding.line} →
              </button>
            </p>
            <p className="review-block-finding-why">{finding.why}</p>
            {finding.code !== null && <pre className="review-block-finding-code">{finding.code}</pre>}
            <ReviewButtons buttons={finding.buttons} states={buttonStates} findingId={finding.id} onPress={onPress} />
          </li>
        ))}
      </ul>
    </ReviewBlockFrame>
  );
}
