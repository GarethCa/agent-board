/** What `followSetting` needs of a setting main keeps: its value now, and its changes. */
export interface FollowedSetting<T> {
  get(): Promise<T>;
  onChanged(listener: (value: T) => void): () => void;
}

/**
 * Calls `show` with the setting as main has it now, and with each pick in any window. A window loaded again (Restart
 * daemon does that to every one) has only its address to paint from until main answers, and a pick made as it loads may
 * not be there (`keepInAddress`), so it asks. Returns a stop function.
 */
export function followSetting<T>(setting: FollowedSetting<T>, show: (value: T) => void): () => void {
  let done = false;
  const stop = setting.onChanged((next) => {
    // A pick heard before main answers is newer than the answer.
    done = true;
    show(next);
  });
  setting.get().then(
    (now) => {
      if (!done) show(now);
    },
    // Then it is followed from the next pick.
    () => {},
  );
  return () => {
    done = true;
    stop();
  };
}

/** Keeps `value` as `key` in the window's address, so that loaded again it paints first with that, not with what it was opened with. */
export function keepInAddress(key: string, value: string): void {
  // None in a unit test.
  if (typeof location === 'undefined') return;
  const address = new URL(location.href);
  if (address.searchParams.get(key) === value) return;
  address.searchParams.set(key, value);
  history.replaceState(history.state, '', address);
}
