import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MoreMenu } from './MoreMenu';

/** Closes the menu with the focus inside, or outside, an unsaved draft. */
function close(inDraft: boolean, onCloseFocus?: (event: Event) => void) {
  const focused = { closest: (selector: string) => (inDraft && selector === '[data-unsaved]' ? {} : null) };
  vi.stubGlobal('document', { activeElement: focused });
  const event = { preventDefault: vi.fn() };
  const menu = MoreMenu({ entries: [], 'aria-label': 'More', onCloseFocus }) as ReactElement<{ onCloseFocus(event: Event): void }>;
  menu.props.onCloseFocus(event as unknown as Event);
  return event;
}

afterEach(() => vi.unstubAllGlobals());

describe('where the focus goes as a ⋯ menu closes', () => {
  it('stays in the unsaved draft that Minimise went back to', () => {
    expect(close(true).preventDefault).toHaveBeenCalledOnce();
  });

  it('goes back to the button otherwise', () => {
    expect(close(false).preventDefault).not.toHaveBeenCalled();
  });

  it("still tells the menu's owner, in a draft or not", () => {
    const told = vi.fn();
    close(true, told);
    close(false, told);
    expect(told).toHaveBeenCalledTimes(2);
  });
});
