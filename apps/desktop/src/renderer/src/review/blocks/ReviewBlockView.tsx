import type { Agent, ReviewBlock } from '@agent-board/daemon/protocol';
import { Block, type ShelfActions } from '../../session/AgentShelves';
import { CodeBlock } from './CodeBlock';
import { DraftBlock } from './DraftBlock';
import { FilesBlock } from './FilesBlock';
import { FindingsBlock } from './FindingsBlock';
import type { ReviewBlockEvents } from './frame';
import { MarkdownBlock } from './MarkdownBlock';
import { QuoteBlock } from './QuoteBlock';
import { RoundsBlock } from './RoundsBlock';

/**
 * One block of a review page's tab: a review's own by its kind, or one of the page's six, drawn as the page draws it
 * (without the robot mark, as the whole review is the agent's).
 */
export function ReviewBlockView({ block, agent, actions, ...events }: { block: ReviewBlock; agent: Agent; actions: ShelfActions } & ReviewBlockEvents) {
  switch (block.kind) {
    case 'markdown':
      return <MarkdownBlock block={block} onOpenLink={actions.openWeb} />;
    case 'findings':
      return <FindingsBlock block={block} {...events} />;
    case 'code':
      return <CodeBlock block={block} />;
    case 'files':
      return <FilesBlock block={block} onJump={events.onJump} />;
    case 'quote':
      return <QuoteBlock block={block} />;
    case 'draft':
      return <DraftBlock block={block} />;
    case 'rounds':
      return <RoundsBlock block={block} />;
    default:
      return <Block block={block} actions={actions} agent={agent} mark={false} />;
  }
}
