import type { Agent } from '@agent-board/daemon/protocol';
import { runningWorkflows } from '../states';

/** How long a command has run, as its tile says it: `40 s`, `22 min`, `1 h 05`. */
export function elapsedLabel(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

/** What an agent left running, in one line. */
export interface CommandLine {
  /** The one named: a workflow by its name, a command by its text. */
  text: string;
  workflow: boolean;
  /** How many more run beside it. */
  more: number;
  elapsed: string;
  /** Every one of them, in the same order. */
  all: string[];
}

/**
 * What an agent shows of what it left running, `on-command` or beside a failed turn: its longest-running workflow, else
 * its longest-running command, how long that has run, and how many more run beside it. Undefined while it runs none.
 */
export function commandLine(agent: Pick<Agent, 'commands' | 'workflows'>, now: number): CommandLine | undefined {
  const workflows = runningWorkflows(agent).map(({ name, startedAt }) => ({ text: name, startedAt }));
  const running = [...workflows, ...agent.commands.map(({ command, startedAt }) => ({ text: command, startedAt }))];
  const [first, ...rest] = running;
  if (first === undefined) return undefined;
  return { text: first.text, workflow: workflows.length > 0, more: rest.length, elapsed: elapsedLabel(now - Date.parse(first.startedAt)), all: running.map(({ text }) => text) };
}
