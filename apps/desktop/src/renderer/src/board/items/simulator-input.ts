import type { SimulatorInput } from '@agent-board/daemon/protocol';
import { hidUsage } from './simulator-keys';

// Where a pointer on a simulator tile's screen is on the phone: pure, so unit-tested. The picture can be zoomed with the
// board, turned with its tile, and fitted in its box with bands either side (`object-fit: contain`).

/** The phone's picture as laid out: its centre on the window, its box before the board's zoom, and its turn. */
export interface ScreenBox {
  /** The box's centre on the window, where the zoom and the turn leave it. */
  centreX: number;
  centreY: number;
  /** The box's size before the zoom and the turn. */
  width: number;
  height: number;
  /** The picture's own size: its frames' pixels. */
  naturalWidth: number;
  naturalHeight: number;
  /** The tile's turn, in degrees clockwise. */
  rotation: number;
  /** The board's zoom. */
  scale: number;
}

/** A place on the phone's screen, 0 to 1 across and down; `inside` false where it was off the picture, kept to its edge. */
export interface ScreenPoint {
  x: number;
  y: number;
  inside: boolean;
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** Where `point`, on the window, is on the phone's screen; nowhere before the picture has a size. */
export function screenPoint(point: { x: number; y: number }, box: ScreenBox): ScreenPoint | undefined {
  if (box.naturalWidth <= 0 || box.naturalHeight <= 0 || box.width <= 0 || box.height <= 0 || box.scale <= 0) return undefined;
  // From the centre, turned back and unzoomed: a place in the box, before the turn.
  const angle = (box.rotation * Math.PI) / 180;
  const dx = point.x - box.centreX;
  const dy = point.y - box.centreY;
  const across = (dx * Math.cos(angle) + dy * Math.sin(angle)) / box.scale + box.width / 2;
  const down = (-dx * Math.sin(angle) + dy * Math.cos(angle)) / box.scale + box.height / 2;
  // The picture fitted whole in the box, centred.
  const fit = Math.min(box.width / box.naturalWidth, box.height / box.naturalHeight);
  const shownWidth = box.naturalWidth * fit;
  const shownHeight = box.naturalHeight * fit;
  const x = round((across - (box.width - shownWidth) / 2) / shownWidth);
  const y = round((down - (box.height - shownHeight) / 2) / shownHeight);
  return { x: clamp(x), y: clamp(y), inside: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
}

// Sines leave dust (1e-17) where a quarter turn should be exact.
const round = (value: number) => Math.round(value * 1e6) / 1e6;

/**
 * A tile's way to send its input: in order, one call at a time, so a swipe's moves never pass its begin or its end.
 * While a call is on its way, a drag's moves wait as one (the latest), and the wheel's steps as one (their sum): the
 * phone needs where the finger is, not every place it was. Keys, presses and a touch's begin and end are all sent.
 * A call that fails is passed to `failed`, and what comes after it is still sent.
 */
export function inputSender(send: (input: SimulatorInput) => Promise<void>, failed: (error: unknown) => void): (input: SimulatorInput) => void {
  const waiting: SimulatorInput[] = [];
  let busy = false;
  const next = () => {
    const input = waiting.shift();
    if (input === undefined) {
      busy = false;
      return;
    }
    busy = true;
    send(input).then(next, (error: unknown) => {
      failed(error);
      next();
    });
  };
  return (input) => {
    const last = waiting.at(-1);
    if (last?.kind === 'touch' && last.phase === 'move' && input.kind === 'touch' && input.phase === 'move') waiting[waiting.length - 1] = input;
    else if (last?.kind === 'scroll' && input.kind === 'scroll') waiting[waiting.length - 1] = { ...input, dx: last.dx + input.dx, dy: last.dy + input.dy };
    else waiting.push(input);
    if (!busy) next();
  };
}

type TouchInput = Extract<SimulatorInput, { kind: 'touch' }>;
type KeyInput = Extract<SimulatorInput, { kind: 'key' }>;

/**
 * What is down on the phone: a finger, and keys by their code. A key goes up by its code whatever modifiers are down
 * then, and letting go lifts everything still down, once, so nothing sticks on the phone.
 */
export function heldOnPhone() {
  let finger: { x: number; y: number } | undefined;
  const keys = new Set<number>();
  return {
    touching: () => finger !== undefined,
    /** The touch to send: a move or an end only while a finger is down, at `point`, else where the finger last was. */
    touch(phase: TouchInput['phase'], point = finger): TouchInput | undefined {
      if (point === undefined || (phase !== 'begin' && finger === undefined)) return undefined;
      finger = phase === 'end' ? undefined : { x: point.x, y: point.y };
      return { kind: 'touch', phase, x: point.x, y: point.y };
    },
    keyDown(usage: number): KeyInput {
      keys.add(usage);
      return { kind: 'key', phase: 'down', usage };
    },
    /** The key-up to send for the key with `code`, if it went down on the phone. */
    keyUp(code: string): KeyInput | undefined {
      const usage = hidUsage(code);
      if (usage === undefined || !keys.delete(usage)) return undefined;
      return { kind: 'key', phase: 'up', usage };
    },
    lift(): SimulatorInput[] {
      const lifted: SimulatorInput[] = finger === undefined ? [] : [{ kind: 'touch', phase: 'end', ...finger }];
      finger = undefined;
      for (const usage of keys) lifted.push({ kind: 'key', phase: 'up', usage });
      keys.clear();
      return lifted;
    },
  };
}

/** A line of a wheel that counts in lines, in pixels. */
const WHEEL_LINE_PX = 16;

/**
 * A wheel turn as the phone's scroll, in pixels: lines at 16 each, pages at `pagePx`. Nothing for a pinch, which
 * comes as the wheel with ctrl down.
 */
export function wheelScroll(wheel: { deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean }, pagePx: number): { dx: number; dy: number } | undefined {
  if (wheel.ctrlKey) return undefined;
  const unit = wheel.deltaMode === 1 ? WHEEL_LINE_PX : wheel.deltaMode === 2 ? pagePx : 1;
  return { dx: wheel.deltaX * unit, dy: wheel.deltaY * unit };
}
