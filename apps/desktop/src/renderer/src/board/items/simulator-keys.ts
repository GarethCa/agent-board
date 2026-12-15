// What a key does while a simulator's screen has the keyboard, and the HID usage it is typed as: pure, so unit-tested.
// The phone's keyboard is a US one: a key goes by where it is (`KeyboardEvent.code`), not by what the Mac's layout types.
import { pressed, type KeyPress, type PressOptions } from '../../keys/registry';

// HID usage page 7, by `KeyboardEvent.code`.
const USAGES: Record<string, number> = {
  Enter: 0x28,
  Escape: 0x29,
  Backspace: 0x2a,
  Tab: 0x2b,
  Space: 0x2c,
  Minus: 0x2d,
  Equal: 0x2e,
  BracketLeft: 0x2f,
  BracketRight: 0x30,
  Backslash: 0x31,
  Semicolon: 0x33,
  Quote: 0x34,
  Backquote: 0x35,
  Comma: 0x36,
  Period: 0x37,
  Slash: 0x38,
  CapsLock: 0x39,
  Home: 0x4a,
  PageUp: 0x4b,
  Delete: 0x4c,
  End: 0x4d,
  PageDown: 0x4e,
  ArrowRight: 0x4f,
  ArrowLeft: 0x50,
  ArrowDown: 0x51,
  ArrowUp: 0x52,
  ControlLeft: 0xe0,
  ShiftLeft: 0xe1,
  AltLeft: 0xe2,
  MetaLeft: 0xe3,
  ControlRight: 0xe4,
  ShiftRight: 0xe5,
  AltRight: 0xe6,
  MetaRight: 0xe7,
};

/** The HID usage the key at `code` types on a US keyboard, or none for a key the phone has no use for. */
export function hidUsage(code: string): number | undefined {
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  if (letter !== undefined) return 0x04 + letter.charCodeAt(0) - 'A'.charCodeAt(0);
  const digit = /^Digit(\d)$/.exec(code)?.[1];
  if (digit !== undefined) return digit === '0' ? 0x27 : 0x1e + Number(digit) - 1;
  return USAGES[code];
}

/** What a key press does on a simulator's screen that has the keyboard. */
export type PhoneKey = { kind: 'letGo' } | { kind: 'home' } | { kind: 'rotate' } | { kind: 'screenshot' } | { kind: 'type'; usage: number } | { kind: 'app' };

/**
 * What `press` does on a simulator's screen with the keyboard: Esc gives the keyboard back (always, as it is the way out,
 * whatever the setting for new keys), the tile's own keys press Home, rotate or take a screenshot, a ⌘ key is the app's,
 * and the rest is typed on the phone.
 */
export function phoneKey(press: KeyPress & { code: string }, options: PressOptions = {}): PhoneKey {
  if (press.key === 'Escape' && !press.metaKey && !press.ctrlKey && !press.altKey && !press.shiftKey) return { kind: 'letGo' };
  if (pressed('tile.phoneHome', press, options)) return { kind: 'home' };
  if (pressed('tile.phoneRotate', press, options)) return { kind: 'rotate' };
  if (pressed('tile.phoneScreenshot', press, options)) return { kind: 'screenshot' };
  if (press.metaKey) return { kind: 'app' };
  const usage = hidUsage(press.code);
  return usage === undefined ? { kind: 'app' } : { kind: 'type', usage };
}
