// Follows a Mermaid block's source as it is typed, or as an agent changes it, and says what to show for it: its
// drawing, or what is wrong with it over the last good one. No React here, so it is unit-tested.
import type { MermaidDrawing, MermaidLook, MermaidPicture } from '../../../shared/mermaid';

/** How long typing pauses before the source is drawn. */
export const PAUSE_MS = 250;
/** How long typing rests before a mistake is said: half-typed, a source nearly always has one. */
export const QUIET_MS = 1_000;
/** How long a drawing may take before the block says it waits for it. */
export const WAIT_MS = 1_000;

export interface MermaidShown {
  /** The last good drawing. */
  picture?: MermaidPicture;
  /** What is wrong with the source as it is now. */
  error?: string;
  /** The source has a mistake, and `error` is what Mermaid says of it. */
  mistake?: true;
  /** It was stopped for the time it took, so it can be tried again. */
  stopped?: true;
  /** The source as it is now has waited a while to be drawn: others may be ahead of it. */
  waiting?: true;
  /** Which load of the picture this is: another once main no longer had it. */
  load: number;
}

export interface MermaidFollowerOptions {
  /** Draws a source, in place of the one before if that still waits. `again` tries one that was stopped once more. */
  draw(source: string, look: MermaidLook, again?: true): Promise<MermaidDrawing>;
  /** Nothing is shown any more: what still waits to be drawn needn't be. */
  withdraw(): void;
}

export function createMermaidFollower({ draw, withdraw }: MermaidFollowerOptions) {
  let shown: MermaidShown = { load: 0 };
  let now: { source: string; look: MermaidLook } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waits: ReturnType<typeof setTimeout> | undefined;
  let says: ReturnType<typeof setTimeout> | undefined;
  /** When typing will have rested for long enough to say what is wrong. */
  let quietAt = 0;
  /** The newest asked for: an answer to any before it comes too late. */
  let asked = 0;
  let lost = false;
  /** What was stopped for the time it took, while it is what is shown. */
  let stopped: typeof now;
  const listeners = new Set<() => void>();
  const show = (next: MermaidShown) => {
    shown = next;
    for (const listener of listeners) listener();
  };

  const ask = async (what: { source: string; look: MermaidLook }, again?: true) => {
    const turn = (asked += 1);
    clearTimeout(waits);
    clearTimeout(says);
    waits = setTimeout(() => show({ picture: shown.picture, load: shown.load, waiting: true }), WAIT_MS);
    const answer = await (again ? draw(what.source, what.look, again) : draw(what.source, what.look)).catch((): MermaidDrawing => ({ error: "This couldn't be drawn." }));
    if (turn !== asked) return;
    clearTimeout(waits);
    stopped = 'error' in answer && answer.stopped ? what : undefined;
    if ('error' in answer) {
      const say = () => show({ picture: shown.picture, load: shown.load, ...answer });
      const rest = quietAt - Date.now();
      if (rest > 0) says = setTimeout(say, rest);
      else say();
    } else show({ picture: answer, load: shown.load + (lost ? 1 : 0) });
  };

  return {
    follow(source: string, look: MermaidLook): void {
      if (now?.source === source && now.look === look) return;
      const typing = now !== undefined && now.source !== source;
      now = { source, look };
      lost = false;
      clearTimeout(timer);
      clearTimeout(says);
      if (typing) quietAt = Date.now() + QUIET_MS;
      if (source.trim() === '') {
        asked += 1;
        clearTimeout(waits);
        withdraw();
        show({ load: shown.load });
      } else if (typing) timer = setTimeout(ask, PAUSE_MS, now);
      else void ask(now);
    },
    /** The picture didn't load, as main keeps only so many: it is drawn again, once. */
    pictureLost(): void {
      if (lost || now === undefined) return;
      lost = true;
      void ask(now);
    },
    /** Asked for by hand: what was stopped is tried once more, in its turn, unless another source is on its way. */
    again(): void {
      if (now === undefined || stopped !== now) return;
      stopped = undefined;
      show({ picture: shown.picture, load: shown.load, waiting: true });
      void ask(now, true);
    },
    stop(): void {
      clearTimeout(timer);
      clearTimeout(waits);
      clearTimeout(says);
      asked += 1;
      now = undefined;
      withdraw();
    },
    shown: () => shown,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
