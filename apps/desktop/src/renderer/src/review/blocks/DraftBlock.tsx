import type { ReviewBlock } from '@agent-board/daemon/protocol';
import { fileName, ReviewBlockFrame } from './frame';
import { DRAFT_EVENT_LABEL } from './review-words';

type DraftData = Extract<ReviewBlock, { kind: 'draft' }>;

/** Exactly what would be posted: the event, the body and each inline comment, as plain text. The app never posts it. */
export function DraftBlock({ block }: { block: DraftData }) {
  const count = block.comments.length;
  return (
    <ReviewBlockFrame kind="draft" block={block}>
      <div className="review-block-draft">
        <p className="review-block-draft-head">
          <strong>{DRAFT_EVENT_LABEL[block.event]}</strong> · {count === 0 ? 'no inline comments' : `${count} inline comment${count === 1 ? '' : 's'}`}
        </p>
        {block.body !== null && <p className="review-block-draft-body">{block.body}</p>}
        {count > 0 && (
          <ul className="review-block-draft-comments">
            {block.comments.map((comment, index) => (
              <li key={index}>
                <span className="review-block-draft-where" title={comment.file}>
                  + {fileName(comment.file)}:{comment.line}
                </span>
                <span className="review-block-draft-comment">{comment.body}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </ReviewBlockFrame>
  );
}
