// The simulator stream host: one child running serve-sim's middleware (a fake one here), started again once after it
// exits unexpectedly, broken after a second exit, and stopped by the PID it was started with.
import { execFileSync, spawn } from 'node:child_process';
import { request } from 'node:http';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createSimulatorHost, FAILURE_WINDOW_MS, HOST_SOURCE, HOST_TOKEN_ENV, type SimulatorHost } from '../src/simulator-host.ts';
import { createFakeServeSim, IPHONE, type FakeServeSim } from './simulator-fakes.ts';

function host(fake: FakeServeSim, options: { now?: () => number; startTimeoutMs?: number; middlewareUrl?: string } = {}): SimulatorHost {
  const started = createSimulatorHost({ middlewareUrl: fake.middlewareUrl, env: fake.env, ...options });
  onTestFinished(() => started.stop());
  return started;
}

/** The path of a device on the host, token and all. */
function devicePath(host: SimulatorHost, udid = IPHONE): string {
  return new URL(`http://${host.deviceBase(udid)}`).pathname;
}

/** Resolves once `host` reaches `state`. */
function until(host: SimulatorHost, state: SimulatorHost['state']): Promise<void> {
  return new Promise((resolve) => {
    if (host.state === state) return resolve();
    host.onChange(() => {
      if (host.state === state) resolve();
    });
  });
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether the host upgrades a WebSocket request to `path` with these headers. */
function upgrades(port: number, path: string, headers: Record<string, string>): Promise<boolean> {
  return new Promise((resolve) => {
    const asked = request({
      host: '127.0.0.1',
      port,
      path,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers },
    });
    asked.on('upgrade', (_response, socket) => {
      socket.destroy();
      resolve(true);
    });
    asked.on('response', () => resolve(false));
    asked.on('error', () => resolve(false));
    asked.end();
  });
}

