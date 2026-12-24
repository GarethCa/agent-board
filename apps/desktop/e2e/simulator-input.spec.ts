import { expect } from '@playwright/test';
import { SIMULATOR_PILL_SIZE } from '@agent-board/daemon/protocol';
import { launch } from './agent-helpers.ts';
import { fakePhone, IPHONE } from './fake-phone.ts';
import { removeDataDir, tempDataDir, test } from './launch.ts';

// Clicking a Simulator tile's screen gives it the keyboard; a click after that is a tap on the phone, which reaches the
// stream host as a touch begin and end. The phone is the daemon tests' fake simctl and fake serve-sim: no Simulator runs.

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
    // What the window hears of it is kept: this pill once never showed, with the tile made and the board drawn empty.
    const making = await window.evaluateHandle(
      async ({ udid, size }) => {
        const { items } = globalThis.window.agentBoard;
        const drawnEmpty = () => document.querySelector('[data-testid="empty-board"]') !== null;
        const heard: unknown[] = [];
        items.onChanged((change) => heard.push(change));
        const emptyBefore = drawnEmpty();
        const made = await items.create({ kind: 'simulator', zoneId: null, x: 480, y: 140, ...size, data: { udid, deviceName: 'iPhone 17 Pro', folded: true } });
        return { emptyBefore, emptyOnceMade: drawnEmpty(), heardOnceMade: heard.length, made, heard };
      },
      { udid: IPHONE, size: SIMULATOR_PILL_SIZE },
    );
    const pill = window.getByTestId('simulator-pill');
    await expect(pill)
      .toHaveAttribute('data-state', 'starting')
      .catch(async (error: unknown) => {
        const known = await making.evaluate(async (making) => ({ ...making, listed: await globalThis.window.agentBoard.items.list() }));
        throw new Error(`${String(error)}\n\nThe window's side of it: ${JSON.stringify(known, null, 2)}`, { cause: error });
      });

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
