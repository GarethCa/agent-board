import { useCallback, useEffect, useSyncExternalStore, type RefObject } from 'react';
import type { ShellOutput, WorkflowRun } from '@agent-board/daemon/protocol';

/** How long after one answer the next is asked for, whichever shell it is of: reading odd output costs the daemon real time. */
const EVERY_MS = 1_000;
/** The same for workflows: a read of one opens a file for each agent it runs, and a closed bar keeps reading. */
export const RUNS_EVERY_MS = 2_000;
/** The least for a shell whose output can't be shown, isn't there yet, or got no answer. */
const RETRY_MS = 5_000;

/** What a read gives: a shell's last lines, or what a workflow is at. */
type Read = ShellOutput | WorkflowRun;
const UNREADABLE = { status: 'unreadable' } as const;

/** What was last read of each of an agent's shells, or of its workflows, as the card and the bar draw it. */
export interface LastReads<T extends Read> {
  /** What a shell's last read gave; undefined until its first. */
  lastOf(toolUseId: string): T | typeof UNREADABLE | undefined;
  /** Calls `listener` whenever a read gave something. */
  subscribe(listener: () => void): () => void;
  /** Keeps a shell or a workflow read until the function it gives back is called. */
  watch(toolUseId: string, running: boolean): () => void;
}

export type ShellOutputs = LastReads<ShellOutput>;
export type WorkflowRuns = LastReads<WorkflowRun>;

interface ReadShell<T extends Read> {
  running: boolean;
  last?: T | typeof UNREADABLE;
  /** Whether a read has answered since it ended. */
  finished: boolean;
  /** When it may be read again, if later than any other. */
  notBefore: number;
  /** When it was last read, so that those watched take turns. */
  readAt: number;
  /** How many places are watching it. */
  watching: number;
}

/**
 * Reads the last lines of one session's shells, or what its workflows are at, for as long as a view of it lives: those
 * being watched, in turn, while they run, and until one read has answered once they have ended. The limits are the whole
 * card's, however many it shows and however often its rows open and close: one read at a time, and never two within
 * `everyMs`. What it read is kept here and nowhere else.
 */
export class ShellReads<T extends Read> implements LastReads<T> {
  private readonly shells = new Map<string, ReadShell<T>>();
  private readonly listeners = new Set<() => void>();
  private reading = false;
  /** When any shell may next be read. Not by the wall clock, which can be set back. */
  private notBefore = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly read: (toolUseId: string) => Promise<T>;
  private readonly everyMs: number;

  constructor(read: (toolUseId: string) => Promise<T>, everyMs = EVERY_MS) {
    this.read = read;
    this.everyMs = everyMs;
  }

  readonly lastOf = (toolUseId: string): T | typeof UNREADABLE | undefined => this.shells.get(toolUseId)?.last;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  watch(toolUseId: string, running: boolean): () => void {
    const shell = this.shells.get(toolUseId) ?? { running, finished: false, notBefore: 0, readAt: -Infinity, watching: 0 };
    this.shells.set(toolUseId, shell);
    if (running) shell.finished = false;
    // One that has just ended was there to read a moment ago: its last lines wait for no slow retry.
    else if (shell.running) shell.notBefore = 0;
    shell.running = running;
    shell.watching += 1;
    this.schedule();
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      shell.watching -= 1;
      this.schedule();
    };
  }

  /** The shell to read next: of those watched with something still to read, the first due, then the longest unread. */
  private next(): [string, ReadShell<T>] | undefined {
    const due = ({ notBefore }: ReadShell<T>) => Math.max(this.notBefore, notBefore);
    return [...this.shells].filter(([, shell]) => shell.watching > 0 && !shell.finished).sort(([, a], [, b]) => due(a) - due(b) || a.readAt - b.readAt)[0];
  }

  private schedule(): void {
    clearTimeout(this.timer);
    const next = this.next();
    if (next === undefined || this.reading) return;
    const [toolUseId, shell] = next;
    this.timer = setTimeout(() => void this.ask(toolUseId, shell), Math.max(0, Math.max(this.notBefore, shell.notBefore) - performance.now()));
  }

  private async ask(toolUseId: string, shell: ReadShell<T>): Promise<void> {
    this.reading = true;
    shell.readAt = performance.now();
    const ended = !shell.running;
    let output: T | undefined;
    try {
      output = await this.read(toolUseId);
      shell.finished = ended && !shell.running;
    } catch {
      // The daemon is away for a moment: what was read stays, and it is asked again.
    }
    this.reading = false;
    this.notBefore = performance.now() + this.everyMs;
    shell.notBefore = output?.status === 'ok' ? 0 : performance.now() + RETRY_MS;
    if (output !== undefined || shell.last === undefined) {
      shell.last = output ?? UNREADABLE;
      for (const listener of this.listeners) listener();
    }
    this.schedule();
  }
}

/** Watches a shell or a workflow while `place`, where what is read of it is drawn, is on screen in a window that shows. */
export function watchInView<T extends Read>(place: Element, outputs: LastReads<T>, toolUseId: string, running: boolean): () => void {
  let onScreen = false;
  let stop: (() => void) | undefined;
  const look = () => {
    stop?.();
    stop = onScreen && !document.hidden ? outputs.watch(toolUseId, running) : undefined;
  };
  const seen = new IntersectionObserver((entries) => {
    onScreen = entries.at(-1)?.isIntersecting === true;
    look();
  });
  seen.observe(place);
  document.addEventListener('visibilitychange', look);
  return () => {
    seen.disconnect();
    document.removeEventListener('visibilitychange', look);
    stop?.();
  };
}

/**
 * What was last read of the shell or workflow drawn in `ref`, read while that is in view; undefined until the first
 * answer. One with no call to ask by has nothing to show.
 */
export function useLastRead<T extends Read>(outputs: LastReads<T>, toolUseId: string | null, running: boolean, ref: RefObject<Element | null>): T | typeof UNREADABLE | undefined {
  const last = useCallback(() => (toolUseId === null ? UNREADABLE : outputs.lastOf(toolUseId)), [outputs, toolUseId]);
  useEffect(() => {
    if (toolUseId === null || ref.current === null) return;
    return watchInView(ref.current, outputs, toolUseId, running);
  }, [outputs, toolUseId, running, ref]);
  return useSyncExternalStore(outputs.subscribe, last, last);
}
