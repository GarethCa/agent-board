import type { ReviewBlock } from '@agent-board/daemon/protocol';
import { ReviewBlockFrame } from './frame';

type FilesData = Extract<ReviewBlock, { kind: 'files' }>;

/** The files a pull request touches, each with the lines it gains and loses and the agent's note on it. */
export function FilesBlock({ block }: { block: FilesData }) {
  return (
    <ReviewBlockFrame kind="files" block={block}>
      <ul className="review-block-files">
        {block.rows.map((row, index) => (
          <li key={index} className="review-block-file">
            <span className="review-block-file-path" title={row.path}>
              {row.path}
            </span>
            <span className="review-block-file-size">
              <span className="review-block-added">+{row.added}</span> <span className="review-block-removed">−{row.removed}</span>
            </span>
            {row.note !== null && <span className="review-block-file-note">{row.note}</span>}
          </li>
        ))}
      </ul>
    </ReviewBlockFrame>
  );
}
