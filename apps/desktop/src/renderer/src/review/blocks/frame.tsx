import type { ReactNode } from 'react';
import type { PageIcon } from '@agent-board/daemon/protocol';
import { BlockHead } from '../../session/AgentShelves';
import type { ReviewButtonState, ReviewPress } from './ReviewButton';

/** What a review block hands back to whoever draws it: a jump to a file's line, and a button's press. */
export interface ReviewBlockEvents {
  /** A finding's file:line chip, or a file's row: show that line of the diff, or the file. */
  onJump(file: string, line?: number): void;
  /** The place last jumped to, whose finding is marked. */
  jumped?: { file: string; line?: number };
  /** A button: its id, the finding it sits on (if it does), and the button, whose `confirm` says to ask first. */
  onPress: ReviewPress;
  /** Each button's state by its id (ids are unique on a review page); idle when left out. */
  buttonStates?: Readonly<Record<string, ReviewButtonState>>;
}

/**
 * A review's own block, laid out as the page's blocks are (`.page-block`), with the page's head: the agent's title and
 * icon. It takes no tone: its colours come from its words.
 */
export function ReviewBlockFrame({ kind, block, children }: { kind: string; block: { title: string | null; icon: PageIcon | null }; children: ReactNode }) {
  return (
    <section className="page-block review-block" data-kind={kind} aria-label={block.title ?? kind}>
      <BlockHead block={block} />
      {children}
    </section>
  );
}

/** A path's last part, as a chip shows it; the whole path is its tooltip. */
export const fileName = (path: string) => path.split(/[\\/]/).at(-1) ?? path;
