import { useCallback, useContext, useRef, type RefCallback } from 'react';
import { Check, RotateCcw, Trash2, X } from 'lucide-react';
import type { Agent, Harness, StartStep } from '@agent-board/daemon/protocol';
import { HARNESSES } from '../harness';
import { useSimplified } from '../design';
import { Button, EditableName, IconButton, RenameButton, Spinner, StatusPill, Tag } from '../ui';
import { HarnessMark } from './HarnessMark';
import { StatusMark } from './StatusMark';
import { modelLabel } from './AgentSetup';
import { TileActionsContext } from './tile';
import { TileHead } from './tile-parts';
import { useTileRename } from './use-tile-rename';
import type { ShownStart } from './use-agent-starts';

/** A step of a start as its tile lists it: what it is doing, or did, or failed at. */
export interface StepLine {
  state: StartStep['state'];
  text: string;
}

/** What a start's step reads on its tile: "creating worktree…", then "worktree fix-the-tests". */
export function stepLine(step: StartStep, harness: Harness): StepLine {
  const name = HARNESSES[harness].label;
  const text = {
    issue: { now: 'reading the issue…', done: `issue ${step.detail ?? ''}`.trim(), failed: 'reading the issue' },
    worktree: { now: 'creating worktree…', done: `worktree ${step.detail ?? ''}`.trim(), failed: 'creating worktree' },
    launch: { now: `starting ${name}…`, done: `${name} started`, failed: `couldn't start ${name}` },
  }[step.kind][step.state];
  return { state: step.state, text };
}

/**
 * The steps a started agent's tile lists until its session's first hook: its worktree made (none for a folder it was
 * put in), then its harness starting, or how it exited before it came up.
 */
export function agentStartLines(agent: Agent): StepLine[] {
  const lines: StepLine[] = [];
  if (agent.ownsWorktree) lines.push({ state: 'done', text: `worktree ${agent.branch || agent.worktree.split('/').at(-1)}` });
  if (agent.startup?.failed === true) {
    lines.push({ state: 'failed', text: `${agent.harness} exited${agent.exitCode === null ? '' : ` (code ${agent.exitCode})`}` });
  } else {
    lines.push(stepLine({ kind: 'launch', state: 'now', detail: null }, agent.harness));
  }
  return lines;
}

/** Where a start tile's footer is, and where the rows above it end: page y, as `getBoundingClientRect` reads them. */
export interface SpareRoom {
  /** The footer, the tile's last row: none when the tile has no footer. */
  footer: { top: number; bottom: number } | undefined;
  /** The bottom of the tile less its padding. */
  inside: number;
  /** The lowest bottom of the steps and the rows beside them (the error under them), drawn past their box or not. */
  above: number;
}

/**
 * Whether a start's done steps leave its footer no room: the footer ends past the tile's padding, or the rows above it
 * run down onto it (on an agent's tile, what it said keeps its size and its rows spill out of it, over the buttons).
 * With no footer there is nothing to make room for, so they stay.
 */
export function spareOverflows({ footer, inside, above }: SpareRoom): boolean {
  if (footer === undefined) return false;
  return footer.bottom > inside + 0.5 || above > footer.top + 0.5;
}

/**
 * A ref for a start's steps that drops the ones done (`data-spare`) when the tile has no room for them: the failed step and
 * the error under it matter more. It measures with them all showing, whenever the tile or a part of it changes size, and
 * again whenever the steps change (`key`), as when a start fails.
 */
