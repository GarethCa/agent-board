import { useContext, useEffect, useRef, useState } from 'react';
import { GitMerge, Pause, Play, Square } from 'lucide-react';
import type { Agent } from '@agent-board/daemon/protocol';
import { humanStatus } from '@agent-board/daemon/human-status';
import { keyText, pressed } from '../../keys/registry';
import { useNeedsYouShows } from '../../needs-you-setting';
import { Button, useToast } from '../../ui';
import { errorMessage } from '../../../../shared/errors';
import { wakeFromWindow } from '../../windows/pop-out-actions';
import { PAUSE_HINT, wakeAct, wakeLabel } from '../paused';
import { TileActionsContext } from '../tile';
import { nowActions, pauseFromHeader, wakeFromHeader } from './now-action';

/**
 * The header's buttons for what the agent is doing now (`nowActions`): Stop (⌘.) while a turn is under way, Wake whenever its
 * tile's Wake would wake it (paused, stopped by a restart, done or exited), else Pause at its prompt once its turn has
 * ended, then a huddle's Merge once its pull request is ready (`onMerge`, which opens it to merge there).
 */
export function NowAction({ agent, placement, onMerge }: { agent: Agent; placement: 'board' | 'own-window'; onMerge?: (() => void) | undefined }) {
  const toast = useToast();
  // On the board, Wake and Pause are the tile's own; in its own window, Wake is the bar's, where a busy shell asks with the board's confirm.
  const { wakeAgent, pauseAgent } = useContext(TileActionsContext);
  const wake = () => wakeFromHeader(agent, placement, { boardWake: wakeAgent, windowWake: (sessionId) => wakeFromWindow(window.agentBoard, sessionId) });
  const act = wakeAct(agent);
  const wakeWords = act === undefined ? undefined : wakeLabel(act);
  const [busy, setBusy] = useState(false);
  const shows = useNeedsYouShows();
  const actions = nowActions(agent, { status: humanStatus(agent, shows).status, merge: onMerge !== undefined });
  const working = actions.includes('stop');
  const run = (what: string, call: () => Promise<unknown>) => {
    setBusy(true);
    call()
      .catch((failure: unknown) => toast.show({ tone: 'error', message: `Could not ${what}: ${errorMessage(failure)}` }))
      .finally(() => setBusy(false));
  };
  const pause = () => pauseFromHeader(agent.sessionId, placement, { boardPause: pauseAgent, windowPause: (sessionId) => window.agentBoard.agents.pause(sessionId) });
  const stop = useRef(() => {});
  stop.current = () => run('stop its step', () => window.agentBoard.agents.interrupt(agent.sessionId));
  // ⌘. while it works, wherever the focus is in the window, before the terminal takes it.
  useEffect(() => {
    if (!working) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pressed('window.stopStep', event)) return;
      event.preventDefault();
      event.stopPropagation();
      stop.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [working]);
  return actions.map((action) =>
    action === 'stop' ? (
      <Button key={action} size="sm" icon={<Square />} loading={busy} onClick={() => stop.current()} tooltip={`Stop what it is doing now; it keeps its conversation  ${keyText('window.stopStep')}`}>
        <span className="agent-popup-work-word">Stop</span>
      </Button>
    ) : action === 'pause' ? (
      <Button key={action} size="sm" icon={<Pause />} loading={busy} onClick={() => run('pause it', pause)} tooltip={PAUSE_HINT}>
        <span className="agent-popup-work-word">Pause</span>
      </Button>
    ) : action === 'wake' ? (
      <Button key={action} size="sm" icon={<Play />} loading={busy} onClick={() => run('wake it', wake)} tooltip={wakeWords?.hint}>
        <span className="agent-popup-work-word">{wakeWords?.label ?? 'Wake'}</span>
      </Button>
    ) : (
      <Button key={action} size="sm" variant="primary" className="agent-popup-merge" icon={<GitMerge />} data-testid="agent-popup-merge" title="Open its pull request, to merge it there" onClick={onMerge}>
        <span className="agent-popup-work-word">Merge</span>
      </Button>
    ),
  );
}
