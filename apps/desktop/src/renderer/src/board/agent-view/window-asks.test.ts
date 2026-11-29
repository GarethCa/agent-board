import { describe, expect, it } from 'vitest';
import { askedAgain, reviewAsksSeenAtOpen } from './window-asks';

describe("a session window's Review asks", () => {
  it('opens on its Review when one was asked before it opened', () => {
    const seen = reviewAsksSeenAtOpen({ tabPending: false, asks: 2 });
    expect(askedAgain(2, seen)).toBe(true);
  });

  it('opens on the tab asked for as it opens, which wins over a Review asked before', () => {
    const seen = reviewAsksSeenAtOpen({ tabPending: true, asks: 2 });
    expect(askedAgain(2, seen)).toBe(false);
  });

  it('opens on its view when nothing was asked', () => {
    expect(askedAgain(0, reviewAsksSeenAtOpen({ tabPending: false, asks: 0 }))).toBe(false);
  });

  it('opens its Review again when asked again once open', () => {
    expect(askedAgain(3, 2)).toBe(true);
    expect(askedAgain(2, 2)).toBe(false);
  });
});
