// Whiteboards drawn for agents (`board.exportWhiteboard`): the daemon asks the app, which draws one in a hidden
// window as it does for the user's own exports, and hands the bytes back. One at a time, and one at most for each agent,
// so that agents never fill the Mac or stand far ahead of the user in the app's own line.
import { randomUUID } from 'node:crypto';
import type { BoardConnection } from './board.ts';
import { systemClock, type Clock } from './clock.ts';
import { finiteNumberParam, invalidParams, paramsObject, stringParam } from './params.ts';
import { MAX_CAPTURE_PNG_BYTES, MAX_WHITEBOARD_EXPORT_BYTES, type DaemonMethods, type WhiteboardDrawing, type WhiteboardExportFormat } from './protocol.ts';
import type { RpcHandlers } from './rpc.ts';
import type { SessionSubscriber } from './sessions.ts';

/** How long one is waited for, its turn included: a tool's answer within the minute a harness gives it. */
const LOOK_MS = 50_000;
const FILE_MS = 100_000;

type App = SessionSubscriber & BoardConnection;

export interface WhiteboardExportJob {
  /** The session of the agent it is for. */
  agent: string;
  whiteboardId: string;
  format: WhiteboardExportFormat;
  section: string | null;
}

export interface WhiteboardExportHost {
  handlers: RpcHandlers<Pick<DaemonMethods, 'whiteboardExport.deliver' | 'whiteboardExport.fail'>, App>;
  /** Has the app draw it for `asker`. Rejects at once with no app to ask, in the end when it takes too long, and stops when `asker` goes. */
  draw(job: WhiteboardExportJob, asker: BoardConnection): Promise<WhiteboardDrawing>;
}

interface Waiting extends WhiteboardExportJob {
  id: string;
  deadline: number;
  /** The connection asked, once it is its turn. */
  asked?: App;
  /** Gives it up as that connection closes. */
  closed(): void;
  settle(how: { drawn: WhiteboardDrawing } | { error: Error }): void;
}

const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;

export function createWhiteboardExportHost({ app, clock = systemClock }: { app(): App | undefined; clock?: Clock }): WhiteboardExportHost {
  /** Those not done yet, the one being drawn first. */
  const line: Waiting[] = [];

  const next = () => {
    const [first] = line;
    if (first === undefined || first.asked !== undefined) return;
    const to = app();
    if (to === undefined) return first.settle({ error: new Error("the app isn't open: it draws the whiteboard, so open it and try again") });
    first.asked = to;
    to.closed?.addEventListener('abort', first.closed);
    const { id, whiteboardId, format, section, deadline } = first;
    to.send({ type: 'whiteboard.exportRequested', id, whiteboardId, format, section, deadline });
  };

  /** The job `params` names, if it is `connection` that was asked for it: undefined for one given up on meanwhile. */
  const answered = (params: Record<string, unknown>, connection: App): Waiting | undefined => {
    const id = stringParam(params, 'id');
    const job = line.find((each) => each.id === id && each.asked === connection);
    if (job === undefined && connection !== app()) throw invalidParams('only the app hands back a drawing');
    return job;
  };

  return {
    handlers: {
      'whiteboardExport.deliver': (params, connection) => {
        const p = paramsObject(params);
        const job = answered(p, connection);
        const data = stringParam(p, 'data');
        const scale = finiteNumberParam(p, 'scale');
        if (job === undefined) return null;
        const most = job.format === 'look' ? MAX_CAPTURE_PNG_BYTES : MAX_WHITEBOARD_EXPORT_BYTES;
        if (data.length > base64Length(most)) throw invalidParams(`the drawing must be at most ${most} bytes`);
        job.settle({ drawn: { data, scale } });
        return null;
      },
      'whiteboardExport.fail': (params, connection) => {
        const p = paramsObject(params);
        answered(p, connection)?.settle({ error: new Error(stringParam(p, 'message').slice(0, 300)) });
        return null;
      },
    },
    draw(job, asker) {
      if (line.some(({ agent }) => agent === job.agent)) return Promise.reject(invalidParams('you have an export under way already: wait for it to finish'));
      if (app() === undefined) return Promise.reject(new Error("the app isn't open: it draws the whiteboard, so open it and try again"));
      const ms = job.format === 'look' ? LOOK_MS : FILE_MS;
      return new Promise((resolve, reject) => {
        const give = (error: Error) => () => waiting.settle({ error });
        const gone = give(new Error('nobody waits for it any more'));
        const cancel = clock.setTimer(give(new Error(`it took longer than ${ms / 1000} s: try one section`)), ms);
        const waiting: Waiting = {
          ...job,
          id: randomUUID(),
          deadline: clock.now() + ms,
          closed: give(new Error('the app closed before it was drawn')),
          settle(how) {
            const at = line.indexOf(waiting);
            if (at < 0) return;
            line.splice(at, 1);
            cancel();
            asker.closed?.removeEventListener('abort', gone);
            waiting.asked?.closed?.removeEventListener('abort', waiting.closed);
            if ('drawn' in how) resolve(how.drawn);
            else {
              if (waiting.asked !== undefined && !waiting.asked.closed?.aborted) waiting.asked.send({ type: 'whiteboard.exportDropped', id: waiting.id });
              reject(how.error);
            }
            next();
          },
        };
        asker.closed?.addEventListener('abort', gone);
        line.push(waiting);
        if (asker.closed?.aborted) gone();
        else next();
      });
    },
  };
}
