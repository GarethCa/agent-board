import { describe, expect, it } from 'vitest';
import type { SimulatorInput } from '@agent-board/daemon/protocol';
import { heldOnPhone, inputSender, screenPoint, wheelScroll, type ScreenBox } from './simulator-input';

// A 100 × 200 picture laid out in a 100 × 200 box, its centre at (500, 400) on the window, unturned at zoom 1.
const box = (over: Partial<ScreenBox> = {}): ScreenBox => ({ centreX: 500, centreY: 400, width: 100, height: 200, naturalWidth: 100, naturalHeight: 200, rotation: 0, scale: 1, ...over });

describe('where a pointer is on the phone’s screen', () => {
  it('is its place across and down the picture, 0 to 1', () => {
    expect(screenPoint({ x: 450, y: 300 }, box())).toEqual({ x: 0, y: 0, inside: true });
    expect(screenPoint({ x: 525, y: 450 }, box())).toEqual({ x: 0.75, y: 0.75, inside: true });
  });

  it('takes out the board’s zoom', () => {
    // At zoom 2 the picture covers 200 × 400 on the window, about the same centre.
    expect(screenPoint({ x: 450, y: 400 }, box({ scale: 2 }))).toEqual({ x: 0.25, y: 0.5, inside: true });
  });

  it('takes out the tile’s turn: a tile turned a quarter clockwise has the picture’s top on its right', () => {
    // Turned 90° clockwise, the picture's top-left corner is at the top right of where it shows.
    expect(screenPoint({ x: 600, y: 350 }, box({ rotation: 90 }))).toEqual({ x: 0, y: 0, inside: true });
    const bottomLeft = screenPoint({ x: 400, y: 350 }, box({ rotation: 90 }));
    expect([bottomLeft?.x, bottomLeft?.y]).toEqual([0, 1]);
  });

  it('takes out the bands either side of a picture narrower than its box', () => {
    // A 100 × 200 picture fitted in a 200 × 200 box: 100 wide, with 50 of band each side.
    const wide = box({ width: 200, height: 200 });
    expect(screenPoint({ x: 450, y: 300 }, wide)).toEqual({ x: 0, y: 0, inside: true });
    expect(screenPoint({ x: 550, y: 500 }, wide)).toEqual({ x: 1, y: 1, inside: true });
  });

  it('takes out the bands above and below a picture wider than its box', () => {
    // A 200 × 100 picture fitted in a 100 × 200 box: 50 tall, with 75 of band above and below.
    const tall = box({ naturalWidth: 200, naturalHeight: 100 });
    expect(screenPoint({ x: 500, y: 375 }, tall)).toEqual({ x: 0.5, y: 0, inside: true });
    expect(screenPoint({ x: 500, y: 425 }, tall)).toEqual({ x: 0.5, y: 1, inside: true });
  });

  it('is outside the picture in a band or past its edge, kept to its edge for a drag that runs off it', () => {
    expect(screenPoint({ x: 420, y: 300 }, box({ width: 200, height: 200 }))).toEqual({ x: 0, y: 0, inside: false });
    expect(screenPoint({ x: 700, y: 400 }, box())).toEqual({ x: 1, y: 0.5, inside: false });
  });

  it('is nowhere before the picture has a size', () => {
    expect(screenPoint({ x: 500, y: 400 }, box({ naturalWidth: 0, naturalHeight: 0 }))).toBeUndefined();
  });
});

const touch = (phase: 'begin' | 'move' | 'end', x: number): SimulatorInput => ({ kind: 'touch', phase, x, y: 0.5 });

