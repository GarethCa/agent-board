import type { ReviewBlock } from '@agent-board/daemon/protocol';
import { fileName, ReviewBlockFrame } from './frame';
import { codeGutter, SIGN_MARK } from './review-words';

type CodeData = Extract<ReviewBlock, { kind: 'code' }>;

/** An excerpt of the diff: its file and lines in the head, then each line with its number, its sign and its row's colour. */
export function CodeBlock({ block }: { block: CodeData }) {
  const gutter = codeGutter(block.lines, block.start);
  return (
    <ReviewBlockFrame kind="code" block={block}>
      <div className="review-block-code">
        <p className="review-block-code-head" title={block.file}>
          {fileName(block.file)} · {block.start === block.end ? block.start : `${block.start}–${block.end}`}
        </p>
        <pre className="review-block-code-lines">
          {block.lines.map((line, index) => (
            <span key={index} className="review-block-code-line" data-sign={line.sign}>
              <span className="review-block-code-number" aria-hidden>
                {gutter[index] ?? ''}
              </span>
              <span className="review-block-code-sign" aria-hidden>
                {SIGN_MARK[line.sign]}
              </span>
              <span className="visually-hidden review-block-code-said">{line.sign === 'added' ? 'added: ' : line.sign === 'removed' ? 'removed: ' : ''}</span>
              {line.text}
              {'\n'}
            </span>
          ))}
        </pre>
      </div>
    </ReviewBlockFrame>
  );
}
