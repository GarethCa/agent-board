import type { Agent } from '@agent-board/daemon/protocol';
import { stateLabel } from '../states';
import { endedShellLabel } from './RestartAgent';
import type { PaneStatus } from './TerminalPane';

/** A pane's state in words: its agent's own, where it is one's. */
export function statusText({ state, ended, problem }: PaneStatus, agent: Agent | undefined): string {
  switch (state) {
    case 'attaching':
      return 'attaching…';
    case 'attached':
      if (agent?.shellSessionId != null) return endedShellLabel(agent);
      return agent ? stateLabel(agent) : 'running';
    case 'exited':
      // An agent's own state says how it went: a stop and a clean exit are both just ended.
      if (agent?.state === 'hibernated') return 'paused';
      if (agent?.state === 'done') return 'ended';
      if (agent?.state === 'stopped-by-restart' || ended?.stoppedByRestart) return 'stopped by a restart';
      return `exited${ended?.exitCode == null ? '' : ` (${ended.exitCode})`}`;
    case 'detached':
      return 'lost connection to the daemon';
    case 'unavailable':
      return `could not open the session: ${problem}`;
  }
}

/** Whether a pane shows no running session: it ended, could not be opened, or lost the daemon. */
export const paneAmiss = ({ state }: Pick<PaneStatus, 'state'>): boolean => state === 'exited' || state === 'detached' || state === 'unavailable';
