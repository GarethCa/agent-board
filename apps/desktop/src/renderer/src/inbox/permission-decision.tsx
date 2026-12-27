import { useEffect, useState } from 'react';
import type { Agent, PermissionDecision, PermissionPrompt } from '@agent-board/daemon/protocol';
import { useAction } from '../use-action';

/** How long a prompt that has just shown ignores clicks, so a second click meant for the last one can't answer it unread. */
const ARM_AFTER_MS = 400;

/** What deciding one permission prompt needs. */
interface PermissionDecisionState {
  busy: boolean;
  error: string | undefined;
  /** False for the first moment the prompt shows, while its buttons ignore clicks. */
  armed: boolean;
  decide(decision: PermissionDecision): void;
}

/** The decision on one prompt of the agent's: it only relays a click, and never answers on its own. */
export function usePermissionDecision(agent: Agent, prompt: PermissionPrompt): PermissionDecisionState {
  const { busy, error, run } = useAction();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return {
    busy,
    error,
    armed,
    decide: (decision) => run(() => window.agentBoard.agents.decidePermission(agent.sessionId, prompt.id, decision)),
  };
}