/** A send that holds each call until the test lets it go, keeping what was sent. */
function heldSend() {
  const sent: SimulatorInput[] = [];
  const waiting: (() => void)[] = [];
  const send = (input: SimulatorInput) => {
    sent.push(input);
    return new Promise<void>((resolve) => waiting.push(resolve));
  };
  const letGo = async () => {
    waiting.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { sent, send, letGo };
}

describe('inputSender', () => {
  it('sends in order, one at a time, keeping only the latest of a drag’s moves while one is on its way', async () => {
    const { sent, send, letGo } = heldSend();
    const push = inputSender(send, () => {});
    push(touch('begin', 0.1));
    push(touch('move', 0.2));
    push(touch('move', 0.3));
    push(touch('move', 0.4));
    push(touch('end', 0.4));
    expect(sent).toEqual([touch('begin', 0.1)]);
    await letGo();
    expect(sent).toEqual([touch('begin', 0.1), touch('move', 0.4)]);
    await letGo();
    await letGo();
    expect(sent).toEqual([touch('begin', 0.1), touch('move', 0.4), touch('end', 0.4)]);
  });

  it('never drops a key, a press or the end of a touch', async () => {
    const { sent, send, letGo } = heldSend();
    const push = inputSender(send, () => {});
    const keys: SimulatorInput[] = [
      { kind: 'key', phase: 'down', usage: 4 },
      { kind: 'key', phase: 'up', usage: 4 },
      { kind: 'key', phase: 'down', usage: 4 },
      { kind: 'button', button: 'home' },
    ];
    for (const key of keys) push(key);
    for (let i = 0; i < keys.length; i += 1) await letGo();
    expect(sent).toEqual(keys);
  });

  it('tells of a failure once, and carries on with what comes after it', async () => {
    const sent: SimulatorInput[] = [];
    const failures: unknown[] = [];
    const push = inputSender(async (input) => {
      sent.push(input);
      if (input.kind === 'touch' && input.phase === 'begin') throw new Error('not streaming');
    }, (error) => failures.push(error));
    push(touch('begin', 0.1));
    push(touch('end', 0.1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toEqual([touch('begin', 0.1), touch('end', 0.1)]);
    expect(failures).toHaveLength(1);
  });
});

describe('what is held down on the phone', () => {
  it('lets a key up by its code whatever modifiers are down, so ⇧ let go before ⌘ in ⌘⇧H doesn’t stick', () => {
    const held = heldOnPhone();
    expect(held.keyDown(0xe1)).toEqual({ kind: 'key', phase: 'down', usage: 0xe1 });
    expect(held.keyUp('ShiftLeft')).toEqual({ kind: 'key', phase: 'up', usage: 0xe1 });
    expect(held.keyUp('ShiftLeft')).toBeUndefined();
    expect(held.keyUp('KeyH')).toBeUndefined();
  });

  it('lifts a finger and every key still down when the tile lets go, once', () => {
    const held = heldOnPhone();
    held.keyDown(0x04);
    held.keyDown(0xe1);
    held.touch('begin', { x: 0.2, y: 0.3 });
    held.touch('move', { x: 0.4, y: 0.5 });
    expect(held.lift()).toEqual([
      { kind: 'touch', phase: 'end', x: 0.4, y: 0.5 },
      { kind: 'key', phase: 'up', usage: 0x04 },
      { kind: 'key', phase: 'up', usage: 0xe1 },
    ]);
    expect(held.lift()).toEqual([]);
    expect(held.touching()).toBe(false);
  });

  it('ends a touch where it ended, and knows no finger is down after', () => {
    const held = heldOnPhone();
    expect(held.touching()).toBe(false);
    expect(held.touch('move', { x: 0.1, y: 0.1 })).toBeUndefined();
    held.touch('begin', { x: 0.1, y: 0.1 });
    expect(held.touching()).toBe(true);
    expect(held.touch('end', { x: 0.6, y: 0.7 })).toEqual({ kind: 'touch', phase: 'end', x: 0.6, y: 0.7 });
    expect(held.touching()).toBe(false);
    held.touch('begin', { x: 0.2, y: 0.2 });
    expect(held.touch('end')).toEqual({ kind: 'touch', phase: 'end', x: 0.2, y: 0.2 });
  });
});

describe('a wheel turn on the phone', () => {
  it('scrolls by its pixels, lines and pages as pixels', () => {
    expect(wheelScroll({ deltaX: 3, deltaY: -40, deltaMode: 0, ctrlKey: false }, 800)).toEqual({ dx: 3, dy: -40 });
    expect(wheelScroll({ deltaX: 0, deltaY: 2, deltaMode: 1, ctrlKey: false }, 800)).toEqual({ dx: 0, dy: 32 });
    expect(wheelScroll({ deltaX: 0, deltaY: 1, deltaMode: 2, ctrlKey: false }, 800)).toEqual({ dx: 0, dy: 800 });
  });

  it('sends nothing for a pinch, which comes as the wheel with ctrl down', () => {
    expect(wheelScroll({ deltaX: 0, deltaY: 5, deltaMode: 0, ctrlKey: true }, 800)).toBeUndefined();
  });
});
