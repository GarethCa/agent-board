import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type RefObject, type WheelEvent } from 'react';
import type { SimulatorInput } from '@agent-board/daemon/protocol';
import { heldOnPhone, inputSender, screenPoint, wheelScroll } from './simulator-input';
import { phoneKey } from './simulator-keys';

/** What the tile's phone controls do: the row under its screen while it has focus. */
export interface PhoneActions {
  home(): void;
  rotate(): void;
  screenshot(): void;
  /** Turns typing to the phone on or off; taps go to it either way. */
  keyboard(): void;
}

/**
 * A simulator tile's phone as the card draws it. `focused`: the tile has the keyboard, so its controls show and its
 * footer says so. `area` goes on what holds the screen and its controls; `screen` on the screen itself.
 */
export interface PhoneView {
  focused: boolean;
  keyboard: boolean;
  /** Xcode's Device Hub owns the phone's input, so typing may not reach it. */
  deviceHub: boolean;
  actions: PhoneActions;
  area?: HTMLAttributes<HTMLDivElement> & { ref?: RefObject<HTMLDivElement | null> };
  screen?: HTMLAttributes<HTMLImageElement> & { ref?: RefObject<HTMLImageElement | null> };
}

/** Where `event` is on the phone's screen `img`, from 0 to 1 across it, or nowhere before the picture has a size. */
function pointOn(img: HTMLImageElement, event: { clientX: number; clientY: number }, rotation: number) {
  const rect = img.getBoundingClientRect();
  const width = img.offsetWidth;
  const height = img.offsetHeight;
  const turn = (rotation * Math.PI) / 180;
  // The board's zoom, read off the picture itself: its box on screen over its laid-out size, turned. Full screen has none.
  const across = width * Math.abs(Math.cos(turn)) + height * Math.abs(Math.sin(turn));
  const scale = across > 0 ? rect.width / across : 0;
  return screenPoint(
    { x: event.clientX, y: event.clientY },
    { centreX: rect.left + rect.width / 2, centreY: rect.top + rect.height / 2, width, height, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, rotation, scale },
  );
}

/**
 * The phone in a simulator tile: clicking its screen gives the tile the keyboard (the first click only that). While it
 * has it, a click is a tap, a drag a swipe, the wheel a scroll, and typing goes to the phone as US keys; ⌘⇧H, ⌘→ and ⌘S
 * press Home, Rotate and Screenshot, and Esc gives the keyboard back to the board (to `board()`, the tile's own node).
 * Input goes through main to the daemon, never to the stream host from here. Taps aren't held back while an agent
 * drives the phone too.
 */
export function usePhone({
  udid,
  rotation,
  deviceHub,
  board,
  failed,
  saved,
}: {
  udid: string;
  /** The tile's turn, degrees clockwise: 0 full screen. */
  rotation: number;
  deviceHub: boolean;
  board(): HTMLElement | null;
  failed(doing: string): (error: unknown) => void;
  saved(path: string): void;
}): PhoneView {
  const area = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLImageElement>(null);
  const [focused, setFocused] = useState(false);
  const [keyboard, setKeyboard] = useState(true);
  const [held] = useState(heldOnPhone);

  const send = useMemo(() => inputSender((input: SimulatorInput) => window.agentBoard.simulators.input(udid, input), failed('reach the phone')), [udid, failed]);

  // Lets go of what is down: a finger on the screen, and keys, so none sticks on the phone once the tile loses focus.
  const lift = useCallback(() => {
    for (const input of held.lift()) send(input);
  }, [held, send]);
  useEffect(() => lift, [lift]);

  const actions = useMemo<PhoneActions>(
    () => ({
      home: () => send({ kind: 'button', button: 'home' }),
      // The daemon turns it from where the phone is, not from upright.
      rotate: () => send({ kind: 'turn' }),
      screenshot: () => {
        window.agentBoard.simulators.screenshot(udid).then(({ path }) => saved(path), failed('save a screenshot'));
      },
      keyboard: () => setKeyboard((on) => !on),
    }),
    [failed, saved, send, udid],
  );

  const letGo = useCallback(() => {
    lift();
    (document.activeElement as HTMLElement | null)?.blur();
    board()?.focus({ preventScroll: true });
  }, [board, lift]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const key = phoneKey(event);
    if (key.kind === 'app') return;
    // A control's own Enter and Space press it; typing goes to the phone only from its screen.
    if (key.kind === 'type' && (event.target !== screen.current || !keyboard)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key.kind === 'letGo') letGo();
    else if (key.kind === 'home' || key.kind === 'rotate' || key.kind === 'screenshot') {
      if (!event.repeat) actions[key.kind]();
    } else {
      send(held.keyDown(key.usage));
    }
  };
  // By the key's code alone: a key let go with ⌘ down still goes up on the phone.
  const onKeyUp = (event: KeyboardEvent<HTMLDivElement>) => {
    const up = held.keyUp(event.code);
    if (up === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    send(up);
  };

  const onFocus = () => setFocused(true);
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (area.current?.contains(event.relatedTarget as Node | null)) return;
    setFocused(false);
    lift();
  };

  const onPointerDown = (event: PointerEvent<HTMLImageElement>) => {
    // The first click only gives the tile the keyboard; from then on a click is a tap. Focused here, as the board may
    // keep the press from focusing it itself, to drag the tile.
    const had = area.current?.contains(document.activeElement) === true;
    if (!had) {
      event.currentTarget.focus({ preventScroll: true });
      return;
    }
    if (event.button !== 0) return;
    event.stopPropagation();
    const point = pointOn(event.currentTarget, event, rotation);
    if (point === undefined || !point.inside) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const begin = held.touch('begin', point);
    if (begin !== undefined) send(begin);
  };
  const touchTo = (phase: 'move' | 'end', event: PointerEvent<HTMLImageElement>) => {
    if (!held.touching()) return;
    const point = pointOn(event.currentTarget, event, rotation);
    // Lost its size mid-drag: a move waits for the next; an end still ends, where the finger last was.
    if (point === undefined && phase === 'move') return;
    const input = held.touch(phase, point);
    if (input !== undefined) send(input);
  };
  const onPointerMove = (event: PointerEvent<HTMLImageElement>) => touchTo('move', event);
  const onPointerUp = (event: PointerEvent<HTMLImageElement>) => touchTo('end', event);
  const onWheel = (event: WheelEvent<HTMLImageElement>) => {
    if (!focused) return;
    const scroll = wheelScroll(event, event.currentTarget.offsetHeight);
    const point = pointOn(event.currentTarget, event, rotation);
    if (scroll === undefined || point === undefined || !point.inside) return;
    send({ kind: 'scroll', ...scroll, x: point.x, y: point.y });
  };

  return {
    focused,
    keyboard,
    deviceHub,
    actions,
    // A double tap is two taps on the phone, not the tile's own double-click (full screen).
    area: { ref: area, onKeyDown, onKeyUp, onFocus, onBlur, onDoubleClick: (event) => event.stopPropagation() },
    screen: { ref: screen, tabIndex: 0, onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onWheel },
  };
}
