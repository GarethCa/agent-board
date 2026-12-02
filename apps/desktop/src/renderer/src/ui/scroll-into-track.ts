/** What scrolling a child into its track reads and moves: the track's sideways scroll, and both boxes on the page. */
interface Track {
  scrollLeft: number;
  readonly clientWidth: number;
  getBoundingClientRect(): { left: number };
}

/**
 * Scrolls a sideways track (a row of tabs or pills) just far enough to show `child`, its start first if it is wider than
 * the track, and nothing else. `scrollIntoView` scrolls every box round the track as well, `overflow: hidden` ones too:
 * a row grown wider than its window scrolls the window's own body sideways, out of view. Undefined `child` does nothing.
 */
export function scrollIntoTrack(track: Track, child: { getBoundingClientRect(): { left: number; right: number } } | undefined | null): void {
  if (child === undefined || child === null) return;
  const start = track.getBoundingClientRect().left;
  const box = child.getBoundingClientRect();
  const [left, right] = [box.left - start, box.right - start];
  if (left < 0 || right - left > track.clientWidth) track.scrollLeft += left;
  else if (right > track.clientWidth) track.scrollLeft += right - track.clientWidth;
}
