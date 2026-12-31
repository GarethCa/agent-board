import { useEffect, useRef, useState, type RefObject } from 'react';

/** Whether an agent's own part of its screen has the keyboard, and whether the screen is split. */
export interface HasKeys {
  on: boolean;
  split: boolean;
}

/**
 * Whether a message box asks for the keyboard as its part of the screen goes from `before` to `now`: given it in a split,
 * or as the split's last other side closes.
 */
export function asksForKeys(before: HasKeys, now: HasKeys): boolean {
  return now.on && !before.on && (now.split || before.split);
}

/** The tab an agent's screen last had the keyboard in, and how many times a side had been given it by hand. */
export interface KeysHad {
  /** Whose screen it was. */
  screen: string;
  tab: string;
  given: number;
  /** Whether an agent was typed to in it: what is typed next must never reach another by itself. */
  agent: boolean;
  /** Whether it has gone and nobody has the keyboard since. */
  held?: boolean;
}

/** An agent's screen as it is drawn now, for what its sides do with the keyboard. */
export interface KeysNow extends Pick<KeysHad, 'screen' | 'given'> {
  /** The keys of every tab it has. */
  tabs: readonly string[];
  /** Whether the keyboard was in its focused side just before (`useKeysAt`). */
  inside: boolean;
  /** Whether a view covers the sides, which take no keyboard while hidden, and get it back as the user leaves the view. */
  covered: boolean;
  /** The tab last closed by hand that goes only once its shell has ended. */
  closed: string | undefined;
}

/**
 * The one rule for a side that closes without the user closing it, whatever the cause: the side in its place takes the
 * keyboard only if it was in the one that went, and never from an agent's. Else nobody has it (`held`), until a side is
 * given it by hand. A side the user closes hands it on. `swaps` is whether an agent that takes the whole screen by itself
 * takes the keyboard with it.
 */
export function keysAfter(had: KeysHad | undefined, now: KeysNow): { held: boolean; swaps: boolean } {
  const same = had !== undefined && had.screen === now.screen && had.given === now.given;
  const went = same && !now.tabs.includes(had.tab);
  const byHand = went && now.closed === had.tab;
  const held = same && (had.held === true || (went && !byHand && (had.agent || !(now.inside || now.covered))));
  return { held, swaps: !held && (now.inside || byHand) };
}

/** Where the keyboard is as a screen opens with it, before the user has done anything. */
export const AS_OPENED = Symbol('as opened');

/**
 * The side of an agent's screen the user's last click, key or move of the focus was in, by its pane's id; undefined
 * anywhere else. As a side goes the focus itself is lost, so this is what says where the keyboard was.
 */
export function useKeysAt(sides: RefObject<HTMLElement | null> | undefined, opening: boolean): RefObject<string | typeof AS_OPENED | undefined> {
  const at = useRef<string | typeof AS_OPENED | undefined>(opening ? AS_OPENED : undefined);
  useEffect(() => {
    if (sides === undefined) return;
    const note = ({ target }: Event) => {
      const inSides = target instanceof Element && sides.current?.contains(target) === true;
      at.current = inSides ? target.closest<HTMLElement>('[data-pane]')?.dataset.pane : undefined;
    };
    const acts = ['pointerdown', 'focusin', 'keydown'] as const;
    for (const act of acts) document.addEventListener(act, note, true);
    return () => {
      for (const act of acts) document.removeEventListener(act, note, true);
    };
  }, [sides]);
  return at;
}

/** Puts the typing in the side of an agent's screen that has the keyboard, the one with the blue line under its tab. */
export function typeInSide(sides: HTMLElement | null): void {
  const side = sides?.querySelector<HTMLElement>('[data-testid="session-tab-view"][data-focused]');
  if (side?.contains(document.activeElement) !== true) typeIn(side);
}

/** Puts the typing in the terminal or message box of `part`, or in `part` itself without one. */
export function typeIn(part: HTMLElement | null | undefined): void {
  (part?.querySelector<HTMLElement>('.xterm-helper-textarea, textarea') ?? part)?.focus({ preventScroll: true });
}

/** Counts up each time a message box is to take the keyboard (`asksForKeys`), and from the start when it has it and is `opening` with it. */
export function useFocusRequest({ on, split }: HasKeys, opening: boolean): number {
  const [request, setRequest] = useState(on && opening ? 1 : 0);
  const before = useRef<HasKeys>({ on, split });
  useEffect(() => {
    if (asksForKeys(before.current, { on, split })) setRequest((n) => n + 1);
    before.current = { on, split };
  }, [on, split]);
  return request;
}
