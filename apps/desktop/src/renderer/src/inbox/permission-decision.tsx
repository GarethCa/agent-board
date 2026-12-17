import { useEffect, useState } from 'react';
import type { Agent, PermissionDecision, PermissionPrompt } from '@agent-board/daemon/protocol';
import { Button } from '../ui';
import { useAction } from '../use-action';
import { permissionSentence, type PermissionSentence } from '../../../shared/permission-sentence';
import { waitsOnBoard } from '../../../shared/needs-you';
import { visibleText } from '../../../shared/visible-text';
import { AnswerKey } from './answer-key';
import { AskedInput, useCutLine } from './AskedInput';

/** How long a prompt that has just shown ignores clicks, so a second click meant for the last one can't answer it unread. */
const ARM_AFTER_MS = 400;

/** What deciding one permission prompt needs, wherever it shows: the pane's card and the Needs-you list alike. */
export interface PermissionDecisionState {
  call: PermissionSentence;
  busy: boolean;
  error: string | undefined;
  /** False for the first moment the prompt shows, while its buttons ignore clicks. */
  armed: boolean;
  /** Whether Allow for this session has no room for its whole rule, so the rule is written out too (`GrantRule`). */
  grantCut: boolean;
  onGrantCut(cut: boolean): void;
  decide(decision: PermissionDecision): void;
  /** Lets the harness ask now rather than when the hold lapses, then `then` shows where it asks. */
  review(then?: () => void): void;
}

/** The decision on one prompt of the agent's: it only relays a click, and never answers on its own. */
export function usePermissionDecision(agent: Agent, prompt: PermissionPrompt): PermissionDecisionState {
  const { busy, error, run } = useAction();
  const [armed, setArmed] = useState(false);
  const [grantCut, setGrantCut] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return {
    call: permissionSentence(prompt),
    busy,
    error,
    armed,
    grantCut,
    onGrantCut: setGrantCut,
    decide: (decision) => run(() => window.agentBoard.agents.decidePermission(agent.sessionId, prompt.id, decision)),
    review: (then) => run(() => window.agentBoard.agents.releasePermission(agent.sessionId, prompt.id), then),
  };
}

/**
 * The buttons a permission prompt's TUI menu has, in its order: Deny, Allow for this session (only where the harness
 * suggested a rule to allow) and Allow once, the primary, trailing. A destructive call has Deny and Review… only, with
 * no Allow and no default; Review… is left out where there is nowhere to show the harness asking (`onReview`).
 * A prompt only the board asks (`waitsOnBoard`) has Answer in the terminal too, which does what Review… does.
 * `compact`, for a list narrower than the pane's card, keeps Deny and Allow once together and puts Allow for this
 * session after them as a quiet button, so a long rule wraps on its own rather than pushing the primary under it.
 * Only the rule in that button shortens, at its end; a card drawing these buttons draws `GrantRule` above them.
 */
export function PermissionButtons({ agent, prompt, state, onReview, compact = false }: { agent: Agent; prompt: PermissionPrompt; state: PermissionDecisionState; onReview?(): void; compact?: boolean }) {
  const { call, busy, armed, decide, review } = state;
  const off = busy || !armed;
  const grant = prompt.sessionGrant !== null && (
    <Button
      size="sm"
      variant={compact ? 'ghost' : 'secondary'}
      className="pane-decision-grant"
      disabled={off}
      title={`Allow ${visibleText(prompt.sessionGrant)} for this session`}
      onClick={() => decide({ behavior: 'allow', scope: 'session' })}
    >
      Allow <ShortRule rule={prompt.sessionGrant} onCut={state.onGrantCut} /> for this session
    </Button>
  );
  const inTerminal = onReview !== undefined && !call.destructive && waitsOnBoard(prompt) && (
    <Button size="sm" variant="ghost" disabled={off} onClick={() => review(onReview)}>
      Answer in the terminal
    </Button>
  );
  return (
    <>
      {!compact && inTerminal}
      <Button size="sm" variant="danger" disabled={off} aria-label={`Deny ${prompt.toolName} for ${agent.name}`} data-answer="2" onClick={() => decide({ behavior: 'deny' })}>
        Deny
        <AnswerKey n={2} />
      </Button>
      {call.destructive ? (
        onReview && (
          <Button size="sm" variant="primary" disabled={off} data-answer="1" onClick={() => review(onReview)}>
            Review…
            <AnswerKey n={1} />
          </Button>
        )
      ) : (
        <>
          {!compact && grant}
          <Button size="sm" variant="primary" disabled={off} data-answer="1" onClick={() => decide({ behavior: 'allow' })}>
            Allow once
            <AnswerKey n={1} />
          </Button>
          {compact && grant}
          {compact && inTerminal}
        </>
      )}
    </>
  );
}

function ShortRule({ rule, onCut }: { rule: string; onCut(cut: boolean): void }) {
  const ref = useCutLine(rule, onCut);
  return (
    <span ref={ref} className="pane-decision-grant-rule">
      {visibleText(rule)}
    </span>
  );
}

/** The whole rule that Allow for this session grants, to read beside it: only where its button has shortened it. */
export function GrantRule({ prompt, state }: { prompt: PermissionPrompt; state: PermissionDecisionState }) {
  if (prompt.sessionGrant === null || state.call.destructive || !state.grantCut) return null;
  return (
    <div className="grant-rule" data-testid="grant-rule">
      <span>Allow for this session covers</span>
      <AskedInput text={prompt.sessionGrant} />
    </div>
  );
}

/** `text` with its first letter lower-cased, to carry on a sentence; the rest, a tool's name or a path, is as it is. */
export const lowerFirst = (text: string): string => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
