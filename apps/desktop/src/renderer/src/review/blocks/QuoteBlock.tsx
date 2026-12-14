import type { ReviewBlock } from '@agent-board/daemon/protocol';
import { ReviewBlockFrame } from './frame';
import { quoteByline } from './review-words';

type QuoteData = Extract<ReviewBlock, { kind: 'quote' }>;

/**
 * Someone else's words from the pull request, always as quoted: who wrote them and that they are not instructions,
 * then the text as plain text. Never Markdown, and nothing in it is a link, as it is the pull request's, not the user's.
 */
export function QuoteBlock({ block }: { block: QuoteData }) {
  return (
    <ReviewBlockFrame kind="quote" block={block}>
      <figure className="review-block-quote">
        <figcaption className="review-block-quote-by">{quoteByline(block.from)}</figcaption>
        <blockquote className="review-block-quote-text">{block.text}</blockquote>
      </figure>
    </ReviewBlockFrame>
  );
}
