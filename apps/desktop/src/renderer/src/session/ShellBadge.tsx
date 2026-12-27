import { Circle, CircleCheck, CircleX, Square } from 'lucide-react';
import { WorkflowIcon } from '../workflow-icon';
import type { ToolCall } from './chat';
import { useChatSetting } from './chat-parts';
import { shellTitle, shellWords, type Shell } from './shells';

/** The background shell or workflow a call started, if its state is known. */
export const useCallShell = (id: string): Shell | undefined => useChatSetting().shells?.byCall.get(id);

const ENDED = { finished: CircleCheck, failed: CircleX, stopped: Square, ended: Circle };

/** A shell's state as a mark: a live pulse, or how it ended. */
function ShellMark({ state }: { state: Shell['state'] }) {
  if (state === 'running') return <span className="chat-pulse" aria-hidden />;
  const Icon = ENDED[state];
  return <Icon className="shell-mark" aria-hidden />;
}

/** The mark in a slot as wide for each state, where commands or words line up under each other. */
export const ShellMarkSlot = ({ state }: { state: Shell['state'] }) => (
  <span className="shell-mark-slot">
    <ShellMark state={state} />
  </span>
);

/** What a shell is told by: its command as code, or a workflow's name behind its icon. */
export const ShellTitle = ({ shell }: { shell: Shell }) =>
  shell.kind === 'workflow' ? (
    <>
      <WorkflowIcon className="shell-mark" aria-label="Workflow" />
      <b>{shell.name}</b>
    </>
  ) : (
    <code>{shell.command}</code>
  );

/**
 * How the shell a command left running, or the workflow a call launched, stands, on the call's own line but never inside its button: pressed, it opens
 * the Background card there.
 */
export function ShellBadge({ shell }: { shell: Shell }) {
  const { shells } = useChatSetting();
  return (
    <button
      type="button"
      className="shell-badge"
      data-testid="shell-badge"
      data-state={shell.state}
      aria-expanded={shells?.at === shell.id}
      title={shell.kind === 'workflow' ? 'Show what it is at' : 'Show its last lines'}
      onClick={() => shells?.onPress(shell.id)}
    >
      <ShellMark state={shell.state} />
      {shellWords(shell)}
    </button>
  );
}

/** The shells of calls folded out of sight, each a chip with its command or name beside the summary they are `foldedIn`. */
export function ShellChips({ calls, foldedIn }: { calls: readonly ToolCall[]; foldedIn: string }) {
  const { shells } = useChatSetting();
  const started = calls.flatMap((call) => shells?.byCall.get(call.id) ?? []);
  if (started.length === 0) return null;
  return (
    <span className="shell-chips" data-folded-in={foldedIn}>
      {started.map((shell) => (
        <button
          key={shell.id}
          type="button"
          className="shell-chip"
          data-testid="shell-chip"
          data-state={shell.state}
          data-shell={shell.id}
          aria-expanded={shells?.at === shell.id}
          title={shellTitle(shell)}
          onClick={() => shells?.onPress(shell.id)}
        >
          <ShellMark state={shell.state} />
          <ShellTitle shell={shell} />
          <span>{shellWords(shell)}</span>
        </button>
      ))}
    </span>
  );
}
