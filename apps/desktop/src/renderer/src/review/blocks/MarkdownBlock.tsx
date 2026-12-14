import type { ReviewBlock } from '@agent-board/daemon/protocol';
import { Markdown } from '../../session/Markdown';
import { ReviewBlockFrame } from './frame';

type MarkdownData = Extract<ReviewBlock, { kind: 'markdown' }>;

/** The agent's explainer, through the chat's Markdown: no raw HTML, only https links, opened as the window says. */
export function MarkdownBlock({ block, onOpenLink }: { block: MarkdownData; onOpenLink(url: string): void }) {
  return (
    <ReviewBlockFrame kind="markdown" block={block}>
      <div className="review-block-markdown">
        <Markdown text={block.text} onOpenLink={onOpenLink} />
      </div>
    </ReviewBlockFrame>
  );
}
