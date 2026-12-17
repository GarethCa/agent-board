import { expect } from '@playwright/test';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SIMULATOR_PILL_SIZE } from '@agent-board/daemon/protocol';
import { launch } from './agent-helpers.ts';
import { removeDataDir, tempDataDir, test } from './launch.ts';

// Clicking a Simulator tile's screen gives it the keyboard; a click after that is a tap on the phone, which reaches the
// stream host as a touch begin and end. The phone is the daemon tests' fake simctl and fake serve-sim: no Simulator runs.

const FIXTURES = fileURLToPath(new URL('../../../packages/daemon/test/fixtures/', import.meta.url));
const IPHONE = '5F0C3D4A-1111-4E2B-9C1D-000000000001';

/** A fake `xcrun` and `xcode-select` with one booted iPhone, and a fake stream host's folder, under `dir`. */
function fakePhone(dir: string) {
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
  writeFileSync(join(host, 'screen.json'), JSON.stringify({ [IPHONE]: { width: 120, height: 260 } }));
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

test("a click on a Simulator tile's screen takes the keyboard, and the next is a tap that reaches the phone", async () => {
  const dataDir = tempDataDir();
  const phone = fakePhone(dataDir);
  const { app, window } = await launch(dataDir, phone.env);
  try {
    await window.evaluate(async (udid) => {
      await globalThis.window.agentBoard.items.create({ kind: 'simulator', zoneId: null, x: 0, y: 0, width: 300, height: 560, data: { udid, deviceName: 'iPhone 17 Pro' } });
    }, IPHONE);
    const card = window.getByTestId('simulator-card');
    await expect(card).toHaveAttribute('data-state', 'live');
    const screen = card.locator('.simulator-screen');
    await expect.poll(() => screen.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(120);

    await screen.click();
    await expect(card).toHaveAttribute('data-focused', 'true');
    await expect(card.getByText('Typing goes to the phone · Esc lets go')).toBeVisible();
    await expect(card.getByRole('button', { name: /Home/ })).toBeVisible();
    expect(phone.frames()).toEqual([]);

    // A quarter of the way across and down the picture, off the centre, where a wrong scale, offset or axis shows. The
    // picture (120 × 260) may be letterboxed in its box, so the point comes from the box and the picture's own size.
    const box = (await screen.boundingBox())!;
    const fit = Math.min(box.width / 120, box.height / 260);
    const shown = { width: 120 * fit, height: 260 * fit };
    const left = box.x + (box.width - shown.width) / 2;
    const top = box.y + (box.height - shown.height) / 2;
    await window.mouse.click(left + shown.width / 4, top + shown.height / 4);
    await expect.poll(() => phone.frames().map((frame) => [frame.tag, frame.body.type])).toEqual([
      [3, 'begin'],
      [3, 'end'],
    ]);
    const [begin] = phone.frames();
    expect(begin!.udid).toBe(IPHONE);
    expect(begin!.body.x).toBeCloseTo(0.25, 2);
    expect(begin!.body.y).toBeCloseTo(0.25, 2);

    await window.keyboard.press('Escape');
    await expect(card).not.toHaveAttribute('data-focused', 'true');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a Simulator tile whose ask for its screen fails says so, and Try again brings the screen", async () => {
  const dataDir = tempDataDir();
  const phone = fakePhone(dataDir);
  const { app, window } = await launch(dataDir, phone.env);
  try {
    // Folded, the tile lists the devices but asks for no screen, so the tools can fail between the two. It is
    // placed clear of the board's menu, which would take the click that unfolds it.
    await window.evaluate(
      async ({ udid, size }) => {
        await globalThis.window.agentBoard.items.create({ kind: 'simulator', zoneId: null, x: 480, y: 140, ...size, data: { udid, deviceName: 'iPhone 17 Pro', folded: true } });
      },
      { udid: IPHONE, size: SIMULATOR_PILL_SIZE },
    );
    const pill = window.getByTestId('simulator-pill');
    await expect(pill).toHaveAttribute('data-state', 'starting');

    phone.setState({ xcodeSelectFails: 'xcode-select: error: something else' });
    await pill.getByRole('button', { name: 'Unfold the simulator' }).click();
    const card = window.getByTestId('simulator-card');
    await expect(card).toHaveAttribute('data-state', 'broken');
    await expect(card.getByText('Couldn’t show its screen')).toBeVisible();

    phone.setState();
    await card.getByRole('button', { name: 'Try again' }).click();
    await expect(card).toHaveAttribute('data-state', 'live');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
