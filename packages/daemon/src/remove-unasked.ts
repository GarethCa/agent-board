/**
 * The rule an agent's remove of an agent it did not start follows: it asks no one when nothing would be lost. The agent
 * is finished (this module), and its worktree and branch hold nothing unsaved (`unsavedWork`, which the daemon checks
 * itself, never on the remover's word). Anything else asks the user, with the reason.
 */
import { waitsOnUser, type Agent } from './protocol.ts';

/** The live states an agent may rest in at its prompt with its turn over; `waiting` only as `prompt.waitsAtPrompt` says. */
const AT_REST = new Set<Agent['state']>(['idle', 'waiting', 'done']);

/** What only the agents' live state knows of an agent's prompt. */
export interface PromptNow {
  /** The user is typing at its prompt, which a remove loses. */
  userTyping: boolean;
  /**
   * It went `waiting` from `idle`, its turn over, so rests at its prompt asking nothing. Any other `waiting` (a dialog
   * of the harness's own up, a question of its own, a turn that failed) waits on the user.
   */
  waitsAtPrompt: boolean;
}

/**
 * Why `agent` is not finished, for a remove that asks no one, or undefined if it is: it has ended, or it rests at its
 * prompt, its turn over, asking the user nothing. Not finished either: one ended to carry on (paused, or stopped by a
 * restart), one a restart cut off mid-turn, one with a schedule to run again, and the Captain.
 */
export function unfinishedWhy(
  agent: Pick<Agent, 'state' | 'endedAt' | 'permissions' | 'ask' | 'removeAsk' | 'plan' | 'master' | 'cutOffMidTurn' | 'schedule'>,
  prompt: PromptNow,
): string | undefined {
  // The user's one Captain, there to be asked for work between turns: never finished.
  if (agent.master) return 'it is the Captain';
  // Its clock starts it again, ended or not, whatever state it shows meanwhile.
  if (agent.schedule?.enabled === true) return 'it has a schedule to run again';
  if (agent.state === 'hibernated') return 'it is paused, to carry on once woken';
  if (agent.state === 'stopped-by-restart') return 'it was stopped by a restart, to carry on once started again';
  if (agent.endedAt !== null) return undefined;
  if (agent.cutOffMidTurn === true) return 'a restart cut off its turn, which waits for the user to carry on';
  if (agent.state === 'needs-permission' || agent.permissions.length > 0 || waitsOnUser(agent)) return 'it is waiting on the user';
  if (agent.state === 'waiting' && !prompt.waitsAtPrompt) return 'it is waiting on the user';
  if (agent.state === 'on-command') return 'a command it left running still runs';
  if (agent.state === 'rate-limited') return 'it is waiting out its usage limit';
  if (agent.state === 'failed') return 'it stopped on a problem';
  if (agent.state === 'scheduled') return 'it has a schedule to run again';
  if (!AT_REST.has(agent.state)) return 'it is running a turn';
  if (prompt.userTyping) return 'the user is typing at its prompt';
  return undefined;
}
