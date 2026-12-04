// How heavy the frost behind an agent's pop-up is: one level for the app, from a clear backdrop (the board only dimmed,
// lightly) to a heavy one (a strong blur and a deep dim), picked on a slider in Settings › General › Appearance and
// heard by every window. Halfway is the frost the pop-up always had, and the default.

import { useSyncExternalStore, type CSSProperties } from 'react';
import { storedValue } from '../stored-value';

/** The slider's far end: the heaviest frost. Its near end, 0, is the board only dimmed, with no blur. */
export const POPUP_FROST_MAX = 100;

/** The slider's notches: a stored level is kept on one, so the thumb sits where the frost is. */
export const POPUP_FROST_STEP = 5;

/** Halfway: the frost the pop-up always had. */
export const POPUP_FROST_DEFAULT = POPUP_FROST_MAX / 2;

/** Where the level is kept: its number, or nothing for the default. An older 'off' (the Frosted switch) still reads. */
const POPUP_FROST_KEY = 'agent-board.popup-frost';

const stored = storedValue(POPUP_FROST_KEY);

/** The level a stored value names, on its notch: the Frosted switch's 'off' is the clear end, its 'on' and anything unread the default. */
export function popupFrostOf(value: string | undefined): number {
  if (value === 'off') return 0;
  const level = value === undefined || value.trim() === '' ? Number.NaN : Number(value);
  return Number.isFinite(level) ? clampLevel(level) : POPUP_FROST_DEFAULT;
}

/** What is stored for a level: nothing for the default, so it follows the default if that changes. */
export function storedPopupFrost(level: number): string | undefined {
  const kept = clampLevel(level);
  return kept === POPUP_FROST_DEFAULT ? undefined : String(kept);
}

function clampLevel(level: number): number {
  return Math.min(POPUP_FROST_MAX, Math.max(0, Math.round(level / POPUP_FROST_STEP) * POPUP_FROST_STEP));
}

/** Sets how heavy the frost behind every pop-up is. */
export function setPopupFrost(level: number): void {
  stored.set(storedPopupFrost(level));
}

/** How heavy the frost behind a pop-up is, kept current as it is picked here or in another window. */
export function usePopupFrost(): number {
  return useSyncExternalStore(stored.subscribe, () => popupFrostOf(stored.get()), () => POPUP_FROST_DEFAULT);
}

/** What the scrim behind a pop-up takes for a level: frosted with its share of the heaviest frost, or plain at 0. */
export function popupFrostScrim(level: number): { 'data-frost'?: true; style?: CSSProperties } {
  if (level <= 0) return {};
  return { 'data-frost': true, style: { '--popup-frost': level / POPUP_FROST_MAX } as CSSProperties };
}

/** A level read out, for the slider's screen-reader value: its ends and the default by name, any other by its side of the default and its share. */
export function popupFrostText(level: number): string {
  if (level <= 0) return 'Clear: dimmed, no blur';
  if (level === POPUP_FROST_DEFAULT) return 'The frost it always had';
  if (level >= POPUP_FROST_MAX) return 'The heaviest frost';
  const share = `${Math.round((level / POPUP_FROST_MAX) * 100)}%`;
  return level < POPUP_FROST_DEFAULT ? `Lighter than usual, ${share}` : `Heavier than usual, ${share}`;
}
