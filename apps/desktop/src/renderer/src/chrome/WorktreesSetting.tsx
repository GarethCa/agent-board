import { useEffect, useState } from 'react';
import type { WorktreeUsage } from '@agent-board/daemon/protocol';
import { Hint, Readout, Switch } from '../ui';
import { diskText, usageText } from './worktree-usage';
import { useDaemonSettings } from '../followed-setting';

type OnError = (action: string) => (error: unknown) => void;

/** How often it asks again while the worktrees are being measured. */
const MEASURING_POLL_MS = 1000;

/**
 * Whether an ended agent's worktree is removed once its pull request has merged and nothing in it is unsaved;
 * the disk the agents' worktrees take; the merged ones still there, each with why; and the last ones removed.
 */
export function WorktreesSetting({ onError }: { onError: OnError }) {
  const on = useDaemonSettings(onError, 'read the worktree setting')?.cleanUpWorktrees;
  const [usage, setUsage] = useState<WorktreeUsage>();

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    const ask = () =>
      window.agentBoard.agents.worktreeUsage().then((now) => {
        if (gone) return;
        setUsage(now);
        if (now.measuring) timer = setTimeout(ask, MEASURING_POLL_MS);
      }, onError('measure the worktrees'));
    void ask();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [onError]);

  return (
    <>
      <Switch
        label="Clean up merged worktrees"
        checked={on ?? false}
        disabled={on === undefined}
        data-testid="clean-up-worktrees"
        onChange={(event) =>
          void window.agentBoard.flowEdges
            .setSettings({ cleanUpWorktrees: event.target.checked })
            .catch(onError('change the worktree setting'))
        }
      />
      <Hint>
        Once an agent has ended and its pull request has merged, its worktree is removed, build output and all. Its tile and branch stay. One with
        uncommitted files or commits of its own, or that something still uses, is kept.
      </Hint>
      <Readout label="Disk used by worktrees" data-testid="worktree-usage">
        {usage === undefined ? 'Measuring…' : usageText(usage)}
      </Readout>
      {usage?.kept.map((each) => (
        <Readout
          key={each.sessionId}
          label={`Left over: ${each.name}`}
          data-testid="worktree-kept"
          end={each.bytes === null ? undefined : <span>{diskText(each.bytes)}</span>}
          hint={each.worktree}
        >
          {each.why}
        </Readout>
      ))}
      {usage?.cleaned.map((each) => (
        <Readout
          key={each.sessionId}
          label={`Cleaned up: ${each.name}`}
          data-testid="worktree-cleaned"
          hint={each.keptIn === null ? undefined : `Its handover and reviews are in ${each.keptIn}`}
        >
          {new Date(each.at).toLocaleString()}
        </Readout>
      ))}
    </>
  );
}
