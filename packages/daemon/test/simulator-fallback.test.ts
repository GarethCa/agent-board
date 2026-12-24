// The view-only fallback by itself, where the daemon's tests can't reach: the clock jumping, screenshots slower than a
// tile's going and coming back, and what an earlier daemon left behind.
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createSimulatorFallback, type SimulatorFallbackOptions } from '../src/simulator-fallback.ts';
import { tempDir } from './simulator-fakes.ts';

const UDID = 'PHONE-1';

function startFallback(options: Partial<SimulatorFallbackOptions> = {}) {
  const folder = options.folder ?? tempDir('ab-stills-');
  const fallback = createSimulatorFallback({
    folder,
    intel: false,
    startHost: () => {},
    hostBroken: () => false,
    streamUrl: () => null,
    isBooted: async () => true,
    takeStill: async (_udid, path) => {
      writeFileSync(path, 'whole');
      return true;
    },
    changed: () => {},
    log: () => {},
    noFrameMs: 400,
    probeEveryMs: 20,
    stillEveryMs: 20,
    ...options,
  });
  onTestFinished(() => fallback.stop());
  return { fallback, still: join(folder, 'phone-1.jpg') };
}

/** A stream that sends a frame only while `sending` is true, and the number of times it was opened. */
async function startStream() {
  const stream = { sending: false, opened: 0, url: '' };
  const server: Server = createServer((_request, response) => {
    stream.opened += 1;
    response.writeHead(200);
    if (stream.sending) response.end('frame');
    else response.flushHeaders();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  stream.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return stream;
}

describe('the view-only fallback', () => {
  it('gives a device its time over again after the Mac slept through a check', async () => {
    const stream = await startStream();
    let asleep = 0;
    const real = performance.now.bind(performance);
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => real() + asleep);
    onTestFinished(() => clock.mockRestore());
    const changed = vi.fn();
    const { fallback } = startFallback({ streamUrl: () => stream.url, changed });
    fallback.follow(UDID);
    await expect.poll(() => stream.opened).toBe(1);
    asleep = 2_000;
    stream.sending = true;
    await expect.poll(() => stream.opened).toBeGreaterThan(3);
    expect(changed).not.toHaveBeenCalled();
  });

  it('keeps a screenshot still being taken as its tile goes apart from the one taken as it comes back', async () => {
    const finish: (() => void)[] = [];
    const { fallback, still } = startFallback({
      hostBroken: () => true,
      takeStill: async (_udid, path) => {
        if (finish.length === 2) return false;
        writeFileSync(path, `take ${finish.length + 1}`);
        await new Promise<void>((resolve) => finish.push(resolve));
        return true;
      },
    });
    fallback.follow(UDID);
    await expect.poll(() => finish.length).toBe(1);
    fallback.unfollow(UDID);
    fallback.follow(UDID);
    await expect.poll(() => finish.length).toBe(2);
    finish[0]?.();
    await sleep(50);
    finish[1]?.();
    await expect.poll(() => existsSync(still) && readFileSync(still, 'utf8')).toBe('take 2');
    expect(statSync(still).mode & 0o777).toBe(0o600);
  });

  it('clears away the screenshots an earlier daemon left', () => {
    const folder = tempDir('ab-stills-');
    writeFileSync(join(folder, 'phone-1.jpg'), 'old');
    startFallback({ folder });
    expect(existsSync(join(folder, 'phone-1.jpg'))).toBe(false);
  });

  it('starts all the same, and logs it, when they can’t be cleared away', () => {
    const parent = tempDir('ab-stills-');
    const folder = join(parent, 'stills');
    mkdirSync(folder);
    chmodSync(parent, 0o500);
    onTestFinished(() => chmodSync(parent, 0o700));
    const log = vi.fn();
    expect(() => startFallback({ folder, log })).not.toThrow();
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('old screenshots not cleared away: EACCES'));
  });
});
