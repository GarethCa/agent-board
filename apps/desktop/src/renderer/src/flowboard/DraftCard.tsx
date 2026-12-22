// The card beside a draft's lane: a flow an agent made, off until the user keeps it.
import { Sparkles } from 'lucide-react';
import type { IntakeFlow } from '@agent-board/daemon/protocol';
import { Button, SectionLabel } from '../ui';
import type { SaveProblem } from './flow-board-problems';

export interface DraftData extends Record<string, unknown> {
  flow: IntakeFlow;
  /** Why it can't be kept yet, if it can't. */
  blocked: string | undefined;
  onKeep(): void;
  onDiscard(): void;
}

/** Why a draft can't be kept: its last change wasn't saved, for `problem`; undefined when it can. */
export const keepBlocked = (problem: Pick<SaveProblem, 'stepId'> | undefined): string | undefined =>
  problem && (problem.stepId === null ? 'Fix what stops it being saved first' : 'Fix the red step first');

/** A draft an agent made, beside its lane: who drafted it, what it assumed, and keep or discard. */
export function DraftCard({ data }: { data: DraftData }) {
  const { flow, blocked, onKeep, onDiscard } = data;
  const draft = flow.draft!;
  return (
    <div className="flow-board-draft" data-testid="flow-board-draft" role="group" aria-label={`Draft of ${flow.name}`}>
      <span className="flow-board-draft-head">
        <Sparkles aria-hidden />
        Draft by {draft.drafter.name}
      </span>
      <p className="flow-board-draft-line">Not live yet: nothing comes in until you keep it.</p>
      {draft.assumptions.length > 0 && (
        <>
          <SectionLabel as="h4">It assumed</SectionLabel>
          <ul className="flow-board-draft-assumptions">
            {draft.assumptions.map((assumption, index) => (
              <li key={index}>{assumption.text}</li>
            ))}
          </ul>
        </>
      )}
      <span className="flow-board-draft-actions nodrag">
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
