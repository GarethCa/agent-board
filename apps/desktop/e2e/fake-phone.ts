import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// A phone for a Simulator tile with no Simulator run: the daemon tests' fake simctl and fake serve-sim.

const FIXTURES = fileURLToPath(new URL('../../../packages/daemon/test/fixtures/', import.meta.url));
export const IPHONE = '5F0C3D4A-1111-4E2B-9C1D-000000000001';

/**
 * A fake `xcrun` and `xcode-select` with one booted iPhone, and a fake stream host's folder, under `dir`. Its screen is
 * plain grey, or `screen`: a PNG and its size.
 */
export function fakePhone(dir: string, screen?: { png: Buffer; width: number; height: number }) {
  const state = join(dir, 'simctl.json');
  // Swapped in one step: a tool the daemon is running may be reading it.
  const setState = (more: { xcodeSelectFails?: string } = {}) => {
    writeFileSync(
      `${state}.next`,
      JSON.stringify({
        xcode: 'installed',
        runtimes: [{ identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2', name: 'iOS 27.2', version: '27.2', isAvailable: true }],
        devices: [{ udid: IPHONE, name: 'iPhone 17 Pro', runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2', state: 'Booted', deviceHub: false }],
        ...more,
      }),
    );
    renameSync(`${state}.next`, state);
  };
  setState();
  const tool = (name: string) => {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\nFAKE_SIMCTL_STATE='${state}' exec '${process.execPath}' --disable-warning=ExperimentalWarning '${join(FIXTURES, 'fake-simctl.ts')}' ${name} "$@"\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const host = join(dir, 'serve-sim');
  mkdirSync(host);
  writeFileSync(join(host, 'screen.json'), JSON.stringify({ [IPHONE]: screen === undefined ? { width: 120, height: 260 } : { width: screen.width, height: screen.height } }));
  if (screen !== undefined) writeFileSync(join(host, 'screen.png'), screen.png);
  return {
    env: {
      AGENT_BOARD_XCRUN: tool('xcrun'),
      AGENT_BOARD_XCODE_SELECT: tool('xcode-select'),
      AGENT_BOARD_SERVE_SIM: pathToFileURL(join(FIXTURES, 'fake-serve-sim.ts')).href,
      AGENT_BOARD_SERVE_SIM_ENV: JSON.stringify({ FAKE_SERVE_SIM_DIR: host, NODE_OPTIONS: '--disable-warning=ExperimentalWarning' }),
    },
    setState,
    /** The input frames that reached the host, by their wire tag. */
    frames: (): Array<{ udid: string; tag: number; body: Record<string, unknown> }> => {
      const file = join(host, 'frames.jsonl');
      if (!existsSync(file)) return [];
      return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    },
  };
}
