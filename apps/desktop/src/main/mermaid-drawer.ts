// Draws Mermaid source for the windows (ADR-0035). Any agent may have written the source, so it is drawn in a page of its
// own process, with no way to the app (mermaid-page.ts), and comes back as a picture. This is the part without
// Electron: one drawing at a time in the order asked, a limit on the source's length and on the time it takes, and the pictures kept.
import { createHash } from 'node:crypto';
import { IMAGE_SCHEME } from '../shared/image-url';
import { MAX_MERMAID_SOURCE, type MermaidDrawing, type MermaidLook } from '../shared/mermaid';
import { checkedPicture } from './mermaid-picture';

/** How long one drawing may take before its page is ended. */
export const DRAW_MS = 5_000;
/** How long the page is kept with nothing to draw. */
export const IDLE_MS = 60_000;
/** How long a source that ended its page twice isn't tried again. */
const ENDED_MS = 5 * 60_000;
/** The most of a picture, in pixels a side, and the most kept, in characters. */
const MAX_SIDE = 50_000;
const MAX_KEPT = 32_000_000;
const MAX_ERROR = 400;

const NOT_DRAWN = "This couldn't be drawn.";
const TOO_LONG = `This source is too long to draw: the most is ${MAX_MERMAID_SOURCE.toLocaleString('en-GB')} characters.`;
const STOPPED = 'This took too long to draw, so it was stopped.';

/** The page that draws. `close` ends its process, also one that is stuck. */
export interface MermaidPage {
  /** What the page answers, which is not to be trusted. */
  draw(source: string, look: MermaidLook): Promise<unknown>;
  /** Settles once its process has ended, whatever ended it. */
  gone: Promise<unknown>;
  close(): void;
}

/** A drawing asked for, and not done yet. */
interface Job {
  url: string;
  source: string;
  look: MermaidLook;
  /** Who waits for it: with none left, it isn't begun. */
  by: Set<string>;
  drawn: Promise<MermaidDrawing>;
  done(drawing: MermaidDrawing): void;
}

interface Kept {
  drawing: MermaidDrawing;
  svg: string;
  /** When it is to be tried again, for one that ended its page. One that took too long isn't, until it is asked for again. */
  until?: number;
}

/** The page's answer as a picture or an error, or undefined for anything else. */
function answerOf(answer: unknown): { svg: string; width: number; height: number } | { error: string; mistake?: true } | undefined {
  if (typeof answer !== 'object' || answer === null) return undefined;
  const { svg, width, height, error, mistake } = answer as Record<string, unknown>;
  if (typeof error === 'string' && error.trim() !== '') return { error: error.length > MAX_ERROR ? `${error.slice(0, MAX_ERROR - 1)}…` : error, ...(mistake === true && { mistake }) };
  const isSide = (side: unknown): side is number => typeof side === 'number' && side > 0 && side <= MAX_SIDE;
  if (typeof svg !== 'string' || !isSide(width) || !isSide(height)) return undefined;
  const checked = checkedPicture(svg);
  return checked === undefined ? undefined : { svg: checked, width, height };
}

