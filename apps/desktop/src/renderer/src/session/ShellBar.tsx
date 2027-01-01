import { useContext, useRef, type RefObject } from 'react';
import { FixedNow } from '../inbox/use-now';
import { LiveTime } from './chat-parts';
import type { ChatTheme } from './chat-theme';
import { ShellMarkSlot } from './ShellBadge';
import type { ShellBarWords } from './shells';
import { useLastRead, type WorkflowRuns } from './use-shell-output';
import { phaseNow } from './workflow-words';

export interface ShellBarProps {
  bar: ShellBarWords;
  /** What its workflow is at, when that is all that runs. */
  runs: WorkflowRuns;
  /** Whether the Background card is open over it, which says the rest. */
  open: boolean;
  onPress(): void;
  button: RefObject<HTMLButtonElement | null>;
  chatTheme?: ChatTheme;
}

/** The strip just above the message box while a shell or a workflow runs, or has failed: one button, for the Background card. */
export function ShellBar({ bar, runs, open, onPress, button, chatTheme }: ShellBarProps) {
  const now = useContext(FixedNow) ?? undefined;
  const place = useRef<HTMLDivElement>(null);
  // Open, the card reads it.
  const phase = phaseNow(useLastRead(runs, open ? null : (bar.workflow ?? null), true, place));
  const words = [bar.commands, phase].filter(Boolean).join(' · ');
  const state = bar.failed === undefined ? 'running' : 'failed';
  return (
    <div ref={place} className="shell-bar" data-testid="shell-bar" data-page-theme={chatTheme} data-state={state} data-open={open}>
      <button ref={button} type="button" className="shell-bar-head" aria-expanded={open} title={open ? undefined : words} onClick={onPress}>
        <ShellMarkSlot state={state} />
        <b>
          {bar.running}
          {bar.running && bar.failed && ', '}
          {bar.failed && <span className="shell-bar-failed">{bar.failed}</span>}
        </b>
        <code>{open ? null : words}</code>
        {!open && bar.since !== undefined && (
          <span className="shell-time">
            <LiveTime since={bar.since} now={now} />
          </span>
        )}
        <span className="shell-bar-to">{open ? 'Hide' : 'Show'}</span>
      </button>
    </div>
  );
}
