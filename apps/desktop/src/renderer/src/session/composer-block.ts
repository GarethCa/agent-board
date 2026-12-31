import { isOver } from '@agent-board/daemon/board-layout';
import type { Agent } from '@agent-board/daemon/protocol';
import { ipcErrorMessage } from '../../../shared/errors';
import { WAITS_IN_NEEDS_YOU, waitsOnBoard } from '../../../shared/needs-you';
import { clockTime } from '../board/items/agent-note';
import { clockWakes } from '../board/paused';

/** Why the composer can't send, and the action that gets the agent going again. */
export interface ComposerBlock {
  reason: string;
  /** Absent for an ended agent that can't restart, such as a reviewer. */
  action?: 'show-prompt' | 'answer-in-terminal' | 'wake' | 'restart';
}

/**
 * Whether the composer is blocked for `agent`: undefined when it can send. A live agent takes a message in any state
 * but a pending permission prompt or Claude's question dialog, where typed text would answer it; a paused one too, which wakes with it; an
 * ended one takes none.
 */
export function composerBlock(agent: Pick<Agent, 'endedAt' | 'state' | 'reviewOf'> & Partial<Pick<Agent, 'permissions' | 'shellHarness' | 'schedule'>>): ComposerBlock | undefined {
  if (agent.state === 'hibernated') return undefined;
  if (agent.state === 'stopped-by-restart') return { reason: 'Stopped by a restart', action: 'wake' };
  if (isOver(agent)) {
    // Wake starts it again here, carrying on its conversation; a reviewer's round ended with it, and a shell restarts as a shell.
    if (agent.reviewOf !== null || (agent.shellHarness ?? null) !== null) return { reason: 'The agent has ended' };
    const reason = wakesAtText(agent) ?? (agent.state === 'failed' ? 'Stopped on an error. A message, or Wake, starts it again here.' : 'Done. Wake carries on this conversation.');
    return { reason, action: 'restart' };
  }
  // Its terminal shows no prompt to send the user to: only the board asks, until they choose to answer there. Whatever its
  // state: a rate limit or a failure shows over the prompt, and the prompt waits all the same.
  if (agent.permissions?.some(waitsOnBoard) === true) return { reason: `Waiting ${WAITS_IN_NEEDS_YOU}`, action: 'answer-in-terminal' };
  if (agent.state === 'needs-permission') return { reason: 'Waiting on a permission prompt', action: 'show-prompt' };
  // Claude's question dialog is up in its terminal: typed text would land in it, and only it takes the answers.
  if (agent.permissions?.some((prompt) => prompt.questions !== null) === true) return { reason: 'Its questions wait in its terminal', action: 'show-prompt' };
  return undefined;
}

/**
 * Opens a command only the agent's terminal shows: typed at its prompt, for the user to press Enter, and its terminal
 * shown. Undefined, so none is listed, with no terminal to show, no free prompt to type at (one is up over it, it is
 * still starting, a message waits there unsent, or it has ended or sleeps), or files attached, which would be left
 * waiting in the box. Resolves with what to tell the user when the daemon typed nothing, the terminal then left unshown.
 */
export function commandInTerminal(agent: Parameters<typeof composerBlock>[0] & Pick<Agent, 'sessionId' | 'unsent' | 'untypedPrompt' | 'trustFolder'>, attached: boolean, show: (() => void) | undefined): ((command: string) => Promise<string | undefined>) | undefined {
  if (show === undefined || attached || agent.state === 'hibernated' || composerBlock(agent) !== undefined) return undefined;
  if (agent.state === 'starting' || agent.unsent !== null || agent.untypedPrompt !== null || agent.trustFolder !== null) return undefined;
  return async (command) => {
    const typed = await window.agentBoard.agents.typeCommand(agent.sessionId, command).catch((error: unknown) => ({ typed: false as const, reason: ipcErrorMessage(error) }));
    if (!typed.typed) return `${command} wasn't typed: ${typed.reason}.`;
    show();
    return undefined;
  };
}

/**
 * Has the harness ask in its terminal: lets go of each of `prompts` that only the board asks. One may just have been
 * answered or let go elsewhere, so it fails only when none could be.
 */
export async function askInTerminal(prompts: Agent['permissions'], release: (promptId: string) => Promise<unknown>): Promise<void> {
  const released = await Promise.allSettled(prompts.filter(waitsOnBoard).map((prompt) => release(prompt.id)));
  const [failed] = released.filter((result) => result.status === 'rejected');
  if (failed !== undefined && released.every((result) => result.status === 'rejected')) throw failed.reason;
}

/** What the field says of an agent its clock wakes: when it wakes next, and that a message runs it now (its clock keeps its time). */
export function wakesAtText(agent: Pick<Agent, 'state' | 'endedAt'> & Partial<Pick<Agent, 'schedule'>>): string | undefined {
  if (!clockWakes(agent) || agent.schedule?.nextRunAt == null) return undefined;
  return `Wakes at ${clockTime(agent.schedule.nextRunAt)}. A message wakes it now.`;
}
