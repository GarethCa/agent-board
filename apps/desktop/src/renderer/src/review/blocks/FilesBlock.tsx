import type { ReviewBlock } from '@agent-board/daemon/protocol';
import { ReviewBlockFrame, type ReviewBlockEvents } from './frame';

type FilesData = Extract<ReviewBlock, { kind: 'files' }>;

/** The files a pull request touches, each with the lines it gains and loses and the agent's note on it. A file's name jumps to its diff. */
export function FilesBlock({ block, onJump }: { block: FilesData } & Pick<ReviewBlockEvents, 'onJump'>) {
  return (
    <ReviewBlockFrame kind="files" block={block}>
      <ul className="review-block-files">
        {block.rows.map((row, index) => (
          <li key={index} className="review-block-file">
            <button type="button" className="review-block-file-path" title={`Show ${row.path} in the diff`} onClick={() => onJump(row.path)}>
              {row.path}
            </button>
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
