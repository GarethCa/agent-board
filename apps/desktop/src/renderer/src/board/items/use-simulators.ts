// Xcode's simulators as the daemon last said, shared by every simulator tile and add menu in the window: one list as
// the first of them starts and each time the window comes back, one subscription to the daemon's changes while any is
// drawn.
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import type { SimulatorDevice, SimulatorsState, WindowOwner } from '@agent-board/daemon/protocol';
import { paneOfSurface, surfaceKey, type SimulatorSurface } from '@agent-board/daemon/window-layout';

let simulators: SimulatorsState | null = null;
const listeners = new Set<() => void>();
let stopHearing: (() => void) | undefined;

function set(next: SimulatorsState): void {
  simulators = next;
  for (const listener of listeners) listener();
}

let listing: Promise<SimulatorsState | null> | undefined;

/**
 * Lists the simulators again (a menu opening, say: one booted from Xcode isn't announced), and answers them; null if the
 * daemon couldn't. An ask while a list is on its way shares it: the window shown and focused at once lists once.
 */
export function refreshSimulators(): Promise<SimulatorsState | null> {
  listing ??= window.agentBoard.simulators
    .list()
    .then(
      (listed) => {
        set(listed);
        return listed;
      },
      () => null,
    )
    .finally(() => {
      listing = undefined;
    });
  return listing;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (stopHearing === undefined) {
    // A device booted or shut down from Xcode or `simctl` isn't announced: the list is made again as the window comes back.
    const onShown = () => {
      if (document.visibilityState === 'visible') void refreshSimulators();
    };
    const stopChanges = window.agentBoard.simulators.onChanged((event) => set(event.simulators));
    document.addEventListener('visibilitychange', onShown);
    window.addEventListener('focus', onShown);
    stopHearing = () => {
      stopChanges();
      document.removeEventListener('visibilitychange', onShown);
      window.removeEventListener('focus', onShown);
    };
    void refreshSimulators();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopHearing?.();
    stopHearing = undefined;
  };
}

/** The simulators, kept current while drawn: null till the first list comes. */
export function useSimulators(): SimulatorsState | null {
  return useSyncExternalStore(subscribe, () => simulators, () => simulators);
}

/**
 * Boots the device if it is off. `on` is called once, as soon as it is booted or booting, by when a tab may show it;
 * `failed` if it couldn't boot, before that or after.
 */
export function turnOnSimulator({ udid }: Pick<SimulatorDevice, 'udid'>, { on, failed }: { on(): void; failed(error: unknown): void }): void {
  let done = false;
  const check = () => {
    const state = simulators?.devices.find((each) => each.udid === udid)?.state;
    if (done || (state !== 'booted' && state !== 'booting')) return;
    done = true;
    on();
  };
  check();
  if (done) return;
  const stop = subscribe(check);
  window.agentBoard.simulators
    .boot(udid)
    .then(refreshSimulators)
    .then(check, failed)
    .finally(stop);
}

/** Puts the simulator in a popped-out window's tabs through the daemon, which tells that window; one there already stays. */
export async function addToWindow(owner: WindowOwner, surface: SimulatorSurface): Promise<void> {
  const layout = await window.agentBoard.shells.windowLayout(owner);
  if (layout !== null && paneOfSurface(layout, surfaceKey(surface)) !== undefined) return;
  await window.agentBoard.shells.moveSurface(surface, null, { owner });
}

/**
 * One tile's asks for its device's screen, each answering how to let that screen go. `failed` is called if the ask fails
 * before it is let go of. Each ask and release waits for the one before: the daemon lists the device before it holds, so
 * a release sent meanwhile would find nothing to let go, and the hold that came after would keep the screen streaming
 * with no tile showing it.
 */
export function createScreenAsks(): (udid: string, holder: string, failed: () => void) => () => void {
  let last: Promise<unknown> = Promise.resolve();
  return (udid, holder, failed) => {
    const { simulators } = window.agentBoard;
    let over = false;
    last = last
      .then(() => simulators.stream(udid, holder))
      .catch(() => {
        if (!over) failed();
      });
    return () => {
      over = true;
      last = last.then(() => simulators.release(udid, holder)).catch(() => {});
    };
  };
}

/**
 * Whether `element` is on the screen now: in the window's view (not panned or zoomed off it) and the window not hidden.
 * A screen streamed while nobody can see it costs a core and a busy network, so a tile asks for it only while this holds.
 */
export function useOnScreen(element: RefObject<HTMLElement | null>): boolean {
  const [inView, setInView] = useState(false);
  const [shown, setShown] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const onVisibility = () => setShown(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  useEffect(() => {
    const target = element.current;
    if (target === null) return;
    const observer = new IntersectionObserver((entries) => setInView(entries.some((entry) => entry.isIntersecting)));
    observer.observe(target);
    return () => observer.disconnect();
  }, [element]);
  return inView && shown;
}
