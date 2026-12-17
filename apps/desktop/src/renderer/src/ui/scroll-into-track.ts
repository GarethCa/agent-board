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
 * `clear` is how far from both edges to keep it, for a track that fades there.
 */
export function scrollIntoTrack(track: Track, child: { getBoundingClientRect(): { left: number; right: number } } | undefined | null, clear = 0): void {
  if (child === undefined || child === null) return;
  const start = track.getBoundingClientRect().left;
  const box = child.getBoundingClientRect();
  const [left, right] = [box.left - start, box.right - start];
  const end = track.clientWidth - clear;
  if (left < clear || right - left > end - clear) track.scrollLeft += left - clear;
  else if (right > end) track.scrollLeft += right - end;
}
