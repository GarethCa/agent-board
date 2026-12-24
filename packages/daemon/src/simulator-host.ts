import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';

type SimulatorHostState = 'off' | 'starting' | 'live' | 'broken';

/**
 * The simulator stream host: one child process for the whole app, running serve-sim's middleware on 127.0.0.1, port
 * 0. It is a child, not part of the daemon, because serve-sim's native addon calls Apple's private simulator
 * frameworks: a crash there, after an Xcode update say, takes down only the host, never the daemon and every agent's
 * terminal with it.
 *
 * It serves only each device's own routes, and only to who knows its token: `/helper/<token>/<udid>/…`. The token is a
 * new random one for each child, given in its environment, never in its arguments or a log, so another macOS user or a
 * web page that finds the port can neither watch a simulator nor drive it. It doesn't keep out the same user's own
 * programs: they can ask the daemon for the address, or read the environment the child was started with. The path starts
 * `/helper/`, before the token, for the board window's image policy, which lets that path through and nothing else on
 * 127.0.0.1. It never serves
 * serve-sim's preview page, its `/api` or its start-device route, which boot simulators and share state in
 * `$TMPDIR/serve-sim` with every other serve-sim on the Mac. The daemon boots and shuts down devices itself, with `simctl`.
 *
 * A host that exits unexpectedly is started again once. A second exit within `FAILURE_WINDOW_MS` of the start
 * before it marks the host `broken`, and it stays broken until it is stopped. It is killed by the PID it was started
 * with, never by a pattern.
 */
export interface SimulatorHost {
  /** `off` until started; `starting`, `live` once it listens, and `broken` after its second failure. */
  readonly state: SimulatorHostState;
  /** The port it listens on while `live`, else null. */
  readonly port: number | null;
  /** Where it serves a device while `live`, token and all, with no scheme (`127.0.0.1:<port>/helper/<token>/<udid>`), else null. */
  deviceBase(udid: string): string | null;
  /** The child's PID while it runs, else null. */
  readonly pid: number | null;
  /** Starts it unless it runs: resolves with its port once it listens, or null once it is broken or stopped. */
  start(): Promise<number | null>;
  /** Stops it, by its recorded PID, and resolves once it has exited. The next `start` begins afresh. */
  stop(): Promise<void>;
  /** Called on every change of `state` or `port`. */
  onChange(listener: () => void): void;
}