export function createMermaidDrawer({ openPage }: { openPage(): Promise<MermaidPage> }) {
  /** What was drawn, by its picture's address, the one used longest ago first. */
  const kept = new Map<string, Kept>();
  let keptSize = 0;
  const jobs = new Map<string, Job>();
  /** Those that wait their turn, the one asked for first ahead. */
  const waiting: Job[] = [];
  let busy = false;
  let closed = false;
  let nobody = 0;
  let page: MermaidPage | undefined;
  let idle: NodeJS.Timeout | undefined;

  const drop = (url: string) => {
    keptSize -= kept.get(url)?.svg.length ?? 0;
    kept.delete(url);
  };
  const keep = (url: string, entry: Kept) => {
    drop(url);
    kept.set(url, entry);
    keptSize += entry.svg.length;
    for (const oldest of kept.keys()) {
      if (keptSize <= MAX_KEPT && kept.size <= 1_000) break;
      drop(oldest);
    }
  };
  const closePage = () => {
    page?.close();
    page = undefined;
  };

  /** The page to draw in, let go as soon as its process ends: also with nothing to draw, so the next never meets a dead one. */
  const pageNow = async (): Promise<MermaidPage> => {
    if (page !== undefined) return page;
    const opened = await openPage();
    page = opened;
    const isGone = () => {
      if (page === opened) closePage();
    };
    opened.gone.then(isGone, isGone);
    return opened;
  };

  /** Draws it, or says why not. A page that went is not the source's doing, the first time; one that took too long is. */
  const drawNow = async ({ url, source, look }: Job): Promise<MermaidDrawing> => {
    for (const isLast of [false, true]) {
      let timer: NodeJS.Timeout | undefined;
      let asked = false;
      try {
        const drawing = await pageNow();
        if (closed) break;
        const stopped = new Promise<typeof STOPPED>((resolve) => {
          timer = setTimeout(() => resolve(STOPPED), DRAW_MS);
        });
        asked = true;
        const answer = await Promise.race([drawing.draw(source, look), stopped]);
        if (answer === STOPPED) {
          closePage();
          const tooLong: MermaidDrawing = { error: STOPPED, stopped: true };
          if (!closed) keep(url, { drawing: tooLong, svg: '' });
          return tooLong;
        }
        const read = answerOf(answer) ?? { error: NOT_DRAWN };
        const result: MermaidDrawing = 'error' in read ? read : { url, width: read.width, height: read.height };
        keep(url, { drawing: result, svg: 'svg' in read ? read.svg : '' });
        return result;
      } catch (error) {
        closePage();
        if (closed) break;
        console.error('agent-board: the page that draws Mermaid went:', error);
        if (isLast && asked) keep(url, { drawing: { error: NOT_DRAWN }, svg: '', until: Date.now() + ENDED_MS });
      } finally {
        clearTimeout(timer);
      }
    }
    closePage();
    return { error: NOT_DRAWN };
  };

  const finish = (job: Job, drawing: MermaidDrawing) => {
    jobs.delete(job.url);
    job.done(drawing);
  };

  const run = async () => {
    if (busy) return;
    busy = true;
    clearTimeout(idle);
    for (let job = waiting.shift(); job !== undefined; job = waiting.shift()) finish(job, await drawNow(job));
    busy = false;
    if (closed) return;
    idle = setTimeout(closePage, IDLE_MS);
    idle.unref?.();
  };

  /** `by` waits for nothing any more, but for `but`. What it alone waited for is left out, unless it is being drawn. */
  const withdraw = (by: string, but?: string) => {
    for (const job of jobs.values()) {
      if (job.url === but || !job.by.delete(by) || job.by.size > 0) continue;
      const at = waiting.indexOf(job);
      if (at === -1) continue;
      waiting.splice(at, 1);
      finish(job, { error: NOT_DRAWN });
    }
  };

  return {
    /**
     * Draws `source`. `by` is who shows it: it shows one drawing at a time, so this takes the place of any it still waits
     * for. `again` is for someone asking by hand: one that was stopped for the time it took is tried once more, in its turn.
     */
    draw(source: string, look: MermaidLook, by = `nobody-${(nobody += 1)}`, again = false): Promise<MermaidDrawing> {
      const url = `${IMAGE_SCHEME}://mermaid-${createHash('sha256').update(`${look}\n${source}`).digest('hex')}.svg`;
      withdraw(by, url);
      if (closed) return Promise.resolve({ error: NOT_DRAWN });
      if (source.length > MAX_MERMAID_SOURCE) return Promise.resolve({ error: TOO_LONG });
      const last = kept.get(url)?.drawing;
      if (again && last !== undefined && 'error' in last && last.stopped) drop(url);
      const was = kept.get(url);
      if (was !== undefined && (was.until === undefined || Date.now() < was.until)) {
        keep(url, was);
        return Promise.resolve(was.drawing);
      }
      const already = jobs.get(url);
      if (already !== undefined) {
        already.by.add(by);
        return already.drawn;
      }
      const { promise: drawn, resolve: done } = Promise.withResolvers<MermaidDrawing>();
      const job: Job = { url, source, look, by: new Set([by]), drawn, done };
      jobs.set(url, job);
      waiting.push(job);
      void run();
      return drawn;
    },
    /** `by` shows nothing any more: what only it waited for isn't drawn. */
    withdraw: (by: string): void => withdraw(by),
    /** The SVG of a picture it gave the address of, while it is kept. */
    picture: (url: string): string | undefined => kept.get(url.replace(/\/$/, ''))?.svg || undefined,
    /** Ends its page, and draws nothing more. */
    close: () => {
      closed = true;
      clearTimeout(idle);
      for (const job of waiting.splice(0)) finish(job, { error: NOT_DRAWN });
      closePage();
    },
  };
}

export type MermaidDrawer = ReturnType<typeof createMermaidDrawer>;
