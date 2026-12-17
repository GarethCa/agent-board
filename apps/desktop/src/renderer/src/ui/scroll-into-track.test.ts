import { describe, expect, it } from 'vitest';
import { scrollIntoTrack } from './scroll-into-track';

/** A track `width` wide at x = 0, scrolled to `scrollLeft`, and a child drawn at `left`..`right` on the page. */
function placed({ width, scrollLeft, left, right }: { width: number; scrollLeft: number; left: number; right: number }) {
  const track = { scrollLeft, clientWidth: width, getBoundingClientRect: () => ({ left: 0, right: width }) };
  const child = { getBoundingClientRect: () => ({ left, right }) };
  return { track, child };
}

describe('scrollIntoTrack', () => {
  it('leaves the track be when the child is already in view', () => {
    const { track, child } = placed({ width: 300, scrollLeft: 40, left: 100, right: 200 });
    scrollIntoTrack(track, child);
    expect(track.scrollLeft).toBe(40);
  });

  it('scrolls on just far enough to show a child past its right edge', () => {
    const { track, child } = placed({ width: 300, scrollLeft: 0, left: 250, right: 350 });
    scrollIntoTrack(track, child);
    expect(track.scrollLeft).toBe(50);
  });

  it('scrolls back to show a child before its left edge', () => {
    const { track, child } = placed({ width: 300, scrollLeft: 120, left: -60, right: 40 });
    scrollIntoTrack(track, child);
    expect(track.scrollLeft).toBe(60);
  });

  it('shows the start of a child wider than the track', () => {
    const { track, child } = placed({ width: 300, scrollLeft: 0, left: 250, right: 650 });
    scrollIntoTrack(track, child);
    expect(track.scrollLeft).toBe(250);
  });

  it('keeps the child clear of both edges, where they fade', () => {
    const before = placed({ width: 300, scrollLeft: 120, left: 10, right: 32 });
    scrollIntoTrack(before.track, before.child, 24);
    expect(before.track.scrollLeft).toBe(106);
    const after = placed({ width: 300, scrollLeft: 120, left: 270, right: 292 });
    scrollIntoTrack(after.track, after.child, 24);
    expect(after.track.scrollLeft).toBe(136);
    const clear = placed({ width: 300, scrollLeft: 120, left: 24, right: 276 });
    scrollIntoTrack(clear.track, clear.child, 24);
    expect(clear.track.scrollLeft).toBe(120);
  });

  it('does nothing without a child', () => {
    const { track } = placed({ width: 300, scrollLeft: 40, left: 0, right: 0 });
    scrollIntoTrack(track, undefined);
    expect(track.scrollLeft).toBe(40);
  });
});