export interface SimulatorHostOptions {
  /** URL of the middleware module: serve-sim's, or a fake one in tests. */
  middlewareUrl: string;
  /** The Node to run it with: the daemon's own executable (Electron, run as Node, in the app). */
  execPath?: string;
  /** Added to the child's environment, which is otherwise a few of the daemon's own and `ELECTRON_RUN_AS_NODE`. */
  env?: Record<string, string>;
  /** How long a start may take before it counts as a failure. */
  startTimeoutMs?: number;
  /** How long a stop waits after SIGTERM before SIGKILL. */
  stopGraceMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

/** A failure this long after the host last started counts as a first one again: a crash a day is no broken host. */
export const FAILURE_WINDOW_MS = 10 * 60_000;
const START_TIMEOUT_MS = 20_000;
const STOP_GRACE_MS = 2_000;

/** What of the daemon's environment the child keeps: enough for `xcrun` and serve-sim's temporary files. */
const PASSED_ENV = ['PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'DEVELOPER_DIR', 'LANG'] as const;

/** The child's environment variable its token comes in. */
export const HOST_TOKEN_ENV = 'AGENT_BOARD_SIMULATOR_HOST_TOKEN';

/**
 * The child, run with `-e`; its one argument is the middleware module's URL. It serves only the device routes, under the
 * token it takes out of its environment, so no process of its own inherits it and serve-sim never sees it. It upgrades
 * only a request with no Origin addressed to 127.0.0.1. It prints `{"port":n}` once it listens, and exits when its stdin
 * closes, so a daemon that dies, however it dies, leaves no host behind.
 */
export const HOST_SOURCE = `
const http = require('node:http');
const { timingSafeEqual } = require('node:crypto');
const token = Buffer.from(process.env.${HOST_TOKEN_ENV} || '');
delete process.env.${HOST_TOKEN_ENV};
const knows = (given) => {
  const bytes = Buffer.from(given);
  return token.length > 0 && bytes.length === token.length && timingSafeEqual(bytes, token);
};
const ROUTES = new Set(['stream.mjpeg', 'stream.avcc', 'ws', 'config', 'health', 'foreground']);
// The device route asked for as serve-sim knows it, without the token, or null.
const deviceRoute = (url) => {
  let asked;
  try { asked = new URL(url || '/', 'http://127.0.0.1'); } catch { return null; }
  const [root, helper, given, udid, route, ...rest] = asked.pathname.split('/');
  if (root !== '' || helper !== 'helper' || route === undefined || rest.length > 0 || !knows(given)) return null;
  return /^[A-Za-z0-9-]{1,64}$/.test(udid) && ROUTES.has(route) ? '/helper/' + udid + '/' + route + asked.search : null;
};
process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
process.stdin.resume();
import(process.argv[1]).then(({ simMiddleware }) => {
  const middleware = simMiddleware({ basePath: '/', proxyHelpers: false });
  const notFound = (res) => { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); };
  const server = http.createServer((req, res) => {
    const route = deviceRoute(req.url);
    if (route === null) return notFound(res);
    req.url = route;
    Promise.resolve(middleware(req, res, () => notFound(res))).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  // Only the daemon upgrades: from Node, with no Origin, to 127.0.0.1 by number. serve-sim checks neither on this
  // route, and a browser sends any page's WebSocket an Origin.
  server.on('upgrade', (req, socket, head) => {
    const own = req.headers.origin === undefined && req.headers.host === '127.0.0.1:' + server.address().port;
    const route = own ? deviceRoute(req.url) : null;
    if (route === null) return socket.destroy();
    req.url = route;
    middleware.handleUpgrade(req, socket, head);
  });
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    middleware.setServerPort(port);
    process.stdout.write(JSON.stringify({ port }) + '\\n');
  });
}, (error) => {
  process.stderr.write(String(error && error.stack || error) + '\\n');
  process.exit(1);
});
`;

export function createSimulatorHost(options: SimulatorHostOptions): SimulatorHost {
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const startTimeoutMs = options.startTimeoutMs ?? START_TIMEOUT_MS;
  const stopGraceMs = options.stopGraceMs ?? STOP_GRACE_MS;
  const env = { ...passedEnv(), ...options.env };
  const listeners: Array<() => void> = [];

  let state: SimulatorHostState = 'off';
  let port: number | null = null;
  /** The running child's own token. */
  let token = '';
  let child: ChildProcess | null = null;
  /** The PID the running child was started with: the only process `stop` ever signals. */
  let pid: number | null = null;
  let startedAt = 0;
  let failures = 0;
  /** Bumped by `stop`, so a child of an earlier run, exiting late, changes nothing. */
  let run = 0;
  let waiting: Array<(port: number | null) => void> = [];

  const set = (next: SimulatorHostState, nextPort: number | null) => {
    if (next === state && nextPort === port) return;
    state = next;
    port = nextPort;
    if (next !== 'starting') {
      const settled = waiting;
      waiting = [];
      for (const resolve of settled) resolve(next === 'live' ? nextPort : null);
    }
    for (const listener of listeners) listener();
  };

  const failed = (why: string) => {
    failures = now() - startedAt > FAILURE_WINDOW_MS ? 1 : failures + 1;
    if (failures >= 2) {
      log(`simulator host: ${why}, a second time: the stream is broken`);
      set('broken', null);
      return;
    }
    log(`simulator host: ${why}: starting it again`);
    launch();
  };

  const launch = () => {
    const thisRun = run;
    startedAt = now();
    token = randomBytes(24).toString('base64url');
    set('starting', null);
    const started = spawn(options.execPath ?? process.execPath, ['-e', HOST_SOURCE, options.middlewareUrl], {
      env: { ...env, ELECTRON_RUN_AS_NODE: '1', [HOST_TOKEN_ENV]: token },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child = started;
    pid = started.pid ?? null;
    let out = '';
    let lastWords = '';
    let over = false;
    // Once it has failed (by its exit, or by not listening in time), its later exit is no second failure.
    const fail = (why: string) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      if (thisRun !== run) return;
      child = null;
      pid = null;
      failed(why);
    };
    const timer = setTimeout(() => {
      if (started.exitCode === null && started.signalCode === null && started.pid !== undefined) signal(started.pid, 'SIGKILL');
      fail(`it didn't listen within ${startTimeoutMs} ms`);
    }, startTimeoutMs);
    timer.unref();
    for (const stream of [started.stdin, started.stdout, started.stderr]) stream?.on('error', () => {});
    started.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (over || port !== null || thisRun !== run) return;
      const lines = (out + chunk).split('\n');
      out = (lines.pop() ?? '').slice(-1024);
      const listening = lines.map(portOf).find((found) => found !== null);
      if (listening === undefined) return;
      clearTimeout(timer);
      set('live', listening);
    });
    started.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      lastWords = (lastWords + chunk).slice(-2048);
    });
    started.on('error', (error) => fail(`it couldn't start (${error.message})`));
    started.on('exit', (code, exitSignal) => {
      const words = lastWords.trim().split('\n').at(-1) ?? '';
      fail(`it exited (${exitSignal ?? `code ${code}`})${words === '' ? '' : `: ${words}`}`);
    });
  };

  return {
    get state() {
      return state;
    },
    get port() {
      return port;
    },
    deviceBase: (udid) => (state === 'live' && port !== null ? `127.0.0.1:${port}/helper/${token}/${udid}` : null),
    get pid() {
      return pid;
    },
    start() {
      if (state === 'live') return Promise.resolve(port);
      if (state === 'broken') return Promise.resolve(null);
      const settled = new Promise<number | null>((resolve) => waiting.push(resolve));
      if (state === 'off') {
        failures = 0;
        launch();
      }
      return settled;
    },
    async stop() {
      run += 1;
      const stopping = child;
      const stoppingPid = pid;
      child = null;
      pid = null;
      failures = 0;
      set('off', null);
      if (stopping === null || stoppingPid === null || stopping.exitCode !== null || stopping.signalCode !== null) return;
      const exited = new Promise<void>((resolve) => stopping.once('exit', () => resolve()));
      signal(stoppingPid, 'SIGTERM');
      const late = setTimeout(() => {
        if (stopping.exitCode === null && stopping.signalCode === null) signal(stoppingPid, 'SIGKILL');
      }, stopGraceMs);
      await exited;
      clearTimeout(late);
    },
    onChange(listener) {
      listeners.push(listener);
    },
  };
}

/** The port in the child's `{"port":n}` line, or null for any other line. */
function portOf(line: string): number | null {
  try {
    const port = (JSON.parse(line) as { port?: unknown } | null)?.port;
    return typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65_536 ? port : null;
  } catch {
    return null;
  }
}

/** Signals the process the host started, by its PID, and only while it still runs (checked by the caller). */
function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name);
  } catch {
    // Gone already.
  }
}

function passedEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASSED_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}