async function exited(pid: number): Promise<void> {
  for (let i = 0; i < 100 && isRunning(pid); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
}

describe('the simulator host', () => {
  it('starts the middleware on 127.0.0.1 and serves only devices’ own routes', async () => {
    const fake = createFakeServeSim();
    fake.setScreen(IPHONE, 1206, 2622);
    const simulators = host(fake);
    expect(simulators.state).toBe('off');

    const starting = simulators.start();
    expect(simulators.state).toBe('starting');
    const port = await starting;
    expect(port).toBeGreaterThan(0);
    expect(simulators).toMatchObject({ state: 'live', port });
    expect(fake.requests()).toContainEqual({ options: { basePath: '/', proxyHelpers: false } });
    expect(fake.requests()).toContainEqual({ port });

    const config = await fetch(`http://${simulators.deviceBase(IPHONE)}/config`);
    expect(await config.json()).toEqual({ width: 1206, height: 2622, orientation: 'portrait' });
    // serve-sim's page, its API and its start-device route are never served.
    const device = devicePath(simulators);
    for (const path of ['/', '/api', '/.sim', `${device}/exec`, `${device}/config/x`, `${device}/../config`, '/helper/../config']) {
      expect((await fetch(`http://127.0.0.1:${port}${path}`)).status, path).toBe(404);
    }
    expect(await simulators.start()).toBe(port);
  });

  it('serves and upgrades nothing without its token, which only its environment holds', async () => {
    const fake = createFakeServeSim();
    fake.setScreen(IPHONE, 1206, 2622);
    const logged: string[] = [];
    const simulators = createSimulatorHost({ middlewareUrl: fake.middlewareUrl, env: fake.env, log: (line) => logged.push(line) });
    onTestFinished(() => simulators.stop());
    expect(simulators.deviceBase(IPHONE)).toBeNull();
    const port = (await simulators.start()) ?? 0;
    const token = devicePath(simulators).split('/')[2] ?? '';
    expect(token).toMatch(/^[\w-]{32}$/);

    const other = `${token.startsWith('A') ? 'B' : 'A'}${token.slice(1)}`;
    for (const path of [`/helper/${IPHONE}`, `/helper//${IPHONE}`, `/helper/${other}/${IPHONE}`, `/helper/${token.slice(1)}/${IPHONE}`, `/${token}/helper/${IPHONE}`]) {
      expect((await fetch(`http://127.0.0.1:${port}${path}/config`)).status, path).toBe(404);
      expect(await upgrades(port, `${path}/ws`, {}), path).toBe(false);
    }
    expect(execFileSync('ps', ['-ww', '-o', 'args=', '-p', String(simulators.pid)], { encoding: 'utf8' })).not.toContain(token);

    // One that starts again has another token, and the first is worth nothing.
    const restarting = until(simulators, 'starting');
    process.kill(simulators.pid ?? 0, 'SIGKILL');
    await restarting;
    await until(simulators, 'live');
    expect(devicePath(simulators)).not.toContain(token);
    expect((await fetch(`http://127.0.0.1:${simulators.port}/helper/${token}/${IPHONE}/config`)).status).toBe(404);
    expect((await fetch(`http://${simulators.deviceBase(IPHONE)}/config`)).status).toBe(200);
    expect(logged.join('\n')).not.toContain(token);
    expect(JSON.stringify(fake.requests())).not.toContain(token);
  });

  it('takes the token out of its environment before serve-sim loads, so nothing serve-sim starts inherits it', async () => {
    const fake = createFakeServeSim();
    await host(fake).start();
    const names = fake.requests().flatMap((entry) => (Array.isArray(entry.env) ? (entry.env as string[]) : []));
    expect(names).toContain('FAKE_SERVE_SIM_DIR');
    expect(names).not.toContain(HOST_TOKEN_ENV);
  });

  it('serves no one when it was given no token', async () => {
    const fake = createFakeServeSim();
    const child = spawn(process.execPath, ['-e', HOST_SOURCE, fake.middlewareUrl], {
      env: { ...process.env, ...fake.env, [HOST_TOKEN_ENV]: '' },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    onTestFinished(() => void child.kill('SIGKILL'));
    const line = await new Promise<string>((resolve) => child.stdout.once('data', (chunk) => resolve(String(chunk))));
    const { port } = JSON.parse(line) as { port: number };
    expect((await fetch(`http://127.0.0.1:${port}/helper//${IPHONE}/config`)).status).toBe(404);
  });

  it('upgrades only the daemon’s own WebSocket: no Origin, addressed to 127.0.0.1', async () => {
    const fake = createFakeServeSim();
    const simulators = host(fake);
    const port = (await simulators.start()) ?? 0;
    const ws = `${devicePath(simulators)}/ws`;
    expect(await upgrades(port, ws, {})).toBe(true);
    expect(await upgrades(port, ws, { Origin: 'https://example.com' })).toBe(false);
    expect(await upgrades(port, ws, { Origin: `http://127.0.0.1:${port}` })).toBe(false);
    // A name that resolves here (DNS rebinding) is not the daemon.
    expect(await upgrades(port, ws, { Host: `rebound.example:${port}` })).toBe(false);
    expect(await upgrades(port, `${devicePath(simulators)}/exec`, {})).toBe(false);
    expect(fake.requests().filter((entry) => 'upgrade' in entry)).toEqual([{ upgrade: `/helper/${IPHONE}/ws`, origin: null }]);
  });

  it('shares one start between callers, and stops by its PID', async () => {
    const simulators = host(createFakeServeSim());
    const [first, second] = await Promise.all([simulators.start(), simulators.start()]);
    expect(first).toBe(second);
    const pid = simulators.pid ?? 0;
    expect(isRunning(pid)).toBe(true);

    await simulators.stop();
    expect(simulators).toMatchObject({ state: 'off', port: null, pid: null });
    expect(isRunning(pid)).toBe(false);
  });

  it('starts again once after an unexpected exit, and is broken after a second', async () => {
    const simulators = host(createFakeServeSim());
    await simulators.start();
    const first = simulators.pid ?? 0;

    const restarting = until(simulators, 'starting');
    process.kill(first, 'SIGKILL');
    await restarting;
    await until(simulators, 'live');
    const second = simulators.pid ?? 0;
    expect(second).not.toBe(first);
    expect(simulators.port).toBeGreaterThan(0);

    process.kill(second, 'SIGKILL');
    await until(simulators, 'broken');
    expect(simulators).toMatchObject({ port: null, pid: null });
    expect(await simulators.start()).toBeNull();

    // Stopping it clears the failures: the next start begins afresh.
    await simulators.stop();
    expect(await simulators.start()).toBeGreaterThan(0);
  });

  it('counts an exit long after its last start as a first failure again', async () => {
    let clock = 1_000_000;
    const simulators = host(createFakeServeSim(), { now: () => clock });
    await simulators.start();
    const restarted = until(simulators, 'starting');
    process.kill(simulators.pid ?? 0, 'SIGKILL');
    await restarted;
    await until(simulators, 'live');

    clock += FAILURE_WINDOW_MS + 1;
    const again = until(simulators, 'starting');
    process.kill(simulators.pid ?? 0, 'SIGKILL');
    await again;
    await until(simulators, 'live');
  });

  it('is broken when the middleware won’t load, twice', async () => {
    const fake = createFakeServeSim();
    const simulators = host(fake, { middlewareUrl: pathToFileURL('/nonexistent/serve-sim/middleware.js').href });
    expect(await simulators.start()).toBeNull();
    expect(simulators.state).toBe('broken');
  });

  it('is broken when it never says it listens', async () => {
    const fake = createFakeServeSim();
    // A module that loads, but never exports a middleware that listens: the child waits on its stdin for ever.
    const never = `data:text/javascript,${encodeURIComponent('export const simMiddleware = () => { throw new Error("no") }; await new Promise(() => {});')}`;
    const simulators = host(fake, { middlewareUrl: never, startTimeoutMs: 300 });
    const started = simulators.start();
    const pid = simulators.pid ?? 0;
    expect(await started).toBeNull();
    expect(simulators.state).toBe('broken');
    await exited(pid);
    expect(isRunning(pid)).toBe(false);
  });

  it('exits once the daemon is gone: its stdin closes', async () => {
    const fake = createFakeServeSim();
    const child = spawn(process.execPath, ['-e', HOST_SOURCE, fake.middlewareUrl], {
      env: { ...process.env, ...fake.env },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    onTestFinished(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    });
    await new Promise((resolve) => child.stdout.once('data', resolve));
    const exit = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
    child.stdin.end();
    expect(await exit).toBe(0);
  });
});
