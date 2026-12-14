import { describe, expect, it } from 'vitest';
import { toastPresses } from './toast-press';

const element = (inToast: boolean) => ({ closest: (selector: string) => (selector === '.ui-toasts' && inToast ? {} : null) }) as unknown as EventTarget;

describe('the Needs-you popover and a toast pressed outside it', () => {
  it('stays open for a press on a toast, though the toast is gone by the click', () => {
    const presses = toastPresses();
    presses.note(element(true));
    expect(presses.keepsOpen(element(false))).toBe(true);
  });

  it('stays open when the outside target is itself on a toast', () => {
    expect(toastPresses().keepsOpen(element(true))).toBe(true);
  });

  it('closes for a press anywhere else', () => {
    const presses = toastPresses();
    presses.note(element(false));
    expect(presses.keepsOpen(element(false))).toBe(false);
    expect(presses.keepsOpen(null)).toBe(false);
  });

  it('uses a toast press once: the focus leaving the popover later still closes it', () => {
    const presses = toastPresses();
    presses.note(element(true));
    expect(presses.keepsOpen(element(false))).toBe(true);
    expect(presses.keepsOpen(element(false))).toBe(false);
  });
});
