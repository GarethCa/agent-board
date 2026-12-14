// The CLI and MCP sessions wait out a daemon that is restarting: they connect again while its socket is missing or
// refused, make a read or a keyed send again when its connection drops, and give up with a clear error after the
// retry budget. A fake daemon on a temporary socket plays each part; the keyed send and wake run against a real one,
// through a proxy that drops the first try, or loses its answer.
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { BOARD_SOCKET_ENV } from '../src/board-env.ts';
import { BoardError, BoardRefs, openBoardSession, readBoard, safeToRepeat, sendToAgent, wakeAgent } from '../src/board-ops.ts';
import { DaemonClosedError, type DaemonRetry } from '../src/client.ts';
import { lineSplitter, type AgentUpdatedEvent, type DaemonEvent, type HookEvent } from '../src/protocol.ts';
import { connectTestClient, recordEvents, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

/** A short budget, so that giving up takes a fraction of a second. */
const RETRY: DaemonRetry = { budgetMs: 400, firstDelayMs: 20, maxDelayMs: 80 };

interface Request {
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

/**
 * A fake daemon on `socketPath`: `answer` gets each request and its socket, and returns the result to send back, or
 * `undefined` to send nothing. Every request it got is in `requests`.
 */
async function fakeDaemon(socketPath: string, answer: (request: Request, socket: Socket) => unknown) {
  const requests: Request[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    const feed = lineSplitter((line) => {
      const request = JSON.parse(line) as Request;
      requests.push(request);
      const result = answer(request, socket);
      if (result !== undefined && !socket.destroyed) socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result })}\n`);
    });
    socket.setEncoding('utf8').on('data', (chunk: string) => void feed(chunk));
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  const stop = () =>
    new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    });
  onTestFinished(stop);
  return { requests, stop };
}

const socketIn = (dir: string) => join(dir, 'fake.sock');

describe('a session with a daemon that is away for a moment', () => {
  it('connects once the socket appears, and the call then goes through', async () => {
    const socketPath = socketIn(tempDataDir());
    const late = new Promise<Awaited<ReturnType<typeof fakeDaemon>>>((resolve) => {
      setTimeout(() => resolve(fakeDaemon(socketPath, () => [])), 150);
    });

    const session = await openBoardSession({ [BOARD_SOCKET_ENV]: socketPath }, { ...RETRY, budgetMs: 5_000 });
    onTestFinished(() => session.close());

    expect(await session.client.call('agent.list')).toEqual([]);
    expect((await late).requests.map((request) => request.method)).toEqual(['agent.list']);
  });

  it('makes a keyed send again over a fresh connection when the first drops unanswered, with the same key', async () => {
    const socketPath = socketIn(tempDataDir());
    let dropped = false;
    const daemon = await fakeDaemon(socketPath, (request, socket) => {
      if (request.method === 'orchestrator.send' && !dropped) {
        dropped = true;
        socket.destroy();
        return undefined;
      }
      return { delivery: 'started' };
    });
    const session = await openBoardSession({ [BOARD_SOCKET_ENV]: socketPath }, RETRY);
    onTestFinished(() => session.close());

    const sent = await session.client.call('orchestrator.send', { sessionId: 'agent-1', text: 'hello', key: 'k-1' });

    expect(sent).toEqual({ delivery: 'started' });
    expect(daemon.requests.map((request) => [request.method, request.params?.key])).toEqual([
      ['orchestrator.send', 'k-1'],
      ['orchestrator.send', 'k-1'],
    ]);
  });

  it('makes a read again when its connection drops, but not a change the daemon may have made already', async () => {
    const socketPath = socketIn(tempDataDir());
    const seen = new Map<string, number>();
    const daemon = await fakeDaemon(socketPath, (request, socket) => {
      const tries = (seen.get(request.method) ?? 0) + 1;
      seen.set(request.method, tries);
      if (tries === 1 && request.method !== 'orchestrator.rename') {
        socket.destroy();
        return undefined;
      }
      return [];
    });
    const session = await openBoardSession({ [BOARD_SOCKET_ENV]: socketPath }, RETRY);
    onTestFinished(() => session.close());

    expect(await session.client.call('zone.list')).toEqual([]);
    // Said plainly, as a board error: it may have been done, and how to check.
    const dropped = session.client.call('orchestrator.send', { sessionId: 'agent-1', text: 'hello' });
    await expect(dropped).rejects.toBeInstanceOf(BoardError);
    await expect(dropped).rejects.toThrow(/closed the connection before it answered orchestrator\.send: it may or may not have been done/);
    // The next call reconnects, whatever it is.
    expect(await session.client.call('orchestrator.rename', { sessionId: 'agent-1', name: 'x' })).toEqual([]);
    expect(daemon.requests.map((request) => request.method)).toEqual(['zone.list', 'zone.list', 'orchestrator.send', 'orchestrator.rename']);
  });

  it('gives up after the budget with an error that says no daemon answered, and where', async () => {
    const socketPath = socketIn(tempDataDir());
    const started = Date.now();

    const outside = openBoardSession({ AGENT_BOARD_DATA_DIR: tempDataDir() }, RETRY);
    await expect(outside).rejects.toBeInstanceOf(BoardError);
    await expect(outside).rejects.toThrow(/^agent-board isn't running: no daemon answered at .* for 0 s \(ENOENT\)\. Open the app first\.$/);
    expect(Date.now() - started).toBeGreaterThanOrEqual(RETRY.budgetMs);

    await expect(openBoardSession({ [BOARD_SOCKET_ENV]: socketPath }, RETRY)).rejects.toThrow(
      `the agent-board daemon did not answer at ${socketPath} for 0 s (ENOENT): is the app running?`,
    );
  });

  it('gives up on a read whose daemon went away mid-call and did not come back', async () => {
    const socketPath = socketIn(tempDataDir());
    const daemon = await fakeDaemon(socketPath, () => {
      void daemon.stop();
      return undefined;
    });
    const session = await openBoardSession({ [BOARD_SOCKET_ENV]: socketPath }, RETRY);
    onTestFinished(() => session.close());

    await expect(session.client.call('agent.list')).rejects.toThrow(/^the agent-board daemon did not answer at .* for 0 s \((ENOENT|ECONNREFUSED)\)/);
  });

  it('stops retrying once the session is closed', async () => {
    const socketPath = socketIn(tempDataDir());
    await fakeDaemon(socketPath, () => undefined);
    const session = await openBoardSession({ [BOARD_SOCKET_ENV]: socketPath }, { ...RETRY, budgetMs: 10_000 });

    const waiting = session.client.call('agent.list');
    session.close();

    await expect(waiting).rejects.toBeInstanceOf(DaemonClosedError);
  });
});

describe('which calls are made again', () => {
  it('repeats reads and a send or wake with a key, never one without or another change', () => {
    expect(safeToRepeat('agent.list', undefined)).toBe(true);
    expect(safeToRepeat('orchestrator.send', { sessionId: 'a', text: 'hi', key: 'k' })).toBe(true);
    expect(safeToRepeat('orchestrator.send', { sessionId: 'a', text: 'hi' })).toBe(false);
    expect(safeToRepeat('orchestrator.wake', { sessionId: 'a', key: 'k' })).toBe(true);
    expect(safeToRepeat('orchestrator.wake', { sessionId: 'a' })).toBe(false);
    expect(safeToRepeat('orchestrator.spawn', { prompt: 'hi' })).toBe(false);
    expect(safeToRepeat('orchestrator.close', { sessionId: 'a' })).toBe(false);
  });
});

/**
 * A socket at `socketPath` that passes each connection through to `target`, and hands each request it sees to `see`:
 * `drop` closes the connection before the request goes on, `lose-answer` sends it on and closes the connection as its
 * answer comes back, unread.
 */
async function proxy(socketPath: string, target: string, see: (request: Request, client: Socket) => 'pass' | 'drop' | 'lose-answer'): Promise<Server> {
  const server = createServer((client) => {
    const upstream = createConnection(target);
    client.on('error', () => {});
    upstream.on('error', () => {});
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    const losing = new Set<number>();
    const back = lineSplitter((line) => {
      const { id } = JSON.parse(line) as { id?: number };
      if (id !== undefined && losing.has(id)) client.destroy();
      else if (!client.destroyed) client.write(`${line}\n`);
    });
    upstream.setEncoding('utf8').on('data', (chunk: string) => void back(chunk));
    const feed = lineSplitter((line) => {
      const request = JSON.parse(line) as Request;
      const seen = see(request, client);
      if (seen === 'drop') return void client.destroy();
      if (seen === 'lose-answer') losing.add(request.id);
      upstream.write(`${line}\n`);
    });
    client.setEncoding('utf8').on('data', (chunk: string) => void feed(chunk));
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return server;
}

describe('send', () => {
  it('gives each send one key, and a send whose connection dropped is made again with it and delivered', async () => {
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'waiting', home: tempDataDir(), idleNotifyMs: 200 }),
    });
    const client = await connectTestClient(daemon);
    const recorder = recordEvents(client);
    const agent = await client.call('agent.spawn', {
      zoneId: null,
      repo: { path: tempRepo('web') },
      position: { x: 0, y: 0 },
      prompt: 'Wait',
      name: 'alpha',
      cols: 100,
      rows: 30,
    });
    await client.call('session.attach', { sessionId: agent.sessionId });
    await recorder.waitFor(
      (event: DaemonEvent): event is AgentUpdatedEvent => event.type === 'agent.updated' && event.agent.sessionId === agent.sessionId && event.agent.state === 'waiting',
    );
    const keys: unknown[] = [];
    const socketPath = socketIn(tempDataDir());
    await proxy(socketPath, daemon.socketPath, (request) => {
      if (request.method !== 'orchestrator.send') return 'pass';
      keys.push(request.params?.key);
      return keys.length === 1 ? 'drop' : 'pass';
    });
    const session = await openBoardSession({ [BOARD_SOCKET_ENV]: socketPath }, RETRY);
    onTestFinished(() => session.close());
    const ref = new BoardRefs(await readBoard(session.client)).of('agent', agent.sessionId);

    const view = await sendToAgent(session, ref, { text: 'Hello through a dropped line' });

    expect(view.text).toMatch(/alpha/);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[0-9a-f]{16}$/);
    expect(keys[1]).toBe(keys[0]);
    await recorder.waitForMatch(agent.sessionId, /Hello through a dropped line/);

    await sendToAgent(session, ref, { text: 'And again' });
    expect(keys).toHaveLength(3);
    expect(keys[2]).not.toBe(keys[0]);
  });
});

describe('wake', () => {
  it('gives each wake one key, and a wake whose connection dropped is made again with it, waking the agent once', async () => {
    const daemon = await startTestDaemon({
      worktreesDir: tempDataDir(),
      agentEnv: fakeHarnessEnv({ scenario: 'waiting', home: tempDataDir(), idleNotifyMs: 200 }),
    });
    const client = await connectTestClient(daemon);
    const recorder = recordEvents(client);
    const agent = await client.call('agent.spawn', {
      zoneId: null,
      repo: { path: tempRepo('web') },
      position: { x: 0, y: 0 },
      prompt: 'Wait',
      name: 'alpha',
      cols: 100,
      rows: 30,
    });
    await recorder.waitFor(
      (event: DaemonEvent): event is AgentUpdatedEvent => event.type === 'agent.updated' && event.agent.sessionId === agent.sessionId && event.agent.state === 'waiting',
    );
    await client.call('agent.pause', { sessionId: agent.sessionId });
    const before = recorder.events.length;
    const keys: unknown[] = [];
    const socketPath = socketIn(tempDataDir());
    await proxy(socketPath, daemon.socketPath, (request) => {
      if (request.method !== 'orchestrator.wake') return 'pass';
      keys.push(request.params?.key);
      // The first reaches the daemon and its answer is lost on the way back: the daemon has woken it already.
      return keys.length === 1 ? 'lose-answer' : 'pass';
    });
    const session = await openBoardSession({ [BOARD_SOCKET_ENV]: socketPath }, RETRY);
    onTestFinished(() => session.close());
    const ref = new BoardRefs(await readBoard(session.client)).of('agent', agent.sessionId);

    const view = await wakeAgent(session, ref);

    expect(view.text).toMatch(/^Woke .*alpha/);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[0-9a-f]{16}$/);
    expect(keys[1]).toBe(keys[0]);
    const resumed = (event: DaemonEvent): event is HookEvent => event.type === 'hook' && event.sessionId === agent.sessionId && event.event === 'SessionStart';
    await recorder.waitFor(resumed, before);
    const resumes = recorder.events.slice(before).filter(resumed);
    expect(resumes).toHaveLength(1);
  });
});
