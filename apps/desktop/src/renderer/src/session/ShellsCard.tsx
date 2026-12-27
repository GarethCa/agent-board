import { useContext, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { CornerDownRight, Timer } from 'lucide-react';
import type { ShellOutput } from '@agent-board/daemon/protocol';
import { scrollToShow } from '../board/items/card-size';
import { FixedNow } from '../inbox/use-now';
import { CloseButton, IconButton } from '../ui';
import { duration } from './chat';
import { LiveTime } from './chat-parts';
import { ShellMarkSlot, ShellTitle } from './ShellBadge';
import { shellTitle, type CommandShell, type Shell } from './shells';
import type { ShellFocus } from './use-shell-focus';
import { useLastRead, type ShellOutputs, type WorkflowRuns } from './use-shell-output';
import { WorkflowBody } from './WorkflowBody';

/** How many last lines show: of the only shell listed, and of one of several. The styles limit the rows they wrap to. */
const LINES_ALONE = 6;
const LINES_EACH = 3;

export interface ShellsCardProps {
  outputs: ShellOutputs;
  runs: WorkflowRuns;
  /** The workflows and shells it lists, in order. */
  shells: Shell[];
  /** The one it is open at: the only one whose last lines show, or in the sidebar the one scrolled to. */
  at: string | undefined;
  focus: ShellFocus;
  /** Opens a shell's lines, or closes them. Without it every shell's show, and a row is no button. */
  onRow?(id: string): void;
  onClose(): void;
  /** Shows a shell's command in the chat. */
  onShow(id: string): void;
}

/**
 * What an agent runs in the background: each workflow with its phases, each shell with how it stands. One at a time shows
 * the rest, a shell's last lines or a workflow's agents, and in the sidebar all do. Escape in it closes it alone.
 */
export function ShellsCard({ outputs, runs, shells, at, focus, onRow, onClose, onShow }: ShellsCardProps) {
  const inShelf = onRow === undefined;
  useLayoutEffect(() => {
    // Opened, from the shelf's top: the card is the first thing there, under the status line.
    const shelf = inShelf && shelfOf(focus.card.current);
    if (shelf) shelf.scrollTop = 0;
  }, [inShelf, focus]);
  useLayoutEffect(() => {
    if (inShelf) showRow(focus.card.current?.querySelector('[data-at]'));
  }, [inShelf, at, focus]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };
  return (
    <section ref={focus.card} className="page-block shell-card" data-testid="shells-card" aria-label="Background" tabIndex={-1} onKeyDown={onKeyDown} onFocus={focus.onFocus} onBlur={focus.onBlur}>
      <header className="shell-card-head">
        <span className="page-label">
          <Timer aria-hidden />
          Background
        </span>
        <CloseButton size="xs" onClick={onClose} />
      </header>
      <div className="shell-card-list">
        {shells.map((shell) => (
          <div key={shell.id} className="shell-card-one" data-testid="shell-card-one" data-state={shell.state} data-open={inShelf || shell.id === at} data-at={shell.id === at || undefined}>
            <div className="shell-row">
              {inShelf ? (
                <div className="shell-row-line" title={shellTitle(shell)}>
                  <ShellRow shell={shell} />
                </div>
              ) : (
                <button type="button" className="shell-row-line" aria-expanded={shell.id === at} title={shellTitle(shell)} onClick={() => onRow(shell.id)}>
                  <ShellRow shell={shell} />
                </button>
              )}
              {shell.inChat && <IconButton icon={<CornerDownRight />} size="sm" aria-label="Show in chat" onClick={() => onShow(shell.id)} />}
            </div>
            {shell.kind === 'workflow' ? (
              <WorkflowBody runs={runs} workflow={shell} open={inShelf || shell.id === at} />
            ) : (
              (inShelf || shell.id === at) && <ShellTail outputs={outputs} shell={shell} alone={shells.length === 1} />
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

const shelfOf = (element: HTMLElement | null | undefined) => element?.closest<HTMLElement>('.agent-shelves-body');

/** Scrolls the sidebar's shelf, and nothing round it, as little as brings a shell into view. */
function showRow(row: HTMLElement | null | undefined): void {
  const shelf = shelfOf(row);
  if (!row || !shelf) return;
  const box = shelf.getBoundingClientRect();
  // On screen the board's zoom scales it; scrollTop is in its own pixels.
  const scale = box.height / shelf.offsetHeight || 1;
  const top = (row.getBoundingClientRect().top - box.top) / scale + shelf.scrollTop;
  shelf.scrollTop = scrollToShow(shelf, { top, bottom: top + row.offsetHeight });
}

/** A shell's mark, its command or name, and its time or ending. */
function ShellRow({ shell }: { shell: Shell }) {
  return (
    <>
      <ShellMarkSlot state={shell.state} />
      <ShellTitle shell={shell} />
      <span className="visually-hidden">{stateFor(shell)}</span>
      <ShellTime shell={shell} />
    </>
  );
}

/** What leads a row's time or ending for a screen reader, as the mark that shows the state has no words. */
function stateFor(shell: Shell): string {
  if (shell.state === 'running') return ', running ';
  if (shell.state === 'finished' && shell.ms !== undefined) return ', finished in ';
  return exitOf(shell) === undefined ? ', ' : ', failed, ';
}

/** How long a shell has run or took, or how it ended when that says more. */
function ShellTime({ shell }: { shell: Shell }) {
  const now = useContext(FixedNow) ?? undefined;
  if (shell.state === 'running') {
    return <span className="shell-time">{shell.since !== undefined && <LiveTime since={shell.since} now={now} />}</span>;
  }
  if (shell.state === 'finished' && shell.ms !== undefined) return <span className="shell-time">{duration(shell.ms)}</span>;
  const exit = exitOf(shell);
  return <span className="shell-said">{exit === undefined ? shell.state : `exit ${exit}`}</span>;
}

const exitOf = (shell: Shell) => (shell.kind === 'shell' && shell.state === 'failed' ? shell.exitCode : undefined);

/** A shell's last lines, read only while they are in view. */
function ShellTail({ outputs, shell, alone }: { outputs: ShellOutputs; shell: CommandShell; alone: boolean }) {
  const place = useRef<HTMLDivElement>(null);
  const running = shell.state === 'running';
  const output = useLastRead(outputs, shell.toolUseId, running, place);
  return (
    <div ref={place} className="shell-card-tail">
      <ShellLines output={output} alone={alone} running={running} />
    </div>
  );
}

/** The last lines as plain text: a shell can print anything, so nothing in them is a link or markup. */
export function ShellLines({ output, alone, running }: { output: ShellOutput | undefined; alone: boolean; running: boolean }) {
  if (output?.status === 'ok' && output.lines.length > 0) {
    return (
      <pre className="shell-card-out" data-testid="shell-lines" data-alone={alone} aria-label="Last lines of output">
        <span className="shell-card-rows">{output.lines.slice(alone ? -LINES_ALONE : -LINES_EACH).join('\n')}</span>
      </pre>
    );
  }
  return (
    <p className="shell-card-none" data-testid="shell-lines">
      {output && noLines(output, running)}
    </p>
  );
}

/** Why there is no line to show. A last line too long to read gives none either, so it never says nothing was printed. */
function noLines({ status }: ShellOutput, running: boolean): string {
  if (status === 'gone') return 'Its output is no longer kept';
  if (status === 'unreadable') return "Its output can't be shown";
  return running ? 'No line to show yet' : 'No line to show';
}