function useSpareSteps(key: string): RefCallback<HTMLElement> {
  const observer = useRef<ResizeObserver | undefined>(undefined);
  return useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = undefined;
    // The tile itself, not the steps' parent: on an agent's tile the steps sit inside what it said, its footer outside.
    const tile = element?.closest<HTMLElement>('.hybrid-tile') ?? element?.parentElement;
    if (element === null || tile === null || tile === undefined) return;
    const spare = [...element.querySelectorAll<HTMLElement>('[data-spare]')];
    if (spare.length === 0) return;
    const fit = () => {
      // Not drawn (its page hidden): every size reads 0, so keep the last fit; showing it again resizes it, and it fits then.
      if (tile.getClientRects().length === 0) return;
      for (const row of spare) row.style.display = '';
      const foot = tile.querySelector(':scope > :is(.hybrid-tile-footer, .calm-tile-foot)');
      const footer = foot?.getBoundingClientRect();
      const inside = tile.getBoundingClientRect().bottom - parseFloat(getComputedStyle(tile).paddingBottom);
      const rows = [...(element.parentElement?.children ?? [element])].filter((row) => row !== foot);
      const above = Math.max(...rows.map((row) => row.getBoundingClientRect().bottom));
      for (const row of spare) row.style.display = spareOverflows({ footer, inside, above }) ? 'none' : '';
    };
    fit();
    observer.current = new ResizeObserver(fit);
    for (const part of new Set([tile, ...tile.children, element])) observer.current.observe(part);
    // `key` gives the callback a new identity, so React runs it again for the new steps.
  }, [key]);
}

/** A start's steps, each with its mark: a tick once done, a spinner while under way, a cross where it failed. */
export function StartSteps({ lines, title }: { lines: readonly StepLine[]; title?: string | undefined }) {
  const spare = useSpareSteps(lines.map((line) => `${line.state}:${line.text}`).join('\n'));
  return (
    <span ref={spare} className="hybrid-tile-steps" data-testid="start-steps" title={title}>
      {lines.map((line) => (
        <span key={line.text} className="hybrid-tile-step" data-state={line.state} data-spare={line.state === 'done' ? '' : undefined}>
          {line.state === 'done' ? <Check aria-hidden /> : line.state === 'failed' ? <X aria-hidden /> : <Spinner />}
          <span className="hybrid-tile-step-text">{line.text}</span>
        </span>
      ))}
    </span>
  );
}

/**
 * How many lines of a failed start's error its box holds whole: one at least. The box's height is whole pixels
 * (`clientHeight`), so a line a pixel short of it still counts.
 */
export function wholeLinesIn(height: number, line: number): number {
  return Math.max(1, Math.floor((height + 1) / line));
}

/** The parts of a failed start's error `watchWholeLines` reads: its box, its line height and where it sits. */
type ErrorBox = Pick<HTMLElement, 'style' | 'clientHeight' | 'parentElement' | 'closest'>;

/**
 * Clamps a failed start's error, which gives way to a long name above it, to the whole lines its box is left (the
 * stylesheet's two at most), so no line shows cut through. It fits again whenever the tile, the error's own box or a
 * row beside it changes size, so it grows back to two lines when a name or warning above gets shorter. Returns the stop.
 */
export function watchWholeLines(
  element: ErrorBox,
  lineHeight: () => number = () => parseFloat(getComputedStyle(element as HTMLElement).lineHeight),
  observe: (fit: () => void) => Pick<ResizeObserver, 'observe' | 'disconnect'> = (fit) => new ResizeObserver(fit),
): () => void {
  const box = element.parentElement;
  const tile = element.closest<HTMLElement>('.hybrid-tile') ?? box;
  if (tile === null) return () => {};
  const fit = () => {
    // Back to the stylesheet's clamp, so what is measured is the room the tile leaves it.
    element.style.removeProperty('-webkit-line-clamp');
    element.style.removeProperty('max-height');
    const line = lineHeight();
    if (!(line > 0) || element.clientHeight === 0) return;
    const lines = wholeLinesIn(element.clientHeight, line);
    element.style.setProperty('-webkit-line-clamp', String(lines));
    element.style.maxHeight = `${lines * line}px`;
  };
  fit();
  const observer = observe(fit);
  // Its box and the rows beside it too: a shorter name or warning above, or its steps dropping the ones done, leave it
  // room without the tile changing size.
  for (const part of new Set([tile, ...(box === null ? [] : [box, ...box.children])])) observer.observe(part);
  return () => observer.disconnect();
}

/** A ref that keeps a failed start's error to whole lines (`watchWholeLines`) while it is mounted. */
function useWholeLines(): RefCallback<HTMLElement> {
  const stop = useRef<(() => void) | undefined>(undefined);
  return useCallback((element: HTMLElement | null) => {
    stop.current?.();
    stop.current = element === null ? undefined : watchWholeLines(element);
  }, []);
}

