import { describe, expect, it } from 'vitest';
import { focusAfterClose } from './popover-focus';

describe('the focus as a popover closes', () => {
  const terminal = { isConnected: true };

  it('goes to its button', () => {
    expect(focusAfterClose({ buttonOut: false, taken: false, before: terminal })).toBeUndefined();
  });

  it('goes back to the window typed in, opened by a key while its button has faded', () => {
    expect(focusAfterClose({ buttonOut: true, taken: false, before: terminal })).toBe(terminal);
  });

  it('stays with a window opened from it, and goes nowhere once what had it is gone', () => {
    expect(focusAfterClose({ buttonOut: true, taken: true, before: terminal })).toBeNull();
    expect(focusAfterClose({ buttonOut: true, taken: false, before: { isConnected: false } })).toBeNull();
    expect(focusAfterClose({ buttonOut: true, taken: false, before: null })).toBeNull();
  });
});
