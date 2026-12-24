// The outline round a draft's steps, its banner at the top: a flow an agent made, off until the user keeps it.
import type { ReactNode } from 'react';
import { Sparkles } from 'lucide-react';
import type { IntakeFlow } from '@agent-board/daemon/protocol';
import { Button } from '../ui';
import { DRAFT_LINE } from './flow-board-layout';
import type { SaveProblem } from './flow-board-problems';

export interface Draft {
  flow: IntakeFlow;
  /** Why it can't be kept yet, if it can't. */
  blocked: string | undefined;
  onKeep(): void;
  onDiscard(): void;
}

/** Why a draft can't be kept: its last change wasn't saved, for `problem`; undefined when it can. */
export const keepBlocked = (problem: Pick<SaveProblem, 'stepId'> | undefined): string | undefined =>
  problem && (problem.stepId === null ? 'Fix what stops it being saved first' : 'Fix the red step first');

/** A draft's banner: its name (`children`), what its agent guessed, and keep or discard. */
export function DraftBanner({ draft: { flow, blocked, onKeep, onDiscard }, children }: { draft: Draft; children: ReactNode }) {
  const { drafter, assumptions } = flow.draft!;
  return (
    <div className="flow-board-draft-banner" role="group" aria-label={`Draft of ${flow.name}`}>
      <span className="flow-board-draft-name">
        <Sparkles aria-hidden />
        {children}
      </span>
      <p className="flow-board-draft-line">{DRAFT_LINE}</p>
      {/* A press on these is their own: kept from the banner, where one picks the flow. */}
      {assumptions.length > 0 && (
        <details className="flow-board-draft-guesses nodrag" open onClick={(event) => event.stopPropagation()}>
          <summary>{`${drafter.name} guessed ${assumptions.length} ${assumptions.length === 1 ? 'thing' : 'things'}`}</summary>
          <ul>
            {assumptions.map((assumption, index) => (
              <li key={index}>{assumption.text}</li>
            ))}
          </ul>
        </details>
      )}
      <span className="flow-board-draft-actions nodrag" onClick={(event) => event.stopPropagation()}>
        <Button variant="ghost" size="sm" onClick={onDiscard}>
          Discard
        </Button>
        <Button variant="primary" size="sm" disabled={blocked !== undefined} title={blocked} onClick={onKeep}>
          Keep
        </Button>
      </span>
    </div>
  );
}
