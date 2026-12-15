import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { onTestFinished } from 'vitest';

/** What the fake `xcrun simctl` and `xcode-select` answer from. */
export interface FakeSimctlState {
  /** `installed`: Xcode; `command-line-tools`: only the Command Line Tools, which have no simctl; `missing`: neither. */
  xcode: 'installed' | 'missing' | 'command-line-tools';
  runtimes: Array<{ identifier: string; name: string; version: string; isAvailable: boolean }>;
  devices: Array<{
    udid: string;
    name: string;
    runtime: string;
    state: 'Booted' | 'Booting' | 'Shutdown' | 'Shutting Down';
    isAvailable?: boolean;
    /** What `notifyutil -g com.apple.coredevice.dtuhidd.active` gives: null for a runtime without it. */
    deviceHub?: boolean | null;
  }>;
  /** When set, every simctl command fails with this message. */
  simctlFails?: string;
  /**
   * How long each command takes. A slow boot shows the device `Booting` meanwhile (and a slow shutdown `Shutting
   * Down`), as the real one does; a slow list answers with the state as it was when it began.
   */
  delayMs?: Partial<Record<'list' | 'boot' | 'shutdown', number>>;
}

export const IPHONE = '5F0C3D4A-1111-4E2B-9C1D-000000000001';
export const IPAD = '5F0C3D4A-2222-4E2B-9C1D-000000000002';

export function fakeSimctlState(): FakeSimctlState {
  return {
    xcode: 'installed',
    runtimes: [{ identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2', name: 'iOS 27.2', version: '27.2', isAvailable: true }],
    devices: [
      { udid: IPAD, name: 'iPad Air', runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2', state: 'Shutdown' },
      { udid: IPHONE, name: 'iPhone 17 Pro', runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2', state: 'Booted', deviceHub: false },
    ],
  };
}

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));

export interface FakeSimctl {
  readonly xcrun: string;
  readonly xcodeSelect: string;
  setState(state: FakeSimctlState): void;
  state(): FakeSimctlState;
  /** Every run of either tool so far, as its tool name and arguments. */
  calls(): string[][];
}

/** A fake `xcrun` and `xcode-select` on `state`, removed when the test ends. */
export function createFakeSimctl(state: FakeSimctlState = fakeSimctlState()): FakeSimctl {
  const dir = tempDir('ab-fake-simctl-');
  const stateFile = join(dir, 'state.json');
  const tool = (name: string) => {
    const path = join(dir, name);
    writeFileSync(
      path,
      `#!/bin/sh\nFAKE_SIMCTL_STATE='${stateFile}' exec '${process.execPath}' --disable-warning=ExperimentalWarning '${join(FIXTURES, 'fake-simctl.ts')}' ${name} "$@"\n`,
    );
    chmodSync(path, 0o755);
    return path;
  };
  const setState = (next: FakeSimctlState) => writeFileSync(stateFile, JSON.stringify(next));
  setState(state);
  return {
    xcrun: tool('xcrun'),
    xcodeSelect: tool('xcode-select'),
    setState,
    state: () => JSON.parse(readFileSync(stateFile, 'utf8')) as FakeSimctlState,
    calls: () => readLines<string[]>(`${stateFile}.calls.jsonl`),
  };
}

export interface FakeServeSim {
  /** The module URL to give the host in place of serve-sim's. */
  readonly middlewareUrl: string;
  /** The env the host's child needs to find this fake's folder. */
  readonly env: Record<string, string>;
  /** Sets the screen size a device's `config` reports, and the orientation it last turned the device to (portrait if not given). */
  setScreen(udid: string, width: number, height: number, orientation?: string): void;
  requests(): Array<Record<string, unknown>>;
  frames(): Array<{ udid: string; tag: number; body: unknown }>;
}

/** A fake serve-sim middleware with a folder of its own, removed when the test ends. */
export function createFakeServeSim(): FakeServeSim {
  const dir = tempDir('ab-fake-serve-sim-');
  const screens: Record<string, { width: number; height: number }> = {};
  return {
    middlewareUrl: pathToFileURL(join(FIXTURES, 'fake-serve-sim.ts')).href,
    env: { FAKE_SERVE_SIM_DIR: dir, NODE_OPTIONS: '--disable-warning=ExperimentalWarning' },
    setScreen(udid, width, height, orientation) {
      screens[udid] = { width, height, ...(orientation === undefined ? {} : { orientation }) };
      writeFileSync(join(dir, 'screen.json'), JSON.stringify(screens));
    },
    requests: () => readLines(join(dir, 'requests.jsonl')),
    frames: () => readLines(join(dir, 'frames.jsonl')),
  };
}

export function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function readLines<T>(file: string): T[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}