/** Under a start's steps: the last line its terminal showed while it starts, or why it failed. */
export function StartOutput({ output, failed }: { output: string | null; failed: boolean }) {
  const fitted = useWholeLines();
  if (output === null) return null;
  return failed ? (
    // Keyed apart from the output line, so its fitted clamp never stays on that span.
    <span key="error" ref={fitted} className="hybrid-tile-start-error" data-testid="start-error" role="alert" title={output}>
      {output}
    </span>
  ) : (
    <span key="output" className="hybrid-tile-start-output" data-testid="start-output" title={output}>
      {output}
    </span>
  );
}

/** A failed start's footer: Retry, when it can be retried, and Delete. */
export function StartFailedActions({ onRetry, onDelete }: { onRetry?(): void; onDelete(): void }) {
  return (
    <span className="hybrid-tile-footer">
      {onRetry !== undefined && (
        <Button size="sm" variant="primary" className="nodrag" icon={<RotateCcw />} onClick={onRetry} onDoubleClick={(event) => event.stopPropagation()}>
          Retry
        </Button>
      )}
      <Button size="sm" variant="danger" className="nodrag" icon={<Trash2 />} onClick={onDelete} onDoubleClick={(event) => event.stopPropagation()}>
        Delete
      </Button>
    </span>
  );
}

/**
 * The tile of an agent being started, before it is one (`AgentStart`): dashed, with a spinner for its mark and the
 * steps as they happen; a huddle's chat's is its huddle's tile already. It can be renamed and moved meanwhile, and turns into the agent's own tile once its session
 * runs. A failed start keeps its error, with Retry and Delete; one the daemon lost in a restart, with Delete only.
 */
export function StartTile({ id, start }: { id: string; start: ShownStart }) {
  const { retryStart, dismissStart, renameStart } = useContext(TileActionsContext);
  const simplified = useSimplified();
  const failed = start.error !== null;
  const { renaming } = useTileRename(id, start.name, (name) => renameStart(start.sessionId, name), false);
  return (
    <div
      className={simplified ? 'hybrid-tile hybrid-tile-agent calm-tile' : 'hybrid-tile hybrid-tile-agent'}
      data-testid="start-tile"
      data-representation="hybrid"
      data-harness={start.harness}
      data-start={failed ? 'failed' : 'starting'}
      // A huddle's chat is its huddle's tile from the moment it is asked for, before its agent is made.
      data-huddle={start.huddleChat ? '' : undefined}
      data-session-id={start.sessionId}
      data-zone={start.zoneId ?? ''}
    >
      <TileHead
        look={simplified ? 'calm' : 'classic'}
        mark={!failed ? <Spinner /> : simplified ? null : <HarnessMark className="hybrid-tile-icon" harness={start.harness} />}
        name={<EditableName className="hybrid-tile-name" value={start.name} title={start.name} renaming={renaming} label="Agent name" />}
        // Stopping a start: a plain 24 px button in the calm tile's controls, or Classic's softer one in its corner.
        controls={
          failed ? undefined : (
            <IconButton size="xs" className="nodrag" icon={<X />} aria-label="Stop starting it" onClick={() => dismissStart(start.sessionId)} onDoubleClick={(event) => event.stopPropagation()} />
          )
        }
      >
        <RenameButton renaming={renaming} />
      </TileHead>
      <StartSteps lines={start.steps.map((step) => stepLine(step, start.harness))} />
      {failed ? <StartOutput output={start.confirm ? 'This repo has its own Codex config: confirm to start.' : start.error} failed /> : null}
      {failed ? (
        <StartFailedActions onRetry={start.lost ? undefined : () => retryStart(start)} onDelete={() => dismissStart(start.sessionId)} />
      ) : (
        <span className={simplified ? 'calm-tile-foot' : 'hybrid-tile-footer'}>
          {/* A starting agent's calm tile says Working, so the start's tile hands over to it without changing its status. */}
          {simplified ? <StatusMark status="working" character={{ harness: start.harness, pose: 'starting' }} /> : <StatusPill state="starting" />}
          {start.model !== null && (
            <Tag className="hybrid-tile-setup" data-testid="tile-model" data-technical-detail="">
              <span className="hybrid-tile-badge-text">{modelLabel(start.model)}</span>
            </Tag>
          )}
        </span>
      )}
    </div>
  );
}
